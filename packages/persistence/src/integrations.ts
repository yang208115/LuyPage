import {
  AppError,
  assertSafeConnectorUrl,
  isValidIsoDate,
  searchKey,
  SINGLETON_PROVIDERS,
  type CloudflareSnapshot,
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
  type LuycaCreateIdentityInput,
  type LuycaIdentitySummary,
  type LuycaIssueCertInput,
  type LuycaSignSshUserInput,
  type LuycaSnapshot,
  type LuycaTemplateSummary,
  type MetapiAccountSummary,
  type MetapiRouteSummary,
  type MetapiSiteSummary,
  type MetapiSnapshot,
  type MutationResult,
  type NekopsAssetSnapshot,
  type NekopsInspectNodeInput,
  type NekopsMonitorSnapshot,
  type NekopsNodeSnapshot,
  type NekopsSnapshot,
  type SaveServiceConnectionInput,
  type ServiceConnection,
  type ServiceConnectionConfig,
  type ServiceCredentialSummary,
  type ServiceCredentialsInput,
  type ServiceProvider,
  type VersionInput,
} from '@luypage/contracts';
import {
  decryptCredentials,
  encryptCredentials,
  hasAnyCredential,
  summarizeCredentials,
} from './crypto-vault';
import { conflict, missing, mutate, statement, type SqlValue } from './database';

export interface ConnectorRequestOptions {
  url: string;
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
const FORBIDDEN_CUSTOM_HEADERS = new Set([
  'host',
  'content-length',
  'transfer-encoding',
  'connection',
  'upgrade',
  'cookie',
]);

export const fetchConnectorTransport: ConnectorTransport = async req => {
  const safeUrl = assertSafeConnectorUrl(req.url);
  if (
    req.authMode === 'mtls_cert' &&
    (req.credentials?.clientCertPem || req.credentials?.clientKeyPem)
  ) {
    throw new AppError(
      'MTLS_REQUIRES_NODE_HOST',
      'mTLS 客户端证书直连仅在自有 VPS Node.js 宿主下支持。',
      501,
    );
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
  const buf = await res.arrayBuffer();
  if (buf.byteLength > MAX_RESPONSE_BYTES) {
    throw new Error('上游服务响应超过 2 MiB 安全上限');
  }
  const text = new TextDecoder().decode(buf);
  return {
    status: res.status,
    ok: res.status >= 200 && res.status < 300,
    text,
  };
};

interface ConnectionRow {
  owner_id: string;
  id: string;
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
  first_seen_at: string;
  last_seen_at: string;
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
      clientCert: Boolean(parsedFlags.clientCert),
      caCert: Boolean(parsedFlags.caCert),
    };
  } catch {
    /* keep safe default */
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
    targetView: row.target_view,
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

export async function getIntegrationsOverview(
  db: D1Database,
  ownerId: string,
  todayDate?: string,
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
    } else if (snap.provider === 'github') {
      github = JSON.parse(snap.payload_json) as GithubSnapshot;
    } else if (snap.provider === 'cloudflare') {
      cloudflare = JSON.parse(snap.payload_json) as CloudflareSnapshot;
    } else if (snap.provider === 'custom_http') {
      customHttp[snap.connection_id] = JSON.parse(snap.payload_json) as CustomHttpSnapshot;
    }
  }

  return {
    connections,
    luyca,
    nekops,
    metapi,
    github,
    cloudflare,
    customHttp,
    unreadInboxCount: (results[2]!.results[0] as { unread: number } | undefined)?.unread ?? 0,
  };
}

