import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import {
  Cloud,
  Bell,
  Bot,
  CheckSquare,
  PanelLeftClose,
  PanelLeftOpen,
  CodeXml,
  Home,
  Layers,
  LayoutGrid,
  Plus,
  Search,
  Server,
  Settings,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  NotebookText,
  Trash2,
} from 'lucide-react';
import type { WorkspaceIconKey } from '@luypage/contracts';
import { WORKSPACE_ICON_MAP } from '@/widgets/registry';
import { Button } from '@/components/ui/button';
import { Kbd } from '@/components/ui/kbd';
import { groupAccentColor } from '@/lib/group-color';
import { cn } from '@/lib/utils';

const SIDEBAR_STORAGE_KEY = 'luypage:sidebar-collapsed';

function shortGroupLabel(name: string): string {
  return Array.from(name.trim()).slice(0, 2).join('');
}

export function useSidebarCollapsed() {
  const [collapsed, setCollapsed] = useState(() => {
    try {
      return localStorage.getItem(SIDEBAR_STORAGE_KEY) === 'true';
    } catch {
      return false;
    }
  });
  function toggle() {
    setCollapsed((current) => {
      const next = !current;
      try {
        localStorage.setItem(SIDEBAR_STORAGE_KEY, String(next));
      } catch {
        /* Ignore storage errors. */
      }
      return next;
    });
  }
  return { collapsed, toggle };
}

export interface SidebarGroupItem {
  id: string | null;
  name: string;
  count?: number;
  active?: boolean;
  onClick: () => void;
}

export interface SidebarTagItem {
  id: string;
  name: string;
  selected: boolean;
  onClick: () => void;
}

export interface SidebarWorkspaceItem {
  id: string;
  name: string;
  icon: WorkspaceIconKey;
  active: boolean;
  onClick: () => void;
}

interface WorkspaceSidebarBaseProps {
  collapsed?: boolean;
  onToggleCollapse?: () => void;
  inDrawer?: boolean;
  displayName: string;
  isLocal: boolean;
  authMode?: 'local' | 'cloudflare-access' | 'mtls';
  pendingTodosCount?: number;
  unreadInboxCount?: number;
  onOpenCommandPalette: () => void;
  onBrandClick: () => void;
  onInbox?: () => void;
  onHubCa?: () => void;
  onHubOps?: () => void;
  onHubAi?: () => void;
  onCloud?: () => void;
  onHubDev?: () => void;
  groups: SidebarGroupItem[];
}

export interface HomepageSidebarProps extends WorkspaceSidebarBaseProps {
  variant: 'homepage' | 'dashboard';
  onPinned: () => void;
  onDashboard: () => void;
  workspaces?: SidebarWorkspaceItem[];
  onCreateWorkspace?: () => void;
  layoutEditing: boolean;
  layoutDisabled: boolean;
  settingsDisabled: boolean;
  onLibrary: () => void;
  onMemos: () => void;
  onTodos: () => void;
  onTrash?: () => void;
  onBeginLayout: () => void;
  onAdd: () => void;
  onSettings: () => void;
  onAccount: () => void;
}

export interface LibrarySidebarProps extends WorkspaceSidebarBaseProps {
  variant: 'workspace';
  activeNav:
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
    | 'filtered';
  counts?: { active: number; pinned: number; trash: number };
  tags: SidebarTagItem[];
  onHome: () => void;
  onAll: () => void;
  onPinned: () => void;
  onMemos: () => void;
  onTodos: () => void;
  onTrash: () => void;
  onAdd?: () => void;
  onManageGroups: () => void;
  onManageTags: () => void;
  onSettings: () => void;
}

export type WorkspaceSidebarProps = HomepageSidebarProps | LibrarySidebarProps;

export function LuyPageBrand({ onClick, collapsed }: { onClick: () => void; collapsed?: boolean }) {
  return (
    <button type="button" className="launch-brand" onClick={onClick} aria-label="LuyPage 浏览器主页">
      <svg viewBox="0 0 48 48" aria-hidden="true">
        <path d="M7 3h13v25h21L31 41H7z" fill="currentColor" />
        <path d="M25 22 39 5v17z" fill="currentColor" opacity=".6" />
      </svg>
      {!collapsed && 'LuyPage'}
    </button>
  );
}

