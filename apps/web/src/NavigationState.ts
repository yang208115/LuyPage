import { useEffect, useRef, useState } from 'react';
import type { BookmarkQuery, Sort } from '@luypage/contracts';

export type WorkspaceView =
  | 'home'
  | 'dashboard'
  | 'desktop'
  | 'library'
  | 'trash'
  | 'memos'
  | 'todos'
  | 'inbox'
  | 'settings'
  | 'hub-ca'
  | 'hub-ops'
  | 'hub-ai'
  | 'hub-cloudflare'
  | 'hub-dev';

export type AiGateway = 'metapi' | 'sub2api';

export interface NavigationState {
  view: WorkspaceView;
  gateway?: AiGateway;
  workspace: string;
  q: string;
  groupId: string;
  tagIds: string[];
  pinned: boolean | undefined;
  sort: Sort;
}

export const emptyNavigation: NavigationState = {
  view: 'library',
  gateway: undefined,
  workspace: '',
  q: '',
  groupId: '',
  tagIds: [],
  pinned: undefined,
  sort: 'manual',
};

const WORKSPACE_SLUG_RE = /^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/;

const PATH_TO_VIEW: Record<string, WorkspaceView> = {
  '/dashboard': 'dashboard',
  '/workspace': 'desktop',
  '/bookmarks': 'library',
  '/bookmarks/add': 'library',
  '/bookmarks/trash': 'trash',
  '/trash': 'trash',
  '/memos': 'memos',
  '/todos': 'todos',
  '/inbox': 'inbox',
  '/settings': 'settings',
  '/hub/ca': 'hub-ca',
  '/hub/ops': 'hub-ops',
  '/hub/ai': 'hub-ai',
  '/hub/cloudflare': 'hub-cloudflare',
  '/hub/dev': 'hub-dev',
};

const VIEW_TO_PATH: Record<WorkspaceView, string> = {
  home: '/',
  dashboard: '/dashboard',
  desktop: '/workspace',
  library: '/bookmarks',
  trash: '/bookmarks/trash',
  memos: '/memos',
  todos: '/todos',
  inbox: '/inbox',
  settings: '/settings',
  'hub-ca': '/hub/ca',
  'hub-ops': '/hub/ops',
  'hub-ai': '/hub/ai',
  'hub-cloudflare': '/hub/cloudflare',
  'hub-dev': '/hub/dev',
};

function parseQueryView(viewParam: string | null): WorkspaceView | null {
  switch (viewParam) {
    case 'home':
    case 'dashboard':
    case 'desktop':
    case 'library':
    case 'trash':
    case 'memos':
    case 'todos':
    case 'inbox':
    case 'settings':
    case 'hub-ca':
    case 'hub-ops':
    case 'hub-ai':
    case 'hub-cloudflare':
    case 'hub-dev':
      return viewParam;
    default:
      return null;
  }
}

