import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect } from 'react';
import type {
  AiSettings,
  BookmarkPage,
  BookmarkQuery,
  Bootstrap,
  GlobalSearchResult,
  Homepage,
  InboxPage,
  InboxQuery,
  IntegrationsOverview,
  LayoutIndex,
  MemoPage,
  MemoQuery,
  ServiceConnection,
  SnapshotSubsetMetadata,
  SubscriptionTrafficSnapshot,
  TodoPage,
  TodoQuery,
  TodoWidgetFilter,
  WorkspaceBootstrap,
} from '@luypage/contracts';
import { ApiError } from './api';
import { useSession } from './session';

export function useWorkspace(bootstrapEnabled = true, layoutEnabled = true) {
  const { session, send, expired } = useSession();
  const root = ['private', session.user.id] as const;
  const bootstrap = useQuery({ queryKey: [...root, 'bootstrap'], queryFn: ({ signal }) => send<Bootstrap>('/api/bootstrap', { signal }), enabled: bootstrapEnabled && !expired });
  const layout = useQuery({ queryKey: [...root, 'layout'], queryFn: ({ signal }) => send<LayoutIndex>('/api/layout/index', { signal }), enabled: layoutEnabled && !expired });
  const client = useQueryClient();
  const refresh = () => client.invalidateQueries({ queryKey: root });
  const freshLayout = () => client.fetchQuery({ queryKey: [...root, 'layout'], queryFn: ({ signal }) => send<LayoutIndex>('/api/layout/index', { signal }), staleTime: 0 });
  return { bootstrap, layout, refresh, freshLayout };
}

export function useHomepage() {
  const { session, send, expired } = useSession();
  const query = useQuery({ queryKey: ['private', session.user.id, 'homepage'], queryFn: ({ signal }) => send<Homepage>('/api/homepage', { signal }), enabled: !expired, refetchOnWindowFocus: 'always' });
  const { refetch } = query;
  useEffect(() => {
    if (expired) return;
    // Visibility changes are handled by Query; window focus also covers side-by-side sessions.
    const onFocus = () => { if (document.visibilityState === 'visible') void refetch(); };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [expired, refetch]);
  return query;
}

export function useAiSettings(enabled = true) {
  const { session, send, expired } = useSession();
  return useQuery({
    queryKey: ['private', session.user.id, 'ai-settings'],
    queryFn: ({ signal }) => send<AiSettings>('/api/ai/settings', { signal }),
    enabled: enabled && !expired,
  });
}

export function useBookmarks(filters: BookmarkQuery, trash = false, enabled = true) {
  const { session, send, expired } = useSession();
  return useInfiniteQuery({
    queryKey: ['private', session.user.id, trash ? 'trash' : 'bookmarks', filters],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams();
      if (filters.homepageDevice) params.set('homepageDevice', filters.homepageDevice);
      if (filters.workspaceId) params.set('workspaceId', filters.workspaceId);
      if (filters.q) params.set('q', filters.q);
      if (filters.groupId) params.set('groupId', filters.groupId);
      if (filters.tagIds?.length) params.set('tagIds', filters.tagIds.join(','));
      if (filters.pinned !== undefined) params.set('pinned', String(filters.pinned));
      params.set('sort', filters.sort ?? 'manual');
      params.set('limit', String(filters.limit ?? 50));
      if (pageParam) params.set('cursor', pageParam);
      return send<BookmarkPage>(`${trash ? '/api/trash' : '/api/bookmarks'}?${params}`, { signal });
    },
    getNextPageParam: page => page.nextCursor,
    enabled: enabled && !expired,
    retry: (count, error) => !(error instanceof ApiError && [401, 403, 409, 422].includes(error.status)) && count < 1,
  });
}

