import {
  AppError,
  assertSafeConnectorUrl,
  FIXED_PROVIDER_HOSTS,
  isPrivateOrLoopbackHost,
  isValidIsoDate,
  matchesAllowedPrivateTarget,
  searchKey,
  SERVICE_PROVIDERS,
  SINGLETON_PROVIDERS,
  verifyWorkloadClientCredentials,
  type CloudflareSnapshot,
  type GithubThread,
  type CloudflareZoneSummary,
  type ConnectionAuthMode,
  type ConnectionStatus,
  type CustomHttpEvaluatedMetric,
  type CustomHttpMetricField,
  type CustomHttpSnapshot,
  type GithubIssueItem,
  type GithubPrItem,
  type GithubRepoStatus,
  type GithubSnapshot,
  type HubTargetView,
  type InboxActionInput,
  type InboxCounts,
  type InboxItem,
  type InboxPage,
  type InboxQuery,
  type InboxSeverity,
  type InboxSource,
  type IndexedResourceItem,
  type IntegrationsOverview,
  type LuycaCaSummary,
  type LuycaCertSummary,
  type LuycaIdentitySummary,
  type LuycaSnapshot,
  type LuycaTemplateSummary,
  type MetapiAccountSummary,
  type MetapiRouteSummary,
  type MetapiSiteSummary,
  type MetapiSnapshot,
  type MutationResult,
  type NekopsAssetSnapshot,
  type NekopsMonitorSnapshot,
  type NekopsNodeSnapshot,
  type NekopsSnapshot,
  type SaveServiceConnectionInput,
  type ServiceConnection,
  type ServiceConnectionConfig,
  type ServiceCredentialSummary,
  type ServiceCredentialsInput,
  type ServiceProvider,
  type Sub2apiSnapshot,
  type SubsetSyncState,
  type VersionInput,
  type WorkloadIdentityPolicy,
  type WorkloadPolicySummary,
} from '@luypage/contracts';
import {
  decryptCredentials,
  encryptCredentials,
  hasAnyCredential,
  sanitizeUpstreamError,
  summarizeCredentials,
} from './crypto-vault';
import { conflict, missing, mutate, statement, type SqlValue } from './database';
import { readAccountUsage, quotaChecks } from './cloudflare-usage';
import { fetchThreads, githubHeaders } from './github-inbox';
import { pullSub2apiSnapshot } from './sub2api';

export interface ConnectorRequestOptions {
  url: string;
  provider?: ServiceProvider;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  authMode: ConnectionAuthMode;
  credentials?: ServiceCredentialsInput;
  timeoutMs?: number;
}

export interface ConnectorResponse {
  status: number;
  ok: boolean;
  text: string;
}

export type ConnectorTransport = (req: ConnectorRequestOptions) => Promise<ConnectorResponse>;

const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;
const MAX_CLOUDFLARE_ZONE_PAGES = 50; // Up to 2,500 zones before partial/truncated safeguard
const FORBIDDEN_CUSTOM_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'cookie',
]);

async function readBoundedResponseText(res: Response, maxBytes: number): Promise<string> {
  const declared = res.headers.get('content-length');
  if (declared !== null) {
    const parsedLen = Number(declared);
    if (Number.isFinite(parsedLen) && parsedLen > maxBytes) {
      await res.body?.cancel().catch(() => undefined);
      throw new Error('上游服务响应超过 2 MiB 安全上限');
    }
  }
  if (!res.body) return '';
  const reader = res.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new Error('上游服务响应超过 2 MiB 安全上限');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(merged);
}

export interface FetchConnectorTransportOptions {
  /**
   * Explicit outbound host/IP/CIDR allowlist for runtimes without connect-time DNS IP pinning (P1-07).
   * Fixed official endpoints (`api.github.com`, `api.cloudflare.com`) are permitted over HTTPS;
   * all other custom or private destinations MUST match `allowedHosts` (or `allowedPrivateHosts`).
   */
  allowedHosts?: readonly string[];
  allowedPrivateHosts?: readonly string[];
  allowPrivateHttp?: boolean;
}

export function createFetchConnectorTransport(
  options: FetchConnectorTransportOptions = {},
): ConnectorTransport {
  return async req => {
    const safeUrl = assertSafeConnectorUrl(req.url, req.provider);
    if (
      req.authMode === 'mtls_workload' ||
      req.authMode === 'mtls_cert' ||
      req.credentials?.clientCertPem ||
      req.credentials?.clientKeyPem
    ) {
      throw new AppError(
        'MTLS_REQUIRES_NODE_HOST',
        'mTLS 客户端证书连接仅在自有 VPS Node.js 宿主下支持。',
        501,
      );
    }

    const parsed = new URL(safeUrl);
    const fixedOfficialHost = req.provider ? FIXED_PROVIDER_HOSTS[req.provider] : undefined;
    const isFixedOfficialTarget =
      Boolean(fixedOfficialHost) &&
      parsed.protocol === 'https:' &&
      parsed.hostname.toLowerCase() === fixedOfficialHost;

    if (!isFixedOfficialTarget) {
      const combinedAllowlist = [
        ...(options.allowedHosts ?? []),
        ...(options.allowedPrivateHosts ?? []),
      ];
      const isPrivateHost = isPrivateOrLoopbackHost(parsed.hostname);
      if (
        combinedAllowlist.length === 0 ||
        !matchesAllowedPrivateTarget(parsed.hostname, null, combinedAllowlist)
      ) {
        throw new AppError(
          'CONNECTOR_TARGET_FORBIDDEN',
          isPrivateHost
            ? `Fetch 运行时不支持解析级地址锁定，已默认拦截内网或回环目标 (${parsed.hostname})；请迁移至自有 VPS Node 宿主或显式配置受控出口白名单。`
            : `Fetch 运行时无法锁定 DNS 解析地址，仅允许连接固定官方端点或 LUYPAGE_ALLOWED_CONNECTOR_HOSTS 白名单内的受控域名 (${parsed.hostname})。`,
          403,
        );
      }
      if (parsed.protocol !== 'https:' && !(isPrivateHost && options.allowPrivateHttp)) {
        throw new AppError(
          'CONNECTOR_HTTPS_REQUIRED',
          '连接外部服务必须使用 HTTPS 加密传输。',
          403,
        );
      }
    }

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
    if (req.body !== undefined && !headers['Content-Type']) {
      headers['Content-Type'] = 'application/json';
    }
    const res = await fetch(safeUrl, {
      method: req.method ?? 'GET',
      headers,
      redirect: 'manual',
      ...(req.body !== undefined ? { body: req.body } : {}),
      signal: AbortSignal.timeout(req.timeoutMs ?? 10_000),
    });
    const text = await readBoundedResponseText(res, MAX_RESPONSE_BYTES);
    return {
      status: res.status,
      ok: res.status >= 200 && res.status < 300,
      text,
    };
  };
}

export const fetchConnectorTransport: ConnectorTransport = createFetchConnectorTransport();

interface ConnectionRow {
  owner_id: string;
  id: string;
  instance_uid: string;
  sync_seq: number;
  provider: ServiceProvider;
  name: string;
  base_url: string;
  browser_url: string;
  auth_mode: ConnectionAuthMode;
  config_json?: string;
  encrypted_credentials: string | null;
  credential_flags_json: string;
  enabled: number;
  poll_interval_sec: number;
  last_sync_at: string | null;
  last_status: ConnectionStatus;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  version: number;
}

interface InboxRow {
  owner_id: string;
  id: string;
  source: InboxSource;
  dedup_key: string;
  severity: InboxSeverity;
  title: string;
  summary: string;
  target_url: string | null;
  target_view: HubTargetView | null;
  read_at: string | null;
  archived_at: string | null;
  archived_reason?: 'manual' | 'auto' | null;
  first_seen_at: string;
  last_seen_at: string;
}

interface SyncFenceTicket {
  connectionId: string;
  instanceUid: string;
  version: number;
  syncSeq: number;
}

function isFenceAbortError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return (
    msg.includes('mutation_guards') ||
    msg.includes('guard_passed') ||
    msg.includes('CHECK constraint failed: passed = 1') ||
    msg.includes('CHECK constraint failed: guard_passed')
  );
}

export function summarizeWorkloadPolicy(
  policy?: WorkloadIdentityPolicy,
): WorkloadPolicySummary | undefined {
  if (!policy) return undefined;
  return {
    expectedTrustDomain: policy.expectedTrustDomain?.trim() || null,
    expectedIdentityId: policy.expectedIdentityId?.trim() || null,
    hasServerMountedCert: Boolean(policy.hasServerMountedCert),
    requirePinnedIdentity: Boolean(policy.requirePinnedIdentity),
  };
}

const UNSAFE_OBJECT_KEYS = new Set(['__proto__', 'prototype', 'constructor']);

export function extractJsonPathValue(root: unknown, dotPath: string): string {
  const segments = dotPath
    .split('.')
    .map(s => s.trim())
    .filter(Boolean);
  let cursor: unknown = root;
  for (const seg of segments) {
    if (UNSAFE_OBJECT_KEYS.has(seg)) return '—';
    if (cursor === null || cursor === undefined) return '—';
    if (Array.isArray(cursor)) {
      if (!/^\d+$/.test(seg)) return '—';
      cursor = cursor[Number(seg)];
    } else if (typeof cursor === 'object') {
      if (!Object.prototype.hasOwnProperty.call(cursor, seg)) return '—';
      cursor = (cursor as Record<string, unknown>)[seg];
    } else {
      return '—';
    }
  }
  if (cursor === null || cursor === undefined) return '—';
  if (typeof cursor === 'boolean') return cursor ? 'true' : 'false';
  if (typeof cursor === 'number') {
    return Number.isInteger(cursor) ? String(cursor) : cursor.toFixed(2).replace(/\.00$/, '');
  }
  if (typeof cursor === 'string') return cursor.slice(0, 120);
  if (Array.isArray(cursor)) return `${cursor.length} 项`;
  return 'Object';
}

export function connectionDto(row: ConnectionRow): ServiceConnection {
  let flags: ServiceCredentialSummary = {
    bearerToken: false,
    customHeader: false,
    clientCert: false,
    caCert: false,
  };
  let config: ServiceConnectionConfig = {};
  try {
    const parsedFlags = JSON.parse(row.credential_flags_json) as Partial<ServiceCredentialSummary>;
    flags = {
      bearerToken: Boolean(parsedFlags.bearerToken),
      customHeader: Boolean(parsedFlags.customHeader),
      clientCert:
        row.auth_mode === 'mtls_workload' ? true : Boolean(parsedFlags.clientCert),
      caCert: Boolean(parsedFlags.caCert),
    };
  } catch {
    if (row.auth_mode === 'mtls_workload') {
      flags.clientCert = true;
    }
  }
  if (row.config_json) {
    try {
      config = JSON.parse(row.config_json) as ServiceConnectionConfig;
    } catch {
      /* keep empty config */
    }
  }
  return {
    id: row.id,
    provider: row.provider,
    name: row.name,
    baseUrl: row.base_url,
    browserUrl: row.browser_url,
    authMode: row.auth_mode,
    config,
    enabled: Boolean(row.enabled),
    pollIntervalSec: row.poll_interval_sec,
    hasCredentials: flags,
    lastSyncAt: row.last_sync_at,
    lastStatus: row.last_status,
    lastError: row.last_error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
  };
}

function inboxDto(row: InboxRow): InboxItem {
  return {
    id: row.id,
    source: row.source,
    dedupKey: row.dedup_key,
    severity: row.severity,
    title: row.title,
    summary: row.summary,
    targetUrl: row.target_url,
    targetView: row.source === 'cloudflare' ? 'hub-cloudflare' : row.target_view,
    read: row.read_at !== null,
    readAt: row.read_at,
    archived: row.archived_at !== null,
    archivedAt: row.archived_at,
    firstSeenAt: row.first_seen_at,
    lastSeenAt: row.last_seen_at,
  };
}

function daysUntilIso(iso: string | undefined, nowMs = Date.now()): number {
  if (!iso) return 0;
  const target = Date.parse(iso);
  if (Number.isNaN(target)) return 0;
  return Math.floor((target - nowMs) / 86_400_000);
}

