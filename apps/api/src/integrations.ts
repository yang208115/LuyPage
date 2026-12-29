import type { Context, Hono } from 'hono';
import {
  AppError,
  INBOX_SOURCES,
  inboxActionSchema,
  metapiActionPayloadSchema,
  parseHostAllowlist,
  saveServiceConnectionSchema,
  versionInputSchema,
  type InboxQuery,
  type InboxSource,
} from '@luypage/contracts';
import {
  applyInboxAction,
  assertStrongMasterKey,
  createFetchConnectorTransport,
  deleteServiceConnection,
  getIntegrationsOverview,
  listInbox,
  metapiClearRouteCooldownAction,
  metapiRefreshAccountBalanceAction,
  metapiRefreshHealthAction,
  rotateVaultSecrets,
  saveServiceConnection,
  syncServiceConnection,
  markGithubThreadRead,
} from '@luypage/persistence';
import type { AppEnv } from './context';

const LOCAL_DEV_FALLBACK_MASTER_KEY = 'luypage-local-dev-master-key-32b';

export function resolveOptionalMasterKeys(c: Context<AppEnv>): {
  masterKey?: string;
  previousMasterKey?: string;
} {
  const envRecord = c.env as unknown as Record<string, unknown>;
  const fromVar = c.get('masterKey')?.trim();
  const fromEnv =
    typeof envRecord.LUYPAGE_MASTER_KEY === 'string' ? envRecord.LUYPAGE_MASTER_KEY.trim() : '';
  const prevVar = c.get('previousMasterKey')?.trim();
  const prevEnv =
    typeof envRecord.LUYPAGE_PREVIOUS_MASTER_KEY === 'string'
      ? envRecord.LUYPAGE_PREVIOUS_MASTER_KEY.trim()
      : '';
  const rawMaster = fromVar || fromEnv || (c.get('isLocal') ? LOCAL_DEV_FALLBACK_MASTER_KEY : '');
  return {
    ...(rawMaster ? { masterKey: assertStrongMasterKey(rawMaster, c.get('isLocal')) } : {}),
    ...(prevVar || prevEnv ? { previousMasterKey: prevVar || prevEnv } : {}),
  };
}

function resolveRequiredMasterKeys(c: Context<AppEnv>): {
  masterKey: string;
  previousMasterKey?: string;
} {
  const { masterKey, previousMasterKey } = resolveOptionalMasterKeys(c);
  if (!masterKey) {
    throw new AppError(
      'MASTER_KEY_REQUIRED',
      '服务端未配置 32 字节随机 LUYPAGE_MASTER_KEY 环境变量，请先配置主密钥后再启用外部服务凭据管理。',
      503,
    );
  }
  return { masterKey, previousMasterKey };
}

function resolveTransport(c: Context<AppEnv>) {
  const custom = c.get('connectorTransport');
  if (custom) return custom;
  const envRecord = c.env as unknown as Record<string, unknown>;
  const rawPrivateAllowlist =
    typeof envRecord.LUYPAGE_ALLOWED_PRIVATE_HOSTS === 'string'
      ? envRecord.LUYPAGE_ALLOWED_PRIVATE_HOSTS
      : undefined;
  const rawConnectorAllowlist =
    typeof envRecord.LUYPAGE_ALLOWED_CONNECTOR_HOSTS === 'string'
      ? envRecord.LUYPAGE_ALLOWED_CONNECTOR_HOSTS
      : undefined;
  const configuredHosts = [
    ...parseHostAllowlist(rawConnectorAllowlist),
    ...parseHostAllowlist(rawPrivateAllowlist),
  ];
  const allowedHosts = c.get('isLocal')
    ? ['127.0.0.1', 'localhost', '::1', ...configuredHosts]
    : configuredHosts;
  return createFetchConnectorTransport({
    allowedHosts,
    allowPrivateHttp: c.get('isLocal'),
  });
}

/**
 * In native mTLS mode, personal device certificates (e.g. mobile phone) can view workspace
 * summaries and inbox alerts, while modifying server-side connectors, AI gateway keys, vault rotation,
 * or triggering gateway mutations requires an `admin` workstation SPIFFE certificate.
 */