function SidebarNavButton({
  icon,
  label,
  collapsedLabel,
  badge,
  kbd,
  active,
  collapsed,
  disabled,
  ariaLabel,
  title,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  collapsedLabel?: string;
  badge?: number;
  kbd?: string;
  active?: boolean;
  collapsed: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={ariaLabel ?? label}
      aria-current={active ? 'page' : undefined}
      title={title ?? (collapsed ? label : undefined)}
      onClick={onClick}
      className={cn(
        'sidebar-row flex w-full shrink-0 items-center gap-3 rounded-[9px] px-3 text-left transition-colors focus-visible:-outline-offset-2 disabled:opacity-45',
        active
          ? 'bg-accent font-semibold text-primary'
          : 'text-[var(--ink-secondary)] hover:bg-muted hover:text-foreground',
        collapsed && 'justify-center gap-1 px-0',
      )}
    >
      <span className="flex shrink-0 items-center justify-center">{icon}</span>
      {collapsed ? (
        collapsedLabel && <span className="truncate text-xs">{collapsedLabel}</span>
      ) : (
        <>
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {kbd && <Kbd aria-hidden="true">{kbd}</Kbd>}
          {!!badge && (
            <span className={cn('text-xs font-normal tabular-nums', !active && 'text-muted-foreground')}>
              {badge}
            </span>
          )}
        </>
      )}
    </button>
  );
}

function SectionHeading({
  label,
  action,
  onClick,
  disabled,
}: {
  label: string;
  action?: string;
  onClick?: () => void;
  disabled?: boolean;
}) {
  return (
    <div className="flex h-7 items-center justify-between pr-2 pl-3">
      <h2 className="text-xs font-medium text-muted-foreground">{label}</h2>
      {onClick && (
        <Button
          variant="ghost"
          size="icon-sm"
          className="size-6 rounded-md text-muted-foreground"
          aria-label={action}
          title={action}
          disabled={disabled}
          onClick={onClick}
        >
          <Plus className="size-3.5" />
        </Button>
      )}
    </div>
  );
}

