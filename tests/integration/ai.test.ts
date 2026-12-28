import { env } from 'cloudflare:workers';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMiddleware } from 'hono/factory';
import { createApp } from '../../apps/api/src/app';
import type { AppEnv } from '../../apps/api/src/context';
import { ensureIdentity } from '@luypage/persistence';
import type {
  AiOrganizeApplyResult,
  AiOrganizePlan,
  AiSettings,
  AiTestResult,
  ApiErrorBody,
  Bookmark,
  BookmarkPage,
  Bootstrap,
  Group,
  MutationResult,
  Tag,
} from '@luypage/contracts';

const app = createApp(
  createMiddleware<AppEnv>(async (c, next) => {
    const ownerId = c.req.header('X-Test-Owner');
    if (!ownerId) return c.json({ error: { code: 'AUTH_REQUIRED', message: '请先登录', requestId: 'req-test' } }, 401);
    c.set('ownerId', ownerId);
    c.set('displayName', 'AI测试用户');
    c.set('isLocal', c.req.header('X-Test-Local') === 'true');
    await next();
  }),
);

const opId = () => crypto.randomUUID();
const createOwner = () =>
  ensureIdentity(env.DB, {
    provider: 'ai-test',
    issuer: 'https://identity.test',
    subject: opId(),
    displayName: 'ai@example.test',
  });

