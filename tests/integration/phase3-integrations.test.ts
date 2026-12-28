import { env } from 'cloudflare:workers';
import { createMiddleware } from 'hono/factory';
import { describe, expect, it } from 'vitest';
import type {
  GlobalSearchResult,
  InboxPage,
  IntegrationsOverview,
  MutationResult,
  ServiceConnection,
  WorkspaceBootstrap,
  WorkspaceLayout,
} from '@luypage/contracts';
import {
  ensureIdentity,
  extractJsonPathValue,
  type ConnectorTransport,
} from '@luypage/persistence';
import { createApp } from '../../apps/api/src/app';
import type { AppEnv } from '../../apps/api/src/context';

function buildTestApp(transport: ConnectorTransport) {
  return createApp(
    createMiddleware<AppEnv>(async (c, next) => {
      c.set('ownerId', c.req.header('X-Test-Owner')!);
      c.set('displayName', 'Phase3测试');
      c.set('isLocal', false);
      c.set('masterKey', '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef');
      c.set('connectorTransport', transport);
      await next();
    }),
  );
}

const createOwner = () =>
  ensureIdentity(env.DB, {
    provider: 'phase3-test',
    issuer: 'https://identity.test',
    subject: crypto.randomUUID(),
    displayName: 'Phase3测试',
  });

