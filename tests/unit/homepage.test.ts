import { describe, expect, it } from 'vitest';
import { emptyNavigation, navigationUrl, parseNavigation } from '../../apps/web/src/NavigationState';
import { calendarDays, externalSearchUrl } from '../../apps/web/src/homepage-model';

describe('homepage navigation and search', () => {
  it('supports bidirectional PRD path routes and legacy query links', () => {
    expect(parseNavigation('').view).toBe('home');
    for (const [path, view] of [['/dashboard', 'dashboard'], ['/workspace', 'desktop']] as const) {
      expect(parseNavigation('', path)).toEqual({ ...emptyNavigation, view });
      expect(navigationUrl({ ...emptyNavigation, view })).toBe(path);
    }
    expect(parseNavigation('', '/w/ops')).toMatchObject({ view: 'home', workspace: 'ops' });
    expect(parseNavigation('', '/hub/ca').view).toBe('hub-ca');
    expect(parseNavigation('', '/hub/ops').view).toBe('hub-ops');
    expect(parseNavigation('', '/hub/ai').view).toBe('hub-ai');
    expect(parseNavigation('', '/hub/dev').view).toBe('hub-dev');
    expect(parseNavigation('', '/inbox').view).toBe('inbox');
    expect(parseNavigation('', '/settings').view).toBe('settings');
    expect(parseNavigation('', '/todos').view).toBe('todos');
    expect(parseNavigation('', '/bookmarks').view).toBe('library');
    expect(parseNavigation('', '/bookmarks/trash').view).toBe('trash');

    // Legacy ?view= query compatibility
    expect(parseNavigation('?view=library').view).toBe('library');
    expect(parseNavigation('?view=memos')).toMatchObject({ view: 'memos', q: '' });
    expect(parseNavigation('?view=memos&q=会议')).toMatchObject({ view: 'memos', q: '会议' });
    expect(parseNavigation('?view=trash&q=test').view).toBe('trash');
    for (const search of [
      '?q=中文',
      '?groupId=ungrouped',
      '?tagIds=a,b',
      '?pinned=false',
      '?sort=title',
      '?view=home&q=old',
    ]) {
      expect(parseNavigation(search).view).toBe('library');
    }

    // Canonical path generation & lossless round-trip
    expect(navigationUrl({ ...emptyNavigation, view: 'home' })).toBe('/');
    expect(navigationUrl({ ...emptyNavigation, view: 'home', workspace: 'ops' })).toBe('/w/ops');
    expect(navigationUrl({ ...emptyNavigation, view: 'hub-ca' })).toBe('/hub/ca');
    expect(navigationUrl({ ...emptyNavigation, view: 'memos', q: '会议' })).toBe(
      '/memos?q=%E4%BC%9A%E8%AE%AE',
    );
    const state = { ...emptyNavigation, q: '中文 & ? #', tagIds: ['a', 'b'] };
    const built = new URL(navigationUrl(state), 'https://page.int.lyuy.top');
    expect(parseNavigation(built.search, built.pathname)).toEqual(state);
  });

  it('encodes a query as a value without allowing navigation injection', () => {
    const query = '猫 & q=other # /你好?';
    for (const [provider, host, param] of [
      ['bing', 'www.bing.com', 'q'],
      ['baidu', 'www.baidu.com', 'wd'],
      ['google', 'www.google.com', 'q'],
    ] as const) {
      const url = new URL(externalSearchUrl(provider, query)!);
      expect(url.hostname).toBe(host);
      expect(url.searchParams.get(param)).toBe(query);
      expect(url.hash).toBe('');
    }
    expect(externalSearchUrl('bing', '   ')).toBeNull();
    expect(externalSearchUrl('bookmarks', query)).toBeNull();
  });

  it('lays out leap years and month boundaries with Monday as the first weekday', () => {
    expect(calendarDays(2024, 1).filter(Boolean)).toHaveLength(29);
    expect(calendarDays(2025, 1).filter(Boolean)).toHaveLength(28);
    expect(calendarDays(2026, 2)[6]).toBe(1);
    expect(calendarDays(2026, 12)).toEqual(calendarDays(2027, 0));
  });
});
