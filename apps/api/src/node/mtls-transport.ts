import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { assertSafeConnectorUrl } from '@luypage/contracts';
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

/**
 * Node.js HTTP/HTTPS transport supporting per-connection custom Root CA trust,
 * native mTLS client certificates (PEM), custom auth headers, SSRF metadata blocking,
 * manual redirect refusal (no credential leakage), and 2 MiB body cap.
 */
export const nodeHttpsConnectorTransport: ConnectorTransport = req =>
  new Promise((resolve, reject) => {
    let safeUrl: string;
    try {
      safeUrl = assertSafeConnectorUrl(req.url);
    } catch (err) {
      reject(err);
      return;
    }

    const parsed = new URL(safeUrl);
    const isHttps = parsed.protocol === 'https:';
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

    const clientReq = requestFn(
      parsed,
      {
        method: req.method ?? 'GET',
        headers,
        timeout: req.timeoutMs ?? 12_000,
        ...tlsOpts,
      },
      res => {
        const chunks: Buffer[] = [];
        let totalBytes = 0;
        res.on('data', (chunk: Buffer) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_RESPONSE_BYTES) {
            clientReq.destroy(new Error('上游服务响应超过 2 MiB 安全上限'));
            return;
          }
          chunks.push(chunk);
        });
        res.on('end', () => {
          const status = res.statusCode ?? 0;
          resolve({
            status,
            ok: status >= 200 && status < 300,
            text: Buffer.concat(chunks).toString('utf8'),
          });
        });
      },
    );

    clientReq.on('timeout', () => {
      clientReq.destroy(new Error(`请求超时 (${req.timeoutMs ?? 12_000}ms)`));
    });
    clientReq.on('error', reject);
    if (req.body !== undefined) {
      clientReq.write(req.body);
    }
    clientReq.end();
  });
