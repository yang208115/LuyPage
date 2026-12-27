import { describe, expect, it } from 'vitest';
import {
  AppError,
  assertSafeAiBaseUrl,
  maskApiKey,
  resolveChatCompletionsUrl,
} from '@luypage/contracts';
import {
  buildAiOrganizeMessages,
  extractJsonObject,
  reconcileAiOrganizePlan,
  type AiOrganizeContext,
} from '@luypage/domain';

describe('AI contracts helpers', () => {
  it('masks API keys safely without revealing secrets', () => {
    expect(maskApiKey('')).toBeNull();
    expect(maskApiKey('short')).toBe('••••');
    expect(maskApiKey('12345678')).toBe('••••');
    expect(maskApiKey('sk-1234567890abcdef')).toBe('sk-••••cdef');
  });

  it('enforces safe AI base URL rules for production and local environments', () => {
    expect(assertSafeAiBaseUrl('https://api.openai.com/v1', false).href).toBe('https://api.openai.com/v1');
    expect(() => assertSafeAiBaseUrl('http://api.openai.com/v1', false)).toThrow(AppError);
    expect(() => assertSafeAiBaseUrl('http://127.0.0.1:11434/v1', false)).toThrow(AppError);
    expect(() => assertSafeAiBaseUrl('https://192.168.1.10/v1', false)).toThrow(AppError);
    expect(() => assertSafeAiBaseUrl('https://user:pass@api.openai.com/v1', true)).toThrow(AppError);
    expect(() => assertSafeAiBaseUrl('https://169.254.169.254/latest', true)).toThrow(AppError);
    expect(assertSafeAiBaseUrl('http://localhost:11434/v1', true).href).toBe('http://localhost:11434/v1');
    expect(assertSafeAiBaseUrl('http://127.0.0.1:8080/v1', true).href).toBe('http://127.0.0.1:8080/v1');
  });

  it('resolves chat completions endpoint URL with or without trailing slash', () => {
    expect(resolveChatCompletionsUrl('https://api.openai.com/v1').href).toBe('https://api.openai.com/v1/chat/completions');
    expect(resolveChatCompletionsUrl('https://api.openai.com/v1/').href).toBe('https://api.openai.com/v1/chat/completions');
    expect(resolveChatCompletionsUrl('https://relay.example/custom/chat/completions').href).toBe(
      'https://relay.example/custom/chat/completions',
    );
  });
});

describe('AI organize domain logic', () => {
  const baseContext: AiOrganizeContext = {
    groups: [
      { id: 'g-dev', name: '开发工具', count: 5, createdAt: '2026-01-01T00:00:00.000Z', version: 1 },
      { id: 'g-read', name: '阅读资讯', count: 2, createdAt: '2026-01-01T00:00:00.000Z', version: 1 },
    ],
    tags: [
      { id: 't-react', name: 'React', count: 3, version: 1 },
      { id: 't-docs', name: '文档', count: 4, version: 1 },
    ],
    totalInScope: 2,
    bookmarks: [
      {
        id: 'bm-1',
        version: 2,
        title: 'Vite Guide',
        url: 'https://vite.dev/guide/?token=secret#top',
        note: 'Frontend build tool',
        currentGroupId: null,
        currentGroupName: null,
        currentTags: [{ id: 't-docs', name: '文档' }],
      },
      {
        id: 'bm-2',
        version: 1,
        title: 'Cloudflare Workers',
        url: 'https://developers.cloudflare.com/workers/',
        note: '',
        currentGroupId: 'g-dev',
        currentGroupName: '开发工具',
        currentTags: [],
      },
    ],
  };

  it('builds structured prompt messages without leaking URL query parameters', () => {
    const messages = buildAiOrganizeMessages(baseContext, {
      assignGroups: true,
      allowNewGroups: false,
      assignTags: true,
      allowNewTags: true,
      instruction: '保持简洁',
    });
    expect(messages).toHaveLength(2);
    expect(messages[0]?.role).toBe('system');
    expect(messages[1]?.content).not.toContain('token=secret');
    expect(messages[1]?.content).toContain('"host":"vite.dev"');
    expect(messages[1]?.content).toContain('"pathHint":"/guide/"');
  });

  it('extracts JSON from plain text, fenced blocks, and thinking tags', () => {
    expect(extractJsonObject('{"summary":"ok","suggestions":[]}')).toEqual({ summary: 'ok', suggestions: [] });
    expect(extractJsonObject('```json\n{"summary":"fenced","suggestions":[]}\n```')).toEqual({
      summary: 'fenced',
      suggestions: [],
    });
    expect(extractJsonObject('<think>reasoning here</think>\nHere is the plan:\n{"summary":"think","suggestions":[]}')).toEqual({
      summary: 'think',
      suggestions: [],
    });
    expect(() => extractJsonObject('not json at all')).toThrow(AppError);
  });

  it('reconciles case-insensitive existing collections, enforces allowNew flags, and skips no-op items', () => {
    const raw = {
      summary: '整理完成',
      suggestions: [
        {
          bookmarkId: 'bm-1',
          groupName: '  开发工具  ',
          addTags: ['react', '文档', '前端构建', '前端构建', 'a'.repeat(41)],
          reason: 'Vite 属于开发工具与前端构建类文档',
        },
        {
          bookmarkId: 'bm-2',
          groupName: '开发工具',
          addTags: [],
          reason: '已经在开发工具分组中',
        },
        {
          bookmarkId: 'unknown-id',
          groupName: '新分组',
          addTags: ['测试'],
        },
      ],
    };

    const plan = reconcileAiOrganizePlan(raw, baseContext, {
      assignGroups: true,
      allowNewGroups: true,
      assignTags: true,
      allowNewTags: true,
    });

    expect(plan.analyzedCount).toBe(2);
    expect(plan.unchangedCount).toBe(1);
    expect(plan.newGroups).toEqual([]);
    expect(plan.newTags).toEqual(['前端构建']);
    expect(plan.items).toHaveLength(1);
    expect(plan.items[0]).toMatchObject({
      bookmarkId: 'bm-1',
      suggestedGroup: { mode: 'existing', id: 'g-dev', name: '开发工具' },
      addTags: [
        { mode: 'existing', id: 't-react', name: 'React' },
        { mode: 'new', name: '前端构建' },
      ],
    });

    const restricted = reconcileAiOrganizePlan(
      {
        suggestions: [
          {
            bookmarkId: 'bm-1',
            groupName: '全新品类',
            addTags: ['React', '全新标签'],
          },
        ],
      },
      baseContext,
      {
        assignGroups: true,
        allowNewGroups: false,
        assignTags: true,
        allowNewTags: false,
      },
    );
    expect(restricted.newGroups).toEqual([]);
    expect(restricted.newTags).toEqual([]);
    expect(restricted.items[0]?.suggestedGroup).toEqual({ mode: 'keep' });
    expect(restricted.items[0]?.addTags).toEqual([{ mode: 'existing', id: 't-react', name: 'React' }]);
  });
});
