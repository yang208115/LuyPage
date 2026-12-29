import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type RefObject } from 'react';
import {
  ArrowDown,
  ArrowUpRight,
  Bookmark,
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Folder,
  Layers,
  LayoutGrid,
  Menu,
  Plus,
  RefreshCw,
  Search,
  Settings2,
  ShieldCheck,
  StickyNote,
  X,
} from 'lucide-react';
import {
  DEFAULT_HOMEPAGE_PREFERENCES,
  type HomepageFolder,
  type HomepageLayoutProfile,
  type HomepagePreferences,
  type HomepageShortcut,
  type Memo,
  type MutationResult,
  type Todo,
  type WorkspaceWidgetItem,
} from '@luypage/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCommand } from './api';
import { localTodayIso, useBookmarks, useIntegrationsOverview, useWorkspaceBootstrap } from './data';
import { useSession, SessionNotice } from './session';
import { BUILTIN_ICONS, ErrorNotice, Modal, safeWebsite } from './ui';
import { HomepageSettings, type HomepageDraft } from './HomepageSettings';
import { PinnedPickerModal } from './PinnedPickerModal';
import { calendarDays, externalSearchUrl, SEARCH_OPTIONS, WALLPAPERS } from './homepage-model';
import { useWallpaper } from './use-wallpaper';
import './homepage.css';
import { Landing } from './Landing';
import { AutomaticIcon } from './AutomaticIcon';
import { HomepagePins } from './HomepageGrid';
import { WorkspaceGrid, type RenderedWidget } from './WorkspaceGrid';
import { useWorkspaceLayout } from './use-workspace-layout';
import { WeatherCard } from './WeatherCard';
import { MemoCard } from './MemoCard';
import { MemoEditorModal } from './MemoEditorModal';
import { TodosCard } from './TodosCard';
import {
  LuycaOverviewCard,
  NekopsNodeCard,
  NekopsOverviewCard,
  NekopsRenewalsCard,
} from './InfraWidgets';
import {
  CloudflareOverviewCard,
  CustomHttpMetricCard,
  CustomShortcutGroupCard,
  GithubActivityCard,
  MetapiUsageCard,
} from './Phase3Widgets';
import type { LuycaHubTab } from './LuycaHubPage';
import type { AiGateway } from './NavigationState';
import { WidgetCenterModal } from './WidgetCenterModal';
import { WorkspaceBar, WorkspaceManagerModal } from './WorkspaceManagerModal';
import { WORKSPACE_ICON_MAP } from './widgets/registry';
import { isContextMenuKey, useContextMenu, type ContextMenuItem } from './ContextMenu';
import { bookmarkMenuItems, type BookmarkMenuAction } from './bookmark-context-menu';
import { DesktopSidebar, WorkspaceSidebarContent, type HomepageSidebarProps } from '@/components/WorkspaceSidebar';
import { COMMAND_ICONS, CommandPalette, buildGroupCommandEntry, type CommandEntry } from '@/components/CommandPalette';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { groupAccentColor } from '@/lib/group-color';
import { cn } from '@/lib/utils';

type HomeProps = {
  collapsed: boolean;
  toggleSidebar: () => void;
  onPinned: () => void;
  mode: 'start' | 'dashboard' | 'desktop';
  onStart: () => void;
  onDashboard: () => void;
  workspaceSlug: string;
  onSelectWorkspace: (slug: string) => void;
  onLibrary: (groupId?: string, query?: string) => void;
  onMemos: (query?: string) => void;
  onTodos: (query?: string) => void;
  onInbox: () => void;
  onHubCa: (tab?: LuycaHubTab) => void;
  onHubOps: () => void;
  onHubAi: (gateway?: AiGateway) => void;
  onCloud: () => void;
  onHubDev: () => void;
  onTrash: () => void;
  onAdd: (groupId?: string | null, pinned?: boolean) => void;
  onAccount: () => void;
  onBookmarkAction: (bookmark: HomepageShortcut, action: BookmarkMenuAction) => Promise<void>;
  bookmarkActionPending: boolean;
  actionError: unknown;
  navigationGuard: RefObject<() => boolean>;
};

function useLocalTime() {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const interval = window.setInterval(tick, 1000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  return now;
}

function ClockCard() {
  const now = useLocalTime();
  const hour = now.getHours();
  const greeting =
    hour < 6
      ? '夜深了，早点休息'
      : hour < 12
        ? '早上好，愿今天从容顺利'
        : hour < 18
          ? '下午好，记得起身走走'
          : '晚上好，今天辛苦了';
  return (
    <section className="home-clock home-tile glass-surface" aria-label="时钟">
      <div className="flex items-center justify-between gap-2">
        <span className="home-widget-label">此刻</span>
      </div>
      <time dateTime={now.toISOString()} className="home-clock-time">
        {now.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })}
        <span>{String(now.getSeconds()).padStart(2, '0')}</span>
      </time>
      <div className="home-clock-meta">
        <div className="home-clock-date">
          {now.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric', weekday: 'long' })}
        </div>
        <p>{greeting}</p>
      </div>
    </section>
  );
}

