import { useEffect, useRef, useState, type ReactNode, type RefObject } from 'react';
import {
  ArrowRight, Bell, Bookmark, CalendarDays, ChevronDown, ChevronLeft, ChevronRight,
  Cloud, CodeXml, Folder, Folders, House, LayoutGrid, List, Menu, NotebookText,
  Plus, Search, Server, Settings, ShieldCheck, SlidersHorizontal, Sparkles, SquareCheckBig,
  Star, Trash2, type LucideIcon,
} from 'lucide-react';
import type { Bookmark as SavedBookmark, HomepagePreferences } from '@luypage/contracts';
import type { HomepageSidebarProps } from './components/WorkspaceSidebar';
import { useBookmarks } from './data';
import { externalSearchUrl, SEARCH_OPTIONS } from './homepage-model';
import { groupAccentColor } from './lib/group-color';
import { TodosCard } from './TodosCard';
import { WeatherCard } from './WeatherCard';
import { ErrorNotice, Modal, safeWebsite } from './ui';
import './landing.css';

interface LandingProps {
  mode: 'start' | 'dashboard';
  navigation: HomepageSidebarProps;
  preferences: HomepagePreferences;
  searchRef: RefObject<HTMLInputElement | null>;
  onSearchLibrary: (query: string) => void;
  onAddBookmark: (group?: string | null) => void;
  onChoosePinned: () => void;
  pinned: ReturnType<typeof useBookmarks>;
  shortcuts: SavedBookmark[];
  renderShortcut: (bookmark: SavedBookmark, list: boolean) => ReactNode;
  calendar: ReactNode;
  memo: ReactNode;
  notices: ReactNode;
}

function Brand({ onClick }: { onClick: () => void }) {
  return (
    <button className="launch-brand" onClick={onClick} aria-label="LuyPage 浏览器主页">
      <svg viewBox="0 0 48 48" aria-hidden="true">
        <path d="M7 3h13v25h21L31 41H7z" fill="currentColor" />
        <path d="M25 22 39 5v17z" fill="currentColor" opacity=".6" />
      </svg>
      LuyPage
    </button>
  );
}

function LaunchSearch({ searchRef, preferences, onSearchLibrary }: Pick<LandingProps, 'searchRef' | 'preferences' | 'onSearchLibrary'>) {
  const [provider, setProvider] = useState(preferences.searchProvider);
  const composing = useRef(false);
  useEffect(() => setProvider(preferences.searchProvider), [preferences.searchProvider]);

  function submit() {
    const value = searchRef.current?.value.trim();
    if (!value || composing.current) return;
    if (provider === 'bookmarks') return onSearchLibrary(value);
    const address = safeWebsite(value) ?? (/^[\w-]+(?:\.[\w-]+)+(?::\d+)?(?:[/?#]\S*)?$/i.test(value)
      ? safeWebsite('https://' + value) : undefined);
    const url = address ?? externalSearchUrl(provider, value);
    if (url) window.open(url, '_blank', 'noopener,noreferrer');
  }

  return (
    <form className="launch-search" role="search" onSubmit={event => { event.preventDefault(); submit(); }}>
      <label className="launch-engine">
        {provider === 'bookmarks' ? <Bookmark size={19} /> : provider === 'google' ? (
          <strong aria-hidden="true">G</strong>
        ) : provider === 'bing' ? '必应' : '百度'}
        <ChevronDown size={14} />
        <select aria-label="搜索引擎" value={provider} onChange={event => {
          setProvider(event.target.value as HomepagePreferences['searchProvider']);
          searchRef.current?.focus();
        }}>
          {SEARCH_OPTIONS.map(option => <option key={option.id} value={option.id}>{option.name}</option>)}
        </select>
      </label>
      <input ref={searchRef} type="search" aria-label="主页搜索" autoComplete="off" maxLength={2000}
        placeholder={provider === 'bookmarks' ? '在收藏里搜索' : '搜索或输入网址'}
        onCompositionStart={() => { composing.current = true; }}
        onCompositionEnd={() => { composing.current = false; }}
        onKeyDown={event => {
          if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) event.preventDefault();
        }} />
      <kbd>/</kbd>
      <button aria-label="执行搜索" type="submit"><ArrowRight size={21} /></button>
    </form>
  );
}

function LaunchHeader({ mode, preferences, navigation: nav, searchRef, onSearchLibrary, showCalendar }:
  Pick<LandingProps, 'mode' | 'preferences' | 'navigation' | 'searchRef' | 'onSearchLibrary'> & { showCalendar: () => void }) {
  const [now, setNow] = useState(() => new Date());
  useEffect(() => {
    const tick = () => setNow(new Date());
    const timer = window.setInterval(tick, 10000);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, []);
  const hour = now.getHours();
  const greeting = hour < 6 ? '夜深了' : hour < 12 ? '早上好' : hour < 18 ? '下午好' : '晚上好';
  const clock = preferences.showClock && (
    <time className="launch-time" dateTime={now.toISOString()}>
      {now.toLocaleTimeString('zh-CN', { hour12: false, hour: '2-digit', minute: '2-digit' })}
    </time>
  );
  const day = (
    <div className="launch-day">
      <button title="打开日历" onClick={showCalendar}>
        {now.toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })}
        <span>{now.toLocaleDateString('zh-CN', { weekday: 'long' })}</span>
      </button>
      {preferences.showWeather && <>
        <i />
        <WeatherCard compact location={preferences.weatherLocation} onConfigure={nav.onSettings} />
      </>}
    </div>
  );
  const form = <LaunchSearch preferences={preferences} searchRef={searchRef} onSearchLibrary={onSearchLibrary} />;
  if (mode === 'start') return <>{clock}{day}{form}</>;
  return (
    <section className="launch-banner">
      <div><h1>{greeting}，{nav.displayName}</h1>{day}</div>
      {form}
      {clock}
    </section>
  );
}

