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
  'sub2api',
  'github',
  'cloudflare',
  'custom_http',
] as const;
export type ServiceProvider = typeof SERVICE_PROVIDERS[number];

export const SINGLETON_PROVIDERS: readonly ServiceProvider[] = [
  'luyca',
  'nekops',
  'metapi',
  'sub2api',
  'github',
  'cloudflare',
];

export const PUBLIC_ONLY_PROVIDERS: ReadonlySet<ServiceProvider> = new Set([
  'github',
  'cloudflare',
]);

export const FIXED_PROVIDER_HOSTS: Readonly<Partial<Record<ServiceProvider, string>>> = {
  github: 'api.github.com',
  cloudflare: 'api.cloudflare.com',
};

export const CONNECTION_AUTH_MODES = [
  'none',
  'bearer',
  'header',
  'mtls_workload',
  'mtls_cert',
] as const;
export type ConnectionAuthMode = typeof CONNECTION_AUTH_MODES[number];

export const CONNECTION_STATUSES = ['idle', 'ok', 'degraded', 'error'] as const;
export type ConnectionStatus = typeof CONNECTION_STATUSES[number];

export type SubsetSyncState = 'complete' | 'partial' | 'failed' | 'unknown';

export interface SnapshotSubsetMetadata {
  subsetStates?: Record<string, SubsetSyncState>;
  subsetFetchedAt?: Record<string, string>;
}

export interface WorkloadIdentityPolicy {
  expectedTrustDomain?: string;
  expectedIdentityId?: string;
  requirePinnedIdentity?: boolean;
  identityCaPem?: string;
  hasServerMountedCert?: boolean;
  nowMs?: number;
}

export interface WorkloadPolicySummary {
  expectedTrustDomain: string | null;
  expectedIdentityId: string | null;
  hasServerMountedCert: boolean;
  requirePinnedIdentity: boolean;
}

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
  githubInbox?: boolean;
  monitorCi?: boolean;
  cloudflareAccountId?: string;
  freeQuotaAlerts?: boolean;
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
  parentName?: string;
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

