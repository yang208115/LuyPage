import { request } from 'node:http';
import type { SubscriptionTrafficItem, SubscriptionTrafficSnapshot } from '@luypage/contracts';
import type { SubscriptionTrafficReader } from '../subscription-traffic';

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

interface DockerResponse {
  status: number;
  text: string;
}

function requestDockerApi(socketPath: string, path: string, method: 'GET' | 'POST', body?: unknown): Promise<DockerResponse> {
  return new Promise((resolve, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const req = request(
      {
        socketPath,
        path,
        method,
        headers: body === undefined ? undefined : {
          'Content-Type': 'application/json',
          'Content-Length': Buffer.byteLength(payload),
        },
      },
      res => {
        const chunks: Buffer[] = [];
        let length = 0;
        res.on('data', (chunk: Buffer) => {
          length += chunk.length;
          if (length <= MAX_RESPONSE_BYTES) chunks.push(chunk);
          else res.destroy(new Error('Docker response exceeded 2 MiB safety cap'));
        });
        res.on('error', reject);
        res.on('end', () => resolve({
          status: res.statusCode ?? 0,
          text: Buffer.concat(chunks).toString('utf8'),
        }));
      },
    );
    req.on('error', reject);
    req.setTimeout(25_000, () => req.destroy(new Error('Docker request timed out')));
    req.end(payload);
  });
}

async function execInContainer(
  socketPath: string,
  container: string,
  command: string[],
): Promise<string> {
  const encodedContainer = encodeURIComponent(container);
  const created = await requestDockerApi(
    socketPath,
    `/containers/${encodedContainer}/exec`,
    'POST',
    { AttachStdout: true, AttachStderr: true, Tty: true, Cmd: command },
  );
  if (created.status < 200 || created.status >= 300) throw new Error('无法创建 Docker 读取任务');
  const execId = (JSON.parse(created.text) as { Id?: unknown }).Id;
  if (typeof execId !== 'string' || !execId) throw new Error('Docker 未返回读取任务标识');

  const started = await requestDockerApi(socketPath, `/exec/${encodeURIComponent(execId)}/start`, 'POST', {
    Detach: false,
    Tty: true,
  });
  const inspected = await requestDockerApi(socketPath, `/exec/${encodeURIComponent(execId)}/json`, 'GET');
  if (started.status < 200 || started.status >= 300 || inspected.status < 200 || inspected.status >= 300) {
    throw new Error('Docker 读取任务执行失败');
  }
  const exitCode = (JSON.parse(inspected.text) as { ExitCode?: unknown }).ExitCode;
  if (exitCode !== 0) throw new Error('订阅服务未返回有效数据');
  return started.text;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    throw new Error('订阅服务未返回 JSON');
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function createDockerSubscriptionTrafficReader(options: {
  socketPath: string;
  container: string;
  apiUrl: string;
}): SubscriptionTrafficReader {
  const apiUrl = options.apiUrl.replace(/\/+$/, '');
  async function readJson(path: string): Promise<unknown> {
    const url = `${apiUrl}/${path}`;
    return parseJson(await execInContainer(options.socketPath, options.container, [
      'curl', '-fsS', '--max-time', '20', url,
    ]));
  }

  return {
    async read(): Promise<SubscriptionTrafficSnapshot> {
      const fetchedAt = new Date().toISOString();
      const subscriptions = parseJson(await execInContainer(
        options.socketPath,
        options.container,
        ['curl', '-fsS', '--max-time', '20', `${apiUrl}/subs`],
      ));
      const rows = isRecord(subscriptions) && Array.isArray(subscriptions.data)
        ? subscriptions.data
        : null;
      if (!rows) throw new Error('订阅服务返回的订阅列表格式异常');

      const items = await Promise.all(rows.map(async row => {
        const name = isRecord(row) && typeof row.name === 'string' ? row.name : '';
        if (!name) return {
          name: '未命名订阅', totalBytes: null, usedBytes: null,
          remainingBytes: null, remainingPercent: null, error: '订阅名称无效',
        } satisfies SubscriptionTrafficItem;
        try {
          const flow = await readJson(`sub/flow/${encodeURIComponent(name)}`);
          const data = isRecord(flow) && isRecord(flow.data) ? flow.data : null;
          const totalBytes = data ? finiteNumber(data.total) : null;
          const usage = data && isRecord(data.usage) ? data.usage : null;
          const upload = usage ? finiteNumber(usage.upload) : null;
          const download = usage ? finiteNumber(usage.download) : null;
          if (totalBytes === null || upload === null || download === null || totalBytes <= 0) {
            throw new Error('流量数据格式异常');
          }
          const usedBytes = upload + download;
          const remainingBytes = Math.max(0, totalBytes - usedBytes);
          return {
            name, totalBytes, usedBytes, remainingBytes,
            remainingPercent: Math.max(0, Math.min(100, remainingBytes / totalBytes * 100)),
            error: null,
          } satisfies SubscriptionTrafficItem;
        } catch {
          return {
            name, totalBytes: null, usedBytes: null,
            remainingBytes: null, remainingPercent: null, error: '无法获取流量',
          } satisfies SubscriptionTrafficItem;
        }
      }));

      return { fetchedAt, items, error: null };
    },
  };
}
