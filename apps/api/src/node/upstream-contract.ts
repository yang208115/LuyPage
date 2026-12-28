import type { ParsedSpiffeIdentity } from './luyca-guard';

export interface UpstreamCorsDecision {
  allowed: boolean;
  isPreflight: boolean;
  status?: number;
  headers: Record<string, string>;
}

/**
 * Evaluates cross-origin Browser Direct mTLS preflight and actual requests for LuyCA / NekOps.
 *
 * Per Fetch & CORS specification (MDN):
 * - `OPTIONS` preflight requests MUST be handled before mTLS client-certificate role checks because
 *   browsers are not guaranteed to attach client certificates on `OPTIONS` preflight requests.
 * - `Access-Control-Allow-Credentials: true` requires echoing the exact approved `Origin` (never `*`)
 *   and emitting `Vary: Origin`.
 */
export function evaluateUpstreamDirectCors(params: {
  method: string;
  originHeader?: string;
  approvedOrigins: readonly string[];
}): UpstreamCorsDecision {
  const origin = params.originHeader?.trim();
  if (!origin) {
    return {
      allowed: true,
      isPreflight: false,
      headers: { Vary: 'Origin' },
    };
  }

  const isApproved = params.approvedOrigins.includes(origin);
  if (!isApproved) {
    return {
      allowed: false,
      isPreflight: params.method.toUpperCase() === 'OPTIONS',
      status: 403,
      headers: { Vary: 'Origin' },
    };
  }

  const corsHeaders: Record<string, string> = {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET, POST, PATCH, OPTIONS',
    'Access-Control-Allow-Headers': 'Accept, Content-Type, X-LuyCA-Request',
    'Access-Control-Max-Age': '600',
    Vary: 'Origin',
  };

  if (params.method.toUpperCase() === 'OPTIONS') {
    return {
      allowed: true,
      isPreflight: true,
      status: 204,
      headers: corsHeaders,
    };
  }

  return {
    allowed: true,
    isPreflight: false,
    headers: corsHeaders,
  };
}

const LUYCA_READONLY_WORKLOAD_PATHS: ReadonlySet<string> = new Set([
  '/api/v1/public/trust',
  '/api/v1/admin/overview',
  '/api/v1/admin/identities',
  '/api/v1/admin/certificates',
  '/api/v1/admin/templates',
]);

const NEKOPS_READONLY_WORKLOAD_PATHS: ReadonlySet<string> = new Set([
  '/api/v1/overview',
  '/api/v1/nodes',
  '/api/v1/monitors',
  '/api/v1/assets',
]);

export interface UpstreamAccessDecision {
  allowed: boolean;
  status: 200 | 401 | 403;
  reason: string;
  auditActor?: {
    spiffeUri: string;
    role: string;
    identityId: string;
    serialHex: string;
  };
}

/**
 * Reference least-privilege authorization matrix for LuyCA upstream endpoints:
 * - Pinned LuyPage `workload` identity: ONLY `GET` readonly summary paths (`overview`, `identities`, `certificates`, `templates`, `public/trust`); zero write or secret export access.
 * - Any other `workload` or `device` identity: denied all admin reads & writes (403).
 * - `personal` identity: allowed self-service `POST /api/v1/ssh/sign-user` & public trust; denied admin control plane (403).
 * - `admin` identity: allowed full read & direct browser privileged operations, audited with real human SPIFFE URI & certificate serial.
 */
export function authorizeLuycaUpstreamAccess(params: {
  method: string;
  pathname: string;
  peer: ParsedSpiffeIdentity | null;
  certSerialHex?: string;
  expectedTrustDomain: string;
  pinnedLuyPageWorkloadId: string;
}): UpstreamAccessDecision {
  const upper = params.method.toUpperCase();
  if (upper === 'GET' && params.pathname.startsWith('/api/v1/public/')) {
    return { allowed: true, status: 200, reason: 'PUBLIC_ENDPOINT' };
  }

  if (!params.peer) {
    return { allowed: false, status: 401, reason: 'CLIENT_CERT_REQUIRED' };
  }
  if (params.peer.trustDomain !== params.expectedTrustDomain) {
    return { allowed: false, status: 403, reason: 'TRUST_DOMAIN_MISMATCH' };
  }

  const auditActor = {
    spiffeUri: params.peer.rawUri,
    role: params.peer.role,
    identityId: params.peer.id,
    serialHex: (params.certSerialHex ?? '').toLowerCase(),
  };

  if (upper === 'POST' && params.pathname === '/api/v1/ssh/sign-user') {
    if (params.peer.role === 'admin' || params.peer.role === 'personal') {
      return { allowed: true, status: 200, reason: 'SELF_SERVICE_SSH_ALLOWED', auditActor };
    }
    return { allowed: false, status: 403, reason: 'WORKLOAD_CANNOT_SIGN_SSH' };
  }

  if (params.peer.role === 'admin') {
    return { allowed: true, status: 200, reason: 'ADMIN_MTLS_ALLOWED', auditActor };
  }

  if (
    params.peer.role === 'workload' &&
    params.peer.id === params.pinnedLuyPageWorkloadId &&
    upper === 'GET' &&
    LUYCA_READONLY_WORKLOAD_PATHS.has(params.pathname)
  ) {
    return { allowed: true, status: 200, reason: 'PINNED_WORKLOAD_READONLY_ALLOWED', auditActor };
  }

  return { allowed: false, status: 403, reason: 'PRIVILEGE_DENIED' };
}

/**
 * Reference least-privilege authorization matrix for NekOps upstream endpoints:
 * - Pinned LuyPage `workload` identity: ONLY `GET` readonly summary paths (`/api/v1/overview`, `/api/v1/nodes`, `/api/v1/monitors`, `/api/v1/assets`); denied `inspect`, `shell`, `assets` mutations, `tokens`, `wecom`.
 * - Any other `workload` / `personal` identity: denied management reads & mutations (403).
 * - `admin` identity: allowed full read & direct browser privileged operations (`inspect`, `renew`), audited with real human SPIFFE URI & certificate serial.
 */
export function authorizeNekopsUpstreamAccess(params: {
  method: string;
  pathname: string;
  peer: ParsedSpiffeIdentity | null;
  certSerialHex?: string;
  expectedTrustDomain: string;
  pinnedLuyPageWorkloadId: string;
}): UpstreamAccessDecision {
  const upper = params.method.toUpperCase();
  if (!params.peer) {
    return { allowed: false, status: 401, reason: 'CLIENT_CERT_REQUIRED' };
  }
  if (params.peer.trustDomain !== params.expectedTrustDomain) {
    return { allowed: false, status: 403, reason: 'TRUST_DOMAIN_MISMATCH' };
  }

  const auditActor = {
    spiffeUri: params.peer.rawUri,
    role: params.peer.role,
    identityId: params.peer.id,
    serialHex: (params.certSerialHex ?? '').toLowerCase(),
  };

  if (params.peer.role === 'admin') {
    return { allowed: true, status: 200, reason: 'ADMIN_MTLS_ALLOWED', auditActor };
  }

  if (
    params.peer.role === 'workload' &&
    params.peer.id === params.pinnedLuyPageWorkloadId &&
    upper === 'GET' &&
    NEKOPS_READONLY_WORKLOAD_PATHS.has(params.pathname)
  ) {
    return { allowed: true, status: 200, reason: 'PINNED_WORKLOAD_READONLY_ALLOWED', auditActor };
  }

  return { allowed: false, status: 403, reason: 'PRIVILEGE_DENIED' };
}
