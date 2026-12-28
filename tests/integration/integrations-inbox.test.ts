import { env } from 'cloudflare:workers';
import { createMiddleware } from 'hono/factory';
import { describe, expect, it } from 'vitest';
import type {
  GlobalSearchResult,
  InboxPage,
  IntegrationsOverview,
  MutationResult,
  ServiceConnection,
  Todo,
} from '@luypage/contracts';
import { ensureIdentity, type ConnectorTransport } from '@luypage/persistence';
import { createApp } from '../../apps/api/src/app';
import type { AppEnv } from '../../apps/api/src/context';

function buildTestApp(
  transport: ConnectorTransport,
  keys?: { masterKey?: string; previousMasterKey?: string },
) {
  return createApp(
    createMiddleware<AppEnv>(async (c, next) => {
      c.set('ownerId', c.req.header('X-Test-Owner')!);
      c.set('displayName', '集成测试');
      c.set('isLocal', false);
      c.set('masterKey', keys?.masterKey ?? 'a1b2c3d4e5f60718293a4b5c6d7e8f90a1b2c3d4e5f60718293a4b5c6d7e8f90');
      if (keys?.previousMasterKey) {
        c.set('previousMasterKey', keys.previousMasterKey);
      }
      c.set('connectorTransport', transport);
      await next();
    }),
  );
}

const createOwner = () =>
  ensureIdentity(env.DB, {
    provider: 'integrations-test',
    issuer: 'https://identity.test',
    subject: crypto.randomUUID(),
    displayName: '集成测试',
  });

