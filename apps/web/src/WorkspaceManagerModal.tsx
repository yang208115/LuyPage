import { useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Bell,
  Check,
  Layers,
  Pencil,
  Plus,
  SlidersHorizontal,
  Star,
  Trash2,
} from 'lucide-react';
import {
  WALLPAPER_IDS,
  WORKSPACE_ICONS,
  type MutationResult,
  type Workspace,
  type WorkspaceIconKey,
  type WorkspaceSummary,
  type WorkspaceTemplate,
} from '@luypage/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { useCommand } from './api';
import { WALLPAPERS } from './homepage-model';
import { useSession } from './session';
import { ErrorNotice, Modal } from './ui';
import { WORKSPACE_ICON_MAP, WORKSPACE_TEMPLATE_OPTIONS } from './widgets/registry';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';

export function WorkspaceBar({
  workspaces,
  activeId,
  editingLayout,
  unreadInbox = 0,
  onSelect,
  onCreate,
  onManage,
  onAddWidget,
  onBeginLayout,
  onOpenInbox,
}: {
  workspaces: WorkspaceSummary[];
  activeId: string;
  editingLayout: boolean;
  unreadInbox?: number;
  onSelect: (slug: string) => void;
  onCreate: () => void;
  onManage: () => void;
  onAddWidget: () => void;
  onBeginLayout: () => void;
  onOpenInbox?: () => void;
}) {
  return (
    <div
      className="mb-4 flex flex-wrap items-center justify-between gap-2"
      role="navigation"
      aria-label="工作空间切换栏"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        {workspaces.map((ws, index) => {
          const Icon = WORKSPACE_ICON_MAP[ws.icon] ?? Layers;
          const active = ws.id === activeId;
          return (
            <button
              key={ws.id}
              type="button"
              aria-current={active ? 'page' : undefined}
              title={`${ws.name}${index < 9 ? ` (Alt+${index + 1})` : ''}`}
              onClick={() => onSelect(ws.isDefault ? '' : ws.slug)}
              className={cn(
                'glass-surface inline-flex items-center gap-1.5 rounded-full px-3.5 py-1.5 text-xs font-medium transition-all duration-150 active:scale-[0.97]',
                active
                  ? 'border-primary/45 bg-popover text-primary shadow-sm ring-1 ring-primary/25 font-semibold'
                  : 'text-foreground/85 hover:bg-popover/85 hover:text-foreground',
              )}
            >
              <Icon className="size-3.5 shrink-0" />
              <span className="max-w-28 truncate">{ws.name}</span>
            </button>
          );
        })}
        <button
          type="button"
          aria-label="新建工作空间"
          title="新建工作空间"
          disabled={editingLayout}
          onClick={onCreate}
          className="glass-surface inline-flex size-7.5 items-center justify-center rounded-full text-foreground/80 transition-colors hover:bg-popover hover:text-foreground disabled:opacity-45"
        >
          <Plus className="size-3.5" />
        </button>
      </div>

      <div className="flex items-center gap-1.5">
        {!editingLayout && onOpenInbox && (
          <button
            type="button"
            aria-label={unreadInbox > 0 ? `消息中心（${unreadInbox} 条未读）` : '消息中心'}
            title="统一消息中心"
            onClick={onOpenInbox}
            className={cn(
              'glass-surface inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors',
              unreadInbox > 0
                ? 'border-amber-500/40 bg-amber-500/15 text-amber-700 dark:text-amber-300'
                : 'text-foreground/85 hover:bg-popover hover:text-foreground',
            )}
          >
            <Bell className="size-3.5" />
            {unreadInbox > 0 && <span className="font-semibold tabular-nums">{unreadInbox}</span>}
          </button>
        )}
        {editingLayout ? (
          <button
            type="button"
            onClick={onAddWidget}
            className="glass-surface inline-flex items-center gap-1.5 rounded-full bg-primary/90 px-3.5 py-1.5 text-xs font-semibold text-primary-foreground shadow-sm transition-transform hover:bg-primary active:scale-[0.97]"
          >
            <Plus className="size-3.5" />
            添加组件
          </button>
        ) : (
          <>
            <button
              type="button"
              onClick={onBeginLayout}
              className="glass-surface hidden items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-foreground/85 transition-colors hover:bg-popover hover:text-foreground sm:inline-flex"
            >
              <SlidersHorizontal className="size-3.5" />
              定制桌面
            </button>
            <button
              type="button"
              aria-label="管理工作空间"
              title="管理工作空间"
              onClick={onManage}
              className="glass-surface inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium text-foreground/85 transition-colors hover:bg-popover hover:text-foreground"
            >
              <Layers className="size-3.5" />
              <span className="hidden sm:inline">空间管理</span>
            </button>
          </>
        )}
      </div>
    </div>
  );
}

