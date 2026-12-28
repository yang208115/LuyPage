import { z } from 'zod';
import type { Id } from './types';
import {
  idSchema,
  normalizeUrl,
  operationIdSchema,
  textSchema,
  versionSchema,
} from './validation';

export const SERVICE_PROVIDERS = [
  'luyca',
  'nekops',
  'metapi',
  'github',
  'cloudflare',
  'custom_http',
] as const;
export type ServiceProvider = typeof SERVICE_PROVIDERS[number];

export const SINGLETON_PROVIDERS: readonly ServiceProvider[] = [
  'luyca',
  'nekops',
  'metapi',
  'github',
  'cloudflare',
];

export const CONNECTION_AUTH_MODES = ['none', 'bearer', 'header', 'mtls_cert'] as const;
export type ConnectionAuthMode = typeof CONNECTION_AUTH_MODES[number];

export const CONNECTION_STATUSES = ['idle', 'ok', 'degraded', 'error'] as const;
export type ConnectionStatus = typeof CONNECTION_STATUSES[number];

export interface ServiceCredentialsInput {
  bearerToken?: string;
  headerName?: string;
  headerValue?: string;
  clientCertPem?: string;
  clientKeyPem?: string;
  caCertPem?: string;
}

export interface ServiceCredentialSummary {
  bearerToken: boolean;
  customHeader: boolean;
  clientCert: boolean;
  caCert: boolean;
}

export interface CustomHttpMetricField {
  label: string;
  path: string;
  unit?: string;
}

export interface ServiceConnectionConfig {
  repos?: string[];
  customMetrics?: CustomHttpMetricField[];
}