export function WorkspaceSidebarContent(props: WorkspaceSidebarProps) {
  const collapsed = !!props.collapsed && !props.inDrawer;
  const library = props.variant === 'workspace' ? props : undefined;
  const activeNav = library?.activeNav;
  const onAccount = props.variant === 'workspace' ? props.onSettings : props.onAccount;
  const authSubtitle =
    props.authMode === 'mtls' ? 'LuyCA mTLS 工作台' : props.isLocal ? '本地工作台' : '个人私有工作台';
  const shortcut = /Mac|iPhone|iPad/.test(navigator.platform) ? '⌘K' : 'Ctrl K';
  const scrollArea = useRef<HTMLDivElement>(null);
  const activeGroup = props.groups.find((group) => group.active);
  const activeWorkspace =
    props.variant === 'homepage' ? props.workspaces?.find((ws) => ws.active) : undefined;
  const hubs = [
    { id: 'hub-ca', label: 'CA 与身份台', icon: ShieldCheck, action: props.onHubCa },
    { id: 'hub-ops', label: '运维与资产台', icon: Server, action: props.onHubOps },
    { id: 'hub-ai', label: 'AI 网关台', icon: Bot, action: props.onHubAi },
    { id: 'hub-cloudflare', label: 'Cloudflare 云服务台', icon: Cloud, action: props.onCloud },
    { id: 'hub-dev', label: 'GitHub 收件箱', icon: CodeXml, action: props.onHubDev },
  ] as const;

  useLayoutEffect(() => {
    const area = scrollArea.current;
    const content = area?.parentElement;
    if (!area || !content) return;
    // Only scroll the navigation, leaving the page's scroll position intact.
    const reveal = () => {
      const viewport = content.scrollHeight > content.clientHeight ? content : area;
      const current = viewport.querySelector<HTMLElement>('[aria-current="page"]');
      if (!current || !viewport.clientHeight) return;
      // Layout offsets are independent of the drawer's opening scale animation.
      const top = current.offsetTop;
      const bottom = top + current.offsetHeight;
      if (top < viewport.scrollTop) viewport.scrollTop = top - 10;
      else if (bottom > viewport.scrollTop + viewport.clientHeight) {
        viewport.scrollTop = bottom - viewport.clientHeight + 10;
      }
    };
    const observer = new ResizeObserver(reveal);
    observer.observe(area);
    observer.observe(content);
    reveal();
    return () => observer.disconnect();
  }, [activeNav, activeGroup?.id, activeWorkspace?.id, collapsed]);

  return (
    <div className="sidebar-content relative flex min-h-0 flex-1 flex-col" data-collapsed={collapsed}>
      <div
        className={cn(
          'relative flex shrink-0 items-center justify-between px-2',
          collapsed && 'flex-col justify-center gap-1 px-0',
        )}
      >
        <LuyPageBrand collapsed={collapsed} onClick={props.onBrandClick} />
        {!props.inDrawer && props.onToggleCollapse && (
          <button
            type="button"
            aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
            title={collapsed ? '展开侧边栏' : '收起侧边栏'}
            aria-expanded={!collapsed}
            onClick={props.onToggleCollapse}
            className={cn(
              'grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground hover:bg-muted hover:text-foreground',
              collapsed && 'absolute -right-6 size-6 border bg-background [@media(max-height:480px)]:static',
            )}
          >
            {collapsed ? <PanelLeftOpen size={15} /> : <PanelLeftClose size={18} />}
          </button>
        )}
      </div>
      <div className={cn('my-3 flex shrink-0 gap-2', collapsed && 'flex-col items-center gap-1')}>
        <button
          type="button"
          aria-label="打开快速命令面板"
          title="快速搜索与命令"
          onClick={props.onOpenCommandPalette}
          className={cn(
            'flex h-9 min-w-0 flex-1 items-center gap-2 rounded-[9px] bg-muted px-3 text-[var(--ink-secondary)] hover:bg-accent',
            collapsed && 'size-9 flex-none justify-center bg-transparent px-0',
          )}
        >
          <Search size={17} className="shrink-0" />
          {!collapsed && <span className="truncate text-[13px]">快速搜索</span>}
          {!collapsed && !props.inDrawer && (
            <Kbd aria-hidden="true" className="ml-auto bg-transparent">
              {shortcut}
            </Kbd>
          )}
        </button>
        {props.onAdd && (
          <Button
            variant="ghost"
            size="icon"
            aria-label="添加收藏"
            title="添加收藏"
            onClick={props.onAdd}
            className="shrink-0 rounded-[9px] bg-accent text-primary hover:bg-primary hover:text-primary-foreground"
          >
            <Plus className="size-[18px]" />
          </Button>
        )}
      </div>

      <div
        ref={scrollArea}
        className="sidebar-scroll relative min-h-0 flex-1 overflow-y-auto overscroll-contain pb-2 [scrollbar-width:thin]"
      >
        {props.variant === 'homepage' && !!props.workspaces?.length && (
          <section>
            {!collapsed && (
              <SectionHeading
                label="工作空间"
                action="新建工作空间"
                onClick={props.onCreateWorkspace}
                disabled={props.layoutEditing}
              />
            )}
            <nav aria-label="工作空间列表" className="grid gap-0.5">
              {props.workspaces.map((ws, idx) => {
                const Icon = WORKSPACE_ICON_MAP[ws.icon] ?? Layers;
                return (
                  <SidebarNavButton
                    key={ws.id}
                    icon={<Icon size={18} />}
                    label={ws.name}
                    kbd={idx < 9 ? `⌥${idx + 1}` : undefined}
                    active={ws.active}
                    collapsed={collapsed}
                    onClick={ws.onClick}
                  />
                );
              })}
            </nav>
          </section>
        )}
        <nav
          aria-label={props.variant === 'dashboard' ? '工作台导航' : library ? '主要导航' : '主页导航'}
          className="grid gap-0.5"
        >
          <SidebarNavButton
            icon={<Home size={18} />}
            label="日常工作台"
            active={props.variant === 'dashboard'}
            collapsed={collapsed}
            onClick={props.variant === 'workspace' ? props.onHome : props.onDashboard}
          />
          <SidebarNavButton
            icon={<LayoutGrid size={18} />}
            label={library ? '全部收藏' : '收藏管理'}
            badge={library?.counts?.active}
            active={activeNav === 'all' || (activeNav === 'filtered' && !activeGroup)}
            collapsed={collapsed}
            onClick={props.variant === 'workspace' ? props.onAll : props.onLibrary}
          />
          <SidebarNavButton
            icon={<Star size={18} />}
            label="常用收藏"
            badge={library?.counts?.pinned}
            active={activeNav === 'pinned'}
            collapsed={collapsed}
            onClick={props.onPinned}
          />
          <SidebarNavButton
            icon={<CheckSquare size={18} />}
            label="待办事项"
            badge={props.pendingTodosCount}
            active={activeNav === 'todos'}
            collapsed={collapsed}
            onClick={props.onTodos}
          />
          <SidebarNavButton
            icon={<NotebookText size={18} />}
            label="备忘录"
            active={activeNav === 'memos'}
            collapsed={collapsed}
            onClick={props.onMemos}
          />
          {props.onInbox && (
            <SidebarNavButton
              icon={<Bell size={18} />}
              label="消息中心"
              badge={props.unreadInboxCount}
              active={activeNav === 'inbox'}
              collapsed={collapsed}
              onClick={props.onInbox}
            />
          )}
        </nav>

        {hubs.some((hub) => hub.action) && (
          <nav aria-label="基础设施与研发" className="grid gap-0.5">
            {!collapsed && <SectionHeading label="基础设施与研发" />}
            {hubs.map(
              ({ id, label, icon: Icon, action }) =>
                action && (
                  <SidebarNavButton
                    key={id}
                    icon={<Icon size={18} />}
                    label={label}
                    active={activeNav === id}
                    collapsed={collapsed}
                    onClick={action}
                  />
                ),
            )}
          </nav>
        )}

        {(props.groups.length > 0 || (library && !collapsed)) && (
          <nav aria-label={library ? '分组导航' : '主页分组'} className="flex flex-col gap-0.5">
            {!collapsed && (
              <SectionHeading label="我的分组" action="管理分组" onClick={library?.onManageGroups} />
            )}
            {props.groups.map((group) => (
              <SidebarNavButton
                key={group.id ?? 'ungrouped'}
                icon={
                  <span className={cn('grid place-items-center', !collapsed && 'size-[18px]')}>
                    <span
                      className="size-2 rounded-full"
                      style={{ backgroundColor: groupAccentColor(group.id ?? 'ungrouped') }}
                    />
                  </span>
                }
                label={group.name}
                collapsedLabel={shortGroupLabel(group.name)}
                badge={group.count}
                active={group.active}
                collapsed={collapsed}
                ariaLabel={library ? group.name : `打开分组：${group.name}`}
                title={group.count !== undefined ? `${group.name} (${group.count})` : group.name}
                onClick={group.onClick}
              />
            ))}
          </nav>
        )}

        {library && !collapsed && (
          <section className="flex flex-col gap-1.5">
            <SectionHeading label="标签" action="管理标签" onClick={library.onManageTags} />
            <div className="flex flex-wrap gap-1.5 px-2">
              {library.tags.length ? (
                library.tags.map((tag) => (
                  <button
                    key={tag.id}
                    type="button"
                    aria-pressed={tag.selected}
                    onClick={tag.onClick}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs transition-colors',
                      tag.selected
                        ? 'border-primary/35 bg-primary/12 font-medium text-primary'
                        : 'border-border bg-popover/60 text-muted-foreground hover:bg-popover hover:text-foreground',
                    )}
                  >
                    <span className="opacity-65">#</span>
                    <span className="max-w-32 truncate">{tag.name}</span>
                  </button>
                ))
              ) : (
                <button
                  type="button"
                  className="px-1 py-0.5 text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
                  onClick={library.onManageTags}
                >
                  添加你的第一个标签
                </button>
              )}
            </div>
          </section>
        )}
      </div>

      <div className="flex shrink-0 flex-col gap-1 border-t pt-2">
        {props.variant === 'homepage' && (
          <>
            <SidebarNavButton
              icon={<SlidersHorizontal size={18} />}
              label="编辑布局"
              disabled={props.layoutDisabled || props.layoutEditing}
              collapsed={collapsed}
              onClick={props.onBeginLayout}
            />
            <SidebarNavButton
              icon={<Settings2 size={18} />}
              label="主页设置"
              disabled={props.settingsDisabled}
              collapsed={collapsed}
              onClick={props.onSettings}
            />
          </>
        )}
        {props.onTrash && (
          <SidebarNavButton
            icon={<Trash2 size={18} />}
            label="回收站"
            badge={library?.counts?.trash}
            active={activeNav === 'trash'}
            collapsed={collapsed}
            onClick={props.onTrash}
          />
        )}
        <button
          type="button"
          aria-label="系统设置"
          aria-current={activeNav === 'settings' ? 'page' : undefined}
          title={`${props.displayName} · 系统设置`}
          onClick={onAccount}
          className={cn(
            'flex items-center gap-2.5 rounded-[9px] px-2 py-1.5 text-left',
            activeNav === 'settings' ? 'bg-accent text-primary' : 'hover:bg-muted',
            collapsed && 'justify-center px-0',
          )}
        >
          {!collapsed && (
            <>
              <span className="grid size-8 shrink-0 place-items-center rounded-full bg-[#ffe6be] font-semibold text-[#954519]">
                {Array.from(props.displayName)[0]?.toUpperCase()}
              </span>
              <span className="min-w-0 flex-1">
                <span className="block truncate text-[13px] font-medium">{props.displayName}</span>
                <span className="block truncate text-xs text-muted-foreground">{authSubtitle}</span>
              </span>
            </>
          )}
          <Settings
            size={18}
            className={cn(
              'shrink-0',
              !collapsed && 'mr-1',
              activeNav !== 'settings' && 'text-muted-foreground',
            )}
          />
        </button>
      </div>
    </div>
  );
}

export function DesktopSidebar(props: WorkspaceSidebarProps) {
  return (
    <aside
      className={cn(
        'workspace-sidebar sticky top-0 z-20 hidden h-dvh shrink-0 flex-col border-r px-3 py-4',
        props.variant === 'homepage' ? 'md:flex' : 'min-[1051px]:flex',
        props.collapsed ? 'w-[72px]' : 'w-60',
      )}
    >
      <WorkspaceSidebarContent {...props} />
    </aside>
  );
}