export function WorkspaceManagerModal({
  initialMode = 'manage',
  workspaces,
  baseRevision,
  onSelectWorkspace,
  onNotify,
  onClose,
}: {
  initialMode?: 'create' | 'manage';
  workspaces: WorkspaceSummary[];
  baseRevision: number;
  onSelectWorkspace: (slug: string) => void;
  onNotify: (msg: string) => void;
  onClose: () => void;
}) {
  const { send, session } = useSession();
  const client = useQueryClient();
  const cmd = useCommand(send);

  const [tab, setTab] = useState<'create' | 'manage'>(initialMode);
  const [template, setTemplate] = useState<WorkspaceTemplate>('ops');
  const [name, setName] = useState('运维');
  const [icon, setIcon] = useState<WorkspaceIconKey>('server');
  const [wallpaperId, setWallpaperId] = useState<typeof WALLPAPER_IDS[number] | ''>('');
  const [makeDefault, setMakeDefault] = useState(false);

  const [editingWs, setEditingWs] = useState<WorkspaceSummary | null>(null);
  const [editName, setEditName] = useState('');
  const [editIcon, setEditIcon] = useState<WorkspaceIconKey>('home');
  const [editWallpaper, setEditWallpaper] = useState<typeof WALLPAPER_IDS[number] | ''>('');

  function invalidateWorkspaces() {
    return client.invalidateQueries({ queryKey: ['private', session.user.id, 'workspace-bootstrap'] });
  }

  function pickTemplate(next: WorkspaceTemplate) {
    setTemplate(next);
    const opt = WORKSPACE_TEMPLATE_OPTIONS.find(o => o.value === next);
    if (opt) {
      setName(opt.value === 'blank' ? '新工作空间' : opt.name);
      setIcon(opt.icon);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!name.trim() || cmd.pending) return;
    const res = await cmd.execute<MutationResult<Workspace>>('/api/workspaces', 'POST', {
      name: name.trim(),
      icon,
      template,
      wallpaperId: wallpaperId || null,
      isDefault: makeDefault,
    });
    await invalidateWorkspaces();
    onNotify(`已创建工作空间「${res.data.name}」`);
    onSelectWorkspace(res.data.isDefault ? '' : res.data.slug);
    onClose();
  }

  function beginEdit(ws: WorkspaceSummary) {
    cmd.clearError();
    setEditingWs(ws);
    setEditName(ws.name);
    setEditIcon(ws.icon);
    setEditWallpaper(ws.wallpaperId ?? '');
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingWs || !editName.trim() || cmd.pending) return;
    await cmd.execute<MutationResult<Workspace>>(`/api/workspaces/${editingWs.id}`, 'PATCH', {
      version: editingWs.version,
      name: editName.trim(),
      icon: editIcon,
      wallpaperId: editWallpaper || null,
    });
    setEditingWs(null);
    await invalidateWorkspaces();
    onNotify('工作空间已更新');
  }

  async function handleSetDefault(ws: WorkspaceSummary) {
    if (ws.isDefault || cmd.pending) return;
    await cmd.execute<MutationResult<Workspace>>(`/api/workspaces/${ws.id}`, 'PATCH', {
      version: ws.version,
      isDefault: true,
    });
    await invalidateWorkspaces();
    onNotify(`已将「${ws.name}」设为默认启动空间`);
  }

  async function handleMove(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= workspaces.length || cmd.pending) return;
    const ids = workspaces.map(w => w.id);
    const currentId = ids[index]!;
    ids[index] = ids[target]!;
    ids[target] = currentId;
    await cmd.execute('/api/workspaces/reorder', 'POST', {
      baseRevision,
      workspaceIds: ids,
    });
    await invalidateWorkspaces();
  }

  async function handleDelete(ws: WorkspaceSummary) {
    if (workspaces.length <= 1 || cmd.pending) return;
    if (!window.confirm(`确定删除工作空间「${ws.name}」吗？该空间的桌面排版将被移除，但收藏夹、备忘录与待办数据不会丢失。`)) {
      return;
    }
    await cmd.execute(`/api/workspaces/${ws.id}`, 'DELETE', { version: ws.version });
    await invalidateWorkspaces();
    onNotify(`已删除工作空间「${ws.name}」`);
    onSelectWorkspace('');
  }

  return (
    <Modal
      title="工作空间管理"
      subtitle="按日常、运维、开发、AI 分离桌面布局，可用 Alt + 1..9 快速切换"
      onClose={onClose}
      wide
    >
      <div className="flex flex-col gap-4">
        <div className="flex gap-2 border-b border-border pb-3">
          <Button
            type="button"
            size="sm"
            variant={tab === 'manage' ? 'default' : 'outline'}
            onClick={() => {
              cmd.clearError();
              setTab('manage');
            }}
          >
            已有空间（{workspaces.length}）
          </Button>
          <Button
            type="button"
            size="sm"
            variant={tab === 'create' ? 'default' : 'outline'}
            onClick={() => {
              cmd.clearError();
              setTab('create');
            }}
          >
            <Plus className="size-3.5" />
            新建工作空间
          </Button>
        </div>

        <ErrorNotice error={cmd.error} />

        {tab === 'create' ? (
          <form onSubmit={e => void handleCreate(e)} className="flex flex-col gap-4">
            <div className="flex flex-col gap-2">
              <label className="text-xs font-medium text-muted-foreground">选择空间预设模板</label>
              <div className="grid gap-2 sm:grid-cols-2">
                {WORKSPACE_TEMPLATE_OPTIONS.map(opt => {
                  const Icon = WORKSPACE_ICON_MAP[opt.icon];
                  const selected = template === opt.value;
                  return (
                    <button
                      key={opt.value}
                      type="button"
                      onClick={() => pickTemplate(opt.value)}
                      className={cn(
                        'flex items-start gap-2.5 rounded-xl border p-3 text-left transition-colors',
                        selected
                          ? 'border-primary bg-primary/8 ring-1 ring-primary/25'
                          : 'border-border bg-popover/50 hover:bg-popover',
                      )}
                    >
                      <Icon className="mt-0.5 size-4 shrink-0 text-primary" />
                      <div className="min-w-0 flex-1">
                        <div className="text-sm font-semibold">{opt.name}</div>
                        <p className="mt-0.5 text-xs text-muted-foreground">{opt.description}</p>
                      </div>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="grid gap-3 sm:grid-cols-3">
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-muted-foreground">空间名称</label>
                <Input
                  required
                  maxLength={24}
                  value={name}
                  onChange={e => setName(e.target.value)}
                  placeholder="例如：运维监控"
                />
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-muted-foreground">图标</label>
                <NativeSelect
                  aria-label="空间图标"
                  value={icon}
                  onChange={e => setIcon(e.target.value as WorkspaceIconKey)}
                >
                  {WORKSPACE_ICONS.map(key => (
                    <option key={key} value={key}>
                      {key}
                    </option>
                  ))}
                </NativeSelect>
              </div>
              <div className="flex flex-col gap-1.5">
                <label className="text-xs font-medium text-muted-foreground">专属壁纸（可选）</label>
                <NativeSelect
                  aria-label="专属壁纸"
                  value={wallpaperId}
                  onChange={e => setWallpaperId(e.target.value as typeof WALLPAPER_IDS[number] | '')}
                >
                  <option value="">跟随全局主页壁纸</option>
                  {WALLPAPERS.map(wp => (
                    <option key={wp.id} value={wp.id}>
                      {wp.name}
                    </option>
                  ))}
                </NativeSelect>
              </div>
            </div>

            <label className="inline-flex items-center gap-2 text-xs text-muted-foreground">
              <input
                type="checkbox"
                checked={makeDefault}
                onChange={e => setMakeDefault(e.target.checked)}
              />
              设为打开浏览器时的默认工作空间
            </label>

            <div className="flex justify-end gap-2 border-t border-border pt-3">
              <Button type="button" variant="outline" onClick={onClose}>
                取消
              </Button>
              <Button type="submit" disabled={!name.trim() || cmd.pending}>
                <Check className="size-4" />
                创建并进入空间
              </Button>
            </div>
          </form>
        ) : (
          <div className="flex flex-col gap-2.5">
            {workspaces.map((ws, idx) => {
              const Icon = WORKSPACE_ICON_MAP[ws.icon] ?? Layers;
              const isEditingThis = editingWs?.id === ws.id;

              if (isEditingThis) {
                return (
                  <form
                    key={ws.id}
                    onSubmit={e => void handleSaveEdit(e)}
                    className="flex flex-col gap-3 rounded-xl border border-primary/40 bg-popover/80 p-3"
                  >
                    <div className="grid gap-2.5 sm:grid-cols-3">
                      <Input
                        required
                        maxLength={24}
                        value={editName}
                        onChange={e => setEditName(e.target.value)}
                      />
                      <NativeSelect
                        value={editIcon}
                        onChange={e => setEditIcon(e.target.value as WorkspaceIconKey)}
                      >
                        {WORKSPACE_ICONS.map(key => (
                          <option key={key} value={key}>
                            {key}
                          </option>
                        ))}
                      </NativeSelect>
                      <NativeSelect
                        value={editWallpaper}
                        onChange={e =>
                          setEditWallpaper(e.target.value as typeof WALLPAPER_IDS[number] | '')
                        }
                      >
                        <option value="">跟随全局壁纸</option>
                        {WALLPAPERS.map(wp => (
                          <option key={wp.id} value={wp.id}>
                            {wp.name}
                          </option>
                        ))}
                      </NativeSelect>
                    </div>
                    <div className="flex justify-end gap-2">
                      <Button
                        type="button"
                        size="sm"
                        variant="outline"
                        onClick={() => setEditingWs(null)}
                      >
                        取消
                      </Button>
                      <Button type="submit" size="sm" disabled={cmd.pending || !editName.trim()}>
                        保存修改
                      </Button>
                    </div>
                  </form>
                );
              }

              return (
                <div
                  key={ws.id}
                  className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/80 bg-popover/55 px-3.5 py-2.5"
                >
                  <div className="flex min-w-0 items-center gap-2.5">
                    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-primary/10 text-primary">
                      <Icon className="size-4" />
                    </span>
                    <div className="min-w-0">
                      <div className="flex items-center gap-2">
                        <strong className="truncate text-sm font-semibold">{ws.name}</strong>
                        {ws.isDefault && (
                          <Badge variant="secondary" className="text-[10px]">
                            默认空间
                          </Badge>
                        )}
                        <span className="text-[11px] text-muted-foreground">/{ws.slug}</span>
                      </div>
                      {ws.wallpaperId && (
                        <span className="text-xs text-muted-foreground">
                          专属壁纸：{WALLPAPERS.find(w => w.id === ws.wallpaperId)?.name ?? ws.wallpaperId}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex items-center gap-1">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`上移 ${ws.name}`}
                      disabled={idx === 0 || cmd.pending}
                      onClick={() => void handleMove(idx, -1)}
                    >
                      <ArrowUp className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`下移 ${ws.name}`}
                      disabled={idx === workspaces.length - 1 || cmd.pending}
                      onClick={() => void handleMove(idx, 1)}
                    >
                      <ArrowDown className="size-3.5" />
                    </Button>
                    {!ws.isDefault && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="sm"
                        disabled={cmd.pending}
                        onClick={() => void handleSetDefault(ws)}
                      >
                        <Star className="size-3.5" />
                        设默认
                      </Button>
                    )}
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`编辑 ${ws.name}`}
                      disabled={cmd.pending}
                      onClick={() => beginEdit(ws)}
                    >
                      <Pencil className="size-3.5" />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`删除 ${ws.name}`}
                      disabled={workspaces.length <= 1 || cmd.pending}
                      onClick={() => void handleDelete(ws)}
                      className="text-destructive hover:text-destructive"
                    >
                      <Trash2 className="size-3.5" />
                    </Button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Modal>
  );
}