describe('LuyCA & NekOps integrations, privilege isolation, partial-failure safety, and unified inbox D1 API', () => {
  it('enforces browser-direct isolation on privileged CA/NekOps routes, preserves alerts on partial 503 failure, and guards against stale concurrent syncs', async () => {
    const user = await createOwner();

    let twNodeStatus: 'offline' | 'online' = 'offline';
    let nodesEndpointStatus = 200;
    let domainDaysRemaining = 2;

    const mockTransport: ConnectorTransport = async req => {
      if (req.url.startsWith('https://ops.int.lyuy.top')) {
        if (req.credentials?.bearerToken !== 'nekops_secret_tok_999') {
          return { status: 401, ok: false, text: '{"message":"bad token"}' };
        }
      }

      if (req.url === 'https://ca.int.lyuy.top/api/v1/public/trust') {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            trustDomain: 'luyca.internal',
            serverExternalUrl: 'https://ca.int.lyuy.top',
            revocationVersion: 7,
            fence: {
              permittedDnsDomains: ['int.lyuy.top', 'gz.internal'],
              permittedIpRanges: ['192.168.123.0/24', '100.64.0.0/10'],
            },
            tlsIntermediate: {
              id: 'tls_intermediate',
              role: 'tls_intermediate',
              commonName: 'Luy Server CA',
              notAfter: '2030-12-25T00:00:00Z',
            },
            sshCa: {
              userCaPublicKey: 'ssh-ed25519 AAAATESTUSERCA luyca-user',
              userCaFingerprint: 'SHA256:testuserfp',
              hostCaPublicKey: 'ssh-ed25519 AAAATESTHOSTCA luyca-host',
              hostCaFingerprint: 'SHA256:testhostfp',
              knownHostsLine: '@cert-authority *.int.lyuy.top ssh-ed25519 AAAATESTHOSTCA',
            },
          }),
        };
      }

      if (req.url.startsWith('https://ca.int.lyuy.top/api/v1/admin/')) {
        return { status: 403, ok: false, text: '{"error":"admin required"}' };
      }

      if (req.url === 'https://ops.int.lyuy.top/api/v1/overview') {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            nodes: {
              total: 2,
              online: twNodeStatus === 'online' ? 2 : 1,
              offline: twNodeStatus === 'offline' ? 1 : 0,
              warning: 0,
              critical: 0,
            },
            monitors: { total: 1, up: 1, down: 0, degraded: 0, expiringCerts: 0 },
            assets: {
              total: 1,
              activeCount: 1,
              expiringSoon: domainDaysRemaining <= 15 ? 1 : 0,
              estimatedMonthlyCny: 128,
            },
          }),
        };
      }

      if (req.url === 'https://ops.int.lyuy.top/api/v1/nodes') {
        if (nodesEndpointStatus !== 200) {
          return { status: nodesEndpointStatus, ok: false, text: '{"error":"nodes service restarting"}' };
        }
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            items: [
              {
                id: 1,
                nodeKey: 'main-vps',
                name: '主力广州 VPS',
                status: 'online',
                region: 'CN-GZ',
                wsConnected: true,
                capabilities: { inspect: true, shell: true },
                latestMetrics: {
                  cpuPercent: 18.4,
                  memUsedBytes: 2_000_000_000,
                  memTotalBytes: 8_000_000_000,
                  diskUsedBytes: 20_000_000_000,
                  diskTotalBytes: 100_000_000_000,
                  netInBytesPerSec: 12_000,
                  netOutBytesPerSec: 34_000,
                  uptimeSec: 864_000,
                },
              },
              {
                id: 2,
                nodeKey: 'tw-vps',
                name: '台湾 AI 节点',
                status: twNodeStatus,
                region: 'TW',
                wsConnected: twNodeStatus === 'online',
                capabilities: { inspect: true, shell: false },
                latestMetrics: null,
              },
            ],
          }),
        };
      }

      if (req.url === 'https://ops.int.lyuy.top/api/v1/monitors') {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            items: [
              {
                id: 10,
                name: 'Headscale 控制面',
                url: 'https://hs.int.lyuy.top',
                status: 'up',
                lastLatencyMs: 22,
                lastStatusCode: 200,
                tlsDaysRemaining: 25,
                lastError: null,
                enabled: true,
              },
            ],
          }),
        };
      }

      if (req.url === 'https://ops.int.lyuy.top/api/v1/assets') {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            items: [
              {
                id: 99,
                name: 'lyuy.top 主域名',
                assetType: 'domain',
                provider: 'Cloudflare',
                identifier: 'lyuy.top',
                expiresAt: Date.now() + domainDaysRemaining * 86_400_000,
                daysRemaining: domainDaysRemaining,
                costAmount: 75,
                currency: 'CNY',
                billingCycle: 'yearly',
                notes: null,
                enabled: true,
              },
            ],
            summary: {
              estimatedMonthlyCny: 128,
              monthlyTotalByCurrency: { CNY: 128 },
              expiringSoonCount: domainDaysRemaining <= 15 ? 1 : 0,
            },
          }),
        };
      }

      return { status: 404, ok: false, text: '{"error":"not mocked"}' };
    };

    const app = buildTestApp(mockTransport);
    const req = (path: string, method = 'GET', body?: unknown) =>
      app.fetch(
        new Request(`http://localhost/api${path}`, {
          method,
          headers: {
            'X-Test-Owner': user,
            Origin: env.APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        env,
      );

    async function callJson<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
      const r = await req(path, method, body);
      expect(r.ok, await r.clone().text()).toBe(true);
      return r.json() as Promise<T>;
    }

    // 1. Save LuyCA & NekOps read-only polling connections
    const savedNekops = await callJson<MutationResult<ServiceConnection>>(
      '/integrations/connections',
      'PUT',
      {
        operationId: crypto.randomUUID(),
        provider: 'nekops',
        name: 'NekOps 主中枢',
        baseUrl: 'https://ops.int.lyuy.top',
        authMode: 'bearer',
        credentials: { bearerToken: 'nekops_secret_tok_999' },
      },
    );
    expect(savedNekops.data.hasCredentials.bearerToken).toBe(true);
    expect(JSON.stringify(savedNekops)).not.toContain('nekops_secret_tok_999');

    await callJson<MutationResult<ServiceConnection>>('/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'luyca',
      name: 'LuyCA 家庭证书中心',
      baseUrl: 'https://ca.int.lyuy.top',
      authMode: 'bearer',
      credentials: { bearerToken: 'readonly_tok' },
    });

    // 2. P0-01: Privileged LuyCA & NekOps proxy routes on BFF MUST be blocked with 403
    for (const blockedPath of [
      '/integrations/luyca/ssh/sign-user',
      '/integrations/luyca/certificates/issue',
      '/integrations/luyca/identities',
      '/integrations/nekops/nodes/1/inspect',
    ]) {
      const blocked = await req(blockedPath, 'POST', { operationId: crypto.randomUUID() });
      expect(blocked.status).toBe(403);
    }

    // 3. Initial sync generates 2 critical alerts (tw-vps offline + lyuy.top expiring in 2 days)
    await callJson('/integrations/connections/luyca/sync', 'POST', {});
    await callJson('/integrations/connections/nekops/sync', 'POST', {});

    const inbox1 = await callJson<InboxPage>('/inbox?filter=active');
    expect(inbox1.counts.critical).toBe(2);

    // 4. P1-10: Simulate partial failure (/api/v1/nodes returns 503 while /overview succeeds)
    // Connection MUST mark degraded, keep cached nodes & search index, and MUST NOT falsely resolve tw-vps offline!
    nodesEndpointStatus = 503;
    const partialSync = await callJson<{ connection: ServiceConnection }>(
      '/integrations/connections/nekops/sync',
      'POST',
      {},
    );
    expect(partialSync.connection.lastStatus).toBe('degraded');

    const inboxDuring503 = await callJson<InboxPage>('/inbox?filter=active');
    expect(inboxDuring503.counts.critical).toBe(2);
    expect(inboxDuring503.items.some(i => i.dedupKey === 'nekops:node_offline:tw-vps' && i.severity === 'critical')).toBe(
      true,
    );
    const searchDuring503 = await callJson<GlobalSearchResult>('/search?q=tw-vps');
    expect(searchDuring503.resources?.map(r => r.title)).toContain('台湾 AI 节点');

    // 5. Real recovery: nodes endpoint recovers (200) with tw-vps online & domain renewed -> alerts cleanly transition to resolved!
    nodesEndpointStatus = 200;
    twNodeStatus = 'online';
    domainDaysRemaining = 365;
    await callJson('/integrations/connections/nekops/sync', 'POST', {});

    const inboxRecovered = await callJson<InboxPage>('/inbox?filter=active');
    expect(inboxRecovered.counts.critical).toBe(0);
    expect(inboxRecovered.items.every(i => i.severity === 'resolved')).toBe(true);
    expect(inboxRecovered.items.every(i => i.title.includes('（已恢复）'))).toBe(true);

    // 6. P1-06: Updating existing connection without version -> 409; changing origin clears old encrypted credentials & snapshot!
    const missingVer = await req('/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'nekops',
      name: 'Renamed Without Version',
      baseUrl: 'https://ops.int.lyuy.top',
      authMode: 'bearer',
    });
    expect(missingVer.status).toBe(409);

    const movedOrigin = await callJson<MutationResult<ServiceConnection>>(
      '/integrations/connections',
      'PUT',
      {
        operationId: crypto.randomUUID(),
        provider: 'nekops',
        name: 'NekOps 备用地址',
        baseUrl: 'https://ops2.int.lyuy.top',
        authMode: 'bearer',
        enabled: false,
        version: savedNekops.data.version,
      },
    );
    expect(movedOrigin.data.hasCredentials.bearerToken).toBe(false);

    // Disabled connection rejects sync with 409
    const disabledSync = await req('/integrations/connections/nekops/sync', 'POST', {});
    expect(disabledSync.status).toBe(409);
  });

  it('prevents stale in-flight sync from overwriting newer connection config (P1-11), reconciles 105+ concurrent/reopened todos (P2-14), and encrypts AI keys with key-rotation support (P2-20)', async () => {
    const user = await createOwner();

    let releaseSlowFetch!: () => void;
    const slowFetchStarted = new Promise<void>(resolve => {
      let triggered = false;
      const transport: ConnectorTransport = async r => {
        if (r.url === 'http://192.168.10.1/slow.json' && !triggered) {
          triggered = true;
          resolve();
          await new Promise<void>(cont => {
            releaseSlowFetch = cont;
          });
          return { status: 200, ok: true, text: '{"metric":"stale-from-v1"}' };
        }
        return { status: 200, ok: true, text: '{"metric":"fresh-from-v2"}' };
      };
      void transport;
    });
    void slowFetchStarted;

    let notifyEnteredV1!: () => void;
    const enteredV1 = new Promise<void>(r => {
      notifyEnteredV1 = r;
    });
    const gateV1 = new Promise<void>(r => {
      releaseSlowFetch = r;
    });

    const raceTransport: ConnectorTransport = async r => {
      if (r.url === 'http://192.168.10.1/v1.json') {
        notifyEnteredV1();
        await gateV1;
        return { status: 200, ok: true, text: '{"val":"STALE_V1"}' };
      }
      return { status: 200, ok: true, text: '{"val":"FRESH_V2"}' };
    };

    const oldKey = '1111111122222222333333334444444455555555666666667777777788888888';
    const rotatedKey = '99999999aaaaaaaabbbbbbbbccccccccddddddddeeeeeeeeffffffff00000000';
    const appOld = buildTestApp(raceTransport, { masterKey: oldKey });
    const send = (appInst: ReturnType<typeof buildTestApp>, path: string, method = 'GET', body?: unknown) =>
      appInst.fetch(
        new Request(`http://localhost/api${path}`, {
          method,
          headers: {
            'X-Test-Owner': user,
            Origin: env.APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        env,
      );

    // 1. P1-11: Create v1 custom_http connection, start slow sync, save v2 while v1 is in-flight
    const createdRes = await send(appOld, '/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'custom_http',
      name: 'Conn V1',
      baseUrl: 'http://192.168.10.1/v1.json',
      authMode: 'none',
    });
    const created = (await createdRes.json()) as MutationResult<ServiceConnection>;

    const syncV1Promise = send(appOld, `/integrations/connections/${created.data.id}/sync`, 'POST', {});
    await enteredV1;

    // Update connection to v2 while v1 sync is suspended on network I/O
    const updatedRes = await send(appOld, '/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      id: created.data.id,
      provider: 'custom_http',
      name: 'Conn V2',
      baseUrl: 'http://192.168.10.2/v2.json',
      authMode: 'none',
      version: 1,
    });
    expect(updatedRes.status).toBe(200);

    // Release slow v1 response -> MUST NOT write stale snapshot over v2!
    releaseSlowFetch();
    await syncV1Promise;

    const ovAfterStale = (await (
      await send(appOld, '/integrations/overview')
    ).json()) as IntegrationsOverview;
    expect(ovAfterStale.connections[0]?.name).toBe('Conn V2');
    expect(ovAfterStale.connections[0]?.lastStatus).toBe('idle');
    expect(ovAfterStale.customHttp[created.data.id]).toBeUndefined();

    // 2. P2-14: Create 105 overdue todos, fire concurrent GET /overview + GET /inbox, then complete & reopen one!
    for (let i = 1; i <= 105; i++) {
      await send(appOld, '/todos', 'POST', {
        operationId: crypto.randomUUID(),
        title: `批量到期任务-${i}`,
        dueDate: '2026-12-20',
      });
    }
    const [concurrentOv, concurrentInbox] = await Promise.all([
      send(appOld, '/integrations/overview?today=2026-12-28'),
      send(appOld, '/inbox?filter=active&source=todos&today=2026-12-28'),
    ]);
    expect(concurrentOv.status).toBe(200);
    expect(concurrentInbox.status).toBe(200);
    const inbox105 = (await concurrentInbox.json()) as InboxPage;
    // All 105 due todos remain active (no LIMIT 100 false auto-resolve!)
    expect(inbox105.counts.active).toBe(105);

    // Complete first todo -> auto-archived; reopen it -> archived_at cleared and reappears as active warning!
    const todosList = (await (await send(appOld, '/todos?limit=5')).json()) as { items: Todo[] };
    const firstTodo = todosList.items[0]!;
    const doneRes = await send(appOld, `/todos/${firstTodo.id}`, 'PATCH', {
      operationId: crypto.randomUUID(),
      version: firstTodo.version,
      completed: true,
    });
    const doneTodo = ((await doneRes.json()) as MutationResult<Todo>).data;
    const afterCompleteInbox = (await (
      await send(appOld, '/inbox?filter=active&source=todos&today=2026-12-28')
    ).json()) as InboxPage;
    expect(afterCompleteInbox.counts.active).toBe(104);

    await send(appOld, `/todos/${firstTodo.id}`, 'PATCH', {
      operationId: crypto.randomUUID(),
      version: doneTodo.version,
      completed: false,
    });
    const afterReopenInbox = (await (
      await send(appOld, '/inbox?filter=active&source=todos&today=2026-12-28')
    ).json()) as InboxPage;
    expect(afterReopenInbox.counts.active).toBe(105);

    // 3. P2-20: AI settings api_key is encrypted at rest (`enc:v1:...`) and survives master key rotation!
    const saveAi = await send(appOld, '/ai/settings', 'PUT', {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-super-secret-openai-key-123456',
      model: 'gpt-4o-mini',
    });
    expect(saveAi.status).toBe(200);

    const rawAiRow = await env.DB.prepare('SELECT api_key FROM ai_settings WHERE owner_id = ?')
      .bind(user)
      .first<{ api_key: string }>();
    expect(rawAiRow?.api_key.startsWith('enc:v1:')).toBe(true);
    expect(rawAiRow?.api_key).not.toContain('sk-super-secret');

    // Rotate master key while providing previousMasterKey
    const appRotated = buildTestApp(raceTransport, {
      masterKey: rotatedKey,
      previousMasterKey: oldKey,
    });
    const readRotatedAi = await send(appRotated, '/ai/settings');
    expect(readRotatedAi.status).toBe(200);
    const aiSettingsJson = (await readRotatedAi.json()) as { hasApiKey: boolean; apiKeyHint: string };
    expect(aiSettingsJson.hasApiKey).toBe(true);
    expect(aiSettingsJson.apiKeyHint).toContain('3456');
  });
});
