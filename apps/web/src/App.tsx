import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check, CheckSquare, ChevronDown, CircleHelp, LoaderCircle, Menu, Plus, RefreshCw, Search, ShieldCheck,
  SlidersHorizontal, Sparkles, Tag as TagGlyph, X,
} from 'lucide-react';
import {
  MAX_LAYOUT_OPERATIONS, type AiOrganizeScope, type Bookmark, type HomepageShortcut, type LayoutIndex, type LayoutOperation,
  type LayoutPreferences, type MutationResult, type Todo,
} from '@luypage/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { ApiError, useCommand } from './api';
import { localTodayIso, useBookmarks, useWorkspace } from './data';
import { useSession, SessionNotice } from './session';
import { asQuery, emptyNavigation, hasFilters, useNavigation } from './NavigationState';
import { beginLayout, layoutChanged, moveInDraft, preferencesInDraft, type LayoutDraft } from './layout';
import { BookmarkBoard, BookmarkCard, type CardActions } from './BookmarkBoard';
import { BookmarkEditor } from './BookmarkEditor';
import { AiOrganizerModal } from './AiOrganizerModal';
import { BatchEditor } from './BatchEditor';
import { CollectionManager } from './CollectionManager';
import { Settings, type SettingsSection } from './Settings';
import type { SettingsProviderFilter } from './ServiceConnectionSettings';
import { CloudflareHubPage } from './CloudflareHubPage';
import { DevHubPage } from './DevHubPage';
import { HomePage } from './HomePage';
import { InboxPage } from './InboxPage';
import { LuycaHubPage, type LuycaHubTab } from './LuycaHubPage';
import { MemosPage } from './MemosPage';
import { AiGatewayHubPage } from './AiGatewayHubPage';
import { NekopsHubPage } from './NekopsHubPage';
import { TodosPage } from './TodosPage';
import type { BookmarkMenuAction } from './bookmark-context-menu';
import { ConfirmDialog, EmptyState, ErrorNotice, LoadingCards, Modal, safeWebsite, useBeforeUnload, type Confirmation } from './ui';
import { DesktopSidebar, WorkspaceSidebarContent, useSidebarCollapsed } from '@/components/WorkspaceSidebar';
import { COMMAND_ICONS, CommandPalette, buildGroupCommandEntry, type CommandEntry } from '@/components/CommandPalette';
import { useGlassPointerHighlight } from '@/lib/glass-pointer';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { Kbd } from '@/components/ui/kbd';
import { NativeSelect } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';

type EditorState = {
  bookmark?: Bookmark;
  groupId?: string | null;
  pinned?: boolean;
  quickAdd?: Pick<Bookmark, 'url' | 'title'>;
};