export interface LuycaSnapshot extends SnapshotSubsetMetadata {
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

export interface NekopsSnapshot extends SnapshotSubsetMetadata {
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

export interface MetapiSnapshot extends SnapshotSubsetMetadata {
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

export interface Sub2apiSnapshot {
  connectionId: Id;
  connectionName: string;
  browserUrl: string;
  fetchedAt: string;
  stats: {
    todayRequests: number;
    todayTokens: number;
    todayActualCost: number;
    todayCost: number;
    totalRequests: number;
    totalTokens: number;
    activeUsers: number;
    totalUsers: number;
    rpm: number | null;
    tpm: number | null;
    stale: boolean;
  };
  accounts: {
    total: number;
    normal: number;
    error: number;
    limited: number;
    overloaded: number;
  };
  accountList: { id: number; name: string; platform: string; status: string }[] | null;
  trend: { date: string; requests: number; tokens: number }[] | null;
  models: {
    startDate: string;
    endDate: string;
    items: { model: string; requests: number; tokens: number; actualCost: number }[];
  } | null;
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

export interface GithubThread {
  id: string;
  repository: string;
  title: string;
  kind: 'PR' | 'Issue' | 'Actions' | '其他';
  reason: string;
  updatedAt: string;
  url: string;
}

export interface GithubSnapshot extends SnapshotSubsetMetadata {
  notifications?: GithubThread[];
  monitorCi?: boolean;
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

export interface WorkerUsage {
  name: string;
  requests: number;
  errors: number;
  cpuMs: number;
  hourly: number[];
}
export interface DatabaseUsage {
  id: string;
  name: string;
  rowsRead: number | null;
  rowsWritten: number | null;
  bytes: number | null;
  hourly: number[];
}
export interface CloudflareAccountUsage {
  id: string;
  name: string;
  workers: WorkerUsage[] | null;
  databases: DatabaseUsage[];
  totals: Record<'requests' | 'reads' | 'writes' | 'storage', number | null>;
  warnings: string[];
}
export const CF_FREE_LIMITS = {
  requests: { title: 'Workers 请求', limit: 100000 },
  reads: { title: 'D1 读取行数', limit: 5000000 },
  writes: { title: 'D1 写入行数', limit: 100000 },
  storage: { title: 'D1 存储', limit: 5000000000 },
} as const;
export interface CloudflareSnapshot extends SnapshotSubsetMetadata {
  accounts?: CloudflareAccountUsage[];
  connectionId: Id;
  connectionName: string;
  browserUrl: string;
  fetchedAt: string;
  zonesCount: number;
  activeZonesCount: number;
  zonesTruncated?: boolean;
  totalAvailableZones?: number;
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

export interface SubscriptionTrafficItem {
  name: string;
  totalBytes: number | null;
  usedBytes: number | null;
  remainingBytes: number | null;
  remainingPercent: number | null;
  error: string | null;
}

export interface SubscriptionTrafficSnapshot {
  fetchedAt: string;
  items: SubscriptionTrafficItem[];
  error: string | null;
}

export interface IntegrationsOverview {
  connections: ServiceConnection[];
  luyca: LuycaSnapshot | null;
  nekops: NekopsSnapshot | null;
  metapi: MetapiSnapshot | null;
  sub2api: Sub2apiSnapshot | null;
  github: GithubSnapshot | null;
  cloudflare: CloudflareSnapshot | null;
  customHttp: Record<Id, CustomHttpSnapshot>;
  unreadInboxCount: number;
  workloadPolicy?: WorkloadPolicySummary;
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

export type HubTargetView = 'hub-ca' | 'hub-ops' | 'hub-ai' | 'hub-dev' | 'hub-cloudflare' | 'todos';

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
// Network Target, IP Range (IPv4 / IPv6 / Mapped / NAT64) & Host Allowlist Guards
// ---------------------------------------------------------------------------

const BLOCKED_METADATA_HOSTS = new Set([
  'metadata.google.internal',
  'metadata.goog',
  'metadata',
  'instance-data',
]);

const SENSITIVE_QUERY_KEYS = new Set([
  'token',
  'access_token',
  'api_key',
  'apikey',
  'key',
  'secret',
  'password',
  'passwd',
  'auth',
  'client_secret',
]);

export function parseIpv4Uint32(raw: string): number | null {
  const parts = raw.split('.');
  if (parts.length !== 4) return null;
  let acc = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    if (part.length > 1 && part.startsWith('0')) return null;
    const val = Number(part);
    if (val < 0 || val > 255) return null;
    acc = ((acc << 8) | val) >>> 0;
  }
  return acc >>> 0;
}

export function parseIpv6Words(rawInput: string): Uint16Array | null {
  const unbracketed =
    rawInput.startsWith('[') && rawInput.endsWith(']') ? rawInput.slice(1, -1) : rawInput;
  const zoneIdx = unbracketed.indexOf('%');
  const clean = (zoneIdx >= 0 ? unbracketed.slice(0, zoneIdx) : unbracketed).toLowerCase();
  if (!clean.includes(':')) return null;

  let working = clean;
  const lastColon = working.lastIndexOf(':');
  const tail = working.slice(lastColon + 1);
  if (tail.includes('.')) {
    const v4 = parseIpv4Uint32(tail);
    if (v4 === null) return null;
    const hi = ((v4 >>> 16) & 0xffff).toString(16);
    const lo = (v4 & 0xffff).toString(16);
    working = `${working.slice(0, lastColon)}:${hi}:${lo}`;
  }

  const doubleParts = working.split('::');
  if (doubleParts.length > 2) return null;

  const parseSide = (side: string): number[] | null => {
    if (!side) return [];
    const segs = side.split(':');
    const nums: number[] = [];
    for (const seg of segs) {
      if (!/^[0-9a-f]{1,4}$/.test(seg)) return null;
      nums.push(parseInt(seg, 16));
    }
    return nums;
  };

  const left = parseSide(doubleParts[0]!);
  if (!left) return null;

  if (doubleParts.length === 1) {
    if (left.length !== 8) return null;
    return new Uint16Array(left);
  }

  const right = parseSide(doubleParts[1]!);
  if (!right) return null;
  const missing = 8 - (left.length + right.length);
  if (missing < 1) return null;
  return new Uint16Array([...left, ...new Array<number>(missing).fill(0), ...right]);
}

function classifyIpv4(v4: number): 'blocked' | 'private' | 'public' {
  const first = (v4 >>> 24) & 0xff;
  const second = (v4 >>> 16) & 0xff;
  if (
    first === 0 ||
    (first === 169 && second === 254) ||
    v4 === (((100 << 24) | (100 << 16) | (100 << 8) | 200) >>> 0) ||
    first >= 224
  ) {
    return 'blocked';
  }
  if (
    first === 127 ||
    first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168) ||
    (first === 100 && second >= 64 && second <= 127) ||
    (first === 198 && (second === 18 || second === 19))
  ) {
    return 'private';
  }
  return 'public';
}

function classifyIpv6(words: Uint16Array, hadZoneId: boolean): 'blocked' | 'private' | 'public' {
  if (hadZoneId) return 'blocked';
  const isAllZeroPrefix =
    words[0] === 0 && words[1] === 0 && words[2] === 0 && words[3] === 0 && words[4] === 0;

  if (isAllZeroPrefix && words[5] === 0 && words[6] === 0 && words[7] === 0) {
    return 'blocked';
  }
  if (isAllZeroPrefix && words[5] === 0 && words[6] === 0 && words[7] === 1) {
    return 'private';
  }
  if (isAllZeroPrefix && (words[5] === 0xffff || words[5] === 0)) {
    const v4 = ((words[6]! << 16) | words[7]!) >>> 0;
    return classifyIpv4(v4);
  }
  if (
    words[0] === 0x0064 &&
    words[1] === 0xff9b &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0
  ) {
    const v4 = ((words[6]! << 16) | words[7]!) >>> 0;
    return classifyIpv4(v4);
  }
  if (words[0] === 0x2002) {
    const v4 = ((words[1]! << 16) | words[2]!) >>> 0;
    const embeddedClass = classifyIpv4(v4);
    if (embeddedClass !== 'public') return embeddedClass;
  }
  if ((words[0]! & 0xffc0) === 0xfe80) {
    return 'blocked';
  }
  if (
    words[0] === 0xfd00 &&
    words[1] === 0x0ec2 &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0 &&
    words[6] === 0 &&
    words[7] === 0x0254
  ) {
    return 'blocked';
  }
  if ((words[0]! & 0xff00) === 0xff00) {
    return 'blocked';
  }
  if ((words[0]! & 0xfe00) === 0xfc00) {
    return 'private';
  }
  return 'public';
}

export function classifyIpLiteral(rawHost: string): 'blocked' | 'private' | 'public' | 'domain' {
  const unbracketed =
    rawHost.startsWith('[') && rawHost.endsWith(']') ? rawHost.slice(1, -1) : rawHost;
  const v4 = parseIpv4Uint32(unbracketed);
  if (v4 !== null) return classifyIpv4(v4);
  if (rawHost.startsWith('[') || unbracketed.includes(':')) {
    const v6 = parseIpv6Words(rawHost);
    if (!v6) return 'blocked';
    return classifyIpv6(v6, unbracketed.includes('%'));
  }
  return 'domain';
}

export function parseHostAllowlist(raw: string | readonly string[] | undefined): string[] {
  const items =
    typeof raw === 'string'
      ? raw.split(',').map(s => s.trim().toLowerCase()).filter(Boolean)
      : (raw ?? []).map(s => s.trim().toLowerCase()).filter(Boolean);
  return [...new Set(items)];
}

function matchesIpv4Cidr(ipStr: string, cidr: string): boolean {
  const slashIdx = cidr.indexOf('/');
  if (slashIdx <= 0) return false;
  const baseIp = parseIpv4Uint32(cidr.slice(0, slashIdx));
  const prefixLen = Number(cidr.slice(slashIdx + 1));
  const targetIp = parseIpv4Uint32(ipStr);
  if (
    baseIp === null ||
    targetIp === null ||
    !Number.isInteger(prefixLen) ||
    prefixLen < 0 ||
    prefixLen > 32
  ) {
    return false;
  }
  if (prefixLen === 0) return true;
  const mask = (0xffffffff << (32 - prefixLen)) >>> 0;
  return (baseIp & mask) === (targetIp & mask);
}

export function matchesAllowedPrivateTarget(
  hostname: string,
  resolvedIp: string | null,
  allowlist: readonly string[],
): boolean {
  const cleanHost = (
    hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname
  ).toLowerCase();
  const cleanIp = resolvedIp
    ? (resolvedIp.startsWith('[') && resolvedIp.endsWith(']')
        ? resolvedIp.slice(1, -1)
        : resolvedIp
      ).toLowerCase()
    : null;

  for (const rule of allowlist) {
    const r = rule.trim().toLowerCase();
    if (!r) continue;
    if (r === '*') return true;
    if (r.includes('/')) {
      if (matchesIpv4Cidr(cleanHost, r) || (cleanIp && matchesIpv4Cidr(cleanIp, r))) {
        return true;
      }
      continue;
    }
    if (r.startsWith('*.')) {
      const suffix = r.slice(1); // '.int.lyuy.top'
      if (cleanHost.endsWith(suffix) && cleanHost.length > suffix.length) return true;
      continue;
    }
    if (r.startsWith('.')) {
      if (cleanHost.endsWith(r) && cleanHost.length > r.length) return true;
      continue;
    }
    const unbracketedRule = r.startsWith('[') && r.endsWith(']') ? r.slice(1, -1) : r;
    if (cleanHost === unbracketedRule || (cleanIp && cleanIp === unbracketedRule)) {
      return true;
    }
  }
  return false;
}

export function assertSafeResolvedIp(
  ip: string,
  provider?: ServiceProvider,
  options?: {
    hostname?: string;
    allowedPrivateHosts?: readonly string[];
    enforcePrivateAllowlist?: boolean;
  },
): void {
  const cls = classifyIpLiteral(ip);
  if (cls === 'blocked' || cls === 'domain') {
    throw new Error('安全策略拦截：禁止连接云厂商链路本地元数据、多播或未指定地址');
  }
  if (cls === 'private') {
    if (provider && PUBLIC_ONLY_PROVIDERS.has(provider)) {
      throw new Error(`安全策略拦截：${provider} 连接器仅允许访问受信任的公网 HTTPS 端点`);
    }
    const mustCheckAllowlist =
      options?.enforcePrivateAllowlist === true ||
      Boolean(options?.allowedPrivateHosts && options.allowedPrivateHosts.length > 0);
    if (
      mustCheckAllowlist &&
      (!options?.allowedPrivateHosts ||
        options.allowedPrivateHosts.length === 0 ||
        !matchesAllowedPrivateTarget(options.hostname ?? ip, ip, options.allowedPrivateHosts))
    ) {
      throw new Error(
        `安全策略拦截：内网或回环目标 ${options?.hostname ?? ip} (${ip}) 未列入服务端 LUYPAGE_ALLOWED_PRIVATE_HOSTS 授权白名单`,
      );
    }
  }
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (
    lower === 'localhost' ||
    lower.endsWith('.localhost') ||
    lower.endsWith('.internal') ||
    lower.endsWith('.local') ||
    (!lower.includes('.') && classifyIpLiteral(lower) === 'domain')
  ) {
    return true;
  }
  return classifyIpLiteral(lower) === 'private';
}

export function assertSafeConnectorUrl(rawUrl: string, provider?: ServiceProvider): string {
  const normalized = normalizeUrl(rawUrl).url.replace(/\/+$/, '');
  const parsed = new URL(normalized);
  if (parsed.username || parsed.password) {
    throw new Error('安全策略拦截：禁止在连接器地址中内嵌明文账号或密码，请使用加密凭据区域');
  }
  for (const key of parsed.searchParams.keys()) {
    if (SENSITIVE_QUERY_KEYS.has(key.toLowerCase())) {
      throw new Error(`安全策略拦截：禁止在 URL 查询参数中携带敏感凭据字段 "${key}"`);
    }
  }

  const host = parsed.hostname.toLowerCase();
  if (BLOCKED_METADATA_HOSTS.has(host) || host.endsWith('.metadata.google.internal')) {
    throw new Error('安全策略拦截：禁止将连接器指向云厂商链路本地元数据地址');
  }

  if (provider && PUBLIC_ONLY_PROVIDERS.has(provider)) {
    if (parsed.protocol !== 'https:') {
      throw new Error(`安全策略拦截：${provider} 连接器必须使用 HTTPS 协议`);
    }
    if (isPrivateOrLoopbackHost(host)) {
      throw new Error(`安全策略拦截：${provider} 连接器不允许指向本地或内网地址`);
    }
    const fixedHost = FIXED_PROVIDER_HOSTS[provider];
    if (fixedHost && (host !== fixedHost || (parsed.port !== '' && parsed.port !== '443'))) {
      throw new Error(`安全策略拦截：${provider} 连接器仅允许指向官方接口域名 https://${fixedHost}`);
    }
  }

  const ipClass = classifyIpLiteral(host);
  if (ipClass === 'blocked') {
    throw new Error('安全策略拦截：禁止将连接器指向云厂商链路本地元数据或未指定监听地址');
  }
  if (ipClass === 'private' && provider && PUBLIC_ONLY_PROVIDERS.has(provider)) {
    throw new Error(`安全策略拦截：${provider} 连接器不允许指向回环或私有内网地址`);
  }

  return normalized;
}

// ---------------------------------------------------------------------------
// Pure ASN.1 DER + WebCrypto X.509 Workload Identity & Keypair Verifier
// (Runs identically in Browser preflight, Cloudflare Workers, and Node.js 22)
// ---------------------------------------------------------------------------

interface DerNode {
  tag: number;
  offset: number;
  headerLen: number;
  length: number;
  contentOffset: number;
  totalLen: number;
}

function readDerNode(buf: Uint8Array, offset: number): DerNode | null {
  if (offset >= buf.length) return null;
  const tag = buf[offset]!;
  if (offset + 1 >= buf.length) return null;
  const firstLen = buf[offset + 1]!;
  let length = 0;
  let headerLen = 2;
  if ((firstLen & 0x80) === 0) {
    length = firstLen;
  } else {
    const numBytes = firstLen & 0x7f;
    if (numBytes === 0 || numBytes > 4 || offset + 2 + numBytes > buf.length) return null;
    for (let i = 0; i < numBytes; i++) {
      length = (length << 8) | buf[offset + 2 + i]!;
    }
    headerLen = 2 + numBytes;
  }
  if (offset + headerLen + length > buf.length) return null;
  return {
    tag,
    offset,
    headerLen,
    length,
    contentOffset: offset + headerLen,
    totalLen: headerLen + length,
  };
}

function bytesEqual(a: Uint8Array, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function encodeDerLength(len: number): Uint8Array {
  if (len < 0x80) return new Uint8Array([len]);
  if (len <= 0xff) return new Uint8Array([0x81, len]);
  return new Uint8Array([0x82, (len >>> 8) & 0xff, len & 0xff]);
}

function wrapDerTlv(tag: number, content: Uint8Array): Uint8Array {
  const lenBytes = encodeDerLength(content.length);
  const out = new Uint8Array(1 + lenBytes.length + content.length);
  out[0] = tag;
  out.set(lenBytes, 1);
  out.set(content, 1 + lenBytes.length);
  return out;
}

function concatBytes(...arrays: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = arrays.reduce((acc, a) => acc + a.length, 0);
  const buffer = new ArrayBuffer(total);
  const out = new Uint8Array(buffer);
  let offset = 0;
  for (const a of arrays) {
    out.set(a, offset);
    offset += a.length;
  }
  return out;
}

function decodeBase64ToBytes(b64: string): Uint8Array<ArrayBuffer> {
  const clean = b64.replace(/\s+/g, '');
  let binary: string;
  try {
    binary = atob(clean);
  } catch {
    throw new Error('PEM Base64 编码损坏');
  }
  const buffer = new ArrayBuffer(binary.length);
  const out = new Uint8Array(buffer);
  for (let i = 0; i < binary.length; i++) out[i] = binary.charCodeAt(i);
  return out;
}

const OID_BASIC_CONSTRAINTS = [0x55, 0x1d, 0x13] as const;
const OID_KEY_USAGE = [0x55, 0x1d, 0x0f] as const;
const OID_EXT_KEY_USAGE = [0x55, 0x1d, 0x25] as const;
const OID_SUBJECT_ALT_NAME = [0x55, 0x1d, 0x11] as const;
const OID_KP_CLIENT_AUTH = [0x2b, 0x06, 0x01, 0x05, 0x05, 0x07, 0x03, 0x02] as const;

const OID_EC_PUBLIC_KEY = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01] as const;
const OID_CURVE_P256 = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07] as const;
const OID_CURVE_P384 = [0x2b, 0x81, 0x04, 0x00, 0x22] as const;
const OID_ED25519 = [0x2b, 0x65, 0x70] as const;
const OID_RSA_ENCRYPTION = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x01] as const;

const OID_ECDSA_WITH_SHA256 = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x02] as const;
const OID_ECDSA_WITH_SHA384 = [0x2a, 0x86, 0x48, 0xce, 0x3d, 0x04, 0x03, 0x03] as const;
const OID_SHA256_WITH_RSA = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b] as const;
const OID_SHA384_WITH_RSA = [0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0c] as const;

const WORKLOAD_SPIFFE_RE =
  /^spiffe:\/\/([a-z0-9.-]+)\/(workload|admin|personal|device)\/(id_[0-9abcdefghjkmnpqrstvwxyz]{26})$/;

type SupportedPublicKeyKind = 'ec-p256' | 'ec-p384' | 'ed25519' | 'rsa';

interface ParsedX509Cert {
  tbsDer: Uint8Array<ArrayBuffer>;
  sigAlgOid: Uint8Array;
  sigBytes: Uint8Array<ArrayBuffer>;
  issuerDer: Uint8Array;
  subjectDer: Uint8Array;
  notBeforeMs: number;
  notAfterMs: number;
  spkiDer: Uint8Array<ArrayBuffer>;
  publicKeyKind: SupportedPublicKeyKind;
  curveOidBytes: Uint8Array | null;
  isCa: boolean;
  hasKeyUsage: boolean;
  hasDigitalSignature: boolean;
  hasKeyCertSign: boolean;
  hasExtKeyUsage: boolean;
  hasClientAuthEku: boolean;
  uriSans: string[];
}

function parseAsn1TimeMs(der: Uint8Array, node: DerNode): number {
  const text = new TextDecoder().decode(der.subarray(node.contentOffset, node.contentOffset + node.length));
  if (node.tag === 0x17) {
    // UTCTime: YYMMDDHHMMSSZ
    const m = text.match(/^(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})Z$/);
    if (!m) throw new Error(`无效的 X.509 UTCTime 格式：${text}`);
    const yy = Number(m[1]);
    const year = yy >= 50 ? 1900 + yy : 2000 + yy;
    return Date.UTC(year, Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]), Number(m[6]));
  }
  if (node.tag === 0x18) {
    // GeneralizedTime: YYYYMMDDHHMMSS[.fff]Z
    const m = text.match(/^(\d{4})(\d{2})(\d{2})(\d{2})(\d{2})(\d{2})(?:\.\d+)?Z$/);
    if (!m) throw new Error(`无效的 X.509 GeneralizedTime 格式：${text}`);
    return Date.UTC(
      Number(m[1]),
      Number(m[2]) - 1,
      Number(m[3]),
      Number(m[4]),
      Number(m[5]),
      Number(m[6]),
    );
  }
  throw new Error('无效的 X.509 Validity 时间标签');
}

