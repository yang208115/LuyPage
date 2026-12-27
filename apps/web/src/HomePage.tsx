import { useEffect, useMemo, useRef, useState, type CSSProperties, type FormEvent, type RefObject } from 'react';
import {
  ArrowDown, ArrowUpRight, Bookmark, Check, ChevronLeft, ChevronRight, Folder, LayoutGrid, Menu,
  Plus, RefreshCw, Search, Settings2, ShieldCheck, StickyNote, X,
} from 'lucide-react';
import { DEFAULT_HOMEPAGE_PREFERENCES, type HomepageFolder, type HomepageShortcut, type HomepagePreferences, type Memo } from '@luypage/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useBookmarks, useHomepage } from './data';
import { useSession, SessionNotice } from './session';
import { BUILTIN_ICONS, ErrorNotice, Modal, safeWebsite } from './ui';
import { HomepageSettings, type HomepageDraft } from './HomepageSettings';
import { PinnedPickerModal } from './PinnedPickerModal';
import { calendarDays, externalSearchUrl, SEARCH_OPTIONS, WALLPAPERS } from './homepage-model';
import { useWallpaper } from './use-wallpaper';
import './homepage.css';
import { AutomaticIcon } from './AutomaticIcon';
import { HomepageGrid, HomepagePins } from './HomepageGrid';
import { useHomepageLayout } from './use-homepage-layout';
import { WeatherCard } from './WeatherCard';
import { MemoCard } from './MemoCard';
import { MemoEditorModal } from './MemoEditorModal';
import { isContextMenuKey, useContextMenu, type ContextMenuItem } from './ContextMenu';
import { bookmarkMenuItems, type BookmarkMenuAction } from './bookmark-context-menu';
import { DesktopSidebar, WorkspaceSidebarContent, useSidebarCollapsed } from '@/components/WorkspaceSidebar';
import { COMMAND_ICONS, CommandPalette, buildGroupCommandEntry, type CommandEntry } from '@/components/CommandPalette';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { groupAccentColor } from '@/lib/group-color';
import { cn } from '@/lib/utils';

type HomeProps = {
  onLibrary: (groupId?: string, query?: string) => void;
  onMemos: () => void;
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
  const greeting = hour < 6 ? '夜深了，早点休息' : hour < 12 ? '早上好，愿今天从容顺利' : hour < 18 ? '下午好，记得起身走走' : '晚上好，今天辛苦了';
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

function CalendarCard() {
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
          <em className="calendar-weekday" key={day}>{day}</em>
        ))}
        {calendarDays(year, monthIndex).map((day, index) => (
          <span
            key={index}
            className={day === now.getDate() && monthIndex === now.getMonth() && year === now.getFullYear() ? 'calendar-current' : ''}
            aria-current={day === now.getDate() && offset === 0 ? 'date' : undefined}
          >
            {day}
          </span>
        ))}
      </div>
    </section>
  );
}

function ShortcutIcon({ bookmark }: { bookmark: HomepageShortcut }) {
  const Icon = BUILTIN_ICONS.find(item => bookmark.icon.type === 'builtin' && item.key === bookmark.icon.key)?.icon;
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

function Shortcut({ bookmark, onBookmarkAction, bookmarkActionPending, editing }: { bookmark: HomepageShortcut & { pinned?: boolean } } & ShortcutActions) {
  const menu = useContextMenu();
  const href = safeWebsite(bookmark.url);
  const items = bookmarkMenuItems(bookmark, action => onBookmarkAction(bookmark, action), menu.notify, bookmarkActionPending);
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
      <span className="home-shortcut-name">{bookmark.title}</span>
    </>
  );
  return href ? (
    <a className="home-shortcut" href={href} target="_blank" rel="noopener noreferrer" title={`${bookmark.title}\n${bookmark.url}`} {...context}>
      {content}
    </a>
  ) : (
    <span className="home-shortcut invalid" tabIndex={0} title="网址无效，请在收藏管理中编辑" {...context}>
      {content}
    </span>
  );
}