function Favorites({ mode, navigation: nav, pinned, shortcuts, renderShortcut, onAddBookmark, onChoosePinned }:
  Pick<LandingProps, 'mode' | 'navigation' | 'pinned' | 'shortcuts' | 'renderShortcut' | 'onAddBookmark' | 'onChoosePinned'>) {
  const [group, setGroup] = useState('');
  const [list, setList] = useState(false);
  const [page, setPage] = useState(0);
  const selected = nav.groups.find(g => (g.id ?? 'ungrouped') === group);
  const grouped = useBookmarks({ groupId: group, sort: 'manual', limit: 20 }, false, !!selected);
  const query = selected ? grouped : pinned;
  const items = selected ? grouped.data?.pages.flatMap(p => p.items) ?? [] : shortcuts;
  const total = query.data?.pages[0]?.total ?? 0;
  const current = Math.min(page, Math.max(0, Math.ceil(items.length / 10) - 1));
  const visible = items.slice(current * 10, current * 10 + 10);
  const start = mode === 'start';
  const select = (value: string) => { setGroup(value); setPage(0); };
  async function next() {
    if (items.length <= (current + 1) * 10 && query.hasNextPage) {
      const result = await query.fetchNextPage();
      if (result.isError) return;
    }
    setPage(current + 1);
  }

  return (
    <section className="launch-favorites" aria-label="常用收藏">
      {!start && (
        <div className="launch-options">
          <div className="launch-tabs">
            <button aria-pressed={!selected} onClick={() => select('')}>常用收藏</button>
            {nav.groups.map(g => (
              <button key={g.id ?? 'ungrouped'} aria-pressed={selected === g}
                onClick={() => select(g.id ?? 'ungrouped')}>{g.name}</button>
            ))}
          </div>
          <div className="launch-view">
            <button aria-label="网格视图" aria-pressed={!list} onClick={() => setList(false)}><LayoutGrid size={16} /></button>
            <button aria-label="列表视图" aria-pressed={list} onClick={() => setList(true)}><List size={17} /></button>
          </div>
          <button className="launch-add" aria-label="添加收藏" onClick={() => onAddBookmark(selected?.id)}>
            <Plus size={17} /><span>添加收藏</span>
          </button>
        </div>
      )}
      <ErrorNotice error={query.error} retry={() => void query.refetch()} />
      {visible.length ? (
        <div className={list ? 'launch-list' : 'launch-grid'}>{visible.map(item => renderShortcut(item, list))}</div>
      ) : query.isPending ? (
        <div role="status" className="launch-empty">正在读取收藏…</div>
      ) : !query.error && (
        <div className="launch-empty">
          <button onClick={() => selected ? onAddBookmark(selected.id) : onChoosePinned()}>
            <Plus size={18} />{selected ? '添加到此分组' : '挑选常用网站'}
          </button>
        </div>
      )}
      {total > 10 && (
        <div className="launch-pager">
          <button aria-label="上一页收藏" disabled={!current || query.isFetching} onClick={() => setPage(current - 1)}><ChevronLeft size={17} /></button>
          <span>{current + 1} / {Math.ceil(total / 10)}</span>
          <button aria-label="下一页收藏" disabled={(current + 1) * 10 >= total || query.isFetching} onClick={() => void next()}><ChevronRight size={17} /></button>
        </div>
      )}
    </section>
  );
}

function NavAction({ icon: Icon, label, action }: { icon: LucideIcon; label: string; action?: () => void }) {
  return <button aria-label={label} title={label} onClick={action}><Icon size={18} /><span>{label}</span></button>;
}

