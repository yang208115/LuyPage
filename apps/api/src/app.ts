import { Hono, type MiddlewareHandler } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { secureHeaders } from 'hono/secure-headers';
import { ZodError } from 'zod';
import { AppError, MAX_TRANSFER_BYTES, type Session } from '@luypage/contracts';
import type { AppEnv } from './context';
import { registerRoutes } from './routes';
import { registerTransferRoutes } from './transfers';
import { registerIconRoutes, type IconCache, type IconRegion } from './icons';
import { registerWeatherRoutes } from './weather';
import { registerAiRoutes } from './ai';
import { registerMemoRoutes } from './memos';
import { registerTodoRoutes } from './todos';
import { registerWorkspaceRoutes } from './workspaces';
import { registerIntegrationRoutes } from './integrations';
import { registerSubscriptionTrafficRoutes, type SubscriptionTrafficReader } from './subscription-traffic';

export interface CreateAppOptions {
  iconRegion?: IconRegion;
  iconCache?: IconCache;
  registerPublicRoutes?: (app: Hono<AppEnv>) => void;
  subscriptionTraffic?: SubscriptionTrafficReader;
}

export function createApp(auth: MiddlewareHandler<AppEnv>, options?: CreateAppOptions) {
  const app = new Hono<AppEnv>();
  const headers = secureHeaders({ referrerPolicy: 'no-referrer' });
  // Only the bookmarklet landing page needs a cross-origin opener for the pairing handshake.
  const bookmarkletHeaders = secureHeaders({ referrerPolicy: 'no-referrer', crossOriginOpenerPolicy: 'unsafe-none' });
  app.use('*', (c, next) => c.req.path === '/bookmarks/add' && ['GET', 'HEAD'].includes(c.req.method)
    ? bookmarkletHeaders(c, next)
    : headers(c, next));
  app.use('/api/*', async (c, next) => {
    c.set('requestId', crypto.randomUUID());
    c.header('Cache-Control', 'private, no-store');
    c.header('X-Request-Id', c.get('requestId'));
    await next();
  });
  options?.registerPublicRoutes?.(app);
  app.use('/api/*', auth);
  app.use('/api/*', (c, next) => bodyLimit({
    maxSize: ['/api/imports', '/api/icon-cache/seed'].includes(c.req.path) ? MAX_TRANSFER_BYTES + 1024 : 1_048_576,
    onError: () => { throw new AppError('PAYLOAD_TOO_LARGE', '请求超过大小限制，请减少本次操作数量。', 413); },
  })(c, next));
  app.use('/api/*', async (c, next) => {
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) {
      const allowedOrigins = (c.env.APP_ORIGIN ?? '')
        .split(',')
        .map(s => s.trim())
        .filter(Boolean);
      const reqOrigin = c.req.header('Origin');
      if (allowedOrigins.length === 0 || !reqOrigin || !allowedOrigins.includes(reqOrigin)) throw new AppError('ORIGIN_FORBIDDEN', '请求来源不受信任，请从应用页面重试。', 403);
      if (c.req.header('Sec-Fetch-Site') === 'cross-site') throw new AppError('ORIGIN_FORBIDDEN', '不允许跨站请求。', 403);
      if (c.req.header('Content-Type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') throw new AppError('JSON_REQUIRED', '请使用 JSON 请求。', 415);
    }
    await next();
  });
  app.get('/api/session', c => {
    const authMode = c.get('authMode');
    const spiffeId = c.get('spiffeId');
    const certificateName = c.get('certificateName');
    const role = c.get('role');
    return c.json({
      user: { id: c.get('ownerId'), displayName: c.get('displayName') },
      local: c.get('isLocal'),
      loginUrl: '/',
      logoutUrl: c.get('isLocal') || authMode === 'mtls' ? '/' : '/cdn-cgi/access/logout',
      ...(authMode ? { authMode } : {}),
      ...(spiffeId ? { spiffeId } : {}),
      ...(certificateName ? { certificateName } : {}),
      ...(role ? { role } : {}),
    } satisfies Session);
  });
  registerRoutes(app);
  registerIconRoutes(app, options?.iconRegion, options?.iconCache);
  registerWeatherRoutes(app);
  registerAiRoutes(app);
  registerMemoRoutes(app);
  registerTodoRoutes(app);
  registerWorkspaceRoutes(app);
  registerIntegrationRoutes(app);
  registerSubscriptionTrafficRoutes(app, options?.subscriptionTraffic);
  registerTransferRoutes(app);
  app.notFound(c => c.json({ error: { code: 'NOT_FOUND', message: '请求的资源不存在。', requestId: c.get('requestId') ?? crypto.randomUUID() } }, 404));
  app.onError((error, c) => {
    const requestId = c.get('requestId') ?? crypto.randomUUID();
    if (error instanceof ZodError) return c.json({ error: { code: 'VALIDATION_ERROR', message: '请检查输入内容。', requestId, details: error.issues.map(({ path, message }) => ({ path, message })) } }, 422);
    if (error instanceof AppError) return Response.json({ error: { code: error.code, message: error.message, requestId, ...(error.details === undefined ? {} : { details: error.details }) } }, { status: error.status, headers: { 'Cache-Control': 'private, no-store', 'X-Request-Id': requestId } });
    if (error instanceof SyntaxError) return c.json({ error: { code: 'INVALID_JSON', message: '请求内容不是有效的 JSON。', requestId } }, 422);
    // Do not log database errors: they can contain URLs, notes or bound values.
    console.error(JSON.stringify({ event: 'request_failed', requestId, code: 'INTERNAL_ERROR', method: c.req.method }));
    return c.json({ error: { code: 'INTERNAL_ERROR', message: '服务暂时异常，请保留输入并重试。', requestId } }, 500);
  });
  return app;
}