function parseSingleX509Der(der: Uint8Array<ArrayBuffer>): ParsedX509Cert {
  const certSeq = readDerNode(der, 0);
  if (!certSeq || certSeq.tag !== 0x30) throw new Error('无效的 X.509 证书结构');

  const tbsSeq = readDerNode(der, certSeq.contentOffset);
  if (!tbsSeq || tbsSeq.tag !== 0x30) throw new Error('无效的 X.509 TBSCertificate 结构');
  const tbsDer = concatBytes(der.subarray(tbsSeq.offset, tbsSeq.offset + tbsSeq.totalLen));

  const sigAlgSeq = readDerNode(der, tbsSeq.offset + tbsSeq.totalLen);
  if (!sigAlgSeq || sigAlgSeq.tag !== 0x30) throw new Error('无效的 X.509 签名算法结构');
  const sigAlgOidNode = readDerNode(der, sigAlgSeq.contentOffset);
  if (!sigAlgOidNode || sigAlgOidNode.tag !== 0x06) throw new Error('无效的 X.509 签名算法 OID');
  const sigAlgOid = der.subarray(
    sigAlgOidNode.contentOffset,
    sigAlgOidNode.contentOffset + sigAlgOidNode.length,
  );

  const sigBitNode = readDerNode(der, sigAlgSeq.offset + sigAlgSeq.totalLen);
  if (!sigBitNode || sigBitNode.tag !== 0x03 || sigBitNode.length < 2) {
    throw new Error('无效的 X.509 签名值结构');
  }
  if (der[sigBitNode.contentOffset] !== 0) {
    throw new Error('无效的 X.509 签名 BIT STRING 对齐位');
  }
  const sigBytes = concatBytes(
    der.subarray(sigBitNode.contentOffset + 1, sigBitNode.contentOffset + sigBitNode.length),
  );

  // Walk TBSCertificate fields sequentially per RFC 5280
  let cursor = tbsSeq.contentOffset;
  const tbsEnd = tbsSeq.contentOffset + tbsSeq.length;

  const firstField = readDerNode(der, cursor);
  if (!firstField) throw new Error('X.509 TBSCertificate 为空');
  if (firstField.tag === 0xa0) {
    cursor += firstField.totalLen; // [0] EXPLICIT Version
  }

  const serialNode = readDerNode(der, cursor);
  if (!serialNode || serialNode.tag !== 0x02) throw new Error('X.509 缺少序列号');
  cursor += serialNode.totalLen;

  const innerSigNode = readDerNode(der, cursor);
  if (!innerSigNode || innerSigNode.tag !== 0x30) throw new Error('X.509 缺少内部签名算法');
  cursor += innerSigNode.totalLen;

  const issuerNode = readDerNode(der, cursor);
  if (!issuerNode || issuerNode.tag !== 0x30) throw new Error('X.509 缺少 Issuer');
  const issuerDer = der.subarray(issuerNode.offset, issuerNode.offset + issuerNode.totalLen);
  cursor += issuerNode.totalLen;

  const validityNode = readDerNode(der, cursor);
  if (!validityNode || validityNode.tag !== 0x30) throw new Error('X.509 缺少 Validity 有效期');
  const notBeforeNode = readDerNode(der, validityNode.contentOffset);
  if (!notBeforeNode) throw new Error('X.509 缺少 notBefore');
  const notAfterNode = readDerNode(der, notBeforeNode.offset + notBeforeNode.totalLen);
  if (!notAfterNode) throw new Error('X.509 缺少 notAfter');
  const notBeforeMs = parseAsn1TimeMs(der, notBeforeNode);
  const notAfterMs = parseAsn1TimeMs(der, notAfterNode);
  cursor += validityNode.totalLen;

  const subjectNode = readDerNode(der, cursor);
  if (!subjectNode || subjectNode.tag !== 0x30) throw new Error('X.509 缺少 Subject');
  const subjectDer = der.subarray(subjectNode.offset, subjectNode.offset + subjectNode.totalLen);
  cursor += subjectNode.totalLen;

  const spkiNode = readDerNode(der, cursor);
  if (!spkiNode || spkiNode.tag !== 0x30) throw new Error('X.509 缺少 SubjectPublicKeyInfo');
  const spkiDer = concatBytes(der.subarray(spkiNode.offset, spkiNode.offset + spkiNode.totalLen));

  const spkiAlgSeq = readDerNode(der, spkiNode.contentOffset);
  if (!spkiAlgSeq || spkiAlgSeq.tag !== 0x30) throw new Error('X.509 公钥算法字段无效');
  const spkiOidNode = readDerNode(der, spkiAlgSeq.contentOffset);
  if (!spkiOidNode || spkiOidNode.tag !== 0x06) throw new Error('X.509 公钥算法 OID 无效');
  const spkiOid = der.subarray(spkiOidNode.contentOffset, spkiOidNode.contentOffset + spkiOidNode.length);

  let publicKeyKind: SupportedPublicKeyKind;
  let curveOidBytes: Uint8Array | null = null;
  if (bytesEqual(spkiOid, OID_EC_PUBLIC_KEY)) {
    const paramNode = readDerNode(der, spkiOidNode.offset + spkiOidNode.totalLen);
    if (!paramNode || paramNode.tag !== 0x06) throw new Error('EC 公钥缺少命名曲线 OID');
    curveOidBytes = der.subarray(paramNode.contentOffset, paramNode.contentOffset + paramNode.length);
    if (bytesEqual(curveOidBytes, OID_CURVE_P256)) {
      publicKeyKind = 'ec-p256';
    } else if (bytesEqual(curveOidBytes, OID_CURVE_P384)) {
      publicKeyKind = 'ec-p384';
    } else {
      throw new Error('仅支持 ECDSA P-256、P-384、Ed25519 或 RSA 客户端证书');
    }
  } else if (bytesEqual(spkiOid, OID_ED25519)) {
    publicKeyKind = 'ed25519';
  } else if (bytesEqual(spkiOid, OID_RSA_ENCRYPTION)) {
    publicKeyKind = 'rsa';
  } else {
    throw new Error('不支持的 X.509 客户端证书公钥算法');
  }

  cursor += spkiNode.totalLen;

  let extContainer: DerNode | null = null;
  while (cursor < tbsEnd) {
    const node = readDerNode(der, cursor);
    if (!node) throw new Error('X.509 扩展段解析失败');
    if (node.tag === 0xa3) {
      extContainer = node;
      break;
    }
    cursor += node.totalLen;
  }

  let isCa = false;
  let hasKeyUsage = false;
  let hasDigitalSignature = false;
  let hasKeyCertSign = false;
  let hasExtKeyUsage = false;
  let hasClientAuthEku = false;
  const uriSans: string[] = [];

  if (extContainer) {
    const extSeq = readDerNode(der, extContainer.contentOffset);
    if (!extSeq || extSeq.tag !== 0x30) throw new Error('X.509 扩展列表格式无效');

    let extCursor = extSeq.contentOffset;
    const extEnd = extSeq.contentOffset + extSeq.length;

    while (extCursor < extEnd) {
      const extItem = readDerNode(der, extCursor);
      if (!extItem || extItem.tag !== 0x30) break;
      let inner = extItem.contentOffset;
      const innerEnd = extItem.contentOffset + extItem.length;
      const oidNode = readDerNode(der, inner);
      if (!oidNode || oidNode.tag !== 0x06) break;
      const oidBytes = der.subarray(oidNode.contentOffset, oidNode.contentOffset + oidNode.length);
      inner += oidNode.totalLen;

      let valNode = readDerNode(der, inner);
      if (valNode && valNode.tag === 0x01) {
        inner += valNode.totalLen;
        valNode = inner < innerEnd ? readDerNode(der, inner) : null;
      }
      if (valNode && valNode.tag === 0x04) {
        if (bytesEqual(oidBytes, OID_BASIC_CONSTRAINTS)) {
          const bcSeq = readDerNode(der, valNode.contentOffset);
          if (bcSeq && bcSeq.tag === 0x30 && bcSeq.length > 0) {
            const firstBc = readDerNode(der, bcSeq.contentOffset);
            if (firstBc && firstBc.tag === 0x01 && firstBc.length === 1 && der[firstBc.contentOffset] !== 0) {
              isCa = true;
            }
          }
        } else if (bytesEqual(oidBytes, OID_KEY_USAGE)) {
          const kuBit = readDerNode(der, valNode.contentOffset);
          if (kuBit && kuBit.tag === 0x03 && kuBit.length >= 2) {
            hasKeyUsage = true;
            const b0 = der[kuBit.contentOffset + 1]!;
            hasDigitalSignature = (b0 & 0x80) !== 0;
            hasKeyCertSign = (b0 & 0x04) !== 0;
          }
        } else if (bytesEqual(oidBytes, OID_EXT_KEY_USAGE)) {
          const ekuSeq = readDerNode(der, valNode.contentOffset);
          if (ekuSeq && ekuSeq.tag === 0x30) {
            hasExtKeyUsage = true;
            let ekuCur = ekuSeq.contentOffset;
            const ekuEnd = ekuSeq.contentOffset + ekuSeq.length;
            while (ekuCur < ekuEnd) {
              const kpOid = readDerNode(der, ekuCur);
              if (!kpOid || kpOid.tag !== 0x06) break;
              const kpBytes = der.subarray(kpOid.contentOffset, kpOid.contentOffset + kpOid.length);
              if (bytesEqual(kpBytes, OID_KP_CLIENT_AUTH)) {
                hasClientAuthEku = true;
              }
              ekuCur += kpOid.totalLen;
            }
          }
        } else if (bytesEqual(oidBytes, OID_SUBJECT_ALT_NAME)) {
          const gnSeq = readDerNode(der, valNode.contentOffset);
          if (gnSeq && gnSeq.tag === 0x30) {
            let gnCursor = gnSeq.contentOffset;
            const gnEnd = gnSeq.contentOffset + gnSeq.length;
            while (gnCursor < gnEnd) {
              const gn = readDerNode(der, gnCursor);
              if (!gn) break;
              if (gn.tag === 0x86) {
                const uri = new TextDecoder().decode(
                  der.subarray(gn.contentOffset, gn.contentOffset + gn.length),
                );
                uriSans.push(uri);
              }
              gnCursor += gn.totalLen;
            }
          }
        }
      }
      extCursor += extItem.totalLen;
    }
  }

  return {
    tbsDer,
    sigAlgOid,
    sigBytes,
    issuerDer,
    subjectDer,
    notBeforeMs,
    notAfterMs,
    spkiDer,
    publicKeyKind,
    curveOidBytes,
    isCa,
    hasKeyUsage,
    hasDigitalSignature,
    hasKeyCertSign,
    hasExtKeyUsage,
    hasClientAuthEku,
    uriSans,
  };
}

