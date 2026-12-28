import type { Context, Hono } from 'hono';
import {
  AppError,
  INBOX_SOURCES,
  inboxActionSchema,
  luycaCreateEnrollTokenSchema,
  luycaCreateIdentitySchema,
  luycaIssueCertSchema,
  luycaRevokeIdentitySchema,
  luycaSignSshUserSchema,
  nekopsInspectNodeSchema,
  nekopsRenewAssetSchema,
  saveServiceConnectionSchema,
  versionInputSchema,
  type InboxQuery,
  type InboxSource,
} from '@luypage/contracts';
import {
  applyInboxAction,
  deleteServiceConnection,
  fetchConnectorTransport,
  getIntegrationsOverview,
  listInbox,
  luycaCreateEnrollTokenAction,
  luycaCreateIdentityAction,
  luycaIssueCertAction,
  luycaRevokeIdentityAction,
  luycaSignSshUserAction,
  metapiClearRouteCooldownAction,
  metapiRefreshAccountBalanceAction,
  metapiRefreshHealthAction,
  nekopsInspectNodeAction,
  nekopsRenewAssetAction,
  saveServiceConnection,
  syncServiceConnection,
} from '@luypage/persistence';
import type { AppEnv } from './context';

const LOCAL_DEV_FALLBACK_MASTER_KEY = 'luypage-local-dev-master-key-32b';

function resolveMasterKey(c: Context<AppEnv>): string {
  const fromVar = c.get('masterKey');
  if (fromVar && fromVar.trim()) return fromVar.trim();
  const envRecord = c.env as unknown as Record<string, unknown>;
  const fromEnv = typeof envRecord.LUYPAGE_MASTER_KEY === 'string' ? envRecord.LUYPAGE_MASTER_KEY.trim() : '';
  if (fromEnv) return fromEnv;
  if (c.get('isLocal')) return LOCAL_DEV_FALLBACK_MASTER_KEY;
  throw new AppError(
    'MASTER_KEY_REQUIRED',
    '服务端未配置 LUYPAGE_MASTER_KEY 环境变量，请先配置主密钥后再启用外部服务凭据管理。',
    503,
  );
}

function resolveTransport(c: Context<AppEnv>) {
  return c.get('connectorTransport') ?? fetchConnectorTransport;
}

function parsePositiveInt(raw: string, label: string): number {
  if (!/^\d+$/.test(raw)) {
    throw new AppError('VALIDATION_ERROR', `${label} 必须是正整数。`, 422);
  }
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) {
    throw new AppError('VALIDATION_ERROR', `${label} 必须是有效的正整数。`, 422);
  }
  return n;
}