export function useMemos(filters: MemoQuery, enabled = true) {
  const { session, send, expired } = useSession();
  return useInfiniteQuery({
    queryKey: ['private', session.user.id, 'memos', filters],
    initialPageParam: null as string | null,
    queryFn: async ({ pageParam, signal }) => {
      const params = new URLSearchParams();
      if (filters.q) params.set('q', filters.q);
      if (filters.pinned !== undefined) params.set('pinned', String(filters.pinned));
      params.set('limit', String(filters.limit ?? 50));
      if (pageParam) params.set('cursor', pageParam);
      return send<MemoPage>(`/api/memos?${params}`, { signal });
    },
    getNextPageParam: page => page.nextCursor,
    enabled: enabled && !expired,
    retry: (count, error) => !(error instanceof ApiError && [401, 403, 409, 422].includes(error.status)) && count < 1,
  });
}

export function useHomepageMemos(onlyPinned = false, enabled = true) {
  const { session, send, expired } = useSession();
  return useQuery({
    queryKey: ['private', session.user.id, 'memos', 'homepage', onlyPinned],
    queryFn: ({ signal }) =>
      send<MemoPage>(`/api/memos?limit=6${onlyPinned ? '&pinned=true' : ''}`, { signal }),
    enabled: enabled && !expired,
    refetchOnWindowFocus: 'always',
  });
}

export function localTodayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function useWorkspaceBootstrap(workspaceSlug?: string) {
  const { session, send, expired } = useSession();
  const query = useQuery({
    queryKey: ['private', session.user.id, 'workspace-bootstrap', workspaceSlug ?? ''],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams();
      if (workspaceSlug) params.set('workspace', workspaceSlug);
      params.set('today', localTodayIso());
      return send<WorkspaceBootstrap>(`/api/workspaces/bootstrap?${params}`, { signal });
    },
    enabled: !expired,
    refetchOnWindowFocus: 'always',
  });
  const { refetch } = query;
  useEffect(() => {
    if (expired) return;
    const onFocus = () => {
      if (document.visibilityState === 'visible') void refetch();
    };
    window.addEventListener('focus', onFocus);
    return () => window.removeEventListener('focus', onFocus);
  }, [expired, refetch]);
  return query;
}

export function useTodos(filters: TodoQuery, enabled = true) {
  const { session, send, expired } = useSession();
  return useQuery({
    queryKey: ['private', session.user.id, 'todos', filters],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams();
      if (filters.q) params.set('q', filters.q);
      if (filters.status) params.set('status', filters.status);
      if (filters.priority) params.set('priority', filters.priority);
      params.set('today', filters.todayDate ?? localTodayIso());
      params.set('limit', String(filters.limit ?? 100));
      return send<TodoPage>(`/api/todos?${params}`, { signal });
    },
    enabled: enabled && !expired,
    refetchOnWindowFocus: 'always',
  });
}

export function useWidgetTodos(filter: TodoWidgetFilter = 'all', enabled = true) {
  const query: TodoQuery =
    filter === 'today'
      ? { status: 'today', limit: 12 }
      : filter === 'high'
        ? { status: 'pending', priority: 'high', limit: 12 }
        : { status: 'pending', limit: 12 };
  return useTodos(query, enabled);
}

export function useGlobalSearch(q: string, enabled: boolean) {
  const { session, send, expired } = useSession();
  const trimmed = q.trim();
  return useQuery({
    queryKey: ['private', session.user.id, 'global-search', trimmed],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams();
      if (trimmed) params.set('q', trimmed);
      return send<GlobalSearchResult>(`/api/search?${params}`, { signal });
    },
    enabled: enabled && !expired,
    staleTime: 10_000,
  });
}