function extractPemCertChain(pem: string): ParsedX509Cert[] {
  if (/-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/.test(pem)) {
    throw new Error('安全策略拦截：证书字段中检测到私钥块，请勿将私钥粘贴至证书区域');
  }
  const blocks = [
    ...pem.matchAll(/-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/g),
  ];
  if (blocks.length === 0) {
    throw new Error('客户端证书必须是有效的 PEM 编码 X.509 证书');
  }
  return blocks.map(b => parseSingleX509Der(decodeBase64ToBytes(b[1]!)));
}

export function assertReadonlyWorkloadClientCertPem(
  certPem: string,
  policy?: WorkloadIdentityPolicy,
): {
  spiffeUri: string;
  trustDomain: string;
  identityId: string;
  notBeforeIso: string;
  notAfterIso: string;
} {
  const certs = extractPemCertChain(certPem);
  const leaf = certs[0]!;
  const nowMs = policy?.nowMs ?? Date.now();

  if (leaf.isCa || leaf.hasKeyCertSign) {
    throw new Error('安全策略拦截：禁止上传 CA 根或中间证书作为客户端凭据');
  }

  // Allow 60 seconds of minor clock skew on notBefore; enforce hard expiry on notAfter
  if (nowMs + 60_000 < leaf.notBeforeMs) {
    throw new Error(
      `客户端证书尚未生效（生效时间 ${new Date(leaf.notBeforeMs).toISOString()}）`,
    );
  }
  if (nowMs >= leaf.notAfterMs) {
    throw new Error(
      `客户端证书已过期（到期时间 ${new Date(leaf.notAfterMs).toISOString()}），请签发新的专用 workload 证书`,
    );
  }

  if (!leaf.hasKeyUsage || !leaf.hasDigitalSignature) {
    throw new Error('安全策略拦截：客户端证书必须包含 KeyUsage 扩展且具备 digitalSignature 数字签名密钥用途');
  }
  if (!leaf.hasExtKeyUsage || !leaf.hasClientAuthEku) {
    throw new Error('安全策略拦截：客户端证书缺少 TLS clientAuth 客户端认证扩展用途（禁止上传服务端 TLS 证书）');
  }

  // Validate any bundled intermediate certificates in the chain
  for (let i = 1; i < certs.length; i++) {
    const parent = certs[i]!;
    const child = certs[i - 1]!;
    if (!parent.isCa) {
      throw new Error('证书链中的中间证书缺少 CA:TRUE 基本约束');
    }
    if (nowMs + 60_000 < parent.notBeforeMs || nowMs >= parent.notAfterMs) {
      throw new Error('证书链中的中间 CA 证书不在有效期内');
    }
    if (!bytesEqual(child.issuerDer, parent.subjectDer)) {
      throw new Error('客户端证书链 Subject/Issuer 顺序不连续');
    }
  }

  if (leaf.uriSans.length !== 1) {
    throw new Error('服务端 mTLS 连接器证书必须包含且仅包含 1 条 SPIFFE URI SAN');
  }
  const parsedSpiffe = leaf.uriSans[0]!.match(WORKLOAD_SPIFFE_RE);
  if (!parsedSpiffe) {
    throw new Error(`客户端证书 SPIFFE URI 格式无效：${leaf.uriSans[0]}`);
  }
  const [, trustDomain, role, identityId] = parsedSpiffe;
  if (role !== 'workload') {
    throw new Error(
      `安全策略拦截：服务端连接器仅允许配置最小权限 workload 只读证书（拒绝接收 ${role} 高权限身份私钥；特权写操作请由浏览器携带个人/管理员证书直连）`,
    );
  }

  const expectedDomain = policy?.expectedTrustDomain?.trim();
  if (expectedDomain && trustDomain !== expectedDomain) {
    throw new Error(
      `安全策略拦截：workload 证书信任域 "${trustDomain}" 与当前工作台实例信任域 "${expectedDomain}" 不匹配`,
    );
  }

  const expectedId = policy?.expectedIdentityId?.trim();
  if (policy?.requirePinnedIdentity && !expectedId) {
    throw new Error(
      '安全策略拦截：服务端尚未配置 LUYPAGE_WORKLOAD_IDENTITY_ID 专用只读工作负载身份绑定，禁止接纳未绑定的客户端证书',
    );
  }
  if (expectedId && identityId !== expectedId) {
    throw new Error(
      `安全策略拦截：workload 证书身份 "${identityId}" 不是当前 LuyPage 实例绑定的唯一专用身份 "${expectedId}"`,
    );
  }

  return {
    spiffeUri: leaf.uriSans[0]!,
    trustDomain: trustDomain!,
    identityId: identityId!,
    notBeforeIso: new Date(leaf.notBeforeMs).toISOString(),
    notAfterIso: new Date(leaf.notAfterMs).toISOString(),
  };
}