describe('Phase 3 integrations: Metapi, GitHub, Cloudflare, Custom HTTP, SSRF & Workspace Widgets', () => {
  it('extracts nested JSON dot paths safely and blocks prototype pollution keys', () => {
    const sample = {
      stats: { online: 12, ratio: 98.456 },
      queues: ['a', 'b', 'c'],
      flag: true,
    };
    expect(extractJsonPathValue(sample, 'stats.online')).toBe('12');
    expect(extractJsonPathValue(sample, 'stats.ratio')).toBe('98.46');
    expect(extractJsonPathValue(sample, 'queues.1')).toBe('b');
    expect(extractJsonPathValue(sample, 'queues')).toBe('3 项');
    expect(extractJsonPathValue(sample, 'flag')).toBe('true');
    expect(extractJsonPathValue(sample, '__proto__.polluted')).toBe('—');
    expect(extractJsonPathValue(sample, 'constructor.name')).toBe('—');
  });

  it('blocks cloud metadata SSRF, IPv6-mapped IMDS, embedded URL credentials, and unsafe shortcut URLs', async () => {
    const user = await createOwner();
    const app = buildTestApp(async () => ({ status: 200, ok: true, text: '{}' }));
    const send = (path: string, method: string, body: unknown) =>
      app.fetch(
        new Request(`http://localhost/api${path}`, {
          method,
          headers: {
            'X-Test-Owner': user,
            Origin: env.APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          body: JSON.stringify(body),
        }),
        env,
      );

    for (const badUrl of [
      'http://169.254.169.254/latest/meta-data',
      'http://[::ffff:169.254.169.254]/latest',
      'http://100.100.100.200/latest/meta-data',
      'http://metadata.google.internal/computeMetadata/v1',
      'http://0.0.0.0:4000',
      'https://user:pass@api.github.com',
      'https://api.github.com?access_token=ghp_leaked',
      'http://example.com/public-insecure',
    ]) {
      const res = await send('/integrations/connections', 'PUT', {
        operationId: crypto.randomUUID(),
        provider: 'custom_http',
        name: 'Bad SSRF or Insecure Creds',
        baseUrl: badUrl,
        authMode: badUrl.includes('example.com') ? 'bearer' : 'none',
        ...(badUrl.includes('example.com') ? { credentials: { bearerToken: 'tok_over_http' } } : {}),
      });
      expect(res.status, `Expected 422 for ${badUrl}`).toBe(422);
    }

    // Public-only providers (github / cloudflare) reject loopback/LAN endpoints
    const ghLoopback = await send('/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'github',
      name: 'GitHub Loopback',
      baseUrl: 'https://127.0.0.1:8443',
      authMode: 'bearer',
    });
    expect(ghLoopback.status).toBe(422);

    // Verify workspace layout rejects javascript: URLs in custom.shortcut-group
    const bootRes = await app.fetch(
      new Request('http://localhost/api/workspaces/bootstrap', {
        headers: { 'X-Test-Owner': user, Origin: env.APP_ORIGIN },
      }),
      env,
    );
    const boot = (await bootRes.json()) as WorkspaceBootstrap;
    const badLayoutRes = await send(`/workspaces/${boot.activeWorkspace.id}/layout`, 'PUT', {
      operationId: crypto.randomUUID(),
      baseRevision: boot.revision,
      device: 'desktop',
      profile: {
        items: [
          {
            id: 'widget:shortcuts-1',
            type: 'custom.shortcut-group',
            x: 0,
            y: 0,
            w: 4,
            h: 3,
            config: {
              networkMode: 'lan',
              links: [
                {
                  id: 'lnk-1',
                  name: 'XSS Link',
                  lanUrl: 'javascript:alert(1)',
                },
              ],
            },
          },
        ],
        pinnedOrder: [],
      },
    });
    expect(badLayoutRes.status).toBe(422);
  });

  it('syncs Metapi, GitHub, Cloudflare, and multiple Custom HTTP connectors end-to-end with L3 actions and layout widgets', async () => {
    const user = await createOwner();

    let metapiCooling = 2;
    let metapiAccountBalance = 18.5;
    let githubCiConclusion: 'failure' | 'success' = 'failure';
    let githubHasReviewPr = true;
    let cfGraphqlAllowed = true;

    const mockTransport: ConnectorTransport = async req => {
      // 1. Metapi
      if (req.url.startsWith('http://127.0.0.1:4000')) {
        if (req.credentials?.bearerToken !== 'metapi_admin_tok') {
          return { status: 401, ok: false, text: '{"message":"unauthorized"}' };
        }
        if (req.url.includes('/api/stats/operations')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              current: {
                total: 1250,
                success: 1240,
                failed: 10,
                successRate: 99.2,
                tokens: 845_200,
                cost: 3.425,
              },
              latency: { average: 1420 },
              firstByte: { average: 310 },
              live: { qps: 1.4 },
              timeline: [
                { from: '2026-12-28T00:00:00Z', requests: 120, failed: 0, tokens: 80_000 },
                { from: '2026-12-28T01:00:00Z', requests: 210, failed: 2, tokens: 150_000 },
              ],
              sites: [
                {
                  id: 1,
                  name: 'OpenRouter 主力站',
                  platform: 'openrouter',
                  status: 'active',
                  requests: { total: 1250, successRate: 99.2, cost: 3.425, tokens: 845_200 },
                  activeAccounts: 2,
                  readyChannels: 4,
                  coolingChannels: metapiCooling,
                },
              ],
            }),
          };
        }
        if (req.url.endsWith('/api/routes/summary')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              {
                id: 7,
                modelPattern: 'claude-sonnet-4-5',
                displayName: 'Claude Sonnet 4.5',
                routingStrategy: 'weighted',
                enabled: true,
                channelCount: 4,
                enabledChannelCount: 4 - metapiCooling,
                siteNames: ['OpenRouter 主力站'],
              },
            ]),
          };
        }
        if (req.url.endsWith('/api/accounts')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify([
              {
                id: 3,
                username: 'or-main',
                site: { name: 'OpenRouter 主力站' },
                status: 'active',
                balance: metapiAccountBalance,
              },
            ]),
          };
        }
        if (req.url.endsWith('/api/routes/7/cooldown/clear') && req.method === 'POST') {
          metapiCooling = 0;
          return { status: 200, ok: true, text: '{"cleared":true}' };
        }
        if (req.url.endsWith('/api/accounts/3/balance') && req.method === 'POST') {
          metapiAccountBalance = 42.75;
          return { status: 200, ok: true, text: '{"balance":42.75}' };
        }
        if (req.url.endsWith('/api/accounts/health/refresh') && req.method === 'POST') {
          return { status: 200, ok: true, text: '{"refreshed":1}' };
        }
      }

      // 2. GitHub
      if (req.url.startsWith('https://api.github.com')) {
        if (req.credentials?.bearerToken !== 'ghp_readonly_pat') {
          return { status: 401, ok: false, text: '{"message":"Bad credentials"}' };
        }
        if (req.url === 'https://api.github.com/user') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ login: 'yunyang', html_url: 'https://github.com/yunyang' }),
          };
        }
        if (req.url.includes('review-requested')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              items: githubHasReviewPr
                ? [
                    {
                      id: 501,
                      number: 18,
                      title: 'feat: upgrade workspace widgets',
                      repository_url: 'https://api.github.com/repos/yunyang/LuyPage',
                      html_url: 'https://github.com/yunyang/LuyPage/pull/18',
                      user: { login: 'codex-bot' },
                      updated_at: '2026-12-28T00:10:00Z',
                      draft: false,
                    },
                  ]
                : [],
            }),
          };
        }
        if (req.url.includes('author%3Ayunyang')) {
          return { status: 200, ok: true, text: '{"items":[]}' };
        }
        if (req.url.includes('assignee%3Ayunyang')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              items: [
                {
                  id: 601,
                  number: 4,
                  title: 'Add mTLS rotation check',
                  repository_url: 'https://api.github.com/repos/yunyang/luyca',
                  html_url: 'https://github.com/yunyang/luyca/issues/4',
                  updated_at: '2026-12-27T18:00:00Z',
                },
              ],
            }),
          };
        }
        if (req.url === 'https://api.github.com/repos/yunyang/LuyPage') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              full_name: 'yunyang/LuyPage',
              html_url: 'https://github.com/yunyang/LuyPage',
              default_branch: 'main',
              open_issues_count: 1,
              pushed_at: '2026-12-28T00:00:00Z',
            }),
          };
        }
        if (req.url.includes('/repos/yunyang/LuyPage/actions/runs')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              workflow_runs: [
                {
                  name: 'CI',
                  head_branch: 'main',
                  status: 'completed',
                  conclusion: githubCiConclusion,
                  html_url: 'https://github.com/yunyang/LuyPage/actions/runs/999',
                },
              ],
            }),
          };
        }
      }

      // 3. Cloudflare
      if (req.url.startsWith('https://api.cloudflare.com/client/v4')) {
        if (req.url.includes('/zones')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              success: true,
              result: [
                { id: 'zone-1', name: 'lyuy.top', status: 'active', plan: { name: 'Free' } },
              ],
            }),
          };
        }
        if (req.url.endsWith('/graphql')) {
          if (!cfGraphqlAllowed) {
            return { status: 403, ok: false, text: '{"errors":[{"message":"forbidden"}]}' };
          }
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              data: {
                viewer: {
                  zones: [
                    {
                      httpRequests1dGroups: [
                        {
                          sum: {
                            requests: 25_400,
                            bytes: 104_857_600,
                            cachedBytes: 83_886_080,
                            threats: 12,
                          },
                        },
                      ],
                    },
                  ],
                },
              },
            }),
          };
        }
      }

      // 4. Custom HTTP Connectors
      if (req.url === 'http://192.168.123.1:3000/control/stats') {
        if (
          req.authMode !== 'header' ||
          req.credentials?.headerName !== 'X-AdGuard-Key' ||
          req.credentials?.headerValue !== 'ag_secret_123'
        ) {
          return { status: 401, ok: false, text: '{"error":"bad header"}' };
        }
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            num_dns_queries: 48210,
            blocked_filtering: 6412,
          }),
        };
      }
      if (req.url === 'http://192.168.123.20:2283/api/server/statistics') {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            photos: 15820,
            videos: 412,
          }),
        };
      }

      return { status: 404, ok: false, text: '{"error":"unhandled mock url"}' };
    };

    const app = buildTestApp(mockTransport);
    const rawReq = (path: string, method = 'GET', body?: unknown) =>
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
      const r = await rawReq(path, method, body);
      expect(r.ok, await r.clone().text()).toBe(true);
      return r.json() as Promise<T>;
    }

    // Configure Metapi, GitHub, Cloudflare, and 2 Custom HTTP connections
    await callJson('/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'metapi',
      name: 'Metapi AI',
      baseUrl: 'http://127.0.0.1:4000',
      authMode: 'bearer',
      credentials: { bearerToken: 'metapi_admin_tok' },
    });

    await callJson('/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'github',
      name: 'GitHub',
      baseUrl: 'https://api.github.com',
      browserUrl: 'https://github.com',
      authMode: 'bearer',
      config: { repos: ['yunyang/LuyPage'] },
      credentials: { bearerToken: 'ghp_readonly_pat' },
    });

    await callJson('/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'cloudflare',
      name: 'Cloudflare',
      baseUrl: 'https://api.cloudflare.com/client/v4',
      browserUrl: 'https://dash.cloudflare.com',
      authMode: 'bearer',
      credentials: { bearerToken: 'cf_tok_123' },
    });

    const adguardConn = await callJson<MutationResult<ServiceConnection>>(
      '/integrations/connections',
      'PUT',
      {
        operationId: crypto.randomUUID(),
        provider: 'custom_http',
        name: 'AdGuard Home',
        baseUrl: 'http://192.168.123.1:3000/control/stats',
        browserUrl: 'http://192.168.123.1:3000',
        authMode: 'header',
        config: {
          customMetrics: [
            { label: 'DNS 查询', path: 'num_dns_queries', unit: '次' },
            { label: '广告拦截', path: 'blocked_filtering', unit: '次' },
          ],
        },
        credentials: {
          headerName: 'X-AdGuard-Key',
          headerValue: 'ag_secret_123',
        },
      },
    );
    expect(adguardConn.data.hasCredentials.customHeader).toBe(true);
    expect(JSON.stringify(adguardConn)).not.toContain('ag_secret_123');

    const immichConn = await callJson<MutationResult<ServiceConnection>>(
      '/integrations/connections',
      'PUT',
      {
        operationId: crypto.randomUUID(),
        provider: 'custom_http',
        name: 'Immich 相册',
        baseUrl: 'http://192.168.123.20:2283/api/server/statistics',
        browserUrl: 'http://192.168.123.20:2283',
        authMode: 'none',
      },
    );
    expect(immichConn.data.id).not.toBe(adguardConn.data.id);

    // Sync all 5 connectors
    await callJson('/integrations/connections/metapi/sync', 'POST', {});
    await callJson('/integrations/connections/github/sync', 'POST', {});
    await callJson('/integrations/connections/cloudflare/sync', 'POST', {});
    await callJson(`/integrations/connections/${adguardConn.data.id}/sync`, 'POST', {});
    await callJson(`/integrations/connections/${immichConn.data.id}/sync`, 'POST', {});

    // Ambiguous custom_http sync/delete without ID must be rejected with 422
    const ambiguousSync = await rawReq('/integrations/connections/custom_http/sync', 'POST', {});
    expect(ambiguousSync.status).toBe(422);
    const ambiguousDel = await rawReq('/integrations/connections/custom_http', 'DELETE', {
      operationId: crypto.randomUUID(),
      version: 1,
    });
    expect(ambiguousDel.status).toBe(422);

    const overview = await callJson<IntegrationsOverview>('/integrations/overview');
    expect(overview.metapi?.window24h.costUsd).toBe(3.425);
    expect(overview.metapi?.coolingChannelsTotal).toBe(2);
    expect(overview.github?.username).toBe('yunyang');
    expect(overview.github?.reviewRequestedPrs).toHaveLength(1);
    expect(overview.github?.repos[0]?.ciStatus).toBe('failure');
    expect(overview.cloudflare?.activeZonesCount).toBe(1);
    expect(overview.cloudflare?.traffic24h?.cacheHitPercent).toBe(80);
    expect(overview.customHttp[adguardConn.data.id]?.metrics[0]?.value).toBe('48210');
    expect(overview.customHttp[immichConn.data.id]?.metrics).toHaveLength(2);

    // Verify Global Search indexes Metapi models, GitHub PRs/repos, and Cloudflare zones
    const modelSearch = await callJson<GlobalSearchResult>('/search?q=sonnet');
    expect(modelSearch.resources?.some(r => r.source === 'metapi' && r.resourceType === 'model')).toBe(
      true,
    );
    const repoSearch = await callJson<GlobalSearchResult>('/search?q=LuyPage');
    expect(repoSearch.resources?.some(r => r.source === 'github')).toBe(true);
    const zoneSearch = await callJson<GlobalSearchResult>('/search?q=lyuy.top');
    expect(zoneSearch.resources?.some(r => r.source === 'cloudflare' && r.resourceType === 'zone')).toBe(
      true,
    );

    // Verify Inbox has Metapi cooling warning + GitHub CI failure warning + GitHub PR review info
    const inbox1 = await callJson<InboxPage>('/inbox?filter=active');
    expect(inbox1.items.map(i => i.source)).toEqual(
      expect.arrayContaining(['metapi', 'github']),
    );

    // Execute Metapi L3 actions WITH operationId (matching frontend useCommand wrapper, verifying P1-04!)
    await callJson('/integrations/metapi/routes/7/clear-cooldown', 'POST', {
      operationId: crypto.randomUUID(),
    });
    await callJson('/integrations/metapi/accounts/3/balance', 'POST', {
      operationId: crypto.randomUUID(),
    });
    await callJson('/integrations/metapi/accounts/refresh-health', 'POST', {
      operationId: crypto.randomUUID(),
    });

    // Turn GitHub CI green and close review request, test Cloudflare degraded GraphQL
    githubCiConclusion = 'success';
    githubHasReviewPr = false;
    cfGraphqlAllowed = false;
    await callJson('/integrations/connections/github/sync', 'POST', {});
    const cfDegraded = await callJson<{ connection: ServiceConnection }>(
      '/integrations/connections/cloudflare/sync',
      'POST',
      {},
    );
    expect(cfDegraded.connection.lastStatus).toBe('degraded');

    const overviewAfter = await callJson<IntegrationsOverview>('/integrations/overview');
    expect(overviewAfter.metapi?.coolingChannelsTotal).toBe(0);
    expect(overviewAfter.metapi?.accounts[0]?.balance).toBe(42.75);
    expect(overviewAfter.github?.repos[0]?.ciStatus).toBe('success');

    // Warning alerts transitioned to resolved, info PR review request auto-archived!
    const inbox2 = await callJson<InboxPage>('/inbox?filter=active');
    expect(inbox2.items.every(i => i.severity === 'resolved')).toBe(true);

    // Delete only AdGuard custom_http connection; Immich must remain untouched
    await callJson(`/integrations/connections/${adguardConn.data.id}`, 'DELETE', {
      operationId: crypto.randomUUID(),
      version: adguardConn.data.version,
    });
    const overviewAfterDel = await callJson<IntegrationsOverview>('/integrations/overview');
    expect(overviewAfterDel.customHttp[adguardConn.data.id]).toBeUndefined();
    expect(overviewAfterDel.customHttp[immichConn.data.id]).toBeDefined();

    // Save all 5 Phase 3 widget types in workspace layout
    const boot = await callJson<WorkspaceBootstrap>('/workspaces/bootstrap');
    const savedLayout = await callJson<MutationResult<WorkspaceLayout>>(
      `/workspaces/${boot.activeWorkspace.id}/layout`,
      'PUT',
      {
        operationId: crypto.randomUUID(),
        baseRevision: boot.revision,
        device: 'desktop',
        profile: {
          items: [
            { id: 'search', type: 'core.search', x: 0, y: 0, w: 12, h: 1 },
            { id: 'widget:metapi-usage', type: 'metapi.usage', x: 0, y: 1, w: 6, h: 4 },
            { id: 'widget:github-activity', type: 'github.activity', x: 6, y: 1, w: 6, h: 4 },
            { id: 'widget:cf-overview', type: 'cloudflare.overview', x: 0, y: 5, w: 4, h: 4 },
            {
              id: 'widget:homelab-links',
              type: 'custom.shortcut-group',
              x: 4,
              y: 5,
              w: 4,
              h: 3,
              config: {
                title: '家庭 PVE',
                networkMode: 'lan',
                links: [
                  {
                    id: 'lnk-pve',
                    name: 'PVE',
                    lanUrl: 'https://192.168.123.10:8006',
                    wanUrl: 'https://pve.int.lyuy.top',
                    badge: 'PVE',
                  },
                ],
              },
            },
            {
              id: 'widget:immich-stats',
              type: 'custom.http-metric',
              x: 8,
              y: 5,
              w: 4,
              h: 3,
              config: {
                connectionId: immichConn.data.id,
                title: 'Immich 相册',
              },
            },
          ],
          pinnedOrder: [],
        },
      },
    );
    expect(savedLayout.data.desktop?.items).toHaveLength(6);
  });
});
