import { timingSafeEqual } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { PeerCertificate, TLSSocket } from 'node:tls';
import type { Hono, MiddlewareHandler } from 'hono';
import { createMiddleware } from 'hono/factory';
import { AppError, type WorkloadIdentityPolicy } from '@luypage/contracts';
import type { ConnectorTransport } from '@luypage/persistence';
import type { AppEnv } from '../context';
import {
  type IdentityRole,
  LuycaVerificationError,
  type RevocationGuard,
} from './luyca-guard';
import { nodeHttpsConnectorTransport } from './mtls-transport';
import { ensureSingleOwner } from './sqlite-d1';

const MAX_REVOCATION_WEBHOOK_BYTES = 512 * 1024; // 512 KiB streaming cap before JSON/Ed25519 verify

export interface NodeAuthOptions {
  mode: 'mtls' | 'local';
  ownerDisplayName?: string;
  allowedRoles?: IdentityRole[];
  luycaGuard?: RevocationGuard;
  webhookToken?: string;
  masterKey?: string;
  previousMasterKey?: string;
  connectorTransport?: ConnectorTransport;
  workloadPolicy?: WorkloadIdentityPolicy;
}

function verifyBearerSecret(authHeader: string | undefined, expectedToken: string): boolean {
  const match = authHeader?.trim().match(/^Bearer\s+(.+)$/i);
  const candidate = match?.[1]?.trim();
  if (!candidate) return false;
  const a = Buffer.from(candidate, 'utf8');
  const b = Buffer.from(expectedToken, 'utf8');
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

async function readBoundedText(rawReq: Request, maxBytes: number): Promise<string> {
  const declaredLen = rawReq.headers.get('content-length');
  if (declaredLen !== null) {
    const parsedLen = Number(declaredLen);
    if (!Number.isFinite(parsedLen) || parsedLen > maxBytes) {
      throw new AppError('PAYLOAD_TOO_LARGE', '吊销快照推送体积超过安全上限。', 413);
    }
  }
  if (!rawReq.body) return '';
  const reader = rawReq.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => undefined);
        throw new AppError('PAYLOAD_TOO_LARGE', '吊销快照推送体积超过安全上限。', 413);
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

function checkAuthorizedTlsSocket(incoming: IncomingMessage | undefined): {
  authorized: boolean;
  peerCert?: PeerCertificate;
  authError?: string;
} {
  const socket = incoming?.socket as Partial<TLSSocket> | undefined;
  if (!socket || socket.encrypted !== true) {
    return { authorized: false, authError: 'NOT_TLS_SOCKET' };
  }

  if (socket.authorized === true) {
    const peerCert =
      typeof socket.getPeerCertificate === 'function' ? socket.getPeerCertificate(false) : undefined;
    if (peerCert && Buffer.isBuffer(peerCert.raw) && peerCert.raw.length > 0) {
      return { authorized: true, peerCert };
    }
    return { authorized: false, authError: 'NO_CLIENT_CERT' };
  }

  const rawError: unknown = socket.authorizationError;
  const authError =
    rawError instanceof Error
      ? rawError.message
      : typeof rawError === 'string' && rawError.length > 0
        ? rawError
        : 'NO_CLIENT_CERT';

  return { authorized: false, authError };
}

function isPublicNodeEndpoint(method: string, pathname: string): boolean {
  const upper = method.toUpperCase();
  if (upper === 'GET' && pathname === '/api/health') return true;
  if ((upper === 'GET' || upper === 'POST') && pathname === '/api/luyca/revocations') return true;
  return false;
}

export function registerNodePublicRoutes(
  app: Hono<AppEnv>,
  options: Pick<NodeAuthOptions, 'mode' | 'luycaGuard' | 'webhookToken'>,
): void {
  app.get('/api/health', c => {
    const status = options.luycaGuard?.getStatus();
    return c.json({
      ok: options.mode === 'local' ? true : Boolean(status?.ready),
      authMode: options.mode,
      revocationReady: options.mode === 'local' ? true : Boolean(status?.ready),
      revocationVersion: status?.memoryVersion ?? null,
      persistedVersion: status?.persistedVersion ?? null,
      revocationStale: status?.stale ?? false,
      snapshotAgeSec: status?.snapshotAgeSec ?? null,
    });
  });

  app.get('/api/luyca/revocations', c => {
    if (!options.luycaGuard) {
      return c.json({ enabled: false, ready: false, version: null, issuedAt: null });
    }
    const status = options.luycaGuard.getStatus();
    return c.json({
      enabled: true,
      ready: status.ready,
      version: status.memoryVersion ?? 0,
      persistedVersion: status.persistedVersion,
      issuedAt: status.issuedAt,
      stale: status.stale,
      snapshotAgeSec: status.snapshotAgeSec,
      retiredIdentitiesCount: status.retiredIdentitiesCount,
      revokedSerialsCount: status.revokedSerialsCount,
    });
  });

  app.post('/api/luyca/revocations', async c => {
    if (!options.luycaGuard) {
      throw new AppError('LUYCA_NOT_CONFIGURED', '未配置 LuyCA 吊销签名校验器。', 503);
    }
    if (!options.webhookToken?.trim()) {
      throw new AppError('WEBHOOK_DISABLED', '服务端未配置 LUYCA_WEBHOOK_TOKEN，已拒绝公开推送。', 403);
    }
    if (!verifyBearerSecret(c.req.header('Authorization'), options.webhookToken.trim())) {
      throw new AppError('UNAUTHENTICATED', 'Webhook 凭据无效。', 401);
    }
    const rawBody = await readBoundedText(c.req.raw, MAX_REVOCATION_WEBHOOK_BYTES);
    try {
      const snap = await options.luycaGuard.ingestEnvelope(rawBody);
      return c.json({
        accepted: true,
        version: snap.version,
        persistedVersion: options.luycaGuard.getPersistedVersion(),
        issuedAt: snap.issuedAt,
      });
    } catch (err) {
      if (err instanceof LuycaVerificationError) {
        const status = err.code === 'ROLLBACK_DETECTED' ? 409 : 422;
        throw new AppError(err.code, err.message, status);
      }
      throw err;
    }
  });
}

export function createNodeAuthMiddleware(
  getDb: () => D1Database,
  getAppOrigin: () => string,
  options: NodeAuthOptions,
): MiddlewareHandler<AppEnv> {
  const displayName = options.ownerDisplayName?.trim() || '运阳';
  const allowedRoles = options.allowedRoles ?? ['admin', 'personal'];

  return createMiddleware<AppEnv>(async (c, next) => {
    // Populate Node bindings onto Hono c.env so all existing route handlers work unchanged
    const rawEnv = (c.env ?? {}) as unknown as Record<string, unknown>;
    const incoming = rawEnv.incoming as IncomingMessage | undefined;
    rawEnv.DB = getDb();
    rawEnv.APP_ORIGIN = getAppOrigin();
    c.set('connectorTransport', options.connectorTransport ?? nodeHttpsConnectorTransport);
    if (options.workloadPolicy) {
      c.set('workloadPolicy', options.workloadPolicy);
    }
    if (options.masterKey) {
      c.set('masterKey', options.masterKey);
    }
    if (options.previousMasterKey) {
      c.set('previousMasterKey', options.previousMasterKey);
    }

    if (isPublicNodeEndpoint(c.req.method, c.req.path)) {
      return;
    }

    if (options.mode === 'local') {
      const host = new URL(c.req.url).hostname;
      if (!['127.0.0.1', 'localhost', '[::1]'].includes(host)) {
        throw new AppError('LOCAL_ONLY', '本地无证书模式仅允许回环地址访问。', 403);
      }
      const ownerId = await ensureSingleOwner(getDb(), displayName);
      c.set('ownerId', ownerId);
      c.set('displayName', displayName);
      c.set('isLocal', true);
      c.set('authMode', 'local');
      await next();
      return;
    }

    const tlsCheck = checkAuthorizedTlsSocket(incoming);
    if (!tlsCheck.authorized || !tlsCheck.peerCert) {
      throw new AppError(
        'CLIENT_CERT_REQUIRED',
        '请提供受信任的 LuyCA mTLS 客户端身份证书访问工作台。',
        403,
        { reason: tlsCheck.authError },
      );
    }

    if (!options.luycaGuard) {
      throw new AppError('AUTH_NOT_CONFIGURED', '服务端尚未完成 LuyCA 身份守卫配置。', 503);
    }

    try {
      const identity = options.luycaGuard.authorizePeer(tlsCheck.peerCert, { allowedRoles });
      const ownerId = await ensureSingleOwner(getDb(), displayName);
      c.set('ownerId', ownerId);
      c.set('displayName', displayName);
      c.set('isLocal', false);
      c.set('authMode', 'mtls');
      c.set('spiffeId', identity.rawUri);
      c.set('role', identity.role);
      // LuyCA copies the identity name into the CN at issuance. It is display-only.
      const cn = tlsCheck.peerCert.subject?.CN;
      const certificateName = typeof cn === 'string' ? cn.trim() : '';
      if (certificateName && certificateName !== `${identity.role}:${identity.id}`) {
        c.set('certificateName', certificateName);
      }
    } catch (err) {
      if (err instanceof LuycaVerificationError) {
        if (err.code === 'REVOCATION_UNINITIALIZED') {
          throw new AppError(
            'REVOCATION_UNINITIALIZED',
            '服务端尚未完成首次 LuyCA 签名吊销列表同步，暂不可建立会话，请稍后重试。',
            503,
          );
        }
        throw new AppError(err.code, `LuyCA 身份校验未通过：${err.message}`, 403);
      }
      throw err;
    }

    await next();
  });
}