function isPlainObject(val: unknown): val is Record<string, unknown> {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function parseJsonObjectSafe(raw: string): Record<string, unknown> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    return isPlainObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

async function findConnectionStrictly(
  db: D1Database,
  ownerId: string,
  providerOrId: string,
): Promise<ConnectionRow | null> {
  if (providerOrId === 'custom_http') {
    throw new AppError('VALIDATION_ERROR', '操作自定义 HTTP 连接器必须传入具体的连接器 ID。', 422);
  }
  if ((SINGLETON_PROVIDERS as readonly string[]).includes(providerOrId)) {
    return statement(
      db,
      'SELECT * FROM service_connections WHERE owner_id = ? AND provider = ?',
      ownerId,
      providerOrId,
    ).first<ConnectionRow>();
  }
  return statement(
    db,
    'SELECT * FROM service_connections WHERE owner_id = ? AND id = ?',
    ownerId,
    providerOrId,
  ).first<ConnectionRow>();
}

export async function getIntegrationsOverview(
  db: D1Database,
  ownerId: string,
  todayDate?: string,
  workloadPolicy?: WorkloadIdentityPolicy,
): Promise<IntegrationsOverview> {
  await reconcileTodoInboxItems(db, ownerId, todayDate);

  const results = await db.batch([
    statement(
      db,
      'SELECT * FROM service_connections WHERE owner_id = ? ORDER BY created_at ASC, id ASC',
      ownerId,
    ),
    statement(
      db,
      'SELECT connection_id, provider, payload_json FROM service_snapshots WHERE owner_id = ?',
      ownerId,
    ),
    statement(
      db,
      'SELECT count(*) AS unread FROM inbox_items WHERE owner_id = ? AND archived_at IS NULL AND read_at IS NULL',
      ownerId,
    ),
  ]);

  const connections = (results[0]!.results as unknown as ConnectionRow[]).map(connectionDto);
  const snapshots = results[1]!.results as {
    connection_id: string;
    provider: ServiceProvider;
    payload_json: string;
  }[];

  let luyca: LuycaSnapshot | null = null;
  let nekops: NekopsSnapshot | null = null;
  let metapi: MetapiSnapshot | null = null;
  let sub2api: Sub2apiSnapshot | null = null;
  let github: GithubSnapshot | null = null;
  let cloudflare: CloudflareSnapshot | null = null;
  const customHttp: Record<string, CustomHttpSnapshot> = {};

  for (const snap of snapshots) {
    if (snap.provider === 'luyca') {
      luyca = JSON.parse(snap.payload_json) as LuycaSnapshot;
    } else if (snap.provider === 'nekops') {
      nekops = JSON.parse(snap.payload_json) as NekopsSnapshot;
    } else if (snap.provider === 'metapi') {
      metapi = JSON.parse(snap.payload_json) as MetapiSnapshot;
    } else if (snap.provider === 'sub2api') {
      sub2api = JSON.parse(snap.payload_json) as Sub2apiSnapshot;
    } else if (snap.provider === 'github') {
      github = JSON.parse(snap.payload_json) as GithubSnapshot;
    } else if (snap.provider === 'cloudflare') {
      cloudflare = JSON.parse(snap.payload_json) as CloudflareSnapshot;
    } else if (snap.provider === 'custom_http') {
      customHttp[snap.connection_id] = JSON.parse(snap.payload_json) as CustomHttpSnapshot;
    }
  }

  const policySummary = summarizeWorkloadPolicy(workloadPolicy);

  return {
    connections,
    luyca,
    nekops,
    metapi,
    sub2api,
    github,
    cloudflare,
    customHttp,
    unreadInboxCount: (results[2]!.results[0] as { unread: number } | undefined)?.unread ?? 0,
    ...(policySummary ? { workloadPolicy: policySummary } : {}),
  };
}

/**
 * Startup & upgrade compliance scrubber: scans stored service connections and automatically
 * disables + clears credentials on any row whose stored mTLS certificate violates the instance's
 * pinned readonly workload identity policy, chain anchor, validity window, or keypair integrity.
 */
export async function scrubNonCompliantConnections(
  db: D1Database,
  masterSecret: string,
  previousMasterSecret?: string,
  workloadPolicy?: WorkloadIdentityPolicy,
): Promise<{ scrubbedIds: string[] }> {
  const rowsRes = await statement(
    db,
    'SELECT * FROM service_connections',
  ).all<ConnectionRow>();

  const scrubbedIds: string[] = [];
  const nowIso = new Date().toISOString();

  for (const row of rowsRes.results) {
    let disableReason: string | null = null;
    let retainedCaOnly: ServiceCredentialsInput = {};

    // CRITICAL (P0-#20): Always decrypt OUTSIDE policy try/catch! If decryption fails (e.g. wrong
    // master key), let it throw immediately without EVER wiping encrypted_credentials, snapshots, or indexes!
    const decryptedCreds = row.encrypted_credentials
      ? await decryptCredentials(row.encrypted_credentials, masterSecret, previousMasterSecret)
      : null;

    if (row.auth_mode === 'mtls_workload' && !workloadPolicy?.hasServerMountedCert) {
      disableReason =
        '安全巡检已停用：当前实例未挂载专用 workload 证书 (LUYPAGE_WORKLOAD_CERT_PATH)，请先挂载证书后再启用';
      if (decryptedCreds?.caCertPem) {
        retainedCaOnly = { caCertPem: decryptedCreds.caCertPem };
      }
    } else if (row.auth_mode === 'mtls_cert') {
      if (!decryptedCreds) {
        disableReason = '安全巡检已停用：mTLS 连接器缺少客户端证书或私钥凭据';
      } else {
        if (decryptedCreds.caCertPem) {
          retainedCaOnly = { caCertPem: decryptedCreds.caCertPem };
        }
        try {
          await verifyWorkloadClientCredentials(decryptedCreds, workloadPolicy);
        } catch (err) {
          disableReason = `安全巡检已停用并清除非合规客户端私钥：${err instanceof Error ? err.message : '证书校验未通过'}`;
        }
      }
    } else if (decryptedCreds && (decryptedCreds.clientCertPem || decryptedCreds.clientKeyPem)) {
      // Ensure non-mTLS modes never harbor stray clientCertPem / clientKeyPem
      const cleaned: ServiceCredentialsInput = {
        ...(decryptedCreds.bearerToken ? { bearerToken: decryptedCreds.bearerToken } : {}),
        ...(decryptedCreds.headerName ? { headerName: decryptedCreds.headerName } : {}),
        ...(decryptedCreds.headerValue ? { headerValue: decryptedCreds.headerValue } : {}),
        ...(decryptedCreds.caCertPem ? { caCertPem: decryptedCreds.caCertPem } : {}),
      };
      const newFlags = summarizeCredentials(cleaned);
      const newEnc = hasAnyCredential(cleaned)
        ? await encryptCredentials(cleaned, masterSecret)
        : null;
      const upd = await statement(
        db,
        `UPDATE service_connections
         SET encrypted_credentials = ?, credential_flags_json = ?, updated_at = ?, sync_seq = sync_seq + 1, version = version + 1
         WHERE owner_id = ? AND id = ? AND instance_uid = ? AND version = ?`,
        newEnc,
        JSON.stringify(newFlags),
        nowIso,
        row.owner_id,
        row.id,
        row.instance_uid,
        row.version,
      ).run();
      if ((upd.meta?.changes ?? 0) > 0) {
        scrubbedIds.push(row.id);
      }
    }

    if (disableReason) {
      const cleanFlags = summarizeCredentials(retainedCaOnly);
      const cleanEnc = hasAnyCredential(retainedCaOnly)
        ? await encryptCredentials(retainedCaOnly, masterSecret)
        : null;
      const guardId = crypto.randomUUID();
      const stmts: D1PreparedStatement[] = [
        statement(
          db,
          `INSERT INTO mutation_guards (id, passed)
           VALUES (
             ?,
             CASE WHEN EXISTS (
               SELECT 1 FROM service_connections
               WHERE owner_id = ? AND id = ? AND instance_uid = ? AND version = ?
             ) THEN 1 ELSE 0 END
           )`,
          guardId,
          row.owner_id,
          row.id,
          row.instance_uid,
          row.version,
        ),
        statement(
          db,
          `UPDATE service_connections
           SET enabled = 0,
               instance_uid = ?,
               sync_seq = sync_seq + 1,
               encrypted_credentials = ?,
               credential_flags_json = ?,
               last_status = 'error',
               last_error = ?,
               updated_at = ?,
               version = version + 1
           WHERE owner_id = ? AND id = ? AND instance_uid = ? AND version = ?`,
          crypto.randomUUID(),
          cleanEnc,
          JSON.stringify(cleanFlags),
          sanitizeUpstreamError(disableReason),
          nowIso,
          row.owner_id,
          row.id,
          row.instance_uid,
          row.version,
        ),
        statement(
          db,
          'DELETE FROM service_snapshots WHERE owner_id = ? AND connection_id = ?',
          row.owner_id,
          row.id,
        ),
      ];
      if (row.provider !== 'custom_http') {
        stmts.push(
          statement(
            db,
            'DELETE FROM resource_index WHERE owner_id = ? AND source = ?',
            row.owner_id,
            row.provider,
          ),
        );
      }
      stmts.push(statement(db, 'DELETE FROM mutation_guards WHERE id = ?', guardId));
      try {
        await db.batch(stmts);
        scrubbedIds.push(row.id);
      } catch (err) {
        if (!isFenceAbortError(err)) throw err;
      }
    }
  }

  return { scrubbedIds };
}

export async function saveServiceConnection(
  db: D1Database,
  ownerId: string,
  input: SaveServiceConnectionInput,
  masterSecret: string,
  previousMasterSecret?: string,
  workloadPolicy?: WorkloadIdentityPolicy,
): Promise<MutationResult<ServiceConnection>> {
  if (input.id && (SERVICE_PROVIDERS as readonly string[]).includes(input.id)) {
    throw new AppError('VALIDATION_ERROR', '连接器 ID 不能与服务类型标识相同。', 422);
  }

  return mutate(db, ownerId, input.operationId, ['connection.save', input], async state => {
    const isSingleton = SINGLETON_PROVIDERS.includes(input.provider);

    let existing: ConnectionRow | null = null;
    if (input.id) {
      const byId = await statement(
        db,
        'SELECT * FROM service_connections WHERE owner_id = ? AND id = ?',
        ownerId,
        input.id,
      ).first<ConnectionRow>();
      if (byId && byId.provider !== input.provider) {
        throw new AppError(
          'PROVIDER_IMMUTABLE',
          `连接器 ID "${input.id}" 已绑定到 ${byId.provider}，不可跨类型修改为 ${input.provider}。`,
          409,
        );
      }
      if (!byId && input.version !== undefined) {
        throw missing();
      }
      existing = byId;
    }

    if (!existing && isSingleton) {
      existing = await statement(
        db,
        'SELECT * FROM service_connections WHERE owner_id = ? AND provider = ?',
        ownerId,
        input.provider,
      ).first<ConnectionRow>();
    }

    if (existing) {
      if (input.version === undefined || existing.version !== input.version) {
        throw conflict();
      }
    } else if (input.version !== undefined) {
      throw conflict();
    }

    if (!existing && input.provider === 'custom_http') {
      const countRow = await statement(
        db,
        "SELECT count(*) AS cnt FROM service_connections WHERE owner_id = ? AND provider = 'custom_http'",
        ownerId,
      ).first<{ cnt: number }>();
      if ((countRow?.cnt ?? 0) >= 24) {
        throw new AppError('LIMIT_EXCEEDED', '自定义 HTTP 连接器数量已达上限（最多 24 个）。', 422);
      }
    }

    const nextParsedUrl = new URL(input.baseUrl);
    const prevParsedUrl = existing ? new URL(existing.base_url) : null;
    const originChanged = Boolean(prevParsedUrl && prevParsedUrl.origin !== nextParsedUrl.origin);
    const authModeChanged = Boolean(existing && existing.auth_mode !== input.authMode);
    const tlsDowngraded = Boolean(
      prevParsedUrl && prevParsedUrl.protocol === 'https:' && nextParsedUrl.protocol === 'http:',
    );

    let existingDecrypted: ServiceCredentialsInput = {};
    if (
      existing?.encrypted_credentials &&
      !input.clearCredentials &&
      !originChanged &&
      !tlsDowngraded
    ) {
      existingDecrypted = await decryptCredentials(
        existing.encrypted_credentials,
        masterSecret,
        previousMasterSecret,
      );
    }

    // Never carry auth secrets across authMode switch; only preserve custom server TLS Root CA (`caCertPem`) on same-origin HTTPS!
    let mergedCreds: ServiceCredentialsInput = authModeChanged
      ? existingDecrypted.caCertPem
        ? { caCertPem: existingDecrypted.caCertPem }
        : {}
      : { ...existingDecrypted };

    const submittedCert = input.credentials?.clientCertPem?.trim();
    const submittedKey = input.credentials?.clientKeyPem?.trim();
    if (Boolean(submittedCert) !== Boolean(submittedKey)) {
      throw new AppError(
        'VALIDATION_ERROR',
        '客户端证书与客户端私钥必须成对完整提交，禁止单独更新私钥或证书。',
        422,
      );
    }

    if (input.clearCredentials) {
      mergedCreds = {};
    }

    if (input.authMode === 'none') {
      // P1-06: Preserve previously saved private Root CA (`caCertPem`) on metadata/name edits unless explicitly cleared!
      const nextCa =
        input.credentials?.caCertPem !== undefined
          ? input.credentials.caCertPem.trim() || undefined
          : mergedCreds.caCertPem;
      mergedCreds = nextCa ? { caCertPem: nextCa } : {};
    } else if (input.authMode === 'mtls_workload') {
      if (!workloadPolicy?.hasServerMountedCert) {
        throw new AppError(
          'WORKLOAD_CERT_NOT_MOUNTED',
          '服务端尚未挂载受控只读 workload 证书（LUYPAGE_WORKLOAD_CERT_PATH / LUYPAGE_WORKLOAD_KEY_PATH），请先在 VPS 挂载证书后再启用。',
          422,
        );
      }
      if (workloadPolicy.requirePinnedIdentity && !workloadPolicy.expectedIdentityId?.trim()) {
        throw new AppError(
          'WORKLOAD_IDENTITY_NOT_PINNED',
          '服务端尚未配置 LUYPAGE_WORKLOAD_IDENTITY_ID 专用身份绑定。',
          503,
        );
      }
      const nextCa =
        input.credentials?.caCertPem !== undefined
          ? input.credentials.caCertPem.trim() || undefined
          : mergedCreds.caCertPem;
      mergedCreds = nextCa ? { caCertPem: nextCa } : {};
    } else {
      if (input.credentials) {
        if (input.credentials.bearerToken !== undefined) {
          mergedCreds.bearerToken = input.credentials.bearerToken.trim() || undefined;
        }
        if (input.credentials.headerName !== undefined) {
          mergedCreds.headerName = input.credentials.headerName.trim() || undefined;
        }
        if (input.credentials.headerValue !== undefined) {
          mergedCreds.headerValue = input.credentials.headerValue.trim() || undefined;
        }
        if (submittedCert && submittedKey) {
          mergedCreds.clientCertPem = submittedCert;
          mergedCreds.clientKeyPem = submittedKey;
        }
        if (input.credentials.caCertPem !== undefined) {
          mergedCreds.caCertPem = input.credentials.caCertPem.trim() || undefined;
        }
      }

      if (input.authMode !== 'mtls_cert') {
        delete mergedCreds.clientCertPem;
        delete mergedCreds.clientKeyPem;
      }
      if (input.authMode !== 'bearer') {
        delete mergedCreds.bearerToken;
      }
      if (input.authMode !== 'header') {
        delete mergedCreds.headerName;
        delete mergedCreds.headerValue;
      }
    }

    if (input.provider === 'sub2api') {
      if (input.authMode !== 'header' || !mergedCreds.headerValue) {
        throw new AppError('VALIDATION_ERROR', '请填写 Sub2API 管理员 API Key。', 422);
      }
      mergedCreds.headerName = 'x-api-key';
    }

    if (input.authMode === 'mtls_cert') {
      if (!mergedCreds.clientCertPem || !mergedCreds.clientKeyPem) {
        throw new AppError(
          'VALIDATION_ERROR',
          'mTLS 客户端证书模式必须提供完整的专用只读 workload 证书与配套私钥 PEM（优先推荐使用服务端挂载的专用 workload 身份模式）。',
          422,
        );
      }
      try {
        await verifyWorkloadClientCredentials(mergedCreds, workloadPolicy);
      } catch (err) {
        throw new AppError(
          'HIGH_PRIVILEGE_CERT_FORBIDDEN',
          err instanceof Error ? err.message : '客户端证书与私钥安全校验未通过。',
          422,
        );
      }
    }

    // Forbid transmitting auth credentials over plaintext HTTP to non-loopback / non-private hosts
    const carriesAuthSecret =
      input.authMode !== 'none' ||
      Boolean(
        mergedCreds.bearerToken ||
          mergedCreds.headerValue ||
          mergedCreds.clientCertPem ||
          mergedCreds.clientKeyPem,
      );
    if (
      nextParsedUrl.protocol === 'http:' &&
      carriesAuthSecret &&
      !isPrivateOrLoopbackHost(nextParsedUrl.hostname)
    ) {
      throw new AppError(
        'INSECURE_CREDENTIAL_TRANSPORT',
        '安全策略拦截：禁止通过明文 HTTP 向公网主机发送认证凭据，请改用 HTTPS。',
        422,
      );
    }

    const flags = summarizeCredentials(mergedCreds);
    const encrypted = hasAnyCredential(mergedCreds)
      ? await encryptCredentials(mergedCreds, masterSecret)
      : null;

    const now = new Date().toISOString();
    const browserUrl = input.browserUrl ?? input.baseUrl;
    const id =
      existing?.id ??
      (isSingleton
        ? `conn-${input.provider}`
        : `conn-http-${crypto.randomUUID().slice(0, 12)}`);
    const version = existing ? existing.version + 1 : 1;
    const configJson = JSON.stringify(input.config ?? {});
    const browserUrlChanged = Boolean(existing && existing.browser_url !== browserUrl);
    const sourceEndpointChanged = Boolean(
      existing && (originChanged || existing.base_url !== input.baseUrl),
    );
    const pausedPolling = Boolean(existing && Boolean(existing.enabled) && !input.enabled);
    const invalidateSnapshot = Boolean(
      existing &&
        (sourceEndpointChanged ||
          authModeChanged ||
          (input.provider === 'sub2api' && mergedCreds.headerValue !== existingDecrypted.headerValue) ||
          pausedPolling ||
          browserUrlChanged ||
          existing.config_json !== configJson),
    );

    const instanceUid =
      !existing || invalidateSnapshot ? crypto.randomUUID() : existing.instance_uid;
    const nextSyncSeq = existing ? existing.sync_seq + 1 : 0;

    const row: ConnectionRow = {
      owner_id: ownerId,
      id,
      instance_uid: instanceUid,
      sync_seq: nextSyncSeq,
      provider: input.provider,
      name: input.name,
      base_url: input.baseUrl,
      browser_url: browserUrl,
      auth_mode: input.authMode,
      config_json: configJson,
      encrypted_credentials: encrypted,
      credential_flags_json: JSON.stringify(flags),
      enabled: Number(input.enabled),
      poll_interval_sec: input.pollIntervalSec,
      last_sync_at: invalidateSnapshot ? null : (existing?.last_sync_at ?? null),
      last_status: invalidateSnapshot ? 'idle' : (existing?.last_status ?? 'idle'),
      last_error: invalidateSnapshot ? null : (existing?.last_error ?? null),
      created_at: existing?.created_at ?? now,
      updated_at: now,
      version,
    };

    const stmts: D1PreparedStatement[] = [];
    if (existing) {
      stmts.push(
        statement(
          db,
          `UPDATE service_connections
           SET instance_uid = ?, sync_seq = sync_seq + 1,
               name = ?, base_url = ?, browser_url = ?, auth_mode = ?, config_json = ?,
               encrypted_credentials = ?, credential_flags_json = ?,
               enabled = ?, poll_interval_sec = ?,
               last_sync_at = ?, last_status = ?, last_error = ?,
               updated_at = ?, version = version + 1
           WHERE owner_id = ? AND id = ? AND version = ?`,
          instanceUid,
          row.name,
          row.base_url,
          row.browser_url,
          row.auth_mode,
          configJson,
          row.encrypted_credentials,
          row.credential_flags_json,
          row.enabled,
          row.poll_interval_sec,
          row.last_sync_at,
          row.last_status,
          row.last_error,
          now,
          ownerId,
          id,
          existing.version,
        ),
      );
      if (invalidateSnapshot) {
        if (existing.provider === 'github' && !sourceEndpointChanged) {
          // Ensure any unmigrated pre-0011 snapshot failures are persisted before snapshot deletion
          stmts.push(
            statement(
              db,
              `INSERT OR IGNORE INTO github_workflow_failures (
                owner_id, repo_full_name, branch, workflow_key, workflow_name,
                failed_run_id, failed_at, html_url, updated_at
              )
              SELECT
                owner_id,
                repo_full_name,
                branch,
                CASE
                  WHEN failed_run_id IS NOT NULL THEN 'legacy:run:' || CAST(failed_run_id AS TEXT)
                  ELSE 'legacy:unmapped:' || workflow_name
                END,
                workflow_name,
                failed_run_id,
                NULL,
                html_url,
                updated_at
              FROM (
                SELECT
                  s.owner_id AS owner_id,
                  trim(CAST(json_extract(r.value, '$.fullName') AS TEXT)) AS repo_full_name,
                  COALESCE(NULLIF(trim(CAST(json_extract(r.value, '$.defaultBranch') AS TEXT)), ''), 'main') AS branch,
                  COALESCE(NULLIF(trim(CAST(json_extract(r.value, '$.ciWorkflowName') AS TEXT)), ''), 'CI') AS workflow_name,
                  CASE
                    WHEN typeof(json_extract(r.value, '$.ciUrl')) = 'text'
                      AND instr(json_extract(r.value, '$.ciUrl'), '/actions/runs/') > 0
                      AND substr(
                        json_extract(r.value, '$.ciUrl'),
                        instr(json_extract(r.value, '$.ciUrl'), '/actions/runs/') + 14
                      ) GLOB '[1-9]*'
                    THEN CAST(
                      substr(
                        json_extract(r.value, '$.ciUrl'),
                        instr(json_extract(r.value, '$.ciUrl'), '/actions/runs/') + 14
                      ) AS INTEGER
                    )
                    ELSE NULL
                  END AS failed_run_id,
                  CASE
                    WHEN typeof(json_extract(r.value, '$.ciUrl')) = 'text'
                      AND length(trim(json_extract(r.value, '$.ciUrl'))) > 0
                    THEN trim(json_extract(r.value, '$.ciUrl'))
                    ELSE NULL
                  END AS html_url,
                  s.fetched_at AS updated_at
                FROM service_snapshots s,
                  json_each(
                    CASE
                      WHEN s.provider = 'github'
                        AND json_valid(s.payload_json)
                        AND json_type(s.payload_json, '$.repos') = 'array'
                      THEN s.payload_json
                      ELSE '{"repos":[]}'
                    END,
                    '$.repos'
                  ) AS r
                WHERE s.owner_id = ?
                  AND s.connection_id = ?
                  AND s.provider = 'github'
                  AND json_extract(r.value, '$.ciStatus') = 'failure'
                  AND typeof(json_extract(r.value, '$.fullName')) = 'text'
                  AND length(trim(json_extract(r.value, '$.fullName'))) > 0
              ) AS cand
              WHERE NOT EXISTS (
                SELECT 1 FROM github_workflow_failures g
                WHERE g.owner_id = cand.owner_id
                  AND g.repo_full_name = cand.repo_full_name
              )
              AND NOT EXISTS (
                SELECT 1 FROM inbox_items i
                WHERE i.owner_id = cand.owner_id
                  AND i.source = 'github'
                  AND i.dedup_key = 'github:ci_failed:' || cand.repo_full_name
                  AND i.severity = 'resolved'
              )`,
              ownerId,
              id,
            ),
          );
        }
        stmts.push(
          statement(
            db,
            'DELETE FROM service_snapshots WHERE owner_id = ? AND connection_id = ?',
            ownerId,
            id,
          ),
        );
        if (existing.provider !== 'custom_http') {
          stmts.push(
            statement(
              db,
              'DELETE FROM resource_index WHERE owner_id = ? AND source = ?',
              ownerId,
              existing.provider,
            ),
          );
          // P1-#06: Pausing (`enabled=false`) NEVER deletes inbox items; changing source URL only removes
          // unread & unarchived stale alerts while preserving all read and archived history!
          if (sourceEndpointChanged) {
            stmts.push(
              statement(
                db,
                'DELETE FROM inbox_items WHERE owner_id = ? AND source = ? AND read_at IS NULL AND archived_at IS NULL',
                ownerId,
                existing.provider,
              ),
            );
            if (existing.provider === 'github') {
              stmts.push(
                statement(
                  db,
                  'DELETE FROM github_workflow_failures WHERE owner_id = ?',
                  ownerId,
                ),
              );
            }
          } else if (browserUrlChanged) {
            stmts.push(
              statement(
                db,
                'UPDATE inbox_items SET target_url = replace(target_url, ?, ?) WHERE owner_id = ? AND source = ? AND target_url IS NOT NULL AND instr(target_url, ?) = 1',
                existing.browser_url,
                browserUrl,
                ownerId,
                existing.provider,
                existing.browser_url,
              ),
            );
          }
        }
      }
    } else {
      stmts.push(
        statement(
          db,
          `INSERT INTO service_connections (
            owner_id, id, instance_uid, sync_seq, provider, name, base_url, browser_url, auth_mode, config_json,
            encrypted_credentials, credential_flags_json, enabled, poll_interval_sec,
            last_sync_at, last_status, last_error, created_at, updated_at, version
          ) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'idle', NULL, ?, ?, 1)`,
          ownerId,
          id,
          instanceUid,
          row.provider,
          row.name,
          row.base_url,
          row.browser_url,
          row.auth_mode,
          configJson,
          row.encrypted_credentials,
          row.credential_flags_json,
          row.enabled,
          row.poll_interval_sec,
          now,
          now,
        ),
      );
    }

    return {
      statements: stmts,
      result: { data: connectionDto(row), revision: state.data_revision + 1 },
    };
  });
}

export async function deleteServiceConnection(
  db: D1Database,
  ownerId: string,
  providerOrId: string,
  input: VersionInput,
): Promise<MutationResult<null>> {
  return mutate(db, ownerId, input.operationId, ['connection.delete', providerOrId, input], async state => {
    const existing = await findConnectionStrictly(db, ownerId, providerOrId);
    if (!existing) throw missing();
    if (existing.version !== input.version) throw conflict();

    const stmts: D1PreparedStatement[] = [
      statement(
        db,
        'DELETE FROM service_connections WHERE owner_id = ? AND id = ? AND version = ?',
        ownerId,
        existing.id,
        existing.version,
      ),
    ];
    if (existing.provider !== 'custom_http') {
      stmts.push(
        statement(db, 'DELETE FROM resource_index WHERE owner_id = ? AND source = ?', ownerId, existing.provider),
        statement(db, 'DELETE FROM inbox_items WHERE owner_id = ? AND source = ?', ownerId, existing.provider),
      );
      if (existing.provider === 'github') {
        stmts.push(
          statement(db, 'DELETE FROM github_workflow_failures WHERE owner_id = ?', ownerId),
        );
      }
    }

    return {
      statements: stmts,
      result: { data: null, revision: state.data_revision + 1 },
    };
  });
}

async function loadEnabledConnectionWithCredentials(
  db: D1Database,
  ownerId: string,
  providerOrId: string,
  masterSecret: string,
  previousMasterSecret?: string,
  workloadPolicy?: WorkloadIdentityPolicy,
): Promise<{
  row: ConnectionRow;
  credentials: ServiceCredentialsInput;
  config: ServiceConnectionConfig;
  previousPayloadJson: string | null;
}> {
  const row = await findConnectionStrictly(db, ownerId, providerOrId);
  if (!row) {
    throw new AppError('CONNECTION_NOT_FOUND', `尚未配置 ${providerOrId} 服务连接器。`, 404);
  }
  if (!row.enabled) {
    throw new AppError('CONNECTION_DISABLED', `${row.name} 连接器已停用，请先启用后再操作。`, 409);
  }
  const credentials = row.encrypted_credentials
    ? await decryptCredentials(row.encrypted_credentials, masterSecret, previousMasterSecret)
    : {};

  if (row.auth_mode === 'mtls_workload') {
    if (!workloadPolicy?.hasServerMountedCert) {
      throw new AppError(
        'WORKLOAD_CERT_NOT_MOUNTED',
        '服务端尚未挂载专用只读 workload 证书，无法执行 mTLS 同步。',
        503,
      );
    }
  } else if (row.auth_mode === 'mtls_cert') {
    await verifyWorkloadClientCredentials(credentials, workloadPolicy);
  }

  let config: ServiceConnectionConfig = {};
  if (row.config_json) {
    try {
      config = JSON.parse(row.config_json) as ServiceConnectionConfig;
    } catch {
      /* ignore invalid stored config */
    }
  }
  const prevSnap = await statement(
    db,
    'SELECT payload_json FROM service_snapshots WHERE owner_id = ? AND connection_id = ?',
    ownerId,
    row.id,
  ).first<{ payload_json: string }>();

  return {
    row,
    credentials,
    config,
    previousPayloadJson: prevSnap?.payload_json ?? null,
  };
}

/**
 * Atomically claims a strictly monotonic `(instance_uid, version, sync_seq)` database sync ticket.
 * Safe across multiple Cloudflare Worker isolates or Node processes sharing the same database.
 */
async function claimDatabaseSyncTicket(
  db: D1Database,
  ownerId: string,
  row: ConnectionRow,
): Promise<SyncFenceTicket | null> {
  const claimed = await statement(
    db,
    `UPDATE service_connections
     SET sync_seq = sync_seq + 1
     WHERE owner_id = ? AND id = ? AND instance_uid = ? AND version = ? AND enabled = 1
     RETURNING instance_uid, version, sync_seq`,
    ownerId,
    row.id,
    row.instance_uid,
    row.version,
  ).first<{ instance_uid: string; version: number; sync_seq: number }>();

  if (!claimed) return null;
  return {
    connectionId: row.id,
    instanceUid: claimed.instance_uid,
    version: claimed.version,
    syncSeq: claimed.sync_seq,
  };
}

function buildSyncFenceStatements(
  db: D1Database,
  ownerId: string,
  ticket: SyncFenceTicket,
  innerStatements: D1PreparedStatement[],
): D1PreparedStatement[] {
  const guardId = crypto.randomUUID();
  return [
    statement(
      db,
      `INSERT INTO mutation_guards (id, passed)
       VALUES (
         ?,
         CASE WHEN EXISTS (
           SELECT 1 FROM service_connections
           WHERE owner_id = ?
             AND id = ?
             AND instance_uid = ?
             AND version = ?
             AND sync_seq = ?
             AND enabled = 1
         ) THEN 1 ELSE 0 END
       )`,
      guardId,
      ownerId,
      ticket.connectionId,
      ticket.instanceUid,
      ticket.version,
      ticket.syncSeq,
    ),
    ...innerStatements,
    statement(db, 'DELETE FROM mutation_guards WHERE id = ?', guardId),
  ];
}

interface SignalCandidate {
  dedupKey: string;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  summary: string;
  targetUrl: string | null;
  targetView: HubTargetView;
}

interface ReconcileScope {
  /** Category prefixes (MUST end with ':') that were completely and authoritatively fetched this round */
  authoritativeSignalPrefixes: string[];
  /** Exact dedup_key strings (e.g. `github:ci_failed:owner/repo`) authoritatively verified clean/failed without prefix ambiguity */
  authoritativeExactSignalKeys?: string[];
  /** Only resource types in this list were completely fetched this round and may be replaced */
  authoritativeResourceTypes: IndexedResourceItem['resourceType'][];
}

async function reconcileSourceInboxAndIndex(
  db: D1Database,
  ownerId: string,
  source: IndexedResourceItem['source'],
  signals: SignalCandidate[],
  resources: IndexedResourceItem[],
  scope: ReconcileScope,
  nowIso: string,
): Promise<D1PreparedStatement[]> {
  for (const prefix of scope.authoritativeSignalPrefixes) {
    if (!prefix.endsWith(':')) {
      throw new Error(`Invalid authoritativeSignalPrefix "${prefix}": category prefix must end with ":"`);
    }
  }
  const exactKeySet = new Set(scope.authoritativeExactSignalKeys ?? []);

  const existingRes = await statement(
    db,
    'SELECT * FROM inbox_items WHERE owner_id = ? AND source = ?',
    ownerId,
    source,
  ).all<InboxRow>();
  const existingByKey = new Map(existingRes.results.map(r => [r.dedup_key, r]));
  const activeKeys = new Set(signals.map(s => s.dedupKey));

  const stmts: D1PreparedStatement[] = [];

  for (const sig of signals) {
    const prev = existingByKey.get(sig.dedupKey);
    if (!prev) {
      stmts.push(
        statement(
          db,
          `INSERT INTO inbox_items (
            owner_id, id, source, dedup_key, severity, title, summary,
            target_url, target_view, read_at, archived_at, archived_reason, first_seen_at, last_seen_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?)
          ON CONFLICT(owner_id, dedup_key) DO UPDATE SET
            severity = excluded.severity,
            title = excluded.title,
            summary = excluded.summary,
            target_url = excluded.target_url,
            target_view = excluded.target_view,
            last_seen_at = excluded.last_seen_at`,
          ownerId,
          `inb-${crypto.randomUUID().slice(0, 12)}`,
          source,
          sig.dedupKey,
          sig.severity,
          sig.title,
          sig.summary,
          sig.targetUrl,
          sig.targetView,
          nowIso,
          nowIso,
        ),
      );
    } else {
      const escalated =
        prev.severity === 'resolved' ||
        (prev.severity !== 'critical' && sig.severity === 'critical');
      stmts.push(
        statement(
          db,
          `UPDATE inbox_items
           SET severity = ?, title = ?, summary = ?, target_url = ?, target_view = ?,
               last_seen_at = ?,
               read_at = CASE WHEN ? = 1 THEN NULL ELSE read_at END,
               archived_at = CASE WHEN ? = 1 THEN NULL ELSE archived_at END,
               archived_reason = CASE WHEN ? = 1 THEN NULL ELSE archived_reason END
           WHERE owner_id = ? AND id = ?`,
          sig.severity,
          sig.title,
          sig.summary,
          sig.targetUrl,
          sig.targetView,
          nowIso,
          Number(escalated),
          Number(escalated),
          Number(escalated),
          ownerId,
          prev.id,
        ),
      );
    }
  }

  for (const prev of existingRes.results) {
    if (activeKeys.has(prev.dedup_key) || prev.severity === 'resolved') continue;
    const isAuthoritative =
      exactKeySet.has(prev.dedup_key) ||
      scope.authoritativeSignalPrefixes.some(prefix => prev.dedup_key.startsWith(prefix));
    if (!isAuthoritative) continue;

    if (prev.severity === 'info') {
      stmts.push(
        statement(
          db,
          `UPDATE inbox_items
           SET severity = 'resolved',
               archived_at = COALESCE(archived_at, ?),
               archived_reason = CASE WHEN archived_at IS NULL THEN 'auto' ELSE COALESCE(archived_reason, 'manual') END,
               last_seen_at = ?
           WHERE owner_id = ? AND id = ?`,
          nowIso,
          nowIso,
          ownerId,
          prev.id,
        ),
      );
    } else {
      stmts.push(
        statement(
          db,
          `UPDATE inbox_items
           SET severity = 'resolved',
               title = CASE WHEN instr(title, '（已恢复）') = 0 THEN title || '（已恢复）' ELSE title END,
               last_seen_at = ?
           WHERE owner_id = ? AND id = ?`,
          nowIso,
          ownerId,
          prev.id,
        ),
      );
    }
  }

  if (scope.authoritativeResourceTypes.length > 0) {
    const allowedSet = new Set(scope.authoritativeResourceTypes);
    for (const rType of allowedSet) {
      stmts.push(
        statement(
          db,
          'DELETE FROM resource_index WHERE owner_id = ? AND source = ? AND resource_type = ?',
          ownerId,
          source,
          rType,
        ),
      );
    }
    for (const item of resources.filter(r => allowedSet.has(r.resourceType)).slice(0, 500)) {
      stmts.push(
        statement(
          db,
          `INSERT INTO resource_index (
            owner_id, id, source, resource_type, title, subtitle, search_key, target_url, target_view, updated_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
          ON CONFLICT(owner_id, id) DO UPDATE SET
            title = excluded.title,
            subtitle = excluded.subtitle,
            search_key = excluded.search_key,
            target_url = excluded.target_url,
            target_view = excluded.target_view,
            updated_at = excluded.updated_at`,
          ownerId,
          item.id,
          item.source,
          item.resourceType,
          item.title,
          item.subtitle,
          searchKey(`${item.title}\n${item.subtitle}`),
          item.targetUrl,
          item.targetView,
          nowIso,
        ),
      );
    }
  }

  return stmts;
}

/**
 * Single-batch atomic todo inbox reconciliation (zero chunking across transactions).
 * Preserves manual archives (`archived_reason = 'manual'`) across todo completion & reopening,
 * while automatically unarchiving items that were auto-archived (`archived_reason = 'auto'`) upon completion.
 */
export async function reconcileTodoInboxItems(
  db: D1Database,
  ownerId: string,
  todayDate?: string,
): Promise<void> {
  const today =
    todayDate && isValidIsoDate(todayDate) ? todayDate : new Date().toISOString().slice(0, 10);
  const nowIso = new Date().toISOString();

  await db.batch([
    statement(
      db,
      `INSERT INTO inbox_items (
        owner_id, id, source, dedup_key, severity, title, summary,
        target_url, target_view, read_at, archived_at, archived_reason, first_seen_at, last_seen_at
      )
      SELECT
        t.owner_id,
        'inb-todo-' || substr(t.id, 1, 24),
        'todos',
        'todos:due:' || t.id,
        CASE WHEN t.due_date < ? THEN 'warning' ELSE 'info' END,
        CASE WHEN t.due_date < ? THEN ('待办已逾期：' || t.title) ELSE ('今日待办到期：' || t.title) END,
        '截止日期 ' || t.due_date || CASE WHEN t.priority = 'high' THEN ' · 高优先级' ELSE '' END,
        NULL,
        'todos',
        NULL,
        NULL,
        NULL,
        ?,
        ?
      FROM todos t
      WHERE t.owner_id = ?
        AND t.completed = 0
        AND t.due_date IS NOT NULL
        AND t.due_date <= ?
      ON CONFLICT(owner_id, dedup_key) DO UPDATE SET
        read_at = CASE
          WHEN COALESCE(inbox_items.archived_reason, '') = 'manual' THEN inbox_items.read_at
          WHEN inbox_items.severity = 'resolved' OR (inbox_items.severity = 'info' AND excluded.severity = 'warning')
          THEN NULL
          ELSE inbox_items.read_at
        END,
        archived_at = CASE
          WHEN COALESCE(inbox_items.archived_reason, '') = 'manual' THEN inbox_items.archived_at
          WHEN inbox_items.severity = 'resolved' THEN NULL
          ELSE inbox_items.archived_at
        END,
        archived_reason = CASE
          WHEN COALESCE(inbox_items.archived_reason, '') = 'manual' THEN 'manual'
          WHEN inbox_items.severity = 'resolved' THEN NULL
          ELSE inbox_items.archived_reason
        END,
        severity = excluded.severity,
        title = excluded.title,
        summary = excluded.summary,
        last_seen_at = excluded.last_seen_at`,
      today,
      today,
      nowIso,
      nowIso,
      ownerId,
      today,
    ),
    statement(
      db,
      `UPDATE inbox_items
       SET severity = 'resolved',
           archived_at = COALESCE(archived_at, ?),
           archived_reason = CASE
             WHEN archived_at IS NULL THEN 'auto'
             ELSE COALESCE(archived_reason, 'manual')
           END,
           last_seen_at = ?
       WHERE owner_id = ?
         AND source = 'todos'
         AND severity != 'resolved'
         AND NOT EXISTS (
           SELECT 1 FROM todos t
           WHERE t.owner_id = inbox_items.owner_id
             AND ('todos:due:' || t.id) = inbox_items.dedup_key
             AND t.completed = 0
             AND t.due_date IS NOT NULL
             AND t.due_date <= ?
         )`,
      nowIso,
      nowIso,
      ownerId,
      today,
    ),
  ]);
}

async function persistSnapshotAndStatusAtomically(
  db: D1Database,
  ownerId: string,
  row: ConnectionRow,
  ticket: SyncFenceTicket,
  payload: unknown,
  status: ConnectionStatus,
  warningError: string | null,
  extraStmts: D1PreparedStatement[],
  nowIso: string,
): Promise<ServiceConnection> {
  const safeWarning = warningError ? sanitizeUpstreamError(warningError) : null;

  const fencedBatch = buildSyncFenceStatements(db, ownerId, ticket, [
    statement(
      db,
      `INSERT INTO service_snapshots (owner_id, connection_id, provider, payload_json, fetched_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(owner_id, connection_id) DO UPDATE SET
         provider = excluded.provider,
         payload_json = excluded.payload_json,
         fetched_at = excluded.fetched_at`,
      ownerId,
      row.id,
      row.provider,
      JSON.stringify(payload),
      nowIso,
    ),
    statement(
      db,
      `UPDATE service_connections
       SET last_sync_at = ?, last_status = ?, last_error = ?, updated_at = ?
       WHERE owner_id = ? AND id = ? AND instance_uid = ? AND version = ? AND sync_seq = ? AND enabled = 1`,
      nowIso,
      status,
      safeWarning,
      nowIso,
      ownerId,
      row.id,
      ticket.instanceUid,
      ticket.version,
      ticket.syncSeq,
    ),
    ...extraStmts,
  ]);

  try {
    await db.batch(fencedBatch);
  } catch (err) {
    if (isFenceAbortError(err)) {
      // P2-#11: Explicitly reject superseded syncs with 409 instead of returning an uncommitted stale snapshot!
      throw new AppError(
        'SYNC_SUPERSEDED',
        '当前同步结果已被更新的连接配置或更新一轮同步取代，未写入过期快照。',
        409,
      );
    }
    throw err;
  }

  return connectionDto({
    ...row,
    instance_uid: ticket.instanceUid,
    sync_seq: ticket.syncSeq,
    last_sync_at: nowIso,
    last_status: status,
    last_error: safeWarning,
    updated_at: nowIso,
  });
}

async function persistSyncErrorAtomically(
  db: D1Database,
  ownerId: string,
  ticket: SyncFenceTicket,
  cleanMessage: string,
  nowIso: string,
): Promise<void> {
  const fencedErrorBatch = buildSyncFenceStatements(db, ownerId, ticket, [
    statement(
      db,
      `UPDATE service_connections
       SET last_sync_at = ?, last_status = 'error', last_error = ?, updated_at = ?
       WHERE owner_id = ? AND id = ? AND instance_uid = ? AND version = ? AND sync_seq = ? AND enabled = 1`,
      nowIso,
      cleanMessage,
      nowIso,
      ownerId,
      ticket.connectionId,
      ticket.instanceUid,
      ticket.version,
      ticket.syncSeq,
    ),
  ]);
  try {
    await db.batch(fencedErrorBatch);
  } catch (err) {
    if (isFenceAbortError(err)) {
      // P2-#11: Unified 409 SYNC_SUPERSEDED semantics even when the superseded sync encountered an upstream error!
      throw new AppError(
        'SYNC_SUPERSEDED',
        '当前同步结果已被更新的连接配置或更新一轮同步取代，未写入过期错误状态。',
        409,
      );
    }
    throw err;
  }
}

export async function syncServiceConnection(
  db: D1Database,
  ownerId: string,
  providerOrId: string,
  masterSecret: string,
  transport: ConnectorTransport = fetchConnectorTransport,
  previousMasterSecret?: string,
  workloadPolicy?: WorkloadIdentityPolicy,
): Promise<{
  connection: ServiceConnection;
  luyca?: LuycaSnapshot;
  nekops?: NekopsSnapshot;
  metapi?: MetapiSnapshot;
  sub2api?: Sub2apiSnapshot;
  github?: GithubSnapshot;
  cloudflare?: CloudflareSnapshot;
  customHttp?: CustomHttpSnapshot;
}> {
  const { row, credentials, config, previousPayloadJson } =
    await loadEnabledConnectionWithCredentials(
      db,
      ownerId,
      providerOrId,
      masterSecret,
      previousMasterSecret,
      workloadPolicy,
    );

  const ticket = await claimDatabaseSyncTicket(db, ownerId, row);
  if (!ticket) {
    const latest = await findConnectionStrictly(db, ownerId, providerOrId);
    if (!latest) throw missing();
    if (!latest.enabled) {
      throw new AppError('CONNECTION_DISABLED', `${latest.name} 连接器已停用。`, 409);
    }
    throw new AppError(
      'SYNC_SUPERSEDED',
      '连接配置在同步启动时已变更，请重试以拉取最新配置数据。',
      409,
    );
  }

  const nowIso = new Date().toISOString();
  const scopedTransport: ConnectorTransport = req =>
    transport({ ...req, provider: row.provider });

  try {
    if (row.provider === 'luyca') {
      const prev = previousPayloadJson ? (JSON.parse(previousPayloadJson) as LuycaSnapshot) : null;
      const { snapshot, status, warningError, signals, resources, scope } = await pullLuycaSnapshot(
        row,
        credentials,
        scopedTransport,
        prev,
        nowIso,
      );
      const reconcileStmts = await reconcileSourceInboxAndIndex(
        db,
        ownerId,
        'luyca',
        signals,
        resources,
        scope,
        nowIso,
      );
      const connection = await persistSnapshotAndStatusAtomically(
        db,
        ownerId,
        row,
        ticket,
        snapshot,
        status,
        warningError,
        reconcileStmts,
        nowIso,
      );
      return { connection, luyca: snapshot };
    }

    if (row.provider === 'nekops') {
      const prev = previousPayloadJson ? (JSON.parse(previousPayloadJson) as NekopsSnapshot) : null;
      const { snapshot, status, warningError, signals, resources, scope } =
        await pullNekopsSnapshot(row, credentials, scopedTransport, prev, nowIso);
      const reconcileStmts = await reconcileSourceInboxAndIndex(
        db,
        ownerId,
        'nekops',
        signals,
        resources,
        scope,
        nowIso,
      );
      const connection = await persistSnapshotAndStatusAtomically(
        db,
        ownerId,
        row,
        ticket,
        snapshot,
        status,
        warningError,
        reconcileStmts,
        nowIso,
      );
      return { connection, nekops: snapshot };
    }

    if (row.provider === 'metapi') {
      const prev = previousPayloadJson ? (JSON.parse(previousPayloadJson) as MetapiSnapshot) : null;
      const { snapshot, status, warningError, signals, resources, scope } =
        await pullMetapiSnapshot(row, credentials, scopedTransport, prev, nowIso);
      const reconcileStmts = await reconcileSourceInboxAndIndex(
        db,
        ownerId,
        'metapi',
        signals,
        resources,
        scope,
        nowIso,
      );
      const connection = await persistSnapshotAndStatusAtomically(
        db,
        ownerId,
        row,
        ticket,
        snapshot,
        status,
        warningError,
        reconcileStmts,
        nowIso,
      );
      return { connection, metapi: snapshot };
    }

    if (row.provider === 'sub2api') {
      const { snapshot, warning } = await pullSub2apiSnapshot(
        connectionDto(row), credentials, scopedTransport, nowIso,
      );
      const connection = await persistSnapshotAndStatusAtomically(
        db, ownerId, row, ticket, snapshot, warning ? 'degraded' : 'ok', warning, [], nowIso,
      );
      return { connection, sub2api: snapshot };
    }

    if (row.provider === 'github') {
      const prev = previousPayloadJson ? (JSON.parse(previousPayloadJson) as GithubSnapshot) : null;
      const [existingFailuresRes, resolvedCiRes] = await Promise.all([
        statement(
          db,
          `SELECT repo_full_name, branch, workflow_key, workflow_name, failed_run_id, failed_at, html_url
           FROM github_workflow_failures
           WHERE owner_id = ?`,
          ownerId,
        ).all<StoredGithubWorkflowFailure>(),
        statement(
          db,
          `SELECT trim(substr(dedup_key, 18)) AS repo_full_name
           FROM inbox_items
           WHERE owner_id = ?
             AND source = 'github'
             AND dedup_key LIKE 'github:ci_failed:%'
             AND severity = 'resolved'
             AND length(trim(substr(dedup_key, 18))) > 0`,
          ownerId,
        ).all<{ repo_full_name: string }>(),
      ]);
      const resolvedCiRepos = new Set(resolvedCiRes.results.map(r => r.repo_full_name));
      const {
        snapshot,
        status,
        warningError,
        signals,
        resources,
        scope,
        workflowFailureStmts,
      } = await pullGithubSnapshot(
        db,
        ownerId,
        row,
        credentials,
        config,
        scopedTransport,
        prev,
        existingFailuresRes.results,
        resolvedCiRepos,
        nowIso,
      );
      const reconcileStmts = await reconcileSourceInboxAndIndex(
        db,
        ownerId,
        'github',
        signals,
        resources,
        scope,
        nowIso,
      );
      const connection = await persistSnapshotAndStatusAtomically(
        db,
        ownerId,
        row,
        ticket,
        snapshot,
        status,
        warningError,
        [...workflowFailureStmts, ...reconcileStmts],
        nowIso,
      );
      return { connection, github: snapshot };
    }

    if (row.provider === 'cloudflare') {
      const prev = previousPayloadJson
        ? (JSON.parse(previousPayloadJson) as CloudflareSnapshot)
        : null;
      const { snapshot, status, warningError, signals, resources, scope } =
        await pullCloudflareSnapshot(row, credentials, scopedTransport, prev, nowIso, config);
      const reconcileStmts = await reconcileSourceInboxAndIndex(
        db,
        ownerId,
        'cloudflare',
        signals,
        resources,
        scope,
        nowIso,
      );
      const connection = await persistSnapshotAndStatusAtomically(
        db,
        ownerId,
        row,
        ticket,
        snapshot,
        status,
        warningError,
        reconcileStmts,
        nowIso,
      );
      return { connection, cloudflare: snapshot };
    }

    // custom_http
    const snapshot = await pullCustomHttpSnapshot(row, credentials, config, scopedTransport, nowIso);
    const connection = await persistSnapshotAndStatusAtomically(
      db,
      ownerId,
      row,
      ticket,
      snapshot,
      'ok',
      null,
      [],
      nowIso,
    );
    return { connection, customHttp: snapshot };
  } catch (err) {
    if (err instanceof AppError && err.code === 'SYNC_SUPERSEDED') {
      throw err;
    }
    const rawMsg = err instanceof Error ? err.message : '同步失败';
    const cleanMessage = sanitizeUpstreamError(rawMsg);
    await persistSyncErrorAtomically(db, ownerId, ticket, cleanMessage, nowIso);
    if (err instanceof AppError) throw err;
    throw new AppError('UPSTREAM_SYNC_FAILED', `${row.name} 同步失败：${cleanMessage}`, 502);
  }
}

// ---------------------------------------------------------------------------
// Provider Pull Implementations (Strict Structure Validation & Per-Subset Health)
// ---------------------------------------------------------------------------

async function pullLuycaSnapshot(
  row: ConnectionRow,
  credentials: ServiceCredentialsInput,
  transport: ConnectorTransport,
  prev: LuycaSnapshot | null,
  nowIso: string,
): Promise<{
  snapshot: LuycaSnapshot;
  status: ConnectionStatus;
  warningError: string | null;
  signals: SignalCandidate[];
  resources: IndexedResourceItem[];
  scope: ReconcileScope;
}> {
  const trustRes = await transport({
    url: `${row.base_url}/api/v1/public/trust`,
    authMode: row.auth_mode,
    credentials,
  });
  if (!trustRes.ok) {
    throw new Error(`GET /api/v1/public/trust 返回 HTTP ${trustRes.status}`);
  }
  const trust = parseJsonObjectSafe(trustRes.text);
  if (!trust || typeof trust.trustDomain !== 'string') {
    throw new Error('LuyCA /api/v1/public/trust 返回结构缺失 trustDomain');
  }
  const fenceRaw = (isPlainObject(trust.fence) ? trust.fence : {}) as {
    permittedDnsDomains?: string[];
    permittedIpRanges?: string[];
  };
  const sshRaw = isPlainObject(trust.sshCa)
    ? (trust.sshCa as LuycaSnapshot['sshCa'])
    : null;

  const publicCas: LuycaCaSummary[] = [];
  for (const key of ['tlsRoot', 'tlsIntermediate', 'identityRoot', 'identityIntermediate']) {
    const caObj = isPlainObject(trust[key])
      ? (trust[key] as { id?: string; role?: string; commonName?: string; notAfter?: string })
      : undefined;
    if (caObj?.id && caObj.commonName && caObj.notAfter) {
      publicCas.push({
        id: caObj.id,
        role: caObj.role ?? key,
        commonName: caObj.commonName,
        notAfter: caObj.notAfter,
        daysRemaining: daysUntilIso(caObj.notAfter),
      });
    }
  }

  const subsetStates: Record<string, SubsetSyncState> = {
    trust: publicCas.length > 0 ? 'complete' : 'partial',
    identities: 'unknown',
    certificates: 'unknown',
    templates: 'unknown',
  };
  const subsetFetchedAt: Record<string, string> = {
    ...(prev?.subsetFetchedAt ?? {}),
    trust: nowIso,
  };

  let accessLevel: 'admin' | 'public' = 'public';
  let status: ConnectionStatus = 'ok';
  let warningError: string | null = null;
  let stats: LuycaSnapshot['stats'] = prev?.stats ?? null;
  let certificates: LuycaCertSummary[] = prev?.certificates ?? [];
  let allActiveCertificatesForSignals: LuycaCertSummary[] = [];
  let identities: LuycaIdentitySummary[] = prev?.identities ?? [];
  let templates: LuycaTemplateSummary[] = prev?.templates ?? [];
  let cas = publicCas.length > 0 ? publicCas : (prev?.cas ?? []);

  const authoritativeSignalPrefixes: string[] = [];
  if (publicCas.length > 0) {
    authoritativeSignalPrefixes.push('luyca:ca_expiring:');
  } else {
    status = 'degraded';
    warningError = '公开信任接口未返回 CA 列表，已保留上次 CA 状态';
  }
  const authoritativeResourceTypes: IndexedResourceItem['resourceType'][] = [];

  if (row.auth_mode !== 'none') {
    const [ovRes, idRes, certRes, tplRes] = await Promise.all([
      transport({ url: `${row.base_url}/api/v1/admin/overview`, authMode: row.auth_mode, credentials }),
      transport({ url: `${row.base_url}/api/v1/admin/identities`, authMode: row.auth_mode, credentials }),
      transport({ url: `${row.base_url}/api/v1/admin/certificates`, authMode: row.auth_mode, credentials }),
      transport({ url: `${row.base_url}/api/v1/admin/templates`, authMode: row.auth_mode, credentials }),
    ]);

    if (ovRes.ok) {
      const ov = parseJsonObjectSafe(ovRes.text) as {
        stats?: LuycaSnapshot['stats'];
        cas?: { id: string; role: string; commonName: string; notAfter: string }[];
      } | null;

      if (!ov || (!isPlainObject(ov.stats) && !Array.isArray(ov.cas))) {
        status = 'degraded';
        warningError = '管理概览响应结构不完整，已保留上次缓存快照与告警';
      } else {
        accessLevel = 'admin';
        if (isPlainObject(ov.stats)) stats = ov.stats as LuycaSnapshot['stats'];
        if (Array.isArray(ov.cas) && ov.cas.length > 0) {
          cas = ov.cas.map(c => ({
            id: c.id,
            role: c.role,
            commonName: c.commonName,
            notAfter: c.notAfter,
            daysRemaining: daysUntilIso(c.notAfter),
          }));
          subsetStates.trust = 'complete';
          if (!authoritativeSignalPrefixes.includes('luyca:ca_expiring:')) {
            authoritativeSignalPrefixes.push('luyca:ca_expiring:');
          }
        }

        const degradedParts: string[] = [];

        if (idRes.ok) {
          const parsedIds = parseJsonObjectSafe(idRes.text);
          if (parsedIds && Array.isArray(parsedIds.identities)) {
            const fullIds = parsedIds.identities as LuycaIdentitySummary[];
            const truncatedIds =
              typeof stats?.totalIdentities === 'number' &&
              fullIds.length < stats.totalIdentities;
            identities = fullIds.slice(0, 200);
            subsetStates.identities = truncatedIds || fullIds.length > 200 ? 'partial' : 'complete';
            subsetFetchedAt.identities = nowIso;
            if (subsetStates.identities === 'complete') {
              authoritativeResourceTypes.push('identity');
            }
          } else {
            subsetStates.identities = 'failed';
            degradedParts.push('identities 响应缺少 identities 数组');
          }
        } else {
          subsetStates.identities = 'failed';
          degradedParts.push(`identities HTTP ${idRes.status}`);
        }

        if (certRes.ok) {
          const parsedCerts = parseJsonObjectSafe(certRes.text);
          if (parsedCerts && Array.isArray(parsedCerts.certificates)) {
            const rawCertList = parsedCerts.certificates as (Omit<
              LuycaCertSummary,
              'daysRemaining'
            > & { revokedAt?: string })[];
            // Evaluate signals across ALL active certificates before applying UI preview slice!
            allActiveCertificatesForSignals = rawCertList
              .filter(c => !c.revokedAt && typeof c.serialHex === 'string')
              .map(c => ({
                serialHex: c.serialHex,
                commonName: c.commonName ?? '',
                label: c.label ?? '',
                templateId: c.templateId ?? '',
                identityId: c.identityId,
                identityName: c.identityName,
                dnsNames: Array.isArray(c.dnsNames) ? c.dnsNames : [],
                ipAddresses: Array.isArray(c.ipAddresses) ? c.ipAddresses : [],
                notAfter: c.notAfter,
                daysRemaining: daysUntilIso(c.notAfter),
              }));
            certificates = allActiveCertificatesForSignals.slice(0, 200);
            const upstreamTruncated =
              typeof stats?.activeCertificates === 'number' &&
              allActiveCertificatesForSignals.length < stats.activeCertificates;
            subsetStates.certificates = upstreamTruncated ? 'partial' : 'complete';
            subsetFetchedAt.certificates = nowIso;
            if (!upstreamTruncated) {
              authoritativeSignalPrefixes.push('luyca:cert_expiring:');
              authoritativeResourceTypes.push('cert');
            } else {
              degradedParts.push('certificates 列表已分页截断，保留未见证书告警');
            }
          } else {
            subsetStates.certificates = 'failed';
            degradedParts.push('certificates 响应缺少 certificates 数组');
          }
        } else {
          subsetStates.certificates = 'failed';
          degradedParts.push(`certificates HTTP ${certRes.status}`);
        }

        if (tplRes.ok) {
          const parsedTpls = parseJsonObjectSafe(tplRes.text);
          if (parsedTpls && Array.isArray(parsedTpls.templates)) {
            templates = parsedTpls.templates as LuycaTemplateSummary[];
            subsetStates.templates = 'complete';
            subsetFetchedAt.templates = nowIso;
          } else {
            subsetStates.templates = 'failed';
            degradedParts.push('templates 响应缺少 templates 数组');
          }
        } else {
          subsetStates.templates = 'failed';
          degradedParts.push(`templates HTTP ${tplRes.status}`);
        }

        if (degradedParts.length > 0) {
          status = 'degraded';
          warningError = `部分管理子接口异常或不完整（${degradedParts.join(', ')}），已保留上次缓存与告警`;
        }
      }
    } else if (ovRes.status === 401 || ovRes.status === 403) {
      status = 'degraded';
      stats = null;
      warningError = '当前凭据仅具备公开信任摘要权限，未开放 /api/v1/admin/* 只读列表';
    } else {
      status = 'degraded';
      subsetStates.identities = 'failed';
      subsetStates.certificates = 'failed';
      subsetStates.templates = 'failed';
      warningError = `管理概览接口暂时异常（HTTP ${ovRes.status}），已保留上次缓存快照与告警`;
    }
  } else {
    stats = null;
    certificates = [];
    identities = [];
    templates = [];
  }

  const snapshot: LuycaSnapshot = {
    connectionId: row.id,
    connectionName: row.name,
    browserUrl: row.browser_url,
    fetchedAt: nowIso,
    subsetStates,
    subsetFetchedAt,
    accessLevel,
    trustDomain: String(trust.trustDomain),
    serverExternalUrl: String(trust.serverExternalUrl ?? row.browser_url),
    revocationVersion: Number(trust.revocationVersion ?? 0),
    fence: {
      permittedDnsDomains: Array.isArray(fenceRaw.permittedDnsDomains)
        ? fenceRaw.permittedDnsDomains
        : [],
      permittedIpRanges: Array.isArray(fenceRaw.permittedIpRanges)
        ? fenceRaw.permittedIpRanges
        : [],
    },
    sshCa: sshRaw,
    cas,
    stats,
    certificates,
    identities,
    templates,
  };

  const signals: SignalCandidate[] = [];
  if (authoritativeSignalPrefixes.includes('luyca:ca_expiring:')) {
    for (const caItem of cas) {
      if (caItem.daysRemaining <= 90) {
        signals.push({
          dedupKey: `luyca:ca_expiring:${caItem.id}`,
          severity: caItem.daysRemaining <= 14 ? 'critical' : 'warning',
          title: `CA 证书即将到期：${caItem.commonName}`,
          summary: `剩余 ${caItem.daysRemaining} 天（到期时间 ${caItem.notAfter.slice(0, 10)}）`,
          targetUrl: row.browser_url,
          targetView: 'hub-ca',
        });
      }
    }
  }

  if (subsetStates.certificates === 'complete' || subsetStates.certificates === 'partial') {
    for (const cert of allActiveCertificatesForSignals) {
      if (cert.daysRemaining <= 10) {
        signals.push({
          dedupKey: `luyca:cert_expiring:${cert.serialHex}`,
          severity: cert.daysRemaining <= 3 ? 'critical' : 'warning',
          title: `证书临期预警：${cert.commonName || cert.label || cert.serialHex.slice(0, 10)}`,
          summary: `剩余 ${cert.daysRemaining} 天 · 序列号 ${cert.serialHex.slice(0, 12)}`,
          targetUrl: row.browser_url,
          targetView: 'hub-ca',
        });
      }
    }
  }

  const resources: IndexedResourceItem[] = [
    ...allActiveCertificatesForSignals.slice(0, 500).map(c => ({
      id: `luyca:cert:${c.serialHex}`,
      source: 'luyca' as const,
      resourceType: 'cert' as const,
      title: c.commonName || c.label || c.serialHex,
      subtitle: `${[...c.dnsNames, ...c.ipAddresses].join(', ') || c.templateId} · 剩余 ${c.daysRemaining} 天`,
      targetUrl: row.browser_url,
      targetView: 'hub-ca' as const,
    })),
    ...identities
      .filter(i => i.status === 'active')
      .map(i => ({
        id: `luyca:id:${i.id}`,
        source: 'luyca' as const,
        resourceType: 'identity' as const,
        title: `${i.name} (${i.role})`,
        subtitle: i.spiffeUri,
        targetUrl: row.browser_url,
        targetView: 'hub-ca' as const,
      })),
  ];

  return {
    snapshot,
    status,
    warningError,
    signals,
    resources,
    scope: { authoritativeSignalPrefixes, authoritativeResourceTypes },
  };
}

async function pullNekopsSnapshot(
  row: ConnectionRow,
  credentials: ServiceCredentialsInput,
  transport: ConnectorTransport,
  prev: NekopsSnapshot | null,
  nowIso: string,
): Promise<{
  snapshot: NekopsSnapshot;
  status: ConnectionStatus;
  warningError: string | null;
  signals: SignalCandidate[];
  resources: IndexedResourceItem[];
  scope: ReconcileScope;
}> {
  const [ovRes, nodesRes, monRes, assetsRes] = await Promise.all([
    transport({ url: `${row.base_url}/api/v1/overview`, authMode: row.auth_mode, credentials }),
    transport({ url: `${row.base_url}/api/v1/nodes`, authMode: row.auth_mode, credentials }),
    transport({ url: `${row.base_url}/api/v1/monitors`, authMode: row.auth_mode, credentials }),
    transport({ url: `${row.base_url}/api/v1/assets`, authMode: row.auth_mode, credentials }),
  ]);

  if (!ovRes.ok) {
    throw new Error(`GET /api/v1/overview 返回 HTTP ${ovRes.status}`);
  }

  const parsedOv = parseJsonObjectSafe(ovRes.text);
  if (
    !parsedOv ||
    !isPlainObject(parsedOv.nodes) ||
    typeof parsedOv.nodes.total !== 'number' ||
    !isPlainObject(parsedOv.monitors) ||
    !isPlainObject(parsedOv.assets)
  ) {
    throw new Error('NekOps /api/v1/overview 响应结构不完整');
  }
  const overview = parsedOv as unknown as NekopsSnapshot['overview'];

  const failedSubsets: string[] = [];
  const authoritativeSignalPrefixes: string[] = [];
  const authoritativeExactSignalKeys: string[] = [];
  const authoritativeResourceTypes: IndexedResourceItem['resourceType'][] = [];
  const subsetStates: Record<string, SubsetSyncState> = {
    overview: 'complete',
    nodes: 'failed',
    monitors: 'failed',
    assets: 'failed',
  };
  const subsetFetchedAt: Record<string, string> = {
    ...(prev?.subsetFetchedAt ?? {}),
    overview: nowIso,
  };

  const VALID_NODE_STATUSES = new Set<NekopsNodeSnapshot['status']>([
    'online',
    'offline',
    'warning',
    'critical',
  ]);
  const VALID_MONITOR_STATUSES = new Set<NekopsMonitorSnapshot['status']>([
    'unknown',
    'up',
    'down',
    'degraded',
  ]);

  let nodes: NekopsNodeSnapshot[] = prev?.nodes ?? [];
  let nodesAuthoritative = false;
  if (nodesRes.ok) {
    const parsedNodes = parseJsonObjectSafe(nodesRes.text);
    const itemsValidShape =
      parsedNodes &&
      Array.isArray(parsedNodes.items) &&
      parsedNodes.items.every(
        item =>
          isPlainObject(item) &&
          typeof item.id === 'number' &&
          Number.isFinite(item.id) &&
          typeof item.nodeKey === 'string' &&
          item.nodeKey.trim().length > 0,
      );

    if (itemsValidShape) {
      const rawNodes = parsedNodes!.items as Record<string, unknown>[];
      const seenNodeKeys = new Set<string>();
      const seenNodeIds = new Set<number>();
      let hasDuplicateNodes = false;
      for (const n of rawNodes) {
        const key = String(n.nodeKey).trim();
        const id = Number(n.id);
        if (seenNodeKeys.has(key) || seenNodeIds.has(id)) {
          hasDuplicateNodes = true;
          break;
        }
        seenNodeKeys.add(key);
        seenNodeIds.add(id);
      }

      if (hasDuplicateNodes) {
        failedSubsets.push('nodes 响应存在重复的节点 ID 或 nodeKey');
      } else {
        const unrecognizedNodeKeys = new Set<string>();
        nodes = rawNodes.map(n => {
          const nodeKey = String(n.nodeKey).trim();
          const prevNode = prev?.nodes.find(p => p.nodeKey === nodeKey);
          const rawStatus = typeof n.status === 'string' ? n.status : '';
          const statusRecognized = VALID_NODE_STATUSES.has(
            rawStatus as NekopsNodeSnapshot['status'],
          );
          if (!statusRecognized) {
            unrecognizedNodeKeys.add(nodeKey);
          }

          const m = (isPlainObject(n.latestMetrics) ? n.latestMetrics : null) as {
            cpuPercent?: number;
            memUsedBytes?: number;
            memTotalBytes?: number;
            diskUsedBytes?: number;
            diskTotalBytes?: number;
            netInBytesPerSec?: number;
            netOutBytesPerSec?: number;
            uptimeSec?: number;
          } | null;
          const caps = (isPlainObject(n.capabilities) ? n.capabilities : null) as {
            inspect?: boolean;
            shell?: boolean;
          } | null;
          const memPercent =
            m?.memUsedBytes !== undefined && m?.memTotalBytes
              ? Math.round((m.memUsedBytes / m.memTotalBytes) * 1000) / 10
              : null;
          const diskPercent =
            m?.diskUsedBytes !== undefined && m?.diskTotalBytes
              ? Math.round((m.diskUsedBytes / m.diskTotalBytes) * 1000) / 10
              : null;
          return {
            id: Number(n.id),
            nodeKey,
            name: String(n.name ?? nodeKey),
            status: statusRecognized
              ? (rawStatus as NekopsNodeSnapshot['status'])
              : (prevNode?.status ?? 'warning'),
            region: (n.region as string | null) ?? null,
            wsConnected: Boolean(n.wsConnected),
            canInspect: Boolean(caps?.inspect && n.wsConnected),
            canShell: Boolean(caps?.shell && n.wsConnected),
            lastSeenAt: (n.lastSeenAt as number | null) ?? null,
            cpuPercent: m?.cpuPercent !== undefined ? Math.round(m.cpuPercent * 10) / 10 : null,
            memUsedBytes: m?.memUsedBytes ?? null,
            memTotalBytes: m?.memTotalBytes ?? null,
            memPercent,
            diskUsedBytes: m?.diskUsedBytes ?? null,
            diskTotalBytes: m?.diskTotalBytes ?? null,
            diskPercent,
            netInBytesPerSec: m?.netInBytesPerSec ?? null,
            netOutBytesPerSec: m?.netOutBytesPerSec ?? null,
            uptimeSec: m?.uptimeSec ?? null,
          };
        });

        const countMismatch =
          overview.nodes.total > 0 && seenNodeKeys.size < overview.nodes.total;
        subsetFetchedAt.nodes = nowIso;

        if (countMismatch) {
          subsetStates.nodes = 'partial';
          failedSubsets.push(
            `nodes 唯一节点数 (${seenNodeKeys.size}) 少于概览总数 (${overview.nodes.total})`,
          );
        } else if (unrecognizedNodeKeys.size > 0) {
          subsetStates.nodes = 'partial';
          failedSubsets.push(
            `节点 [${[...unrecognizedNodeKeys].join(', ')}] 状态未识别，已保留其既有告警`,
          );
          // Reconcile only nodes with verified valid status; never resolve unrecognized nodes!
          for (const n of nodes) {
            if (!unrecognizedNodeKeys.has(n.nodeKey)) {
              authoritativeExactSignalKeys.push(
                `nekops:node_offline:${n.nodeKey}`,
                `nekops:node_load:${n.nodeKey}`,
              );
            }
          }
          authoritativeResourceTypes.push('node');
        } else {
          subsetStates.nodes = 'complete';
          nodesAuthoritative = true;
          authoritativeSignalPrefixes.push('nekops:node_offline:', 'nekops:node_load:');
          authoritativeResourceTypes.push('node');
        }
      }
    } else {
      failedSubsets.push('nodes 响应缺少有效 items 数组');
    }
  } else {
    failedSubsets.push(`nodes HTTP ${nodesRes.status}`);
  }

  let monitors: NekopsMonitorSnapshot[] = prev?.monitors ?? [];
  let monitorsAuthoritative = false;
  const unknownMonitorIds = new Set<number>();
  if (monRes.ok) {
    const parsedMon = parseJsonObjectSafe(monRes.text);
    const monShapeOk =
      parsedMon &&
      Array.isArray(parsedMon.items) &&
      parsedMon.items.every(
        m => isPlainObject(m) && typeof m.id === 'number' && Number.isFinite(m.id),
      );
    if (monShapeOk) {
      const rawMons = parsedMon!.items as NekopsMonitorSnapshot[];
      const seenMonIds = new Set<number>();
      let dupMon = false;
      for (const m of rawMons) {
        if (seenMonIds.has(m.id)) {
          dupMon = true;
          break;
        }
        seenMonIds.add(m.id);
        if (!VALID_MONITOR_STATUSES.has(m.status) || m.status === 'unknown') {
          unknownMonitorIds.add(m.id);
        }
      }
      if (dupMon) {
        failedSubsets.push('monitors 响应存在重复监控 ID');
      } else {
        monitors = rawMons;
        const truncatedMon =
          overview.monitors.total > 0 && seenMonIds.size < overview.monitors.total;
        subsetFetchedAt.monitors = nowIso;
        if (truncatedMon) {
          subsetStates.monitors = 'partial';
          failedSubsets.push('monitors 列表未完整返回');
        } else if (unknownMonitorIds.size > 0) {
          subsetStates.monitors = 'partial';
          for (const m of monitors) {
            if (!unknownMonitorIds.has(m.id)) {
              authoritativeExactSignalKeys.push(`nekops:monitor_down:${m.id}`);
            }
            if (m.tlsDaysRemaining !== null && Number.isFinite(m.tlsDaysRemaining)) {
              authoritativeExactSignalKeys.push(`nekops:monitor_tls:${m.id}`);
            }
          }
          authoritativeResourceTypes.push('monitor');
        } else {
          subsetStates.monitors = 'complete';
          monitorsAuthoritative = true;
          authoritativeSignalPrefixes.push('nekops:monitor_down:', 'nekops:monitor_tls:');
          authoritativeResourceTypes.push('monitor');
        }
      }
    } else {
      failedSubsets.push('monitors 响应缺少有效 items 数组');
    }
  } else {
    failedSubsets.push(`monitors HTTP ${monRes.status}`);
  }

  let assets: NekopsAssetSnapshot[] = prev?.assets ?? [];
  let assetsAuthoritative = false;
  let costSummary: NekopsSnapshot['costSummary'] = prev?.costSummary ?? {
    estimatedMonthlyCny: overview.assets?.estimatedMonthlyCny ?? 0,
    monthlyTotalByCurrency: {},
    expiringSoonCount: overview.assets?.expiringSoon ?? 0,
  };
  if (assetsRes.ok) {
    const parsedAssets = parseJsonObjectSafe(assetsRes.text);
    const assetsShapeOk =
      parsedAssets &&
      Array.isArray(parsedAssets.items) &&
      parsedAssets.items.every(
        a =>
          isPlainObject(a) &&
          typeof a.id === 'number' &&
          Number.isFinite(a.id) &&
          typeof a.daysRemaining === 'number' &&
          Number.isFinite(a.daysRemaining),
      );
    if (assetsShapeOk) {
      const rawAssets = parsedAssets!.items as NekopsAssetSnapshot[];
      const seenAssetIds = new Set<number>();
      let dupAsset = false;
      for (const a of rawAssets) {
        if (seenAssetIds.has(a.id)) {
          dupAsset = true;
          break;
        }
        seenAssetIds.add(a.id);
      }
      if (dupAsset) {
        failedSubsets.push('assets 响应存在重复资产 ID');
      } else {
        assets = [...rawAssets].sort((a, b) => a.daysRemaining - b.daysRemaining);
        if (isPlainObject(parsedAssets!.summary)) {
          costSummary = parsedAssets!.summary as NekopsSnapshot['costSummary'];
        }
        const truncatedAssets =
          overview.assets.total > 0 && seenAssetIds.size < overview.assets.total;
        subsetFetchedAt.assets = nowIso;
        if (truncatedAssets) {
          subsetStates.assets = 'partial';
          failedSubsets.push('assets 列表未完整返回');
        } else {
          subsetStates.assets = 'complete';
          assetsAuthoritative = true;
          authoritativeSignalPrefixes.push('nekops:asset_expiring:');
          authoritativeResourceTypes.push('asset');
        }
      }
    } else {
      failedSubsets.push('assets 响应缺少有效 items 数组');
    }
  } else {
    failedSubsets.push(`assets HTTP ${assetsRes.status}`);
  }

  const snapshot: NekopsSnapshot = {
    connectionId: row.id,
    connectionName: row.name,
    browserUrl: row.browser_url,
    fetchedAt: nowIso,
    subsetStates,
    subsetFetchedAt,
    overview,
    nodes,
    monitors,
    assets,
    costSummary,
  };

  const signals: SignalCandidate[] = [];
  if (nodesAuthoritative || subsetStates.nodes === 'partial') {
    for (const node of nodes) {
      if (node.status === 'offline') {
        signals.push({
          dedupKey: `nekops:node_offline:${node.nodeKey}`,
          severity: 'critical',
          title: `服务器离线：${node.name}`,
          summary: `节点 ${node.nodeKey}${node.region ? ` (${node.region})` : ''} 心跳超时离线`,
          targetUrl: `${row.browser_url}/nodes`,
          targetView: 'hub-ops',
        });
      } else if (node.status === 'critical' || node.status === 'warning') {
        signals.push({
          dedupKey: `nekops:node_load:${node.nodeKey}`,
          severity: node.status === 'critical' ? 'critical' : 'warning',
          title: `节点资源告警：${node.name}`,
          summary: `CPU ${node.cpuPercent ?? '—'}% · 内存 ${node.memPercent ?? '—'}% · 磁盘 ${node.diskPercent ?? '—'}%`,
          targetUrl: `${row.browser_url}/nodes`,
          targetView: 'hub-ops',
        });
      }
    }
  }

  if (monitorsAuthoritative || subsetStates.monitors === 'partial') {
    for (const mon of monitors) {
      if (!mon.enabled) continue;
      if (mon.status === 'down' || mon.status === 'degraded') {
        signals.push({
          dedupKey: `nekops:monitor_down:${mon.id}`,
          severity: mon.status === 'down' ? 'critical' : 'warning',
          title: `站点探测异常：${mon.name}`,
          summary: `${mon.url} · ${mon.lastError ?? `HTTP ${mon.lastStatusCode ?? '异常'}`}`,
          targetUrl: row.browser_url,
          targetView: 'hub-ops',
        });
      }
      if (mon.tlsDaysRemaining !== null && mon.tlsDaysRemaining <= 14) {
        signals.push({
          dedupKey: `nekops:monitor_tls:${mon.id}`,
          severity: mon.tlsDaysRemaining <= 3 ? 'critical' : 'warning',
          title: `站点 HTTPS 证书临期：${mon.name}`,
          summary: `${mon.url} TLS 证书仅剩 ${mon.tlsDaysRemaining} 天`,
          targetUrl: row.browser_url,
          targetView: 'hub-ops',
        });
      }
    }
  }

  if (assetsAuthoritative || subsetStates.assets === 'partial') {
    for (const asset of assets) {
      if (!asset.enabled) continue;
      if (asset.daysRemaining <= 15) {
        signals.push({
          dedupKey: `nekops:asset_expiring:${asset.id}`,
          severity: asset.daysRemaining <= 3 ? 'critical' : 'warning',
          title: `即将到期续费：${asset.name}`,
          summary: `${asset.provider} (${asset.identifier}) · 剩余 ${asset.daysRemaining} 天${
            asset.costAmount !== null ? ` · ${asset.costAmount} ${asset.currency}` : ''
          }`,
          targetUrl: row.browser_url,
          targetView: 'hub-ops',
        });
      }
    }
  }

  const resources: IndexedResourceItem[] = [
    ...nodes.map(n => ({
      id: `nekops:node:${n.nodeKey}`,
      source: 'nekops' as const,
      resourceType: 'node' as const,
      title: n.name,
      subtitle: `${n.nodeKey} · ${n.status === 'online' ? '在线' : '异常/离线'} · CPU ${n.cpuPercent ?? '—'}%`,
      targetUrl: `${row.browser_url}/nodes`,
      targetView: 'hub-ops' as const,
    })),
    ...assets
      .filter(a => a.enabled)
      .map(a => ({
        id: `nekops:asset:${a.id}`,
        source: 'nekops' as const,
        resourceType: 'asset' as const,
        title: a.name,
        subtitle: `${a.provider} · ${a.identifier} · 剩余 ${a.daysRemaining} 天`,
        targetUrl: row.browser_url,
        targetView: 'hub-ops' as const,
      })),
    ...monitors
      .filter(m => m.enabled)
      .map(m => ({
        id: `nekops:monitor:${m.id}`,
        source: 'nekops' as const,
        resourceType: 'monitor' as const,
        title: m.name,
        subtitle: `${m.url} · ${m.status}`,
        targetUrl: row.browser_url,
        targetView: 'hub-ops' as const,
      })),
  ];

  const status: ConnectionStatus = failedSubsets.length > 0 ? 'degraded' : 'ok';
  const warningError =
    failedSubsets.length > 0
      ? `部分子接口同步异常或不完整（${failedSubsets.join(', ')}），已保留对应上次缓存与未恢复告警`
      : null;

  return {
    snapshot,
    status,
    warningError,
    signals,
    resources,
    scope: {
      authoritativeSignalPrefixes,
      authoritativeExactSignalKeys,
      authoritativeResourceTypes,
    },
  };
}

async function pullMetapiSnapshot(
  row: ConnectionRow,
  credentials: ServiceCredentialsInput,
  transport: ConnectorTransport,
  prev: MetapiSnapshot | null,
  nowIso: string,
): Promise<{
  snapshot: MetapiSnapshot;
  status: ConnectionStatus;
  warningError: string | null;
  signals: SignalCandidate[];
  resources: IndexedResourceItem[];
  scope: ReconcileScope;
}> {
  const [opsRes, routesRes, accountsRes] = await Promise.all([
    transport({
      url: `${row.base_url}/api/stats/operations?windowMinutes=1440&liveWindowMinutes=5`,
      authMode: row.auth_mode,
      credentials,
    }),
    transport({
      url: `${row.base_url}/api/routes/summary`,
      authMode: row.auth_mode,
      credentials,
    }),
    transport({
      url: `${row.base_url}/api/accounts`,
      authMode: row.auth_mode,
      credentials,
    }),
  ]);

  if (!opsRes.ok) {
    throw new Error(`GET /api/stats/operations 返回 HTTP ${opsRes.status}`);
  }

  const parsedOps = parseJsonObjectSafe(opsRes.text);
  if (!parsedOps || !isPlainObject(parsedOps.current)) {
    throw new Error('Metapi /api/stats/operations 响应结构缺失 current 字段');
  }

  const ops = parsedOps as {
    current?: {
      total?: number;
      success?: number;
      failed?: number;
      successRate?: number | null;
      tokens?: number;
      cost?: number;
    };
    latency?: { average?: number | null };
    firstByte?: { average?: number | null };
    live?: { qps?: number };
    timeline?: { from: string; requests: number; failed: number; tokens: number }[];
    sites?: {
      id: number;
      name: string;
      platform: string;
      status: string;
      requests?: { total?: number; successRate?: number | null; cost?: number; tokens?: number };
      activeAccounts?: number;
      readyChannels?: number;
      coolingChannels?: number;
    }[];
    focus?: {
      id: string;
      severity: 'critical' | 'warning' | 'info';
      title: string;
      evidence: string;
    }[];
  };

  const failedSubsets: string[] = [];
  const authoritativeSignalPrefixes: string[] = [];
  const authoritativeResourceTypes: IndexedResourceItem['resourceType'][] = [];
  const subsetStates: Record<string, SubsetSyncState> = {
    operations: 'complete',
    sites: 'failed',
    routes: 'failed',
    accounts: 'failed',
  };
  const subsetFetchedAt: Record<string, string> = {
    ...(prev?.subsetFetchedAt ?? {}),
    operations: nowIso,
  };

  let sites: MetapiSiteSummary[] = prev?.sites ?? [];
  if (Array.isArray(ops.sites)) {
    sites = ops.sites.map(s => ({
      id: s.id,
      name: s.name,
      platform: s.platform,
      status: s.status,
      requests: s.requests?.total ?? 0,
      successRate: s.requests?.successRate ?? null,
      cost: Number((s.requests?.cost ?? 0).toFixed(4)),
      tokens: s.requests?.tokens ?? 0,
      activeAccounts: s.activeAccounts ?? 0,
      readyChannels: s.readyChannels ?? 0,
      coolingChannels: s.coolingChannels ?? 0,
    }));
    subsetStates.sites = 'complete';
    subsetFetchedAt.sites = nowIso;
    authoritativeSignalPrefixes.push('metapi:cooling:');
  } else {
    failedSubsets.push('sites 列表缺失');
  }

  // Note: Metapi `focus` array may be omitted when zero anomalies exist while `sites` is authoritative
  if (Array.isArray(ops.focus) || subsetStates.sites === 'complete') {
    authoritativeSignalPrefixes.push('metapi:focus:');
  }

  const coolingChannelsTotal = sites.reduce((sum, s) => sum + s.coolingChannels, 0);

  let routes: MetapiRouteSummary[] = prev?.routes ?? [];
  if (routesRes.ok) {
    let rawRoutes: unknown = null;
    try {
      rawRoutes = JSON.parse(routesRes.text);
    } catch {
      rawRoutes = null;
    }
    if (Array.isArray(rawRoutes)) {
      routes = rawRoutes.slice(0, 150).map((r: Record<string, unknown>) => ({
        id: Number(r.id),
        modelPattern: String(r.modelPattern ?? ''),
        displayName: (r.displayName as string | null) ?? null,
        routingStrategy: String(r.routingStrategy ?? 'weighted'),
        enabled: Boolean(r.enabled),
        channelCount: Number(r.channelCount ?? 0),
        enabledChannelCount: Number(r.enabledChannelCount ?? 0),
        siteNames: Array.isArray(r.siteNames) ? (r.siteNames as string[]) : [],
      }));
      subsetStates.routes = rawRoutes.length > 150 ? 'partial' : 'complete';
      subsetFetchedAt.routes = nowIso;
      if (subsetStates.routes === 'complete') {
        authoritativeResourceTypes.push('model');
      }
    } else {
      failedSubsets.push('routes 响应不是数组');
    }
  } else {
    failedSubsets.push(`routes HTTP ${routesRes.status}`);
  }

  let accounts: MetapiAccountSummary[] = prev?.accounts ?? [];
  if (accountsRes.ok) {
    let rawAcc: unknown = null;
    try {
      rawAcc = JSON.parse(accountsRes.text);
    } catch {
      rawAcc = null;
    }
    const accList = Array.isArray(rawAcc)
      ? rawAcc
      : isPlainObject(rawAcc) && Array.isArray(rawAcc.accounts)
        ? rawAcc.accounts
        : null;
    if (accList) {
      accounts = accList.slice(0, 100).map((a: unknown) => {
        const rec = a as Record<string, unknown>;
        return {
          id: Number(rec.id),
          name: String(rec.username ?? rec.name ?? `Account #${rec.id}`),
          siteName: String(
            (rec.site as { name?: string } | undefined)?.name ?? rec.siteName ?? '上游站点',
          ),
          status: String(rec.status ?? 'active'),
          balance: typeof rec.balance === 'number' ? rec.balance : null,
        };
      });
      subsetStates.accounts = accList.length > 100 ? 'partial' : 'complete';
      subsetFetchedAt.accounts = nowIso;
    } else {
      failedSubsets.push('accounts 响应不是数组');
    }
  } else {
    failedSubsets.push(`accounts HTTP ${accountsRes.status}`);
  }

  const snapshot: MetapiSnapshot = {
    connectionId: row.id,
    connectionName: row.name,
    browserUrl: row.browser_url,
    fetchedAt: nowIso,
    subsetStates,
    subsetFetchedAt,
    window24h: {
      requests: ops.current?.total ?? 0,
      success: ops.current?.success ?? 0,
      failed: ops.current?.failed ?? 0,
      successRate: ops.current?.successRate ?? null,
      tokens: ops.current?.tokens ?? 0,
      costUsd: Number((ops.current?.cost ?? 0).toFixed(4)),
      avgLatencyMs: ops.latency?.average ?? null,
      avgFirstByteMs: ops.firstByte?.average ?? null,
      liveQps: Number((ops.live?.qps ?? 0).toFixed(2)),
    },
    timeline: Array.isArray(ops.timeline) ? ops.timeline.slice(-96) : (prev?.timeline ?? []),
    sites,
    routes,
    accounts,
    coolingChannelsTotal,
  };

  const signals: SignalCandidate[] = [];
  if (subsetStates.sites === 'complete') {
    for (const s of sites) {
      if (s.coolingChannels > 0) {
        signals.push({
          dedupKey: `metapi:cooling:${s.id}`,
          severity: s.readyChannels === 0 ? 'critical' : 'warning',
          title: `Metapi 渠道冷却中：${s.name}`,
          summary: `${s.coolingChannels} 个渠道进入故障冷却（可用渠道 ${s.readyChannels} 个）`,
          targetUrl: row.browser_url,
          targetView: 'hub-ai',
        });
      }
    }
  }
  for (const f of Array.isArray(ops.focus) ? ops.focus : []) {
    if (f.severity === 'critical' || f.severity === 'warning') {
      signals.push({
        dedupKey: `metapi:focus:${f.id}`,
        severity: f.severity,
        title: `AI 网关异常：${f.title}`,
        summary: f.evidence,
        targetUrl: row.browser_url,
        targetView: 'hub-ai',
      });
    }
  }

  const resources: IndexedResourceItem[] = routes
    .filter(r => r.enabled)
    .map(r => ({
      id: `metapi:route:${r.id}`,
      source: 'metapi' as const,
      resourceType: 'model' as const,
      title: r.displayName || r.modelPattern,
      subtitle: `${r.modelPattern} · ${r.enabledChannelCount}/${r.channelCount} 渠道 · ${r.siteNames.join(', ') || '自动路由'}`,
      targetUrl: row.browser_url,
      targetView: 'hub-ai' as const,
    }));

  return {
    snapshot,
    status: failedSubsets.length > 0 ? 'degraded' : 'ok',
    warningError:
      failedSubsets.length > 0
        ? `部分子接口同步异常（${failedSubsets.join(', ')}），已保留上次路由/账号快照`
        : null,
    signals,
    resources,
    scope: {
      authoritativeSignalPrefixes,
      authoritativeResourceTypes,
    },
  };
}

interface StoredGithubWorkflowFailure {
  repo_full_name: string;
  branch: string;
  workflow_key: string;
  workflow_name: string;
  failed_run_id: number | null;
  failed_at: string | null;
  html_url: string | null;
}

interface RawGithubWorkflowRun {
  id?: number;
  workflow_id?: number;
  path?: string;
  name?: string;
  head_branch?: string;
  status?: string;
  conclusion?: string | null;
  html_url?: string;
  created_at?: string;
  run_started_at?: string;
  updated_at?: string;
}

function deriveGithubWorkflowKey(run: RawGithubWorkflowRun): string {
  if (typeof run.workflow_id === 'number' && Number.isFinite(run.workflow_id)) {
    return `id:${run.workflow_id}`;
  }
  if (typeof run.path === 'string' && run.path.trim().length > 0) {
    return `path:${run.path.trim()}`;
  }
  const cleanName =
    typeof run.name === 'string' && run.name.trim().length > 0 ? run.name.trim() : 'CI';
  return `name:${cleanName}`;
}

function extractGithubRunTimestamp(run: RawGithubWorkflowRun): {
  iso: string | null;
  ms: number | null;
} {
  for (const candidate of [run.updated_at, run.run_started_at, run.created_at]) {
    if (typeof candidate === 'string' && candidate.trim().length > 0) {
      const parsed = Date.parse(candidate);
      if (Number.isFinite(parsed)) {
        return { iso: candidate, ms: parsed };
      }
    }
  }
  return { iso: null, ms: null };
}

function extractRunIdFromGithubActionsUrl(url: string | null | undefined): number | null {
  if (typeof url !== 'string') return null;
  const match = /\/actions\/runs\/([1-9]\d*)/.exec(url);
  if (!match) return null;
  const parsed = Number(match[1]);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null;
}

function shouldReplaceStoredGithubFailure(
  candidate: { runId: number | null; tsIso: string | null },
  stored: StoredGithubWorkflowFailure,
): boolean {
  const storedHasId = stored.failed_run_id !== null;
  const storedHasTs = stored.failed_at !== null && Number.isFinite(Date.parse(stored.failed_at));

  if (!storedHasId && !storedHasTs) return true;
  if (storedHasId) {
    if (candidate.runId === null) return false;
    if (candidate.runId < stored.failed_run_id!) return false;
    if (candidate.runId > stored.failed_run_id!) return true;
  }
  if (storedHasTs) {
    if (candidate.tsIso === null) return !storedHasId ? false : true;
    const candMs = Date.parse(candidate.tsIso);
    if (!Number.isFinite(candMs)) return false;
    return candMs >= Date.parse(stored.failed_at!);
  }
  return true;
}

function compareGithubSuccessAgainstStoredFailure(
  candidate: { runId: number | null; tsIso: string | null },
  stored: StoredGithubWorkflowFailure,
): 'confirmed_recovery' | 'older_than_failure' | 'missing_order_evidence' {
  const storedHasId = stored.failed_run_id !== null;
  const storedHasTs = stored.failed_at !== null && Number.isFinite(Date.parse(stored.failed_at));

  // If neither run ID nor timestamp was known for the stored failure (minimal synthetic fixtures),
  // any completed `success` on the exact same workflow_id confirms recovery.
  if (!storedHasId && !storedHasTs) {
    return 'confirmed_recovery';
  }

  // Primary ordering axis: monotonic GitHub Actions run ID
  if (storedHasId && candidate.runId !== null) {
    if (candidate.runId < stored.failed_run_id!) {
      return 'older_than_failure';
    }
    if (candidate.runId > stored.failed_run_id!) {
      return 'confirmed_recovery';
    }
    // Same run ID (in-place rerun of the exact failed run):
    if (storedHasTs) {
      if (candidate.tsIso === null) return 'missing_order_evidence';
      const candMs = Date.parse(candidate.tsIso);
      if (!Number.isFinite(candMs)) return 'missing_order_evidence';
      return candMs >= Date.parse(stored.failed_at!)
        ? 'confirmed_recovery'
        : 'older_than_failure';
    }
    return 'confirmed_recovery';
  }

  // Secondary ordering axis: valid timestamps on BOTH stored failure and candidate success
  if (storedHasTs && candidate.tsIso !== null) {
    const candMs = Date.parse(candidate.tsIso);
    const failMs = Date.parse(stored.failed_at!);
    if (Number.isFinite(candMs) && Number.isFinite(failMs)) {
      if (candMs < failMs) return 'older_than_failure';
      if (storedHasId && candMs === failMs) return 'missing_order_evidence';
      return 'confirmed_recovery';
    }
  }

  return 'missing_order_evidence';
}

export async function markGithubThreadRead(
  db: D1Database,
  ownerId: string,
  id: string,
  masterKey: string,
  transport: ConnectorTransport = fetchConnectorTransport,
  previousKey?: string,
  policy?: WorkloadIdentityPolicy,
) {
  if (!/^\d{1,24}$/.test(id)) throw new AppError('VALIDATION_ERROR', '通知编号无效', 422);
  const { row, credentials, previousPayloadJson } = await loadEnabledConnectionWithCredentials(
    db,
    ownerId,
    'github',
    masterKey,
    previousKey,
    policy,
  );
  const previous: GithubSnapshot | null = previousPayloadJson ? JSON.parse(previousPayloadJson) : null;
  if (!previous?.notifications?.some((t) => t.id === id)) throw missing();
  const response = await transport({
    provider: 'github',
    url: row.base_url + '/notifications/threads/' + id,
    method: 'PATCH',
    authMode: row.auth_mode,
    credentials,
    headers: githubHeaders,
  }).catch(() => null);
  if (!response?.ok)
    throw new AppError('GITHUB_READ_FAILED', 'GitHub 未确认已读，请检查通知权限后重试。', 502);
  // Discard any in-flight list fetch started before GitHub accepted this read.
  const ticket = await claimDatabaseSyncTicket(db, ownerId, row);
  if (!ticket) throw conflict();
  await db.batch(
    buildSyncFenceStatements(db, ownerId, ticket, [
      statement(
        db,
        `UPDATE service_snapshots SET payload_json=json_remove(payload_json,
      '$.notifications[' || (SELECT key FROM json_each(payload_json,'$.notifications') WHERE json_extract(value,'$.id')=?) || ']')
      WHERE owner_id=? AND connection_id=? AND EXISTS (SELECT 1 FROM json_each(payload_json,'$.notifications') WHERE json_extract(value,'$.id')=?)`,
        id,
        ownerId,
        row.id,
        id,
      ),
    ]),
  );
  return { id };
}

async function pullGithubSnapshot(
  db: D1Database,
  ownerId: string,
  row: ConnectionRow,
  credentials: ServiceCredentialsInput,
  config: ServiceConnectionConfig,
  transport: ConnectorTransport,
  rawPrev: GithubSnapshot | null,
  existingFailures: readonly StoredGithubWorkflowFailure[],
  resolvedCiRepos: ReadonlySet<string>,
  nowIso: string,
): Promise<{
  snapshot: GithubSnapshot;
  status: ConnectionStatus;
  warningError: string | null;
  signals: SignalCandidate[];
  resources: IndexedResourceItem[];
  scope: ReconcileScope;
  workflowFailureStmts: D1PreparedStatement[];
}> {
  // Never resurrect an already-resolved `github:ci_failed:<repo>` alert from a stale pre-migration
  // snapshot when `github_workflow_failures` has no unrecovered entries (including on 503 fallbacks).
  const prev: GithubSnapshot | null = rawPrev
    ? {
        ...rawPrev,
        repos: rawPrev.repos.map((r) =>
          r.ciStatus === 'failure' &&
          resolvedCiRepos.has(r.fullName) &&
          !existingFailures.some((f) => f.repo_full_name === r.fullName)
            ? { ...r, ciStatus: 'unknown', ciWorkflowName: null, ciUrl: null }
            : r,
        ),
      }
    : null;

  const ghHeaders = githubHeaders;
  // Explicit legacy repo lists keep their previous behavior until edited in settings.
  const inbox = config.githubInbox ?? !config.repos?.length;
  const ci = !inbox || config.monitorCi === true;

  const userRes = await transport({
    url: `${row.base_url}/user`,
    authMode: row.auth_mode,
    credentials,
    headers: ghHeaders,
  });
  if (!userRes.ok) {
    throw new Error(`GitHub GET /user 返回 HTTP ${userRes.status}`);
  }
  const userObj = parseJsonObjectSafe(userRes.text);
  const login = typeof userObj?.login === 'string' ? userObj.login.trim() : '';
  if (!login) throw new Error('无法识别 GitHub 登录用户名');

  const unread = inbox
    ? await fetchThreads(
        (page) =>
          transport({
            url: row.base_url + '/notifications?all=false&per_page=100&page=' + page,
            authMode: row.auth_mode,
            credentials,
            headers: ghHeaders,
          }),
        prev?.username === login ? (prev.notifications ?? []) : [],
      )
    : null;
  const [revRes, authPrRes, issueRes] = inbox
    ? []
    : await Promise.all([
        transport({
          url: `${row.base_url}/search/issues?q=${encodeURIComponent(`is:open is:pr review-requested:${login} archived:false`)}&per_page=50`,
          authMode: row.auth_mode,
          credentials,
          headers: ghHeaders,
        }),
        transport({
          url: `${row.base_url}/search/issues?q=${encodeURIComponent(`is:open is:pr author:${login} archived:false`)}&per_page=30`,
          authMode: row.auth_mode,
          credentials,
          headers: ghHeaders,
        }),
        transport({
          url: `${row.base_url}/search/issues?q=${encodeURIComponent(`is:open is:issue assignee:${login} archived:false`)}&per_page=20`,
          authMode: row.auth_mode,
          credentials,
          headers: ghHeaders,
        }),
      ]);
  const reposListRes =
    !ci || config.repos?.length
      ? null
      : await transport({
          url: `${row.base_url}/user/repos?sort=pushed&per_page=6`,
          authMode: row.auth_mode,
          credentials,
          headers: ghHeaders,
        });

  function extractRepoFromApiUrl(repoUrl: string | undefined): string {
    if (!repoUrl) return '';
    const idx = repoUrl.indexOf('/repos/');
    return idx >= 0 ? repoUrl.slice(idx + '/repos/'.length) : repoUrl;
  }

  function parseSearchPrItems(res: ConnectorResponse): {
    items: GithubPrItem[];
    complete: boolean;
  } | null {
    const parsed = parseJsonObjectSafe(res.text);
    if (!parsed || !Array.isArray(parsed.items)) return null;
    const rawItems = parsed.items as Record<string, unknown>[];
    const items = rawItems.map((item) => ({
      id: Number(item.id),
      number: Number(item.number),
      title: String(item.title ?? ''),
      repoFullName: extractRepoFromApiUrl(item.repository_url as string | undefined),
      htmlUrl: String(item.html_url ?? row.browser_url),
      author: String((item.user as { login?: string } | undefined)?.login ?? ''),
      updatedAt: String(item.updated_at ?? nowIso),
      draft: Boolean(item.draft),
    }));
    const incompleteFlag = parsed.incomplete_results === true;
    const totalCount = typeof parsed.total_count === 'number' ? parsed.total_count : items.length;
    return {
      items,
      complete: !incompleteFlag && totalCount <= items.length,
    };
  }

  const failedSubsets: string[] = [];
  const authoritativeSignalPrefixes: string[] = [];
  const authoritativeExactSignalKeys: string[] = [];
  const authoritativeResourceTypes: IndexedResourceItem['resourceType'][] = [];
  const workflowFailureStmts: D1PreparedStatement[] = [];
  const subsetStates: Record<string, SubsetSyncState> = inbox
    ? {}
    : {
        reviewPrs: 'failed',
        authoredPrs: 'failed',
        issues: 'failed',
        repos: 'failed',
      };
  const subsetFetchedAt: Record<string, string> = {
    ...(prev?.subsetFetchedAt ?? {}),
  };

  let reviewRequestedPrs: GithubPrItem[] = [];
  let authoredPrs: GithubPrItem[] = [];
  let assignedIssues: GithubIssueItem[] = [];
  if (unread) {
    subsetStates.notifications = unread.status;
    if (unread.status !== 'failed') subsetFetchedAt.notifications = nowIso;
    if (unread.warning) failedSubsets.push(unread.warning);
    authoritativeSignalPrefixes.push('github:pr_review:');
    authoritativeResourceTypes.push('pr');
    if (!ci) {
      authoritativeSignalPrefixes.push('github:ci_failed:');
      authoritativeResourceTypes.push('repo');
    }
  } else if (revRes && authPrRes && issueRes) {
    reviewRequestedPrs = prev?.reviewRequestedPrs ?? [];
    if (revRes.ok) {
      const parsedRev = parseSearchPrItems(revRes);
      if (parsedRev) {
        reviewRequestedPrs = parsedRev.items;
        subsetFetchedAt.reviewPrs = nowIso;
        if (parsedRev.complete) {
          subsetStates.reviewPrs = 'complete';
          authoritativeSignalPrefixes.push('github:pr_review:');
        } else {
          subsetStates.reviewPrs = 'partial';
          failedSubsets.push('review-prs 结果超单页上限或标记为 incomplete_results');
        }
      } else {
        failedSubsets.push('review-prs 响应缺少 items 数组');
      }
    } else {
      failedSubsets.push(`review-prs HTTP ${revRes.status}`);
    }

    authoredPrs = prev?.authoredPrs ?? [];
    if (authPrRes.ok) {
      const parsedAuth = parseSearchPrItems(authPrRes);
      if (parsedAuth) {
        authoredPrs = parsedAuth.items;
        subsetFetchedAt.authoredPrs = nowIso;
        subsetStates.authoredPrs = parsedAuth.complete ? 'complete' : 'partial';
      } else {
        failedSubsets.push('authored-prs 响应缺少 items 数组');
      }
    } else {
      failedSubsets.push(`authored-prs HTTP ${authPrRes.status}`);
    }

    if (subsetStates.reviewPrs === 'complete' && subsetStates.authoredPrs === 'complete') {
      authoritativeResourceTypes.push('pr');
    }

    assignedIssues = prev?.assignedIssues ?? [];
    if (issueRes.ok) {
      const parsedIssues = parseJsonObjectSafe(issueRes.text);
      if (parsedIssues && Array.isArray(parsedIssues.items)) {
        assignedIssues = (parsedIssues.items as Record<string, unknown>[]).map((item) => ({
          id: Number(item.id),
          number: Number(item.number),
          title: String(item.title ?? ''),
          repoFullName: extractRepoFromApiUrl(item.repository_url as string | undefined),
          htmlUrl: String(item.html_url ?? row.browser_url),
          updatedAt: String(item.updated_at ?? nowIso),
        }));
        subsetStates.issues = 'complete';
        subsetFetchedAt.issues = nowIso;
      } else {
        failedSubsets.push('issues 响应缺少 items 数组');
      }
    } else {
      failedSubsets.push(`issues HTTP ${issueRes.status}`);
    }
  }

  let repoTargets: {
    fullName: string;
    htmlUrl: string;
    defaultBranch: string;
    branchAuthoritative: boolean;
    openIssuesCount: number;
    pushedAt: string | null;
  }[] = [];

  if (ci && config.repos && config.repos.length > 0) {
    const uniqueConfiguredRepos = [...new Set(config.repos)].slice(0, 8);
    repoTargets = await Promise.all(
      uniqueConfiguredRepos.map(async (fullName) => {
        const prevRepo = prev?.repos.find((r) => r.fullName === fullName);
        const storedRepoBranch = existingFailures.find((f) => f.repo_full_name === fullName)?.branch;
        const metaRes = await transport({
          url: `${row.base_url}/repos/${fullName}`,
          authMode: row.auth_mode,
          credentials,
          headers: ghHeaders,
        }).catch(() => null);
        const meta = metaRes?.ok ? parseJsonObjectSafe(metaRes.text) : null;
        if (meta) {
          const explicitDefaultBranch =
            typeof meta.default_branch === 'string' && meta.default_branch.trim().length > 0
              ? meta.default_branch.trim()
              : null;
          return {
            fullName,
            htmlUrl: String(meta.html_url ?? `https://github.com/${fullName}`),
            defaultBranch:
              explicitDefaultBranch ?? prevRepo?.defaultBranch ?? storedRepoBranch ?? 'main',
            branchAuthoritative: explicitDefaultBranch !== null,
            openIssuesCount: Number(meta.open_issues_count ?? prevRepo?.openIssuesCount ?? 0),
            pushedAt: (meta.pushed_at as string | null) ?? prevRepo?.pushedAt ?? null,
          };
        }
        failedSubsets.push(`repo(${fullName}) HTTP ${metaRes?.status ?? 'ERR'}`);
        return {
          fullName,
          htmlUrl: prevRepo?.htmlUrl ?? `https://github.com/${fullName}`,
          defaultBranch: prevRepo?.defaultBranch ?? storedRepoBranch ?? 'main',
          branchAuthoritative: false,
          openIssuesCount: prevRepo?.openIssuesCount ?? 0,
          pushedAt: prevRepo?.pushedAt ?? null,
        };
      }),
    );
    authoritativeResourceTypes.push('repo');
  } else if (reposListRes?.ok) {
    let rawRepos: unknown = null;
    try {
      rawRepos = JSON.parse(reposListRes.text);
    } catch {
      rawRepos = null;
    }
    if (Array.isArray(rawRepos)) {
      const seenNames = new Set<string>();
      const uniqueRawRepos = (rawRepos as Record<string, unknown>[]).filter((r) => {
        const fn = String(r.full_name ?? '');
        if (!fn || seenNames.has(fn)) return false;
        seenNames.add(fn);
        return true;
      });
      repoTargets = uniqueRawRepos.slice(0, 6).map((r) => {
        const explicitDefaultBranch =
          typeof r.default_branch === 'string' && r.default_branch.trim().length > 0
            ? r.default_branch.trim()
            : null;
        return {
          fullName: String(r.full_name),
          htmlUrl: String(r.html_url ?? `https://github.com/${r.full_name}`),
          defaultBranch: explicitDefaultBranch ?? 'main',
          branchAuthoritative: explicitDefaultBranch !== null,
          openIssuesCount: Number(r.open_issues_count ?? 0),
          pushedAt: (r.pushed_at as string | null) ?? null,
        };
      });
      authoritativeResourceTypes.push('repo');
    } else {
      failedSubsets.push('repos 响应不是数组');
    }
  } else if (reposListRes) {
    failedSubsets.push(`repos HTTP ${reposListRes.status}`);
  }

  let repos: GithubRepoStatus[] = ci ? (prev?.repos ?? []) : [];
  if (repoTargets.length > 0) {
    let allRepoActionsHealthy = true;
    const FAILING_CONCLUSIONS = new Set(['failure', 'timed_out', 'startup_failure', 'action_required']);

    const repoResults = await Promise.all(
      repoTargets.map(async (repo) => {
        const repoStmts: D1PreparedStatement[] = [];
        const prevRepo = prev?.repos.find((r) => r.fullName === repo.fullName);

        if (
          repo.branchAuthoritative &&
          existingFailures.some(
            (f) => f.repo_full_name === repo.fullName && f.branch !== repo.defaultBranch,
          )
        ) {
          repoStmts.push(
            statement(
              db,
              'DELETE FROM github_workflow_failures WHERE owner_id = ? AND repo_full_name = ? AND branch != ?',
              ownerId,
              repo.fullName,
              repo.defaultBranch,
            ),
          );
        }

        const initialDbEntries = new Map<string, StoredGithubWorkflowFailure>();
        for (const f of existingFailures) {
          if (f.repo_full_name === repo.fullName && f.branch === repo.defaultBranch) {
            initialDbEntries.set(f.workflow_key, f);
          }
        }
        const unrecovered = new Map<string, StoredGithubWorkflowFailure>(initialDbEntries);

        // Runtime safety net if a pre-0011 snapshot existed without any row yet in `github_workflow_failures`
        // and the repository's CI alert is NOT already resolved in `inbox_items`.
        if (
          unrecovered.size === 0 &&
          !existingFailures.some((f) => f.repo_full_name === repo.fullName) &&
          !resolvedCiRepos.has(repo.fullName) &&
          prevRepo?.ciStatus === 'failure' &&
          prevRepo.defaultBranch === repo.defaultBranch
        ) {
          const legacyName = prevRepo.ciWorkflowName?.trim() || 'CI';
          const parsedRunId = extractRunIdFromGithubActionsUrl(prevRepo.ciUrl);
          const legacyKey =
            parsedRunId !== null ? `legacy:run:${parsedRunId}` : `legacy:unmapped:${legacyName}`;
          unrecovered.set(legacyKey, {
            repo_full_name: repo.fullName,
            branch: repo.defaultBranch,
            workflow_key: legacyKey,
            workflow_name: legacyName,
            failed_run_id: parsedRunId,
            failed_at: null,
            html_url: prevRepo.ciUrl,
          });
        }

        const emitFailureDiffStatements = () => {
          for (const oldKey of initialDbEntries.keys()) {
            if (!unrecovered.has(oldKey)) {
              repoStmts.push(
                statement(
                  db,
                  'DELETE FROM github_workflow_failures WHERE owner_id = ? AND repo_full_name = ? AND branch = ? AND workflow_key = ?',
                  ownerId,
                  repo.fullName,
                  repo.defaultBranch,
                  oldKey,
                ),
              );
            }
          }
          for (const [finalKey, finalEntry] of unrecovered.entries()) {
            const prevDb = initialDbEntries.get(finalKey);
            const unchanged =
              prevDb !== undefined &&
              prevDb.workflow_name === finalEntry.workflow_name &&
              prevDb.failed_run_id === finalEntry.failed_run_id &&
              prevDb.failed_at === finalEntry.failed_at &&
              prevDb.html_url === finalEntry.html_url;
            if (!unchanged) {
              repoStmts.push(
                statement(
                  db,
                  `INSERT INTO github_workflow_failures (
                    owner_id, repo_full_name, branch, workflow_key, workflow_name,
                    failed_run_id, failed_at, html_url, updated_at
                  ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
                  ON CONFLICT(owner_id, repo_full_name, branch, workflow_key) DO UPDATE SET
                    workflow_name = excluded.workflow_name,
                    failed_run_id = excluded.failed_run_id,
                    failed_at = excluded.failed_at,
                    html_url = excluded.html_url,
                    updated_at = excluded.updated_at`,
                  ownerId,
                  repo.fullName,
                  repo.defaultBranch,
                  finalKey,
                  finalEntry.workflow_name,
                  finalEntry.failed_run_id,
                  finalEntry.failed_at,
                  finalEntry.html_url,
                  nowIso,
                ),
              );
            }
          }
        };

        const buildFallbackFromUnrecovered = (): GithubRepoStatus => {
          const currentFailures = [...unrecovered.values()];
          if (currentFailures.length > 0) {
            return {
              fullName: repo.fullName,
              htmlUrl: repo.htmlUrl,
              defaultBranch: repo.defaultBranch,
              openIssuesCount: repo.openIssuesCount,
              pushedAt: repo.pushedAt,
              ciStatus: 'failure',
              ciWorkflowName: [...new Set(currentFailures.map((f) => f.workflow_name))].join('、'),
              ciUrl: currentFailures.find((f) => f.html_url)?.html_url ?? prevRepo?.ciUrl ?? null,
            };
          }
          return (
            prevRepo ?? {
              fullName: repo.fullName,
              htmlUrl: repo.htmlUrl,
              defaultBranch: repo.defaultBranch,
              openIssuesCount: repo.openIssuesCount,
              pushedAt: repo.pushedAt,
              ciStatus: 'unknown',
              ciWorkflowName: null,
              ciUrl: null,
            }
          );
        };

        // CRITICAL (P1-10): Query ONLY the default branch; NEVER fall back to unfiltered ?per_page=1!
        const runsRes = await transport({
          url: `${row.base_url}/repos/${repo.fullName}/actions/runs?branch=${encodeURIComponent(repo.defaultBranch)}&per_page=30`,
          authMode: row.auth_mode,
          credentials,
          headers: ghHeaders,
        }).catch(() => null);

        if (!runsRes || !runsRes.ok) {
          allRepoActionsHealthy = false;
          failedSubsets.push(`actions(${repo.fullName}) HTTP ${runsRes?.status ?? 'ERR'}`);
          emitFailureDiffStatements();
          return { repoStatus: buildFallbackFromUnrecovered(), stmts: repoStmts };
        }

        const runsObj = parseJsonObjectSafe(runsRes.text);
        if (!runsObj || !Array.isArray(runsObj.workflow_runs)) {
          allRepoActionsHealthy = false;
          failedSubsets.push(`actions(${repo.fullName}) 响应缺少 workflow_runs 数组`);
          emitFailureDiffStatements();
          return { repoStatus: buildFallbackFromUnrecovered(), stmts: repoStmts };
        }

        const workflowRuns = runsObj.workflow_runs as RawGithubWorkflowRun[];
        const extraVerifiedBranchRuns: RawGithubWorkflowRun[] = [];

        // Confirm workflow_id for any pre-0011 `legacy:*` failures via matching concrete run `id` AND `head_branch`
        // in `workflowRuns` (skipping conflicting branch items to query detail) or trusted upstream
        // `GET /repos/{fullName}/actions/runs/{run_id}`. Never accept omitted `id`, never accept mismatched branch,
        // never bypass standard recovery ordering checks, and never guess by display name!
        for (const [legacyKey, legacyEntry] of [...unrecovered.entries()]) {
          if (!legacyKey.startsWith('legacy:')) continue;

          let matchedRun: RawGithubWorkflowRun | null = null;
          if (legacyEntry.failed_run_id !== null) {
            const inList = workflowRuns.find(
              (r) =>
                typeof r.id === 'number' &&
                Number.isFinite(r.id) &&
                r.id === legacyEntry.failed_run_id &&
                typeof r.head_branch === 'string' &&
                r.head_branch.trim() === legacyEntry.branch &&
                typeof r.workflow_id === 'number' &&
                Number.isFinite(r.workflow_id),
            );
            if (inList) {
              matchedRun = inList;
            } else {
              const detailRes = await transport({
                url: `${row.base_url}/repos/${repo.fullName}/actions/runs/${legacyEntry.failed_run_id}`,
                authMode: row.auth_mode,
                credentials,
                headers: ghHeaders,
              }).catch(() => null);
              if (detailRes?.ok) {
                const detailObj = parseJsonObjectSafe(detailRes.text);
                if (
                  detailObj &&
                  !Array.isArray(detailObj.workflow_runs) &&
                  typeof detailObj.id === 'number' &&
                  Number.isFinite(detailObj.id) &&
                  detailObj.id === legacyEntry.failed_run_id &&
                  typeof detailObj.head_branch === 'string' &&
                  detailObj.head_branch.trim() === legacyEntry.branch &&
                  typeof detailObj.workflow_id === 'number' &&
                  Number.isFinite(detailObj.workflow_id)
                ) {
                  matchedRun = detailObj as RawGithubWorkflowRun;
                }
              }
            }
          }

          if (matchedRun && typeof matchedRun.workflow_id === 'number') {
            const canonicalKey = `id:${matchedRun.workflow_id}`;
            unrecovered.delete(legacyKey);

            const resolvedName =
              typeof matchedRun.name === 'string' && matchedRun.name.trim().length > 0
                ? matchedRun.name.trim()
                : legacyEntry.workflow_name;
            const isMatchedRunFailure =
              matchedRun.status === 'completed' &&
              typeof matchedRun.conclusion === 'string' &&
              FAILING_CONCLUSIONS.has(matchedRun.conclusion);
            const resolvedFailedAt = isMatchedRunFailure
              ? (extractGithubRunTimestamp(matchedRun).iso ?? legacyEntry.failed_at)
              : legacyEntry.failed_at;
            const resolvedUrl =
              typeof matchedRun.html_url === 'string' && matchedRun.html_url.trim().length > 0
                ? matchedRun.html_url
                : legacyEntry.html_url;
            const existingCanonical = unrecovered.get(canonicalKey);
            if (
              !existingCanonical ||
              (existingCanonical.failed_run_id !== null &&
                legacyEntry.failed_run_id !== null &&
                legacyEntry.failed_run_id > existingCanonical.failed_run_id)
            ) {
              unrecovered.set(canonicalKey, {
                repo_full_name: repo.fullName,
                branch: repo.defaultBranch,
                workflow_key: canonicalKey,
                workflow_name: resolvedName,
                failed_run_id: legacyEntry.failed_run_id,
                failed_at: resolvedFailedAt,
                html_url: resolvedUrl,
              });
            }

            extraVerifiedBranchRuns.push(matchedRun);
          } else {
            allRepoActionsHealthy = false;
            failedSubsets.push(
              `actions(${repo.fullName}) 旧版失败记录 ${legacyEntry.workflow_name}${
                legacyEntry.failed_run_id !== null ? `#${legacyEntry.failed_run_id}` : ''
              } 暂无法从上游确认一致的编号、分支与 workflow_id`,
            );
          }
        }

        // Strictly accept ONLY runs whose `head_branch` explicitly matches `repo.defaultBranch`,
        // merging any verified off-page detail runs without duplicating by run `id`.
        const branchRuns = workflowRuns.filter(
          (run) => typeof run.head_branch === 'string' && run.head_branch.trim() === repo.defaultBranch,
        );
        for (const extra of extraVerifiedBranchRuns) {
          if (
            typeof extra.head_branch === 'string' &&
            extra.head_branch.trim() === repo.defaultBranch &&
            !branchRuns.some((r) => typeof r.id === 'number' && r.id === extra.id)
          ) {
            branchRuns.push(extra);
          }
        }

        interface AnnotatedRun {
          run: RawGithubWorkflowRun;
          index: number;
          runId: number | null;
          tsIso: string | null;
          tsMs: number | null;
        }

        const groupedRuns = new Map<string, AnnotatedRun[]>();
        branchRuns.forEach((run, index) => {
          const wfKey = deriveGithubWorkflowKey(run);
          const runId = typeof run.id === 'number' && Number.isFinite(run.id) ? run.id : null;
          const ts = extractGithubRunTimestamp(run);
          const list = groupedRuns.get(wfKey) ?? [];
          list.push({ run, index, runId, tsIso: ts.iso, tsMs: ts.ms });
          groupedRuns.set(wfKey, list);
        });

        interface WorkflowState {
          key: string;
          name: string;
          latestAnyUrl: string | null;
          hasInProgress: boolean;
          decisiveConclusion: 'success' | 'failure' | null;
          decisiveUrl: string | null;
          decisiveRunId: number | null;
          decisiveAt: string | null;
        }

        const byWorkflow = new Map<string, WorkflowState>();
        for (const [wfKey, rawList] of groupedRuns.entries()) {
          const sorted = [...rawList].sort((a, b) => {
            if (a.runId !== null && b.runId !== null && a.runId !== b.runId) {
              return b.runId - a.runId;
            }
            if (a.tsMs !== null && b.tsMs !== null && a.tsMs !== b.tsMs) {
              return b.tsMs - a.tsMs;
            }
            return a.index - b.index;
          });

          const newest = sorted[0]!;
          const cleanName =
            typeof newest.run.name === 'string' && newest.run.name.trim().length > 0
              ? newest.run.name.trim()
              : 'CI';
          const wf: WorkflowState = {
            key: wfKey,
            name: cleanName,
            latestAnyUrl: newest.run.html_url ?? null,
            hasInProgress: false,
            decisiveConclusion: null,
            decisiveUrl: null,
            decisiveRunId: null,
            decisiveAt: null,
          };

          for (const item of sorted) {
            if (item.run.status && item.run.status !== 'completed') {
              wf.hasInProgress = true;
            } else if (item.run.status === 'completed' && wf.decisiveConclusion === null) {
              if (item.run.conclusion === 'success') {
                wf.decisiveConclusion = 'success';
                wf.decisiveUrl = item.run.html_url ?? wf.latestAnyUrl;
                wf.decisiveRunId = item.runId;
                wf.decisiveAt = item.tsIso;
              } else if (item.run.conclusion && FAILING_CONCLUSIONS.has(item.run.conclusion)) {
                wf.decisiveConclusion = 'failure';
                wf.decisiveUrl = item.run.html_url ?? wf.latestAnyUrl;
                wf.decisiveRunId = item.runId;
                wf.decisiveAt = item.tsIso;
              }
              // Note: `skipped`, `neutral`, `cancelled` intentionally leave `decisiveConclusion === null`!
            }
          }

          byWorkflow.set(wfKey, wf);
        }

        // Reconcile each workflow's latest decisive outcome against persisted `unrecovered` set
        for (const [wfKey, wf] of byWorkflow.entries()) {
          const stored = unrecovered.get(wfKey);
          if (wf.decisiveConclusion === 'failure') {
            if (
              !stored ||
              shouldReplaceStoredGithubFailure({ runId: wf.decisiveRunId, tsIso: wf.decisiveAt }, stored)
            ) {
              unrecovered.set(wfKey, {
                repo_full_name: repo.fullName,
                branch: repo.defaultBranch,
                workflow_key: wfKey,
                workflow_name: wf.name,
                failed_run_id: wf.decisiveRunId ?? stored?.failed_run_id ?? null,
                failed_at: wf.decisiveAt ?? stored?.failed_at ?? null,
                html_url: wf.decisiveUrl ?? stored?.html_url ?? null,
              });
            }
          } else if (wf.decisiveConclusion === 'success') {
            if (stored) {
              const verdict = compareGithubSuccessAgainstStoredFailure(
                { runId: wf.decisiveRunId, tsIso: wf.decisiveAt },
                stored,
              );
              if (verdict === 'confirmed_recovery') {
                unrecovered.delete(wfKey);
              } else if (verdict === 'missing_order_evidence') {
                allRepoActionsHealthy = false;
                failedSubsets.push(
                  `actions(${repo.fullName}) 工作流 ${wf.name} 成功运行缺少可比较的 id 或时间戳`,
                );
              }
            }
          }
          // Non-decisive (`in_progress`, `skipped`, `neutral`, `cancelled`), unmapped `legacy:*` items,
          // or workflows absent from this page intentionally leave their `unrecovered` entries untouched!
        }

        emitFailureDiffStatements();

        const remainingFailures = [...unrecovered.values()];
        const wfList = [...byWorkflow.values()];
        const passingWfs = wfList.filter((w) => w.decisiveConclusion === 'success');
        const anyInProgress = wfList.some((w) => w.hasInProgress);

        let ciStatus: GithubRepoStatus['ciStatus'] = 'unknown';
        let ciWorkflowName: string | null = branchRuns[0]?.name ?? prevRepo?.ciWorkflowName ?? null;
        let ciUrl: string | null = branchRuns[0]?.html_url ?? prevRepo?.ciUrl ?? null;

        if (remainingFailures.length > 0) {
          ciStatus = 'failure';
          ciWorkflowName = [...new Set(remainingFailures.map((f) => f.workflow_name))].join('、');
          const activeFailingWf = wfList.find((w) => w.decisiveConclusion === 'failure');
          ciUrl =
            activeFailingWf?.decisiveUrl ??
            remainingFailures.find((f) => f.html_url)?.html_url ??
            prevRepo?.ciUrl ??
            ciUrl;
          authoritativeExactSignalKeys.push(`github:ci_failed:${repo.fullName}`);
        } else if (passingWfs.length > 0) {
          const primaryPass = passingWfs[0]!;
          ciWorkflowName = primaryPass.name;
          ciUrl = primaryPass.decisiveUrl ?? ciUrl;
          ciStatus = anyInProgress ? 'in_progress' : 'success';
          authoritativeExactSignalKeys.push(`github:ci_failed:${repo.fullName}`);
        } else if (anyInProgress) {
          ciStatus = 'in_progress';
        }

        return {
          repoStatus: {
            fullName: repo.fullName,
            htmlUrl: repo.htmlUrl,
            defaultBranch: repo.defaultBranch,
            openIssuesCount: repo.openIssuesCount,
            pushedAt: repo.pushedAt,
            ciStatus,
            ciWorkflowName,
            ciUrl,
          },
          stmts: repoStmts,
        };
      }),
    );

    repos = repoResults.map((r) => r.repoStatus);
    for (const r of repoResults) {
      workflowFailureStmts.push(...r.stmts);
    }

    if (allRepoActionsHealthy) {
      subsetStates.repos = 'complete';
      subsetFetchedAt.repos = nowIso;
    } else {
      subsetStates.repos = 'partial';
    }
  }

  if (ci && reposListRes?.ok && !repoTargets.length && authoritativeResourceTypes.includes('repo')) {
    repos = [];
    subsetStates.repos = 'complete';
    subsetFetchedAt.repos = nowIso;
  }
  const snapshot: GithubSnapshot = {
    ...(unread ? { notifications: unread.threads, monitorCi: ci } : {}),
    connectionId: row.id,
    connectionName: row.name,
    browserUrl: typeof userObj?.html_url === 'string' ? userObj.html_url : 'https://github.com',
    fetchedAt: nowIso,
    subsetStates,
    subsetFetchedAt,
    username: login,
    reviewRequestedPrs,
    authoredPrs,
    assignedIssues,
    repos,
  };

  const signals: SignalCandidate[] = [];
  for (const repo of repos) {
    if (repo.ciStatus === 'failure') {
      signals.push({
        dedupKey: `github:ci_failed:${repo.fullName}`,
        severity: 'warning',
        title: `GitHub Actions 构建失败：${repo.fullName}`,
        summary: `默认分支 ${repo.defaultBranch} 工作流 ${repo.ciWorkflowName ?? 'CI'} 最近一次已完成运行未通过`,
        targetUrl: repo.ciUrl ?? repo.htmlUrl,
        targetView: 'hub-dev',
      });
    }
  }
  if (subsetStates.reviewPrs === 'complete' || subsetStates.reviewPrs === 'partial') {
    for (const pr of reviewRequestedPrs) {
      signals.push({
        dedupKey: `github:pr_review:${pr.id}`,
        severity: 'info',
        title: `待审 PR：${pr.repoFullName}#${pr.number}`,
        summary: `${pr.title}（来自 @${pr.author}）`,
        targetUrl: pr.htmlUrl,
        targetView: 'hub-dev',
      });
    }
  }

  const resources: IndexedResourceItem[] = [
    ...repos.map((r) => ({
      id: `github:repo:${r.fullName}`,
      source: 'github' as const,
      resourceType: 'repo' as const,
      title: r.fullName,
      subtitle: `CI (${r.defaultBranch}): ${r.ciStatus === 'success' ? '通过' : r.ciStatus === 'failure' ? '失败' : r.ciStatus === 'in_progress' ? '运行中' : '未知'}`,
      targetUrl: r.htmlUrl,
      targetView: 'hub-dev' as const,
    })),
    ...[...reviewRequestedPrs, ...authoredPrs].map((pr) => ({
      id: `github:pr:${pr.id}`,
      source: 'github' as const,
      resourceType: 'pr' as const,
      title: `${pr.repoFullName}#${pr.number} ${pr.title}`,
      subtitle: `PR · @${pr.author}`,
      targetUrl: pr.htmlUrl,
      targetView: 'hub-dev' as const,
    })),
  ];

  return {
    snapshot,
    status: failedSubsets.length > 0 ? 'degraded' : 'ok',
    warningError:
      failedSubsets.length > 0
        ? `部分 GitHub 查询异常或不完整（${failedSubsets.join(', ')}），已保留上次缓存状态与未确认告警`
        : null,
    signals,
    resources,
    scope: {
      authoritativeSignalPrefixes,
      authoritativeExactSignalKeys,
      authoritativeResourceTypes,
    },
    workflowFailureStmts,
  };
}

async function pullCloudflareSnapshot(
  row: ConnectionRow,
  credentials: ServiceCredentialsInput,
  transport: ConnectorTransport,
  prev: CloudflareSnapshot | null,
  nowIso: string,
  config: ServiceConnectionConfig,
): Promise<{
  snapshot: CloudflareSnapshot;
  status: ConnectionStatus;
  warningError: string | null;
  signals: SignalCandidate[];
  resources: IndexedResourceItem[];
  scope: ReconcileScope;
}> {
  const zones: CloudflareZoneSummary[] = [];
  const accountNames = new Map<string,string>();
  if (config.cloudflareAccountId) accountNames.set(config.cloudflareAccountId, '指定账户');
  let page = 1;
  let totalPages = 1;
  let declaredTotalCount: number | undefined;

  while (page <= totalPages && page <= MAX_CLOUDFLARE_ZONE_PAGES) {
    const zonesRes = await transport({
      url: `${row.base_url}/zones?per_page=50&page=${page}`,
      authMode: row.auth_mode,
      credentials,
    });
    if (!zonesRes.ok) {
      throw new Error(`Cloudflare GET /zones 返回 HTTP ${zonesRes.status}`);
    }
    const zonesPayload = parseJsonObjectSafe(zonesRes.text) as {
      success?: boolean;
      result?: {
        id: string;
        name: string;
        status: string;
        plan?: { name?: string };
        account?: { id?: string; name?: string };
      }[];
      result_info?: { total_pages?: number; total_count?: number };
    } | null;

    if (!zonesPayload || zonesPayload.success === false || !Array.isArray(zonesPayload.result)) {
      throw new Error('Cloudflare GET /zones 响应缺少有效的 result 数组');
    }

    for (const z of zonesPayload.result) {
      const id = z.account?.id;
      if (id && /^[a-f0-9]{32}$/i.test(id) && (!config.cloudflareAccountId || id === config.cloudflareAccountId)) {
        accountNames.set(id, z.account?.name || id.slice(0,8));
      }
      zones.push({
        id: z.id,
        name: z.name,
        status: z.status,
        planName: z.plan?.name ?? 'Free',
      });
    }
    totalPages = Math.max(1, Number(zonesPayload.result_info?.total_pages ?? 1));
    if (typeof zonesPayload.result_info?.total_count === 'number') {
      declaredTotalCount = zonesPayload.result_info.total_count;
    }
    page++;
  }

  const zonesTruncated =
    totalPages > MAX_CLOUDFLARE_ZONE_PAGES ||
    (typeof declaredTotalCount === 'number' && zones.length < declaredTotalCount);
  const activeZones = zones.filter(z => z.status === 'active');

  const subsetStates: Record<string, SubsetSyncState> = {
    zones: zonesTruncated ? 'partial' : 'complete',
    traffic24h: activeZones.length === 0 ? 'complete' : 'unknown',
  };
  const subsetFetchedAt: Record<string, string> = {
    ...(prev?.subsetFetchedAt ?? {}),
    zones: nowIso,
  };

  let traffic24h: CloudflareSnapshot['traffic24h'] = prev?.traffic24h ?? null;
  let status: ConnectionStatus = zonesTruncated ? 'degraded' : 'ok';
  const warnings: string[] = [];
  if (zonesTruncated) {
    warnings.push(
      `域名总数超出单轮分页上限（已同步前 ${zones.length} 个域名，未读取分页的告警保持不变）`,
    );
  }

  if (activeZones.length === 0) {
    traffic24h = null;
  } else {
    const untilMs = Date.parse(nowIso) || Date.now();
    const sinceIso = new Date(untilMs - 86_400_000).toISOString();
    const untilIso = new Date(untilMs).toISOString();

    let totalRequests = 0;
    let totalBytes = 0;
    let totalCachedBytes = 0;
    let totalThreats = 0;
    let allChunksOk = true;

    for (let offset = 0; offset < activeZones.length; offset += 15) {
      const chunkIds = activeZones.slice(offset, offset + 15).map(z => z.id);
      const gqlQuery = {
        query: `query($zones: [string!], $since: Time!, $until: Time!) {
          viewer {
            zones(filter: { zoneTag_in: $zones }) {
              httpRequests1hGroups(limit: 1000, filter: { datetime_geq: $since, datetime_lt: $until }) {
                sum { requests bytes cachedBytes threats }
              }
            }
          }
        }`,
        variables: {
          zones: chunkIds,
          since: sinceIso,
          until: untilIso,
        },
      };
      const gqlRes = await transport({
        url: `${row.base_url}/graphql`,
        method: 'POST',
        authMode: row.auth_mode,
        credentials,
        body: JSON.stringify(gqlQuery),
      }).catch(() => null);

      if (!gqlRes?.ok) {
        allChunksOk = false;
        break;
      }
      const gqlBody = parseJsonObjectSafe(gqlRes.text) as {
        errors?: { message?: string }[] | null;
        data?: {
          viewer?: {
            zones?: {
              httpRequests1hGroups?: {
                sum?: {
                  requests?: number;
                  bytes?: number;
                  cachedBytes?: number;
                  threats?: number;
                };
              }[];
              httpRequests1dGroups?: {
                sum?: {
                  requests?: number;
                  bytes?: number;
                  cachedBytes?: number;
                  threats?: number;
                };
              }[];
            }[];
          };
        };
      } | null;
      if (!gqlBody || (Array.isArray(gqlBody.errors) && gqlBody.errors.length > 0)) {
        allChunksOk = false;
        break;
      }
      const zoneGroups = gqlBody.data?.viewer?.zones;
      if (!Array.isArray(zoneGroups)) {
        allChunksOk = false;
        break;
      }
      for (const z of zoneGroups) {
        const groups = z.httpRequests1hGroups ?? z.httpRequests1dGroups ?? [];
        for (const g of groups) {
          totalRequests += g.sum?.requests ?? 0;
          totalBytes += g.sum?.bytes ?? 0;
          totalCachedBytes += g.sum?.cachedBytes ?? 0;
          totalThreats += g.sum?.threats ?? 0;
        }
      }
    }

    if (allChunksOk) {
      traffic24h = {
        requests: totalRequests,
        bytes: totalBytes,
        cachedBytes: totalCachedBytes,
        cacheHitPercent:
          totalBytes > 0 ? Math.round((totalCachedBytes / totalBytes) * 1000) / 10 : null,
        threats: totalThreats,
      };
      subsetStates.traffic24h = 'complete';
      subsetFetchedAt.traffic24h = nowIso;
    } else {
      status = 'degraded';
      subsetStates.traffic24h = 'failed';
      warnings.push('API Token 未授予 Analytics Read 权限或 GraphQL 返回错误，已略过 24h 流量更新');
    }
  }

  const accounts = [];
  if (accountNames.size > 4) warnings.push('仅同步前 4 个账户，可在连接器设置指定账户');
  for (const [id, name] of [...accountNames].slice(0,4)) {
    const account = await readAccountUsage({id,name},row.base_url,transport,{authMode:row.auth_mode,credentials},nowIso);
    accounts.push(account);
    warnings.push(...account.warnings);
  }
  if (warnings.length) status = 'degraded';
  const snapshot: CloudflareSnapshot = {
    accounts,
    connectionId: row.id,
    connectionName: row.name,
    browserUrl: row.browser_url.includes('api.cloudflare.com')
      ? 'https://dash.cloudflare.com'
      : row.browser_url,
    fetchedAt: nowIso,
    subsetStates,
    subsetFetchedAt,
    zonesCount: zones.length,
    activeZonesCount: activeZones.length,
    ...(zonesTruncated ? { zonesTruncated: true } : {}),
    ...(declaredTotalCount !== undefined ? { totalAvailableZones: declaredTotalCount } : {}),
    zones,
    traffic24h,
  };

  const signals: SignalCandidate[] = zones
    .filter(z => z.status !== 'active')
    .map(z => ({
      dedupKey: `cloudflare:zone_inactive:${z.id}`,
      severity: 'warning' as const,
      title: `Cloudflare 域名状态非活跃：${z.name}`,
      summary: `当前状态为 ${z.status}`,
      targetUrl: 'https://dash.cloudflare.com',
      targetView: 'hub-ops' as const,
    }));

  const authoritativeExactSignalKeys: string[] = [];
  for (const account of accounts) {
    for (const check of quotaChecks(account, config.freeQuotaAlerts !== false)) {
      authoritativeExactSignalKeys.push(check.dedupKey);
      if (check.ratio >= .8) signals.push({
        dedupKey: check.dedupKey, severity: check.ratio >= .95 ? 'critical' : 'warning',
        title: 'Cloudflare ' + check.title + '已达免费额度的 ' + Math.floor(check.ratio * 100) + '%',
        summary: account.name + ' · 根据账户分析估算，按免费方案对照',
        targetUrl: 'https://dash.cloudflare.com/' + account.id,
        targetView: 'hub-ops',
      });
    }
  }
  const resources: IndexedResourceItem[] = zones.map(z => ({
    id: `cf:zone:${z.id}`,
    source: 'cloudflare' as const,
    resourceType: 'zone' as const,
    title: z.name,
    subtitle: `Cloudflare · ${z.status} · ${z.planName}`,
    targetUrl: 'https://dash.cloudflare.com',
    targetView: 'hub-ops' as const,
  }));

  return {
    snapshot,
    status,
    warningError: warnings.length > 0 ? warnings.join('；') : null,
    signals,
    resources,
    scope: {
      authoritativeExactSignalKeys,
      // Never auto-resolve unseen zones if pagination stopped before total_pages!
      authoritativeSignalPrefixes: zonesTruncated ? [] : ['cloudflare:zone_inactive:'],
      authoritativeResourceTypes: zonesTruncated ? [] : ['zone'],
    },
  };
}

async function pullCustomHttpSnapshot(
  row: ConnectionRow,
  credentials: ServiceCredentialsInput,
  config: ServiceConnectionConfig,
  transport: ConnectorTransport,
  nowIso: string,
): Promise<CustomHttpSnapshot> {
  const res = await transport({
    url: row.base_url,
    authMode: row.auth_mode,
    credentials,
  });
  if (!res.ok) {
    throw new Error(`HTTP ${res.status}`);
  }

  let parsed: unknown = {};
  try {
    parsed = JSON.parse(res.text);
  } catch {
    throw new Error('自定义服务未返回有效的 JSON 数据');
  }

  const configuredFields: CustomHttpMetricField[] =
    config.customMetrics && config.customMetrics.length > 0
      ? config.customMetrics
      : parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? Object.keys(parsed as Record<string, unknown>)
            .filter(k => !UNSAFE_OBJECT_KEYS.has(k))
            .slice(0, 4)
            .map(k => ({ label: k, path: k }))
        : [];

  const metrics: CustomHttpEvaluatedMetric[] = configuredFields.map(field => ({
    label: field.label,
    path: field.path,
    value: extractJsonPathValue(parsed, field.path),
    ...(field.unit ? { unit: field.unit } : {}),
  }));

  return {
    connectionId: row.id,
    connectionName: row.name,
    browserUrl: row.browser_url,
    fetchedAt: nowIso,
    httpStatus: res.status,
    metrics,
  };
}

// ---------------------------------------------------------------------------
// Server-Side API-Token Proxy Actions (Metapi Only; CA/NekOps Use Browser Direct mTLS!)
// ---------------------------------------------------------------------------

async function invokeApiTokenUpstreamJson<T>(
  db: D1Database,
  ownerId: string,
  provider: 'metapi',
  masterSecret: string,
  transport: ConnectorTransport,
  path: string,
  method: string,
  payload?: unknown,
  previousMasterSecret?: string,
  workloadPolicy?: WorkloadIdentityPolicy,
): Promise<T> {
  const { row, credentials } = await loadEnabledConnectionWithCredentials(
    db,
    ownerId,
    provider,
    masterSecret,
    previousMasterSecret,
    workloadPolicy,
  );
  const res = await transport({
    url: `${row.base_url}${path}`,
    provider,
    method,
    authMode: row.auth_mode,
    credentials,
    ...(payload !== undefined ? { body: JSON.stringify(payload) } : {}),
  });
  if (!res.ok) {
    let detail = `HTTP ${res.status}`;
    try {
      const parsed = JSON.parse(res.text) as {
        error?: string | { message?: string };
        message?: string;
      };
      detail =
        parsed.message ??
        (typeof parsed.error === 'string' ? parsed.error : parsed.error?.message) ??
        detail;
    } catch {
      if (res.text) detail = res.text.slice(0, 200);
    }
    const cleanDetail = sanitizeUpstreamError(detail);
    throw new AppError(
      'UPSTREAM_ACTION_FAILED',
      `${row.name} 操作未通过：${cleanDetail}`,
      res.status >= 400 && res.status < 500 ? res.status : 502,
    );
  }
  return (res.text ? JSON.parse(res.text) : {}) as T;
}

export async function metapiRefreshHealthAction(
  db: D1Database,
  ownerId: string,
  masterSecret: string,
  transport: ConnectorTransport = fetchConnectorTransport,
  previousMasterSecret?: string,
  workloadPolicy?: WorkloadIdentityPolicy,
): Promise<Record<string, unknown>> {
  const result = await invokeApiTokenUpstreamJson<Record<string, unknown>>(
    db,
    ownerId,
    'metapi',
    masterSecret,
    transport,
    '/api/accounts/health/refresh',
    'POST',
    { wait: true },
    previousMasterSecret,
    workloadPolicy,
  );
  await syncServiceConnection(
    db,
    ownerId,
    'metapi',
    masterSecret,
    transport,
    previousMasterSecret,
    workloadPolicy,
  ).catch(() => undefined);
  return result;
}

export async function metapiRefreshAccountBalanceAction(
  db: D1Database,
  ownerId: string,
  accountId: number,
  masterSecret: string,
  transport: ConnectorTransport = fetchConnectorTransport,
  previousMasterSecret?: string,
  workloadPolicy?: WorkloadIdentityPolicy,
): Promise<Record<string, unknown>> {
  const result = await invokeApiTokenUpstreamJson<Record<string, unknown>>(
    db,
    ownerId,
    'metapi',
    masterSecret,
    transport,
    `/api/accounts/${accountId}/balance`,
    'POST',
    {},
    previousMasterSecret,
    workloadPolicy,
  );
  await syncServiceConnection(
    db,
    ownerId,
    'metapi',
    masterSecret,
    transport,
    previousMasterSecret,
    workloadPolicy,
  ).catch(() => undefined);
  return result;
}

export async function metapiClearRouteCooldownAction(
  db: D1Database,
  ownerId: string,
  routeId: number,
  masterSecret: string,
  transport: ConnectorTransport = fetchConnectorTransport,
  previousMasterSecret?: string,
  workloadPolicy?: WorkloadIdentityPolicy,
): Promise<Record<string, unknown>> {
  const result = await invokeApiTokenUpstreamJson<Record<string, unknown>>(
    db,
    ownerId,
    'metapi',
    masterSecret,
    transport,
    `/api/routes/${routeId}/cooldown/clear`,
    'POST',
    {},
    previousMasterSecret,
    workloadPolicy,
  );
  await syncServiceConnection(
    db,
    ownerId,
    'metapi',
    masterSecret,
    transport,
    previousMasterSecret,
    workloadPolicy,
  ).catch(() => undefined);
  return result;
}

// ---------------------------------------------------------------------------
// Unified Inbox Queries & Actions
// ---------------------------------------------------------------------------

export async function listInbox(
  db: D1Database,
  ownerId: string,
  query: InboxQuery = {},
  todayDate?: string,
): Promise<InboxPage> {
  await reconcileTodoInboxItems(db, ownerId, todayDate);

  const filter = query.filter ?? 'active';
  const where: string[] = ['owner_id = ?'];
  const args: SqlValue[] = [ownerId];

  if (filter === 'unread') {
    where.push('archived_at IS NULL AND read_at IS NULL');
  } else if (filter === 'active') {
    where.push('archived_at IS NULL');
  } else if (filter === 'archived') {
    where.push('archived_at IS NOT NULL');
  }

  if (query.source) {
    where.push('source = ?');
    args.push(query.source);
  }

  const results = await db.batch([
    statement(db, 'SELECT data_revision FROM workspace_state WHERE owner_id = ?', ownerId),
    statement(
      db,
      `SELECT
        count(CASE WHEN archived_at IS NULL AND read_at IS NULL THEN 1 END) AS unread,
        count(CASE WHEN archived_at IS NULL THEN 1 END) AS active,
        count(CASE WHEN archived_at IS NULL AND severity = 'critical' THEN 1 END) AS critical,
        count(CASE WHEN archived_at IS NULL AND severity = 'warning' THEN 1 END) AS warning,
        count(CASE WHEN archived_at IS NOT NULL THEN 1 END) AS archived
       FROM inbox_items WHERE owner_id = ?`,
      ownerId,
    ),
    statement(
      db,
      `SELECT * FROM inbox_items
       WHERE ${where.join(' AND ')}
       ORDER BY
         CASE WHEN read_at IS NULL THEN 0 ELSE 1 END ASC,
         CASE severity
           WHEN 'critical' THEN 0
           WHEN 'warning' THEN 1
           WHEN 'info' THEN 2
           ELSE 3
         END ASC,
         last_seen_at DESC,
         id ASC
       LIMIT 200`,
      ...args,
    ),
  ]);

  const state = results[0]!.results[0] as { data_revision: number } | undefined;
  if (!state) throw missing();
  const c = results[1]!.results[0] as InboxCounts;
  const rows = results[2]!.results as unknown as InboxRow[];

  return {
    items: rows.map(inboxDto),
    counts: {
      unread: c.unread ?? 0,
      active: c.active ?? 0,
      critical: c.critical ?? 0,
      warning: c.warning ?? 0,
      archived: c.archived ?? 0,
    },
    revision: state.data_revision,
  };
}

export async function applyInboxAction(
  db: D1Database,
  ownerId: string,
  input: InboxActionInput,
): Promise<MutationResult<{ updated: boolean }>> {
  return mutate(db, ownerId, input.operationId, ['inbox.action', input], async state => {
    const now = new Date().toISOString();
    const ids = input.ids ?? [];
    const stmts: D1PreparedStatement[] = [];

    if (input.action === 'mark_all_read') {
      stmts.push(
        statement(
          db,
          'UPDATE inbox_items SET read_at = ? WHERE owner_id = ? AND archived_at IS NULL AND read_at IS NULL',
          now,
          ownerId,
        ),
      );
    } else if (input.action === 'archive_resolved') {
      stmts.push(
        statement(
          db,
          "UPDATE inbox_items SET archived_at = ?, archived_reason = 'manual', read_at = COALESCE(read_at, ?) WHERE owner_id = ? AND archived_at IS NULL AND (severity = 'resolved' OR read_at IS NOT NULL)",
          now,
          now,
          ownerId,
        ),
      );
    } else if (ids.length > 0) {
      for (const id of ids) {
        if (input.action === 'mark_read') {
          stmts.push(
            statement(
              db,
              'UPDATE inbox_items SET read_at = COALESCE(read_at, ?) WHERE owner_id = ? AND id = ?',
              now,
              ownerId,
              id,
            ),
          );
        } else if (input.action === 'mark_unread') {
          stmts.push(
            statement(
              db,
              'UPDATE inbox_items SET read_at = NULL WHERE owner_id = ? AND id = ?',
              ownerId,
              id,
            ),
          );
        } else if (input.action === 'archive') {
          stmts.push(
            statement(
              db,
              "UPDATE inbox_items SET archived_at = COALESCE(archived_at, ?), archived_reason = 'manual', read_at = COALESCE(read_at, ?) WHERE owner_id = ? AND id = ?",
              now,
              now,
              ownerId,
              id,
            ),
          );
        } else if (input.action === 'unarchive') {
          stmts.push(
            statement(
              db,
              'UPDATE inbox_items SET archived_at = NULL, archived_reason = NULL WHERE owner_id = ? AND id = ?',
              ownerId,
              id,
            ),
          );
        }
      }
    }

    return {
      statements: stmts,
      result: { data: { updated: true }, revision: state.data_revision + 1 },
    };
  });
}