function derEcdsaSigToP1363(derSig: Uint8Array, coordLen: number): Uint8Array<ArrayBuffer> {
  const seq = readDerNode(derSig, 0);
  if (!seq || seq.tag !== 0x30) throw new Error('无效的 ECDSA DER 签名结构');
  const rNode = readDerNode(derSig, seq.contentOffset);
  if (!rNode || rNode.tag !== 0x02) throw new Error('无效的 ECDSA r 字段');
  const sNode = readDerNode(derSig, rNode.offset + rNode.totalLen);
  if (!sNode || sNode.tag !== 0x02) throw new Error('无效的 ECDSA s 字段');

  const toFixed = (node: DerNode): Uint8Array => {
    let slice = derSig.subarray(node.contentOffset, node.contentOffset + node.length);
    while (slice.length > 0 && slice[0] === 0) {
      slice = slice.subarray(1);
    }
    if (slice.length > coordLen) {
      throw new Error('ECDSA 签名整数长度超出曲线上限');
    }
    const fixed = new Uint8Array(coordLen);
    fixed.set(slice, coordLen - slice.length);
    return fixed;
  };

  return concatBytes(toFixed(rNode), toFixed(sNode));
}

async function verifyX509SignatureWebCrypto(
  child: ParsedX509Cert,
  issuer: ParsedX509Cert,
): Promise<boolean> {
  if (!bytesEqual(child.issuerDer, issuer.subjectDer)) {
    return false;
  }

  if (bytesEqual(child.sigAlgOid, OID_ECDSA_WITH_SHA256) || bytesEqual(child.sigAlgOid, OID_ECDSA_WITH_SHA384)) {
    if (issuer.publicKeyKind !== 'ec-p256' && issuer.publicKeyKind !== 'ec-p384') return false;
    const namedCurve = issuer.publicKeyKind === 'ec-p256' ? 'P-256' : 'P-384';
    const hash = bytesEqual(child.sigAlgOid, OID_ECDSA_WITH_SHA256) ? 'SHA-256' : 'SHA-384';
    const coordLen = issuer.publicKeyKind === 'ec-p256' ? 32 : 48;
    const pubKey = await crypto.subtle.importKey(
      'spki',
      issuer.spkiDer,
      { name: 'ECDSA', namedCurve },
      false,
      ['verify'],
    );
    const p1363 = derEcdsaSigToP1363(child.sigBytes, coordLen);
    return crypto.subtle.verify({ name: 'ECDSA', hash }, pubKey, p1363, child.tbsDer);
  }

  if (bytesEqual(child.sigAlgOid, OID_ED25519)) {
    if (issuer.publicKeyKind !== 'ed25519') return false;
    const pubKey = await crypto.subtle.importKey(
      'spki',
      issuer.spkiDer,
      { name: 'Ed25519' },
      false,
      ['verify'],
    );
    return crypto.subtle.verify({ name: 'Ed25519' }, pubKey, child.sigBytes, child.tbsDer);
  }

  if (bytesEqual(child.sigAlgOid, OID_SHA256_WITH_RSA) || bytesEqual(child.sigAlgOid, OID_SHA384_WITH_RSA)) {
    if (issuer.publicKeyKind !== 'rsa') return false;
    const hash = bytesEqual(child.sigAlgOid, OID_SHA256_WITH_RSA) ? 'SHA-256' : 'SHA-384';
    const pubKey = await crypto.subtle.importKey(
      'spki',
      issuer.spkiDer,
      { name: 'RSASSA-PKCS1-v1_5', hash },
      false,
      ['verify'],
    );
    return crypto.subtle.verify(
      { name: 'RSASSA-PKCS1-v1_5' },
      pubKey,
      child.sigBytes,
      child.tbsDer,
    );
  }

  return false;
}