const request = (
  ownerId: string | null,
  path: string,
  method = 'GET',
  body?: unknown,
  extraHeaders: Record<string, string> = {},
) =>
  app.fetch(
    new Request(`http://localhost/api${path}`, {
      method,
      headers: {
        ...(ownerId ? { 'X-Test-Owner': ownerId } : {}),
        Origin: env.APP_ORIGIN,
        'Content-Type': 'application/json',
        Cookie: 'private-session=never-forward',
        ...extraHeaders,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    }),
    env,
  );

async function json<T>(
  ownerId: string,
  path: string,
  method = 'GET',
  body?: unknown,
  status = 200,
  extraHeaders: Record<string, string> = {},
): Promise<T> {
  const response = await request(ownerId, path, method, body, extraHeaders);
  const parsed: unknown = await response.json();
  expect(response.status, JSON.stringify(parsed)).toBe(status);
  return parsed as T;
}

const addBookmark = (ownerId: string, title: string, url: string, groupId: string | null = null, tagIds: string[] = []) =>
  json<MutationResult<Bookmark>>(
    ownerId,
    '/bookmarks',
    'POST',
    {
      operationId: opId(),
      url,
      title,
      note: '',
      groupId,
      tagIds,
      pinned: false,
      icon: { type: 'auto', key: null },
    },
    201,
  );

const addGroup = (ownerId: string, name: string) =>
  json<MutationResult<Group>>(ownerId, '/groups', 'POST', { operationId: opId(), name }, 201);

const addTag = (ownerId: string, name: string) =>
  json<MutationResult<Tag>>(ownerId, '/tags', 'POST', { operationId: opId(), name }, 201);

afterEach(() => vi.restoreAllMocks());

describe('AI organizer API', () => {
  it('requires authentication and isolates settings across owners without leaking raw keys', async () => {
    expect((await request(null, '/ai/settings')).status).toBe(401);

    const alice = await createOwner();
    const bob = await createOwner();

    expect(await json<AiSettings>(alice, '/ai/settings')).toEqual({
      configured: false,
      baseUrl: '',
      model: '',
      hasApiKey: false,
      apiKeyHint: null,
      updatedAt: null,
    });

    const invalidProd = await json<ApiErrorBody>(
      alice,
      '/ai/settings',
      'PUT',
      { baseUrl: 'http://127.0.0.1:11434/v1', model: 'llama3', apiKey: 'sk-local' },
      422,
    );
    expect(invalidProd.error.code).toBe('INVALID_AI_ENDPOINT');

    const saved = await json<AiSettings>(alice, '/ai/settings', 'PUT', {
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-secret-key-9876',
    });
    expect(saved).toMatchObject({
      configured: true,
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      hasApiKey: true,
      apiKeyHint: 'sk-••••9876',
    });
    expect(JSON.stringify(saved)).not.toContain('sk-secret-key-9876');

    // Same-origin model update preserves existing encrypted API key
    const sameOriginUpdated = await json<AiSettings>(alice, '/ai/settings', 'PUT', {
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4.1-mini',
    });
    expect(sameOriginUpdated.apiKeyHint).toBe('sk-••••9876');

    // P1-20: Cross-origin baseUrl change MUST NOT silently reuse previous origin's API key!
    const crossOriginWithoutKey = await json<ApiErrorBody>(
      alice,
      '/ai/settings',
      'PUT',
      {
        baseUrl: 'https://api.deepseek.com/v1',
        model: 'deepseek-chat',
      },
      422,
    );
    expect(crossOriginWithoutKey.error.code).toBe('VALIDATION_ERROR');

    const updated = await json<AiSettings>(alice, '/ai/settings', 'PUT', {
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-chat',
      apiKey: 'sk-deepseek-key-5432',
    });
    expect(updated.apiKeyHint).toBe('sk-••••5432');

    expect((await json<AiSettings>(bob, '/ai/settings')).configured).toBe(false);

    await json(alice, '/ai/settings', 'DELETE', {});
    expect((await json<AiSettings>(alice, '/ai/settings')).configured).toBe(false);
  });

  it('tests connection safely without forwarding cookies and maps upstream errors', async () => {
    const user = await createOwner();
    await json(user, '/ai/settings', 'PUT', {
      baseUrl: 'https://api.openai.com/v1/',
      model: 'gpt-4o-mini',
      apiKey: 'sk-test-1234567890',
    });

    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      const outbound = new Request(url, init);
      expect(outbound.redirect).toBe('manual');
      expect(outbound.url).toBe('https://api.openai.com/v1/chat/completions');
      expect(outbound.headers.get('Authorization')).toBe('Bearer sk-test-1234567890');
      expect(outbound.headers.has('Cookie')).toBe(false);
      expect(outbound.headers.has('X-Test-Owner')).toBe(false);
      return Response.json({ choices: [{ message: { content: 'OK' } }] });
    });

    const ok = await json<AiTestResult>(user, '/ai/test', 'POST', {});
    expect(ok).toMatchObject({ ok: true, model: 'gpt-4o-mini' });
    expect(fetchSpy).toHaveBeenCalledTimes(1);

    fetchSpy.mockResolvedValueOnce(new Response('unauthorized', { status: 401 }));
    expect((await json<ApiErrorBody>(user, '/ai/test', 'POST', {}, 502)).error.code).toBe('AI_AUTH_FAILED');

    fetchSpy.mockResolvedValueOnce(new Response('rate limit', { status: 429 }));
    expect((await json<ApiErrorBody>(user, '/ai/test', 'POST', {}, 503)).error.code).toBe('AI_RATE_LIMITED');

    fetchSpy.mockRejectedValueOnce(new DOMException('timeout', 'AbortError'));
    expect((await json<ApiErrorBody>(user, '/ai/test', 'POST', {}, 504)).error.code).toBe('AI_TIMEOUT');
  });

  it('generates an organize plan, retries without response_format on 400, and applies atomically with idempotency', async () => {
    const user = await createOwner();
    const other = await createOwner();

    const notConfigured = await json<ApiErrorBody>(user, '/ai/organize/plan', 'POST', { scope: 'ungrouped' }, 422);
    expect(notConfigured.error.code).toBe('AI_NOT_CONFIGURED');

    await json(user, '/ai/settings', 'PUT', {
      baseUrl: 'https://api.openai.com/v1',
      model: 'gpt-4o-mini',
      apiKey: 'sk-organize-123456',
    });

    const devGroup = (await addGroup(user, '开发工具')).data;
    const docsTag = (await addTag(user, '文档')).data;
    const otherBookmark = (await addBookmark(other, 'Other', 'https://other.test/')).data;

    const emptyPlan = await json<AiOrganizePlan>(user, '/ai/organize/plan', 'POST', { scope: 'ungrouped' });
    expect(emptyPlan).toMatchObject({ totalInScope: 0, analyzedCount: 0, items: [] });

    const bm1 = (await addBookmark(user, 'React Docs', 'https://react.dev/learn', null, [docsTag.id])).data;
    const bm2 = (await addBookmark(user, 'Figma', 'https://figma.com/')).data;

    const fetchSpy = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(new Response(JSON.stringify({ error: 'response_format unsupported' }), { status: 400 }))
      .mockResolvedValueOnce(
        Response.json({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  summary: '已为 2 条未分组书签建议分类和标签。',
                  suggestions: [
                    {
                      bookmarkId: bm1.id,
                      groupName: '开发工具',
                      addTags: ['前端框架', '文档'],
                      reason: 'React 官方文档属于前端开发工具',
                    },
                    {
                      bookmarkId: bm2.id,
                      groupName: '设计灵感',
                      addTags: ['UI设计'],
                      reason: 'Figma 为常用界面设计工具',
                    },
                  ],
                }),
              },
            },
          ],
        }),
      );

    const plan = await json<AiOrganizePlan>(user, '/ai/organize/plan', 'POST', {
      scope: 'ungrouped',
      assignGroups: true,
      allowNewGroups: true,
      assignTags: true,
      allowNewTags: true,
      instruction: '尽量简洁',
    });

    expect(fetchSpy).toHaveBeenCalledTimes(2);
    expect(plan.totalInScope).toBe(2);
    expect(plan.analyzedCount).toBe(2);
    expect(plan.newGroups).toEqual(['设计灵感']);
    expect(plan.newTags).toEqual(['前端框架', 'UI设计']);
    expect(plan.items).toHaveLength(2);

    const applyPayload = {
      operationId: opId(),
      items: [
        {
          bookmarkId: bm1.id,
          version: bm1.version,
          group: { mode: 'existing', id: devGroup.id },
          addTags: [{ mode: 'new', name: '前端框架' }],
        },
        {
          bookmarkId: bm2.id,
          version: 999, // Stale version conflict; should not create '设计灵感' group or 'UI设计' tag.
          group: { mode: 'new', name: '设计灵感' },
          addTags: [{ mode: 'new', name: 'UI设计' }],
        },
        {
          bookmarkId: otherBookmark.id,
          version: otherBookmark.version,
          group: { mode: 'new', name: '跨账号分组' },
          addTags: [],
        },
      ],
    };

    const applied = await json<AiOrganizeApplyResult>(user, '/ai/organize/apply', 'POST', applyPayload);
    expect(applied.succeeded).toBe(1);
    expect(applied.failed).toBe(2);
    expect(applied.createdGroups).toEqual([]);
    expect(applied.createdTags.map(t => t.name)).toEqual(['前端框架']);
    expect(applied.items).toEqual([
      { bookmarkId: bm1.id, success: true },
      expect.objectContaining({ bookmarkId: bm2.id, success: false, code: 'VERSION_CONFLICT' }),
      expect.objectContaining({ bookmarkId: otherBookmark.id, success: false, code: 'NOT_FOUND' }),
    ]);

    // Idempotent replay with same operationId returns exact stored receipt.
    expect(await json<AiOrganizeApplyResult>(user, '/ai/organize/apply', 'POST', applyPayload)).toEqual(applied);

    const updatedBm1 = await json<Bookmark>(user, `/bookmarks/${bm1.id}`);
    expect(updatedBm1.groupId).toBe(devGroup.id);
    expect(updatedBm1.tagIds).toHaveLength(2);
    expect(updatedBm1.tagIds).toContain(docsTag.id);
    expect(updatedBm1.version).toBe(bm1.version + 1);

    const bootstrap = await json<Bootstrap>(user, '/bootstrap');
    expect(bootstrap.groups.map(g => g.name)).toEqual(['开发工具']);
    expect(bootstrap.tags.map(t => t.name)).toContain('前端框架');
    expect(bootstrap.tags.map(t => t.name)).not.toContain('UI设计');

    // Confirm bm2 remained ungrouped and untouched.
    const list = await json<BookmarkPage>(user, '/bookmarks?groupId=ungrouped');
    expect(list.items.map(item => item.id)).toEqual([bm2.id]);
  });
});
