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

export const PUBLIC_ONLY_PROVIDERS: ReadonlySet<ServiceProvider> = new Set([
  'github',
  'cloudflare',
]);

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
// Network Target, IP Range (IPv4 / IPv6 / Mapped / NAT64) & Workload Cert Guards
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
  // Any IPv6 zone index (%eth0) indicates link-local addressing -> treat as fe80:: link-local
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
  // 0.0.0.0/8 (unspecified), 169.254.0.0/16 (link-local & cloud IMDS), 100.100.100.200 (Alibaba IMDS), 224.0.0.0/3 (multicast/reserved)
  if (
    first === 0 ||
    (first === 169 && second === 254) ||
    v4 === ((100 << 24) | (100 << 16) | (100 << 8) | 200) >>> 0 ||
    first >= 224
  ) {
    return 'blocked';
  }
  // 127.0.0.0/8, 10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, 100.64.0.0/10 (Tailscale/CGNAT), 198.18.0.0/15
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

  // ::/128 unspecified
  if (isAllZeroPrefix && words[5] === 0 && words[6] === 0 && words[7] === 0) {
    return 'blocked';
  }
  // ::1/128 loopback
  if (isAllZeroPrefix && words[5] === 0 && words[6] === 0 && words[7] === 1) {
    return 'private';
  }
  // IPv4-mapped ::ffff:0:0/96 or IPv4-compatible ::/96
  if (isAllZeroPrefix && (words[5] === 0xffff || words[5] === 0)) {
    const v4 = (((words[6]! << 16) | words[7]!) >>> 0);
    return classifyIpv4(v4);
  }
  // NAT64 well-known prefix 64:ff9b::/96
  if (
    words[0] === 0x0064 &&
    words[1] === 0xff9b &&
    words[2] === 0 &&
    words[3] === 0 &&
    words[4] === 0 &&
    words[5] === 0
  ) {
    const v4 = (((words[6]! << 16) | words[7]!) >>> 0);
    return classifyIpv4(v4);
  }
  // 6to4 2002::/16 embeds IPv4 in words[1..2]
  if (words[0] === 0x2002) {
    const v4 = (((words[1]! << 16) | words[2]!) >>> 0);
    const embeddedClass = classifyIpv4(v4);
    if (embeddedClass !== 'public') return embeddedClass;
  }
  // fe80::/10 link-local (fe80..febf)
  if ((words[0]! & 0xffc0) === 0xfe80) {
    return 'blocked';
  }
  // AWS EC2 IPv6 IMDS fd00:ec2::254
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
  // ff00::/8 multicast
  if ((words[0]! & 0xff00) === 0xff00) {
    return 'blocked';
  }
  // fc00::/7 Unique Local Address (fc00..fdff)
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

export function assertSafeResolvedIp(ip: string, provider?: ServiceProvider): void {
  const cls = classifyIpLiteral(ip);
  if (cls === 'blocked' || cls === 'domain') {
    throw new Error('安全策略拦截：禁止连接云厂商链路本地元数据、多播或未指定地址');
  }
  if (cls === 'private' && provider && PUBLIC_ONLY_PROVIDERS.has(provider)) {
    throw new Error(`安全策略拦截：${provider} 连接器仅允许访问受信任的公网 HTTPS 端点`);
  }
}

export function isPrivateOrLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower.endsWith('.internal')) {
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
    if (host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.internal')) {
      throw new Error(`安全策略拦截：${provider} 连接器不允许指向本地或内网域名`);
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
// Pure ASN.1 DER X.509 Client Certificate SPIFFE Role Inspector (Workers + Node)
// ---------------------------------------------------------------------------

interface DerNode {
  tag: number;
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
    headerLen,
    length,
    contentOffset: offset + headerLen,
    totalLen: headerLen + length,
  };
}

function bytesEqual(a: Uint8Array, b: readonly number[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

const OID_BASIC_CONSTRAINTS = [0x55, 0x1d, 0x13] as const;
const OID_SUBJECT_ALT_NAME = [0x55, 0x1d, 0x11] as const;
const WORKLOAD_SPIFFE_RE =
  /^spiffe:\/\/([a-z0-9.-]+)\/(workload|admin|personal|device)\/(id_[0-9abcdefghjkmnpqrstvwxyz]{26})$/;

export function assertReadonlyWorkloadClientCertPem(certPem: string): {
  spiffeUri: string;
  trustDomain: string;
  identityId: string;
} {
  const match = certPem.match(
    /-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/,
  );
  if (!match || !match[1]) {
    throw new Error('客户端证书必须是有效的 PEM 编码 X.509 证书');
  }
  const cleanB64 = match[1].replace(/\s+/g, '');
  let binary: string;
  try {
    binary = atob(cleanB64);
  } catch {
    throw new Error('客户端证书 Base64 编码损坏');
  }
  const der = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) der[i] = binary.charCodeAt(i);

  const certSeq = readDerNode(der, 0);
  if (!certSeq || certSeq.tag !== 0x30) throw new Error('无效的 X.509 证书结构');
  const tbsSeq = readDerNode(der, certSeq.contentOffset);
  if (!tbsSeq || tbsSeq.tag !== 0x30) throw new Error('无效的 X.509 TBSCertificate 结构');

  // Walk TBSCertificate children to find explicit [3] Extensions (tag 0xa3)
  let cursor = tbsSeq.contentOffset;
  const tbsEnd = tbsSeq.contentOffset + tbsSeq.length;
  let extContainer: DerNode | null = null;
  while (cursor < tbsEnd) {
    const node = readDerNode(der, cursor);
    if (!node) throw new Error('X.509 字段解析失败');
    if (node.tag === 0xa3) {
      extContainer = node;
      break;
    }
    cursor += node.totalLen;
  }
  if (!extContainer) {
    throw new Error('客户端证书缺少 X.509 v3 扩展与 SPIFFE URI SAN');
  }

  const extSeq = readDerNode(der, extContainer.contentOffset);
  if (!extSeq || extSeq.tag !== 0x30) throw new Error('X.509 扩展列表格式无效');

  const uriSans: string[] = [];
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

    // Optional BOOLEAN critical (tag 0x01)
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
            throw new Error('安全策略拦截：禁止上传 CA 根或中间证书作为客户端凭据');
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
            // [6] IMPLICIT IA5String = uniformResourceIdentifier (0x86)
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

  if (uriSans.length !== 1) {
    throw new Error('服务端 mTLS 连接器证书必须包含且仅包含 1 条 SPIFFE URI SAN');
  }
  const parsedSpiffe = uriSans[0]!.match(WORKLOAD_SPIFFE_RE);
  if (!parsedSpiffe) {
    throw new Error(`客户端证书 SPIFFE URI 格式无效：${uriSans[0]}`);
  }
  const [, trustDomain, role, identityId] = parsedSpiffe;
  if (role !== 'workload') {
    throw new Error(
      `安全策略拦截：服务端连接器仅允许配置最小权限 workload 只读证书（拒绝接收 ${role} 高权限身份私钥；特权写操作请由浏览器携带个人/管理员证书直连）`,
    );
  }
  return {
    spiffeUri: uriSans[0]!,
    trustDomain: trustDomain!,
    identityId: identityId!,
  };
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
    if (val.credentials?.clientCertPem?.trim()) {
      try {
        assertReadonlyWorkloadClientCertPem(val.credentials.clientCertPem);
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
