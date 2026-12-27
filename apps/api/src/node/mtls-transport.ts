import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import type { ConnectorTransport } from '@luypage/persistence';

/**
 * Node.js HTTP/HTTPS transport supporting per-connection custom Root CA trust
 * and native mTLS client certificates (PEM) for LuyCA & NekOps connections.
 */
export const nodeHttpsConnectorTransport: ConnectorTransport = req =>
  new Promise((resolve, reject) => {
    const parsed = new URL(req.url);
    const isHttps = parsed.protocol === 'https:';
    const headers: Record<string, string> = {
      Accept: 'application/json',
      ...req.headers,
    };
    if (req.authMode === 'bearer' && req.credentials?.bearerToken) {
      headers.Authorization = `Bearer ${req.credentials.bearerToken}`;
    }
    if (req.body !== undefined) {
      if (!headers['Content-Type']) {
        headers['Content-Type'] = 'application/json';
      }
      headers['Content-Length'] = String(Buffer.byteLength(req.body, 'utf8'));
    }

    const requestFn = isHttps ? httpsRequest : httpRequest;
    const tlsOpts =
      isHttps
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
        res.on('data', (chunk: Buffer) => chunks.push(chunk));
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