export function parseNavigation(search: string, pathname = '/'): NavigationState {
  const normalizedSearch = search.startsWith('?') || search === '' ? search : `?${search}`;
  const params = new URLSearchParams(normalizedSearch);
  const sort = params.get('sort');
  const legacyFilters = ['q', 'groupId', 'tagIds', 'pinned', 'sort'].some(key => params.has(key));

  const cleanPath = pathname.replace(/\/+$/, '') || '/';
  let pathView: WorkspaceView | null = PATH_TO_VIEW[cleanPath] ?? null;
  let pathWorkspace = '';

  const wsMatch = cleanPath.match(/^\/w\/([a-z0-9-]+)$/);
  if (wsMatch && wsMatch[1] && WORKSPACE_SLUG_RE.test(wsMatch[1])) {
    pathView = 'home';
    pathWorkspace = wsMatch[1];
  }

  const queryView = parseQueryView(params.get('view'));
  const queryWorkspaceRaw = (params.get('workspace') ?? '').trim();
  const queryWorkspace = WORKSPACE_SLUG_RE.test(queryWorkspaceRaw) ? queryWorkspaceRaw : '';

  let resolvedView: WorkspaceView;
  if (pathView && pathView !== 'home') {
    resolvedView = pathView;
  } else if (queryView) {
    resolvedView = queryView === 'home' && legacyFilters ? 'library' : queryView;
  } else if (pathView === 'home') {
    resolvedView = 'home';
  } else if (legacyFilters) {
    resolvedView = 'library';
  } else {
    resolvedView = 'home';
  }

  const workspace =
    resolvedView === 'home' ? pathWorkspace || queryWorkspace : '';

  const gateway = resolvedView === 'hub-ai' ? params.get('gateway') : null;
  return {
    view: resolvedView,
    gateway: gateway === 'metapi' || gateway === 'sub2api' ? gateway : undefined,
    workspace,
    q: (params.get('q') ?? '').slice(0, 2000),
    groupId: params.get('groupId') ?? '',
    tagIds: [...new Set((params.get('tagIds') ?? '').split(',').filter(Boolean))].slice(0, 20),
    pinned:
      params.get('pinned') === 'true'
        ? true
        : params.get('pinned') === 'false'
          ? false
          : undefined,
    sort: sort === 'created' || sort === 'updated' || sort === 'title' ? sort : 'manual',
  };
}

export function navigationUrl(state: NavigationState): string {
  const basePath =
    state.view === 'home'
      ? state.workspace && WORKSPACE_SLUG_RE.test(state.workspace)
        ? `/w/${state.workspace}`
        : '/'
      : VIEW_TO_PATH[state.view];

  const params = new URLSearchParams();
  if (state.view === 'hub-ai' && state.gateway) params.set('gateway', state.gateway);
  if (state.q) params.set('q', state.q);
  if (state.groupId) params.set('groupId', state.groupId);
  if (state.tagIds.length) params.set('tagIds', state.tagIds.join(','));
  if (state.pinned !== undefined) params.set('pinned', String(state.pinned));
  if (state.sort !== 'manual') params.set('sort', state.sort);
  return `${basePath}${params.size ? `?${params}` : ''}`;
}

export function useNavigation(guard: () => boolean) {
  const [state, setState] = useState(() =>
    parseNavigation(window.location.search, window.location.pathname),
  );
  const current = useRef(state);
  current.current = state;
  const latestGuard = useRef(guard);
  latestGuard.current = guard;

  useEffect(() => {
    // Normalize legacy ?view=... URLs into clean canonical paths without adding a history entry
    const canonical = navigationUrl(current.current);
    const actual = `${window.location.pathname}${window.location.search}`;
    if (canonical !== actual) {
      window.history.replaceState(null, '', canonical);
    }

    const listener = () => {
      if (latestGuard.current()) {
        setState(parseNavigation(window.location.search, window.location.pathname));
      } else {
        window.history.pushState(null, '', navigationUrl(current.current));
      }
    };
    window.addEventListener('popstate', listener);
    return () => window.removeEventListener('popstate', listener);
  }, []);

  function navigate(patch: Partial<NavigationState>, replace = false) {
    if (!latestGuard.current()) return false;
    const next = { ...current.current, ...patch };
    window.history[replace ? 'replaceState' : 'pushState'](null, '', navigationUrl(next));
    current.current = next;
    setState(next);
    return true;
  }

  return { state, navigate };
}

export function asQuery(state: NavigationState): BookmarkQuery {
  return {
    q: state.q,
    groupId: state.groupId || undefined,
    tagIds: state.tagIds,
    pinned: state.pinned,
    sort: state.sort,
  };
}

export const hasFilters = (state: NavigationState) =>
  !!(
    state.q ||
    state.groupId ||
    state.tagIds.length ||
    state.pinned !== undefined ||
    state.sort !== 'manual'
  );
