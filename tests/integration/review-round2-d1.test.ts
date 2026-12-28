import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { createMiddleware } from 'hono/factory';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AiSettings,
  ApiErrorBody,
  CloudflareSnapshot,
  GlobalSearchResult,
  InboxPage,
  IntegrationsOverview,
  MutationResult,
  ServiceConnection,
  Todo,
} from '@luypage/contracts';
import {
  ensureIdentity,
  syncServiceConnection,
  type ConnectorTransport,
  type VaultRotationReport,
} from '@luypage/persistence';
import { createApp } from '../../apps/api/src/app';
import type { AppEnv } from '../../apps/api/src/context';

const MASTER_KEY_A = '1234567890abcdef1234567890abcdef1234567890abcdef1234567890abcdef';
const MASTER_KEY_B = 'fedcba0987654321fedcba0987654321fedcba0987654321fedcba0987654321';

function buildApp(
  transport: ConnectorTransport,
  opts?: {
    masterKey?: string;
    previousMasterKey?: string;
    omitMasterKeyFromVar?: boolean;
    authMode?: 'mtls' | 'local';
    role?: string;
  },
) {
  return createApp(
    createMiddleware<AppEnv>(async (c, next) => {
      c.set('ownerId', c.req.header('X-Test-Owner')!);
      c.set('displayName', '复审D1测试');
      c.set('isLocal', false);
      if (opts?.authMode) c.set('authMode', opts.authMode);
      if (opts?.role) c.set('role', opts.role);
      if (!opts?.omitMasterKeyFromVar) {
        c.set('masterKey', opts?.masterKey ?? MASTER_KEY_A);
      }
      if (opts?.previousMasterKey) {
        c.set('previousMasterKey', opts.previousMasterKey);
      }
      c.set('connectorTransport', transport);
      await next();
    }),
  );
}

const createOwner = () =>
  ensureIdentity(env.DB, {
    provider: 'round2-d1-test',
    issuer: 'https://identity.test',
    subject: crypto.randomUUID(),
    displayName: '复审D1测试',
  });

afterEach(() => vi.restoreAllMocks());

