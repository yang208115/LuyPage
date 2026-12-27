import { env } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { createMiddleware } from 'hono/factory';
import {
  DEFAULT_HOMEPAGE_PREFERENCES, type Homepage, type HomepagePreferences, type Memo, type MemoPage, type MutationResult,
} from '@luypage/contracts';
import { ensureIdentity } from '@luypage/persistence';
import { createApp } from '../../apps/api/src/app';
import type { AppEnv } from '../../apps/api/src/context';

const app = createApp(createMiddleware<AppEnv>(async (c, next) => {
  c.set('ownerId', c.req.header('X-Test-Owner')!);
  c.set('displayName', '备忘录测试');
  c.set('isLocal', false);
  await next();
}));

const owner = () => ensureIdentity(env.DB, {
  provider: 'memos-test',
  issuer: 'https://identity.test',
  subject: crypto.randomUUID(),
  displayName: '备忘录测试',
});

const request = (ownerId: string, path: string, method = 'GET', body?: unknown) =>
  app.fetch(new Request(`http://localhost/api${path}`, {
    method,
    headers: { 'X-Test-Owner': ownerId, Origin: env.APP_ORIGIN, 'Content-Type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  }), env);

async function json<T>(ownerId: string, path: string, method = 'GET', body?: unknown): Promise<T> {
  const response = await request(ownerId, path, method, body);
  expect(response.ok, await response.clone().text()).toBe(true);
  return response.json() as Promise<T>;
}

describe('memos D1 API', () => {
  it('supports CRUD, idempotency, optimistic concurrency, and multi-tenant isolation', async () => {
    const alice = await owner();
    const bob = await owner();

    const createPayload = {
      operationId: crypto.randomUUID(),
      title: '设计评审纪要',
      content: '# 议题\n- [ ] 完成接口联调',
      pinned: true,
    };
    const created = await json<MutationResult<Memo>>(alice, '/memos', 'POST', createPayload);
    expect(created.data.version).toBe(1);
    expect(created.data.pinned).toBe(true);
    expect(created.revision).toBe(1);

    // Idempotent replay with same operationId + payload returns same result
    expect(await json<MutationResult<Memo>>(alice, '/memos', 'POST', createPayload)).toEqual(created);
    // Different payload with same operationId returns 409 IDEMPOTENCY_CONFLICT
    expect((await request(alice, '/memos', 'POST', { ...createPayload, title: '改过的内容' })).status).toBe(409);

    // Multi-tenant isolation
    expect((await request(bob, `/memos/${created.data.id}`)).status).toBe(404);
    expect((await request(bob, `/memos/${created.data.id}`, 'PATCH', {
      operationId: crypto.randomUUID(),
      title: '越权修改',
      content: 'nope',
      pinned: false,
      version: 1,
    })).status).toBe(404);
    expect((await json<MemoPage>(bob, '/memos')).items).toEqual([]);

    // Update + version conflict check
    const updated = await json<MutationResult<Memo>>(alice, `/memos/${created.data.id}`, 'PATCH', {
      operationId: crypto.randomUUID(),
      title: '设计评审纪要（已更新）',
      content: '# 议题\n- [x] 完成接口联调',
      pinned: false,
      version: 1,
    });
    expect(updated.data.version).toBe(2);
    expect(updated.data.pinned).toBe(false);
    expect((await request(alice, `/memos/${created.data.id}`, 'PATCH', {
      operationId: crypto.randomUUID(),
      title: '过期版本写入',
      content: 'stale',
      pinned: false,
      version: 1,
    })).status).toBe(409);

    // Delete + stale delete conflict + verify gone
    expect((await request(alice, `/memos/${created.data.id}`, 'DELETE', {
      operationId: crypto.randomUUID(),
      version: 1,
    })).status).toBe(409);
    await json<MutationResult<null>>(alice, `/memos/${created.data.id}`, 'DELETE', {
      operationId: crypto.randomUUID(),
      version: 2,
    });
    expect((await request(alice, `/memos/${created.data.id}`)).status).toBe(404);
  });

  it('orders pinned memos first, filters with case-folded search, and validates cursors', async () => {
    const user = await owner();
    const m1 = (await json<MutationResult<Memo>>(user, '/memos', 'POST', {
      operationId: crypto.randomUUID(),
      title: '普通笔记 Alpha',
      content: '包含关键字 Meeting',
      pinned: false,
    })).data;
    const m2 = (await json<MutationResult<Memo>>(user, '/memos', 'POST', {
      operationId: crypto.randomUUID(),
      title: '置顶笔记 Beta',
      content: '置顶内容',
      pinned: true,
    })).data;
    const m3 = (await json<MutationResult<Memo>>(user, '/memos', 'POST', {
      operationId: crypto.randomUUID(),
      title: '普通笔记 Gamma',
      content: 'Another meeting note',
      pinned: false,
    })).data;

    const page1 = await json<MemoPage>(user, '/memos?limit=2');
    expect(page1.total).toBe(3);
    expect(page1.pinnedTotal).toBe(1);
    expect(page1.items.map(item => item.id)).toEqual([m2.id, m3.id]);
    expect(page1.nextCursor).toBeTruthy();

    const page2 = await json<MemoPage>(user, `/memos?limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}`);
    expect(page2.items.map(item => item.id)).toEqual([m1.id]);
    expect(page2.nextCursor).toBeNull();

    // Changing filter with old cursor -> 422 INVALID_CURSOR
    expect((await request(user, `/memos?pinned=true&limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}`)).status).toBe(422);

    // Search + pinned filter
    const searchResult = await json<MemoPage>(user, '/memos?q=MEETING%20alpha');
    expect(searchResult.items.map(item => item.id)).toEqual([m1.id]);
    const pinnedOnly = await json<MemoPage>(user, '/memos?pinned=true');
    expect(pinnedOnly.items.map(item => item.id)).toEqual([m2.id]);

    // Stale cursor after mutation -> 409 CURSOR_STALE
    await json<MutationResult<Memo>>(user, '/memos', 'POST', {
      operationId: crypto.randomUUID(),
      title: '第四条',
      content: 'new',
      pinned: false,
    });
    expect((await request(user, `/memos?limit=2&cursor=${encodeURIComponent(page1.nextCursor!)}`)).status).toBe(409);
  });

  it('rejects empty memos, invalid origin, and preserves showMemo for legacy preference saves', async () => {
    const user = await owner();
    expect((await request(user, '/memos', 'POST', {
      operationId: crypto.randomUUID(),
      title: '   ',
      content: '   ',
      pinned: false,
    })).status).toBe(422);

    const badOrigin = await app.fetch(new Request('http://localhost/api/memos', {
      method: 'POST',
      headers: { 'X-Test-Owner': user, Origin: 'https://evil.test', 'Content-Type': 'application/json' },
      body: JSON.stringify({ operationId: crypto.randomUUID(), title: 'hi', content: 'body', pinned: false }),
    }), env);
    expect(badOrigin.status).toBe(403);

    const first = await json<MutationResult<HomepagePreferences>>(user, '/homepage/preferences', 'PUT', {
      operationId: crypto.randomUUID(),
      baseRevision: 0,
      preferences: { ...DEFAULT_HOMEPAGE_PREFERENCES, showMemo: false },
    });
    const { showMemo: omitted, ...legacy } = first.data;
    await json(user, '/homepage/preferences', 'PUT', {
      operationId: crypto.randomUUID(),
      baseRevision: first.revision,
      preferences: { ...legacy, showClock: false },
    });
    const home = await json<Homepage>(user, '/homepage');
    expect(home.preferences.showMemo).toBe(false);
    expect(home.preferences.showClock).toBe(false);
  });
});