export function registerIntegrationRoutes(app: Hono<AppEnv>): void {
  app.get('/api/integrations/overview', async c =>
    c.json(await getIntegrationsOverview(c.env.DB, c.get('ownerId'), c.req.query('today'))),
  );

  app.put('/api/integrations/connections', async c => {
    const input = saveServiceConnectionSchema.parse(await c.req.json());
    return c.json(
      await saveServiceConnection(c.env.DB, c.get('ownerId'), input, resolveMasterKey(c)),
    );
  });

  app.delete('/api/integrations/connections/:provider', async c => {
    const input = versionInputSchema.parse(await c.req.json());
    return c.json(
      await deleteServiceConnection(c.env.DB, c.get('ownerId'), c.req.param('provider'), input),
    );
  });

  app.post('/api/integrations/connections/:provider/sync', async c => {
    return c.json(
      await syncServiceConnection(
        c.env.DB,
        c.get('ownerId'),
        c.req.param('provider'),
        resolveMasterKey(c),
        resolveTransport(c),
      ),
    );
  });

  // LuyCA L3 Actions
  app.post('/api/integrations/luyca/ssh/sign-user', async c => {
    const input = luycaSignSshUserSchema.parse(await c.req.json());
    return c.json(
      await luycaSignSshUserAction(
        c.env.DB,
        c.get('ownerId'),
        input,
        resolveMasterKey(c),
        resolveTransport(c),
      ),
      201,
    );
  });

  app.post('/api/integrations/luyca/certificates/issue', async c => {
    const input = luycaIssueCertSchema.parse(await c.req.json());
    return c.json(
      await luycaIssueCertAction(
        c.env.DB,
        c.get('ownerId'),
        input,
        resolveMasterKey(c),
        resolveTransport(c),
      ),
      201,
    );
  });

  app.post('/api/integrations/luyca/identities', async c => {
    const input = luycaCreateIdentitySchema.parse(await c.req.json());
    return c.json(
      await luycaCreateIdentityAction(
        c.env.DB,
        c.get('ownerId'),
        input,
        resolveMasterKey(c),
        resolveTransport(c),
      ),
      201,
    );
  });

  app.post('/api/integrations/luyca/identities/:id/enroll-token', async c => {
    const input = luycaCreateEnrollTokenSchema.parse(await c.req.json());
    return c.json(
      await luycaCreateEnrollTokenAction(
        c.env.DB,
        c.get('ownerId'),
        c.req.param('id'),
        input.ttlMinutes,
        resolveMasterKey(c),
        resolveTransport(c),
      ),
      201,
    );
  });

  app.post('/api/integrations/luyca/identities/:id/revoke', async c => {
    const input = luycaRevokeIdentitySchema.parse(await c.req.json());
    return c.json(
      await luycaRevokeIdentityAction(
        c.env.DB,
        c.get('ownerId'),
        c.req.param('id'),
        input.reason,
        resolveMasterKey(c),
        resolveTransport(c),
      ),
    );
  });

  // NekOps L3 Actions
  app.post('/api/integrations/nekops/nodes/:id/inspect', async c => {
    const nodeId = parsePositiveInt(c.req.param('id'), '节点 ID');
    const input = nekopsInspectNodeSchema.parse(await c.req.json());
    return c.json(
      await nekopsInspectNodeAction(
        c.env.DB,
        c.get('ownerId'),
        nodeId,
        input,
        resolveMasterKey(c),
        resolveTransport(c),
      ),
    );
  });

  app.patch('/api/integrations/nekops/assets/:id', async c => {
    const assetId = parsePositiveInt(c.req.param('id'), '资产 ID');
    const input = nekopsRenewAssetSchema.parse(await c.req.json());
    return c.json(
      await nekopsRenewAssetAction(
        c.env.DB,
        c.get('ownerId'),
        assetId,
        input.expiresAt,
        resolveMasterKey(c),
        resolveTransport(c),
      ),
    );
  });

  // Metapi L3 Actions
  app.post('/api/integrations/metapi/accounts/refresh-health', async c =>
    c.json(
      await metapiRefreshHealthAction(
        c.env.DB,
        c.get('ownerId'),
        resolveMasterKey(c),
        resolveTransport(c),
      ),
    ),
  );

  app.post('/api/integrations/metapi/accounts/:id/balance', async c => {
    const accountId = parsePositiveInt(c.req.param('id'), '账号 ID');
    return c.json(
      await metapiRefreshAccountBalanceAction(
        c.env.DB,
        c.get('ownerId'),
        accountId,
        resolveMasterKey(c),
        resolveTransport(c),
      ),
    );
  });

  app.post('/api/integrations/metapi/routes/:id/clear-cooldown', async c => {
    const routeId = parsePositiveInt(c.req.param('id'), '路由 ID');
    return c.json(
      await metapiClearRouteCooldownAction(
        c.env.DB,
        c.get('ownerId'),
        routeId,
        resolveMasterKey(c),
        resolveTransport(c),
      ),
    );
  });

  // Unified Inbox
  app.get('/api/inbox', async c => {
    const rawFilter = c.req.query('filter');
    const rawSource = c.req.query('source');
    const query: InboxQuery = {};
    if (rawFilter) {
      if (!['unread', 'active', 'archived', 'all'].includes(rawFilter)) {
        throw new AppError('VALIDATION_ERROR', '无效的消息筛选条件。', 422);
      }
      query.filter = rawFilter as InboxQuery['filter'];
    }
    if (rawSource) {
      if (!INBOX_SOURCES.includes(rawSource as InboxSource)) {
        throw new AppError('VALIDATION_ERROR', '无效的消息来源。', 422);
      }
      query.source = rawSource as InboxSource;
    }
    return c.json(await listInbox(c.env.DB, c.get('ownerId'), query, c.req.query('today')));
  });

  app.post('/api/inbox/actions', async c => {
    const input = inboxActionSchema.parse(await c.req.json());
    return c.json(await applyInboxAction(c.env.DB, c.get('ownerId'), input));
  });
}
