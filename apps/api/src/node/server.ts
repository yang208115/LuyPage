import { lookup as dnsLookup } from 'node:dns/promises';
import { existsSync, readdirSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { createServer as createHttpServer, type Server as HttpServer } from 'node:http';
import { createServer as createHttpsServer, request as httpsRequest, type Server as HttpsServer } from 'node:https';
import { isIP } from 'node:net';
import path from 'node:path';
import { createAdaptorServer } from '@hono/node-server';
import {
  parseHostAllowlist,
  verifyWorkloadClientCredentials,
  type WorkloadIdentityPolicy,
} from '@luypage/contracts';
import {
  assertStrongMasterKey,
  rotateVaultSecrets,
  scrubNonCompliantConnections,
  syncServiceConnection,
  verifyVaultDecryptableReadOnly,
} from '@luypage/persistence';
import { createApp } from '../app';
import type { IconRegion } from '../icons';
import { createNodeIconCache } from './icon-cache';
import { RevocationGuard } from './luyca-guard';
import { createNodeAuthMiddleware, registerNodePublicRoutes } from './mtls-auth';
import { createNodeHttpsConnectorTransport } from './mtls-transport';
import { SqliteD1Database } from './sqlite-d1';
import { createDockerSubscriptionTrafficReader } from './subscription-traffic';

export interface LuyPageNodeServerConfig {
  host: string;
  port: number;
  authMode: 'mtls' | 'local';
  appOrigin: string;
  ownerDisplayName: string;
  iconRegion?: IconRegion;
  masterKey?: string;
  previousMasterKey?: string;
  directConnectOrigins?: string[];
  allowedPrivateHosts?: string[];
  connectorPollCheckMs?: number;
  backupIntervalMs?: number;
  dbPath: string;
  migrationsDir: string;
  staticDir: string;
  subscriptionTraffic?: {
    socketPath: string;
    container: string;
    apiUrl: string;
  };
  tls?: {
    certPem: string | Buffer;
    keyPem: string | Buffer;
    identityCaPem: string | Buffer;
  };
  workload?: {
    expectedIdentityId?: string;
    certPem?: string | Buffer;
    keyPem?: string | Buffer;
    caCertPem?: string | Buffer;
  };
  luyca?: {
    revocationPubkeyBase64: string;
    revocationCachePath: string;
    trustDomain?: string;
    webhookToken?: string;
    revocationsPollUrl?: string;
    pollRootCaPem?: string | Buffer;
    pollIntervalMs?: number;
  };
}

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const MAX_POLL_RESPONSE_BYTES = 2 * 1024 * 1024;

export function parseApprovedDirectOrigins(rawOrigins: string[] | string | undefined): string[] {
  const list =
    typeof rawOrigins === 'string'
      ? rawOrigins.split(',').map(s => s.trim()).filter(Boolean)
      : (rawOrigins ?? []).map(s => s.trim()).filter(Boolean);

  const normalized: string[] = [];
  for (const item of list) {
    let parsed: URL;
    try {
      parsed = new URL(item);
    } catch {
      throw new Error(`Invalid LUYPAGE_DIRECT_CONNECT_ORIGINS entry: "${item}"`);
    }
    if (
      !['https:', 'http:'].includes(parsed.protocol) ||
      parsed.username ||
      parsed.password ||
      parsed.pathname !== '/' ||
      parsed.search ||
      parsed.hash
    ) {
      throw new Error(
        `LUYPAGE_DIRECT_CONNECT_ORIGINS must contain bare HTTP(S) origins without path or credentials: "${item}"`,
      );
    }
    if (!normalized.includes(parsed.origin)) {
      normalized.push(parsed.origin);
    }
  }
  return normalized;
}

export function buildHtmlContentSecurityPolicy(directOrigins: string[] = []): string {
  const connectSources = ["'self'", ...directOrigins].join(' ');
  return [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob:",
    `connect-src ${connectSources}`,
    "frame-ancestors 'none'",
    "base-uri 'none'",
    "form-action 'self'",
  ].join('; ');
}

function fetchTextWithCa(
  urlStr: string,
  caPem?: string | Buffer,
  timeoutMs = 10_000,
): Promise<string> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let req: ReturnType<typeof httpsRequest> | null = null;
    const parsed = new URL(urlStr);

    const deadlineTimer = setTimeout(() => {
      fail(new Error(`Request timed out (${timeoutMs}ms)`));
    }, timeoutMs);

    function fail(err: Error) {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      if (req && !req.destroyed) req.destroy();
      reject(err);
    }

    function succeed(text: string) {
      if (settled) return;
      settled = true;
      clearTimeout(deadlineTimer);
      resolve(text);
    }

    void (async () => {
      const rawHost =
        parsed.hostname.startsWith('[') && parsed.hostname.endsWith(']')
          ? parsed.hostname.slice(1, -1)
          : parsed.hostname;
      let pinnedAddr = rawHost;
      let pinnedFamily: 4 | 6 = isIP(rawHost) === 6 ? 6 : 4;
      if (isIP(rawHost) === 0) {
        const resolved = await dnsLookup(rawHost, { all: true, verbatim: true });
        if (!resolved.length) throw new Error(`Cannot resolve ${rawHost}`);
        pinnedAddr = resolved[0]!.address;
        pinnedFamily = resolved[0]!.family === 6 ? 6 : 4;
      }
      if (settled) return;

      req = httpsRequest(
        parsed,
        {
          method: 'GET',
          timeout: timeoutMs,
          ...(isIP(rawHost) === 0 ? { servername: rawHost } : {}),
          ...(caPem ? { ca: caPem } : {}),
          lookup: (_h, opts, cb) => {
            if (typeof opts === 'object' && opts !== null && 'all' in opts && opts.all) {
              cb(null, [{ address: pinnedAddr, family: pinnedFamily }]);
              return;
            }
            cb(null, pinnedAddr, pinnedFamily);
          },
        },
        res => {
          if (!res.statusCode || res.statusCode < 200 || res.statusCode >= 300) {
            res.resume();
            fail(new Error(`HTTP ${res.statusCode ?? 0}`));
            return;
          }
          const chunks: Buffer[] = [];
          let totalBytes = 0;
          res.on('data', (chunk: Buffer) => {
            totalBytes += chunk.length;
            if (totalBytes > MAX_POLL_RESPONSE_BYTES) {
              res.destroy();
              fail(new Error('Revocation poll response exceeded 2 MiB safety cap'));
              return;
            }
            chunks.push(chunk);
          });
          res.on('aborted', () => fail(new Error('Revocation poll stream aborted')));
          res.on('error', err => fail(err instanceof Error ? err : new Error(String(err))));
          res.on('close', () => {
            if (!res.complete) {
              fail(new Error('Revocation poll connection closed before response completed'));
            }
          });
          res.on('end', () => {
            if (!res.complete) {
              fail(new Error('Revocation poll response incomplete'));
              return;
            }
            succeed(Buffer.concat(chunks).toString('utf8'));
          });
        },
      );

      req.on('timeout', () => fail(new Error('Request timed out')));
      req.on('error', err => fail(err instanceof Error ? err : new Error(String(err))));
      req.end();
    })().catch(err => fail(err instanceof Error ? err : new Error(String(err))));
  });
}