function CalendarCard({
  dueDateSet,
  onSelectDueDate,
}: {
  dueDateSet: Set<string>;
  onSelectDueDate: () => void;
}) {
  const now = useLocalTime();
  const [offset, setOffset] = useState(0);
  const month = new Date(now.getFullYear(), now.getMonth() + offset, 1);
  const year = month.getFullYear();
  const monthIndex = month.getMonth();
  return (
    <section className="home-calendar home-tile glass-surface" aria-label="日历">
      <header>
        <button className="calendar-today" aria-label="返回今天" title="返回今天" onClick={() => setOffset(0)}>
          {year} 年 {monthIndex + 1} 月
        </button>
        <span className="calendar-nav">
          <button className="home-icon-button" aria-label="上个月" onClick={() => setOffset(value => value - 1)}>
            <ChevronLeft size={15} />
          </button>
          <button className="home-icon-button" aria-label="下个月" onClick={() => setOffset(value => value + 1)}>
            <ChevronRight size={15} />
          </button>
        </span>
      </header>
      <div className="calendar-grid">
        {['一', '二', '三', '四', '五', '六', '日'].map(day => (
          <em className="calendar-weekday" key={day}>
            {day}
          </em>
        ))}
        {calendarDays(year, monthIndex).map((day, index) => {
          if (!day) return <span key={index} />;
          const iso = `${year}-${String(monthIndex + 1).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
          const hasDue = dueDateSet.has(iso);
          const isToday =
            day === now.getDate() &&
            monthIndex === now.getMonth() &&
            year === now.getFullYear();
          return (
            <span
              key={index}
              onClick={hasDue ? onSelectDueDate : undefined}
              title={hasDue ? `${iso} 有待办事项到期，点击查看` : undefined}
              className={cn(
                'relative',
                isToday && 'calendar-current',
                hasDue && 'cursor-pointer font-semibold',
              )}
              aria-current={day === now.getDate() && offset === 0 ? 'date' : undefined}
            >
              {day}
              {hasDue && (
                <i
                  aria-hidden="true"
                  className={cn(
                    'absolute bottom-0.5 left-1/2 size-1 -translate-x-1/2 rounded-full',
                    isToday ? 'bg-white' : 'bg-sky-500',
                  )}
                />
              )}
            </span>
          );
        })}
      </div>
    </section>
  );
}

function ShortcutIcon({ bookmark }: { bookmark: HomepageShortcut }) {
  const Icon = BUILTIN_ICONS.find(
    item => bookmark.icon.type === 'builtin' && item.key === bookmark.icon.key,
  )?.icon;
  let hostname = bookmark.url;
  try {
    hostname = new URL(bookmark.url).hostname;
  } catch {
    /* Invalid links are inert. */
  }
  const cleanHost = hostname.replace(/^www\./, '');
  const initial = cleanHost.charAt(0).toUpperCase() || '↗';
  const accent = groupAccentColor(cleanHost || bookmark.title || 'site');
  return (
    <span className="home-site-icon">
      <AutomaticIcon bookmark={bookmark}>
        <span className="home-site-badge" style={{ '--icon-accent': accent } as CSSProperties}>
          {Icon ? (
            <Icon aria-hidden="true" size={20} strokeWidth={2} />
          ) : (
            <span className="home-site-initial" data-initial={initial} aria-hidden="true" />
          )}
        </span>
      </AutomaticIcon>
    </span>
  );
}

type ShortcutActions = Pick<HomeProps, 'onBookmarkAction' | 'bookmarkActionPending'> & { editing?: boolean };

function Shortcut({
  bookmark,
  onBookmarkAction,
  bookmarkActionPending,
  editing,
  showDomain,
}: { bookmark: HomepageShortcut & { pinned?: boolean }; showDomain?: boolean } & ShortcutActions) {
  const menu = useContextMenu();
  const href = safeWebsite(bookmark.url);
  const items = bookmarkMenuItems(
    bookmark,
    action => onBookmarkAction(bookmark, action),
    menu.notify,
    bookmarkActionPending,
  );
  const context = {
    onContextMenu: (event: React.MouseEvent<HTMLElement>) => {
      if (!editing) menu.open(event, bookmark.title, items);
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      if (!editing && isContextMenuKey(event)) menu.open(event, bookmark.title, items);
    },
  };
  const content = (
    <>
      <ShortcutIcon bookmark={bookmark} />
      {showDomain ? (
        <span className="launch-link-label">
          <span>{bookmark.title}</span>
          <small>{href && new URL(href).hostname}</small>
        </span>
      ) : <span className="home-shortcut-name">{bookmark.title}</span>}
    </>
  );
  return href ? (
    <a
      className="home-shortcut"
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      title={`${bookmark.title}\n${bookmark.url}`}
      {...context}
    >
      {content}
    </a>
  ) : (
    <span className="home-shortcut invalid" tabIndex={0} title="网址无效，请在收藏管理中编辑" {...context}>
      {content}
    </span>
  );
}

function FolderCard({
  folder,
  editing,
  onOpen,
  onAdd,
  onLibrary,
  onBeginLayout,
}: {
  folder: HomepageFolder;
  editing: boolean;
  onOpen: () => void;
  onAdd: () => void;
  onLibrary: () => void;
  onBeginLayout: () => void;
}) {
  const menu = useContextMenu();
  const items: ContextMenuItem[] = [
    { label: '打开文件夹', icon: Folder, run: onOpen },
    { label: '添加收藏到此分组', icon: Plus, run: onAdd, disabled: editing },
    { label: '在收藏管理中查看', icon: ArrowUpRight, run: onLibrary },
    { label: '编辑桌面布局', icon: LayoutGrid, run: onBeginLayout, disabled: editing, divider: true },
  ];
  const color = groupAccentColor(folder.id ?? 'ungrouped');

  return (
    <button
      type="button"
      disabled={editing}
      onClick={onOpen}
      onContextMenu={e => {
        if (!editing) menu.open(e, folder.name, items);
      }}
      onKeyDown={e => {
        if (!editing && isContextMenuKey(e)) menu.open(e, folder.name, items);
      }}
      className="home-folder home-tile glass-surface"
      aria-label={`${folder.name}，${folder.count} 个网站`}
    >
      <div className="home-folder-preview" aria-hidden="true">
        {folder.preview.length > 0 ? (
          folder.preview.slice(0, 4).map(site => (
            <span key={site.id} className="home-folder-mini">
              <ShortcutIcon bookmark={site} />
            </span>
          ))
        ) : (
          <span className="home-folder-empty-glyph" style={{ color }}>
            <Folder size={24} strokeWidth={1.6} />
          </span>
        )}
      </div>
      <div className="home-folder-meta">
        <strong>{folder.name}</strong>
        <span>{folder.count} 个网站</span>
      </div>
    </button>
  );
}

function FolderDialog({
  folder,
  onClose,
  onAdd,
  onLibrary,
  onBookmarkAction,
  bookmarkActionPending,
}: {
  folder: HomepageFolder;
  onClose: () => void;
  onAdd: () => void;
  onLibrary: () => void;
} & ShortcutActions) {
  const query = useBookmarks({ groupId: folder.id ?? 'ungrouped', sort: 'manual', limit: 40 });
  const items = [
    ...new Map((query.data?.pages.flatMap(page => page.items) ?? []).map(item => [item.id, item])).values(),
  ];
  return (
    <Modal
      title={folder.name}
      subtitle={`${query.data?.pages[0]?.total ?? folder.count} 个网站`}
      onClose={onClose}
      wide
      className="home-folder-dialog"
    >
      <ErrorNotice error={query.error} retry={() => void query.refetch()} />
      {query.isPending ? (
        <p className="home-dialog-status" role="status">
          正在打开文件夹…
        </p>
      ) : !query.error && !items.length ? (
        <div className="home-folder-empty">
          <Folder size={36} strokeWidth={1.4} />
          <p>这里还留着位置，给下一个好网站。</p>
          <Button onClick={onAdd}>
            <Plus data-icon="inline-start" />
            添加收藏
          </Button>
        </div>
      ) : (
        <div className="home-dialog-shortcuts">
          {items.map(item => (
            <Shortcut
              key={item.id}
              bookmark={item}
              onBookmarkAction={onBookmarkAction}
              bookmarkActionPending={bookmarkActionPending}
            />
          ))}
        </div>
      )}
      {query.hasNextPage && (
        <Button
          variant="outline"
          className="home-folder-more"
          disabled={query.isFetching}
          onClick={() => void query.fetchNextPage()}
        >
          {query.isFetching ? '正在加载…' : '加载更多收藏'}
        </Button>
      )}
      <footer className="mt-2 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
        <Button variant="outline" onClick={onAdd}>
          <Plus data-icon="inline-start" />
          添加收藏
        </Button>
        <Button onClick={onLibrary}>
          管理这个分组
          <ArrowUpRight data-icon="inline-end" />
        </Button>
      </footer>
    </Modal>
  );
}

export function HomePage({
  collapsed,
  toggleSidebar,
  onPinned,
  mode,
  onStart,
  onDashboard,
  workspaceSlug,
  onSelectWorkspace,
  onLibrary,
  onMemos,
  onTodos,
  onInbox,
  onHubCa,
  onHubOps,
  onHubAi,
  onCloud,
  onHubDev,
  onTrash,
  onAdd,
  onAccount,
  onBookmarkAction,
  bookmarkActionPending,
  actionError,
  navigationGuard,
}: HomeProps) {
  const menu = useContextMenu();
  const { session, send } = useSession();
  const quickTodoCmd = useCommand(send);
  const client = useQueryClient();
  const bootstrapQuery = useWorkspaceBootstrap(workspaceSlug);
  const isDesktop = mode === 'desktop';
  const integrationsQuery = useIntegrationsOverview(isDesktop);

  const [folderId, setFolderId] = useState<string | null | undefined>(undefined);
  const [memoModal, setMemoModal] = useState<{ memo?: Memo; mode: 'edit' | 'preview' } | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [widgetCenterOpen, setWidgetCenterOpen] = useState(false);
  const [workspaceModal, setWorkspaceModal] = useState<'create' | 'manage' | null>(null);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [draft, setDraft] = useState<HomepageDraft | null>(null);

  const wallpaperTarget = mode === 'start' ? 'start' : 'dashboard';
  const localWallpaper = useWallpaper(
    session.user.id,
    wallpaperTarget,
    draft?.local
      ? {
          id: draft.local.selectedId,
          blob: draft.local.additions.find(item => item.id === draft.local?.selectedId)?.blob,
        }
      : undefined,
  );
  const [providerOverride, setProviderOverride] = useState<HomepagePreferences['searchProvider'] | null>(null);
  const [search, setSearch] = useState('');
  const [notice, setNotice] = useState('');
  const composing = useRef(false);
  const searchInputRef = useRef<HTMLInputElement>(null);

  const data = bootstrapQuery.data;
  const preferences = draft?.preferences ?? data?.preferences ?? DEFAULT_HOMEPAGE_PREFERENCES;
  const provider = providerOverride ?? preferences.searchProvider;
  const folders = (data?.folders ?? []).filter(folder => folder.id !== null || folder.count > 0);
  const layout = useWorkspaceLayout(data, navigationGuard, !!draft || !!workspaceModal);
  const pinned = useBookmarks(
    {
      pinned: true,
      sort: 'manual',
      limit: 20,
      homepageDevice: layout.device,
      workspaceId: data?.activeWorkspace.id,
    },
    false,
    Boolean(data?.activeWorkspace.id),
  );
  const activeFolder = folderId !== undefined ? folders.find(folder => folder.id === folderId) : undefined;
  const loadedShortcuts = [
    ...new Map((pinned.data?.pages.flatMap(page => page.items) ?? []).map(item => [item.id, item])).values(),
  ];
  const shortcutMap = new Map(loadedShortcuts.map(item => [item.id, item]));
  const shortcuts = [
    ...layout.profile.pinnedOrder.map(id => shortcutMap.get(id)).filter(item => item !== undefined),
    ...loadedShortcuts.filter(item => !layout.profile.pinnedOrder.includes(item.id)),
  ];
  const dueDateSet = useMemo(() => new Set(data?.todoDueDates ?? []), [data?.todoDueDates]);

  useEffect(() => {
    if (isDesktop && data?.activeWorkspace.name) {
      document.title = `LuyPage · ${data.activeWorkspace.name}工作空间`;
    }
  }, [data?.activeWorkspace.name, isDesktop]);

  useEffect(() => setProviderOverride(null), [preferences.searchProvider]);
  useEffect(() => {
    if (!notice) return;
    const timer = window.setTimeout(() => setNotice(''), 4500);
    return () => window.clearTimeout(timer);
  }, [notice]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const target = event.target;
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') {
        if (document.querySelector('dialog[open]')) return;
        event.preventDefault();
        setPaletteOpen(current => !current);
        return;
      }
      // Alt + 1..9 switches between workspaces rapidly
      if (isDesktop && event.altKey && !event.ctrlKey && !event.metaKey && /^[1-9]$/.test(event.key)) {
        const wsList = data?.workspaces ?? [];
        const targetWs = wsList[Number(event.key) - 1];
        if (targetWs && !document.querySelector('dialog[open]')) {
          event.preventDefault();
          onSelectWorkspace(targetWs.isDefault ? '' : targetWs.slug);
          return;
        }
      }
      if (
        event.key === '/' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !(
          target instanceof HTMLElement &&
          (target.isContentEditable || target.closest('input, textarea, select, dialog'))
        )
      ) {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isDesktop, data?.workspaces, onSelectWorkspace]);

  function openFolder(folder: HomepageFolder) {
    setMobileMenu(false);
    setFolderId(folder.id);
  }

  function settings() {
    if (layout.editing && !layout.finish()) return;
    if (data) {
      setMobileMenu(false);
      setDraft({ baseRevision: data.revision, preferences: { ...data.preferences }, local: null });
    }
  }

  function beginLayout() {
    if (data && !draft) {
      setMobileMenu(false);
      layout.begin();
    }
  }

  function openAddWidget() {
    if (!data) return;
    if (!layout.editing) {
      layout.begin();
    }
    setWidgetCenterOpen(true);
  }

  async function handleQuickCreateTodo(title: string) {
    const trimmed = title.trim();
    if (!trimmed) return;
    await quickTodoCmd.execute<MutationResult<Todo>>('/api/todos', 'POST', {
      title: trimmed,
      note: '',
      priority: 'normal',
      dueDate: localTodayIso(),
      pinned: false,
    });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'todos'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'workspace-bootstrap'] });
    void client.invalidateQueries({ queryKey: ['private', session.user.id, 'global-search'] });
    setNotice(`已添加待办：「${trimmed}」`);
  }

  const backgroundItems: ContextMenuItem[] = [
    { label: '添加网站收藏', icon: Plus, run: () => onAdd(), disabled: layout.editing },
    { label: '添加桌面组件', icon: LayoutGrid, run: openAddWidget, disabled: !data || !!layout.error },
    {
      label: layout.editing ? '完成布局编辑' : '编辑工作空间布局',
      icon: LayoutGrid,
      run: () => {
        if (layout.editing) layout.finish();
        else beginLayout();
      },
      disabled: !data || !!layout.error || layout.blocked,
    },
    {
      label: '工作空间管理',
      icon: Layers,
      run: () => setWorkspaceModal('manage'),
      disabled: !data || layout.editing,
      divider: true,
    },
    { label: '收藏管理', icon: Folder, run: () => onLibrary() },
    { label: '待办事项', icon: CheckSquare, run: () => onTodos() },
    { label: '备忘录', icon: StickyNote, run: () => onMemos() },
    { label: '新建备忘录', icon: Plus, run: () => setMemoModal({ mode: 'edit' }), disabled: layout.editing },
    { label: '主页与壁纸设置', icon: Settings2, run: settings, disabled: !data, divider: true },
    {
      label: '刷新工作台',
      icon: RefreshCw,
      run: async () => {
        await Promise.all([bootstrapQuery.refetch(), pinned.refetch()]);
      },
      disabled: layout.editing || !!draft,
    },
  ];

  function submit(event: FormEvent) {
    event.preventDefault();
    const query = search.trim();
    if (!query || composing.current) return;
    if (provider === 'bookmarks') onLibrary(undefined, query);
    else {
      const url = externalSearchUrl(provider, query);
      if (url) window.open(url, '_blank', 'noopener,noreferrer');
    }
  }

  const commandEntries = useMemo<CommandEntry[]>(() => {
    const wsEntries: CommandEntry[] = (data?.workspaces ?? []).map((ws, idx) => {
      const Icon = WORKSPACE_ICON_MAP[ws.icon] ?? Layers;
      const isActive = ws.id === data?.activeWorkspace.id;
      return {
        id: `ws:${ws.id}`,
        group: '工作空间',
        label: `切换到：${ws.name}`,
        hint: isActive ? '当前空间' : idx < 9 ? `Alt+${idx + 1}` : undefined,
        icon: <Icon className="size-4" />,
        keywords: `workspace 空间 ${ws.name} ${ws.slug}`,
        run: () => onSelectWorkspace(ws.isDefault ? '' : ws.slug),
      };
    });

    const desktopEntries: CommandEntry[] = [
      ...wsEntries,
      {
        id: 'act:new-workspace',
        group: '工作空间',
        label: '新建工作空间…',
        icon: COMMAND_ICONS.add,
        keywords: 'workspace new 新建空间 运维 开发 AI',
        run: () => setWorkspaceModal('create'),
      },
      {
        id: 'act:add-widget',
        group: '快速操作',
        label: '添加桌面组件…',
        icon: COMMAND_ICONS.layout,
        keywords: 'widget add 组件中心 小组件',
        run: openAddWidget,
      },
    ];
    return [
      { id: 'nav:start', group: '视图导航', label: '浏览器主页', icon: COMMAND_ICONS.home, run: onStart },
      { id: 'nav:dashboard', group: '视图导航', label: '日常工作台', icon: COMMAND_ICONS.layout, run: onDashboard },
      ...(isDesktop ? desktopEntries : []),
      {
        id: 'act:add',
        group: '快速操作',
        label: '添加网站收藏',
        icon: COMMAND_ICONS.add,
        keywords: 'add bookmark new 新建收藏',
        run: () => onAdd(),
      },
      {
        id: 'act:hub-ca-ssh',
        group: '快速操作',
        label: '签发 12 小时 SSH 临时登录证书',
        icon: COMMAND_ICONS.ca,
        keywords: 'ssh luyca cert 证书 签发 登录',
        run: () => onHubCa('ssh'),
      },
      {
        id: 'act:hub-ca',
        group: '快速操作',
        label: '打开 LuyCA 证书与身份台',
        icon: COMMAND_ICONS.ca,
        keywords: 'ca luyca pki mtls spiffe 证书 身份',
        run: () => onHubCa('certs'),
      },
      {
        id: 'act:hub-ops',
        group: '快速操作',
        label: '打开 NekOps 运维与续费台',
        icon: COMMAND_ICONS.ops,
        keywords: 'nekops ops server vps 运维 服务器 监控 续费 账单',
        run: onHubOps,
      },
      {
        id: 'act:hub-ai',
        group: '快速操作',
        label: '打开 Metapi AI 网关与路由台',
        icon: COMMAND_ICONS.ai,
        keywords: 'metapi ai llm token 消费 模型 渠道 路由 余额',
        run: () => onHubAi('metapi'),
      },
      {
        id: 'act:hub-sub2api',
        group: '快速操作',
        label: '打开 Sub2API AI 网关台',
        icon: COMMAND_ICONS.ai,
        keywords: 'sub2api ai llm token 全站 用量 账号 限流',
        run: () => onHubAi('sub2api'),
      },
      {
        id: 'act:hub-cloudflare', group: '快速操作', label: '打开 Cloudflare 云服务台',
        icon: COMMAND_ICONS.ops, keywords: 'cloudflare cf workers d1 域名 额度 用量', run: onCloud,
      },
      {
        id: 'act:hub-dev',
        group: '快速操作',
        label: '打开 GitHub 收件箱',
        icon: COMMAND_ICONS.dev,
        keywords: 'github pr issue actions ci 研发 代码 仓库',
        run: onHubDev,
      },
      {
        id: 'act:inbox',
        group: '快速操作',
        label: '打开统一消息中心',
        hint: data?.counts.unreadInbox ? `${data.counts.unreadInbox} 条未读` : undefined,
        icon: COMMAND_ICONS.inbox,
        keywords: 'inbox alert 消息 告警 通知',
        run: onInbox,
      },
      {
        id: 'act:todos',
        group: '快速操作',
        label: '打开待办事项',
        icon: COMMAND_ICONS.todo,
        keywords: 'todo task 待办 任务 清单',
        run: () => onTodos(),
      },
      {
        id: 'act:memos',
        group: '快速操作',
        label: '打开备忘录',
        icon: COMMAND_ICONS.memo,
        keywords: 'memo note 备忘录 笔记 markdown',
        run: () => onMemos(),
      },
      {
        id: 'act:new-memo',
        group: '快速操作',
        label: '新建 Markdown 备忘录',
        icon: COMMAND_ICONS.add,
        keywords: 'memo new 新建备忘录 记一笔',
        run: () => setMemoModal({ mode: 'edit' }),
      },
      {
        id: 'act:library',
        group: '快速操作',
        label: '进入收藏管理',
        icon: COMMAND_ICONS.all,
        keywords: 'library 收藏管理 全部',
        run: () => onLibrary(),
      },
      {
        id: 'act:trash',
        group: '快速操作',
        label: '回收站',
        icon: COMMAND_ICONS.trash,
        keywords: 'trash 回收站',
        run: onTrash,
      },
      ...(isDesktop && data && !layout.editing
        ? [
            {
              id: 'act:layout',
              group: '快速操作',
              label: '编辑当前空间布局',
              icon: COMMAND_ICONS.layout,
              keywords: 'layout 布局 拖动 缩放',
              run: beginLayout,
            },
          ]
        : []),
      ...(data
        ? [
            {
              id: 'act:settings',
              group: '快速操作',
              label: '打开主页与壁纸设置',
              icon: COMMAND_ICONS.settings,
              keywords: 'settings 壁纸 外观 天气',
              run: settings,
            },
          ]
        : []),
      {
        id: 'act:account',
        group: '快速操作',
        label: '账号与导入导出设置',
        icon: COMMAND_ICONS.settings,
        keywords: 'account 导入 导出 账号 AI',
        run: onAccount,
      },
      ...folders.map(folder =>
        buildGroupCommandEntry(folder.id, folder.name, folder.count, () => openFolder(folder)),
      ),
      ...shortcuts.map(item => ({
        id: `pin:${item.id}`,
        group: '常用收藏',
        label: item.title,
        hint: item.url,
        icon: <Search className="size-4" />,
        href: safeWebsite(item.url),
      })),
    ];
  }, [
    data,
    isDesktop,
    onStart,
    onDashboard,
    folders,
    layout.editing,
    onAccount,
    onAdd,
    onLibrary,
    onMemos,
    onSelectWorkspace,
    onTodos,
    onTrash,
    shortcuts,
  ]);

  const sidebarProps: HomepageSidebarProps = {
    variant: mode === 'dashboard' ? 'dashboard' : 'homepage',
    onPinned,
    onDashboard: mode === 'dashboard' ? () => {
      setMobileMenu(false);
      document.getElementById('home-content')?.scrollIntoView();
    } : onDashboard,
    collapsed,
    onToggleCollapse: toggleSidebar,
    displayName: session.user.displayName,
    isLocal: session.local,
    authMode: session.authMode,
    pendingTodosCount: data?.counts.pendingTodos,
    unreadInboxCount: integrationsQuery.data?.unreadInboxCount ?? data?.counts.unreadInbox,
    onInbox: () => {
      setMobileMenu(false);
      onInbox();
    },
    onHubCa: () => {
      setMobileMenu(false);
      onHubCa('ssh');
    },
    onHubOps: () => {
      setMobileMenu(false);
      onHubOps();
    },
    onHubAi: () => {
      setMobileMenu(false);
      onHubAi();
    },
    onCloud: () => { setMobileMenu(false); onCloud(); },
    onHubDev: () => {
      setMobileMenu(false);
      onHubDev();
    },
    workspaces: (data?.workspaces ?? []).map(ws => ({
      id: ws.id,
      name: ws.name,
      icon: ws.icon,
      active: ws.id === data?.activeWorkspace.id,
      onClick: () => {
        setMobileMenu(false);
        onSelectWorkspace(ws.isDefault ? '' : ws.slug);
      },
    })),
    onCreateWorkspace: () => {
      setMobileMenu(false);
      setWorkspaceModal('create');
    },
    onOpenCommandPalette: () => {
      setMobileMenu(false);
      setPaletteOpen(true);
    },
    onBrandClick: () => {
      setMobileMenu(false);
      setFolderId(undefined);
      onStart();
    },
    groups: folders.map(folder => ({
      id: folder.id,
      name: folder.name,
      count: folder.count,
      onClick: () => openFolder(folder),
    })),
    layoutEditing: layout.editing,
    layoutDisabled: !data,
    settingsDisabled: !data,
    onLibrary: () => onLibrary(),
    onMemos: () => {
      setMobileMenu(false);
      onMemos();
    },
    onTodos: () => {
      setMobileMenu(false);
      onTodos();
    },
    onTrash,
    onBeginLayout: beginLayout,
    onAdd: () => {
      setMobileMenu(false);
      onAdd();
    },
    onSettings: settings,
    onAccount: () => {
      setMobileMenu(false);
      onAccount();
    },
  };

  function renderWidget(item: WorkspaceWidgetItem): RenderedWidget | null {
    switch (item.type) {
      case 'core.search':
        return {
          label: '搜索框',
          node: (
            <form className="home-search glass-surface" role="search" onSubmit={submit}>
              <div className="home-search-engines hidden sm:flex" role="group" aria-label="搜索引擎切换">
                {SEARCH_OPTIONS.map(option => (
                  <button
                    key={option.id}
                    type="button"
                    onClick={() => setProviderOverride(option.id)}
                    className={cn(provider === option.id && 'is-active')}
                  >
                    {option.id === 'bookmarks' ? '收藏' : option.name}
                  </button>
                ))}
              </div>
              <label className="home-search-provider sm:sr-only">
                <Search size={16} />
                <select
                  aria-label="搜索方式"
                  value={provider}
                  onChange={event =>
                    setProviderOverride(event.target.value as HomepagePreferences['searchProvider'])
                  }
                >
                  {SEARCH_OPTIONS.map(option => (
                    <option key={option.id} value={option.id}>
                      {option.name}
                    </option>
                  ))}
                </select>
              </label>
              <input
                ref={searchInputRef}
                type="search"
                aria-label="主页搜索"
                maxLength={2000}
                placeholder={
                  provider === 'bookmarks' ? '在收藏里搜索标题、网址或备注…' : '搜索或输入网址（⌘K 全局命令）'
                }
                value={search}
                onChange={event => setSearch(event.target.value)}
                onCompositionStart={() => {
                  composing.current = true;
                }}
                onCompositionEnd={() => {
                  composing.current = false;
                }}
                onKeyDown={event => {
                  if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) {
                    event.preventDefault();
                  }
                }}
              />
              <span className="hidden sm:inline-flex" aria-hidden="true">
                <Kbd>/</Kbd>
              </span>
              <button
                type="submit"
                className="home-search-submit"
                aria-label="执行搜索"
                disabled={!search.trim()}
              >
                搜索
              </button>
            </form>
          ),
        };

      case 'core.clock':
        return { label: '时钟', node: <ClockCard /> };

      case 'core.calendar':
        return {
          label: '日历',
          node: <CalendarCard dueDateSet={dueDateSet} onSelectDueDate={() => onTodos()} />,
        };

      case 'core.weather':
        return {
          label: item.config?.title || '天气',
          node: <WeatherCard location={preferences.weatherLocation} onConfigure={settings} />,
        };

      case 'efficiency.memo':
        return {
          label: item.config?.title || (item.config?.onlyPinnedMemos ? '置顶备忘录' : '备忘录'),
          node: (
            <MemoCard
              editing={layout.editing}
              title={item.config?.title}
              onlyPinned={item.config?.onlyPinnedMemos}
              onOpenAll={() => onMemos()}
              onCreate={() => setMemoModal({ mode: 'edit' })}
              onSelect={memo => setMemoModal({ memo, mode: 'preview' })}
            />
          ),
        };

      case 'efficiency.todos':
        return {
          label:
            item.config?.title ||
            (item.config?.todoFilter === 'high'
              ? '高优待办'
              : item.config?.todoFilter === 'today'
                ? '今日待办'
                : '待办事项'),
          node: (
            <TodosCard
              editing={layout.editing}
              title={item.config?.title}
              filter={item.config?.todoFilter ?? 'today'}
              onOpenAll={() => onTodos()}
            />
          ),
        };

      case 'luyca.overview':
        return {
          label: 'LuyCA 证书与身份',
          node: (
            <LuycaOverviewCard
              snapshot={integrationsQuery.data?.luyca ?? null}
              connection={integrationsQuery.data?.connections.find(c => c.provider === 'luyca')}
              editing={layout.editing}
              onOpenHub={tab => onHubCa(tab)}
              onConfigure={onAccount}
            />
          ),
        };

      case 'nekops.overview':
        return {
          label: '服务器集群',
          node: (
            <NekopsOverviewCard
              snapshot={integrationsQuery.data?.nekops ?? null}
              connection={integrationsQuery.data?.connections.find(c => c.provider === 'nekops')}
              editing={layout.editing}
              onOpenHub={onHubOps}
              onConfigure={onAccount}
            />
          ),
        };

      case 'nekops.node':
        return {
          label: item.config?.title || (item.config?.nodeKey ? `节点 ${item.config.nodeKey}` : '单节点监控'),
          node: (
            <NekopsNodeCard
              snapshot={integrationsQuery.data?.nekops ?? null}
              nodeKey={item.config?.nodeKey}
              customTitle={item.config?.title}
              editing={layout.editing}
              onOpenHub={() => onHubOps()}
              onConfigure={onAccount}
            />
          ),
        };

      case 'nekops.renewals':
        return {
          label: '资产与续费',
          node: (
            <NekopsRenewalsCard
              snapshot={integrationsQuery.data?.nekops ?? null}
              editing={layout.editing}
              onOpenHub={onHubOps}
              onConfigure={onAccount}
            />
          ),
        };

      case 'metapi.usage':
        return {
          label: 'Metapi AI 网关',
          node: (
            <MetapiUsageCard
              snapshot={integrationsQuery.data?.metapi ?? null}
              editing={layout.editing}
              onOpenHub={() => onHubAi('metapi')}
              onConfigure={onAccount}
            />
          ),
        };

      case 'github.activity':
        return {
          label: 'GitHub 研发动态',
          node: (
            <GithubActivityCard
              snapshot={integrationsQuery.data?.github ?? null}
              editing={layout.editing}
              onOpenHub={onHubDev}
              onConfigure={onAccount}
            />
          ),
        };

      case 'cloudflare.overview':
        return {
          label: 'Cloudflare 云服务',
          node: (
            <CloudflareOverviewCard onOpenHub={onCloud}
              snapshot={integrationsQuery.data?.cloudflare ?? null}
              editing={layout.editing}
              onConfigure={onAccount}
            />
          ),
        };

      case 'custom.shortcut-group':
        return {
          label: item.config?.title || '自建服务快捷组',
          node: (
            <CustomShortcutGroupCard
              widgetId={item.id}
              config={item.config}
              editing={layout.editing}
              onSaveConfig={patch => {
                void layout.updateWidgetConfig(item.id, patch).then(() => {
                  setNotice('自建服务入口已更新');
                });
              }}
            />
          ),
        };

      case 'custom.http-metric': {
        const customConns = (integrationsQuery.data?.connections ?? []).filter(
          c => c.provider === 'custom_http',
        );
        const targetConn = item.config?.connectionId
          ? customConns.find(c => c.id === item.config?.connectionId)
          : customConns[0];
        const customSnap = targetConn
          ? integrationsQuery.data?.customHttp?.[targetConn.id]
          : undefined;
        return {
          label: item.config?.title || targetConn?.name || '通用 JSON 状态卡',
          node: (
            <CustomHttpMetricCard
              snapshot={customSnap}
              connection={targetConn}
              customTitle={item.config?.title}
              editing={layout.editing}
              onConfigure={onAccount}
            />
          ),
        };
      }

      case 'bookmarks.folder': {
        const groupId = item.config?.groupId ?? null;
        const folder = folders.find(f => f.id === groupId);
        if (!folder) return null;
        return {
          label: folder.name,
          node: (
            <FolderCard
              folder={folder}
              editing={layout.editing}
              onOpen={() => openFolder(folder)}
              onAdd={() => onAdd(folder.id)}
              onLibrary={() => onLibrary(folder.id ?? 'ungrouped')}
              onBeginLayout={beginLayout}
            />
          ),
        };
      }

      case 'bookmarks.favorites': {
        const compatPinsProfile: HomepageLayoutProfile = {
          items: [],
          pinnedOrder: layout.profile.pinnedOrder,
          pinnedSlots: layout.profile.pinnedSlots,
          pinnedSizes: layout.profile.pinnedSizes,
        };
        return {
          label: '常用收藏',
          allowInertBypass: true,
          node: (
            <section className="home-favorites glass-surface" aria-labelledby="home-favorites-title">
              <header>
                <h1 id="home-favorites-title">常用收藏</h1>
                <div className="flex items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    className="h-auto px-2 py-1 text-xs font-normal text-muted-foreground hover:text-foreground"
                    disabled={layout.editing || !data}
                    onClick={() => setPickerOpen(true)}
                  >
                    从分组挑选
                  </Button>
                  <button disabled={layout.editing} onClick={() => onLibrary()}>
                    整理我的收藏
                    <ArrowUpRight size={14} />
                  </button>
                </div>
              </header>
              <ErrorNotice error={pinned.error} retry={() => void pinned.refetch()} />
              {pinned.isPending ? (
                <p className="home-pinned-status" role="status">
                  正在加载常用收藏…
                </p>
              ) : (
                <>
                  {!pinned.error && !shortcuts.length && (
                    <p className="home-pinned-status">
                      {data?.counts.active
                        ? '把喜欢的网站设为常用，下次从这里出发。'
                        : '从第一个网站开始，构建你的私人导航工作台。'}
                    </p>
                  )}
                  <HomepagePins
                    profile={compatPinsProfile}
                    device={layout.device}
                    iconSize={preferences.shortcutIconSize}
                    editing={layout.editing}
                    disabled={!!layout.error || layout.blocked}
                    onChange={updatedPins =>
                      layout.change({
                        ...layout.profile,
                        pinnedOrder: updatedPins.pinnedOrder,
                        pinnedSlots: updatedPins.pinnedSlots,
                        pinnedSizes: updatedPins.pinnedSizes,
                      })
                    }
                    items={shortcuts.map(bookmark => ({
                      id: bookmark.id,
                      title: bookmark.title,
                      node: (
                        <Shortcut
                          bookmark={bookmark}
                          onBookmarkAction={onBookmarkAction}
                          bookmarkActionPending={bookmarkActionPending}
                          editing={layout.editing}
                        />
                      ),
                    }))}
                    addButton={
                      <button
                        className="home-shortcut home-add-shortcut"
                        disabled={layout.editing}
                        onClick={() =>
                          (data?.counts.active ?? 0) > 0 ? setPickerOpen(true) : onAdd(null, true)
                        }
                      >
                        <span className="home-site-icon">
                          <Plus size={24} strokeWidth={1.7} />
                        </span>
                        <span className="home-shortcut-name">
                          {(data?.counts.active ?? 0) > 0 ? '添加常用' : '添加收藏'}
                        </span>
                      </button>
                    }
                  />
                </>
              )}
              {pinned.hasNextPage && (
                <button
                  className="home-load-more"
                  disabled={pinned.isFetching}
                  onClick={() => void pinned.fetchNextPage()}
                >
                  <ArrowDown size={14} />
                  {pinned.isFetching ? '正在加载…' : '更多常用收藏'}
                </button>
              )}
            </section>
          ),
        };
      }
    }
  }

  const effectiveWallpaperId = mode === 'start'
    ? preferences.startWallpaperId ?? 'blue-lake'
    : (isDesktop && data?.activeWorkspace.wallpaperId) || preferences.wallpaperId;
  const useCustomLocalWallpaper = (!isDesktop || !data?.activeWorkspace.wallpaperId) && !!localWallpaper.url;
  const wallpaper = WALLPAPERS.find(item => item.id === effectiveWallpaperId) ?? WALLPAPERS[0]!;

  const appearanceTargets = useMemo(() => {
    const targets: { id: string; label: string }[] = [];
    if (!draft) return targets;
    for (const item of layout.profile.items) {
      const rendered = renderWidget(item);
      if (rendered) {
        targets.push({ id: item.id, label: rendered.label });
      }
    }
    return targets;
  }, [layout.profile.items, folders, draft]);

  return (
    <div
      className={cn(
        'homepage',
        `wallpaper-${useCustomLocalWallpaper ? 'custom' : effectiveWallpaperId}`,
        isDesktop ? 'md:flex' : 'launch-shell',
      )}
      style={
        {
          '--home-wallpaper': `url("${
            useCustomLocalWallpaper
              ? localWallpaper.url
              : `/wallpapers/${effectiveWallpaperId}.webp`
          }")`,
          '--home-icon-size': `${preferences.shortcutIconSize}px`,
        } as CSSProperties
      }
      onContextMenu={event => {
        if (!isDesktop) return;
        if (
          !(event.target instanceof Element) ||
          event.target.closest(
            'a, button, input, textarea, select, [contenteditable], dialog, [role="menu"]',
          )
        ) {
          return;
        }
        menu.open(event, '工作台桌面', backgroundItems);
      }}
    >
      <a href="#home-content" className="skip-link">
        跳转到主要内容
      </a>
      {!isDesktop ? (
        <Landing
          mode={mode}
          navigation={sidebarProps}
          onMenu={() => setMobileMenu(true)}
          preferences={preferences}
          searchRef={searchInputRef}
          onSearchLibrary={q => onLibrary(undefined, q)}
          onAddBookmark={group => onAdd(group ?? null, group === undefined)}
          onChoosePinned={() => setPickerOpen(true)}
          pinned={pinned}
          shortcuts={shortcuts}
          renderShortcut={(bookmark, list) => (
            <Shortcut key={bookmark.id} bookmark={bookmark} showDomain={list}
              onBookmarkAction={onBookmarkAction} bookmarkActionPending={bookmarkActionPending} />
          )}
          calendar={<CalendarCard dueDateSet={dueDateSet} onSelectDueDate={() => onTodos()} />}
          memo={<MemoCard editing={false} onOpenAll={() => onMemos()}
            onCreate={() => setMemoModal({ mode: 'edit' })}
            onSelect={memo => setMemoModal({ memo, mode: 'preview' })} />}
          notices={<>
            <SessionNotice />
            <ErrorNotice error={bootstrapQuery.error} retry={() => void bootstrapQuery.refetch()} />
            <ErrorNotice error={localWallpaper.error} retry={localWallpaper.reload} />
            <ErrorNotice error={actionError} />
          </>}
        />
      ) : (
      <>
      <div className="home-ambient-orbs" aria-hidden="true" />
      <DesktopSidebar {...sidebarProps} />

      <header className="home-mobile-header glass-surface">
        <button
          className="home-icon-button"
          aria-label="打开主页导航"
          onClick={() => setMobileMenu(true)}
        >
          <Menu size={20} />
        </button>
        <span className="inline-flex items-center gap-2 text-sm font-semibold text-foreground">
          <span className="grid size-6 place-items-center rounded-md bg-gradient-to-br from-sky-400 to-indigo-500 text-xs font-bold text-white">
            L
          </span>
          {data?.activeWorkspace.name ? `LuyPage · ${data.activeWorkspace.name}` : 'LuyPage'}
        </span>
        <button
          className="home-icon-button"
          aria-label="打开主页设置"
          disabled={!data}
          onClick={settings}
        >
          <Settings2 size={19} />
        </button>
      </header>

      <main className="home-content min-w-0 flex-1" id="home-content">
        <div className="home-notices flex flex-col gap-3">
          <SessionNotice />
          <ErrorNotice error={bootstrapQuery.error} retry={() => void bootstrapQuery.refetch()} />
          <ErrorNotice error={localWallpaper.error} retry={localWallpaper.reload} />
          <ErrorNotice error={actionError} />
        </div>

        {data && (
          <WorkspaceBar
            workspaces={data.workspaces}
            activeId={data.activeWorkspace.id}
            editingLayout={layout.editing}
            unreadInbox={integrationsQuery.data?.unreadInboxCount ?? data.counts.unreadInbox}
            onSelect={onSelectWorkspace}
            onCreate={() => setWorkspaceModal('create')}
            onManage={() => setWorkspaceModal('manage')}
            onAddWidget={() => setWidgetCenterOpen(true)}
            onBeginLayout={beginLayout}
            onOpenInbox={onInbox}
          />
        )}

        {layout.editing && (
          <div className="homepage-layout-toolbar glass-surface" aria-label="主页布局编辑">
            <strong className="text-sm font-semibold">
              {data?.activeWorkspace.name ?? '当前空间'} · {layout.device === 'mobile' ? '手机布局' : '电脑布局'}
            </strong>
            <span
              role="status"
              className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary"
            >
              {layout.error ? '保存失败' : layout.saving || layout.dirty ? '保存中…' : '已保存'}
            </span>
            <span className="homepage-pin-hint">拖动或缩放组件，点右上角 × 可移除组件</span>
            <button
              type="button"
              disabled={!!layout.error || layout.blocked}
              onClick={() => setWidgetCenterOpen(true)}
            >
              ＋ 添加组件
            </button>
            <button type="button" disabled={!layout.canUndo} onClick={layout.undo}>
              撤销上一步
            </button>
            <button type="button" disabled={!!layout.error || layout.blocked} onClick={layout.reset}>
              恢复默认布局
            </button>
            <button type="button" className="is-primary" disabled={layout.saving} onClick={layout.finish}>
              完成编辑
            </button>
            {layout.blocked && (
              <p className="text-xs text-amber-600">
                正在保存切换前的布局；保存成功后切换到当前屏幕布局。
              </p>
            )}
            <ErrorNotice error={layout.error} />
            {layout.error &&
              (layout.conflict ? (
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={layout.saving}
                    onClick={() => void layout.resolveConflict(false)}
                  >
                    使用最新布局
                  </button>
                  <button
                    type="button"
                    disabled={layout.saving}
                    onClick={() => void layout.resolveConflict(true)}
                  >
                    将当前布局应用到最新版本
                  </button>
                </div>
              ) : (
                <button type="button" disabled={layout.saving} onClick={layout.retry}>
                  重试保存
                </button>
              ))}
          </div>
        )}

        {bootstrapQuery.isPending ? (
          <div className="home-tile home-loading glass-surface" role="status">
            正在准备你的个人工作台…
          </div>
        ) : (
          <WorkspaceGrid
            appearance={preferences.tileAppearance}
            device={layout.device}
            profile={layout.profile}
            editing={layout.editing}
            disabled={!!layout.error || layout.blocked}
            renderWidget={renderWidget}
            onChange={layout.change}
            onRemoveWidget={layout.removeWidget}
          />
        )}

        <footer className="home-footer">
          <span>
            <Bookmark size={12} />
            {useCustomLocalWallpaper ? '本地自定义背景' : wallpaper.caption}
          </span>
          <span>
            <ShieldCheck size={12} />
            {session.authMode === 'mtls' ? 'LuyCA mTLS 私有工作台' : '你的个人工作台'}
          </span>
        </footer>
      </main>
      </>
      )}

      {mobileMenu && (
        <Modal title="工作台导航" onClose={() => setMobileMenu(false)} className="home-mobile-menu">
          <WorkspaceSidebarContent inDrawer {...sidebarProps} />
        </Modal>
      )}

      {activeFolder && (
        <FolderDialog
          key={activeFolder.id ?? 'ungrouped'}
          folder={activeFolder}
          onClose={() => setFolderId(undefined)}
          onAdd={() => {
            setFolderId(undefined);
            onAdd(activeFolder.id);
          }}
          onLibrary={() => onLibrary(activeFolder.id ?? 'ungrouped')}
          onBookmarkAction={(bookmark, action) => {
            if (action !== 'pin') setFolderId(undefined);
            return onBookmarkAction(bookmark, action);
          }}
          bookmarkActionPending={bookmarkActionPending}
        />
      )}

      {pickerOpen && data && (
        <PinnedPickerModal
          folders={folders}
          counts={data.counts}
          onAddNew={() => {
            setPickerOpen(false);
            onAdd(null, true);
          }}
          onClose={() => setPickerOpen(false)}
        />
      )}

      {widgetCenterOpen && data && (
        <WidgetCenterModal
          profile={layout.profile}
          folders={folders}
          nodes={integrationsQuery.data?.nekops?.nodes ?? []}
          customHttpConnections={(integrationsQuery.data?.connections ?? []).filter(
            c => c.provider === 'custom_http',
          )}
          onAdd={(type, config) => {
            layout.addWidget(type, config);
            setNotice('组件已添加到当前工作空间');
          }}
          onClose={() => setWidgetCenterOpen(false)}
        />
      )}

      {workspaceModal && data && (
        <WorkspaceManagerModal
          initialMode={workspaceModal}
          workspaces={data.workspaces}
          baseRevision={data.revision}
          onSelectWorkspace={onSelectWorkspace}
          onNotify={setNotice}
          onClose={() => setWorkspaceModal(null)}
        />
      )}

      {draft && (
        <HomepageSettings
          wallpaperTarget={wallpaperTarget}
          appearanceTargets={appearanceTargets}
          draft={draft}
          onChange={setDraft}
          onClose={() => setDraft(null)}
          onSaved={() => {
            setDraft(null);
            localWallpaper.reload();
            void client.invalidateQueries({
              queryKey: ['private', session.user.id, 'workspace-bootstrap'],
            });
            setNotice('主页设置已保存');
          }}
          onAccount={onAccount}
          navigationGuard={navigationGuard}
        />
      )}

      {memoModal && (
        <MemoEditorModal
          memo={memoModal.memo}
          initialMode={memoModal.mode}
          navigationGuard={navigationGuard}
          onSaved={() => {
            setMemoModal(null);
            setNotice('备忘录已保存');
            void client.invalidateQueries({ queryKey: ['private', session.user.id, 'memos'] });
            void client.invalidateQueries({
              queryKey: ['private', session.user.id, 'workspace-bootstrap'],
            });
          }}
          onDeleted={() => {
            setMemoModal(null);
            setNotice('备忘录已删除');
            void client.invalidateQueries({ queryKey: ['private', session.user.id, 'memos'] });
            void client.invalidateQueries({
              queryKey: ['private', session.user.id, 'workspace-bootstrap'],
            });
          }}
          onClose={() => setMemoModal(null)}
        />
      )}

      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        entries={commandEntries}
        onOpenMemos={q => onMemos(q)}
        onOpenTodos={q => onTodos(q)}
        onOpenHub={view =>
          view === 'hub-cloudflare' ? onCloud() : view === 'hub-ca'
            ? onHubCa('certs')
            : view === 'hub-ops'
              ? onHubOps()
              : view === 'hub-ai'
                ? onHubAi()
                : onHubDev()
        }
        onQuickCreateTodo={handleQuickCreateTodo}
      />

      {notice && (
        <div className="home-toast glass-surface" role="status">
          <Check size={16} className="text-emerald-500" />
          <span>{notice}</span>
          <Button
            variant="ghost"
            size="icon-sm"
            className="size-6 rounded-full"
            aria-label="关闭提示"
            onClick={() => setNotice('')}
          >
            <X />
          </Button>
        </div>
      )}
    </div>
  );
}