export interface ServiceConnection {
  id: Id;
  provider: ServiceProvider;
  name: string;
  baseUrl: string;
  browserUrl: string;
  authMode: ConnectionAuthMode;
  config: ServiceConnectionConfig;
  enabled: boolean;
  pollIntervalSec: number;
  hasCredentials: ServiceCredentialSummary;
  lastSyncAt: string | null;
  lastStatus: ConnectionStatus;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

// ---------------------------------------------------------------------------
// Phase 2 Snapshots: LuyCA & NekOps
// ---------------------------------------------------------------------------

export interface LuycaCaSummary {
  id: string;
  role: string;
  commonName: string;
  notAfter: string;
  daysRemaining: number;
}

export interface LuycaCertSummary {
  serialHex: string;
  commonName: string;
  label: string;
  templateId: string;
  identityId?: string;
  identityName?: string;
  dnsNames: string[];
  ipAddresses: string[];
  notAfter: string;
  daysRemaining: number;
  revokedAt?: string;
}

export interface LuycaIdentitySummary {
  id: string;
  role: string;
  name: string;
  description: string;
  spiffeUri: string;
  parentId: string;
  status: string;
  activeCertCount: number;
  latestCertExpires?: string;
}

export interface LuycaTemplateSummary {
  id: string;
  name: string;
  category: string;
  ttlHours: number;
  identityRole?: string;
  description: string;
}

export interface LuycaSnapshot {
  connectionId: Id;
  connectionName: string;
  browserUrl: string;
  fetchedAt: string;
  accessLevel: 'admin' | 'public';
  trustDomain: string;
  serverExternalUrl: string;
  revocationVersion: number;
  fence: {
    permittedDnsDomains: string[];
    permittedIpRanges: string[];
  };
  sshCa: {
    userCaPublicKey: string;
    userCaFingerprint: string;
    hostCaPublicKey: string;
    hostCaFingerprint: string;
    knownHostsLine: string;
  } | null;
  cas: LuycaCaSummary[];
  stats: {
    totalIdentities: number;
    activeIdentities: number;
    activeCertificates: number;
    expiringSoonCount: number;
  } | null;
  certificates: LuycaCertSummary[];
  identities: LuycaIdentitySummary[];
  templates: LuycaTemplateSummary[];
}

export interface NekopsNodeSnapshot {
  id: number;
  nodeKey: string;
  name: string;
  status: 'online' | 'offline' | 'warning' | 'critical';
  region: string | null;
  wsConnected: boolean;
  canInspect: boolean;
  canShell: boolean;
  lastSeenAt: number | null;
  cpuPercent: number | null;
  memUsedBytes: number | null;
  memTotalBytes: number | null;
  memPercent: number | null;
  diskUsedBytes: number | null;
  diskTotalBytes: number | null;
  diskPercent: number | null;
  netInBytesPerSec: number | null;
  netOutBytesPerSec: number | null;
  uptimeSec: number | null;
}

export interface NekopsMonitorSnapshot {
  id: number;
  name: string;
  url: string;
  status: 'unknown' | 'up' | 'down' | 'degraded';
  lastLatencyMs: number | null;
  lastStatusCode: number | null;
  tlsDaysRemaining: number | null;
  lastError: string | null;
  enabled: boolean;
}

export interface NekopsAssetSnapshot {
  id: number;
  name: string;
  assetType: 'domain' | 'vps' | 'oss' | 'ssl' | 'ai_subscription' | 'other';
  provider: string;
  identifier: string;
  expiresAt: number;
  daysRemaining: number;
  costAmount: number | null;
  currency: string;
  billingCycle: 'monthly' | 'quarterly' | 'yearly' | 'one_time';
  notes: string | null;
  enabled: boolean;
}

export interface NekopsSnapshot {
  connectionId: Id;
  connectionName: string;
  browserUrl: string;
  fetchedAt: string;
  overview: {
    nodes: {
      total: number;
      online: number;
      offline: number;
      warning: number;
      critical: number;
    };
    monitors: {
      total: number;
      up: number;
      down: number;
      degraded: number;
      expiringCerts: number;
    };
    assets: {
      total: number;
      activeCount: number;
      expiringSoon: number;
      estimatedMonthlyCny: number;
    };
  };
  nodes: NekopsNodeSnapshot[];
  monitors: NekopsMonitorSnapshot[];
  assets: NekopsAssetSnapshot[];
  costSummary: {
    estimatedMonthlyCny: number;
    monthlyTotalByCurrency: Record<string, number>;
    expiringSoonCount: number;
  };
}

// ---------------------------------------------------------------------------
// Phase 3 Snapshots: Metapi, GitHub, Cloudflare & Custom HTTP
// ---------------------------------------------------------------------------

export interface MetapiSiteSummary {
  id: number;
  name: string;
  platform: string;
  status: string;
  requests: number;
  successRate: number | null;
  cost: number;
  tokens: number;
  activeAccounts: number;
  readyChannels: number;
  coolingChannels: number;
}

export interface MetapiRouteSummary {
  id: number;
  modelPattern: string;
  displayName: string | null;
  routingStrategy: string;
  enabled: boolean;
  channelCount: number;
  enabledChannelCount: number;
  siteNames: string[];
}

export interface MetapiAccountSummary {
  id: number;
  name: string;
  siteName: string;
  status: string;
  balance: number | null;
}

export interface MetapiSnapshot {
  connectionId: Id;
  connectionName: string;
  browserUrl: string;
  fetchedAt: string;
  window24h: {
    requests: number;
    success: number;
    failed: number;
    successRate: number | null;
    tokens: number;
    costUsd: number;
    avgLatencyMs: number | null;
    avgFirstByteMs: number | null;
    liveQps: number;
  };
  timeline: {
    from: string;
    requests: number;
    failed: number;
    tokens: number;
  }[];
  sites: MetapiSiteSummary[];
  routes: MetapiRouteSummary[];
  accounts: MetapiAccountSummary[];
  coolingChannelsTotal: number;
}

export interface GithubPrItem {
  id: number;
  number: number;
  title: string;
  repoFullName: string;
  htmlUrl: string;
  author: string;
  updatedAt: string;
  draft: boolean;
}

export interface GithubIssueItem {
  id: number;
  number: number;
  title: string;
  repoFullName: string;
  htmlUrl: string;
  updatedAt: string;
}

export interface GithubRepoStatus {
  fullName: string;
  htmlUrl: string;
  defaultBranch: string;
  openIssuesCount: number;
  pushedAt: string | null;
  ciStatus: 'success' | 'failure' | 'in_progress' | 'unknown';
  ciWorkflowName: string | null;
  ciUrl: string | null;
}

export interface GithubSnapshot {
  connectionId: Id;
  connectionName: string;
  browserUrl: string;
  fetchedAt: string;
  username: string;
  reviewRequestedPrs: GithubPrItem[];
  authoredPrs: GithubPrItem[];
  assignedIssues: GithubIssueItem[];
  repos: GithubRepoStatus[];
}

export interface CloudflareZoneSummary {
  id: string;
  name: string;
  status: string;
  planName: string;
}

export interface CloudflareSnapshot {
  connectionId: Id;
  connectionName: string;
  browserUrl: string;
  fetchedAt: string;
  zonesCount: number;
  activeZonesCount: number;
  zones: CloudflareZoneSummary[];
  traffic24h: {
    requests: number;
    bytes: number;
    cachedBytes: number;
    cacheHitPercent: number | null;
    threats: number;
  } | null;
}

export interface CustomHttpEvaluatedMetric {
  label: string;
  path: string;
  value: string;
  unit?: string;
}

export interface CustomHttpSnapshot {
  connectionId: Id;
  connectionName: string;
  browserUrl: string;
  fetchedAt: string;
  httpStatus: number;
  metrics: CustomHttpEvaluatedMetric[];
}

export interface IntegrationsOverview {
  connections: ServiceConnection[];
  luyca: LuycaSnapshot | null;
  nekops: NekopsSnapshot | null;
  metapi: MetapiSnapshot | null;
  github: GithubSnapshot | null;
  cloudflare: CloudflareSnapshot | null;
  customHttp: Record<Id, CustomHttpSnapshot>;
  unreadInboxCount: number;
}

// ---------------------------------------------------------------------------
// Unified Inbox & Indexed Resources
// ---------------------------------------------------------------------------

export const INBOX_SOURCES = [
  'luyca',
  'nekops',
  'metapi',
  'github',
  'cloudflare',
  'todos',
  'system',
] as const;
export type InboxSource = typeof INBOX_SOURCES[number];

export const INBOX_SEVERITIES = ['critical', 'warning', 'info', 'resolved'] as const;
export type InboxSeverity = typeof INBOX_SEVERITIES[number];

export type HubTargetView = 'hub-ca' | 'hub-ops' | 'hub-ai' | 'hub-dev' | 'todos';

export interface InboxItem {
  id: Id;
  source: InboxSource;
  dedupKey: string;
  severity: InboxSeverity;
  title: string;
  summary: string;
  targetUrl: string | null;
  targetView: HubTargetView | null;
  read: boolean;
  readAt: string | null;
  archived: boolean;
  archivedAt: string | null;
  firstSeenAt: string;
  lastSeenAt: string;
}

export interface InboxCounts {
  unread: number;
  active: number;
  critical: number;
  warning: number;
  archived: number;
}

export interface InboxPage {
  items: InboxItem[];
  counts: InboxCounts;
  revision: number;
}

export interface InboxQuery {
  filter?: 'unread' | 'active' | 'archived' | 'all';
  source?: InboxSource;
}

export interface IndexedResourceItem {
  id: string;
  source: 'luyca' | 'nekops' | 'metapi' | 'github' | 'cloudflare';
  resourceType: 'node' | 'cert' | 'identity' | 'asset' | 'monitor' | 'model' | 'repo' | 'pr' | 'zone';
  title: string;
  subtitle: string;
  targetUrl: string | null;
  targetView: 'hub-ca' | 'hub-ops' | 'hub-ai' | 'hub-dev';
}

// ---------------------------------------------------------------------------
// Validation Schemas & SSRF Guard
// ---------------------------------------------------------------------------

const BLOCKED_SSRF_HOSTS = new Set([
  '0.0.0.0',
  '[::]',
  '[::ffff:0:0]',
  '169.254.169.254',
  '100.100.100.200',
  '[::ffff:6464:64c8]',
  'metadata.google.internal',
  'metadata.goog',
  'instance-data',
  '[fd00:ec2::254]',
]);

export function assertSafeConnectorUrl(rawUrl: string): string {
  const normalized = normalizeUrl(rawUrl).url.replace(/\/+$/, '');
  const parsed = new URL(normalized);
  if (parsed.username || parsed.password) {
    throw new Error('安全策略拦截：禁止在连接器地址中内嵌明文账号或密码，请使用加密凭据区域');
  }
  const host = parsed.hostname.toLowerCase();
  if (
    BLOCKED_SSRF_HOSTS.has(host) ||
    host.startsWith('169.254.') ||
    host.startsWith('[fe80:') ||
    host.startsWith('[::ffff:a9fe:')
  ) {
    throw new Error('安全策略拦截：禁止将连接器指向云厂商链路本地元数据或未指定监听地址');
  }
  return normalized;
}

const httpUrlField = z.string().transform((val, ctx) => {
  try {
    return assertSafeConnectorUrl(val);
  } catch (err) {
    ctx.addIssue({
      code: 'custom',
      message: err instanceof Error ? err.message : '请输入安全有效的 HTTP/HTTPS 地址',
    });
    return z.NEVER;
  }
});

export const customHttpMetricFieldSchema = z.strictObject({
  label: textSchema(32, true, 1),
  path: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9_.-]{1,120}$/, 'JSON 字段路径仅允许字母、数字、点号、下划线或短横线'),
  unit: textSchema(16, true).optional(),
});