export function computeSnapshotStaleNotice(
  fetchedAt: string | null | undefined,
  connection?: ServiceConnection,
  subsetMeta?: SnapshotSubsetMetadata | null,
): string | null {
  const nowMs = Date.now();

  if (subsetMeta?.subsetStates) {
    const failedSubsets = Object.entries(subsetMeta.subsetStates)
      .filter(([, state]) => state === 'failed')
      .map(([name]) => name);
    const partialSubsets = Object.entries(subsetMeta.subsetStates)
      .filter(([, state]) => state === 'partial')
      .map(([name]) => name);

    if (failedSubsets.length > 0) {
      let oldestName: string | null = null;
      let oldestAgeSec = -1;
      for (const name of failedSubsets) {
        const subIso = subsetMeta.subsetFetchedAt?.[name];
        if (!subIso) continue;
        const subMs = Date.parse(subIso);
        if (!Number.isNaN(subMs)) {
          const age = Math.max(0, Math.floor((nowMs - subMs) / 1000));
          if (age > oldestAgeSec) {
            oldestAgeSec = age;
            oldestName = name;
          }
        }
      }
      if (oldestName && oldestAgeSec >= 0) {
        const mins = Math.max(1, Math.round(oldestAgeSec / 60));
        return `子集 ${failedSubsets.join('/')} 降级 · 上次成功采集于 ${mins} 分钟前`;
      }
      return `子集 ${failedSubsets.join('/')} 暂不可用 · 已保留未恢复告警`;
    }

    if (partialSubsets.length > 0) {
      return `子集 ${partialSubsets.join('/')} 已达分页上限 · 仅展示部分列表`;
    }
  }

  if (!fetchedAt) return null;
  const fetchedMs = Date.parse(fetchedAt);
  if (Number.isNaN(fetchedMs)) return null;
  const ageSec = Math.max(0, Math.floor((nowMs - fetchedMs) / 1000));
  const thresholdSec = Math.max(180, (connection?.pollIntervalSec ?? 120) * 2.5);
  const mins = Math.max(1, Math.round(ageSec / 60));
  if (connection?.lastStatus === 'error') {
    return `缓存于 ${mins} 分钟前 · 上游暂不可达`;
  }
  if (ageSec > thresholdSec) {
    return `缓存于 ${mins} 分钟前`;
  }
  return null;
}

export function useIntegrationsOverview(enabled = true) {
  const { session, send, expired } = useSession();
  const query = useQuery({
    queryKey: ['private', session.user.id, 'integrations', 'overview'],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ today: localTodayIso() });
      return send<IntegrationsOverview>(`/api/integrations/overview?${params}`, { signal });
    },
    enabled: enabled && !expired,
    refetchOnWindowFocus: 'always',
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
  const { refetch } = query;
  useEffect(() => {
    if (!enabled || expired) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refetch();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [enabled, expired, refetch]);
  return query;
}

export function useSubscriptionTraffic(enabled = true) {
  const { session, send, expired } = useSession();
  return useQuery({
    queryKey: ['private', session.user.id, 'subscription-traffic'],
    retry: false,
    staleTime: 30_000,
    queryFn: ({ signal }) => send<SubscriptionTrafficSnapshot>('/api/subscription-traffic', { signal }),
    enabled: enabled && !expired,
    refetchOnWindowFocus: true,
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
}

export function useInbox(queryInput: InboxQuery = {}, enabled = true) {
  const { session, send, expired } = useSession();
  const query = useQuery({
    queryKey: ['private', session.user.id, 'inbox', queryInput],
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ today: localTodayIso() });
      if (queryInput.filter) params.set('filter', queryInput.filter);
      if (queryInput.source) params.set('source', queryInput.source);
      return send<InboxPage>(`/api/inbox?${params}`, { signal });
    },
    enabled: enabled && !expired,
    refetchOnWindowFocus: 'always',
    refetchInterval: 60_000,
    refetchIntervalInBackground: false,
  });
  const { refetch } = query;
  useEffect(() => {
    if (!enabled || expired) return;
    const onVisible = () => {
      if (document.visibilityState === 'visible') void refetch();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => document.removeEventListener('visibilitychange', onVisible);
  }, [enabled, expired, refetch]);
  return query;
}
