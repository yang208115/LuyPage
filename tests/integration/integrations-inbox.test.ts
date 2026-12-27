import { env } from 'cloudflare:workers';
import { createMiddleware } from 'hono/factory';
import { describe, expect, it } from 'vitest';
import type {
  GlobalSearchResult,
  InboxPage,
  IntegrationsOverview,
  MutationResult,
  ServiceConnection,
} from '@luypage/contracts';
import { ensureIdentity, type ConnectorTransport } from '@luypage/persistence';
import { createApp } from '../../apps/api/src/app';
import type { AppEnv } from '../../apps/api/src/context';

function buildTestApp(transport: ConnectorTransport) {
  return createApp(
    createMiddleware<AppEnv>(async (c, next) => {
      c.set('ownerId', c.req.header('X-Test-Owner')!);
      c.set('displayName', '集成测试');
      c.set('isLocal', false);
      c.set('masterKey', 'test-master-secret-key-32bytes-ok!!');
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

describe('LuyCA & NekOps integrations, encrypted vault, and unified inbox D1 API', () => {
  it('encrypts credentials, syncs LuyCA + NekOps snapshots, deduplicates & auto-resolves alerts, and indexes resources for search', async () => {
    const user = await createOwner();

    let twNodeStatus: 'offline' | 'online' = 'offline';
    let domainDaysRemaining = 2;
    const seenHeaders: Record<string, Record<string, string> | undefined> = {};

    const mockTransport: ConnectorTransport = async req => {
      seenHeaders[req.url] = req.headers;

      // Verify encrypted bearer token was decrypted in memory and usable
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

      if (req.url === 'https://ca.int.lyuy.top/api/v1/admin/overview') {
        // Simulate non-admin / workload credential -> should gracefully degrade to public mode without failing!
        return { status: 403, ok: false, text: '{"error":"admin required"}' };
      }
      if (req.url.startsWith('https://ca.int.lyuy.top/api/v1/admin/')) {
        return { status: 403, ok: false, text: '{"error":"admin required"}' };
      }

      if (req.url === 'https://ca.int.lyuy.top/api/v1/ssh/sign-user') {
        return {
          status: 201,
          ok: true,
          text: JSON.stringify({
            certAuthorized: 'ssh-ed25519-cert-v01@openssh.com AAAACERTDATA yang@arch',
            certificate: { serial: 42 },
          }),
        };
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
            assets: { total: 1, activeCount: 1, expiringSoon: domainDaysRemaining <= 15 ? 1 : 0, estimatedMonthlyCny: 128 },
            notifications: { sent24h: 2, failed24h: 0, suppressed24h: 0, pendingQueue: 0 },
          }),
        };
      }

      if (req.url === 'https://ops.int.lyuy.top/api/v1/nodes') {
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

      if (req.url === 'https://ops.int.lyuy.top/api/v1/ops/nodes/1/inspect') {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({ ok: true, kind: 'summary', durationMs: 14, data: { load: '0.18' } }),
        };
      }

      if (req.url === 'https://ops.int.lyuy.top/api/v1/assets/99' && req.method === 'PATCH') {
        domainDaysRemaining = 365;
        return { status: 200, ok: true, text: JSON.stringify({ id: 99, daysRemaining: 365 }) };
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

    // 1. Save LuyCA & NekOps connections (verify secret is encrypted and never echoed back)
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
      credentials: { bearerToken: 'personal_tok' },
    });

    // 2. Sync both connections
    const luycaSync = await callJson<{ connection: ServiceConnection }>(
      '/integrations/connections/luyca/sync',
      'POST',
      {},
    );
    expect(luycaSync.connection.lastStatus).toBe('degraded'); // gracefully degraded to public trust!

    await callJson('/integrations/connections/nekops/sync', 'POST', {});

    const overview = await callJson<IntegrationsOverview>('/integrations/overview');
    expect(overview.luyca?.revocationVersion).toBe(7);
    expect(overview.luyca?.sshCa?.userCaFingerprint).toBe('SHA256:testuserfp');
    expect(overview.nekops?.nodes).toHaveLength(2);
    expect(overview.nekops?.nodes[0]?.memPercent).toBe(25);
    expect(overview.unreadInboxCount).toBe(2); // tw-vps offline + lyuy.top expiring in 2 days!

    // 3. Verify SSH self-service signing sends X-LuyCA-Request: 1
    const sshSigned = await callJson<{ certAuthorized: string }>(
      '/integrations/luyca/ssh/sign-user',
      'POST',
      {
        publicKey: 'ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAITestKey yang@arch',
        principals: ['yang', 'root'],
        ttlHours: 12,
      },
    );
    expect(sshSigned.certAuthorized).toContain('ssh-ed25519-cert-v01@openssh.com');
    expect(seenHeaders['https://ca.int.lyuy.top/api/v1/ssh/sign-user']?.['X-LuyCA-Request']).toBe('1');

    // 4. Verify NekOps Agent Inspect proxy & Global Search indexing
    const inspectRes = await callJson<{ ok: boolean }>('/integrations/nekops/nodes/1/inspect', 'POST', {
      kind: 'summary',
    });
    expect(inspectRes.ok).toBe(true);

    const searchRes = await callJson<GlobalSearchResult>('/search?q=tw-vps');
    expect(searchRes.resources?.map(r => r.title)).toContain('台湾 AI 节点');

    // 5. Verify Unified Inbox deduplication + automatic resolution when node recovers & domain is renewed!
    const inboxBefore = await callJson<InboxPage>('/inbox?filter=active');
    expect(inboxBefore.counts.critical).toBe(2);

    twNodeStatus = 'online';
    await callJson('/integrations/nekops/assets/99', 'PATCH', {
      expiresAt: Date.now() + 365 * 86_400_000,
    });

    const inboxAfter = await callJson<InboxPage>('/inbox?filter=active');
    expect(inboxAfter.counts.critical).toBe(0);
    expect(inboxAfter.items.every(i => i.severity === 'resolved')).toBe(true);
    expect(inboxAfter.items.every(i => i.title.includes('（已恢复）'))).toBe(true);

    // Archive resolved items cleanly
    await callJson('/inbox/actions', 'POST', {
      operationId: crypto.randomUUID(),
      action: 'archive_resolved',
    });
    const inboxClean = await callJson<InboxPage>('/inbox?filter=active');
    expect(inboxClean.items).toHaveLength(0);
  });
});
