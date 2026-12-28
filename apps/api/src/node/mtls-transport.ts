import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest, type ClientRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import {
  assertReadonlyWorkloadClientCertPem,
  assertSafeConnectorUrl,
  assertSafeResolvedIp,
  type ServiceProvider,
} from '@luypage/contracts';
import type { ConnectorTransport } from '@luypage/persistence';

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024; // 2 MiB upper bound against upstream OOM
const FORBIDDEN_CUSTOM_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'cookie',
]);

async function resolveAndValidateTargetAddress(
  hostname: string,
  provider?: ServiceProvider,
): Promise<{ address: string; family: 4 | 6 }> {
  const rawHost =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  const ipVer = isIP(rawHost);
  if (ipVer === 4 || ipVer === 6) {
    assertSafeResolvedIp(rawHost, provider);
    return { address: rawHost, family: ipVer };
  }

  const resolved = await dnsLookup(rawHost, { all: true, verbatim: true });
  if (!resolved.length) {
    throw new Error(`无法解析连接器主机域名：${rawHost}`);
  }
  // Validate EVERY returned A/AAAA record against SSRF & provider boundary
  for (const entry of resolved) {
    assertSafeResolvedIp(entry.address, provider);
  }
  const primary = resolved[0]!;
  return {
    address: primary.address,
    family: primary.family === 6 ? 6 : 4,
  };
}

/**
 * Node.js HTTP/HTTPS transport supporting:
 * - Per-connection custom Root CA trust
 * - Read-only workload-only mTLS client certificates (defense-in-depth ASN.1 verification)
 * - Connect-time DNS A/AAAA validation & socket IP pinning (defeats DNS rebinding while keeping TLS SNI)
 * - Full response lifecycle handling (abrupt disconnect, incomplete stream, hard wall-clock deadline)
 * - Manual redirect refusal (no credential leakage) and 2 MiB streaming body cap.
 */
export const nodeHttpsConnectorTransport: ConnectorTransport = async req => {
  const safeUrl = assertSafeConnectorUrl(req.url, req.provider);

  if (
    req.authMode === 'mtls_cert' &&
    req.credentials?.clientCertPem
  ) {
    assertReadonlyWorkloadClientCertPem(req.credentials.clientCertPem);
  }

  const parsed = new URL(safeUrl);
  const pinnedTarget = await resolveAndValidateTargetAddress(parsed.hostname, req.provider);
  const timeoutMs = req.timeoutMs ?? 12_000;

  return new Promise((resolve, reject) => {
    let settled = false;
    let clientReq: ClientRequest | null = null;

    const deadlineTimer = setTimeout(() => {
      fail(new Error(`请求超时 (${timeoutMs}ms)`));
    }, timeoutMs);

    function fail(err: Error) {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      if (clientReq && !clientReq.destroyed) {
        clientReq.destroy();
      }
      reject(err);
    }

    function succeed(status: number, text: string) {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      resolve({
        status,
        ok: status >= 200 && status < 300,
        text,
      });
    }

    const isHttps = parsed.protocol === 'https:';
    const rawHost =
      parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
        ? parsed.hostname.slice(1, -1)
        : parsed.hostname;
    const headers: Record<string, string> = {
      Accept: 'application/json',
      'User-Agent': 'LuyPage-Workspace/1.0',
      ...req.headers,
    };

    if (req.authMode === 'bearer' && req.credentials?.bearerToken) {
      headers.Authorization = `Bearer ${req.credentials.bearerToken}`;
    } else if (
      req.authMode === 'header' &&
      req.credentials?.headerName &&
      req.credentials?.headerValue
    ) {
      const hName = req.credentials.headerName.trim();
      if (!FORBIDDEN_CUSTOM_HEADERS.has(hName.toLowerCase())) {
        headers[hName] = req.credentials.headerValue;
      }
    }

    if (req.body !== undefined) {
      if (!headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }
      headers['Content-Length'] = String(Buffer.byteLength(req.body, 'utf8'));
    }

    const requestFn = isHttps ? httpsRequest : httpRequest;
    const tlsOpts = isHttps
      ? {
          ...(isIP(rawHost) === 0 ? { servername: rawHost } : {}),
          ...(req.credentials?.caCertPem ? { ca: req.credentials.caCertPem } : {}),
          ...(req.authMode === 'mtls_cert' &&
          req.credentials?.clientCertPem &&
          req.credentials?.clientKeyPem
            ? {
                cert: req.credentials.clientCertPem,
                key: req.credentials.clientKeyPem,
              }
            : {}),
        }
      : {};

    clientReq = requestFn(
      parsed,
      {
        method: req.method ?? 'GET',
        headers,
        timeout: timeoutMs,
        lookup: (_hostname, options, cb) => {
          if (typeof options === 'object' && options !== null && 'all' in options && options.all) {
            cb(null, [{ address: pinnedTarget.address, family: pinnedTarget.family }]);
            return;
          }
          cb(null, pinnedTarget.address, pinnedTarget.family);
        },
        ...tlsOpts,
      },
      res => {
        const declaredLength = res.headers['content-length'];
        if (declaredLength !== undefined) {
          const parsedLen = Number(declaredLength);
          if (Number.isFinite(parsedLen) && parsedLen > MAX_RESPONSE_BYTES) {
            res.destroy();
            fail(new Error('上游服务响应超过 2 MiB 安全上限'));
            return;
          }
        }

        const chunks: Buffer[] = [];
        let totalBytes = 0;

        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_RESPONSE_BYTES) {
            res.destroy();
            fail(new Error('上游服务响应超过 2 MiB 安全上限'));
            return;
          }
          chunks.push(chunk);
        });

        res.on('aborted', () => {
          fail(new Error('上游响应在传输完成前中断'));
        });

        res.on('error', err => {
          fail(err instanceof Error ? err : new Error(String(err)));
        });

        res.on('close', () => {
          if (!res.complete) {
            fail(new Error('上游连接在响应完整结束前意外断开'));
          }
        });

        res.on('end', () => {
          if (!res.complete) {
            fail(new Error('上游响应数据不完整'));
            return;
          }
          const status = res.statusCode ?? 0;
          succeed(status, Buffer.concat(chunks).toString('utf8'));
        });
      },
    );

    clientReq.on('timeout', () => {
      fail(new Error(`请求超时 (${timeoutMs}ms)`));
    });
    clientReq.on('error', err => {
      fail(err instanceof Error ? err : new Error(String(err)));
    });

    if (req.body !== undefined) {
      clientReq.write(req.body);
    }
    clientReq.end();
  });
};
