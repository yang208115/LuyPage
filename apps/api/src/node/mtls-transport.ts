import { lookup as dnsLookup } from 'node:dns/promises';
import { request as httpRequest, type ClientRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { isIP } from 'node:net';
import {
  assertSafeConnectorUrl,
  assertSafeResolvedIp,
  isPrivateOrLoopbackHost,
  matchesAllowedPrivateTarget,
  verifyWorkloadClientCredentials,
  type ServiceProvider,
  type WorkloadIdentityPolicy,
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

export type DnsLookupAllFn = (
  hostname: string,
) => Promise<readonly { address: string; family: number }[]>;

export interface MountedWorkloadMaterial {
  certPem: string | Buffer;
  keyPem: string | Buffer;
  caCertPem?: string | Buffer;
}

export interface NodeConnectorTransportOptions {
  workloadPolicy?: WorkloadIdentityPolicy;
  mountedWorkload?: MountedWorkloadMaterial;
  allowedPrivateHosts?: readonly string[];
  /**
   * Default `true`: private/loopback resolved IPs and private hostnames are rejected unless
   * explicitly matched in `allowedPrivateHosts` (P1-07 OWASP SSRF destination allowlist).
   */
  enforcePrivateAllowlist?: boolean;
  lookupFn?: DnsLookupAllFn;
}

async function resolveAndValidateTargetAddress(
  hostname: string,
  provider: ServiceProvider | undefined,
  options: NodeConnectorTransportOptions,
): Promise<{ address: string; family: 4 | 6 }> {
  const rawHost =
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
  const enforcePrivateAllowlist = options.enforcePrivateAllowlist ?? true;

  if (
    isPrivateOrLoopbackHost(rawHost) &&
    enforcePrivateAllowlist &&
    (!options.allowedPrivateHosts ||
      options.allowedPrivateHosts.length === 0 ||
      !matchesAllowedPrivateTarget(rawHost, null, options.allowedPrivateHosts))
  ) {
    if (isIP(rawHost) !== 0 || rawHost === 'localhost' || rawHost.endsWith('.localhost')) {
      throw new Error(
        `安全策略拦截：内网或回环目标 ${rawHost} 未列入服务端 LUYPAGE_ALLOWED_PRIVATE_HOSTS 授权白名单`,
      );
    }
  }

  const ipVer = isIP(rawHost);
  if (ipVer === 4 || ipVer === 6) {
    assertSafeResolvedIp(rawHost, provider, {
      hostname: rawHost,
      allowedPrivateHosts: options.allowedPrivateHosts,
      enforcePrivateAllowlist,
    });
    return { address: rawHost, family: ipVer };
  }

  const lookup: DnsLookupAllFn =
    options.lookupFn ?? (host => dnsLookup(host, { all: true, verbatim: true }));
  const resolved = await lookup(rawHost);
  if (!resolved.length) {
    throw new Error(`无法解析连接器主机域名：${rawHost}`);
  }
  // Validate EVERY returned A/AAAA record against SSRF, provider boundary & private allowlist
  for (const entry of resolved) {
    assertSafeResolvedIp(entry.address, provider, {
      hostname: rawHost,
      allowedPrivateHosts: options.allowedPrivateHosts,
      enforcePrivateAllowlist,
    });
  }
  const primary = resolved[0]!;
  return {
    address: primary.address,
    family: primary.family === 6 ? 6 : 4,
  };
}

/**
 * Node.js HTTP/HTTPS transport supporting:
 * - End-to-end wall-clock deadline covering DNS resolution, workload cert verification, TLS handshake & body stream
 * - Server-mounted (`mtls_workload`) or pinned-workload (`mtls_cert`) cryptographic identity & keypair verification
 * - Connect-time DNS A/AAAA validation, optional deployment private-host allowlist & socket IP pinning
 * - Full response lifecycle handling (abrupt disconnect, incomplete stream)
 * - Manual redirect refusal (no credential leakage) and 2 MiB streaming body cap.
 */
export function createNodeHttpsConnectorTransport(
  options: NodeConnectorTransportOptions = {},
): ConnectorTransport {
  return req => {
    const timeoutMs = req.timeoutMs ?? 12_000;

    return new Promise((resolve, reject) => {
      let settled = false;
      let clientReq: ClientRequest | null = null;

      // Start total wall-clock deadline BEFORE DNS lookup and async cert checks (P1-08)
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

      void (async () => {
        const safeUrl = assertSafeConnectorUrl(req.url, req.provider);
        const parsed = new URL(safeUrl);

        let effectiveClientCert: string | Buffer | undefined;
        let effectiveClientKey: string | Buffer | undefined;
        let effectiveCaCert: string | Buffer | undefined = req.credentials?.caCertPem;

        if (req.authMode === 'mtls_workload') {
          if (!options.mountedWorkload?.certPem || !options.mountedWorkload?.keyPem) {
            throw new Error(
              '服务端尚未挂载受控只读 workload 证书（LUYPAGE_WORKLOAD_CERT_PATH / LUYPAGE_WORKLOAD_KEY_PATH）',
            );
          }
          await verifyWorkloadClientCredentials(
            {
              clientCertPem: String(options.mountedWorkload.certPem),
              clientKeyPem: String(options.mountedWorkload.keyPem),
            },
            options.workloadPolicy,
          );
          effectiveClientCert = options.mountedWorkload.certPem;
          effectiveClientKey = options.mountedWorkload.keyPem;
          if (!effectiveCaCert && options.mountedWorkload.caCertPem) {
            effectiveCaCert = options.mountedWorkload.caCertPem;
          }
        } else if (req.authMode === 'mtls_cert') {
          await verifyWorkloadClientCredentials(
            {
              clientCertPem: req.credentials?.clientCertPem,
              clientKeyPem: req.credentials?.clientKeyPem,
            },
            options.workloadPolicy,
          );
          effectiveClientCert = req.credentials!.clientCertPem!;
          effectiveClientKey = req.credentials!.clientKeyPem!;
        }

        if (settled) return;

        const pinnedTarget = await resolveAndValidateTargetAddress(
          parsed.hostname,
          req.provider,
          options,
        );

        if (settled) return;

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
              ...(effectiveCaCert ? { ca: effectiveCaCert } : {}),
              ...(effectiveClientCert && effectiveClientKey
                ? {
                    cert: effectiveClientCert,
                    key: effectiveClientKey,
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
            lookup: (_hostname, lookupOpts, cb) => {
              if (
                typeof lookupOpts === 'object' &&
                lookupOpts !== null &&
                'all' in lookupOpts &&
                lookupOpts.all
              ) {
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
      })().catch(err => {
        fail(err instanceof Error ? err : new Error(String(err)));
      });
    });
  };
}

export const nodeHttpsConnectorTransport: ConnectorTransport =
  createNodeHttpsConnectorTransport();