function parsePrivateKeyToPkcs8Der(
  keyPem: string,
  leaf: ParsedX509Cert,
): Uint8Array<ArrayBuffer> {
  if (/-----BEGIN ENCRYPTED PRIVATE KEY-----/.test(keyPem)) {
    throw new Error('不支持带口令加密的私钥，请提供无口令 PKCS#8 PEM 私钥');
  }
  const pkcs8Matches = [
    ...keyPem.matchAll(/-----BEGIN PRIVATE KEY-----([\s\S]+?)-----END PRIVATE KEY-----/g),
  ];
  const ecSec1Matches = [
    ...keyPem.matchAll(/-----BEGIN EC PRIVATE KEY-----([\s\S]+?)-----END EC PRIVATE KEY-----/g),
  ];
  if (pkcs8Matches.length + ecSec1Matches.length !== 1) {
    throw new Error('客户端私钥必须是单个有效的 PEM 私钥（BEGIN PRIVATE KEY 或 BEGIN EC PRIVATE KEY）');
  }
  if (pkcs8Matches.length === 1) {
    return decodeBase64ToBytes(pkcs8Matches[0]![1]!);
  }

  // Convert RFC 5915 SEC1 ECPrivateKey into PKCS#8 PrivateKeyInfo (stripping optional [0] namedCurve inside inner ECPrivateKey for BoringSSL/WebCrypto compatibility)
  if (!leaf.curveOidBytes) {
    throw new Error('客户端证书公钥不是 EC 类型，与 EC 私钥不匹配');
  }
  const sec1Der = decodeBase64ToBytes(ecSec1Matches[0]![1]!);
  const seq = readDerNode(sec1Der, 0);
  if (!seq || seq.tag !== 0x30) throw new Error('无效的 SEC1 EC 私钥格式');

  const keptChildren: Uint8Array[] = [];
  let cur = seq.contentOffset;
  const end = seq.contentOffset + seq.length;
  while (cur < end) {
    const child = readDerNode(sec1Der, cur);
    if (!child) throw new Error('SEC1 EC 私钥内部结构损坏');
    // Omit [0] parameters inside inner ECPrivateKey because PKCS#8 AlgorithmIdentifier carries it
    if (child.tag !== 0xa0) {
      keptChildren.push(sec1Der.subarray(child.offset, child.offset + child.totalLen));
    }
    cur += child.totalLen;
  }
  const strippedSec1 = wrapDerTlv(0x30, concatBytes(...keptChildren));
  const algId = wrapDerTlv(
    0x30,
    concatBytes(
      wrapDerTlv(0x06, new Uint8Array(OID_EC_PUBLIC_KEY)),
      wrapDerTlv(0x06, leaf.curveOidBytes),
    ),
  );
  const version0 = new Uint8Array([0x02, 0x01, 0x00]);
  return concatBytes(
    wrapDerTlv(0x30, concatBytes(version0, algId, wrapDerTlv(0x04, strippedSec1))),
  );
}