export function App({ quickAdd }: { quickAdd?: EditorState['quickAdd'] }) {
  useGlassPointerHighlight();
  const { session, send, expired } = useSession();
  const queryClient = useQueryClient();
  const command = useCommand(send);
  const layoutCommand = useCommand(send);
  const { collapsed: sidebarCollapsed, toggle: toggleSidebar } = useSidebarCollapsed();
  const [draft, setDraft] = useState<LayoutDraft | null>(null);
  const [layoutLoading, setLayoutLoading] = useState(false);
  const [pageError, setPageError] = useState<Error | null>(null);
  const [homepageActionPending, setHomepageActionPending] = useState(false);
  const homepageActionBusy = useRef(false);
  const [notification, setNotification] = useState('');
  const [mobileMenu, setMobileMenu] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [editor, setEditor] = useState<EditorState | null>(() => quickAdd ? { quickAdd } : null);
  const [manager, setManager] = useState<'groups' | 'tags' | null>(null);
  const [settingsFocus, setSettingsFocus] = useState<{
    section: SettingsSection;
    provider: SettingsProviderFilter;
  }>({ section: 'integrations', provider: 'all' });
  const [caHubTab, setCaHubTab] = useState<LuycaHubTab>('ssh');
  const [aiOrganizer, setAiOrganizer] = useState<{ scope?: AiOrganizeScope; groupId?: string; selected?: Bookmark[] } | null>(null);
  const [selectionMode, setSelectionMode] = useState(false);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [batchItems, setBatchItems] = useState<Bookmark[] | null>(null);
  const [confirmation, setConfirmation] = useState<Confirmation | null>(null);
  const [collapsedOverrides, setCollapsedOverrides] = useState<Record<string, boolean>>({});
  const homepageGuard = useRef<() => boolean>(() => true);
  const dirty = layoutChanged(draft);
  useBeforeUnload(dirty);

  function leaveLayout() {
    if (!homepageGuard.current()) return false;
    if (layoutCommand.pending || layoutLoading) return false;
    if (dirty && !window.confirm('布局尚未保存。放弃布局草稿并继续？')) return false;
    if (draft) {
      setDraft(null);
      layoutCommand.clearError();
    }
    if (editor) setEditor(null);
    return true;
  }

  const { state: nav, navigate } = useNavigation(leaveLayout);
  const isHomepage = nav.view === 'home' || nav.view === 'dashboard' || nav.view === 'desktop';
  const isMemos = nav.view === 'memos';
  const isTodos = nav.view === 'todos';
  const isInbox = nav.view === 'inbox';
  const isSettings = nav.view === 'settings';
  const isHubCa = nav.view === 'hub-ca';
  const isHubOps = nav.view === 'hub-ops';
  const isHubAi = nav.view === 'hub-ai';
  const isCloud = nav.view === 'hub-cloudflare';
  const isHubDev = nav.view === 'hub-dev';
  const isCustomPage =
    isMemos || isTodos || isInbox || isSettings || isHubCa || isHubOps || isHubAi || isHubDev || isCloud;

  useEffect(() => {
    document.title = `LuyPage · ${
      isHomepage
        ? nav.view === 'dashboard' ? '日常工作台' : nav.view === 'home' && !nav.workspace ? '浏览器主页' : '自定义桌面'
        : nav.view === 'memos'
          ? '备忘录'
          : nav.view === 'todos'
            ? '待办事项'
            : nav.view === 'inbox'
              ? '统一消息中心'
              : nav.view === 'settings'
                ? '系统设置'
                : nav.view === 'hub-ca'
                  ? 'LuyCA 证书与身份台'
                  : nav.view === 'hub-ops'
                    ? 'NekOps 运维与资产台'
                    : nav.view === 'hub-ai'
                      ? 'AI 网关台'
                      : isCloud ? 'Cloudflare 云服务台' : nav.view === 'hub-dev'
                        ? 'GitHub 收件箱'
                        : nav.view === 'trash'
                          ? '回收站'
                          : '收藏管理'
    }`;
  }, [nav.view, nav.workspace, isHomepage]);

  const { bootstrap, layout, refresh, freshLayout } = useWorkspace(
    !isHomepage || !!editor || !!manager || isSettings,
    !isHomepage && !isCustomPage,
  );

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        if (isHomepage || document.querySelector('dialog[open]')) return;
        event.preventDefault();
        setPaletteOpen(current => !current);
        return;
      }
      if (
        event.key !== '/' ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        (target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, dialog')))
      ) {
        return;
      }
      event.preventDefault();
      document.querySelector<HTMLInputElement>('input[type=search]')?.focus();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isHomepage]);

  const navRef = useRef(navigate);
  navRef.current = navigate;
  const [searchText, setSearchText] = useState(nav.q);
  useEffect(() => setSearchText(nav.q), [nav.q]);
  useEffect(() => {
    if (searchText === nav.q) return;
    const timer = window.setTimeout(() => navRef.current({ q: searchText }, true), 150);
    return () => window.clearTimeout(timer);
  }, [searchText, nav.q]);

  const filters = useMemo(() => asQuery(nav), [nav]);
  const filtered = hasFilters(nav);
  const trash = nav.view === 'trash';
  const bookmarks = useBookmarks(filters, trash, !isHomepage && !isCustomPage);
  const pinned = useBookmarks({ pinned: true, sort: 'manual' }, false, !isHomepage && !isCustomPage && !trash && !filtered);
  const loaded = useMemo(
    () => [...new Map((bookmarks.data?.pages.flatMap(page => page.items) ?? []).map(item => [item.id, item])).values()],
    [bookmarks.data],
  );
  const allLoaded = useMemo(
    () =>
      [
        ...new Map(
          [...loaded, ...(!trash && !filtered ? pinned.data?.pages.flatMap(page => page.items) ?? [] : [])].map(item => [
            item.id,
            item,
          ]),
        ).values(),
      ],
    [loaded, pinned.data, trash, filtered],
  );
  const selectedItems = allLoaded.filter(bookmark => selected.has(bookmark.id));
  const total = bookmarks.data?.pages[0]?.total ?? 0;
  const data = bootstrap.data;
  const index = draft?.index ?? layout.data;
  const groups = data?.groups ?? [];
  const tags = data?.tags ?? [];
  const selectedGroup = groups.find(group => group.id === nav.groupId);
  const title = trash
    ? '回收站'
    : nav.q
      ? '搜索结果'
      : nav.groupId
        ? selectedGroup?.name ?? (nav.groupId === 'ungrouped' ? '未分组' : '分组收藏')
        : nav.pinned === true
          ? '常用收藏'
          : nav.tagIds.length
            ? '标签筛选'
            : '全部收藏';
  const navKey = JSON.stringify(nav);
  useEffect(() => {
    setSelected(new Set());
    setSelectionMode(false);
  }, [navKey]);
  useEffect(() => {
    if (!notification) return;
    const timer = window.setTimeout(() => setNotification(''), 5000);
    return () => window.clearTimeout(timer);
  }, [notification]);

  function notify(message: string) {
    setNotification(message);
  }
  function navigateTo(patch: Parameters<typeof navigate>[0]) {
    if (navigate(patch)) setMobileMenu(false);
  }
  function add(groupId: string | null = null, pinned = false) {
    if (leaveLayout()) {
      setSelectionMode(false);
      setSelected(new Set());
      setEditor({ groupId, pinned });
    }
  }
  function openSettingsPage(
    section: SettingsSection = 'integrations',
    provider: SettingsProviderFilter = 'all',
  ) {
    if (leaveLayout()) {
      setSettingsFocus({ section, provider });
      navigateTo({ ...emptyNavigation, view: 'settings' });
    }
  }
  function openManager(type: 'groups' | 'tags') {
    if (leaveLayout()) {
      setMobileMenu(false);
      setManager(type);
    }
  }
  function changePreference(patch: Partial<LayoutPreferences>) {
    setDraft(current => (current && !current.reset ? preferencesInDraft(current, patch) : current));
  }
  function move(operation: LayoutOperation) {
    if (draft && draft.operations.length >= MAX_LAYOUT_OPERATIONS) {
      setPageError(new Error('本次调整已达到上限，请先保存布局再继续整理。'));
      return;
    }
    setDraft(current => (current && !current.reset && !layoutCommand.pending ? moveInDraft(current, operation) : current));
  }
  function collapse(id: string) {
    if (draft) {
      if (draft.reset || layoutCommand.pending) return;
      const ids = draft.index.preferences.collapsedGroupIds;
      changePreference({ collapsedGroupIds: ids.includes(id) ? ids.filter(value => value !== id) : [...ids, id] });
    } else {
      setCollapsedOverrides(current => ({ ...current, [id]: !(current[id] ?? index?.preferences.collapsedGroupIds.includes(id)) }));
    }
  }

  async function startLayout() {
    if (layoutLoading || draft) return;
    if ((isHomepage || isCustomPage || trash || filtered) && !navigate({ ...emptyNavigation })) return;
    setSelectionMode(false);
    setSelected(new Set());
    setPageError(null);
    layoutCommand.clearError();
    setLayoutLoading(true);
    try {
      setDraft(beginLayout(await freshLayout()));
      setCollapsedOverrides({});
    } catch (cause) {
      setPageError(cause instanceof Error ? cause : new Error('无法加载完整布局索引。'));
    } finally {
      setLayoutLoading(false);
    }
  }

  async function saveLayout() {
    if (!draft) return;
    try {
      await layoutCommand.execute<MutationResult<LayoutIndex>>('/api/layout', 'PUT', {
        baseRevision: draft.base.revision,
        operations: draft.operations,
        preferences: draft.index.preferences,
        ...(draft.reset ? { reset: true } : {}),
      });
      setDraft(null);
      setCollapsedOverrides({});
      notify('布局已保存');
      void refresh();
    } catch {
      /* Keep the exact draft and operation receipt. */
    }
  }

  async function previewDefault() {
    if (!draft || !window.confirm('预览默认布局？当前布局草稿将被替换；收藏归属保持已保存的状态，确认保存后才会生效。')) return;
    const base = draft.base;
    setLayoutLoading(true);
    setPageError(null);
    try {
      const preview = await send<LayoutIndex>('/api/layout/default-preview');
      if (preview.revision !== base.revision) {
        throw new ApiError(
          '数据已在其他设备更新。默认预览未应用，当前布局草稿仍保留；请查看最新布局后重新整理。',
          'VERSION_CONFLICT',
          409,
        );
      }
      setDraft({ base, index: preview, operations: [], reset: true });
      layoutCommand.clearError();
    } catch (cause) {
      setPageError(cause instanceof Error ? cause : new Error('无法加载默认布局预览。'));
    } finally {
      setLayoutLoading(false);
    }
  }

  async function restartLayout() {
    if (!window.confirm('放弃当前布局草稿，重新加载最新布局？')) return;
    setLayoutLoading(true);
    try {
      const latest = await freshLayout();
      setDraft(beginLayout(latest));
      setPageError(null);
      layoutCommand.clearError();
      void bootstrap.refetch();
    } catch (cause) {
      setPageError(cause instanceof Error ? cause : new Error('无法读取最新布局。'));
    } finally {
      setLayoutLoading(false);
    }
  }

  function confirmBookmark(bookmark: Bookmark, action: 'trash' | 'restore' | 'delete') {
    command.clearError();
    setConfirmation({
      title: action === 'delete' ? '永久删除这条收藏？' : action === 'restore' ? '恢复这条收藏？' : '移入回收站？',
      description:
        action === 'delete'
          ? `“${bookmark.title}”将永久删除，此操作无法恢复。`
          : action === 'restore'
            ? `将恢复“${bookmark.title}”。原分组不存在时会放入未分组。`
            : `“${bookmark.title}”将移入回收站，可以随时恢复。`,
      label: action === 'delete' ? '确认永久删除' : action === 'restore' ? '恢复收藏' : '移入回收站',
      danger: action !== 'restore',
      run: async () => {
        const path =
          action === 'trash'
            ? `/api/bookmarks/${encodeURIComponent(bookmark.id)}/trash`
            : action === 'restore'
              ? `/api/trash/${encodeURIComponent(bookmark.id)}/restore`
              : `/api/trash/${encodeURIComponent(bookmark.id)}`;
        await command.execute(path, action === 'delete' ? 'DELETE' : 'POST', { version: bookmark.version });
        setConfirmation(null);
        setSelected(current => new Set([...current].filter(id => id !== bookmark.id)));
        notify(action === 'restore' ? '收藏已恢复' : action === 'delete' ? '收藏已永久删除' : '已移入回收站');
        void refresh();
      },
    });
  }

  async function pin(bookmark: Bookmark) {
    try {
      await command.execute(`/api/bookmarks/${encodeURIComponent(bookmark.id)}`, 'PATCH', {
        url: bookmark.url,
        title: bookmark.title,
        note: bookmark.note,
        groupId: bookmark.groupId,
        tagIds: bookmark.tagIds,
        icon: bookmark.icon,
        pinned: !bookmark.pinned,
        version: bookmark.version,
      });
      notify(bookmark.pinned ? '已取消常用' : '已加入常用收藏');
      void refresh();
    } catch {
      /* A retry of this card uses the same operation ID. */
    }
  }

  async function homepageBookmarkAction(shortcut: HomepageShortcut, action: BookmarkMenuAction) {
    if (homepageActionBusy.current || command.pending || !leaveLayout()) return;
    homepageActionBusy.current = true;
    setHomepageActionPending(true);
    setPageError(null);
    command.clearError();
    try {
      const bookmark = await send<Bookmark>(`/api/bookmarks/${encodeURIComponent(shortcut.id)}`);
      if (bookmark.deletedAt) throw new Error('这条收藏已移入回收站，请刷新主页。');
      if (action === 'edit') setEditor({ bookmark });
      else if (action === 'pin') await pin(bookmark);
      else confirmBookmark(bookmark, 'trash');
    } catch (cause) {
      setPageError(cause instanceof Error ? cause : new Error('无法读取收藏，请重试。'));
    } finally {
      homepageActionBusy.current = false;
      setHomepageActionPending(false);
    }
  }

  const actions: CardActions = {
    editing: !!draft,
    locked: layoutCommand.pending || layoutLoading || !!draft?.reset,
    selecting: selectionMode,
    selected,
    trash,
    onSelect: bookmark =>
      setSelected(current => {
        const next = new Set(current);
        if (next.has(bookmark.id)) next.delete(bookmark.id);
        else next.add(bookmark.id);
        return next;
      }),
    onEdit: bookmark => {
      if (leaveLayout()) setEditor({ bookmark });
    },
    onPin: bookmark => void pin(bookmark),
    onTrash: bookmark => confirmBookmark(bookmark, 'trash'),
    onRestore: bookmark => confirmBookmark(bookmark, 'restore'),
    onDelete: bookmark => confirmBookmark(bookmark, 'delete'),
  };

  const latestRevision = Math.max(data?.revision ?? 0, layout.data?.revision ?? 0, bookmarks.data?.pages[0]?.revision ?? 0);
  const collapsed = index?.preferences.collapsedGroupIds ?? [];
  const effectiveCollapsed = draft
    ? collapsed
    : groups.filter(group => collapsedOverrides[group.id] ?? collapsed.includes(group.id)).map(group => group.id);

  const overlays = (
    <>
      {notification && (
        <div
          className="glass-surface fixed bottom-6 left-1/2 z-80 flex max-w-[calc(100vw-24px)] -translate-x-1/2 items-center gap-2.5 rounded-full px-4 py-2 text-sm text-foreground"
          role="status"
        >
          <Check size={16} className="text-emerald-500" />
          <span>{notification}</span>
          <Button variant="ghost" size="icon-sm" className="size-6 rounded-full" aria-label="关闭提示" onClick={() => setNotification('')}>
            <X />
          </Button>
        </div>
      )}
      {editor && data && (
        <BookmarkEditor
          navigationGuard={homepageGuard}
          bookmark={editor.bookmark}
          quickAdd={editor.quickAdd}
          latest={allLoaded.find(bookmark => bookmark.id === editor.bookmark?.id)}
          groupId={editor.groupId}
          defaultPinned={editor.pinned}
          groups={groups}
          tags={tags}
          onSaved={() => {
            setEditor(null);
            notify('收藏已保存');
            void refresh();
          }}
          onRefresh={() => void refresh()}
          onClose={() => setEditor(null)}
          onTrashView={() => {
            setEditor(null);
            navigateTo({ ...emptyNavigation, view: 'trash' });
          }}
        />
      )}
      {manager && <CollectionManager initialTab={manager} groups={groups} tags={tags} onRefresh={() => void refresh()} onClose={() => setManager(null)} />}
      {aiOrganizer && data && (
        <AiOrganizerModal
          groups={groups}
          counts={data.counts}
          initialScope={aiOrganizer.scope}
          initialGroupId={aiOrganizer.groupId}
          selectedBookmarks={aiOrganizer.selected ?? []}
          onOpenSettings={() => {
            setAiOrganizer(null);
            openSettingsPage('ai');
          }}
          onRefresh={() => void refresh()}
          onClose={() => setAiOrganizer(null)}
        />
      )}
      {batchItems && (
        <BatchEditor
          selected={batchItems}
          latest={allLoaded}
          groups={groups}
          tags={tags}
          trash={trash}
          onRefresh={() => void refresh()}
          onSelection={ids => setSelected(new Set(ids))}
          onClose={() => setBatchItems(null)}
        />
      )}
      {confirmation && (
        <ConfirmDialog
          confirmation={confirmation}
          pending={command.pending}
          error={command.error}
          onClose={() => {
            setConfirmation(null);
            command.clearError();
          }}
        />
      )}
      {editor && !data && (
        <Modal title={editor.bookmark ? '编辑收藏' : '添加收藏'} onClose={() => setEditor(null)}>
          <ErrorNotice error={bootstrap.error} retry={() => void bootstrap.refetch()} />
          {bootstrap.isPending && (
            <p className="text-sm text-muted-foreground" role="status">正在读取分组和标签…</p>
          )}
        </Modal>
      )}
      {aiOrganizer && !data && (
        <Modal title="AI 整理收藏" onClose={() => setAiOrganizer(null)}>
          <ErrorNotice error={bootstrap.error} retry={() => void bootstrap.refetch()} />
          {bootstrap.isPending && (
            <p className="text-sm text-muted-foreground" role="status">正在读取分组和标签…</p>
          )}
        </Modal>
      )}
    </>
  );

  if (isHomepage) {
    return (
      <>
        <HomePage
          key={nav.view + ':' + nav.workspace}
          mode={nav.view === 'dashboard' ? 'dashboard' : nav.view === 'desktop' || nav.workspace ? 'desktop' : 'start'}
          collapsed={sidebarCollapsed}
          toggleSidebar={toggleSidebar}
          onPinned={() => navigateTo({ ...emptyNavigation, pinned: true })}
          onStart={() => navigateTo({ ...emptyNavigation, view: 'home' })}
          onDashboard={() => navigateTo({ ...emptyNavigation, view: 'dashboard' })}
          workspaceSlug={nav.workspace}
          onSelectWorkspace={slug => navigateTo({ ...emptyNavigation, view: slug ? 'home' : 'desktop', workspace: slug })}
          onLibrary={(groupId, q) => navigateTo({ ...emptyNavigation, groupId: groupId ?? '', q: q ?? '' })}
          onMemos={q => navigateTo({ ...emptyNavigation, view: 'memos', q: q ?? '' })}
          onTodos={q => navigateTo({ ...emptyNavigation, view: 'todos', q: q ?? '' })}
          onInbox={() => navigateTo({ ...emptyNavigation, view: 'inbox' })}
          onHubCa={tab => {
            if (tab) setCaHubTab(tab);
            navigateTo({ ...emptyNavigation, view: 'hub-ca' });
          }}
          onHubOps={() => navigateTo({ ...emptyNavigation, view: 'hub-ops' })}
          onHubAi={gateway => navigateTo({ ...emptyNavigation, view: 'hub-ai', gateway })}
          onCloud={() => navigateTo({ ...emptyNavigation, view: 'hub-cloudflare' })}
          onHubDev={() => navigateTo({ ...emptyNavigation, view: 'hub-dev' })}
          onTrash={() => navigateTo({ ...emptyNavigation, view: 'trash' })}
          onAdd={add}
          onAccount={() => openSettingsPage('integrations')}
          onBookmarkAction={homepageBookmarkAction}
          bookmarkActionPending={homepageActionPending || command.pending || expired}
          actionError={pageError ?? (!confirmation ? command.error : null)}
          navigationGuard={homepageGuard}
        />
        {overlays}
      </>
    );
  }

  const orderedGroups = (layout.data?.groupOrder ?? groups.map(group => group.id))
    .map(id => groups.find(group => group.id === id))
    .filter((group): group is NonNullable<typeof group> => group !== undefined);

  const sidebarGroups = [
    ...orderedGroups.map(group => ({
      id: group.id,
      name: group.name,
      count: group.count,
      active: !trash && nav.groupId === group.id,
      onClick: () => navigateTo({ ...emptyNavigation, groupId: group.id }),
    })),
    ...((data?.counts.ungrouped ?? 0) > 0
      ? [
          {
            id: null,
            name: '未分组',
            count: data?.counts.ungrouped,
            active: !trash && nav.groupId === 'ungrouped',
            onClick: () => navigateTo({ ...emptyNavigation, groupId: 'ungrouped' }),
          },
        ]
      : []),
  ];

  const workspaceSidebarProps = {
    variant: 'workspace' as const,
    collapsed: sidebarCollapsed,
    onToggleCollapse: toggleSidebar,
    displayName: session.user.displayName,
    isLocal: session.local,
    authMode: session.authMode,
    onOpenCommandPalette: () => {
      setMobileMenu(false);
      setPaletteOpen(true);
    },
    onBrandClick: () => navigateTo({ ...emptyNavigation, view: 'home' }),
    onInbox: () => navigateTo({ ...emptyNavigation, view: 'inbox' }),
    onHubCa: () => navigateTo({ ...emptyNavigation, view: 'hub-ca' }),
    onHubOps: () => navigateTo({ ...emptyNavigation, view: 'hub-ops' }),
    onHubAi: () => navigateTo({ ...emptyNavigation, view: 'hub-ai' }),
    onCloud: () => navigateTo({ ...emptyNavigation, view: 'hub-cloudflare' }),
    onHubDev: () => navigateTo({ ...emptyNavigation, view: 'hub-dev' }),
    activeNav: (isSettings
      ? 'settings'
      : isCloud ? 'hub-cloudflare' : isHubDev
        ? 'hub-dev'
        : isHubAi
          ? 'hub-ai'
          : isHubOps
            ? 'hub-ops'
            : isHubCa
              ? 'hub-ca'
              : isInbox
                ? 'inbox'
                : isTodos
                  ? 'todos'
                  : isMemos
                    ? 'memos'
                    : trash
                      ? 'trash'
                      : nav.pinned === true && !nav.q && !nav.groupId && !nav.tagIds.length
                        ? 'pinned'
                        : !trash && !filtered
                          ? 'all'
                          : 'filtered') as
      | 'all'
      | 'pinned'
      | 'trash'
      | 'memos'
      | 'todos'
      | 'inbox'
      | 'settings'
      | 'hub-ca'
      | 'hub-ops'
      | 'hub-ai'
      | 'hub-cloudflare'
      | 'hub-dev'
      | 'filtered',
    counts: data?.counts,
    groups: sidebarGroups,
    tags: tags.map(tag => ({
      id: tag.id,
      name: tag.name,
      selected: nav.tagIds.includes(tag.id),
      onClick: () =>
        navigateTo({
          tagIds: nav.tagIds.includes(tag.id) ? nav.tagIds.filter(id => id !== tag.id) : [...nav.tagIds, tag.id],
        }),
    })),
    onHome: () => navigateTo({ ...emptyNavigation, view: 'dashboard' }),
    onAll: () => navigateTo({ ...emptyNavigation }),
    onPinned: () => navigateTo({ ...emptyNavigation, pinned: true }),
    onMemos: () => navigateTo({ ...emptyNavigation, view: 'memos' }),
    onTodos: () => navigateTo({ ...emptyNavigation, view: 'todos' }),
    onTrash: () => navigateTo({ ...emptyNavigation, view: 'trash' }),
    onAdd: () => {
      setMobileMenu(false);
      add(nav.groupId && nav.groupId !== 'ungrouped' ? nav.groupId : null);
    },
    onManageGroups: () => openManager('groups'),
    onManageTags: () => openManager('tags'),
    onSettings: () => openSettingsPage('integrations'),
  };

  const commandEntries: CommandEntry[] = [
    {
      id: 'nav:dashboard',
      group: '视图导航',
      label: '日常工作台',
      icon: COMMAND_ICONS.layout,
      keywords: 'dashboard 工作台',
      run: () => navigateTo({ ...emptyNavigation, view: 'dashboard' }),
    },
    {
      id: 'nav:home',
      group: '视图导航',
      label: '返回起始主页',
      icon: COMMAND_ICONS.home,
      keywords: 'home 主页',
      run: () => navigateTo({ ...emptyNavigation, view: 'home' }),
    },
    {
      id: 'nav:all',
      group: '视图导航',
      label: '全部收藏',
      icon: COMMAND_ICONS.all,
      keywords: 'all library 全部',
      run: () => navigateTo({ ...emptyNavigation }),
    },
    {
      id: 'nav:pinned',
      group: '视图导航',
      label: '常用收藏',
      icon: COMMAND_ICONS.pinned,
      keywords: 'pinned 常用',
      run: () => navigateTo({ ...emptyNavigation, pinned: true }),
    },
    {
      id: 'nav:inbox',
      group: '视图导航',
      label: '统一消息中心',
      icon: COMMAND_ICONS.inbox,
      keywords: 'inbox alert 消息 告警 通知',
      run: () => navigateTo({ ...emptyNavigation, view: 'inbox' }),
    },
    {
      id: 'nav:hub-ca',
      group: '基础设施',
      label: 'LuyCA 证书与身份操作台',
      icon: COMMAND_ICONS.ca,
      keywords: 'ca luyca ssh cert 证书 签发',
      run: () => navigateTo({ ...emptyNavigation, view: 'hub-ca' }),
    },
    {
      id: 'nav:hub-ops',
      group: '基础设施与研发',
      label: 'NekOps 运维与资产续费台',
      icon: COMMAND_ICONS.ops,
      keywords: 'nekops ops vps server 运维 监控 续费',
      run: () => navigateTo({ ...emptyNavigation, view: 'hub-ops' }),
    },
    {
      id: 'nav:hub-ai',
      group: '基础设施与研发',
      label: 'Metapi AI 网关与路由台',
      icon: COMMAND_ICONS.ai,
      keywords: 'metapi ai llm token 消费 模型 渠道 路由 余额',
      run: () => navigateTo({ ...emptyNavigation, view: 'hub-ai', gateway: 'metapi' }),
    },
    {
      id: 'nav:hub-sub2api',
      group: '基础设施与研发',
      label: 'Sub2API AI 网关台',
      icon: COMMAND_ICONS.ai,
      keywords: 'sub2api ai llm token 全站 用量 账号 限流',
      run: () => navigateTo({ ...emptyNavigation, view: 'hub-ai', gateway: 'sub2api' }),
    },
    {
      id: 'nav:hub-cloudflare', group: '基础设施与研发', label: 'Cloudflare 云服务台',
      icon: COMMAND_ICONS.ops, keywords: 'cloudflare cf workers d1 域名 额度 用量',
      run: () => navigateTo({ ...emptyNavigation, view: 'hub-cloudflare' }),
    },
    {
      id: 'nav:hub-dev',
      group: '基础设施与研发',
      label: 'GitHub 收件箱',
      icon: COMMAND_ICONS.dev,
      keywords: 'github pr issue actions ci 研发 仓库',
      run: () => navigateTo({ ...emptyNavigation, view: 'hub-dev' }),
    },
    {
      id: 'nav:todos',
      group: '视图导航',
      label: '待办事项',
      icon: COMMAND_ICONS.todo,
      keywords: 'todo task 待办 任务 清单',
      run: () => navigateTo({ ...emptyNavigation, view: 'todos' }),
    },
    {
      id: 'nav:memos',
      group: '视图导航',
      label: '备忘录',
      icon: COMMAND_ICONS.memo,
      keywords: 'memo note 备忘录 笔记 markdown',
      run: () => navigateTo({ ...emptyNavigation, view: 'memos' }),
    },
    {
      id: 'nav:trash',
      group: '视图导航',
      label: '回收站',
      icon: COMMAND_ICONS.trash,
      keywords: 'trash 回收站',
      run: () => navigateTo({ ...emptyNavigation, view: 'trash' }),
    },
    {
      id: 'act:add',
      group: '快速操作',
      label: '添加收藏',
      icon: COMMAND_ICONS.add,
      keywords: 'add 新建',
      run: () => add(nav.groupId && nav.groupId !== 'ungrouped' ? nav.groupId : null),
    },
    ...(!trash && !draft
      ? [
          {
            id: 'act:ai-organize',
            group: '快速操作',
            label: 'AI 整理收藏',
            icon: <Sparkles className="size-4" />,
            keywords: 'ai organize 智能 整理 分组 标签',
            run: () => {
              if (leaveLayout()) {
                setAiOrganizer({
                  groupId: nav.groupId && nav.groupId !== 'ungrouped' ? nav.groupId : undefined,
                });
              }
            },
          },
          {
            id: 'act:layout',
            group: '快速操作',
            label: '编辑布局',
            icon: COMMAND_ICONS.layout,
            keywords: 'layout 布局',
            run: () => void startLayout(),
          },
        ]
      : []),
    {
      id: 'act:settings',
      group: '视图导航',
      label: '系统设置',
      icon: COMMAND_ICONS.settings,
      keywords: 'settings 设置 连接器 导入 导出 账号',
      run: () => openSettingsPage('integrations'),
    },
    ...orderedGroups.map(group =>
      buildGroupCommandEntry(group.id, group.name, group.count, () => navigateTo({ ...emptyNavigation, groupId: group.id })),
    ),
    ...allLoaded.slice(0, 20).map(item => ({
      id: `bm:${item.id}`,
      group: '已加载书签',
      label: item.title,
      hint: item.url,
      icon: <Sparkles className="size-4" />,
      href: safeWebsite(item.url),
    })),
  ];

  return (
    <div className="relative min-h-dvh text-foreground md:flex">
      <div className="glass-ambient-bg" aria-hidden="true" />
      <a href="#main-content" className="skip-link">跳转到主要内容</a>
      <DesktopSidebar {...workspaceSidebarProps} />
      {mobileMenu && (
        <Modal title="导航菜单" onClose={() => setMobileMenu(false)} className="mobile-nav-modal">
          <WorkspaceSidebarContent inDrawer {...workspaceSidebarProps} />
        </Modal>
      )}

      <main
        id="main-content"
        className="min-w-0 flex-1"
      >
        {/* Mobile Header */}
        <header className="glass-surface mx-2.5 mt-2.5 flex items-center justify-between rounded-2xl px-3.5 py-2.5 min-[1051px]:hidden">
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="打开导航菜单"
            onClick={() => setMobileMenu(true)}
          >
            <Menu />
          </Button>
          <span className="inline-flex items-center gap-2 text-sm font-semibold text-foreground">
            <span className="grid size-6 place-items-center rounded-md bg-gradient-to-br from-sky-400 to-indigo-500 text-xs font-bold text-white">
              L
            </span>
            LuyPage
          </span>
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label="快速跳转"
            onClick={() => setPaletteOpen(true)}
          >
            <Search />
          </Button>
        </header>

        <div className="mx-auto flex max-w-[1080px] flex-col gap-5 px-4 py-5 md:px-6 md:py-7">
          <SessionNotice />

          {isSettings ? (
            <Settings
              initialSection={settingsFocus.section}
              initialProvider={settingsFocus.provider}
              onBackHome={() => navigateTo({ ...emptyNavigation, view: 'dashboard' })}
              onOpenCommandPalette={() => setPaletteOpen(true)}
              onManage={openManager}
              onLayout={() => void startLayout()}
              onOrganize={() => setAiOrganizer({})}
              onNotify={notify}
            />
          ) : isHubCa ? (
            <LuycaHubPage
              initialTab={caHubTab}
              onOpenSettings={() => openSettingsPage('integrations', 'luyca')}
              onOpenCommandPalette={() => setPaletteOpen(true)}
              onNotify={notify}
            />
          ) : isHubOps ? (
            <NekopsHubPage
              onOpenSettings={() => openSettingsPage('integrations', 'nekops')}
              onOpenCommandPalette={() => setPaletteOpen(true)}
              onNotify={notify}
            />
          ) : isHubAi ? (
            <AiGatewayHubPage
              gateway={nav.gateway}
              onSelect={gateway => navigateTo({ ...emptyNavigation, view: 'hub-ai', gateway })}
              onOpenSettings={gateway => openSettingsPage('integrations', gateway)}
              onOpenCommandPalette={() => setPaletteOpen(true)}
              onNotify={notify}
            />
          ) : isCloud ? (
            <CloudflareHubPage onOpenSettings={() => openSettingsPage('integrations', 'cloudflare')} />
          ) : isHubDev ? (
            <DevHubPage
              onOpenSettings={() => openSettingsPage('integrations', 'github')}
              onOpenCommandPalette={() => setPaletteOpen(true)}
              onNotify={notify}
            />
          ) : isInbox ? (
            <InboxPage
              onNavigateView={view => navigateTo({ ...emptyNavigation, view })}
              onOpenCommandPalette={() => setPaletteOpen(true)}
              onNotify={notify}
            />
          ) : isTodos ? (
            <TodosPage
              initialQuery={nav.q}
              onOpenCommandPalette={() => setPaletteOpen(true)}
              onNotify={notify}
            />
          ) : isMemos ? (
            <MemosPage
              initialQuery={nav.q}
              onOpenCommandPalette={() => setPaletteOpen(true)}
              onNotify={notify}
              navigationGuard={homepageGuard}
            />
          ) : (
            <>
          {/* Heading */}
          <section className="flex flex-wrap items-center justify-between gap-3 pt-1">
            <div className="min-w-0">
              <div className="flex items-center gap-2.5">
                <h1 className="text-2xl font-bold tracking-tight text-foreground">{title}</h1>
                {data && (
                  <Badge variant="secondary" className="rounded-full px-2.5 tabular-nums">
                    {filtered || trash ? total : data.counts.active}
                  </Badge>
                )}
              </div>
              <p className="mt-1 text-xs text-muted-foreground">
                {trash ? '暂时移除的收藏保存在这里，不会自动清空。' : '集中整理书签、分组与标签，支持拖拽排序与快捷键搜索。'}
              </p>
            </div>
            <div className="flex items-center gap-2">
              <Button
                variant="outline"
                size="sm"
                className="hidden sm:inline-flex text-muted-foreground"
                onClick={() => setPaletteOpen(true)}
              >
                <Search data-icon="inline-start" />
                快速跳转
                <Kbd aria-hidden="true" className="ml-1">⌘K</Kbd>
              </Button>
              <Badge variant="outline" className="hidden lg:inline-flex gap-1 bg-card/70 text-muted-foreground backdrop-blur-sm">
                <ShieldCheck className="size-3 text-emerald-500" />
                仅你可见
              </Badge>
              <Button
                onClick={() => add(nav.groupId && nav.groupId !== 'ungrouped' ? nav.groupId : null)}
                disabled={layoutCommand.pending || layoutLoading}
              >
                <Plus data-icon="inline-start" />
                添加收藏
              </Button>
            </div>
          </section>

          {/* Frosted Glass Search & Filter Toolbar */}
          <div className="glass-surface flex flex-col gap-2.5 rounded-[18px] p-2.5">
            <div className="flex flex-wrap items-center gap-2">
              <div className="flex h-9 min-w-0 flex-1 basis-full items-center gap-2 rounded-xl border border-input bg-card/85 px-3 shadow-2xs focus-within:border-ring focus-within:ring-3 focus-within:ring-ring/20 sm:basis-48">
                <Search className="size-4 shrink-0 text-muted-foreground" />
                <input
                  type="search"
                  aria-label={trash ? '搜索回收站' : '搜索收藏'}
                  placeholder={trash ? '搜索回收站中的收藏…' : '搜索标题、网址、备注（按 / 聚焦）'}
                  value={searchText}
                  onChange={event => {
                    if (leaveLayout()) setSearchText(event.target.value);
                  }}
                  className="h-full min-w-0 flex-1 bg-transparent text-sm text-foreground placeholder:text-muted-foreground focus:outline-none"
                />
                <Kbd aria-hidden="true">/</Kbd>
              </div>
              <NativeSelect
                aria-label="分组筛选"
                value={nav.groupId}
                className="h-9 w-auto max-w-44 text-xs"
                onChange={event => navigateTo({ groupId: event.target.value })}
              >
                <option value="">全部分组</option>
                <option value="ungrouped">未分组</option>
                {groups.map(group => (
                  <option key={group.id} value={group.id}>{group.name}</option>
                ))}
              </NativeSelect>
              <NativeSelect
                aria-label="常用筛选"
                value={nav.pinned === undefined ? '' : String(nav.pinned)}
                className="h-9 w-auto text-xs"
                onChange={event =>
                  navigateTo({ pinned: event.target.value === '' ? undefined : event.target.value === 'true' })
                }
              >
                <option value="">全部收藏</option>
                <option value="true">仅常用</option>
                <option value="false">非常用</option>
              </NativeSelect>
              <details className="relative">
                <summary className="inline-flex h-9 list-none items-center gap-1.5 rounded-xl border border-input bg-card/85 px-3 text-xs text-foreground shadow-2xs hover:bg-card">
                  <TagGlyph size={13} className="text-muted-foreground" />
                  <span>标签{nav.tagIds.length ? ` · ${nav.tagIds.length}` : ''}</span>
                  <ChevronDown size={12} className="text-muted-foreground" />
                </summary>
                <div className="glass-surface absolute left-0 top-10 z-25 w-72 rounded-2xl p-3.5 text-popover-foreground">
                  <strong className="mb-2 block text-xs font-semibold">包含全部所选标签</strong>
                  <div className="flex flex-wrap gap-1.5">
                    {tags.length ? (
                      tags.map(tag => (
                        <button
                          key={tag.id}
                          type="button"
                          aria-pressed={nav.tagIds.includes(tag.id)}
                          onClick={() =>
                            navigateTo({
                              tagIds: nav.tagIds.includes(tag.id)
                                ? nav.tagIds.filter(id => id !== tag.id)
                                : [...nav.tagIds, tag.id],
                            })
                          }
                          className={cn(
                            'inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-xs transition-colors',
                            nav.tagIds.includes(tag.id)
                              ? 'border-primary/40 bg-primary/12 font-medium text-primary'
                              : 'border-border bg-card/80 text-muted-foreground hover:bg-accent',
                          )}
                        >
                          {tag.name}
                        </button>
                      ))
                    ) : (
                      <p className="text-xs text-muted-foreground">还没有标签</p>
                    )}
                  </div>
                </div>
              </details>
              <NativeSelect
                aria-label="收藏排序"
                value={nav.sort}
                className="h-9 w-auto text-xs"
                onChange={event => navigateTo({ sort: event.target.value as typeof nav.sort })}
              >
                <option value="manual">手动顺序</option>
                <option value="created">添加时间</option>
                <option value="updated">修改时间</option>
                <option value="title">标题</option>
              </NativeSelect>
              <Button
                variant={selectionMode ? 'default' : 'outline'}
                size="sm"
                className="h-9"
                onClick={() => {
                  if (leaveLayout()) {
                    setSelectionMode(value => !value);
                    setSelected(new Set());
                  }
                }}
                disabled={!allLoaded.length || layoutLoading || layoutCommand.pending}
              >
                <CheckSquare data-icon="inline-start" />
                {selectionMode ? '退出多选' : '批量管理'}
              </Button>
              {!trash && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9"
                  onClick={() => {
                    if (leaveLayout()) {
                      setAiOrganizer({
                        groupId: nav.groupId && nav.groupId !== 'ungrouped' ? nav.groupId : undefined,
                      });
                    }
                  }}
                  disabled={!!draft || layoutLoading || layoutCommand.pending}
                >
                  <Sparkles data-icon="inline-start" />
                  AI 整理
                </Button>
              )}
              {!trash && (
                <Button
                  variant="outline"
                  size="sm"
                  className="h-9"
                  onClick={() => void startLayout()}
                  disabled={!!draft || layoutLoading}
                >
                  <SlidersHorizontal data-icon="inline-start" />
                  {layoutLoading ? '正在读取…' : '编辑布局'}
                </Button>
              )}
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-9"
                aria-label="刷新收藏"
                disabled={bookmarks.isFetching}
                onClick={() => void refresh()}
              >
                <RefreshCw className={bookmarks.isFetching ? 'spin' : ''} />
              </Button>
            </div>
          </div>

          {/* Active Filters Summary */}
          {filtered && (
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
              <span>{nav.tagIds.length > 1 ? '包含全部所选标签 · ' : ''}{total} 条结果</span>
              {nav.q && (
                <Badge variant="outline" className="max-w-full gap-1.5 overflow-hidden">
                  <span className="min-w-0 truncate">关键词：{nav.q}</span>
                  <button
                    type="button"
                    aria-label="清除关键词"
                    onClick={() => {
                      setSearchText('');
                      navigateTo({ q: '' });
                    }}
                    className="shrink-0 hover:text-foreground"
                  >
                    <X size={12} />
                  </button>
                </Badge>
              )}
              {nav.tagIds.map(id => (
                <Badge variant="outline" className="gap-1.5" key={id}>
                  #{tags.find(tag => tag.id === id)?.name ?? '已删除标签'}
                  <button
                    type="button"
                    aria-label="移除标签筛选"
                    onClick={() => navigateTo({ tagIds: nav.tagIds.filter(value => value !== id) })}
                    className="hover:text-foreground"
                  >
                    <X size={12} />
                  </button>
                </Badge>
              ))}
              <Button
                variant="link"
                size="sm"
                className="ml-auto h-auto p-0 text-xs"
                onClick={() => {
                  setSearchText('');
                  navigateTo({ ...emptyNavigation, view: nav.view });
                }}
              >
                清除全部条件
              </Button>
            </div>
          )}

          {/* Layout Edit Toolbar */}
          {draft && (
            <Card className="flex flex-col gap-3 border-primary/30 bg-primary/5 p-4">
              <div className="flex flex-wrap items-center gap-2">
                <SlidersHorizontal size={16} className="text-primary" />
                <strong className="text-sm font-semibold">{draft.reset ? '默认布局预览' : '正在编辑布局'}</strong>
                <Badge variant={dirty ? 'default' : 'secondary'}>{dirty ? '未保存' : '尚未修改'}</Badge>
                <p className="w-full text-xs text-muted-foreground sm:w-auto sm:ml-2">
                  {draft.reset
                    ? '已预览所有收藏的默认顺序。保存或取消后可继续调整。'
                    : '拖动手柄整理卡片，或展开「调整位置」使用键盘操作。所有修改在保存后一起生效。'}
                </p>
              </div>
              <fieldset disabled={layoutCommand.pending || layoutLoading || draft.reset}>
                <div className="flex flex-wrap items-end gap-3">
                  <label className="flex min-w-28 flex-1 flex-col gap-1 text-xs text-muted-foreground">
                    <span>桌面列数</span>
                    <NativeSelect
                      aria-label="桌面列数"
                      value={draft.index.preferences.desktopColumns}
                      onChange={event =>
                        changePreference({
                          desktopColumns: event.target.value === 'auto' ? 'auto' : (Number(event.target.value) as 4 | 5 | 6),
                        })
                      }
                    >
                      <option value="auto">自动</option>
                      <option value="4">4 列</option>
                      <option value="5">5 列</option>
                      <option value="6">6 列</option>
                    </NativeSelect>
                  </label>
                  <label className="flex min-w-28 flex-1 flex-col gap-1 text-xs text-muted-foreground">
                    <span>手机列数</span>
                    <NativeSelect
                      aria-label="手机列数"
                      value={draft.index.preferences.mobileColumns}
                      onChange={event =>
                        changePreference({
                          mobileColumns: event.target.value === 'auto' ? 'auto' : (Number(event.target.value) as 2 | 3),
                        })
                      }
                    >
                      <option value="auto">自动</option>
                      <option value="2">2 列</option>
                      <option value="3">3 列</option>
                    </NativeSelect>
                  </label>
                  <label className="flex min-w-28 flex-1 flex-col gap-1 text-xs text-muted-foreground">
                    <span>卡片密度</span>
                    <NativeSelect
                      aria-label="卡片密度"
                      value={draft.index.preferences.density}
                      onChange={event => changePreference({ density: event.target.value as LayoutPreferences['density'] })}
                    >
                      <option value="comfortable">舒适</option>
                      <option value="compact">紧凑</option>
                    </NativeSelect>
                  </label>
                  <Button variant="outline" onClick={() => void previewDefault()}>恢复默认布局</Button>
                </div>
              </fieldset>
              <div className="flex flex-wrap items-center justify-end gap-2">
                <Button
                  variant="outline"
                  disabled={layoutCommand.pending || layoutLoading}
                  onClick={() => {
                    if (leaveLayout()) setCollapsedOverrides({});
                  }}
                >
                  取消布局编辑
                </Button>
                <Button disabled={layoutCommand.pending || layoutLoading || !dirty || expired} onClick={() => void saveLayout()}>
                  {layoutCommand.pending ? '正在保存…' : '保存布局'}
                </Button>
              </div>
              {(latestRevision !== draft.base.revision || (layoutCommand.error instanceof ApiError && layoutCommand.error.status === 409)) && (
                <Alert variant="warning">
                  <div className="flex flex-col gap-2">
                    <AlertTitle>已检测到其他更新</AlertTitle>
                    <AlertDescription>
                      <p>当前草稿仍保留。基础版本 {draft.base.revision}，最新已知版本 {latestRevision}。</p>
                      <div>
                        <Button
                          variant="outline"
                          size="sm"
                          disabled={layoutCommand.pending || layoutLoading}
                          onClick={() => void restartLayout()}
                        >
                          放弃草稿并加载最新布局
                        </Button>
                      </div>
                    </AlertDescription>
                  </div>
                </Alert>
              )}
              <ErrorNotice error={layoutCommand.error} />
            </Card>
          )}

          {/* Selection Toolbar */}
          {selectionMode && (
            <Card className="flex flex-wrap items-center gap-3 border-primary/30 bg-primary/5 px-4 py-3">
              <label className="flex items-center gap-2 text-xs font-medium">
                <input
                  type="checkbox"
                  className="size-4 accent-primary"
                  checked={allLoaded.length > 0 && allLoaded.every(bookmark => selected.has(bookmark.id))}
                  onChange={event => setSelected(event.target.checked ? new Set(allLoaded.map(bookmark => bookmark.id)) : new Set())}
                />
                <span>全选已加载的 {allLoaded.length} 条</span>
              </label>
              <strong className="ml-auto text-xs font-semibold">已选 {selected.size} 条</strong>
              {!trash && (
                <Button
                  variant="outline"
                  size="sm"
                  disabled={!selectedItems.length}
                  onClick={() => setAiOrganizer({ scope: 'selected', selected: selectedItems })}
                >
                  <Sparkles data-icon="inline-start" />
                  AI 整理所选
                </Button>
              )}
              <Button size="sm" disabled={!selectedItems.length} onClick={() => setBatchItems(selectedItems)}>
                处理所选收藏
              </Button>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="退出多选"
                onClick={() => {
                  setSelectionMode(false);
                  setSelected(new Set());
                }}
              >
                <X />
              </Button>
            </Card>
          )}

          <ErrorNotice error={pageError} />
          <ErrorNotice error={bootstrap.error} retry={() => void bootstrap.refetch()} />
          {!confirmation && <ErrorNotice error={command.error} retry={() => void refresh()} />}
          <ErrorNotice error={bookmarks.error} retry={() => void bookmarks.refetch()} />
          {!filtered && !trash && (
            <>
              <ErrorNotice error={layout.error} retry={() => void layout.refetch()} />
              <ErrorNotice error={pinned.error} retry={() => void pinned.refetch()} />
            </>
          )}

          {bootstrap.isPending || bookmarks.isPending || (!trash && !filtered && layout.isPending) ? (
            <LoadingCards />
          ) : !bookmarks.error && !loaded.length && (!data?.counts.active || trash || filtered) ? (
            <EmptyState
              type={filtered ? 'search' : 'bookmarks'}
              title={filtered ? '还没有找到匹配的收藏' : trash ? '回收站是空的' : '你的好网站，值得一个好位置'}
              description={
                filtered
                  ? '试试更短的关键词，或放宽分组、标签与常用条件。'
                  : trash
                    ? '移入回收站的收藏会出现在这里，你可以随时恢复。'
                    : '从一个常用网站开始，把工作、灵感与日常好物收进自己的导航。'
              }
              action={
                filtered
                  ? () => {
                      setSearchText('');
                      navigateTo({ ...emptyNavigation, view: nav.view });
                    }
                  : trash
                    ? () => navigateTo({ ...emptyNavigation })
                    : () => add()
              }
              label={filtered ? '清除全部条件' : trash ? '返回我的导航' : '添加第一条收藏'}
            />
          ) : null}

          {!trash && !filtered && index && (allLoaded.length > 0 || index.groupOrder.length > 0 || !!draft) && (
            <BookmarkBoard
              index={index}
              groups={groups}
              records={allLoaded}
              actions={actions}
              onMove={move}
              onCollapse={collapse}
              collapsedOverride={effectiveCollapsed}
              onAdd={add}
              onLoadMore={() => {
                if (!bookmarks.isFetching) void bookmarks.fetchNextPage();
              }}
              hasMore={!!bookmarks.hasNextPage}
              onPinnedMore={() => {
                if (!pinned.isFetching) void pinned.fetchNextPage();
              }}
              hasPinnedMore={!!pinned.hasNextPage}
            />
          )}

          {(trash || filtered) && loaded.length > 0 && (
            <div className={cn('results-grid card-grid', trash && 'trash-grid')}>
              {loaded.map(bookmark => (
                <BookmarkCard key={bookmark.id} bookmark={bookmark} actions={actions} />
              ))}
            </div>
          )}

          {bookmarks.hasNextPage && (
            <div className="flex flex-col items-center gap-1.5 py-2">
              <Button variant="outline" disabled={bookmarks.isFetching} onClick={() => void bookmarks.fetchNextPage()}>
                {bookmarks.isFetching ? <LoaderCircle className="spin" data-icon="inline-start" /> : <ChevronDown data-icon="inline-start" />}
                {bookmarks.isFetching ? '正在加载…' : '加载更多'}
              </Button>
              <small className="text-xs text-muted-foreground">已加载 {loaded.length} / {total} 条</small>
            </div>
          )}

          {!filtered && !trash && !data?.counts.active && data && (
            <div className="flex items-center justify-center gap-2 py-2 text-xs text-muted-foreground">
              <Sparkles size={14} />
              <span>支持从浏览器 HTML 或 JSON 书签一键导入。</span>
              <Button variant="link" size="sm" className="h-auto p-0 text-xs" onClick={() => openSettingsPage('transfer')}>
                导入与导出说明
              </Button>
            </div>
          )}

          <footer className="mt-8 flex flex-wrap items-center justify-between gap-3 border-t border-border py-5 text-xs text-muted-foreground">
            <span>LuyPage · 你的私有视觉收藏空间</span>
            <Button
              variant="link"
              size="sm"
              className="h-auto p-0 text-xs text-muted-foreground"
              onClick={() => openSettingsPage('integrations')}
            >
              <CircleHelp data-icon="inline-start" />
              使用与设置
            </Button>
          </footer>
            </>
          )}
        </div>
      </main>

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        entries={commandEntries}
        onOpenMemos={q => navigateTo({ ...emptyNavigation, view: 'memos', q: q ?? '' })}
        onOpenTodos={q => navigateTo({ ...emptyNavigation, view: 'todos', q: q ?? '' })}
        onOpenHub={view => navigateTo({ ...emptyNavigation, view })}
        onQuickCreateTodo={async todoTitle => {
          await command.execute<MutationResult<Todo>>('/api/todos', 'POST', {
            title: todoTitle,
            note: '',
            priority: 'normal',
            dueDate: localTodayIso(),
            pinned: false,
          });
          void queryClient.invalidateQueries({ queryKey: ['private', session.user.id, 'todos'] });
          void queryClient.invalidateQueries({ queryKey: ['private', session.user.id, 'workspace-bootstrap'] });
          void queryClient.invalidateQueries({ queryKey: ['private', session.user.id, 'global-search'] });
          notify(`已添加待办：「${todoTitle}」`);
        }}
      />
      {overlays}
    </div>
  );
}