export async function saveServiceConnection(
  db: D1Database,
  ownerId: string,
  input: SaveServiceConnectionInput,
  masterSecret: string,
): Promise<MutationResult<ServiceConnection>> {
  return mutate(db, ownerId, input.operationId, ['connection.save', input], async state => {
    const isSingleton = SINGLETON_PROVIDERS.includes(input.provider);
    const existing = isSingleton
      ? await statement(
          db,
          'SELECT * FROM service_connections WHERE owner_id = ? AND provider = ?',
          ownerId,
          input.provider,
        ).first<ConnectionRow>()
      : input.id
        ? await statement(
            db,
            'SELECT * FROM service_connections WHERE owner_id = ? AND id = ?',
            ownerId,
            input.id,
          ).first<ConnectionRow>()
        : null;

    if (existing && input.version !== undefined && existing.version !== input.version) {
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

    let mergedCreds: ServiceCredentialsInput = {};
    if (existing?.encrypted_credentials && !input.clearCredentials) {
      mergedCreds = await decryptCredentials(existing.encrypted_credentials, masterSecret);
    }

    if (input.clearCredentials) {
      mergedCreds = {};
    } else if (input.credentials) {
      if (input.credentials.bearerToken !== undefined) {
        mergedCreds.bearerToken = input.credentials.bearerToken || undefined;
      }
      if (input.credentials.headerName !== undefined) {
        mergedCreds.headerName = input.credentials.headerName || undefined;
      }
      if (input.credentials.headerValue !== undefined) {
        mergedCreds.headerValue = input.credentials.headerValue || undefined;
      }
      if (input.credentials.clientCertPem !== undefined) {
        mergedCreds.clientCertPem = input.credentials.clientCertPem || undefined;
      }
      if (input.credentials.clientKeyPem !== undefined) {
        mergedCreds.clientKeyPem = input.credentials.clientKeyPem || undefined;
      }
      if (input.credentials.caCertPem !== undefined) {
        mergedCreds.caCertPem = input.credentials.caCertPem || undefined;
      }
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
        : input.id ?? `conn-http-${crypto.randomUUID().slice(0, 8)}`);
    const version = existing ? existing.version + 1 : 1;
    const configJson = JSON.stringify(input.config ?? {});

    const row: ConnectionRow = {
      owner_id: ownerId,
      id,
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
      last_sync_at: existing?.last_sync_at ?? null,
      last_status: existing?.last_status ?? 'idle',
      last_error: existing?.last_error ?? null,
      created_at: existing?.created_at ?? now,
      updated_at: now,
      version,
    };

    const sqlStmt = existing
      ? statement(
          db,
          `UPDATE service_connections
           SET name = ?, base_url = ?, browser_url = ?, auth_mode = ?, config_json = ?,
               encrypted_credentials = ?, credential_flags_json = ?,
               enabled = ?, poll_interval_sec = ?, updated_at = ?, version = version + 1
           WHERE owner_id = ? AND id = ?`,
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
          ownerId,
          id,
        )
      : statement(
          db,
          `INSERT INTO service_connections (
            owner_id, id, provider, name, base_url, browser_url, auth_mode, config_json,
            encrypted_credentials, credential_flags_json, enabled, poll_interval_sec,
            last_sync_at, last_status, last_error, created_at, updated_at, version
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, 'idle', NULL, ?, ?, 1)`,
          ownerId,
          id,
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
        );

    return {
      statements: [sqlStmt],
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
  if (providerOrId === 'custom_http') {
    throw new AppError('VALIDATION_ERROR', '删除自定义 HTTP 连接器请传入具体的连接器 ID。', 422);
  }
  return mutate(db, ownerId, input.operationId, ['connection.delete', providerOrId, input], async state => {
    const existing = await statement(
      db,
      `SELECT * FROM service_connections
       WHERE owner_id = ? AND (id = ? OR provider = ?)
       ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END ASC
       LIMIT 1`,
      ownerId,
      providerOrId,
      providerOrId,
      providerOrId,
    ).first<ConnectionRow>();
    if (!existing) throw missing();
    if (existing.version !== input.version) throw conflict();

    const stmts: D1PreparedStatement[] = [
      statement(db, 'DELETE FROM service_connections WHERE owner_id = ? AND id = ?', ownerId, existing.id),
    ];
    if (existing.provider !== 'custom_http') {
      stmts.push(
        statement(db, 'DELETE FROM resource_index WHERE owner_id = ? AND source = ?', ownerId, existing.provider),
        statement(db, 'DELETE FROM inbox_items WHERE owner_id = ? AND source = ?', ownerId, existing.provider),
      );
    }

    return {
      statements: stmts,
      result: { data: null, revision: state.data_revision + 1 },
    };
  });
}

async function loadConnectionWithCredentials(
  db: D1Database,
  ownerId: string,
  providerOrId: string,
  masterSecret: string,
): Promise<{ row: ConnectionRow; credentials: ServiceCredentialsInput; config: ServiceConnectionConfig }> {
  if (providerOrId === 'custom_http') {
    throw new AppError('VALIDATION_ERROR', '同步自定义 HTTP 连接器请指定具体的连接器 ID。', 422);
  }
  const row = await statement(
    db,
    `SELECT * FROM service_connections
     WHERE owner_id = ? AND (id = ? OR provider = ?)
     ORDER BY CASE WHEN id = ? THEN 0 ELSE 1 END ASC
     LIMIT 1`,
    ownerId,
    providerOrId,
    providerOrId,
    providerOrId,
  ).first<ConnectionRow>();
  if (!row) {
    throw new AppError('CONNECTION_NOT_FOUND', `尚未配置 ${providerOrId} 服务连接器。`, 404);
  }
  const credentials = row.encrypted_credentials
    ? await decryptCredentials(row.encrypted_credentials, masterSecret)
    : {};
  let config: ServiceConnectionConfig = {};
  if (row.config_json) {
    try {
      config = JSON.parse(row.config_json) as ServiceConnectionConfig;
    } catch {
      /* ignore invalid stored config */
    }
  }
  return { row, credentials, config };
}

interface SignalCandidate {
  dedupKey: string;
  severity: 'critical' | 'warning' | 'info';
  title: string;
  summary: string;
  targetUrl: string | null;
  targetView: HubTargetView;
}

async function reconcileSourceInboxAndIndex(
  db: D1Database,
  ownerId: string,
  source: IndexedResourceItem['source'],
  signals: SignalCandidate[],
  resources: IndexedResourceItem[],
  nowIso: string,
): Promise<D1PreparedStatement[]> {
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
            target_url, target_view, read_at, archived_at, first_seen_at, last_seen_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL, ?, ?)`,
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
               archived_at = CASE WHEN ? = 1 THEN NULL ELSE archived_at END
           WHERE owner_id = ? AND id = ?`,
          sig.severity,
          sig.title,
          sig.summary,
          sig.targetUrl,
          sig.targetView,
          nowIso,
          Number(escalated),
          Number(escalated),
          ownerId,
          prev.id,
        ),
      );
    }
  }

  for (const prev of existingRes.results) {
    if (!activeKeys.has(prev.dedup_key) && prev.severity !== 'resolved') {
      if (prev.severity === 'info') {
        // Info items (like PR review requests) archive cleanly once handled
        stmts.push(
          statement(
            db,
            "UPDATE inbox_items SET severity = 'resolved', archived_at = COALESCE(archived_at, ?), last_seen_at = ? WHERE owner_id = ? AND id = ?",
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
  }

  stmts.push(statement(db, 'DELETE FROM resource_index WHERE owner_id = ? AND source = ?', ownerId, source));
  for (const item of resources.slice(0, 500)) {
    stmts.push(
      statement(
        db,
        `INSERT INTO resource_index (
          owner_id, id, source, resource_type, title, subtitle, search_key, target_url, target_view, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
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

  return stmts;
}

export async function reconcileTodoInboxItems(
  db: D1Database,
  ownerId: string,
  todayDate?: string,
): Promise<void> {
  const today = todayDate && isValidIsoDate(todayDate) ? todayDate : new Date().toISOString().slice(0, 10);
  const [todosRes, inboxRes] = await db.batch([
    statement(
      db,
      `SELECT id, title, priority, due_date
       FROM todos
       WHERE owner_id = ? AND completed = 0 AND due_date IS NOT NULL AND due_date <= ?
       LIMIT 100`,
      ownerId,
      today,
    ),
    statement(db, "SELECT * FROM inbox_items WHERE owner_id = ? AND source = 'todos'", ownerId),
  ]);

  const dueTodos = todosRes!.results as {
    id: string;
    title: string;
    priority: 'normal' | 'high';
    due_date: string;
  }[];
  const existing = inboxRes!.results as unknown as InboxRow[];
  const byKey = new Map(existing.map(r => [r.dedup_key, r]));
  const activeKeys = new Set<string>();
  const nowIso = new Date().toISOString();
  const stmts: D1PreparedStatement[] = [];

  for (const todo of dueTodos) {
    const key = `todos:due:${todo.id}`;
    activeKeys.add(key);
    const isOverdue = todo.due_date < today;
    const severity: InboxSeverity = isOverdue ? 'warning' : 'info';
    const title = isOverdue ? `待办已逾期：${todo.title}` : `今日待办到期：${todo.title}`;
    const summary = `截止日期 ${todo.due_date}${todo.priority === 'high' ? ' · 高优先级' : ''}`;
    const prev = byKey.get(key);

    if (!prev) {
      stmts.push(
        statement(
          db,
          `INSERT INTO inbox_items (
            owner_id, id, source, dedup_key, severity, title, summary,
            target_url, target_view, read_at, archived_at, first_seen_at, last_seen_at
          ) VALUES (?, ?, 'todos', ?, ?, ?, ?, NULL, 'todos', NULL, NULL, ?, ?)`,
          ownerId,
          `inb-todo-${todo.id.slice(0, 16)}`,
          key,
          severity,
          title,
          summary,
          nowIso,
          nowIso,
        ),
      );
    } else if (prev.severity !== severity || prev.title !== title) {
      stmts.push(
        statement(
          db,
          'UPDATE inbox_items SET severity = ?, title = ?, summary = ?, last_seen_at = ? WHERE owner_id = ? AND id = ?',
          severity,
          title,
          summary,
          nowIso,
          ownerId,
          prev.id,
        ),
      );
    }
  }

  for (const prev of existing) {
    if (!activeKeys.has(prev.dedup_key) && prev.archived_at === null) {
      stmts.push(
        statement(
          db,
          "UPDATE inbox_items SET severity = 'resolved', archived_at = ?, last_seen_at = ? WHERE owner_id = ? AND id = ?",
          nowIso,
          nowIso,
          ownerId,
          prev.id,
        ),
      );
    }
  }

  if (stmts.length > 0) {
    await db.batch(stmts);
  }
}

async function persistSnapshotAndStatus(
  db: D1Database,
  ownerId: string,
  row: ConnectionRow,
  payload: unknown,
  status: ConnectionStatus,
  warningError: string | null,
  extraStmts: D1PreparedStatement[],
  nowIso: string,
): Promise<ServiceConnection> {
  await db.batch([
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
      'UPDATE service_connections SET last_sync_at = ?, last_status = ?, last_error = ?, updated_at = ? WHERE owner_id = ? AND id = ?',
      nowIso,
      status,
      warningError,
      nowIso,
      ownerId,
      row.id,
    ),
    ...extraStmts,
  ]);

  return connectionDto({
    ...row,
    last_sync_at: nowIso,
    last_status: status,
    last_error: warningError,
    updated_at: nowIso,
  });
}

export async function syncServiceConnection(
  db: D1Database,
  ownerId: string,
  providerOrId: string,
  masterSecret: string,
  transport: ConnectorTransport = fetchConnectorTransport,
): Promise<{
  connection: ServiceConnection;
  luyca?: LuycaSnapshot;
  nekops?: NekopsSnapshot;
  metapi?: MetapiSnapshot;
  github?: GithubSnapshot;
  cloudflare?: CloudflareSnapshot;
  customHttp?: CustomHttpSnapshot;
}> {
  const { row, credentials, config } = await loadConnectionWithCredentials(
    db,
    ownerId,
    providerOrId,
    masterSecret,
  );
  const nowIso = new Date().toISOString();

  try {
    if (row.provider === 'luyca') {
      const { snapshot, status, warningError, signals, resources } = await pullLuycaSnapshot(
        row,
        credentials,
        transport,
        nowIso,
      );
      const reconcileStmts = await reconcileSourceInboxAndIndex(
        db,
        ownerId,
        'luyca',
        signals,
        resources,
        nowIso,
      );
      const connection = await persistSnapshotAndStatus(
        db,
        ownerId,
        row,
        snapshot,
        status,
        warningError,
        reconcileStmts,
        nowIso,
      );
      return { connection, luyca: snapshot };
    }

    if (row.provider === 'nekops') {
      const { snapshot, signals, resources } = await pullNekopsSnapshot(
        row,
        credentials,
        transport,
        nowIso,
      );
      const reconcileStmts = await reconcileSourceInboxAndIndex(
        db,
        ownerId,
        'nekops',
        signals,
        resources,
        nowIso,
      );
      const connection = await persistSnapshotAndStatus(
        db,
        ownerId,
        row,
        snapshot,
        'ok',
        null,
        reconcileStmts,
        nowIso,
      );
      return { connection, nekops: snapshot };
    }

    if (row.provider === 'metapi') {
      const { snapshot, signals, resources } = await pullMetapiSnapshot(
        row,
        credentials,
        transport,
        nowIso,
      );
      const reconcileStmts = await reconcileSourceInboxAndIndex(
        db,
        ownerId,
        'metapi',
        signals,
        resources,
        nowIso,
      );
      const connection = await persistSnapshotAndStatus(
        db,
        ownerId,
        row,
        snapshot,
        'ok',
        null,
        reconcileStmts,
        nowIso,
      );
      return { connection, metapi: snapshot };
    }

    if (row.provider === 'github') {
      const { snapshot, signals, resources } = await pullGithubSnapshot(
        row,
        credentials,
        config,
        transport,
        nowIso,
      );
      const reconcileStmts = await reconcileSourceInboxAndIndex(
        db,
        ownerId,
        'github',
        signals,
        resources,
        nowIso,
      );
      const connection = await persistSnapshotAndStatus(
        db,
        ownerId,
        row,
        snapshot,
        'ok',
        null,
        reconcileStmts,
        nowIso,
      );
      return { connection, github: snapshot };
    }

    if (row.provider === 'cloudflare') {
      const { snapshot, status, warningError, signals, resources } = await pullCloudflareSnapshot(
        row,
        credentials,
        transport,
        nowIso,
      );
      const reconcileStmts = await reconcileSourceInboxAndIndex(
        db,
        ownerId,
        'cloudflare',
        signals,
        resources,
        nowIso,
      );
      const connection = await persistSnapshotAndStatus(
        db,
        ownerId,
        row,
        snapshot,
        status,
        warningError,
        reconcileStmts,
        nowIso,
      );
      return { connection, cloudflare: snapshot };
    }

    // custom_http
    const snapshot = await pullCustomHttpSnapshot(row, credentials, config, transport, nowIso);
    const connection = await persistSnapshotAndStatus(
      db,
      ownerId,
      row,
      snapshot,
      'ok',
      null,
      [],
      nowIso,
    );
    return { connection, customHttp: snapshot };
  } catch (err) {
    const message = err instanceof Error ? err.message : '同步失败';
    await statement(
      db,
      "UPDATE service_connections SET last_sync_at = ?, last_status = 'error', last_error = ?, updated_at = ? WHERE owner_id = ? AND id = ?",
      nowIso,
      message.slice(0, 500),
      nowIso,
      ownerId,
      row.id,
    ).run();
    if (err instanceof AppError) throw err;
    throw new AppError('UPSTREAM_SYNC_FAILED', `${row.name} 同步失败：${message}`, 502);
  }
}

// ---------------------------------------------------------------------------
// Provider Pull Implementations
// ---------------------------------------------------------------------------

async function pullLuycaSnapshot(
  row: ConnectionRow,
  credentials: ServiceCredentialsInput,
  transport: ConnectorTransport,
  nowIso: string,
): Promise<{
  snapshot: LuycaSnapshot;
  status: ConnectionStatus;
  warningError: string | null;
  signals: SignalCandidate[];
  resources: IndexedResourceItem[];
}> {
  const trustRes = await transport({
    url: `${row.base_url}/api/v1/public/trust`,
    authMode: row.auth_mode,
    credentials,
  });
  if (!trustRes.ok) {
    throw new Error(`GET /api/v1/public/trust 返回 HTTP ${trustRes.status}`);
  }
  const trust = JSON.parse(trustRes.text) as Record<string, unknown>;
  const fenceRaw = (trust.fence ?? {}) as {
    permittedDnsDomains?: string[];
    permittedIpRanges?: string[];
  };
  const sshRaw = trust.sshCa as LuycaSnapshot['sshCa'] | undefined;

  const publicCas: LuycaCaSummary[] = [];
  for (const key of ['tlsRoot', 'tlsIntermediate', 'identityRoot', 'identityIntermediate']) {
    const caObj = trust[key] as
      | { id?: string; role?: string; commonName?: string; notAfter?: string }
      | undefined;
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

  let accessLevel: 'admin' | 'public' = 'public';
  let status: ConnectionStatus = 'ok';
  let warningError: string | null = null;
  let stats: LuycaSnapshot['stats'] = null;
  let certificates: LuycaCertSummary[] = [];
  let identities: LuycaIdentitySummary[] = [];
  let templates: LuycaTemplateSummary[] = [];
  let cas = publicCas;

  if (row.auth_mode !== 'none') {
    const [ovRes, idRes, certRes, tplRes] = await Promise.all([
      transport({ url: `${row.base_url}/api/v1/admin/overview`, authMode: row.auth_mode, credentials }),
      transport({ url: `${row.base_url}/api/v1/admin/identities`, authMode: row.auth_mode, credentials }),
      transport({ url: `${row.base_url}/api/v1/admin/certificates`, authMode: row.auth_mode, credentials }),
      transport({ url: `${row.base_url}/api/v1/admin/templates`, authMode: row.auth_mode, credentials }),
    ]);

    if (ovRes.ok) {
      accessLevel = 'admin';
      const ov = JSON.parse(ovRes.text) as {
        stats?: LuycaSnapshot['stats'];
        cas?: { id: string; role: string; commonName: string; notAfter: string }[];
      };
      if (ov.stats) stats = ov.stats;
      if (Array.isArray(ov.cas) && ov.cas.length > 0) {
        cas = ov.cas.map(c => ({
          id: c.id,
          role: c.role,
          commonName: c.commonName,
          notAfter: c.notAfter,
          daysRemaining: daysUntilIso(c.notAfter),
        }));
      }
      if (idRes.ok) {
        const parsedIds = JSON.parse(idRes.text) as { identities?: LuycaIdentitySummary[] };
        identities = (parsedIds.identities ?? []).slice(0, 200);
      }
      if (certRes.ok) {
        const parsedCerts = JSON.parse(certRes.text) as {
          certificates?: (Omit<LuycaCertSummary, 'daysRemaining'> & { revokedAt?: string })[];
        };
        certificates = (parsedCerts.certificates ?? [])
          .filter(c => !c.revokedAt)
          .slice(0, 200)
          .map(c => ({
            serialHex: c.serialHex,
            commonName: c.commonName,
            label: c.label ?? '',
            templateId: c.templateId,
            identityId: c.identityId,
            identityName: c.identityName,
            dnsNames: c.dnsNames ?? [],
            ipAddresses: c.ipAddresses ?? [],
            notAfter: c.notAfter,
            daysRemaining: daysUntilIso(c.notAfter),
          }));
      }
      if (tplRes.ok) {
        const parsedTpls = JSON.parse(tplRes.text) as { templates?: LuycaTemplateSummary[] };
        templates = parsedTpls.templates ?? [];
      }
    } else if (ovRes.status === 401 || ovRes.status === 403) {
      status = 'degraded';
      warningError = '当前凭据仅具备公开信任/自助 SSH 权限，未开放 /api/v1/admin/* 全量列表';
    }
  }

  const snapshot: LuycaSnapshot = {
    connectionId: row.id,
    connectionName: row.name,
    browserUrl: row.browser_url,
    fetchedAt: nowIso,
    accessLevel,
    trustDomain: String(trust.trustDomain ?? 'luyca.internal'),
    serverExternalUrl: String(trust.serverExternalUrl ?? row.browser_url),
    revocationVersion: Number(trust.revocationVersion ?? 0),
    fence: {
      permittedDnsDomains: fenceRaw.permittedDnsDomains ?? [],
      permittedIpRanges: fenceRaw.permittedIpRanges ?? [],
    },
    sshCa: sshRaw ?? null,
    cas,
    stats,
    certificates,
    identities,
    templates,
  };

  const signals: SignalCandidate[] = [];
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

  for (const cert of certificates) {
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

  const resources: IndexedResourceItem[] = [
    ...certificates.map(c => ({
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

  return { snapshot, status, warningError, signals, resources };
}

async function pullNekopsSnapshot(
  row: ConnectionRow,
  credentials: ServiceCredentialsInput,
  transport: ConnectorTransport,
  nowIso: string,
): Promise<{
  snapshot: NekopsSnapshot;
  signals: SignalCandidate[];
  resources: IndexedResourceItem[];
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

  const overview = JSON.parse(ovRes.text) as NekopsSnapshot['overview'];
  const rawNodes = nodesRes.ok
    ? ((JSON.parse(nodesRes.text) as { items?: Record<string, unknown>[] }).items ?? [])
    : [];
  const monitors = monRes.ok
    ? ((JSON.parse(monRes.text) as { items?: NekopsMonitorSnapshot[] }).items ?? [])
    : [];
  const parsedAssets = assetsRes.ok
    ? (JSON.parse(assetsRes.text) as {
        items?: NekopsAssetSnapshot[];
        summary?: NekopsSnapshot['costSummary'];
      })
    : {};

  const nodes: NekopsNodeSnapshot[] = rawNodes.map(n => {
    const m = (n.latestMetrics ?? null) as {
      cpuPercent?: number;
      memUsedBytes?: number;
      memTotalBytes?: number;
      diskUsedBytes?: number;
      diskTotalBytes?: number;
      netInBytesPerSec?: number;
      netOutBytesPerSec?: number;
      uptimeSec?: number;
    } | null;
    const caps = (n.capabilities ?? null) as { inspect?: boolean; shell?: boolean } | null;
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
      nodeKey: String(n.nodeKey),
      name: String(n.name),
      status: (n.status as NekopsNodeSnapshot['status']) ?? 'offline',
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

  const assets = (parsedAssets.items ?? []).sort((a, b) => a.daysRemaining - b.daysRemaining);
  const costSummary: NekopsSnapshot['costSummary'] = parsedAssets.summary ?? {
    estimatedMonthlyCny: overview.assets?.estimatedMonthlyCny ?? 0,
    monthlyTotalByCurrency: {},
    expiringSoonCount: overview.assets?.expiringSoon ?? 0,
  };

  const snapshot: NekopsSnapshot = {
    connectionId: row.id,
    connectionName: row.name,
    browserUrl: row.browser_url,
    fetchedAt: nowIso,
    overview,
    nodes,
    monitors,
    assets,
    costSummary,
  };

  const signals: SignalCandidate[] = [];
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

  return { snapshot, signals, resources };
}

async function pullMetapiSnapshot(
  row: ConnectionRow,
  credentials: ServiceCredentialsInput,
  transport: ConnectorTransport,
  nowIso: string,
): Promise<{
  snapshot: MetapiSnapshot;
  signals: SignalCandidate[];
  resources: IndexedResourceItem[];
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

  const ops = JSON.parse(opsRes.text) as {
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

  const sites: MetapiSiteSummary[] = (ops.sites ?? []).map(s => ({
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

  const coolingChannelsTotal = sites.reduce((sum, s) => sum + s.coolingChannels, 0);

  let routes: MetapiRouteSummary[] = [];
  if (routesRes.ok) {
    const rawRoutes = JSON.parse(routesRes.text) as unknown;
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
    }
  }

  let accounts: MetapiAccountSummary[] = [];
  if (accountsRes.ok) {
    const rawAcc = JSON.parse(accountsRes.text) as unknown;
    const accList = Array.isArray(rawAcc)
      ? rawAcc
      : Array.isArray((rawAcc as { accounts?: unknown[] })?.accounts)
        ? ((rawAcc as { accounts: unknown[] }).accounts)
        : [];
    accounts = accList.slice(0, 100).map((a: unknown) => {
      const rec = a as Record<string, unknown>;
      return {
        id: Number(rec.id),
        name: String(rec.username ?? rec.name ?? `Account #${rec.id}`),
        siteName: String((rec.site as { name?: string } | undefined)?.name ?? rec.siteName ?? '上游站点'),
        status: String(rec.status ?? 'active'),
        balance: typeof rec.balance === 'number' ? rec.balance : null,
      };
    });
  }

  const snapshot: MetapiSnapshot = {
    connectionId: row.id,
    connectionName: row.name,
    browserUrl: row.browser_url,
    fetchedAt: nowIso,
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
    timeline: (ops.timeline ?? []).slice(-24),
    sites,
    routes,
    accounts,
    coolingChannelsTotal,
  };

  const signals: SignalCandidate[] = [];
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
  for (const f of ops.focus ?? []) {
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

  return { snapshot, signals, resources };
}

async function pullGithubSnapshot(
  row: ConnectionRow,
  credentials: ServiceCredentialsInput,
  config: ServiceConnectionConfig,
  transport: ConnectorTransport,
  nowIso: string,
): Promise<{
  snapshot: GithubSnapshot;
  signals: SignalCandidate[];
  resources: IndexedResourceItem[];
}> {
  const ghHeaders = {
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
  };

  const userRes = await transport({
    url: `${row.base_url}/user`,
    authMode: row.auth_mode,
    credentials,
    headers: ghHeaders,
  });
  if (!userRes.ok) {
    throw new Error(`GitHub GET /user 返回 HTTP ${userRes.status}`);
  }
  const userObj = JSON.parse(userRes.text) as { login?: string; html_url?: string };
  const login = userObj.login ?? '';
  if (!login) throw new Error('无法识别 GitHub 登录用户名');

  const [revRes, authPrRes, issueRes, reposListRes] = await Promise.all([
    transport({
      url: `${row.base_url}/search/issues?q=${encodeURIComponent(`is:open is:pr review-requested:${login} archived:false`)}&per_page=10`,
      authMode: row.auth_mode,
      credentials,
      headers: ghHeaders,
    }),
    transport({
      url: `${row.base_url}/search/issues?q=${encodeURIComponent(`is:open is:pr author:${login} archived:false`)}&per_page=10`,
      authMode: row.auth_mode,
      credentials,
      headers: ghHeaders,
    }),
    transport({
      url: `${row.base_url}/search/issues?q=${encodeURIComponent(`is:open is:issue assignee:${login} archived:false`)}&per_page=10`,
      authMode: row.auth_mode,
      credentials,
      headers: ghHeaders,
    }),
    config.repos && config.repos.length > 0
      ? Promise.resolve(null)
      : transport({
          url: `${row.base_url}/user/repos?sort=pushed&per_page=6`,
          authMode: row.auth_mode,
          credentials,
          headers: ghHeaders,
        }),
  ]);

  function extractRepoFromApiUrl(repoUrl: string | undefined): string {
    if (!repoUrl) return '';
    const idx = repoUrl.indexOf('/repos/');
    return idx >= 0 ? repoUrl.slice(idx + '/repos/'.length) : repoUrl;
  }

  function mapPrItems(res: ConnectorResponse): GithubPrItem[] {
    if (!res.ok) return [];
    const parsed = JSON.parse(res.text) as { items?: Record<string, unknown>[] };
    return (parsed.items ?? []).map(item => ({
      id: Number(item.id),
      number: Number(item.number),
      title: String(item.title ?? ''),
      repoFullName: extractRepoFromApiUrl(item.repository_url as string | undefined),
      htmlUrl: String(item.html_url ?? row.browser_url),
      author: String((item.user as { login?: string } | undefined)?.login ?? ''),
      updatedAt: String(item.updated_at ?? nowIso),
      draft: Boolean(item.draft),
    }));
  }

  const reviewRequestedPrs = mapPrItems(revRes);
  const authoredPrs = mapPrItems(authPrRes);
  const assignedIssues: GithubIssueItem[] = issueRes.ok
    ? (
        (JSON.parse(issueRes.text) as { items?: Record<string, unknown>[] }).items ?? []
      ).map(item => ({
        id: Number(item.id),
        number: Number(item.number),
        title: String(item.title ?? ''),
        repoFullName: extractRepoFromApiUrl(item.repository_url as string | undefined),
        htmlUrl: String(item.html_url ?? row.browser_url),
        updatedAt: String(item.updated_at ?? nowIso),
      }))
    : [];

  let repoTargets: {
    fullName: string;
    htmlUrl: string;
    defaultBranch: string;
    openIssuesCount: number;
    pushedAt: string | null;
  }[] = [];

  if (config.repos && config.repos.length > 0) {
    repoTargets = config.repos.slice(0, 8).map(fullName => ({
      fullName,
      htmlUrl: `https://github.com/${fullName}`,
      defaultBranch: 'main',
      openIssuesCount: 0,
      pushedAt: null,
    }));
  } else if (reposListRes?.ok) {
    const rawRepos = JSON.parse(reposListRes.text) as Record<string, unknown>[];
    repoTargets = rawRepos.slice(0, 6).map(r => ({
      fullName: String(r.full_name),
      htmlUrl: String(r.html_url ?? `https://github.com/${r.full_name}`),
      defaultBranch: String(r.default_branch ?? 'main'),
      openIssuesCount: Number(r.open_issues_count ?? 0),
      pushedAt: (r.pushed_at as string | null) ?? null,
    }));
  }

  const repos: GithubRepoStatus[] = await Promise.all(
    repoTargets.map(async repo => {
      const runsRes = await transport({
        url: `${row.base_url}/repos/${repo.fullName}/actions/runs?per_page=1`,
        authMode: row.auth_mode,
        credentials,
        headers: ghHeaders,
      }).catch(() => null);

      let ciStatus: GithubRepoStatus['ciStatus'] = 'unknown';
      let ciWorkflowName: string | null = null;
      let ciUrl: string | null = null;

      if (runsRes?.ok) {
        const runsObj = JSON.parse(runsRes.text) as {
          workflow_runs?: {
            name?: string;
            status?: string;
            conclusion?: string | null;
            html_url?: string;
          }[];
        };
        const latest = runsObj.workflow_runs?.[0];
        if (latest) {
          ciWorkflowName = latest.name ?? null;
          ciUrl = latest.html_url ?? null;
          if (latest.status && latest.status !== 'completed') {
            ciStatus = 'in_progress';
          } else if (latest.conclusion === 'success' || latest.conclusion === 'skipped') {
            ciStatus = 'success';
          } else if (latest.conclusion === 'failure' || latest.conclusion === 'timed_out') {
            ciStatus = 'failure';
          }
        }
      }

      return {
        ...repo,
        ciStatus,
        ciWorkflowName,
        ciUrl,
      };
    }),
  );

  const snapshot: GithubSnapshot = {
    connectionId: row.id,
    connectionName: row.name,
    browserUrl: userObj.html_url ?? 'https://github.com',
    fetchedAt: nowIso,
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
        summary: `工作流 ${repo.ciWorkflowName ?? 'CI'} 最近一次运行未通过`,
        targetUrl: repo.ciUrl ?? repo.htmlUrl,
        targetView: 'hub-dev',
      });
    }
  }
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

  const resources: IndexedResourceItem[] = [
    ...repos.map(r => ({
      id: `github:repo:${r.fullName}`,
      source: 'github' as const,
      resourceType: 'repo' as const,
      title: r.fullName,
      subtitle: `CI: ${r.ciStatus === 'success' ? '通过' : r.ciStatus === 'failure' ? '失败' : '未知'}`,
      targetUrl: r.htmlUrl,
      targetView: 'hub-dev' as const,
    })),
    ...[...reviewRequestedPrs, ...authoredPrs].map(pr => ({
      id: `github:pr:${pr.id}`,
      source: 'github' as const,
      resourceType: 'pr' as const,
      title: `${pr.repoFullName}#${pr.number} ${pr.title}`,
      subtitle: `PR · @${pr.author}`,
      targetUrl: pr.htmlUrl,
      targetView: 'hub-dev' as const,
    })),
  ];

  return { snapshot, signals, resources };
}