export const serviceConnectionConfigSchema = z.strictObject({
  repos: z
    .array(
      z
        .string()
        .trim()
        .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/, '仓库格式应为 owner/repo'),
    )
    .max(30)
    .optional(),
  customMetrics: z.array(customHttpMetricFieldSchema).max(6).optional(),
});

export const serviceCredentialsInputSchema = z.strictObject({
  bearerToken: textSchema(4_096, true).optional(),
  headerName: z
    .string()
    .trim()
    .regex(/^[A-Za-z0-9-]{1,64}$/, '自定义请求头名称不合法')
    .optional(),
  headerValue: textSchema(4_096, true).optional(),
  clientCertPem: textSchema(65_536, true).optional(),
  clientKeyPem: textSchema(65_536, true).optional(),
  caCertPem: textSchema(65_536, true).optional(),
});

export const saveServiceConnectionSchema = z.strictObject({
  operationId: operationIdSchema,
  id: idSchema.optional(),
  provider: z.enum(SERVICE_PROVIDERS),
  name: textSchema(40, true, 1),
  baseUrl: httpUrlField,
  browserUrl: httpUrlField.optional(),
  authMode: z.enum(CONNECTION_AUTH_MODES).default('none'),
  config: serviceConnectionConfigSchema.default(() => ({})),
  enabled: z.boolean().default(true),
  pollIntervalSec: z.number().int().min(30).max(86_400).default(120),
  credentials: serviceCredentialsInputSchema.optional(),
  clearCredentials: z.boolean().optional(),
  version: versionSchema.optional(),
});

