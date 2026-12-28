import { env } from 'cloudflare:workers';
import { createMiddleware } from 'hono/factory';
import { describe, expect, it } from 'vitest';
import type {
  Bookmark,
  BookmarkPage,
  GlobalSearchResult,
  Group,
  Memo,
  MutationResult,
  Todo,
  TodoPage,
  Workspace,
  WorkspaceBootstrap,
  WorkspaceLayout,
  WorkspaceSummary,
} from '@luypage/contracts';
import { ensureIdentity } from '@luypage/persistence';
import { createApp } from '../../apps/api/src/app';
import type { AppEnv } from '../../apps/api/src/context';

const app = createApp(
  createMiddleware<AppEnv>(async (c, next) => {
    c.set('ownerId', c.req.header('X-Test-Owner')!);
    c.set('displayName', '工作台测试');
    c.set('isLocal', false);
    await next();
  }),
);

const owner = () =>
  ensureIdentity(env.DB, {
    provider: 'workspace-test',
    issuer: 'https://identity.test',
    subject: crypto.randomUUID(),
    displayName: '工作台测试',
  });

const request = (ownerId: string, path: string, method = 'GET', body?: unknown) =>
  app.fetch(
    new Request(`http://localhost/api${path}`, {
      method,
      headers: {
        'X-Test-Owner': ownerId,
        Origin: env.APP_ORIGIN,
        'Content-Type': 'application/json',
      },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    }),
    env,
  );

async function json<T>(ownerId: string, path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await request(ownerId, path, method, body);
  expect(response.ok, await response.clone().text()).toBe(true);
  return response.json() as Promise<T>;
}