export function Landing(props: LandingProps) {
  const { mode, navigation: nav, preferences, calendar, memo, notices } = props;
  const start = mode === 'start';
  const [panel, setPanel] = useState<'groups' | 'calendar' | 'menu' | null>(null);
  const close = () => setPanel(null);
  const showCalendar = () => setPanel('calendar');
  const groups = nav.groups.map(group => (
    <button key={group.id ?? 'ungrouped'} title={group.name} onClick={() => { close(); group.onClick(); }}>
      <i style={{ backgroundColor: groupAccentColor(group.id ?? 'ungrouped') }} />
      <span>{group.name}</span>
    </button>
  ));
  const links = (
    <nav className="launch-nav" aria-label="工作台导航">
      <Brand onClick={nav.onBrandClick} />
      <button className="is-current" aria-current="page" onClick={() => {
        close();
        document.getElementById('home-content')?.scrollIntoView();
      }}><House size={18} />日常工作台</button>
      <NavAction icon={LayoutGrid} label="收藏管理" action={nav.onLibrary} />
      <NavAction icon={SquareCheckBig} label="待办事项" action={nav.onTodos} />
      <NavAction icon={NotebookText} label="备忘录" action={nav.onMemos} />
      <h2>基础设施与研发</h2>
      <NavAction icon={ShieldCheck} label="CA 与身份台" action={nav.onHubCa} />
      <NavAction icon={Server} label="运维与资产台" action={nav.onHubOps} />
      <NavAction icon={Sparkles} label="AI 网关台" action={nav.onHubAi} />
      <NavAction icon={Cloud} label="Cloudflare 云服务台" action={nav.onCloud} />
      <NavAction icon={CodeXml} label="GitHub 收件箱" action={nav.onHubDev} />
      {groups.length > 0 && <><h2>我的分组</h2>{groups}</>}
      <div className="launch-spacer" />
      <NavAction icon={Trash2} label="回收站" action={nav.onTrash} />
      <NavAction icon={Settings} label="系统设置" action={nav.onAccount} />
    </nav>
  );
  return (
    <div className={start ? 'launch-start' : 'launch-dashboard'}>
      {!start && <aside>{links}</aside>}
      <main id="home-content" className="launch-main">
        <header className="launch-top">
          {start ? <>
            <Brand onClick={nav.onBrandClick} />
            <button className="launch-switch" onClick={nav.onDashboard}><House size={16} />工作台<ChevronRight size={14} /></button>
          </> : <>
            <button className="launch-menu" aria-label="打开导航菜单" onClick={() => setPanel('menu')}><Menu size={20} /></button>
            <button className="launch-home" onClick={nav.onBrandClick}>浏览器主页</button>
            <ChevronRight size={16} />
            <span className="launch-switch" aria-current="page">日常工作台</span>
          </>}
          <div className="launch-spacer" />
          <button className="launch-bell" aria-label={'消息中心，未读 ' + (nav.unreadInboxCount ?? 0)} onClick={nav.onInbox}>
            <Bell size={20} />{!!nav.unreadInboxCount && <i />}
          </button>
          <button aria-label="主页设置" title="主页设置" onClick={nav.onSettings} disabled={nav.settingsDisabled}><SlidersHorizontal size={19} /></button>
          <button className="launch-avatar" aria-label="系统设置" title={nav.displayName} onClick={nav.onAccount}>
            {Array.from(nav.displayName)[0]}
          </button>
        </header>
        {notices}
        <div className="launch-body">
          <LaunchHeader {...props} showCalendar={showCalendar} />
          <Favorites {...props} />
          {!start && (
            <div className="launch-widgets">
              {preferences.showCalendar && calendar}
              <TodosCard editing={false} filter="today" onOpenAll={nav.onTodos} />
              {preferences.showMemo && memo}
            </div>
          )}
        </div>
        {start && (
          <nav className="launch-dock" aria-label="主页快捷操作">
            <NavAction icon={Folders} label="收藏分组" action={() => setPanel('groups')} />
            <NavAction icon={SquareCheckBig} label="待办事项" action={nav.onTodos} />
            <NavAction icon={NotebookText} label="备忘录" action={nav.onMemos} />
            <NavAction icon={CalendarDays} label="日历" action={showCalendar} />
            <i />
            <NavAction icon={Plus} label="添加收藏" action={() => props.onAddBookmark()} />
          </nav>
        )}
      </main>
      {panel === 'calendar' && <Modal title="日历" onClose={close}>{calendar}</Modal>}
      {panel === 'menu' && <Modal title="导航菜单" onClose={close}>{links}</Modal>}
      {panel === 'groups' && (
        <Modal title="收藏分组" onClose={close}>
          <div className="launch-nav">
            <NavAction icon={Star} label="挑选常用网站" action={() => { close(); props.onChoosePinned(); }} />
            <NavAction icon={Folder} label="收藏管理" action={nav.onLibrary} />
            {groups}
          </div>
        </Modal>
      )}
    </div>
  );
}