/**
 * Full end-to-end cryptographic verification of a workload client certificate & private key pair:
 * 1. Enforces completeness (never partial cert-only or key-only), role='workload', validity dates, digitalSignature + clientAuth EKU, and pinned trustDomain / identityId.
 * 2. Cryptographically verifies that `clientKeyPem` signs a challenge verified by `clientCertPem`'s SubjectPublicKeyInfo.
 * 3. Verifies internal intermediate signatures in `clientCertPem`, and when `policy.identityCaPem` is provided, verifies the chain anchors to a valid trusted Identity CA.
 */
export async function verifyWorkloadClientCredentials(
  creds: Pick<ServiceCredentialsInput, 'clientCertPem' | 'clientKeyPem' | 'caCertPem'>,
  policy?: WorkloadIdentityPolicy,
): Promise<{
  spiffeUri: string;
  trustDomain: string;
  identityId: string;
  notBeforeIso: string;
  notAfterIso: string;
}> {
  const certPem = creds.clientCertPem?.trim() ?? '';
  const keyPem = creds.clientKeyPem?.trim() ?? '';
  if (!certPem || !keyPem) {
    throw new Error('客户端证书与客户端私钥必须成对完整提供，禁止只提交其中一项');
  }

  const identity = assertReadonlyWorkloadClientCertPem(certPem, policy);
  const certs = extractPemCertChain(certPem);
  const leaf = certs[0]!;
  const pkcs8Der = parsePrivateKeyToPkcs8Der(keyPem, leaf);

  // 1. Live sign/verify proof that private key matches leaf certificate public key
  const challenge = new Uint8Array(32);
  crypto.getRandomValues(challenge);
  try {
    let matched = false;
    if (leaf.publicKeyKind === 'ec-p256' || leaf.publicKeyKind === 'ec-p384') {
      const namedCurve = leaf.publicKeyKind === 'ec-p256' ? 'P-256' : 'P-384';
      const hash = leaf.publicKeyKind === 'ec-p256' ? 'SHA-256' : 'SHA-384';
      const [pubKey, privKey] = await Promise.all([
        crypto.subtle.importKey('spki', leaf.spkiDer, { name: 'ECDSA', namedCurve }, false, ['verify']),
        crypto.subtle.importKey('pkcs8', pkcs8Der, { name: 'ECDSA', namedCurve }, false, ['sign']),
      ]);
      const sig = await crypto.subtle.sign({ name: 'ECDSA', hash }, privKey, challenge);
      matched = await crypto.subtle.verify({ name: 'ECDSA', hash }, pubKey, sig, challenge);
    } else if (leaf.publicKeyKind === 'ed25519') {
      const [pubKey, privKey] = await Promise.all([
        crypto.subtle.importKey('spki', leaf.spkiDer, { name: 'Ed25519' }, false, ['verify']),
        crypto.subtle.importKey('pkcs8', pkcs8Der, { name: 'Ed25519' }, false, ['sign']),
      ]);
      const sig = await crypto.subtle.sign({ name: 'Ed25519' }, privKey, challenge);
      matched = await crypto.subtle.verify({ name: 'Ed25519' }, pubKey, sig, challenge);
    } else {
      const [pubKey, privKey] = await Promise.all([
        crypto.subtle.importKey(
          'spki',
          leaf.spkiDer,
          { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
          false,
          ['verify'],
        ),
        crypto.subtle.importKey(
          'pkcs8',
          pkcs8Der,
          { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
          false,
          ['sign'],
        ),
      ]);
      const sig = await crypto.subtle.sign({ name: 'RSASSA-PKCS1-v1_5' }, privKey, challenge);
      matched = await crypto.subtle.verify({ name: 'RSASSA-PKCS1-v1_5' }, pubKey, sig, challenge);
    }
    if (!matched) {
      throw new Error('MISMATCH');
    }
  } catch {
    throw new Error('安全策略拦截：客户端证书与客户端私钥不匹配（公私钥配对签名校验未通过）');
  }

  // 2. Cryptographically verify every bundled intermediate link
  for (let i = 1; i < certs.length; i++) {
    const ok = await verifyX509SignatureWebCrypto(certs[i - 1]!, certs[i]!);
    if (!ok) {
      throw new Error('安全策略拦截：客户端证书链中间签名校验失败');
    }
  }

  // 3. Cryptographically verify chain anchor against deployment Identity CA bundle when configured
  if (policy?.identityCaPem?.trim()) {
    const anchors = extractPemCertChain(policy.identityCaPem);
    const nowMs = policy.nowMs ?? Date.now();
    const validAnchors = anchors.filter(a => nowMs + 60_000 >= a.notBeforeMs && nowMs < a.notAfterMs);
    if (validAnchors.length === 0) {
      throw new Error('服务端配置的 LuyCA Identity CA 信任锚已过期或无效');
    }

    // Either leaf or the highest intermediate in `certs` must be directly signed by a trusted anchor,
    // or chain through intermediates inside `identityCaPem` up to a trusted anchor.
    const pool = [...certs.slice(1), ...validAnchors];
    let current = leaf;
    let anchored = false;
    for (let depth = 0; depth < 6; depth++) {
      for (const anchor of validAnchors) {
        if (await verifyX509SignatureWebCrypto(current, anchor)) {
          anchored = true;
          break;
        }
      }
      if (anchored) break;
      let nextIssuer: ParsedX509Cert | null = null;
      for (const candidate of pool) {
        if (candidate !== current && (await verifyX509SignatureWebCrypto(current, candidate))) {
          nextIssuer = candidate;
          break;
        }
      }
      if (!nextIssuer) break;
      current = nextIssuer;
    }

    if (!anchored) {
      throw new Error('安全策略拦截：客户端证书未通过当前实例受信任的 LuyCA Identity CA 证书链签名校验');
    }
  }

  return identity;
}

// ---------------------------------------------------------------------------
// Validation Schemas
// ---------------------------------------------------------------------------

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
  githubInbox: z.boolean().optional(),
  monitorCi: z.boolean().optional(),
  cloudflareAccountId: z.string().trim().regex(/^[a-f0-9]{32}$/i, '请输入 32 位账户 ID').optional(),
  freeQuotaAlerts: z.boolean().optional(),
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

export const saveServiceConnectionSchema = z
  .strictObject({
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
  })
  .superRefine((val, ctx) => {
    try {
      assertSafeConnectorUrl(val.baseUrl, val.provider);
    } catch (err) {
      ctx.addIssue({
        code: 'custom',
        path: ['baseUrl'],
        message: err instanceof Error ? err.message : '连接器地址不符合安全策略',
      });
    }

    const hasCert = Boolean(val.credentials?.clientCertPem?.trim());
    const hasKey = Boolean(val.credentials?.clientKeyPem?.trim());

    if (hasCert !== hasKey) {
      ctx.addIssue({
        code: 'custom',
        path: ['credentials', hasCert ? 'clientKeyPem' : 'clientCertPem'],
        message: '客户端证书与客户端私钥必须成对同时提供，禁止提交不完整的单边凭据',
      });
    }

    if (val.authMode !== 'mtls_cert' && (hasCert || hasKey)) {
      ctx.addIssue({
        code: 'custom',
        path: ['credentials', 'clientCertPem'],
        message: '当前认证模式不允许上传客户端证书或私钥 PEM',
      });
    }

    if (hasCert) {
      try {
        assertReadonlyWorkloadClientCertPem(val.credentials!.clientCertPem!);
      } catch (err) {
        ctx.addIssue({
          code: 'custom',
          path: ['credentials', 'clientCertPem'],
          message: err instanceof Error ? err.message : '客户端证书校验未通过',
        });
      }
    }
  });

export type SaveServiceConnectionInput = z.infer<typeof saveServiceConnectionSchema>;

// Direct Browser Action Payload Schemas (used by browser direct mTLS & tests; optional operationId never causes 422)
export const luycaSignSshUserSchema = z.strictObject({
  operationId: operationIdSchema.optional(),
  publicKey: textSchema(2_048, true, 16),
  principals: z.array(textSchema(64, true, 1)).min(1).max(16),
  ttlHours: z.number().int().min(1).max(24).default(12),
  allowAgentForwarding: z.boolean().default(false),
  allowPortForwarding: z.boolean().default(false),
});
export type LuycaSignSshUserInput = z.infer<typeof luycaSignSshUserSchema>;

export const luycaIssueCertSchema = z.strictObject({
  operationId: operationIdSchema.optional(),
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
  operationId: operationIdSchema.optional(),
  role: z.enum(['personal', 'device', 'workload', 'admin']),
  name: textSchema(64, true, 1),
  description: textSchema(200, true).default(''),
  parentId: textSchema(64, true).default(''),
  ttlDays: z.number().int().min(1).max(3650).optional(),
});
export type LuycaCreateIdentityInput = z.infer<typeof luycaCreateIdentitySchema>;

export const luycaCreateEnrollTokenSchema = z.strictObject({
  operationId: operationIdSchema.optional(),
  ttlMinutes: z.number().int().min(5).max(10_080).default(30),
});

export const luycaRevokeIdentitySchema = z.strictObject({
  operationId: operationIdSchema.optional(),
  reason: textSchema(200, true).default('从 LuyPage 工作台触发注销'),
});

export const nekopsInspectNodeSchema = z.strictObject({
  operationId: operationIdSchema.optional(),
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
  operationId: operationIdSchema.optional(),
  expiresAt: z.number().int().positive(),
});

export const metapiActionPayloadSchema = z.strictObject({
  operationId: operationIdSchema.optional(),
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