describe('multi-workspaces, dynamic widgets, todos, and global search D1 API', () => {
  it('materializes default daily workspace from V1 layout and supports workspace CRUD, reorder, and V2 layout save', async () => {
    const user = await owner();

    // Save a custom V1 homepage layout first to verify lossless V1 -> V2 migration
    await json(user, '/homepage/layout', 'PUT', {
      operationId: crypto.randomUUID(),
      baseRevision: 0,
      device: 'desktop',
      profile: {
        items: [
          { id: 'search', x: 2, y: 0, w: 8, h: 1 },
          { id: 'clock', x: 0, y: 2, w: 5, h: 3 },
          { id: 'calendar', x: 5, y: 2, w: 4, h: 3 },
          { id: 'favorites', x: 0, y: 6, w: 12, h: 4 },
        ],
        pinnedOrder: [],
      },
    });

    const boot = await json<WorkspaceBootstrap>(user, '/workspaces/bootstrap');
    expect(boot.workspaces).toHaveLength(1);
    expect(boot.activeWorkspace.slug).toBe('daily');
    expect(boot.activeWorkspace.isDefault).toBe(true);
    expect(boot.activeWorkspace.layout.version).toBe(2);
    expect(boot.activeWorkspace.layout.desktop?.items[0]).toMatchObject({
      id: 'search',
      type: 'core.search',
      x: 2,
      w: 8,
    });

    // Cannot delete the last remaining workspace
    expect(
      (
        await request(user, `/workspaces/${boot.activeWorkspace.id}`, 'DELETE', {
          operationId: crypto.randomUUID(),
          version: 1,
        })
      ).status,
    ).toBe(422);

    // Create an Ops workspace and promote it to default
    const opsCreated = await json<MutationResult<Workspace>>(user, '/workspaces', 'POST', {
      operationId: crypto.randomUUID(),
      name: '运维中心',
      icon: 'server',
      template: 'ops',
      isDefault: true,
    });
    expect(opsCreated.data.slug).toBe('ops');
    expect(opsCreated.data.isDefault).toBe(true);

    // Duplicate name returns 409
    expect(
      (
        await request(user, '/workspaces', 'POST', {
          operationId: crypto.randomUUID(),
          name: '运维中心',
          icon: 'server',
          template: 'ops',
        })
      ).status,
    ).toBe(409);

    // Save multi-instance V2 widget layout on Ops workspace
    const savedLayout = await json<MutationResult<WorkspaceLayout>>(
      user,
      `/workspaces/${opsCreated.data.id}/layout`,
      'PUT',
      {
        operationId: crypto.randomUUID(),
        baseRevision: opsCreated.revision,
        device: 'desktop',
        profile: {
          items: [
            { id: 'search', type: 'core.search', x: 3, y: 0, w: 6, h: 1 },
            {
              id: 'widget:todos-today',
              type: 'efficiency.todos',
              x: 0,
              y: 2,
              w: 6,
              h: 4,
              config: { title: '今日巡检', todoFilter: 'today' },
            },
            {
              id: 'widget:todos-high',
              type: 'efficiency.todos',
              x: 6,
              y: 2,
              w: 6,
              h: 4,
              config: { title: '高优告警', todoFilter: 'high' },
            },
          ],
          pinnedOrder: [],
        },
      },
    );
    expect(savedLayout.data.desktop?.items).toHaveLength(3);

    // Reorder workspaces so Ops comes first (requires baseRevision optimistic concurrency check!)
    const staleReorder = await request(user, '/workspaces/reorder', 'POST', {
      operationId: crypto.randomUUID(),
      baseRevision: 0,
      workspaceIds: [opsCreated.data.id, boot.activeWorkspace.id],
    });
    expect(staleReorder.status).toBe(409);

    const reordered = await json<MutationResult<WorkspaceSummary[]>>(user, '/workspaces/reorder', 'POST', {
      operationId: crypto.randomUUID(),
      baseRevision: savedLayout.revision,
      workspaceIds: [opsCreated.data.id, boot.activeWorkspace.id],
    });
    expect(reordered.data.map(w => w.id)).toEqual([opsCreated.data.id, boot.activeWorkspace.id]);

    // Deleting current default workspace automatically promotes remaining workspace to default & bumps its version
    await json(user, `/workspaces/${opsCreated.data.id}`, 'DELETE', {
      operationId: crypto.randomUUID(),
      version: reordered.data[0]!.version,
    });
    const afterDelete = await json<WorkspaceBootstrap>(user, '/workspaces/bootstrap');
    expect(afterDelete.workspaces).toHaveLength(1);
    expect(afterDelete.activeWorkspace.id).toBe(boot.activeWorkspace.id);
    expect(afterDelete.activeWorkspace.isDefault).toBe(true);
    expect(afterDelete.activeWorkspace.version).toBeGreaterThan(boot.activeWorkspace.version);
  });

  it('upgrades large V1 layouts (>200 folder tiles) without blocking bootstrap (P1-12) and sorts 21+ pinned bookmarks by V2 workspace layout (P2-17)', async () => {
    const user = await owner();

    // Create 202 groups and place all 202 folder tiles in V1 homepage layout
    const groupIds: string[] = [];
    for (let i = 0; i < 202; i++) {
      const g = await json<MutationResult<Group>>(user, '/groups', 'POST', {
        operationId: crypto.randomUUID(),
        name: `分组-${i}`,
      });
      groupIds.push(g.data.id);
    }

    const v1Items = [
      { id: 'search', x: 3, y: 0, w: 6, h: 1 },
      { id: 'clock', x: 0, y: 2, w: 5, h: 3 },
      { id: 'calendar', x: 5, y: 2, w: 4, h: 3 },
      { id: 'weather', x: 9, y: 2, w: 3, h: 3 },
      { id: 'memo', x: 0, y: 5, w: 6, h: 4 },
      { id: 'favorites', x: 6, y: 5, w: 6, h: 5 },
      ...groupIds.map((gid, idx) => ({
        id: `folder:${gid}`,
        x: (idx % 4) * 3,
        y: 10 + Math.floor(idx / 4) * 3,
        w: 3,
        h: 3,
      })),
    ];
    const bootBefore = await json<{ revision: number }>(user, '/bootstrap');
    await json(user, '/homepage/layout', 'PUT', {
      operationId: crypto.randomUUID(),
      baseRevision: bootBefore.revision,
      device: 'desktop',
      profile: { items: v1Items, pinnedOrder: [] },
    });

    // V1 -> V2 materialization with 208 items (>200) MUST succeed losslessly!
    const wsBoot = await json<WorkspaceBootstrap>(user, '/workspaces/bootstrap');
    expect(wsBoot.activeWorkspace.layout.desktop?.items).toHaveLength(208);

    // P2-17: Create 21 pinned bookmarks, move the 21st bookmark to index 0 in V2 workspace layout, and verify page-1 limit=20 returns it first!
    const pinIds: string[] = [];
    for (let i = 1; i <= 21; i++) {
      const bm = await json<MutationResult<Bookmark>>(user, '/bookmarks', 'POST', {
        operationId: crypto.randomUUID(),
        url: `https://pin-${i}.example.com`,
        title: `常用-${i}`,
        note: '',
        pinned: true,
      });
      pinIds.push(bm.data.id);
    }

    const latestBoot = await json<WorkspaceBootstrap>(user, '/workspaces/bootstrap');
    const twentyFirstId = pinIds[20]!;
    const reorderedPins = [twentyFirstId, ...pinIds.slice(0, 20)];

    await json(user, `/workspaces/${latestBoot.activeWorkspace.id}/layout`, 'PUT', {
      operationId: crypto.randomUUID(),
      baseRevision: latestBoot.revision,
      device: 'desktop',
      profile: {
        items: [{ id: 'favorites', type: 'bookmarks.favorites', x: 0, y: 0, w: 8, h: 5 }],
        pinnedOrder: reorderedPins,
      },
    });

    const page1 = await json<BookmarkPage>(
      user,
      `/bookmarks?pinned=true&sort=manual&limit=20&homepageDevice=desktop&workspaceId=${latestBoot.activeWorkspace.id}`,
    );
    expect(page1.items[0]?.id).toBe(twentyFirstId);
  });

  it('supports todos lifecycle, due-date calendar aggregation, and cross-entity global search', async () => {
    const user = await owner();

    await json<MutationResult<Bookmark>>(user, '/bookmarks', 'POST', {
      operationId: crypto.randomUUID(),
      url: 'https://ca.int.lyuy.top',
      title: 'LuyCA 证书控制台',
      note: '私有双根 PKI',
      pinned: true,
    });
    await json<MutationResult<Memo>>(user, '/memos', 'POST', {
      operationId: crypto.randomUUID(),
      title: 'Headscale 路由排障笔记',
      content: '检查 tailscale-direct DNS 分流',
      pinned: true,
    });

    const t1 = await json<MutationResult<Todo>>(user, '/todos', 'POST', {
      operationId: crypto.randomUUID(),
      title: '续签 tw-vps SSH 主机证书',
      note: '90 天有效期',
      priority: 'high',
      dueDate: '2026-12-26',
      pinned: true,
    });
    const t2 = await json<MutationResult<Todo>>(user, '/todos', 'POST', {
      operationId: crypto.randomUUID(),
      title: '整理日常书签分组',
      priority: 'normal',
      dueDate: '2026-12-27',
    });

    const page = await json<TodoPage>(user, '/todos?today=2026-12-27');
    expect(page.counts).toEqual({
      pending: 2,
      completed: 0,
      today: 1,
      overdue: 1,
      highPending: 1,
    });

    // Bootstrap exposes due dates for CalendarCard dots
    const boot = await json<WorkspaceBootstrap>(user, '/workspaces/bootstrap?today=2026-12-27');
    expect(boot.todoDueDates).toEqual(['2026-12-26', '2026-12-27']);
    expect(boot.counts.pendingTodos).toBe(2);
    expect(boot.counts.overdueTodos).toBe(1);

    // Complete t2 and verify clear-completed
    const completed = await json<MutationResult<Todo>>(user, `/todos/${t2.data.id}`, 'PATCH', {
      operationId: crypto.randomUUID(),
      version: 1,
      completed: true,
    });
    expect(completed.data.completed).toBe(true);
    expect(completed.data.completedAt).toBeTruthy();

    // Global search finds bookmarks, memos, and todos by keyword
    const searchCert = await json<GlobalSearchResult>(user, '/search?q=%E8%AF%81%E4%B9%A6');
    expect(searchCert.bookmarks.map(b => b.title)).toEqual(['LuyCA 证书控制台']);
    expect(searchCert.todos.map(t => t.id)).toEqual([t1.data.id]);

    const searchRoute = await json<GlobalSearchResult>(user, '/search?q=Headscale');
    expect(searchRoute.memos.map(m => m.title)).toEqual(['Headscale 路由排障笔记']);

    const cleared = await json<MutationResult<{ deleted: number }>>(user, '/todos/clear-completed', 'POST', {
      operationId: crypto.randomUUID(),
    });
    expect(cleared.data.deleted).toBe(1);
  });
});