function performRotatingSqliteBackup(sqliteDb: SqliteD1Database, dbPath: string): void {
  if (dbPath === ':memory:') return;
  const backupDir = path.join(path.dirname(path.resolve(dbPath)), 'backups');
  const stamp = new Date().toISOString().slice(0, 10);
  const dest = path.join(backupDir, `luypage-${stamp}.db`);
  if (!existsSync(dest)) {
    sqliteDb.backupTo(dest);
  }
  if (existsSync(backupDir)) {
    const files = readdirSync(backupDir)
      .filter(f => /^luypage-\d{4}-\d{2}-\d{2}\.db$/.test(f))
      .sort((a, b) => b.localeCompare(a));
    for (const old of files.slice(7)) {
      try {
        unlinkSync(path.join(backupDir, old));
      } catch {
        /* ignore cleanup race */
      }
    }
  }
}

export interface RunningLuyPageNodeServer {
  server: HttpServer | HttpsServer;
  sqliteDb: SqliteD1Database;
  luycaGuard?: RevocationGuard;
  port: number;
  close: () => Promise<void>;
}

export async function startLuyPageNodeServer(
  config: LuyPageNodeServerConfig,
): Promise<RunningLuyPageNodeServer> {
  if (config.authMode === 'local' && !['127.0.0.1', 'localhost', '::1'].includes(config.host)) {
    throw new Error(
      `Refusing to bind unauthenticated local mode to non-loopback host "${config.host}". Use authMode="mtls" for VPS exposure.`,
    );
  }
  if (config.authMode === 'mtls' && (!config.tls || !config.luyca)) {
    throw new Error('authMode="mtls" requires both TLS certificates and LuyCA revocation guard configuration.');
  }
  if (config.authMode === 'mtls' && config.masterKey !== undefined) {
    assertStrongMasterKey(config.masterKey, false);
  }

  const approvedDirectOrigins = parseApprovedDirectOrigins(config.directConnectOrigins);
  const allowedPrivateHosts = parseHostAllowlist(config.allowedPrivateHosts);
  const htmlCsp = buildHtmlContentSecurityPolicy(approvedDirectOrigins);

  // Build dedicated readonly workload identity policy (P0-01)
  const expectedTrustDomain = config.luyca?.trustDomain?.trim() || 'luyca.internal';
  const identityCaPem = config.tls?.identityCaPem
    ? String(config.tls.identityCaPem)
    : undefined;
  const pinnedIdentityId = config.workload?.expectedIdentityId?.trim() || undefined;
  const hasServerMountedCert = Boolean(config.workload?.certPem && config.workload?.keyPem);

  if (hasServerMountedCert) {
    if (!pinnedIdentityId) {
      throw new Error(
        'Refusing to start with server-mounted workload certificate without explicit LUYPAGE_WORKLOAD_IDENTITY_ID (workload.expectedIdentityId) independent identity pinning.',
      );
    }
    await verifyWorkloadClientCredentials(
      {
        clientCertPem: String(config.workload!.certPem),
        clientKeyPem: String(config.workload!.keyPem),
      },
      {
        expectedTrustDomain,
        expectedIdentityId: pinnedIdentityId,
        requirePinnedIdentity: true,
        identityCaPem,
      },
    );
  }

  const workloadPolicy: WorkloadIdentityPolicy = {
    expectedTrustDomain,
    expectedIdentityId: pinnedIdentityId,
    requirePinnedIdentity: config.authMode === 'mtls',
    identityCaPem,
    hasServerMountedCert,
  };

  // P1-07: Default-deny unlisted private targets in production mtls mode; in local dev mode default to loopback unless allowlist is explicitly provided
  const effectiveAllowedPrivateHosts =
    config.authMode === 'local' && allowedPrivateHosts.length === 0
      ? ['127.0.0.1', 'localhost', '::1']
      : allowedPrivateHosts;

  const serverConnectorTransport = createNodeHttpsConnectorTransport({
    workloadPolicy,
    mountedWorkload: hasServerMountedCert
      ? {
          certPem: config.workload!.certPem!,
          keyPem: config.workload!.keyPem!,
          caCertPem: config.workload?.caCertPem ?? config.luyca?.pollRootCaPem,
        }
      : undefined,
    allowedPrivateHosts: effectiveAllowedPrivateHosts,
    enforcePrivateAllowlist: true,
  });

  const sqliteDb = new SqliteD1Database(config.dbPath);
  try {
    sqliteDb.applyMigrations(config.migrationsDir);

    const effectiveMasterKey =
      config.masterKey?.trim() ||
      (config.authMode === 'local' ? 'luypage-local-dev-master-key-32b' : '');

    if (effectiveMasterKey) {
      // 0. P0-#20: Strictly READ-ONLY decryptability preflight BEFORE any rotation or scrubber!
      // If LUYPAGE_MASTER_KEY is misconfigured (or LUYPAGE_PREVIOUS_MASTER_KEY was omitted during rotation),
      // abort startup immediately while leaving all stored ciphertexts, snapshots, and indexes 100% intact.
      await verifyVaultDecryptableReadOnly(
        sqliteDb.asD1(),
        effectiveMasterKey,
        config.previousMasterKey,
        config.authMode === 'local',
      );

      // 1. P1-#20: Automatically complete vault key rotation & single-key verification on startup
      if (config.previousMasterKey?.trim()) {
        const rot = await rotateVaultSecrets(
          sqliteDb.asD1(),
          effectiveMasterKey,
          config.previousMasterKey,
          config.authMode === 'local',
        );
        if (rot.rotatedConnections > 0 || rot.rotatedAiSettings > 0) {
          console.info(
            JSON.stringify({
              event: 'vault_secrets_rotated',
              ...rot,
            }),
          );
        }
      }
      // 2. P0-#01: Scan decrypted connections and disable + scrub ONLY verified policy-violating mTLS credentials
      const scrubbed = await scrubNonCompliantConnections(
        sqliteDb.asD1(),
        effectiveMasterKey,
        config.previousMasterKey,
        workloadPolicy,
      );
      if (scrubbed.scrubbedIds.length > 0) {
        console.warn(
          JSON.stringify({
            event: 'scrubbed_non_compliant_connections',
            ids: scrubbed.scrubbedIds,
          }),
        );
      }
    }
  } catch (startupErr) {
    sqliteDb.close();
    throw startupErr;
  }

  const effectiveMasterKey =
    config.masterKey?.trim() ||
    (config.authMode === 'local' ? 'luypage-local-dev-master-key-32b' : '');

  let luycaGuard: RevocationGuard | undefined;
  if (config.luyca) {
    luycaGuard = new RevocationGuard({
      trustedPublicKeyBase64: config.luyca.revocationPubkeyBase64,
      cacheFilePath: config.luyca.revocationCachePath,
      trustDomain: config.luyca.trustDomain,
    });
    await luycaGuard.loadFromDisk();
  }

  const pollOnce = async () => {
    if (!luycaGuard || !config.luyca?.revocationsPollUrl) return;
    try {
      const raw = await fetchTextWithCa(
        config.luyca.revocationsPollUrl,
        config.luyca.pollRootCaPem,
      );
      await luycaGuard.ingestEnvelope(raw);
    } catch (err) {
      console.warn(
        JSON.stringify({
          event: 'luyca_revocation_poll_failed',
          message: err instanceof Error ? err.message : String(err),
        }),
      );
    }
  };
  if (luycaGuard && !luycaGuard.getSnapshot() && config.luyca?.revocationsPollUrl) {
    await pollOnce();
  }

  let resolvedOrigin = config.appOrigin;

  const authMiddleware = createNodeAuthMiddleware(
    () => sqliteDb.asD1(),
    () => resolvedOrigin,
    {
      mode: config.authMode,
      ownerDisplayName: config.ownerDisplayName,
      luycaGuard,
      webhookToken: config.luyca?.webhookToken,
      masterKey: config.masterKey,
      previousMasterKey: config.previousMasterKey,
      connectorTransport: serverConnectorTransport,
      workloadPolicy,
    },
  );

  const iconCache = createNodeIconCache(config.dbPath, sqliteDb.sqlite, config.iconRegion);
  const app = createApp(authMiddleware, {
    iconCache,
    subscriptionTraffic: createDockerSubscriptionTrafficReader(config.subscriptionTraffic ?? {
      socketPath: '/var/run/docker.sock',
      container: 'sub-store',
      apiUrl: 'http://127.0.0.1:3000/api',
    }),
    registerPublicRoutes: hono =>
      registerNodePublicRoutes(hono, {
        mode: config.authMode,
        luycaGuard,
        webhookToken: config.luyca?.webhookToken,
      }),
  });

  // Static SPA asset hosting for production self-hosted VPS deployment
  const staticRoot = path.resolve(config.staticDir);
  if (existsSync(staticRoot)) {
    app.on(['GET', 'HEAD'], '*', c => {
      if (c.req.path.startsWith('/api/')) {
        return c.notFound();
      }
      const relative = c.req.path === '/' ? 'index.html' : c.req.path.replace(/^\/+/, '');
      const candidate = path.resolve(staticRoot, relative);
      if (!candidate.startsWith(staticRoot + path.sep) && candidate !== staticRoot) {
        return c.text('Forbidden', 403);
      }

      let fileToServe = candidate;
      let isImmutableAsset = c.req.path.startsWith('/assets/');
      if (!existsSync(fileToServe) || !statSync(fileToServe).isFile()) {
        if (path.extname(relative) !== '') {
          return c.text('Not Found', 404);
        }
        fileToServe = path.join(staticRoot, 'index.html');
        isImmutableAsset = false;
        if (!existsSync(fileToServe)) {
          return c.text('Frontend build not found. Run `pnpm build` first.', 404);
        }
      }

      const ext = path.extname(fileToServe).toLowerCase();
      const contentType = MIME_TYPES[ext] ?? 'application/octet-stream';
      const body = c.req.method === 'HEAD' ? null : readFileSync(fileToServe);
      const headers: Record<string, string> = {
        'Content-Type': contentType,
        'Cache-Control': isImmutableAsset ? 'public, max-age=31536000, immutable' : 'no-cache',
        'X-Content-Type-Options': 'nosniff',
        'X-Frame-Options': 'DENY',
        'Referrer-Policy': 'no-referrer',
      };
      if (ext === '.html') {
        headers['Content-Security-Policy'] = htmlCsp;
      }
      return new Response(body, {
        status: 200,
        headers,
      });
    });
  }

  const server =
    config.authMode === 'mtls' && config.tls
      ? createAdaptorServer({
          fetch: app.fetch,
          createServer: createHttpsServer,
          serverOptions: {
            cert: config.tls.certPem,
            key: config.tls.keyPem,
            ca: config.tls.identityCaPem,
            requestCert: true,
            rejectUnauthorized: false,
            minVersion: 'TLSv1.3',
          },
        })
      : createAdaptorServer({
          fetch: app.fetch,
          createServer: createHttpServer,
        });

  await new Promise<void>((resolve, reject) => {
    server.once('error', reject);
    server.listen(config.port, config.host, () => {
      server.off('error', reject);
      resolve();
    });
  });

  const addr = server.address();
  const actualPort = typeof addr === 'object' && addr ? addr.port : config.port;
  if (!resolvedOrigin) {
    const proto = config.authMode === 'mtls' ? 'https' : 'http';
    resolvedOrigin = `${proto}://${config.host}:${actualPort}`;
  }

  let pollTimer: NodeJS.Timeout | null = null;
  if (luycaGuard && config.luyca?.revocationsPollUrl) {
    const intervalMs = config.luyca.pollIntervalMs ?? 60_000;
    pollTimer = setInterval(() => void pollOnce(), intervalMs);
    pollTimer.unref();
  }

  let backupTimer: NodeJS.Timeout | null = null;
  if (config.dbPath !== ':memory:') {
    const backupMs = config.backupIntervalMs ?? 12 * 3600_000;
    backupTimer = setInterval(() => {
      try {
        performRotatingSqliteBackup(sqliteDb, config.dbPath);
      } catch (err) {
        console.warn(
          JSON.stringify({
            event: 'sqlite_backup_failed',
            message: err instanceof Error ? err.message : String(err),
          }),
        );
      }
    }, backupMs);
    backupTimer.unref();
  }

  let connectorTimer: NodeJS.Timeout | null = null;
  if (effectiveMasterKey) {
    const checkMs = config.connectorPollCheckMs ?? 30_000;
    let syncing = false;
    const runScheduledSync = async () => {
      if (syncing) return;
      syncing = true;
      try {
        const d1 = sqliteDb.asD1();
        const dueRes = await d1
          .prepare(
            `SELECT owner_id, id, poll_interval_sec, last_sync_at
             FROM service_connections
             WHERE enabled = 1`,
          )
          .all<{ owner_id: string; id: string; poll_interval_sec: number; last_sync_at: string | null }>();
        const nowMs = Date.now();
        for (const conn of dueRes.results) {
          const lastMs = conn.last_sync_at ? Date.parse(conn.last_sync_at) : 0;
          if (!lastMs || nowMs - lastMs >= conn.poll_interval_sec * 1000) {
            await syncServiceConnection(
              d1,
              conn.owner_id,
              conn.id,
              effectiveMasterKey,
              serverConnectorTransport,
              config.previousMasterKey,
              workloadPolicy,
            ).catch(() => undefined);
          }
        }
      } finally {
        syncing = false;
      }
    };
    connectorTimer = setInterval(() => void runScheduledSync(), checkMs);
    connectorTimer.unref();
  }

  const close = async () => {
    if (backupTimer) {
      clearInterval(backupTimer);
      backupTimer = null;
    }
    if (connectorTimer) {
      clearInterval(connectorTimer);
      connectorTimer = null;
    }
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
    await new Promise<void>(resolve => server.close(() => resolve()));
    await iconCache.close();
    sqliteDb.close();
  };

  return {
    server: server as HttpServer | HttpsServer,
    sqliteDb,
    luycaGuard,
    port: actualPort,
    close,
  };
}

