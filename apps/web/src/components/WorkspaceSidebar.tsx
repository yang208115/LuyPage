import { useState, type ReactNode } from 'react';
import {
  Cloud,
  Bell,
  Bot,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  GitPullRequest,
  Home,
  Layers,
  LayoutGrid,
  Plus,
  Search,
  Server,
  Settings2,
  ShieldCheck,
  SlidersHorizontal,
  Star,
  StickyNote,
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
    setCollapsed(current => {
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
  variant: 'homepage';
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
  ariaCurrent,
  title,
  onClick,
}: {
  icon: ReactNode;
  label: string;
  collapsedLabel?: string;
  badge?: number | string;
  kbd?: string;
  active?: boolean;
  collapsed?: boolean;
  disabled?: boolean;
  ariaLabel?: string;
  ariaCurrent?: 'page';
  title?: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={ariaLabel}
      aria-current={ariaCurrent}
      title={title ?? (collapsed ? label : undefined)}
      onClick={onClick}
      className={cn(
        'group flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-[13.5px] transition-[transform,background-color,box-shadow,color] duration-150 active:scale-[0.97] disabled:pointer-events-none disabled:opacity-45',
        active
          ? 'bg-popover text-primary font-semibold shadow-[0_2px_10px_rgba(37,99,235,0.12)]'
          : 'text-[var(--ink-secondary)] hover:bg-popover/60 hover:text-foreground',
        collapsed && (collapsedLabel ? 'justify-start gap-1.5 px-2' : 'justify-center px-0'),
      )}
    >
      <span
        className={cn(
          'flex size-4.5 shrink-0 items-center justify-center',
          collapsed && collapsedLabel && 'size-3',
          active && 'text-primary',
        )}
      >
        {icon}
      </span>
      {collapsed ? (
        collapsedLabel && (
          <span className="min-w-0 flex-1 truncate text-[12px] font-medium leading-none">
            {collapsedLabel}
          </span>
        )
      ) : (
        <>
          <span className="min-w-0 flex-1 truncate">{label}</span>
          {kbd && (
            <Kbd aria-hidden="true" className="ml-auto text-[11px]">
              {kbd}
            </Kbd>
          )}
          {badge !== undefined && (
            <span className="ml-auto rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium tabular-nums text-muted-foreground">
              {badge}
            </span>
          )}
        </>
      )}
    </button>
  );
}

export function WorkspaceSidebarContent(props: WorkspaceSidebarProps) {
  const collapsed = !!props.collapsed && !props.inDrawer;
  const authSubtitle =
    props.authMode === 'mtls'
      ? 'LuyCA mTLS 工作台'
      : props.isLocal
        ? '本地工作台'
        : '个人私有工作台';

  return (
    <div className="flex h-full min-h-0 flex-col gap-1">
      {/* Brand + Collapse Toggle */}
      <div
        className={cn(
          'flex items-center gap-2.5 px-1.5 pt-1 pb-2.5',
          collapsed && 'justify-between gap-1.5 px-0.5',
        )}
      >
        <button
          type="button"
          aria-label={props.variant === 'homepage' ? 'LuyPage 主页' : 'LuyPage 工作台'}
          onClick={props.onBrandClick}
          className={cn(
            'flex min-w-0 items-center gap-2.5 rounded-xl text-left transition-transform active:scale-[0.97]',
            collapsed && 'justify-center',
          )}
        >
          <span className="grid size-8 shrink-0 place-items-center rounded-[10px] bg-gradient-to-br from-sky-400 to-indigo-500 text-sm font-bold text-white shadow-[0_4px_12px_rgba(56,130,246,0.35)]">
            L
          </span>
          {!collapsed && (
            <strong className="truncate text-[16px] font-bold tracking-tight text-foreground">
              LuyPage
            </strong>
          )}
        </button>
        {!props.inDrawer && props.onToggleCollapse && (
          <button
            type="button"
            aria-label={collapsed ? '展开侧边栏' : '收起侧边栏'}
            title={collapsed ? '展开侧边栏' : '收起侧边栏'}
            onClick={props.onToggleCollapse}
            className={cn(
              'grid size-7 shrink-0 place-items-center rounded-[9px] bg-popover/70 text-[var(--ink-secondary)] shadow-2xs transition-[transform,background-color] duration-150 hover:bg-popover hover:text-foreground active:scale-[0.94]',
              !collapsed && 'ml-auto',
            )}
          >
            {collapsed ? <ChevronRight className="size-4" /> : <ChevronLeft className="size-4" />}
          </button>
        )}
      </div>

      {/* Quick Search / Command Palette Trigger */}
      <SidebarNavButton
        icon={<Search className="size-4" />}
        label="快速搜索与命令"
        kbd="⌘K"
        ariaLabel="打开快速命令面板"
        title="快速跳转与命令 (⌘K)"
        collapsed={collapsed}
        onClick={props.onOpenCommandPalette}
      />

      <div className="min-h-0 flex-1 overflow-y-auto pr-0.5 [scrollbar-width:thin]">
      {/* Workspaces Switcher Section on Homepage */}
      {props.variant === 'homepage' && props.workspaces && props.workspaces.length > 0 && (
        <section className="mt-1 flex flex-col gap-0.5">
          {!collapsed && (
            <div className="flex items-center justify-between px-3 pt-1 pb-0.5">
              <span className="text-xs font-medium text-muted-foreground">工作空间</span>
              {props.onCreateWorkspace && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="size-6 rounded-md text-muted-foreground"
                  aria-label="新建工作空间"
                  disabled={props.layoutEditing}
                  onClick={props.onCreateWorkspace}
                >
                  <Plus className="size-3.5" />
                </Button>
              )}
            </div>
          )}
          <nav aria-label="工作空间列表" className="flex flex-col gap-0.5">
            {props.workspaces.map((ws, idx) => {
              const Icon = WORKSPACE_ICON_MAP[ws.icon] ?? Layers;
              return (
                <SidebarNavButton
                  key={ws.id}
                  icon={<Icon className="size-4" />}
                  label={ws.name}
                  kbd={idx < 9 ? `⌥${idx + 1}` : undefined}
                  active={ws.active}
                  ariaCurrent={ws.active ? 'page' : undefined}
                  collapsed={collapsed}
                  onClick={ws.onClick}
                />
              );
            })}
          </nav>
        </section>
      )}

      {/* Primary Navigation */}
      <nav
        aria-label={props.variant === 'homepage' ? '主页导航' : '主要导航'}
        className="mt-1 flex flex-col gap-0.5"
      >
        {!collapsed && props.variant === 'homepage' && (
          <div className="px-3 pt-1 pb-0.5">
            <span className="text-xs font-medium text-muted-foreground">内置应用</span>
          </div>
        )}
        {props.variant === 'homepage' ? (
          <>
            <SidebarNavButton
              icon={<Home className="size-4" />}
              label="日常工作台"
              collapsed={collapsed}
              onClick={props.onDashboard}
            />
            <SidebarNavButton
              icon={<LayoutGrid className="size-4" />}
              label="收藏管理"
              ariaLabel="收藏管理"
              collapsed={collapsed}
              onClick={props.onLibrary}
            />
            <SidebarNavButton
              icon={<CheckSquare className="size-4" />}
              label="待办事项"
              ariaLabel="待办事项"
              badge={
                props.pendingTodosCount && props.pendingTodosCount > 0
                  ? props.pendingTodosCount
                  : undefined
              }
              collapsed={collapsed}
              onClick={props.onTodos}
            />
            <SidebarNavButton
              icon={<StickyNote className="size-4" />}
              label="备忘录"
              ariaLabel="备忘录"
              collapsed={collapsed}
              onClick={props.onMemos}
            />
            {props.onInbox && (
              <SidebarNavButton
                icon={<Bell className="size-4" />}
                label="消息中心"
                ariaLabel="消息中心"
                badge={
                  props.unreadInboxCount && props.unreadInboxCount > 0
                    ? props.unreadInboxCount
                    : undefined
                }
                collapsed={collapsed}
                onClick={props.onInbox}
              />
            )}
            {props.onTrash && (
              <SidebarNavButton
                icon={<Trash2 className="size-4" />}
                label="回收站"
                ariaLabel="回收站"
                collapsed={collapsed}
                onClick={props.onTrash}
              />
            )}
          </>
        ) : (
          <>
            <SidebarNavButton
              icon={<Home className="size-4" />}
              label="日常工作台"
              collapsed={collapsed}
              onClick={props.onHome}
            />
            <SidebarNavButton
              icon={<LayoutGrid className="size-4" />}
              label="全部收藏"
              badge={props.counts?.active ?? '—'}
              active={props.activeNav === 'all'}
              collapsed={collapsed}
              onClick={props.onAll}
            />
            <SidebarNavButton
              icon={<Star className="size-4" />}
              label="常用收藏"
              badge={props.counts?.pinned ?? '—'}
              active={props.activeNav === 'pinned'}
              collapsed={collapsed}
              onClick={props.onPinned}
            />
            <SidebarNavButton
              icon={<CheckSquare className="size-4" />}
              label="待办事项"
              ariaLabel="待办事项"
              badge={
                props.pendingTodosCount && props.pendingTodosCount > 0
                  ? props.pendingTodosCount
                  : undefined
              }
              active={props.activeNav === 'todos'}
              collapsed={collapsed}
              onClick={props.onTodos}
            />
            <SidebarNavButton
              icon={<StickyNote className="size-4" />}
              label="备忘录"
              ariaLabel="备忘录"
              active={props.activeNav === 'memos'}
              collapsed={collapsed}
              onClick={props.onMemos}
            />
            {props.onInbox && (
              <SidebarNavButton
                icon={<Bell className="size-4" />}
                label="消息中心"
                ariaLabel="消息中心"
                badge={
                  props.unreadInboxCount && props.unreadInboxCount > 0
                    ? props.unreadInboxCount
                    : undefined
                }
                active={props.activeNav === 'inbox'}
                collapsed={collapsed}
                onClick={props.onInbox}
              />
            )}
            <SidebarNavButton
              icon={<Trash2 className="size-4" />}
              label="回收站"
              badge={props.counts?.trash ?? '—'}
              active={props.activeNav === 'trash'}
              collapsed={collapsed}
              onClick={props.onTrash}
            />
          </>
        )}
      </nav>

      {/* Infrastructure & R&D Operations Hubs */}
      {(props.onHubCa || props.onHubOps || props.onHubAi || props.onCloud || props.onHubDev) && (
        <section className="mt-1 flex flex-col gap-0.5">
          {!collapsed && (
            <div className="px-3 pt-1 pb-0.5">
              <span className="text-xs font-medium text-muted-foreground">基础设施与研发</span>
            </div>
          )}
          {props.onHubCa && (
            <SidebarNavButton
              icon={<ShieldCheck className="size-4" />}
              label="CA 与身份台"
              ariaLabel="CA 与身份台"
              active={props.variant === 'workspace' && props.activeNav === 'hub-ca'}
              collapsed={collapsed}
              onClick={props.onHubCa}
            />
          )}
          {props.onHubOps && (
            <SidebarNavButton
              icon={<Server className="size-4" />}
              label="运维与资产台"
              ariaLabel="运维与资产台"
              active={props.variant === 'workspace' && props.activeNav === 'hub-ops'}
              collapsed={collapsed}
              onClick={props.onHubOps}
            />
          )}
          {props.onHubAi && (
            <SidebarNavButton
              icon={<Bot className="size-4" />}
              label="AI 网关台"
              ariaLabel="AI 网关台"
              active={props.variant === 'workspace' && props.activeNav === 'hub-ai'}
              collapsed={collapsed}
              onClick={props.onHubAi}
            />
          )}
          {props.onCloud && (
            <SidebarNavButton icon={<Cloud className="size-4" />} label="Cloudflare 云服务台" ariaLabel="Cloudflare 云服务台"
              active={props.variant === 'workspace' && props.activeNav === 'hub-cloudflare'}
              collapsed={collapsed} onClick={props.onCloud} />
          )}
          {props.onHubDev && (
            <SidebarNavButton
              icon={<GitPullRequest className="size-4" />}
              label="GitHub 收件箱"
              ariaLabel="GitHub 收件箱"
              active={props.variant === 'workspace' && props.activeNav === 'hub-dev'}
              collapsed={collapsed}
              onClick={props.onHubDev}
            />
          )}
        </section>
      )}

      {/* Scrollable Groups & Tags */}
      <div className="mt-1 flex flex-col gap-3 pb-2">
        <section className="flex flex-col gap-0.5">
          {!collapsed && (
            <div className="flex items-center justify-between px-3 pt-2 pb-1">
              <span className="text-xs font-medium text-muted-foreground">我的分组</span>
              {props.variant === 'workspace' && (
                <Button
                  variant="ghost"
                  size="icon-sm"
                  className="size-6 rounded-md text-muted-foreground"
                  aria-label="管理分组"
                  onClick={props.onManageGroups}
                >
                  <Plus className="size-3.5" />
                </Button>
              )}
            </div>
          )}
          <nav
            aria-label={props.variant === 'homepage' ? '主页分组' : '分组导航'}
            className="flex flex-col gap-0.5"
          >
            {props.groups.map(group => {
              const color = groupAccentColor(group.id ?? 'ungrouped');
              return (
                <SidebarNavButton
                  key={group.id ?? 'ungrouped'}
                  icon={
                    <span
                      className={cn('shrink-0 rounded-full', collapsed ? 'size-[7px]' : 'size-[9px]')}
                      style={{
                        backgroundColor: color,
                        boxShadow: `0 0 0 ${collapsed ? '2px' : '3px'} color-mix(in srgb, ${color} 18%, transparent)`,
                      }}
                      aria-hidden="true"
                    />
                  }
                  label={group.name}
                  collapsedLabel={shortGroupLabel(group.name)}
                  badge={group.count}
                  active={group.active}
                  collapsed={collapsed}
                  ariaLabel={props.variant === 'homepage' ? `打开分组：${group.name}` : undefined}
                  title={group.count !== undefined ? `${group.name} (${group.count})` : group.name}
                  onClick={group.onClick}
                />
              );
            })}
          </nav>
        </section>

        {props.variant === 'workspace' && !collapsed && (
          <section className="flex flex-col gap-1.5">
            <div className="flex items-center justify-between px-3 pt-1 pb-0.5">
              <span className="text-xs font-medium text-muted-foreground">标签</span>
              <Button
                variant="ghost"
                size="icon-sm"
                className="size-6 rounded-md text-muted-foreground"
                aria-label="管理标签"
                onClick={props.onManageTags}
              >
                <Plus className="size-3.5" />
              </Button>
            </div>
            <div className="flex flex-wrap gap-1.5 px-2">
              {props.tags.length ? (
                props.tags.map(tag => (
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
                  onClick={props.onManageTags}
                >
                  添加你的第一个标签
                </button>
              )}
            </div>
          </section>
        )}
      </div>

      </div>
      {/* Bottom Utility Actions + Profile */}
      <div className="mt-auto flex flex-col gap-1 pt-2">
        {(props.variant === 'homepage' || props.onAdd) && (
          <Button
            type="button"
            aria-label="添加收藏"
            title={collapsed ? '添加收藏' : undefined}
            onClick={props.variant === 'homepage' ? props.onAdd : props.onAdd!}
            className={cn('mb-1 w-full rounded-xl', collapsed && 'px-0')}
          >
            <Plus className="size-4" />
            {!collapsed && <span>添加收藏</span>}
          </Button>
        )}

        {props.variant === 'homepage' ? (
          <>
            <SidebarNavButton
              icon={<SlidersHorizontal className="size-4" />}
              label="编辑布局"
              ariaLabel="编辑布局"
              disabled={props.layoutDisabled || props.layoutEditing}
              collapsed={collapsed}
              onClick={props.onBeginLayout}
            />
            <SidebarNavButton
              icon={<Settings2 className="size-4" />}
              label="主页设置"
              ariaLabel="主页设置"
              disabled={props.settingsDisabled}
              collapsed={collapsed}
              onClick={props.onSettings}
            />
            <SidebarNavButton
              icon={<ShieldCheck className="size-4" />}
              label="系统设置"
              ariaLabel="系统设置"
              collapsed={collapsed}
              onClick={props.onAccount}
            />
          </>
        ) : (
          <SidebarNavButton
            icon={<Settings2 className="size-4" />}
            label="系统设置"
            ariaLabel="系统设置"
            active={props.activeNav === 'settings'}
            ariaCurrent={props.activeNav === 'settings' ? 'page' : undefined}
            collapsed={collapsed}
            onClick={props.onSettings}
          />
        )}

        <button
          type="button"
          aria-label={props.variant === 'homepage' ? '账号与设置' : '账号设置'}
          title={props.displayName}
          onClick={props.variant === 'homepage' ? props.onAccount : props.onSettings}
          className={cn(
            'mt-1 flex w-full items-center gap-2.5 rounded-xl px-1.5 py-2 text-left text-[var(--ink-secondary)] transition-colors hover:bg-popover/60 hover:text-foreground',
            collapsed && 'justify-center px-0',
          )}
        >
          <span className="grid size-[30px] shrink-0 place-items-center rounded-full bg-gradient-to-br from-amber-300 to-rose-400 text-xs font-semibold text-white shadow-xs">
            {props.displayName.charAt(0).toUpperCase()}
          </span>
          {!collapsed && (
            <span className="min-w-0 flex-1">
              <span className="block truncate text-[13px] font-medium text-foreground">
                {props.displayName}
              </span>
              <span className="block truncate text-[11px] text-muted-foreground">
                {authSubtitle}
              </span>
            </span>
          )}
        </button>
      </div>
    </div>
  );
}

export function DesktopSidebar({
  variantSurface: _variantSurface,
  ...props
}: WorkspaceSidebarProps & { variantSurface?: 'homepage' | 'workspace' }) {
  const collapsed = !!props.collapsed;
  return (
    <aside
      className={cn(
        'glass-surface fixed top-4 bottom-4 left-4 z-20 hidden flex-col px-2.5 py-3.5 transition-[width] duration-300 md:flex',
        collapsed ? 'w-[92px]' : 'w-[252px]',
      )}
    >
      <WorkspaceSidebarContent {...props} />
    </aside>
  );
}