export function assertAdminForPrivilegedConfig(c: Context<AppEnv>): void {
  if (c.get('authMode') === 'mtls' && c.get('role') !== 'admin') {
    throw new AppError(
      'ADMIN_ROLE_REQUIRED',
      '当前会话为 personal 身份证书，修改服务端连接器配置或执行网关管理操作需要 admin 身份证书。',
      403,
    );
  }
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
    c.json(
      await getIntegrationsOverview(
        c.env.DB,
        c.get('ownerId'),
        c.req.query('today'),
        c.get('workloadPolicy'),
      ),
    ),
  );

  app.put('/api/integrations/connections', async c => {
    assertAdminForPrivilegedConfig(c);
    const input = saveServiceConnectionSchema.parse(await c.req.json());
    const { masterKey, previousMasterKey } = resolveRequiredMasterKeys(c);
    return c.json(
      await saveServiceConnection(
        c.env.DB,
        c.get('ownerId'),
        input,
        masterKey,
        previousMasterKey,
        c.get('workloadPolicy'),
      ),
    );
  });

  app.delete('/api/integrations/connections/:provider', async c => {
    assertAdminForPrivilegedConfig(c);
    const input = versionInputSchema.parse(await c.req.json());
    return c.json(
      await deleteServiceConnection(c.env.DB, c.get('ownerId'), c.req.param('provider'), input),
    );
  });

  app.post('/api/integrations/connections/:provider/sync', async c => {
    const { masterKey, previousMasterKey } = resolveRequiredMasterKeys(c);
    return c.json(
      await syncServiceConnection(
        c.env.DB,
        c.get('ownerId'),
        c.req.param('provider'),
        masterKey,
        resolveTransport(c),
        previousMasterKey,
        c.get('workloadPolicy'),
      ),
    );
  });

  app.post('/api/integrations/github/notifications/:id/read', async c => {
    assertAdminForPrivilegedConfig(c);
    const { masterKey, previousMasterKey } = resolveRequiredMasterKeys(c);
    return c.json(await markGithubThreadRead(c.env.DB, c.get('ownerId'), c.req.param('id'),
      masterKey, resolveTransport(c), previousMasterKey, c.get('workloadPolicy')));
  });

  app.post('/api/integrations/vault/rotate', async c => {
    assertAdminForPrivilegedConfig(c);
    const { masterKey, previousMasterKey } = resolveRequiredMasterKeys(c);
    return c.json(
      await rotateVaultSecrets(c.env.DB, masterKey, previousMasterKey, c.get('isLocal')),
    );
  });

  // Security Policy (PRD §2.3 & Review P0-01):
  // Privileged LuyCA (cert issuance, SSH signing, identity creation/revocation) and NekOps
  // (agent inspect, asset mutation) operations MUST execute via Browser Direct mTLS so the
  // upstream service authenticates and audits the real human SPIFFE certificate directly.
  app.all('/api/integrations/luyca/*', () => {
    throw new AppError(
      'DIRECT_BROWSER_MTLS_REQUIRED',
      '安全策略：LuyCA 签发与身份吊销操作已隔离至浏览器原生 mTLS 直连通道，禁止通过工作台服务端代发。',
      403,
    );
  });

  app.all('/api/integrations/nekops/*', () => {
    throw new AppError(
      'DIRECT_BROWSER_MTLS_REQUIRED',
      '安全策略：NekOps 节点巡检与台账变更操作已隔离至浏览器原生 mTLS 直连通道，禁止通过工作台服务端代发。',
      403,
    );
  });

  // Metapi L3 Actions (API Token stays server-side encrypted; gated to admin role in mTLS mode)
  app.post('/api/integrations/metapi/accounts/refresh-health', async c => {
    assertAdminForPrivilegedConfig(c);
    metapiActionPayloadSchema.parse(await c.req.json().catch(() => ({})));
    const { masterKey, previousMasterKey } = resolveRequiredMasterKeys(c);
    return c.json(
      await metapiRefreshHealthAction(
        c.env.DB,
        c.get('ownerId'),
        masterKey,
        resolveTransport(c),
        previousMasterKey,
        c.get('workloadPolicy'),
      ),
    );
  });

  app.post('/api/integrations/metapi/accounts/:id/balance', async c => {
    assertAdminForPrivilegedConfig(c);
    const accountId = parsePositiveInt(c.req.param('id'), '账号 ID');
    metapiActionPayloadSchema.parse(await c.req.json().catch(() => ({})));
    const { masterKey, previousMasterKey } = resolveRequiredMasterKeys(c);
    return c.json(
      await metapiRefreshAccountBalanceAction(
        c.env.DB,
        c.get('ownerId'),
        accountId,
        masterKey,
        resolveTransport(c),
        previousMasterKey,
        c.get('workloadPolicy'),
      ),
    );
  });

  app.post('/api/integrations/metapi/routes/:id/clear-cooldown', async c => {
    assertAdminForPrivilegedConfig(c);
    const routeId = parsePositiveInt(c.req.param('id'), '路由 ID');
    metapiActionPayloadSchema.parse(await c.req.json().catch(() => ({})));
    const { masterKey, previousMasterKey } = resolveRequiredMasterKeys(c);
    return c.json(
      await metapiClearRouteCooldownAction(
        c.env.DB,
        c.get('ownerId'),
        routeId,
        masterKey,
        resolveTransport(c),
        previousMasterKey,
        c.get('workloadPolicy'),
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