async function pullCloudflareSnapshot(
  row: ConnectionRow,
  credentials: ServiceCredentialsInput,
  transport: ConnectorTransport,
  nowIso: string,
): Promise<{
  snapshot: CloudflareSnapshot;
  status: ConnectionStatus;
  warningError: string | null;
  signals: SignalCandidate[];
  resources: IndexedResourceItem[];
}> {
  const zonesRes = await transport({
    url: `${row.base_url}/zones?per_page=25`,
    authMode: row.auth_mode,
    credentials,
  });
  if (!zonesRes.ok) {
    throw new Error(`Cloudflare GET /zones 返回 HTTP ${zonesRes.status}`);
  }
  const zonesPayload = JSON.parse(zonesRes.text) as {
    success?: boolean;
    result?: {
      id: string;
      name: string;
      status: string;
      plan?: { name?: string };
    }[];
  };

  const zones: CloudflareZoneSummary[] = (zonesPayload.result ?? []).map(z => ({
    id: z.id,
    name: z.name,
    status: z.status,
    planName: z.plan?.name ?? 'Free',
  }));
  const activeZones = zones.filter(z => z.status === 'active');

  let traffic24h: CloudflareSnapshot['traffic24h'] = null;
  let status: ConnectionStatus = 'ok';
  let warningError: string | null = null;

  if (activeZones.length > 0) {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const gqlQuery = {
      query: `query($zones: [string!], $since: Date!) {
        viewer {
          zones(filter: { zoneTag_in: $zones }) {
            httpRequests1dGroups(limit: 25, filter: { date_geq: $since }) {
              sum { requests bytes cachedBytes threats }
            }
          }
        }
      }`,
      variables: {
        zones: activeZones.slice(0, 15).map(z => z.id),
        since: yesterday,
      },
    };
    const gqlRes = await transport({
      url: `${row.base_url}/graphql`,
      method: 'POST',
      authMode: row.auth_mode,
      credentials,
      body: JSON.stringify(gqlQuery),
    }).catch(() => null);

    if (gqlRes?.ok) {
      const gqlBody = JSON.parse(gqlRes.text) as {
        data?: {
          viewer?: {
            zones?: {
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
      };
      const zoneGroups = gqlBody.data?.viewer?.zones;
      if (Array.isArray(zoneGroups)) {
        let requests = 0;
        let bytes = 0;
        let cachedBytes = 0;
        let threats = 0;
        for (const z of zoneGroups) {
          for (const g of z.httpRequests1dGroups ?? []) {
            requests += g.sum?.requests ?? 0;
            bytes += g.sum?.bytes ?? 0;
            cachedBytes += g.sum?.cachedBytes ?? 0;
            threats += g.sum?.threats ?? 0;
          }
        }
        traffic24h = {
          requests,
          bytes,
          cachedBytes,
          cacheHitPercent: bytes > 0 ? Math.round((cachedBytes / bytes) * 1000) / 10 : null,
          threats,
        };
      }
    } else {
      status = 'degraded';
      warningError = '域名列表已同步（API Token 未授予 Analytics Read 权限，已略过 24h 流量统计）';
    }
  }

  const snapshot: CloudflareSnapshot = {
    connectionId: row.id,
    connectionName: row.name,
    browserUrl: row.browser_url.includes('api.cloudflare.com')
      ? 'https://dash.cloudflare.com'
      : row.browser_url,
    fetchedAt: nowIso,
    zonesCount: zones.length,
    activeZonesCount: activeZones.length,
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

  const resources: IndexedResourceItem[] = zones.map(z => ({
    id: `cf:zone:${z.id}`,
    source: 'cloudflare' as const,
    resourceType: 'zone' as const,
    title: z.name,
    subtitle: `Cloudflare · ${z.status} · ${z.planName}`,
    targetUrl: 'https://dash.cloudflare.com',
    targetView: 'hub-ops' as const,
  }));

  return { snapshot, status, warningError, signals, resources };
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
// L3 High-Frequency Proxy Actions
// ---------------------------------------------------------------------------

async function invokeUpstreamJson<T>(
  db: D1Database,
  ownerId: string,
  provider: ServiceProvider,
  masterSecret: string,
  transport: ConnectorTransport,
  path: string,
  method: string,
  payload?: unknown,
  extraHeaders?: Record<string, string>,
): Promise<T> {
  const { row, credentials } = await loadConnectionWithCredentials(db, ownerId, provider, masterSecret);
  const res = await transport({
    url: `${row.base_url}${path}`,
    method,
    authMode: row.auth_mode,
    credentials,
    headers: extraHeaders,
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
    throw new AppError(
      'UPSTREAM_ACTION_FAILED',
      `${row.name} 操作未通过：${detail}`,
      res.status >= 400 && res.status < 500 ? res.status : 502,
    );
  }
  return (res.text ? JSON.parse(res.text) : {}) as T;
}

export async function luycaSignSshUserAction(
  db: D1Database,
  ownerId: string,
  input: LuycaSignSshUserInput,
  masterSecret: string,
  transport: ConnectorTransport = fetchConnectorTransport,
): Promise<{ certAuthorized: string; certificate: Record<string, unknown> }> {
  return invokeUpstreamJson(
    db,
    ownerId,
    'luyca',
    masterSecret,
    transport,
    '/api/v1/ssh/sign-user',
    'POST',
    input,
    { 'X-LuyCA-Request': '1' },
  );
}

export async function luycaIssueCertAction(
  db: D1Database,
  ownerId: string,
  input: LuycaIssueCertInput,
  masterSecret: string,
  transport: ConnectorTransport = fetchConnectorTransport,
): Promise<Record<string, unknown>> {
  const result = await invokeUpstreamJson<Record<string, unknown>>(
    db,
    ownerId,
    'luyca',
    masterSecret,
    transport,
    '/api/v1/admin/certificates/issue',
    'POST',
    input,
    { 'X-LuyCA-Request': '1' },
  );
  await syncServiceConnection(db, ownerId, 'luyca', masterSecret, transport).catch(() => undefined);
  return result;
}

export async function luycaCreateIdentityAction(
  db: D1Database,
  ownerId: string,
  input: LuycaCreateIdentityInput,
  masterSecret: string,
  transport: ConnectorTransport = fetchConnectorTransport,
): Promise<Record<string, unknown>> {
  const result = await invokeUpstreamJson<Record<string, unknown>>(
    db,
    ownerId,
    'luyca',
    masterSecret,
    transport,
    '/api/v1/admin/identities',
    'POST',
    input,
    { 'X-LuyCA-Request': '1' },
  );
  await syncServiceConnection(db, ownerId, 'luyca', masterSecret, transport).catch(() => undefined);
  return result;
}

export async function luycaCreateEnrollTokenAction(
  db: D1Database,
  ownerId: string,
  identityId: string,
  ttlMinutes: number,
  masterSecret: string,
  transport: ConnectorTransport = fetchConnectorTransport,
): Promise<{ token: string; serverUrl: string; enrollCommand: string }> {
  return invokeUpstreamJson(
    db,
    ownerId,
    'luyca',
    masterSecret,
    transport,
    `/api/v1/admin/identities/${encodeURIComponent(identityId)}/enroll-token`,
    'POST',
    { ttlMinutes },
    { 'X-LuyCA-Request': '1' },
  );
}

export async function luycaRevokeIdentityAction(
  db: D1Database,
  ownerId: string,
  identityId: string,
  reason: string,
  masterSecret: string,
  transport: ConnectorTransport = fetchConnectorTransport,
): Promise<Record<string, unknown>> {
  const result = await invokeUpstreamJson<Record<string, unknown>>(
    db,
    ownerId,
    'luyca',
    masterSecret,
    transport,
    `/api/v1/admin/identities/${encodeURIComponent(identityId)}/revoke`,
    'POST',
    { reason },
    { 'X-LuyCA-Request': '1' },
  );
  await syncServiceConnection(db, ownerId, 'luyca', masterSecret, transport).catch(() => undefined);
  return result;
}

export async function nekopsInspectNodeAction(
  db: D1Database,
  ownerId: string,
  nodeId: number,
  input: NekopsInspectNodeInput,
  masterSecret: string,
  transport: ConnectorTransport = fetchConnectorTransport,
): Promise<Record<string, unknown>> {
  return invokeUpstreamJson(
    db,
    ownerId,
    'nekops',
    masterSecret,
    transport,
    `/api/v1/ops/nodes/${nodeId}/inspect`,
    'POST',
    input,
  );
}

export async function nekopsRenewAssetAction(
  db: D1Database,
  ownerId: string,
  assetId: number,
  expiresAt: number,
  masterSecret: string,
  transport: ConnectorTransport = fetchConnectorTransport,
): Promise<Record<string, unknown>> {
  const result = await invokeUpstreamJson<Record<string, unknown>>(
    db,
    ownerId,
    'nekops',
    masterSecret,
    transport,
    `/api/v1/assets/${assetId}`,
    'PATCH',
    { expiresAt },
  );
  await syncServiceConnection(db, ownerId, 'nekops', masterSecret, transport).catch(() => undefined);
  return result;
}

export async function metapiRefreshHealthAction(
  db: D1Database,
  ownerId: string,
  masterSecret: string,
  transport: ConnectorTransport = fetchConnectorTransport,
): Promise<Record<string, unknown>> {
  const result = await invokeUpstreamJson<Record<string, unknown>>(
    db,
    ownerId,
    'metapi',
    masterSecret,
    transport,
    '/api/accounts/health/refresh',
    'POST',
    { wait: true },
  );
  await syncServiceConnection(db, ownerId, 'metapi', masterSecret, transport).catch(() => undefined);
  return result;
}

export async function metapiRefreshAccountBalanceAction(
  db: D1Database,
  ownerId: string,
  accountId: number,
  masterSecret: string,
  transport: ConnectorTransport = fetchConnectorTransport,
): Promise<Record<string, unknown>> {
  const result = await invokeUpstreamJson<Record<string, unknown>>(
    db,
    ownerId,
    'metapi',
    masterSecret,
    transport,
    `/api/accounts/${accountId}/balance`,
    'POST',
    {},
  );
  await syncServiceConnection(db, ownerId, 'metapi', masterSecret, transport).catch(() => undefined);
  return result;
}

export async function metapiClearRouteCooldownAction(
  db: D1Database,
  ownerId: string,
  routeId: number,
  masterSecret: string,
  transport: ConnectorTransport = fetchConnectorTransport,
): Promise<Record<string, unknown>> {
  const result = await invokeUpstreamJson<Record<string, unknown>>(
    db,
    ownerId,
    'metapi',
    masterSecret,
    transport,
    `/api/routes/${routeId}/cooldown/clear`,
    'POST',
    {},
  );
  await syncServiceConnection(db, ownerId, 'metapi', masterSecret, transport).catch(() => undefined);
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
          "UPDATE inbox_items SET archived_at = ?, read_at = COALESCE(read_at, ?) WHERE owner_id = ? AND archived_at IS NULL AND (severity = 'resolved' OR read_at IS NOT NULL)",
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
              'UPDATE inbox_items SET archived_at = COALESCE(archived_at, ?), read_at = COALESCE(read_at, ?) WHERE owner_id = ? AND id = ?',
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
              'UPDATE inbox_items SET archived_at = NULL WHERE owner_id = ? AND id = ?',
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