export type SaveServiceConnectionInput = z.infer<typeof saveServiceConnectionSchema>;

// L3 Action Schemas
export const luycaSignSshUserSchema = z.strictObject({
  publicKey: textSchema(2_048, true, 16),
  principals: z.array(textSchema(64, true, 1)).min(1).max(16),
  ttlHours: z.number().int().min(1).max(24).default(12),
  allowAgentForwarding: z.boolean().default(false),
  allowPortForwarding: z.boolean().default(false),
});
export type LuycaSignSshUserInput = z.infer<typeof luycaSignSshUserSchema>;

export const luycaIssueCertSchema = z.strictObject({
  templateId: textSchema(64, true, 1),
  csrPem: textSchema(16_384, true, 32),
  dnsNames: z.array(textSchema(253, true, 1)).max(32).default(() => []),
  ipAddresses: z.array(textSchema(64, true, 1)).max(32).default(() => []),
  label: textSchema(80, true).default(''),
  identityId: textSchema(64, true).optional(),
  identityName: textSchema(64, true).optional(),
  ttlDays: z.number().int().min(1).max(825).optional(),
});
export type LuycaIssueCertInput = z.infer<typeof luycaIssueCertSchema>;

export const luycaCreateIdentitySchema = z.strictObject({
  role: z.enum(['personal', 'device', 'workload', 'admin']),
  name: textSchema(64, true, 1),
  description: textSchema(200, true).default(''),
  parentId: textSchema(64, true).default(''),
  ttlDays: z.number().int().min(1).max(3650).optional(),
});
export type LuycaCreateIdentityInput = z.infer<typeof luycaCreateIdentitySchema>;

export const luycaCreateEnrollTokenSchema = z.strictObject({
  ttlMinutes: z.number().int().min(5).max(10_080).default(30),
});

export const luycaRevokeIdentitySchema = z.strictObject({
  reason: textSchema(200, true).default('从 LuyPage 工作台触发注销'),
});

export const nekopsInspectNodeSchema = z.strictObject({
  kind: z.enum(['summary', 'processes', 'systemd', 'docker', 'logs']).default('summary'),
  unit: z
    .string()
    .trim()
    .regex(/^[a-zA-Z0-9@_.-]{1,128}$/, 'Unit 名称包含不合法字符')
    .optional(),
  lines: z.number().int().min(1).max(200).default(80),
});
export type NekopsInspectNodeInput = z.infer<typeof nekopsInspectNodeSchema>;

export const nekopsRenewAssetSchema = z.strictObject({
  expiresAt: z.number().int().positive(),
});

export const inboxActionSchema = z.strictObject({
  operationId: operationIdSchema,
  action: z.enum([
    'mark_read',
    'mark_unread',
    'archive',
    'unarchive',
    'mark_all_read',
    'archive_resolved',
  ]),
  ids: z.array(z.string().min(1).max(64)).max(200).optional(),
});
export type InboxActionInput = z.infer<typeof inboxActionSchema>;