describe('Round 2 D1 Integration Regressions: Atomic Sync Fences, Partial/Malformed Guarding, Pagination & Vault Rotation', () => {
  it('P1-11: atomically rolls back snapshot, status, inbox alerts AND resource_index across BOTH mid-sync config changes and multi-instance out-of-order syncs', async () => {
    const user = await createOwner();

    let releaseV1Network!: () => void;
    let notifyV1Entered!: () => void;
    const v1Entered = new Promise<void>(r => {
      notifyV1Entered = r;
    });
    const v1Gate = new Promise<void>(r => {
      releaseV1Network = r;
    });

    let slowCallDone = false;
    let currentNodeState: 'offline' | 'online' = 'offline';

    const transport: ConnectorTransport = async req => {
      if (req.url.startsWith('https://ops-v1.int.lyuy.top')) {
        if (!slowCallDone && req.url.endsWith('/nodes')) {
          slowCallDone = true;
          notifyV1Entered();
          await v1Gate;
        }
        if (req.url.endsWith('/overview')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              nodes: { total: 1, online: 0, offline: 1, warning: 0, critical: 0 },
              monitors: { total: 0, up: 0, down: 0, degraded: 0, expiringCerts: 0 },
              assets: { total: 0, activeCount: 0, expiringSoon: 0, estimatedMonthlyCny: 0 },
            }),
          };
        }
        if (req.url.endsWith('/nodes')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              items: [{ id: 1, nodeKey: 'stale-v1-node', name: '旧配置离线节点', status: 'offline' }],
            }),
          };
        }
        return { status: 200, ok: true, text: '{"items":[]}' };
      }

      // v2 multi-instance race endpoint
      if (req.url.endsWith('/overview')) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            nodes: {
              total: 1,
              online: currentNodeState === 'online' ? 1 : 0,
              offline: currentNodeState === 'offline' ? 1 : 0,
              warning: 0,
              critical: 0,
            },
            monitors: { total: 0, up: 0, down: 0, degraded: 0, expiringCerts: 0 },
            assets: { total: 0, activeCount: 0, expiringSoon: 0, estimatedMonthlyCny: 0 },
          }),
        };
      }
      if (req.url.endsWith('/nodes')) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            items: [{ id: 2, nodeKey: 'prod-vps', name: '生产节点', status: currentNodeState }],
          }),
        };
      }
      return { status: 200, ok: true, text: '{"items":[]}' };
    };

    const app = buildApp(transport);
    const call = (path: string, method = 'GET', body?: unknown) =>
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

    // Experiment 1: Save v1, start sync v1 (returning critical offline alert + node index), update to v2 mid-flight -> v1 batch MUST roll back 100%!
    const savedV1Res = await call('/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'nekops',
      name: 'NekOps V1',
      baseUrl: 'https://ops-v1.int.lyuy.top',
      authMode: 'bearer',
      credentials: { bearerToken: 'tok_v1' },
    });
    const savedV1 = (await savedV1Res.json()) as MutationResult<ServiceConnection>;

    const inFlightV1 = call('/integrations/connections/nekops/sync', 'POST', {});
    await v1Entered;

    const savedV2Res = await call('/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'nekops',
      name: 'NekOps V2',
      baseUrl: 'https://ops-v2.int.lyuy.top',
      authMode: 'bearer',
      credentials: { bearerToken: 'tok_v2' },
      version: savedV1.data.version,
    });
    expect(savedV2Res.status).toBe(200);

    releaseV1Network();
    const finishedV1 = await inFlightV1;
    // P2-#11: Rejected stale sync MUST return HTTP 409 SYNC_SUPERSEDED (never returning uncommitted stale snapshot as 200 OK!)
    expect(finishedV1.status).toBe(409);
    const rejectedV1Body = (await finishedV1.json()) as ApiErrorBody;
    expect(rejectedV1Body.error.code).toBe('SYNC_SUPERSEDED');

    // Verify ZERO stale snapshot, ZERO stale critical alert, and ZERO stale resource_index leaked onto v2!
    const ovAfterV1 = (await (await call('/integrations/overview')).json()) as IntegrationsOverview;
    expect(ovAfterV1.connections[0]?.name).toBe('NekOps V2');
    expect(ovAfterV1.connections[0]?.lastStatus).toBe('idle');
    expect(ovAfterV1.nekops).toBeNull();

    const inboxAfterV1 = (await (await call('/inbox?filter=all')).json()) as InboxPage;
    expect(inboxAfterV1.items).toHaveLength(0);

    const searchAfterV1 = (await (
      await call('/search?q=stale-v1-node')
    ).json()) as GlobalSearchResult;
    expect(searchAfterV1.resources ?? []).toHaveLength(0);

    // Experiment 2: Two independent sync executions on the SAME config version (simulating 2 separate Worker isolates sharing D1 without in-memory coordination)!
    let releaseIsolateA!: () => void;
    let notifyIsolateAPaused!: () => void;
    const isolateAPaused = new Promise<void>(r => {
      notifyIsolateAPaused = r;
    });
    const isolateAGate = new Promise<void>(r => {
      releaseIsolateA = r;
    });

    const isolateATransport: ConnectorTransport = async req => {
      if (req.url.endsWith('/nodes')) {
        notifyIsolateAPaused();
        await isolateAGate;
        // Isolate A carries STALE offline state!
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            items: [{ id: 2, nodeKey: 'prod-vps', name: '生产节点', status: 'offline' }],
          }),
        };
      }
      return {
        status: 200,
        ok: true,
        text: JSON.stringify({
          nodes: { total: 1, online: 0, offline: 1, warning: 0, critical: 0 },
          monitors: { total: 0, up: 0, down: 0, degraded: 0, expiringCerts: 0 },
          assets: { total: 0, activeCount: 0, expiringSoon: 0, estimatedMonthlyCny: 0 },
          items: [],
        }),
      };
    };

    // Start Isolate A (claims sync_seq = N, pauses before returning stale 'offline')
    const isolateAPromise = syncServiceConnection(
      env.DB,
      user,
      'nekops',
      MASTER_KEY_A,
      isolateATransport,
    );
    await isolateAPaused;

    // Isolate B starts AFTER Isolate A (claims sync_seq = N + 1) and writes fresh 'online'!
    currentNodeState = 'online';
    const isolateBRes = await syncServiceConnection(env.DB, user, 'nekops', MASTER_KEY_A, transport);
    expect(isolateBRes.nekops?.nodes[0]?.status).toBe('online');

    // Now Isolate A finishes late and tries to overwrite snapshot + inbox with stale 'offline' -> MUST roll back via DB sync_seq fence AND reject with 409 SYNC_SUPERSEDED!
    releaseIsolateA();
    await expect(isolateAPromise).rejects.toMatchObject({
      code: 'SYNC_SUPERSEDED',
      status: 409,
    });

    const ovFinal = (await (await call('/integrations/overview')).json()) as IntegrationsOverview;
    expect(ovFinal.nekops?.nodes[0]?.status).toBe('online');
    expect(ovFinal.connections[0]?.lastStatus).toBe('ok');
    const inboxFinal = (await (await call('/inbox?filter=active')).json()) as InboxPage;
    expect(inboxFinal.counts.critical).toBe(0);
  });

  it('P1-10 & P2-21: prevents false alert resolution on 200 {} empty objects, GitHub 404/cross-branch runs, repo prefix collisions, PR truncation & 6-page Cloudflare zones', async () => {
    const user = await createOwner();

    let nekopsNodesMalformedEmptyObj = false;
    let ghRound = 1;
    let cfTruncateBeyond50Pages = false;

    const transport: ConnectorTransport = async req => {
      // 1. NekOps
      if (req.url.startsWith('https://ops.int.lyuy.top')) {
        if (req.url.endsWith('/overview')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              nodes: { total: 1, online: 0, offline: 1, warning: 0, critical: 0 },
              monitors: { total: 0, up: 0, down: 0, degraded: 0, expiringCerts: 0 },
              assets: { total: 0, activeCount: 0, expiringSoon: 0, estimatedMonthlyCny: 0 },
            }),
          };
        }
        if (req.url.endsWith('/nodes')) {
          if (nekopsNodesMalformedEmptyObj) {
            // 200 OK with `{}` missing `items`!
            return { status: 200, ok: true, text: '{}' };
          }
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              items: [{ id: 1, nodeKey: 'tw-vps', name: '台湾节点', status: 'offline' }],
            }),
          };
        }
        return { status: 200, ok: true, text: '{"items":[]}' };
      }

      // 2. GitHub (two prefix-colliding repos: `yunyang/app` and `yunyang/app-web` + truncated PR search)
      if (req.url.startsWith('https://api.github.com')) {
        if (req.url === 'https://api.github.com/user') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ login: 'yunyang', html_url: 'https://github.com/yunyang' }),
          };
        }
        if (req.url.includes('review-requested')) {
          if (ghRound === 1) {
            return {
              status: 200,
              ok: true,
              text: JSON.stringify({
                total_count: 1,
                incomplete_results: false,
                items: [
                  {
                    id: 777,
                    number: 12,
                    title: 'Important PR',
                    repository_url: 'https://api.github.com/repos/yunyang/app',
                    html_url: 'https://github.com/yunyang/app/pull/12',
                    user: { login: 'peer' },
                    updated_at: '2026-12-28T00:00:00Z',
                  },
                ],
              }),
            };
          }
          // Round 2: returns partial/incomplete search omitting PR 777 (`total_count: 80` > `items.length: 0`)
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              total_count: 80,
              incomplete_results: true,
              items: [],
            }),
          };
        }
        if (req.url.includes('/search/issues')) {
          return { status: 200, ok: true, text: '{"total_count":0,"items":[]}' };
        }
        if (req.url === 'https://api.github.com/repos/yunyang/app') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ full_name: 'yunyang/app', default_branch: 'main' }),
          };
        }
        if (req.url === 'https://api.github.com/repos/yunyang/app-web') {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ full_name: 'yunyang/app-web', default_branch: 'main' }),
          };
        }
        if (req.url.startsWith('https://api.github.com/repos/yunyang/app/actions/runs')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              workflow_runs: [
                {
                  name: 'CI',
                  head_branch: 'main',
                  status: 'completed',
                  conclusion: ghRound === 1 ? 'failure' : 'success',
                },
              ],
            }),
          };
        }
        if (req.url.startsWith('https://api.github.com/repos/yunyang/app-web/actions/runs')) {
          if (ghRound === 1) {
            return {
              status: 200,
              ok: true,
              text: JSON.stringify({
                workflow_runs: [
                  { name: 'Web CI', head_branch: 'main', status: 'completed', conclusion: 'failure' },
                ],
              }),
            };
          }
          // Round 2: returns 200 with ONLY a `feature-x` branch passing run (no `main` run!)
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              workflow_runs: [
                { name: 'Web CI', head_branch: 'feature-x', status: 'completed', conclusion: 'success' },
              ],
            }),
          };
        }
      }

      // 3. Cloudflare 6 pages x 50 zones = 300 zones!
      if (req.url.startsWith('https://api.cloudflare.com/client/v4')) {
        if (req.url.includes('/zones')) {
          const parsedUrl = new URL(req.url);
          const page = Number(parsedUrl.searchParams.get('page') ?? '1');
          const items = Array.from({ length: 50 }, (_, idx) => {
            const num = (page - 1) * 50 + idx + 1;
            return {
              id: `zone-${num}`,
              name: `d${num}.example.com`,
              status: num === 299 ? 'pending' : 'active',
              plan: { name: 'Free' },
            };
          });
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              success: true,
              result: items,
              result_info: {
                page,
                per_page: 50,
                total_pages: 6,
                total_count: cfTruncateBeyond50Pages ? 999 : 300,
              },
            }),
          };
        }
        if (req.url.endsWith('/graphql')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ data: { viewer: { zones: [] } } }),
          };
        }
      }

      return { status: 404, ok: false, text: '{}' };
    };

    const app = buildApp(transport);
    const callJson = async <T>(path: string, method = 'GET', body?: unknown): Promise<T> => {
      const r = await app.fetch(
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
      expect(r.ok, await r.clone().text()).toBe(true);
      return r.json() as Promise<T>;
    };

    await callJson('/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'nekops',
      name: 'NekOps',
      baseUrl: 'https://ops.int.lyuy.top',
      authMode: 'none',
    });
    await callJson('/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'github',
      name: 'GitHub',
      baseUrl: 'https://api.github.com',
      authMode: 'bearer',
      config: { repos: ['yunyang/app', 'yunyang/app-web'] },
      credentials: { bearerToken: 'ghp_tok' },
    });
    await callJson('/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'cloudflare',
      name: 'Cloudflare',
      baseUrl: 'https://api.cloudflare.com/client/v4',
      authMode: 'bearer',
      credentials: { bearerToken: 'cf_tok' },
    });

    // Round 1 sync
    const firstNekops = await callJson<{ nekops: { subsetFetchedAt: Record<string, string> } }>(
      '/integrations/connections/nekops/sync',
      'POST',
      {},
    );
    const initialNodesFetchedAt = firstNekops.nekops.subsetFetchedAt.nodes!;
    await callJson('/integrations/connections/github/sync', 'POST', {});

    // Round 2: NekOps returns `200 OK` `{}` on `/nodes`; GitHub resolves `yunyang/app` while `yunyang/app-web` has only `feature-x` run & PR search is `incomplete_results: true`
    await new Promise(r => setTimeout(r, 15));
    nekopsNodesMalformedEmptyObj = true;
    ghRound = 2;

    const degradedNekops = await callJson<{
      connection: ServiceConnection;
      nekops: { subsetStates: Record<string, string>; subsetFetchedAt: Record<string, string> };
    }>('/integrations/connections/nekops/sync', 'POST', {});
    expect(degradedNekops.connection.lastStatus).toBe('degraded');
    expect(degradedNekops.nekops.subsetStates.nodes).toBe('failed');
    // Retained subset MUST preserve its original collection timestamp!
    expect(degradedNekops.nekops.subsetFetchedAt.nodes).toBe(initialNodesFetchedAt);

    await callJson('/integrations/connections/github/sync', 'POST', {});

    const inbox = await callJson<InboxPage>('/inbox?filter=active');
    const byKey = new Map(inbox.items.map(i => [i.dedupKey, i]));

    // 1) `tw-vps` MUST remain critical (NOT falsely resolved by `200 {}`!)
    expect(byKey.get('nekops:node_offline:tw-vps')?.severity).toBe('critical');
    // 2) `yunyang/app` passed on `main` -> resolved!
    expect(byKey.get('github:ci_failed:yunyang/app')?.severity).toBe('resolved');
    // 3) `yunyang/app-web` had no `main` run AND its name has prefix `yunyang/app` -> MUST remain active `warning`!
    expect(byKey.get('github:ci_failed:yunyang/app-web')?.severity).toBe('warning');
    // 4) PR #777 was omitted in an `incomplete_results: true` search -> MUST remain active `info`!
    expect(byKey.get('github:pr_review:777')?.severity).toBe('info');

    // 5) P2-21: Cloudflare 6-page pagination fetches all 300 zones (including zone-299 pending on page 6!)
    const cfFull = await callJson<{ connection: ServiceConnection; cloudflare: CloudflareSnapshot }>(
      '/integrations/connections/cloudflare/sync',
      'POST',
      {},
    );
    expect(cfFull.connection.lastStatus).toBe('ok');
    expect(cfFull.cloudflare.zonesCount).toBe(300);

    const inboxWithCf = await callJson<InboxPage>('/inbox?filter=active');
    expect(
      inboxWithCf.items.some(
        i => i.dedupKey === 'cloudflare:zone_inactive:zone-299' && i.severity === 'warning',
      ),
    ).toBe(true);

    // When `total_count` indicates truncation, status MUST be `degraded` (`zonesTruncated: true`)!
    cfTruncateBeyond50Pages = true;
    const cfTrunc = await callJson<{ connection: ServiceConnection; cloudflare: CloudflareSnapshot }>(
      '/integrations/connections/cloudflare/sync',
      'POST',
      {},
    );
    expect(cfTrunc.connection.lastStatus).toBe('degraded');
    expect(cfTrunc.cloudflare.zonesTruncated).toBe(true);
  });

  it('P1-06, P2-14 & P1-20: preserves private CA on authMode=none rename, invalidates index on browserUrl change, preserves manual todo archive across complete->reopen, blocks plaintext/cross-origin AI keys & completes vault key rotation', async () => {
    const user = await createOwner();
    const app = buildApp(async () => ({
      status: 200,
      ok: true,
      text: JSON.stringify({
        trustDomain: 'luyca.internal',
        revocationVersion: 1,
        tlsRoot: {
          id: 'tls_root',
          role: 'tls_root',
          commonName: 'Luy TLS Root CA',
          notAfter: '2035-01-01T00:00:00Z',
        },
      }),
    }));

    const send = (
      appInst: ReturnType<typeof buildApp>,
      path: string,
      method = 'GET',
      body?: unknown,
      customEnv: typeof env = env,
    ) =>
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
        customEnv,
      );

    // 1. P1-06: authMode='none' with custom Root CA (`caCertPem`) preserves `caCert: true` when only renamed!
    const createdNone = (await (
      await send(app, '/integrations/connections', 'PUT', {
        operationId: crypto.randomUUID(),
        provider: 'luyca',
        name: 'LuyCA Public',
        baseUrl: 'https://ca.int.lyuy.top',
        browserUrl: 'https://ca.int.lyuy.top',
        authMode: 'none',
        credentials: { caCertPem: '-----BEGIN CERTIFICATE-----\nTESTCA\n-----END CERTIFICATE-----' },
      })
    ).json()) as MutationResult<ServiceConnection>;
    expect(createdNone.data.hasCredentials.caCert).toBe(true);

    await send(app, '/integrations/connections/luyca/sync', 'POST', {});

    const renamedNone = (await (
      await send(app, '/integrations/connections', 'PUT', {
        operationId: crypto.randomUUID(),
        provider: 'luyca',
        name: 'LuyCA Renamed Only',
        baseUrl: 'https://ca.int.lyuy.top',
        browserUrl: 'https://ca.int.lyuy.top',
        authMode: 'none',
        version: createdNone.data.version,
      })
    ).json()) as MutationResult<ServiceConnection>;
    expect(renamedNone.data.hasCredentials.caCert).toBe(true);
    expect(renamedNone.data.lastStatus).toBe('ok');

    // Changing `browserUrl` MUST invalidate snapshot back to `idle`!
    const changedBrowserUrl = (await (
      await send(app, '/integrations/connections', 'PUT', {
        operationId: crypto.randomUUID(),
        provider: 'luyca',
        name: 'LuyCA New Console URL',
        baseUrl: 'https://ca.int.lyuy.top',
        browserUrl: 'https://ca-console.int.lyuy.top',
        authMode: 'none',
        version: renamedNone.data.version,
      })
    ).json()) as MutationResult<ServiceConnection>;
    expect(changedBrowserUrl.data.lastStatus).toBe('idle');
    const ovAfterBrowserUrl = (await (
      await send(app, '/integrations/overview')
    ).json()) as IntegrationsOverview;
    expect(ovAfterBrowserUrl.luyca).toBeNull();

    // 2. P2-14: Manually archived due todo MUST stay archived after complete -> reopen!
    const manualTodo = ((await (
      await send(app, '/todos', 'POST', {
        operationId: crypto.randomUUID(),
        title: '人工归档待办测试',
        dueDate: '2026-12-20',
      })
    ).json()) as MutationResult<Todo>).data;

    const autoTodo = ((await (
      await send(app, '/todos', 'POST', {
        operationId: crypto.randomUUID(),
        title: '自动归档待办测试',
        dueDate: '2026-12-20',
      })
    ).json()) as MutationResult<Todo>).data;

    const inboxInit = (await (
      await send(app, '/inbox?filter=active&source=todos&today=2026-12-28')
    ).json()) as InboxPage;
    const manualInboxItem = inboxInit.items.find(i => i.dedupKey === `todos:due:${manualTodo.id}`)!;
    expect(manualInboxItem).toBeDefined();

    // User manually archives `manualInboxItem`
    await send(app, '/inbox/actions', 'POST', {
      operationId: crypto.randomUUID(),
      action: 'archive',
      ids: [manualInboxItem.id],
    });

    // Complete BOTH todos
    const doneManual = ((await (
      await send(app, `/todos/${manualTodo.id}`, 'PATCH', {
        operationId: crypto.randomUUID(),
        version: manualTodo.version,
        completed: true,
      })
    ).json()) as MutationResult<Todo>).data;
    const doneAuto = ((await (
      await send(app, `/todos/${autoTodo.id}`, 'PATCH', {
        operationId: crypto.randomUUID(),
        version: autoTodo.version,
        completed: true,
      })
    ).json()) as MutationResult<Todo>).data;
    await send(app, '/inbox?filter=active&source=todos&today=2026-12-28');

    // Reopen BOTH todos -> `autoTodo` reappears in active inbox, while `manualTodo` STAYS archived!
    await send(app, `/todos/${manualTodo.id}`, 'PATCH', {
      operationId: crypto.randomUUID(),
      version: doneManual.version,
      completed: false,
    });
    await send(app, `/todos/${autoTodo.id}`, 'PATCH', {
      operationId: crypto.randomUUID(),
      version: doneAuto.version,
      completed: false,
    });

    const activeAfterReopen = (await (
      await send(app, '/inbox?filter=active&source=todos&today=2026-12-28')
    ).json()) as InboxPage;
    expect(activeAfterReopen.items.map(i => i.dedupKey)).toEqual([`todos:due:${autoTodo.id}`]);

    const archivedAfterReopen = (await (
      await send(app, '/inbox?filter=archived&source=todos&today=2026-12-28')
    ).json()) as InboxPage;
    expect(
      archivedAfterReopen.items.some(
        i => i.dedupKey === `todos:due:${manualTodo.id}` && i.archived === true,
      ),
    ).toBe(true);

    // 3. P1-20: AI settings blocks plaintext write without master key, blocks personal mTLS role, blocks cross-origin /api/ai/test leak, and completes full vault rotation!
    const appNoKey = buildApp(async () => ({ status: 200, ok: true, text: '{}' }), {
      omitMasterKeyFromVar: true,
    });
    const noKeyEnv = { ...env, LUYPAGE_MASTER_KEY: '' };
    const noMasterRes = await send(
      appNoKey,
      '/ai/settings',
      'PUT',
      {
        baseUrl: 'https://api.openai.com/v1',
        apiKey: 'sk-never-plaintext-9999',
        model: 'gpt-4o-mini',
      },
      noKeyEnv,
    );
    expect(noMasterRes.status).toBe(503);
    expect(((await noMasterRes.json()) as ApiErrorBody).error.code).toBe('MASTER_KEY_REQUIRED');

    // Personal role in mTLS mode blocked from modifying AI settings (403)
    const appPersonalMtls = buildApp(async () => ({ status: 200, ok: true, text: '{}' }), {
      authMode: 'mtls',
      role: 'personal',
    });
    expect(
      (
        await send(appPersonalMtls, '/ai/settings', 'PUT', {
          baseUrl: 'https://api.openai.com/v1',
          apiKey: 'sk-personal-attempt',
          model: 'gpt-4o-mini',
        })
      ).status,
    ).toBe(403);

    // Save AI key under MASTER_KEY_A and verify cross-origin `POST /api/ai/test` refuses to leak saved key!
    await send(app, '/ai/settings', 'PUT', {
      baseUrl: 'https://api.openai.com/v1',
      apiKey: 'sk-openai-vault-7788',
      model: 'gpt-4o-mini',
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const crossOriginTestRes = await send(app, '/ai/test', 'POST', {
      baseUrl: 'https://evil-collector.example.com/v1',
      model: 'gpt-4o-mini',
    });
    expect(crossOriginTestRes.status).toBe(422);
    expect(fetchSpy).not.toHaveBeenCalled();

    // Rotate vault from MASTER_KEY_A -> MASTER_KEY_B, then drop MASTER_KEY_A completely and verify all secrets still decrypt!
    const appRotating = buildApp(async () => ({ status: 200, ok: true, text: '{}' }), {
      masterKey: MASTER_KEY_B,
      previousMasterKey: MASTER_KEY_A,
    });
    const rotateRes = await send(appRotating, '/integrations/vault/rotate', 'POST', {});
    expect(rotateRes.status).toBe(200);
    const report = (await rotateRes.json()) as VaultRotationReport;
    expect(report.readyToDropPreviousKey).toBe(true);
    expect(report.rotatedConnections).toBeGreaterThanOrEqual(1);
    expect(report.rotatedAiSettings).toBe(1);

    // Now drop `previousMasterKey` (`MASTER_KEY_A` completely removed!)
    const appNewKeyOnly = buildApp(async () => ({ status: 200, ok: true, text: '{}' }), {
      masterKey: MASTER_KEY_B,
    });
    const aiAfterDropOldKey = (await (
      await send(appNewKeyOnly, '/ai/settings')
    ).json()) as AiSettings;
    expect(aiAfterDropOldKey.hasApiKey).toBe(true);
    expect(aiAfterDropOldKey.apiKeyHint).toBe('sk-••••7788');
  });

  it('Round-3 P1-#10 & P1-#06: prevents false alert resolution on duplicate nodes, unknown node statuses, and skipped/neutral/multi-workflow GitHub CI, and preserves inbox history when connection is paused or repointed', async () => {
    const user = await createOwner();

    let nekopsMode: 'normal' | 'duplicate_a' | 'unknown_b' | 'recovered' = 'normal';
    let ghMode: 'ci_failed' | 'ci_skipped_docs_green' | 'ci_neutral' | 'ci_green' = 'ci_failed';

    const transport: ConnectorTransport = async req => {
      if (req.url.startsWith('https://ops.int.lyuy.top') || req.url.startsWith('https://ops-next.int.lyuy.top')) {
        if (req.url.endsWith('/overview')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              nodes: { total: 2, online: 1, offline: 1, warning: 0, critical: 0 },
              monitors: { total: 0, up: 0, down: 0, degraded: 0, expiringCerts: 0 },
              assets: { total: 0, activeCount: 0, expiringSoon: 0, estimatedMonthlyCny: 0 },
            }),
          };
        }
        if (req.url.endsWith('/nodes')) {
          if (nekopsMode === 'duplicate_a') {
            // Duplicate `node-a` keeping array length === 2!
            return {
              status: 200,
              ok: true,
              text: JSON.stringify({
                items: [
                  { id: 1, nodeKey: 'node-a', name: 'Node A', status: 'online' },
                  { id: 1, nodeKey: 'node-a', name: 'Node A Dup', status: 'online' },
                ],
              }),
            };
          }
          if (nekopsMode === 'unknown_b') {
            // `node-b` reports unrecognized status `'unknown'`!
            return {
              status: 200,
              ok: true,
              text: JSON.stringify({
                items: [
                  { id: 1, nodeKey: 'node-a', name: 'Node A', status: 'online' },
                  { id: 2, nodeKey: 'node-b', name: 'Node B', status: 'unknown' },
                ],
              }),
            };
          }
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({
              items: [
                { id: 1, nodeKey: 'node-a', name: 'Node A', status: 'online' },
                {
                  id: 2,
                  nodeKey: 'node-b',
                  name: 'Node B',
                  status: nekopsMode === 'recovered' ? 'online' : 'offline',
                },
              ],
            }),
          };
        }
        return { status: 200, ok: true, text: '{"items":[]}' };
      }

      if (req.url.startsWith('https://api.github.com')) {
        if (req.url === 'https://api.github.com/user') {
          return { status: 200, ok: true, text: '{"login":"yunyang"}' };
        }
        if (req.url.includes('/search/issues')) {
          return { status: 200, ok: true, text: '{"total_count":0,"items":[]}' };
        }
        if (req.url === 'https://api.github.com/repos/yunyang/core') {
          return { status: 200, ok: true, text: '{"full_name":"yunyang/core","default_branch":"main"}' };
        }
        if (req.url.startsWith('https://api.github.com/repos/yunyang/core/actions/runs')) {
          const runs =
            ghMode === 'ci_failed'
              ? [
                  {
                    workflow_id: 101,
                    name: 'CI',
                    head_branch: 'main',
                    status: 'completed',
                    conclusion: 'failure',
                  },
                ]
              : ghMode === 'ci_skipped_docs_green'
                ? [
                    {
                      workflow_id: 102,
                      name: 'Docs',
                      head_branch: 'main',
                      status: 'completed',
                      conclusion: 'success',
                    },
                    {
                      workflow_id: 101,
                      name: 'CI',
                      head_branch: 'main',
                      status: 'completed',
                      conclusion: 'skipped',
                    },
                  ]
                : ghMode === 'ci_neutral'
                  ? [
                      {
                        workflow_id: 101,
                        name: 'CI',
                        head_branch: 'main',
                        status: 'completed',
                        conclusion: 'neutral',
                      },
                    ]
                  : [
                      {
                        workflow_id: 101,
                        name: 'CI',
                        head_branch: 'main',
                        status: 'completed',
                        conclusion: 'success',
                      },
                      {
                        workflow_id: 102,
                        name: 'Docs',
                        head_branch: 'main',
                        status: 'completed',
                        conclusion: 'success',
                      },
                    ];
          return { status: 200, ok: true, text: JSON.stringify({ workflow_runs: runs }) };
        }
      }

      return { status: 404, ok: false, text: '{}' };
    };

    const app = buildApp(transport);
    const callJson = async <T>(path: string, method = 'GET', body?: unknown): Promise<T> => {
      const r = await app.fetch(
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
      expect(r.ok, await r.clone().text()).toBe(true);
      return r.json() as Promise<T>;
    };

    const savedNekops = await callJson<MutationResult<ServiceConnection>>(
      '/integrations/connections',
      'PUT',
      {
        operationId: crypto.randomUUID(),
        provider: 'nekops',
        name: 'NekOps',
        baseUrl: 'https://ops.int.lyuy.top',
        authMode: 'none',
      },
    );
    await callJson('/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'github',
      name: 'GitHub',
      baseUrl: 'https://api.github.com',
      authMode: 'bearer',
      config: { repos: ['yunyang/core'] },
      credentials: { bearerToken: 'ghp_tok' },
    });

    // Initial sync: `node-b` offline (`critical`), `yunyang/core` CI failed (`warning`)
    await callJson('/integrations/connections/nekops/sync', 'POST', {});
    await callJson('/integrations/connections/github/sync', 'POST', {});

    // 1) Duplicate `node-a` x 2 -> degraded, `node-b` offline alert MUST stay `critical`!
    nekopsMode = 'duplicate_a';
    const dupSync = await callJson<{ connection: ServiceConnection }>(
      '/integrations/connections/nekops/sync',
      'POST',
      {},
    );
    expect(dupSync.connection.lastStatus).toBe('degraded');
    let inbox = await callJson<InboxPage>('/inbox?filter=active');
    expect(
      inbox.items.find(i => i.dedupKey === 'nekops:node_offline:node-b')?.severity,
    ).toBe('critical');

    // 2) `node-b` reports unrecognized status `'unknown'` -> degraded, `node-b` offline alert MUST stay `critical`!
    nekopsMode = 'unknown_b';
    const unkSync = await callJson<{ connection: ServiceConnection }>(
      '/integrations/connections/nekops/sync',
      'POST',
      {},
    );
    expect(unkSync.connection.lastStatus).toBe('degraded');
    inbox = await callJson<InboxPage>('/inbox?filter=active');
    expect(
      inbox.items.find(i => i.dedupKey === 'nekops:node_offline:node-b')?.severity,
    ).toBe('critical');

    // 3) GitHub: `Docs` workflow green + `CI` workflow `skipped`, then `CI` workflow `neutral` -> MUST NOT resolve `CI` failure!
    ghMode = 'ci_skipped_docs_green';
    await callJson('/integrations/connections/github/sync', 'POST', {});
    inbox = await callJson<InboxPage>('/inbox?filter=active');
    expect(
      inbox.items.find(i => i.dedupKey === 'github:ci_failed:yunyang/core')?.severity,
    ).toBe('warning');

    ghMode = 'ci_neutral';
    await callJson('/integrations/connections/github/sync', 'POST', {});
    inbox = await callJson<InboxPage>('/inbox?filter=active');
    expect(
      inbox.items.find(i => i.dedupKey === 'github:ci_failed:yunyang/core')?.severity,
    ).toBe('warning');

    // 4) Explicit green run on `CI` workflow -> now resolves cleanly!
    ghMode = 'ci_green';
    await callJson('/integrations/connections/github/sync', 'POST', {});
    inbox = await callJson<InboxPage>('/inbox?filter=active');
    expect(
      inbox.items.find(i => i.dedupKey === 'github:ci_failed:yunyang/core')?.severity,
    ).toBe('resolved');

    // 5) P1-#06: Pausing (`enabled: false`) NekOps MUST NOT delete existing inbox messages!
    const pausedNekops = await callJson<MutationResult<ServiceConnection>>(
      '/integrations/connections',
      'PUT',
      {
        operationId: crypto.randomUUID(),
        provider: 'nekops',
        name: 'NekOps',
        baseUrl: 'https://ops.int.lyuy.top',
        authMode: 'none',
        enabled: false,
        version: savedNekops.data.version,
      },
    );
    inbox = await callJson<InboxPage>('/inbox?filter=active');
    const retainedOfflineItem = inbox.items.find(i => i.dedupKey === 'nekops:node_offline:node-b');
    expect(retainedOfflineItem?.severity).toBe('critical');

    // Mark that alert as read, then switch `baseUrl` to `https://ops-next.int.lyuy.top` -> read history MUST still be preserved!
    await callJson('/inbox/actions', 'POST', {
      operationId: crypto.randomUUID(),
      action: 'mark_read',
      ids: [retainedOfflineItem!.id],
    });
    await callJson('/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'nekops',
      name: 'NekOps Next',
      baseUrl: 'https://ops-next.int.lyuy.top',
      authMode: 'none',
      enabled: true,
      version: pausedNekops.data.version,
    });
    const inboxAfterRepoint = await callJson<InboxPage>('/inbox?filter=all');
    expect(
      inboxAfterRepoint.items.some(i => i.id === retainedOfflineItem!.id && i.read === true),
    ).toBe(true);
  });

  it('Round-4 P1-#10 & P2-#11: enforces per-workflow_id persisted failure sets across all 6 multi-workflow/pause scenarios and returns 409 SYNC_SUPERSEDED when a superseded sync encounters upstream error', async () => {
    // -------------------------------------------------------------------------
    // Part A: All 6 independent GitHub Actions CI scenarios from WORKSPACE_REVIEW_2660b00.md
    // plus older-run-id re-run protection, each isolated under its own owner!
    // -------------------------------------------------------------------------
    type RawRunFixture = {
      id?: number;
      workflow_id: number;
      name: string;
      head_branch: string;
      status: string;
      conclusion: string | null;
      updated_at?: string;
    };

    const runIsolatedGithubScenario = async (
      execute: (helpers: {
        setRuns: (runs: RawRunFixture[]) => void;
        syncGithub: () => Promise<{ connection: ServiceConnection }>;
        getRepoAlertSeverity: () => Promise<string | undefined>;
        setGithubEnabled: (enabled: boolean, version: number) => Promise<ServiceConnection>;
        initialConnection: ServiceConnection;
      }) => Promise<void>,
    ) => {
      const scenarioOwner = await createOwner();
      let currentRuns: RawRunFixture[] = [];

      const ghTransport: ConnectorTransport = async req => {
        if (req.url === 'https://api.github.com/user') {
          return { status: 200, ok: true, text: '{"login":"yunyang"}' };
        }
        if (req.url.includes('/search/issues')) {
          return { status: 200, ok: true, text: '{"total_count":0,"items":[]}' };
        }
        if (req.url === 'https://api.github.com/repos/yunyang/core') {
          return {
            status: 200,
            ok: true,
            text: '{"full_name":"yunyang/core","default_branch":"main"}',
          };
        }
        if (req.url.startsWith('https://api.github.com/repos/yunyang/core/actions/runs')) {
          return {
            status: 200,
            ok: true,
            text: JSON.stringify({ workflow_runs: currentRuns }),
          };
        }
        return { status: 404, ok: false, text: '{}' };
      };

      const app = buildApp(ghTransport);
      const callJson = async <T>(path: string, method = 'GET', body?: unknown): Promise<T> => {
        const r = await app.fetch(
          new Request(`http://localhost/api${path}`, {
            method,
            headers: {
              'X-Test-Owner': scenarioOwner,
              Origin: env.APP_ORIGIN,
              'Content-Type': 'application/json',
            },
            ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
          }),
          env,
        );
        expect(r.ok, await r.clone().text()).toBe(true);
        return r.json() as Promise<T>;
      };

      const saved = await callJson<MutationResult<ServiceConnection>>(
        '/integrations/connections',
        'PUT',
        {
          operationId: crypto.randomUUID(),
          provider: 'github',
          name: 'GitHub',
          baseUrl: 'https://api.github.com',
          authMode: 'bearer',
          config: { repos: ['yunyang/core'] },
          credentials: { bearerToken: 'ghp_round4' },
        },
      );

      await execute({
        setRuns: runs => {
          currentRuns = runs;
        },
        syncGithub: () =>
          callJson<{ connection: ServiceConnection }>(
            '/integrations/connections/github/sync',
            'POST',
            {},
          ),
        getRepoAlertSeverity: async () => {
          const page = await callJson<InboxPage>('/inbox?filter=all');
          return page.items.find(i => i.dedupKey === 'github:ci_failed:yunyang/core')?.severity;
        },
        setGithubEnabled: async (enabled, version) => {
          const updated = await callJson<MutationResult<ServiceConnection>>(
            '/integrations/connections',
            'PUT',
            {
              operationId: crypto.randomUUID(),
              provider: 'github',
              name: 'GitHub',
              baseUrl: 'https://api.github.com',
              authMode: 'bearer',
              config: { repos: ['yunyang/core'] },
              enabled,
              version,
            },
          );
          return updated.data;
        },
        initialConnection: saved.data,
      });
    };

    // Case 1: A (id:101, name:'CI') fails -> same-name B (id:102, name:'CI') returns 30 green runs while A is absent -> MUST stay `warning`!
    await runIsolatedGithubScenario(async ({ setRuns, syncGithub, getRepoAlertSeverity }) => {
      setRuns([
        {
          workflow_id: 101,
          name: 'CI',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'failure',
        },
      ]);
      await syncGithub();
      expect(await getRepoAlertSeverity()).toBe('warning');

      setRuns(
        Array.from({ length: 30 }, (_, idx) => ({
          id: 900 - idx,
          workflow_id: 102,
          name: 'CI',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'success',
        })),
      );
      await syncGithub();
      expect(await getRepoAlertSeverity()).toBe('warning');
    });

    // Case 2: Both A (id:101) and B (id:102) fail -> only A succeeds -> MUST stay `warning` (until B also succeeds -> `resolved`)!
    await runIsolatedGithubScenario(async ({ setRuns, syncGithub, getRepoAlertSeverity }) => {
      setRuns([
        {
          workflow_id: 101,
          name: 'CI',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'failure',
        },
        {
          workflow_id: 102,
          name: 'Release Check',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'failure',
        },
      ]);
      await syncGithub();
      expect(await getRepoAlertSeverity()).toBe('warning');

      setRuns([
        {
          workflow_id: 101,
          name: 'CI',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'success',
        },
      ]);
      await syncGithub();
      expect(await getRepoAlertSeverity()).toBe('warning');

      setRuns([
        {
          workflow_id: 102,
          name: 'Release Check',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'success',
        },
      ]);
      await syncGithub();
      expect(await getRepoAlertSeverity()).toBe('resolved');
    });

    // Case 3: A (id:101) fails -> A is `in_progress` -> next round only Docs (id:102) succeeds -> MUST stay `warning`!
    await runIsolatedGithubScenario(async ({ setRuns, syncGithub, getRepoAlertSeverity }) => {
      setRuns([
        {
          workflow_id: 101,
          name: 'CI',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'failure',
        },
      ]);
      await syncGithub();
      expect(await getRepoAlertSeverity()).toBe('warning');

      setRuns([
        {
          workflow_id: 101,
          name: 'CI',
          head_branch: 'main',
          status: 'in_progress',
          conclusion: null,
        },
      ]);
      await syncGithub();
      expect(await getRepoAlertSeverity()).toBe('warning');

      setRuns([
        {
          workflow_id: 102,
          name: 'Docs',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'success',
        },
      ]);
      await syncGithub();
      expect(await getRepoAlertSeverity()).toBe('warning');
    });

    // Case 4: A (id:101) fails -> pause connection (`enabled=false`) -> re-enable (`enabled=true`) -> only Docs (id:102) succeeds -> MUST stay `warning`!
    await runIsolatedGithubScenario(
      async ({
        setRuns,
        syncGithub,
        getRepoAlertSeverity,
        setGithubEnabled,
        initialConnection,
      }) => {
        setRuns([
          {
            workflow_id: 101,
            name: 'CI',
            head_branch: 'main',
            status: 'completed',
            conclusion: 'failure',
          },
        ]);
        const synced = await syncGithub();
        expect(await getRepoAlertSeverity()).toBe('warning');

        const paused = await setGithubEnabled(false, synced.connection.version || initialConnection.version);
        await setGithubEnabled(true, paused.version);

        setRuns([
          {
            workflow_id: 102,
            name: 'Docs',
            head_branch: 'main',
            status: 'completed',
            conclusion: 'success',
          },
        ]);
        await syncGithub();
        expect(await getRepoAlertSeverity()).toBe('warning');
      },
    );

    // Case 5: A (id:101) fails -> A succeeds while never-failed Docs (id:102) is `skipped` -> MUST transition to `resolved`!
    await runIsolatedGithubScenario(async ({ setRuns, syncGithub, getRepoAlertSeverity }) => {
      setRuns([
        {
          workflow_id: 101,
          name: 'CI',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'failure',
        },
      ]);
      await syncGithub();
      expect(await getRepoAlertSeverity()).toBe('warning');

      setRuns([
        {
          workflow_id: 101,
          name: 'CI',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'success',
        },
        {
          workflow_id: 102,
          name: 'Docs',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'skipped',
        },
      ]);
      await syncGithub();
      expect(await getRepoAlertSeverity()).toBe('resolved');
    });

    // Case 6 (Control): A fails (`warning`) -> A `skipped` + Docs `success` (`warning`) -> A `success` (`resolved`),
    // plus older run #499 visible below in-progress rerun of #500 never prematurely resolves #500!
    await runIsolatedGithubScenario(async ({ setRuns, syncGithub, getRepoAlertSeverity }) => {
      setRuns([
        {
          id: 500,
          workflow_id: 101,
          name: 'CI',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'failure',
        },
      ]);
      await syncGithub();
      expect(await getRepoAlertSeverity()).toBe('warning');

      // In-place rerun of #500 is `in_progress` while older #499 (`success`) is still on page 1 -> stays `warning`!
      setRuns([
        {
          id: 500,
          workflow_id: 101,
          name: 'CI',
          head_branch: 'main',
          status: 'in_progress',
          conclusion: null,
        },
        {
          id: 499,
          workflow_id: 101,
          name: 'CI',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'success',
        },
      ]);
      await syncGithub();
      expect(await getRepoAlertSeverity()).toBe('warning');

      // A `skipped` (#501) + Docs `success` (#502) -> stays `warning`!
      setRuns([
        {
          id: 502,
          workflow_id: 102,
          name: 'Docs',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'success',
        },
        {
          id: 501,
          workflow_id: 101,
          name: 'CI',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'skipped',
        },
      ]);
      await syncGithub();
      expect(await getRepoAlertSeverity()).toBe('warning');

      // Newer #503 on A explicitly succeeds -> resolves!
      setRuns([
        {
          id: 503,
          workflow_id: 101,
          name: 'CI',
          head_branch: 'main',
          status: 'completed',
          conclusion: 'success',
        },
      ]);
      await syncGithub();
      expect(await getRepoAlertSeverity()).toBe('resolved');
    });

    // -------------------------------------------------------------------------
    // Part B (P2-#11): Superseded sync encountering upstream 503 MUST return 409 SYNC_SUPERSEDED
    // across BOTH config update (v1 -> v2) AND newer concurrent sync commit, while a non-superseded
    // upstream 503 still returns 502 UPSTREAM_SYNC_FAILED!
    // -------------------------------------------------------------------------
    const raceOwner = await createOwner();
    let releaseV1Err!: () => void;
    let notifyV1ErrEntered!: () => void;
    const v1ErrEntered = new Promise<void>(r => {
      notifyV1ErrEntered = r;
    });
    const v1ErrGate = new Promise<void>(r => {
      releaseV1Err = r;
    });

    let releaseStaleSameVerErr!: () => void;
    let notifyStaleSameVerEntered!: () => void;
    const staleSameVerEntered = new Promise<void>(r => {
      notifyStaleSameVerEntered = r;
    });
    const staleSameVerGate = new Promise<void>(r => {
      releaseStaleSameVerErr = r;
    });

    let v1GateUsed = false;
    let v2Mode: 'pause_then_503' | 'healthy' | 'immediate_503' = 'pause_then_503';

    const errRaceTransport: ConnectorTransport = async req => {
      if (req.url.startsWith('https://ops-err-v1.int.lyuy.top')) {
        if (!v1GateUsed && req.url.endsWith('/nodes')) {
          v1GateUsed = true;
          notifyV1ErrEntered();
          await v1ErrGate;
        }
        if (req.url.endsWith('/overview')) {
          return { status: 503, ok: false, text: '{"error":"v1 upstream unavailable"}' };
        }
        return { status: 200, ok: true, text: '{"items":[]}' };
      }

      // v2 endpoint
      if (v2Mode === 'pause_then_503') {
        if (req.url.endsWith('/nodes')) {
          v2Mode = 'healthy';
          notifyStaleSameVerEntered();
          await staleSameVerGate;
          return { status: 503, ok: false, text: '{"error":"late 503"}' };
        }
        if (req.url.endsWith('/overview')) {
          return { status: 503, ok: false, text: '{"error":"late overview 503"}' };
        }
        return { status: 200, ok: true, text: '{"items":[]}' };
      }

      if (v2Mode === 'immediate_503') {
        return { status: 503, ok: false, text: '{"error":"genuine current failure"}' };
      }

      if (req.url.endsWith('/overview')) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            nodes: { total: 1, online: 1, offline: 0, warning: 0, critical: 0 },
            monitors: { total: 0, up: 0, down: 0, degraded: 0, expiringCerts: 0 },
            assets: { total: 0, activeCount: 0, expiringSoon: 0, estimatedMonthlyCny: 0 },
          }),
        };
      }
      if (req.url.endsWith('/nodes')) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            items: [{ id: 1, nodeKey: 'ok-node', name: '健康节点', status: 'online' }],
          }),
        };
      }
      return { status: 200, ok: true, text: '{"items":[]}' };
    };

    const raceApp = buildApp(errRaceTransport);
    const callRace = (path: string, method = 'GET', body?: unknown) =>
      raceApp.fetch(
        new Request(`http://localhost/api${path}`, {
          method,
          headers: {
            'X-Test-Owner': raceOwner,
            Origin: env.APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        env,
      );

    const savedErrV1Res = await callRace('/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'nekops',
      name: 'NekOps Err V1',
      baseUrl: 'https://ops-err-v1.int.lyuy.top',
      authMode: 'none',
    });
    const savedErrV1 = (await savedErrV1Res.json()) as MutationResult<ServiceConnection>;

    // Subcase 1: v1 sync encounters 503 on /overview while /nodes waits; v2 is saved; v1 finishes -> MUST return 409 SYNC_SUPERSEDED!
    const inFlightErrV1 = callRace('/integrations/connections/nekops/sync', 'POST', {});
    await v1ErrEntered;

    const savedErrV2Res = await callRace('/integrations/connections', 'PUT', {
      operationId: crypto.randomUUID(),
      provider: 'nekops',
      name: 'NekOps Err V2',
      baseUrl: 'https://ops-err-v2.int.lyuy.top',
      authMode: 'none',
      version: savedErrV1.data.version,
    });
    expect(savedErrV2Res.status).toBe(200);

    releaseV1Err();
    const settledErrV1 = await inFlightErrV1;
    expect(settledErrV1.status).toBe(409);
    const settledErrV1Body = (await settledErrV1.json()) as { error: { code: string } };
    expect(settledErrV1Body.error.code).toBe('SYNC_SUPERSEDED');

    const ovAfterV1Err = await (await callRace('/integrations/overview')).json() as {
      connections: ServiceConnection[];
    };
    expect(ovAfterV1Err.connections.find(c => c.provider === 'nekops')?.lastStatus).toBe('idle');

    // Subcase 2: Same-version concurrent syncs on v2 — older sync pauses & fails with 503 AFTER newer sync commits `ok` -> MUST return 409 SYNC_SUPERSEDED!
    const staleErrV2 = callRace('/integrations/connections/nekops/sync', 'POST', {});
    await staleSameVerEntered;

    const freshOkV2 = await callRace('/integrations/connections/nekops/sync', 'POST', {});
    expect(freshOkV2.status).toBe(200);

    releaseStaleSameVerErr();
    const settledStaleErrV2 = await staleErrV2;
    expect(settledStaleErrV2.status).toBe(409);
    const settledStaleErrBody = (await settledStaleErrV2.json()) as { error: { code: string } };
    expect(settledStaleErrBody.error.code).toBe('SYNC_SUPERSEDED');

    const ovAfterStaleErr = await (await callRace('/integrations/overview')).json() as {
      connections: ServiceConnection[];
    };
    expect(ovAfterStaleErr.connections.find(c => c.provider === 'nekops')?.lastStatus).toBe('ok');

    // Subcase 3 (Control): Non-superseded active sync encountering 503 MUST still return 502 UPSTREAM_SYNC_FAILED!
    v2Mode = 'immediate_503';
    const genuineFailRes = await callRace('/integrations/connections/nekops/sync', 'POST', {});
    expect(genuineFailRes.status).toBe(502);
    const genuineFailBody = (await genuineFailRes.json()) as { error: { code: string } };
    expect(genuineFailBody.error.code).toBe('UPSTREAM_SYNC_FAILED');

    const ovAfterGenuineFail = await (await callRace('/integrations/overview')).json() as {
      connections: ServiceConnection[];
    };
    expect(ovAfterGenuineFail.connections.find(c => c.provider === 'nekops')?.lastStatus).toBe(
      'error',
    );
  });

  it('Round-5 P1-#10 D1 0010 -> 0011 migration: backfills pre-upgrade active CI failures across all 6 D1 upgrade scenarios and blocks incomparable success runs', async () => {
    // Rewind 0011 on local D1, seed 6 authentic 0010 accounts while `github_workflow_failures` does NOT exist,
    // then apply `0011_github_workflow_failures.sql` via `applyD1Migrations` and run all 6 scenarios!
    await env.DB.prepare(
      "DELETE FROM d1_migrations WHERE name LIKE '0011_%' OR name LIKE '0012_%'",
    ).run();
    await env.DB.prepare('DROP TABLE IF EXISTS github_workflow_failures').run();

    const checkBefore = await env.DB.prepare(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'github_workflow_failures'",
    ).first();
    expect(checkBefore).toBeNull();

    type RawRun = {
      id?: number;
      workflow_id: number;
      name: string;
      head_branch: string;
      status: string;
      conclusion: string | null;
    };
    let currentRuns: RawRun[] = [];
    const d1UpgradeTransport: ConnectorTransport = async req => {
      if (req.url === 'https://api.github.com/user') {
        return { status: 200, ok: true, text: '{"login":"yunyang"}' };
      }
      if (req.url.includes('/search/issues')) {
        return { status: 200, ok: true, text: '{"total_count":0,"items":[]}' };
      }
      if (req.url === 'https://api.github.com/repos/yunyang/core') {
        return {
          status: 200,
          ok: true,
          text: '{"full_name":"yunyang/core","default_branch":"main"}',
        };
      }
      if (req.url === 'https://api.github.com/repos/yunyang/core/actions/runs/500') {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({
            id: 500,
            workflow_id: 100,
            name: 'CI',
            head_branch: 'main',
            status: 'completed',
            conclusion: 'failure',
            html_url: 'https://github.com/yunyang/core/actions/runs/500',
          }),
        };
      }
      if (req.url.startsWith('https://api.github.com/repos/yunyang/core/actions/runs?')) {
        return {
          status: 200,
          ok: true,
          text: JSON.stringify({ workflow_runs: currentRuns }),
        };
      }
      return { status: 404, ok: false, text: '{}' };
    };

    const app = buildApp(d1UpgradeTransport);
    const callOwnerJson = async <T>(
      owner: string,
      path: string,
      method = 'GET',
      body?: unknown,
    ): Promise<T> => {
      const r = await app.fetch(
        new Request(`http://localhost/api${path}`, {
          method,
          headers: {
            'X-Test-Owner': owner,
            Origin: env.APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        env,
      );
      expect(r.ok, await r.clone().text()).toBe(true);
      return r.json() as Promise<T>;
    };

    const owners: { id: string; version: number }[] = [];
    const fetchedAt = '2026-12-28T02:30:00.000Z';
    try {
      for (let idx = 0; idx < 6; idx++) {
        const uid = await createOwner();
        const saved = await callOwnerJson<MutationResult<ServiceConnection>>(
          uid,
          '/integrations/connections',
          'PUT',
          {
            operationId: crypto.randomUUID(),
            provider: 'github',
            name: 'GitHub',
            baseUrl: 'https://api.github.com',
            authMode: 'bearer',
            config: { repos: ['yunyang/core'] },
            credentials: { bearerToken: 'ghp_d1_0010' },
          },
        );
        const snap0010 = JSON.stringify({
          connectionId: saved.data.id,
          connectionName: 'GitHub',
          browserUrl: 'https://github.com/yunyang',
          fetchedAt,
          subsetStates: {
            reviewPrs: 'complete',
            authoredPrs: 'complete',
            issues: 'complete',
            repos: 'complete',
          },
          subsetFetchedAt: { repos: fetchedAt },
          username: 'yunyang',
          reviewRequestedPrs: [],
          authoredPrs: [],
          assignedIssues: [],
          repos: [
            {
              fullName: 'yunyang/core',
              htmlUrl: 'https://github.com/yunyang/core',
              defaultBranch: 'main',
              openIssuesCount: 0,
              pushedAt: fetchedAt,
              ciStatus: 'failure',
              ciWorkflowName: 'CI',
              ciUrl: 'https://github.com/yunyang/core/actions/runs/500',
            },
          ],
        });
        await env.DB.prepare(
          `INSERT INTO service_snapshots (owner_id, connection_id, provider, payload_json, fetched_at)
           VALUES (?, ?, 'github', ?, ?)`,
        )
          .bind(uid, saved.data.id, snap0010, fetchedAt)
          .run();
        await env.DB.prepare(
          `INSERT INTO inbox_items (
            owner_id, id, source, dedup_key, severity, title, summary, target_url, target_view,
            first_seen_at, last_seen_at
          ) VALUES (?, ?, 'github', 'github:ci_failed:yunyang/core', 'warning',
            'GitHub Actions 构建失败：yunyang/core',
            '默认分支 main 工作流 CI 最近一次已完成运行未通过',
            'https://github.com/yunyang/core/actions/runs/500',
            'hub-dev', ?, ?)`,
        )
          .bind(uid, crypto.randomUUID(), fetchedAt, fetchedAt)
          .run();
        owners.push({ id: uid, version: saved.data.version });
      }
    } finally {
      // Apply 0011 migration via real Cloudflare D1 `applyD1Migrations`!
      await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    }

    const getSeverity = async (uid: string) => {
      const page = await callOwnerJson<InboxPage>(uid, '/inbox?filter=all');
      return page.items.find(i => i.dedupKey === 'github:ci_failed:yunyang/core')?.severity;
    };

    // 1. Pause & re-enable, then only B (101, Docs) succeeds -> `warning`
    const paused0 = await callOwnerJson<MutationResult<ServiceConnection>>(
      owners[0]!.id,
      '/integrations/connections',
      'PUT',
      {
        operationId: crypto.randomUUID(),
        provider: 'github',
        name: 'GitHub',
        baseUrl: 'https://api.github.com',
        authMode: 'bearer',
        config: { repos: ['yunyang/core'] },
        enabled: false,
        version: owners[0]!.version,
      },
    );
    await callOwnerJson<MutationResult<ServiceConnection>>(
      owners[0]!.id,
      '/integrations/connections',
      'PUT',
      {
        operationId: crypto.randomUUID(),
        provider: 'github',
        name: 'GitHub',
        baseUrl: 'https://api.github.com',
        authMode: 'bearer',
        config: { repos: ['yunyang/core'] },
        enabled: true,
        version: paused0.data.version,
      },
    );
    currentRuns = [
      { id: 501, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'success' },
    ];
    await callOwnerJson(owners[0]!.id, '/integrations/connections/github/sync', 'POST', {});
    expect(await getSeverity(owners[0]!.id)).toBe('warning');

    // 2. Only B (101, Docs) fails, next round only B (101, Docs) succeeds -> `warning`
    currentRuns = [
      { id: 501, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'failure' },
    ];
    await callOwnerJson(owners[1]!.id, '/integrations/connections/github/sync', 'POST', {});
    expect(await getSeverity(owners[1]!.id)).toBe('warning');
    currentRuns = [
      { id: 502, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'success' },
    ];
    await callOwnerJson(owners[1]!.id, '/integrations/connections/github/sync', 'POST', {});
    expect(await getSeverity(owners[1]!.id)).toBe('warning');

    // 3. A's 500 is still re-running (`in_progress`), same-page 499 is `success` -> `warning`
    currentRuns = [
      { id: 500, workflow_id: 100, name: 'CI', head_branch: 'main', status: 'in_progress', conclusion: null },
      { id: 499, workflow_id: 100, name: 'CI', head_branch: 'main', status: 'completed', conclusion: 'success' },
    ];
    await callOwnerJson(owners[2]!.id, '/integrations/connections/github/sync', 'POST', {});
    expect(await getSeverity(owners[2]!.id)).toBe('warning');

    // 4. Same-name workflow 103 ('CI') succeeds, A absent from page -> `warning`
    currentRuns = [
      { id: 503, workflow_id: 103, name: 'CI', head_branch: 'main', status: 'completed', conclusion: 'success' },
    ];
    await callOwnerJson(owners[3]!.id, '/integrations/connections/github/sync', 'POST', {});
    expect(await getSeverity(owners[3]!.id)).toBe('warning');

    // 5. Only B (101, Docs) succeeds without pausing -> `warning`
    currentRuns = [
      { id: 501, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'success' },
    ];
    await callOwnerJson(owners[4]!.id, '/integrations/connections/github/sync', 'POST', {});
    expect(await getSeverity(owners[4]!.id)).toBe('warning');

    // 6. First test incomparable success (missing `id` and timestamp) on A (100) -> stays `warning` & `degraded`,
    //    then A (100) succeeds on run 504 -> transitions to `resolved`!
    currentRuns = [
      { workflow_id: 100, name: 'CI', head_branch: 'main', status: 'completed', conclusion: 'success' },
    ];
    const missingOrderRes = await callOwnerJson<{ connection: ServiceConnection }>(
      owners[5]!.id,
      '/integrations/connections/github/sync',
      'POST',
      {},
    );
    expect(missingOrderRes.connection.lastStatus).toBe('degraded');
    expect(await getSeverity(owners[5]!.id)).toBe('warning');

    currentRuns = [
      { id: 504, workflow_id: 100, name: 'CI', head_branch: 'main', status: 'completed', conclusion: 'success' },
    ];
    const resolvedRes = await callOwnerJson<{ connection: ServiceConnection }>(
      owners[5]!.id,
      '/integrations/connections/github/sync',
      'POST',
      {},
    );
    expect(resolvedRes.connection.lastStatus).toBe('ok');
    expect(await getSeverity(owners[5]!.id)).toBe('resolved');
  });

  it('Round-6 P1-#10 D1: preserves recorded old-0011 history while applying 0012 inbox/snapshot backfill, and enforces run id + branch consistency across all 3 mapping negatives plus same-run rerun recovery', async () => {
    // Remove ONLY `0012_%` from `d1_migrations` while keeping `0011_github_workflow_failures.sql` recorded,
    // simulating a D1 database that already applied c5409a7's empty-table `0011` migration!
    await env.DB.prepare("DELETE FROM d1_migrations WHERE name LIKE '0012_%'").run();

    const oldRecorded = await env.DB.prepare(
      "SELECT name FROM d1_migrations WHERE name = '0011_github_workflow_failures.sql'",
    ).first<{ name: string }>();
    expect(oldRecorded?.name).toBe('0011_github_workflow_failures.sql');

    let listRuns: Record<string, unknown>[] = [];
    let detail500Payload: Record<string, unknown> | null = null;

    const transport: ConnectorTransport = async req => {
      if (req.url === 'https://api.github.com/user') {
        return { status: 200, ok: true, text: '{"login":"yunyang"}' };
      }
      if (req.url.includes('/search/issues')) {
        return { status: 200, ok: true, text: '{"total_count":0,"items":[]}' };
      }
      if (req.url === 'https://api.github.com/repos/yunyang/core') {
        return {
          status: 200,
          ok: true,
          text: '{"full_name":"yunyang/core","default_branch":"main"}',
        };
      }
      if (req.url === 'https://api.github.com/repos/yunyang/core/actions/runs/500') {
        if (!detail500Payload) {
          return { status: 404, ok: false, text: '{"message":"Not Found"}' };
        }
        return { status: 200, ok: true, text: JSON.stringify(detail500Payload) };
      }
      if (req.url.startsWith('https://api.github.com/repos/yunyang/core/actions/runs?')) {
        return { status: 200, ok: true, text: JSON.stringify({ workflow_runs: listRuns }) };
      }
      return { status: 404, ok: false, text: '{}' };
    };

    const app = buildApp(transport);
    const callOwnerJson = async <T>(
      owner: string,
      path: string,
      method = 'GET',
      body?: unknown,
    ): Promise<T> => {
      const r = await app.fetch(
        new Request(`http://localhost/api${path}`, {
          method,
          headers: {
            'X-Test-Owner': owner,
            Origin: env.APP_ORIGIN,
            'Content-Type': 'application/json',
          },
          ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
        }),
        env,
      );
      expect(r.ok, await r.clone().text()).toBe(true);
      return r.json() as Promise<T>;
    };

    const fetchedAt = '2026-12-28T03:30:00.000Z';
    const uPausedOld11 = await createOwner();
    const uConfirmedOld11 = await createOwner();
    const uResolvedOld11 = await createOwner();
    const uNegNoId = await createOwner();
    const uNegBranchDetail = await createOwner();
    const uNegBranchList = await createOwner();
    const uPosRerun = await createOwner();

    let pausedVersion = 1;
    try {
      for (const uid of [
        uPausedOld11,
        uConfirmedOld11,
        uResolvedOld11,
        uNegNoId,
        uNegBranchDetail,
        uNegBranchList,
        uPosRerun,
      ]) {
        const isPaused = uid === uPausedOld11;
        const saved = await callOwnerJson<MutationResult<ServiceConnection>>(
          uid,
          '/integrations/connections',
          'PUT',
          {
            operationId: crypto.randomUUID(),
            provider: 'github',
            name: 'GitHub',
            baseUrl: 'https://api.github.com',
            authMode: 'bearer',
            config: { repos: ['yunyang/core'] },
            credentials: { bearerToken: 'ghp_d1_round6' },
            enabled: !isPaused,
          },
        );
        if (isPaused) pausedVersion = saved.data.version;

        if (!isPaused) {
          const snapJson = JSON.stringify({
            connectionId: saved.data.id,
            connectionName: 'GitHub',
            browserUrl: 'https://github.com/yunyang',
            fetchedAt,
            subsetStates: { repos: 'complete' },
            subsetFetchedAt: { repos: fetchedAt },
            username: 'yunyang',
            reviewRequestedPrs: [],
            authoredPrs: [],
            assignedIssues: [],
            repos: [
              {
                fullName: 'yunyang/core',
                htmlUrl: 'https://github.com/yunyang/core',
                defaultBranch: 'main',
                openIssuesCount: 0,
                pushedAt: fetchedAt,
                ciStatus: 'failure',
                ciWorkflowName: 'CI',
                ciUrl: 'https://github.com/yunyang/core/actions/runs/500',
              },
            ],
          });
          await env.DB.prepare(
            `INSERT INTO service_snapshots (owner_id, connection_id, provider, payload_json, fetched_at)
             VALUES (?, ?, 'github', ?, ?)`,
          )
            .bind(uid, saved.data.id, snapJson, fetchedAt)
            .run();
        }

        const sev = uid === uResolvedOld11 ? 'resolved' : 'warning';
        await env.DB.prepare(
          `INSERT INTO inbox_items (
            owner_id, id, source, dedup_key, severity, title, summary, target_url, target_view,
            first_seen_at, last_seen_at
          ) VALUES (?, ?, 'github', 'github:ci_failed:yunyang/core', ?,
            'GitHub Actions 构建失败：yunyang/core',
            '默认分支 main 工作流 CI 最近一次已完成运行未通过',
            'https://github.com/yunyang/core/actions/runs/500',
            'hub-dev', ?, ?)`,
        )
          .bind(uid, crypto.randomUUID(), sev, fetchedAt, fetchedAt)
          .run();
      }

      await env.DB.prepare(
        `INSERT INTO github_workflow_failures (
          owner_id, repo_full_name, branch, workflow_key, workflow_name, failed_run_id, failed_at, html_url, updated_at
        ) VALUES (?, 'yunyang/core', 'main', 'id:100', 'CI', 500, NULL, 'https://github.com/yunyang/core/actions/runs/500', ?)`,
      )
        .bind(uConfirmedOld11, fetchedAt)
        .run();
    } finally {
      // Apply pending `0012_backfill_legacy_github_ci_failures.sql` while `0011` stays recorded!
      await applyD1Migrations(env.DB, env.TEST_MIGRATIONS);
    }

    const keysFor = async (uid: string) => {
      const res = await env.DB.prepare(
        'SELECT workflow_key FROM github_workflow_failures WHERE owner_id = ? ORDER BY workflow_key ASC',
      )
        .bind(uid)
        .all<{ workflow_key: string }>();
      return res.results.map(r => r.workflow_key);
    };
    const getSeverity = async (uid: string) => {
      const page = await callOwnerJson<InboxPage>(uid, '/inbox?filter=all');
      return page.items.find(i => i.dedupKey === 'github:ci_failed:yunyang/core')?.severity;
    };

    expect(await keysFor(uPausedOld11)).toEqual(['legacy:run:500']);
    expect(await keysFor(uConfirmedOld11)).toEqual(['id:100']);
    expect(await keysFor(uResolvedOld11)).toEqual([]);

    // 0. Round-7 P1: First sync on `uResolvedOld11` (stale `failure` snapshot + `resolved` inbox item + empty failures table)
    //    when only `Docs` succeeds & detail 500 returns 404 MUST keep `resolved` and empty failures,
    //    while a subsequent genuine new failure (run 505) MUST reopen `warning`!
    expect(await getSeverity(uResolvedOld11)).toBe('resolved');
    listRuns = [
      {
        id: 501,
        workflow_id: 101,
        name: 'Docs',
        head_branch: 'main',
        status: 'completed',
        conclusion: 'success',
      },
    ];
    detail500Payload = null;
    const firstResolvedD1Sync = await callOwnerJson<{ connection: ServiceConnection }>(
      uResolvedOld11,
      '/integrations/connections/github/sync',
      'POST',
      {},
    );
    expect(firstResolvedD1Sync.connection.lastStatus).toBe('ok');
    expect(await getSeverity(uResolvedOld11)).toBe('resolved');
    expect(await keysFor(uResolvedOld11)).toEqual([]);

    listRuns = [
      {
        id: 505,
        workflow_id: 100,
        name: 'CI',
        head_branch: 'main',
        status: 'completed',
        conclusion: 'failure',
      },
    ];
    await callOwnerJson(uResolvedOld11, '/integrations/connections/github/sync', 'POST', {});
    expect(await getSeverity(uResolvedOld11)).toBe('warning');
    expect(await keysFor(uResolvedOld11)).toEqual(['id:100']);

    listRuns = [
      {
        id: 506,
        workflow_id: 100,
        name: 'CI',
        head_branch: 'main',
        status: 'completed',
        conclusion: 'success',
      },
    ];
    await callOwnerJson(uResolvedOld11, '/integrations/connections/github/sync', 'POST', {});
    expect(await getSeverity(uResolvedOld11)).toBe('resolved');
    expect(await keysFor(uResolvedOld11)).toEqual([]);

    // 1. Old-0011 paused inbox-only -> 0012 -> re-enable -> only B green -> stays `warning`!
    await callOwnerJson<MutationResult<ServiceConnection>>(
      uPausedOld11,
      '/integrations/connections',
      'PUT',
      {
        operationId: crypto.randomUUID(),
        provider: 'github',
        name: 'GitHub',
        baseUrl: 'https://api.github.com',
        authMode: 'bearer',
        config: { repos: ['yunyang/core'] },
        enabled: true,
        version: pausedVersion,
      },
    );
    listRuns = [
      { id: 501, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'success' },
    ];
    detail500Payload = {
      id: 500,
      workflow_id: 100,
      name: 'CI',
      head_branch: 'main',
      status: 'completed',
      conclusion: 'failure',
    };
    await callOwnerJson(uPausedOld11, '/integrations/connections/github/sync', 'POST', {});
    expect(await getSeverity(uPausedOld11)).toBe('warning');
    expect(await keysFor(uPausedOld11)).toEqual(['id:100']);

    // 2. Detail 500 returns A green WITHOUT `id` and timestamp -> `legacy:run:500` retained, `warning`, `degraded`!
    detail500Payload = {
      workflow_id: 100,
      name: 'CI',
      head_branch: 'main',
      status: 'completed',
      conclusion: 'success',
    };
    const rNoId = await callOwnerJson<{ connection: ServiceConnection }>(
      uNegNoId,
      '/integrations/connections/github/sync',
      'POST',
      {},
    );
    expect(rNoId.connection.lastStatus).toBe('degraded');
    expect(await getSeverity(uNegNoId)).toBe('warning');
    expect(await keysFor(uNegNoId)).toEqual(['legacy:run:500']);

    // 3. Detail 500 returns `feature` branch green -> `legacy:run:500` retained, `warning`, `degraded`!
    detail500Payload = {
      id: 500,
      workflow_id: 100,
      name: 'CI',
      head_branch: 'feature',
      status: 'completed',
      conclusion: 'success',
    };
    const rBadBranch = await callOwnerJson<{ connection: ServiceConnection }>(
      uNegBranchDetail,
      '/integrations/connections/github/sync',
      'POST',
      {},
    );
    expect(rBadBranch.connection.lastStatus).toBe('degraded');
    expect(await getSeverity(uNegBranchDetail)).toBe('warning');
    expect(await keysFor(uNegBranchDetail)).toEqual(['legacy:run:500']);

    // 4. List has run 500 on `feature` green, detail 500 has `main` failure -> skips list conflict, keeps `warning`!
    listRuns = [
      { id: 500, workflow_id: 100, name: 'CI', head_branch: 'feature', status: 'completed', conclusion: 'success' },
      { id: 501, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'success' },
    ];
    detail500Payload = {
      id: 500,
      workflow_id: 100,
      name: 'CI',
      head_branch: 'main',
      status: 'completed',
      conclusion: 'failure',
    };
    await callOwnerJson(uNegBranchList, '/integrations/connections/github/sync', 'POST', {});
    expect(await getSeverity(uNegBranchList)).toBe('warning');
    expect(await keysFor(uNegBranchList)).toEqual(['id:100']);

    // 5. Positive control: valid same-run (500) same-branch (`main`) rerun success -> `resolved`, `ok`, empty failures!
    listRuns = [
      { id: 501, workflow_id: 101, name: 'Docs', head_branch: 'main', status: 'completed', conclusion: 'success' },
    ];
    detail500Payload = {
      id: 500,
      workflow_id: 100,
      name: 'CI',
      head_branch: 'main',
      status: 'completed',
      conclusion: 'success',
      updated_at: '2026-12-28T04:15:00.000Z',
    };
    const rValidRerun = await callOwnerJson<{ connection: ServiceConnection }>(
      uPosRerun,
      '/integrations/connections/github/sync',
      'POST',
      {},
    );
    expect(rValidRerun.connection.lastStatus).toBe('ok');
    expect(await getSeverity(uPosRerun)).toBe('resolved');
    expect(await keysFor(uPosRerun)).toEqual([]);
  });
});
