import type { SubscriptionTrafficItem, SubscriptionTrafficSnapshot } from '@luypage/contracts';
import type { SubscriptionTrafficReader } from '../subscription-traffic';

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
}

export function createSubscriptionTrafficReader(baseUrl: string): SubscriptionTrafficReader {
  const apiUrl = baseUrl.replace(/\/+$/, '');
  async function readJson(path: string): Promise<unknown> {
    const response = await fetch(`${apiUrl}/${path}`, {
      redirect: 'error',
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error('Sub-Store 请求失败');
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) {
        await reader.cancel();
        throw new Error('Sub-Store 响应过大');
      }
      chunks.push(value);
    }
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  }

  async function readFlow(row: unknown): Promise<SubscriptionTrafficItem> {
    const name = isRecord(row) && typeof row.name === 'string' ? row.name : '';
    const unavailable = {
      name: name || '未命名订阅', totalBytes: null, usedBytes: null,
      remainingBytes: null, remainingPercent: null, error: '无法获取流量',
    };
    if (!name || name === '.' || name === '..') return unavailable;
    try {
      const flow = await readJson(`sub/flow/${encodeURIComponent(name)}`);
      const data = isRecord(flow) && isRecord(flow.data) ? flow.data : null;
      const totalBytes = finiteNumber(data?.total);
      const usage = isRecord(data?.usage) ? data.usage : null;
      const upload = finiteNumber(usage?.upload);
      const download = finiteNumber(usage?.download);
      if (!totalBytes || upload === null || download === null) return unavailable;
      const usedBytes = upload + download;
      const remainingBytes = Math.max(0, totalBytes - usedBytes);
      return {
        name, totalBytes, usedBytes, remainingBytes,
        remainingPercent: remainingBytes / totalBytes * 100,
        error: null,
      };
    } catch {
      return unavailable;
    }
  }

  async function load(): Promise<SubscriptionTrafficSnapshot> {
    const subscriptions = await readJson('subs');
    if (!isRecord(subscriptions) || !Array.isArray(subscriptions.data)) {
      throw new Error('订阅列表格式异常');
    }
    const items: SubscriptionTrafficItem[] = [];
    const rows: unknown[] = subscriptions.data;
    for (let i = 0; i < rows.length; i += 4) {
      items.push(...await Promise.all(rows.slice(i, i + 4).map(readFlow)));
    }
    return { fetchedAt: new Date().toISOString(), items, error: null };
  }

  let pending: Promise<SubscriptionTrafficSnapshot> | undefined;
  return {
    read() {
      pending ??= load().finally(() => { pending = undefined; });
      return pending;
    },
  };
}