function FolderDialog({ folder, onClose, onAdd, onLibrary, onBookmarkAction, bookmarkActionPending }: {
  folder: HomepageFolder;
  onClose: () => void;
  onAdd: () => void;
  onLibrary: () => void;
} & ShortcutActions) {
  const query = useBookmarks({ groupId: folder.id ?? 'ungrouped', sort: 'manual', limit: 40 });
  const items = [...new Map((query.data?.pages.flatMap(page => page.items) ?? []).map(item => [item.id, item])).values()];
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
        <p className="home-dialog-status" role="status">正在打开文件夹…</p>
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
  onLibrary,
  onMemos,
  onTrash,
  onAdd,
  onAccount,
  onBookmarkAction,
  bookmarkActionPending,
  actionError,
  navigationGuard,
}: HomeProps) {
  const menu = useContextMenu();
  const { session } = useSession();
  const client = useQueryClient();
  const homepage = useHomepage();
  const { collapsed, toggle: toggleSidebar } = useSidebarCollapsed();
  const [folderId, setFolderId] = useState<string | null | undefined>(undefined);
  const [memoModal, setMemoModal] = useState<{ memo?: Memo; mode: 'edit' | 'preview' } | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [mobileMenu, setMobileMenu] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [draft, setDraft] = useState<HomepageDraft | null>(null);
  const localWallpaper = useWallpaper(
    session.user.id,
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
  const data = homepage.data;
  const preferences = draft?.preferences ?? data?.preferences ?? DEFAULT_HOMEPAGE_PREFERENCES;
  const provider = providerOverride ?? preferences.searchProvider;
  const folders = (data?.folders ?? []).filter(folder => folder.id !== null || folder.count > 0);
  const layout = useHomepageLayout(data, navigationGuard, !!draft);
  const pinned = useBookmarks({ pinned: true, sort: 'manual', limit: 20, homepageDevice: layout.device });
  const activeFolder = folderId !== undefined ? folders.find(folder => folder.id === folderId) : undefined;
  const loadedShortcuts = [...new Map((pinned.data?.pages.flatMap(page => page.items) ?? []).map(item => [item.id, item])).values()];
  const shortcutMap = new Map(loadedShortcuts.map(item => [item.id, item]));
  const shortcuts = [
    ...layout.profile.pinnedOrder.map(id => shortcutMap.get(id)).filter(item => item !== undefined),
    ...loadedShortcuts.filter(item => !layout.profile.pinnedOrder.includes(item.id)),
  ];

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
      if (
        event.key === '/' &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.altKey &&
        !(target instanceof HTMLElement && (target.isContentEditable || target.closest('input, textarea, select, dialog')))
      ) {
        event.preventDefault();
        searchInputRef.current?.focus();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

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

  const backgroundItems: ContextMenuItem[] = [
    { label: '添加收藏', icon: Plus, run: () => onAdd(), disabled: layout.editing },
    {
      label: layout.editing ? '完成布局编辑' : '编辑主页布局',
      icon: LayoutGrid,
      run: () => {
        if (layout.editing) layout.finish();
        else beginLayout();
      },
      disabled: !data || !!layout.error || layout.blocked,
    },
    { label: '收藏管理', icon: Folder, run: () => onLibrary() },
    { label: '备忘录', icon: StickyNote, run: onMemos },
    { label: '新建备忘录', icon: Plus, run: () => setMemoModal({ mode: 'edit' }), disabled: layout.editing },
    { label: '主页设置', icon: Settings2, run: settings, disabled: !data, divider: true },
    {
      label: '刷新主页',
      icon: RefreshCw,
      run: async () => {
        await Promise.all([homepage.refetch(), pinned.refetch()]);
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

  const commandEntries = useMemo<CommandEntry[]>(() => [
    {
      id: 'act:add',
      group: '快速操作',
      label: '添加收藏',
      icon: COMMAND_ICONS.add,
      keywords: 'add bookmark new 新建',
      run: () => onAdd(),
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
      id: 'act:memos',
      group: '快速操作',
      label: '打开备忘录',
      icon: COMMAND_ICONS.memo,
      keywords: 'memo note 备忘录 笔记 markdown',
      run: onMemos,
    },
    {
      id: 'act:new-memo',
      group: '快速操作',
      label: '新建备忘录',
      icon: COMMAND_ICONS.add,
      keywords: 'memo new 新建备忘录 记一笔',
      run: () => setMemoModal({ mode: 'edit' }),
    },
    {
      id: 'act:trash',
      group: '快速操作',
      label: '回收站',
      icon: COMMAND_ICONS.trash,
      keywords: 'trash 回收站',
      run: onTrash,
    },
    ...(data && !layout.editing
      ? [
          {
            id: 'act:layout',
            group: '快速操作',
            label: '编辑主页布局',
            icon: COMMAND_ICONS.layout,
            keywords: 'layout 布局 拖动',
            run: beginLayout,
          },
        ]
      : []),
    ...(data
      ? [
          {
            id: 'act:settings',
            group: '快速操作',
            label: '打开主页设置',
            icon: COMMAND_ICONS.settings,
            keywords: 'settings 壁纸 外观 天气',
            run: settings,
          },
        ]
      : []),
    {
      id: 'act:account',
      group: '快速操作',
      label: '账号与更多设置',
      icon: COMMAND_ICONS.settings,
      keywords: 'account 导入 导出 账号',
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
  ], [data, folders, layout.editing, onAccount, onAdd, onLibrary, onMemos, onTrash, shortcuts]);

  const sidebarProps = {
    variant: 'homepage' as const,
    collapsed,
    onToggleCollapse: toggleSidebar,
    displayName: session.user.displayName,
    isLocal: session.local,
    onOpenCommandPalette: () => {
      setMobileMenu(false);
      setPaletteOpen(true);
    },
    onBrandClick: () => {
      setMobileMenu(false);
      setFolderId(undefined);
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

  const contents = new Map<string, { label: string; node: React.ReactNode }>([
    [
      'search',
      {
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
                onChange={event => setProviderOverride(event.target.value as HomepagePreferences['searchProvider'])}
              >
                {SEARCH_OPTIONS.map(option => (
                  <option key={option.id} value={option.id}>{option.name}</option>
                ))}
              </select>
            </label>
            <input
              ref={searchInputRef}
              type="search"
              aria-label="主页搜索"
              maxLength={2000}
              placeholder={provider === 'bookmarks' ? '在收藏里搜索标题、网址或备注…' : '搜索或输入网址'}
              value={search}
              onChange={event => setSearch(event.target.value)}
              onCompositionStart={() => {
                composing.current = true;
              }}
              onCompositionEnd={() => {
                composing.current = false;
              }}
              onKeyDown={event => {
                if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
              }}
            />
            <span className="hidden sm:inline-flex" aria-hidden="true">
              <Kbd>/</Kbd>
            </span>
            <button type="submit" className="home-search-submit" aria-label="执行搜索" disabled={!search.trim()}>
              搜索
            </button>
          </form>
        ),
      },
    ],
    [
      'favorites',
      {
        label: '常用收藏',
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
              <p className="home-pinned-status" role="status">正在加载常用收藏…</p>
            ) : (
              <>
                {!pinned.error && !shortcuts.length && (
                  <p className="home-pinned-status">
                    {data?.counts.active ? '把喜欢的网站设为常用，下次从这里出发。' : '从第一个网站开始，构建你的私人导航工作台。'}
                  </p>
                )}
                <HomepagePins
                  profile={layout.profile}
                  device={layout.device}
                  iconSize={preferences.shortcutIconSize}
                  editing={layout.editing}
                  disabled={!!layout.error || layout.blocked}
                  onChange={layout.change}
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
                      onClick={() => ((data?.counts.active ?? 0) > 0 ? setPickerOpen(true) : onAdd(null, true))}
                    >
                      <span className="home-site-icon">
                        <Plus size={24} strokeWidth={1.7} />
                      </span>
                      <span className="home-shortcut-name">{(data?.counts.active ?? 0) > 0 ? '添加常用' : '添加收藏'}</span>
                    </button>
                  }
                />
              </>
            )}
            {pinned.hasNextPage && (
              <button className="home-load-more" disabled={pinned.isFetching} onClick={() => void pinned.fetchNextPage()}>
                <ArrowDown size={14} />
                {pinned.isFetching ? '正在加载…' : '更多常用收藏'}
              </button>
            )}
          </section>
        ),
      },
    ],
  ]);

  if (preferences.showClock) contents.set('clock', { label: '时钟', node: <ClockCard /> });
  if (preferences.showCalendar) contents.set('calendar', { label: '日历', node: <CalendarCard /> });
  if (preferences.showWeather) {
    contents.set('weather', {
      label: '天气',
      node: <WeatherCard location={preferences.weatherLocation} onConfigure={settings} />,
    });
  }
  if (preferences.showMemo) {
    contents.set('memo', {
      label: '备忘录',
      node: (
        <MemoCard
          editing={layout.editing}
          onOpenAll={onMemos}
          onCreate={() => setMemoModal({ mode: 'edit' })}
          onSelect={memo => setMemoModal({ memo, mode: 'preview' })}
        />
      ),
    });
  }

  const wallpaper = WALLPAPERS.find(item => item.id === preferences.wallpaperId)!;

  return (
    <div
      className={cn(
        'homepage transition-[padding] duration-300',
        `wallpaper-${localWallpaper.url ? 'custom' : preferences.wallpaperId}`,
        collapsed ? 'md:pl-[124px]' : 'md:pl-[284px]',
      )}
      style={{
        '--home-wallpaper': `url("${localWallpaper.url ?? `/wallpapers/${preferences.wallpaperId}.webp`}")`,
        '--home-icon-size': `${preferences.shortcutIconSize}px`,
      } as CSSProperties}
      onContextMenu={event => {
        if (
          !(event.target instanceof Element) ||
          event.target.closest('a, button, input, textarea, select, [contenteditable], dialog, [role="menu"]')
        ) {
          return;
        }
        menu.open(event, '主页', backgroundItems);
      }}
    >
      <div className="home-ambient-orbs" aria-hidden="true" />
      <a href="#home-content" className="skip-link">跳转到主要内容</a>
      <DesktopSidebar variantSurface="homepage" {...sidebarProps} />

      <header className="home-mobile-header glass-surface">
        <button className="home-icon-button" aria-label="打开主页导航" onClick={() => setMobileMenu(true)}>
          <Menu size={20} />
        </button>
        <span className="inline-flex items-center gap-2 text-sm font-semibold text-foreground">
          <span className="grid size-6 place-items-center rounded-md bg-gradient-to-br from-sky-400 to-indigo-500 text-xs font-bold text-white">
            L
          </span>
          LuyPage
        </span>
        <button className="home-icon-button" aria-label="打开主页设置" disabled={!data} onClick={settings}>
          <Settings2 size={19} />
        </button>
      </header>

      <main className="home-content" id="home-content">
        <div className="home-notices flex flex-col gap-3">
          <SessionNotice />
          <ErrorNotice error={homepage.error} retry={() => void homepage.refetch()} />
          <ErrorNotice error={localWallpaper.error} retry={localWallpaper.reload} />
          <ErrorNotice error={actionError} />
        </div>

        {layout.editing && (
          <div className="homepage-layout-toolbar glass-surface" aria-label="主页布局编辑">
            <strong className="text-sm font-semibold">{layout.device === 'mobile' ? '手机布局' : '电脑布局'}</strong>
            <span role="status" className="rounded-full bg-primary/10 px-2.5 py-0.5 text-xs font-medium text-primary">
              {layout.error ? '保存失败' : layout.saving || layout.dirty ? '保存中…' : '已保存'}
            </span>
            <span className="homepage-pin-hint">拖动组件或网站自由摆放，拖右下角单独缩放图标</span>
            <button disabled={!layout.canUndo} onClick={layout.undo}>撤销上一步</button>
            <button disabled={!!layout.error || layout.blocked} onClick={layout.reset}>恢复默认布局</button>
            <button className="is-primary" disabled={layout.saving} onClick={layout.finish}>完成编辑</button>
            {layout.blocked && <p className="text-xs text-amber-600">正在保存切换前的布局；保存成功后切换到当前屏幕布局。</p>}
            <ErrorNotice error={layout.error} />
            {layout.error && (
              layout.conflict ? (
                <div className="flex flex-wrap gap-2">
                  <button disabled={layout.saving} onClick={() => void layout.resolveConflict(false)}>使用最新布局</button>
                  <button disabled={layout.saving} onClick={() => void layout.resolveConflict(true)}>将当前布局应用到最新版本</button>
                </div>
              ) : (
                <button disabled={layout.saving} onClick={layout.retry}>重试保存</button>
              )
            )}
          </div>
        )}

        {homepage.isPending ? (
          <div className="home-tile home-loading glass-surface" role="status">正在准备你的工作台…</div>
        ) : (
          <HomepageGrid
            appearance={preferences.tileAppearance}
            device={layout.device}
            profile={layout.profile}
            editing={layout.editing}
            disabled={!!layout.error || layout.blocked}
            contents={contents}
            onChange={layout.change}
          />
        )}

        <footer className="home-footer">
          <span>
            <Bookmark size={12} />
            {localWallpaper.url ? '本地自定义背景' : wallpaper.caption}
          </span>
          <span>
            <ShieldCheck size={12} />
            你的私有空间
          </span>
        </footer>
      </main>

      {mobileMenu && (
        <Modal title="你的空间" onClose={() => setMobileMenu(false)} className="home-mobile-menu">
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

      {draft && (
        <HomepageSettings
          appearanceTargets={[
            { id: 'search', label: '搜索框' },
            { id: 'clock', label: '时钟' },
            { id: 'calendar', label: '日历' },
            { id: 'weather', label: '天气' },
            { id: 'memo', label: '备忘录' },
            { id: 'favorites', label: '常用收藏' },
          ]}
          draft={draft}
          onChange={setDraft}
          onClose={() => setDraft(null)}
          onSaved={() => {
            setDraft(null);
            localWallpaper.reload();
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
          }}
          onDeleted={() => {
            setMemoModal(null);
            setNotice('备忘录已删除');
            void client.invalidateQueries({ queryKey: ['private', session.user.id, 'memos'] });
          }}
          onClose={() => setMemoModal(null)}
        />
      )}

      <CommandPalette open={paletteOpen} onClose={() => setPaletteOpen(false)} entries={commandEntries} />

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