export function loadConfigFromEnv(env: Record<string, string | undefined> = process.env): LuyPageNodeServerConfig {
  const authMode = (env.LUYPAGE_AUTH_MODE ?? 'mtls') === 'local' ? 'local' : 'mtls';
  const host = env.LUYPAGE_HOST ?? (authMode === 'local' ? '127.0.0.1' : '0.0.0.0');
  const port = Number(env.LUYPAGE_PORT ?? 5890);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid LUYPAGE_PORT: ${env.LUYPAGE_PORT}`);
  }

  const dataDir = path.resolve(env.LUYPAGE_DATA_DIR ?? './data');
  const dbPath = env.LUYPAGE_DB_PATH ?? path.join(dataDir, 'luypage.db');
  const migrationsDir = path.resolve(env.LUYPAGE_MIGRATIONS_DIR ?? './packages/persistence/migrations');
  const staticDir = path.resolve(env.LUYPAGE_STATIC_DIR ?? './apps/web/dist');
  const subscriptionTraffic = {
    socketPath: env.LUYPAGE_DOCKER_SOCKET_PATH?.trim() || '/var/run/docker.sock',
    container: env.LUYPAGE_SUB_STORE_CONTAINER?.trim() || 'sub-store',
    apiUrl: env.LUYPAGE_SUB_STORE_API?.trim() || 'http://127.0.0.1:3000/api',
  };
  const appOrigin = env.APP_ORIGIN ?? (authMode === 'local' ? `http://${host}:${port}` : '');
  const ownerDisplayName = env.LUYPAGE_OWNER_NAME ?? '运阳';
  const iconRegion = env.LUYPAGE_ICON_REGION?.trim() || 'global';
  if (iconRegion !== 'global' && iconRegion !== 'cn') {
    throw new Error('LUYPAGE_ICON_REGION must be global or cn');
  }
  const masterKey = env.LUYPAGE_MASTER_KEY;
  const previousMasterKey = env.LUYPAGE_PREVIOUS_MASTER_KEY;
  const directConnectOrigins = parseApprovedDirectOrigins(env.LUYPAGE_DIRECT_CONNECT_ORIGINS);
  const allowedPrivateHosts = parseHostAllowlist(env.LUYPAGE_ALLOWED_PRIVATE_HOSTS);

  const workloadCertPath = env.LUYPAGE_WORKLOAD_CERT_PATH?.trim();
  const workloadKeyPath = env.LUYPAGE_WORKLOAD_KEY_PATH?.trim();
  if (Boolean(workloadCertPath) !== Boolean(workloadKeyPath)) {
    throw new Error(
      'LUYPAGE_WORKLOAD_CERT_PATH and LUYPAGE_WORKLOAD_KEY_PATH must be provided together.',
    );
  }
  const explicitWorkloadId = env.LUYPAGE_WORKLOAD_IDENTITY_ID?.trim();
  if (workloadCertPath && workloadKeyPath && !explicitWorkloadId) {
    throw new Error(
      'LUYPAGE_WORKLOAD_IDENTITY_ID is required when LUYPAGE_WORKLOAD_CERT_PATH is configured (independent workload identity pinning).',
    );
  }
  const workload =
    explicitWorkloadId || (workloadCertPath && workloadKeyPath)
      ? {
          expectedIdentityId: explicitWorkloadId || undefined,
          ...(workloadCertPath && workloadKeyPath
            ? {
                certPem: readFileSync(workloadCertPath),
                keyPem: readFileSync(workloadKeyPath),
              }
            : {}),
          ...(env.LUYPAGE_WORKLOAD_CA_PATH?.trim()
            ? { caCertPem: readFileSync(env.LUYPAGE_WORKLOAD_CA_PATH.trim()) }
            : {}),
        }
      : undefined;

  if (authMode === 'local') {
    return {
      host,
      port,
      authMode,
      appOrigin,
      ownerDisplayName,
      iconRegion,
      masterKey,
      previousMasterKey,
      directConnectOrigins,
      allowedPrivateHosts,
      workload,
      dbPath,
      migrationsDir,
      staticDir,
      subscriptionTraffic,
    };
  }

  if (!appOrigin) {
    throw new Error('APP_ORIGIN (e.g. https://page.int.lyuy.top) is required when LUYPAGE_AUTH_MODE=mtls');
  }
  if (!masterKey || !masterKey.trim()) {
    throw new Error('LUYPAGE_MASTER_KEY (at least 32 random bytes) is required when LUYPAGE_AUTH_MODE=mtls');
  }
  assertStrongMasterKey(masterKey, false);

  const certPath = env.LUYPAGE_TLS_CERT_PATH;
  const keyPath = env.LUYPAGE_TLS_KEY_PATH;
  const identityCaPath = env.LUYPAGE_IDENTITY_CA_PATH;
  const revocationPubkey = env.LUYCA_REVOCATION_PUBKEY;
  if (!certPath || !keyPath || !identityCaPath || !revocationPubkey) {
    throw new Error(
      'Missing required mTLS settings: LUYPAGE_TLS_CERT_PATH, LUYPAGE_TLS_KEY_PATH, LUYPAGE_IDENTITY_CA_PATH, LUYCA_REVOCATION_PUBKEY',
    );
  }

  return {
    host,
    port,
    authMode,
    appOrigin,
    ownerDisplayName,
    iconRegion,
    masterKey,
    previousMasterKey,
    directConnectOrigins,
    allowedPrivateHosts,
    workload,
    dbPath,
    migrationsDir,
    staticDir,
    subscriptionTraffic,
    tls: {
      certPem: readFileSync(certPath),
      keyPem: readFileSync(keyPath),
      identityCaPem: readFileSync(identityCaPath),
    },
    luyca: {
      revocationPubkeyBase64: revocationPubkey,
      revocationCachePath: env.LUYCA_REVOCATION_CACHE_PATH ?? path.join(dataDir, 'luyca-revocations.json'),
      trustDomain: env.LUYCA_TRUST_DOMAIN ?? 'luyca.internal',
      webhookToken: env.LUYCA_WEBHOOK_TOKEN,
      revocationsPollUrl: env.LUYCA_REVOCATIONS_URL,
      pollRootCaPem: env.LUYCA_TLS_ROOT_CA_PATH ? readFileSync(env.LUYCA_TLS_ROOT_CA_PATH) : undefined,
    },
  };
}
