import { describe, expect, it } from 'vitest';
import { memoDisplayTitle, memoExcerpt, parseInline, parseMarkdown, safeMarkdownHref } from '../../apps/web/src/memo-markdown';

describe('memo markdown parser and helpers', () => {
  it('parses headings, lists, task items, blockquotes, fenced code, and horizontal rules', () => {
    const blocks = parseMarkdown([
      '# 周报标题',
      '',
      '> 第一条引用',
      '> - 引用内列表',
      '',
      '- [ ] 待办事项',
      '- [x] 已完成事项',
      '',
      '1. 有序一',
      '2. 有序二',
      '',
      '```ts',
      'const x = 1 < 2;',
      '```',
      '',
      '---',
    ].join('\n'));

    expect(blocks[0]).toMatchObject({ type: 'heading', level: 1 });
    expect(blocks[1]).toMatchObject({ type: 'blockquote' });
    expect(blocks[2]).toEqual({
      type: 'list',
      ordered: false,
      items: [
        { checked: false, tokens: [{ type: 'text', text: '待办事项' }] },
        { checked: true, tokens: [{ type: 'text', text: '已完成事项' }] },
      ],
    });
    expect(blocks[3]).toMatchObject({ type: 'list', ordered: true });
    expect(blocks[4]).toEqual({ type: 'code', language: 'ts', text: 'const x = 1 < 2;' });
    expect(blocks[5]).toEqual({ type: 'hr' });
  });

  it('parses inline formatting and validates link protocols strictly', () => {
    expect(safeMarkdownHref('https://example.com/a?b=1')).toBe('https://example.com/a?b=1');
    expect(safeMarkdownHref('javascript:alert(1)')).toBeNull();
    expect(safeMarkdownHref('data:text/html,<script>alert(1)</script>')).toBeNull();
    expect(safeMarkdownHref('https://user:pass@example.com')).toBeNull();

    const tokens = parseInline('**粗体** *斜体* ~~删除~~ `code_1` [安全](https://example.com) [危险](javascript:alert(1)) foo_bar_baz');
    expect(tokens).toEqual([
      { type: 'strong', children: [{ type: 'text', text: '粗体' }] },
      { type: 'text', text: ' ' },
      { type: 'em', children: [{ type: 'text', text: '斜体' }] },
      { type: 'text', text: ' ' },
      { type: 'del', children: [{ type: 'text', text: '删除' }] },
      { type: 'text', text: ' ' },
      { type: 'code', text: 'code_1' },
      { type: 'text', text: ' ' },
      { type: 'link', href: 'https://example.com/', text: '安全' },
      { type: 'text', text: ' [危险](javascript:alert(1)) foo_bar_baz' },
    ]);
  });

  it('derives display titles and plain-text excerpts cleanly', () => {
    expect(memoDisplayTitle({ title: '  自定义标题  ', content: '# 忽略' })).toBe('自定义标题');
    expect(memoDisplayTitle({ title: '', content: '\n## 今日计划\n- [ ] 写测试' })).toBe('今日计划');
    expect(memoDisplayTitle({ title: '', content: '   ' })).toBe('无标题备忘录');
    expect(memoExcerpt('# 标题\n> 引用 **重点** [文档](https://example.com)\n- [x] 完成')).toBe('标题 引用 重点 文档 完成');
  });
});
