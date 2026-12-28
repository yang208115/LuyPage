import { useState } from 'react';
import { Check, Plus } from 'lucide-react';
import type {
  HomepageFolder,
  NekopsNodeSnapshot,
  ServiceConnection,
  TodoWidgetFilter,
  WidgetType,
  WorkspaceLayoutProfile,
  WorkspaceWidgetConfig,
} from '@luypage/contracts';
import { WIDGET_CATALOG, type WidgetCategory } from './widgets/registry';
import { Modal } from './ui';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';

export function WidgetCenterModal({
  profile,
  folders,
  nodes = [],
  customHttpConnections = [],
  onAdd,
  onClose,
}: {
  profile: WorkspaceLayoutProfile;
  folders: HomepageFolder[];
  nodes?: NekopsNodeSnapshot[];
  customHttpConnections?: ServiceConnection[];
  onAdd: (type: WidgetType, config?: WorkspaceWidgetConfig) => void;
  onClose: () => void;
}) {
  const availableFolders = folders.filter(
    folder =>
      !profile.items.some(
        item =>
          item.type === 'bookmarks.folder' &&
          (item.config?.groupId ?? null) === folder.id,
      ),
  );
  const [selectedFolderKey, setSelectedFolderKey] = useState<string>(
    availableFolders[0] ? (availableFolders[0].id ?? '__ungrouped__') : '',
  );
  const [todoFilter, setTodoFilter] = useState<TodoWidgetFilter>('today');
  const [todoTitle, setTodoTitle] = useState('');
  const [onlyPinnedMemos, setOnlyPinnedMemos] = useState(false);
  const [memoTitle, setMemoTitle] = useState('');
  const [nodeKey, setNodeKey] = useState<string>(nodes[0]?.nodeKey ?? '');
  const [nodeCustomTitle, setNodeCustomTitle] = useState('');
  const [shortcutGroupTitle, setShortcutGroupTitle] = useState('');
  const [shortcutNetworkMode, setShortcutNetworkMode] = useState<'lan' | 'wan'>('lan');
  const [customConnId, setCustomConnId] = useState<string>(customHttpConnections[0]?.id ?? '');
  const [customMetricTitle, setCustomMetricTitle] = useState('');

  const categories: readonly WidgetCategory[] = [
    '基础组件',
    '个人效率',
    '基础设施',
    '研发与 AI',
    '自定义扩展',
  ];

  function handleAdd(type: WidgetType) {
    if (type === 'bookmarks.folder') {
      if (!selectedFolderKey) return;
      const groupId = selectedFolderKey === '__ungrouped__' ? null : selectedFolderKey;
      onAdd(type, { groupId });
      onClose();
      return;
    }
    if (type === 'efficiency.todos') {
      onAdd(type, {
        todoFilter,
        ...(todoTitle.trim() ? { title: todoTitle.trim() } : {}),
      });
      onClose();
      return;
    }
    if (type === 'efficiency.memo') {
      onAdd(type, {
        onlyPinnedMemos,
        ...(memoTitle.trim() ? { title: memoTitle.trim() } : {}),
      });
      onClose();
      return;
    }
    if (type === 'nekops.node') {
      onAdd(type, {
        ...(nodeKey.trim() ? { nodeKey: nodeKey.trim() } : {}),
        ...(nodeCustomTitle.trim() ? { title: nodeCustomTitle.trim() } : {}),
      });
      onClose();
      return;
    }
    if (type === 'custom.shortcut-group') {
      onAdd(type, {
        networkMode: shortcutNetworkMode,
        ...(shortcutGroupTitle.trim() ? { title: shortcutGroupTitle.trim() } : {}),
      });
      onClose();
      return;
    }
    if (type === 'custom.http-metric') {
      onAdd(type, {
        ...(customConnId ? { connectionId: customConnId } : {}),
        ...(customMetricTitle.trim() ? { title: customMetricTitle.trim() } : {}),
      });
      onClose();
      return;
    }
    onAdd(type);
    onClose();
  }

  return (
    <Modal
      title="组件中心"
      subtitle="为当前工作空间挑选组件，同类型多实例组件可绑定不同筛选、节点或自定义连接器"
      onClose={onClose}
      wide
    >
      <div className="flex flex-col gap-5">
        {categories.map(category => {
          const entries = WIDGET_CATALOG.filter(entry => entry.category === category);
          return (
            <section key={category} className="flex flex-col gap-2.5">
              <h3 className="text-xs font-semibold tracking-wider text-muted-foreground uppercase">
                {category}
              </h3>
              <div className="grid gap-3 sm:grid-cols-2">
                {entries.map(entry => {
                  const Icon = entry.icon;
                  const alreadyAdded =
                    entry.singleton && profile.items.some(item => item.type === entry.type);
                  const noFoldersLeft =
                    entry.type === 'bookmarks.folder' && availableFolders.length === 0;
                  const disabled = alreadyAdded || noFoldersLeft;

                  return (
                    <div
                      key={entry.type}
                      className="flex flex-col justify-between gap-3 rounded-2xl border border-border/80 bg-popover/55 p-3.5 shadow-2xs"
                    >
                      <div className="flex items-start gap-3">
                        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/10 text-primary">
                          <Icon className="size-4.5" />
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <strong className="truncate text-sm font-semibold text-foreground">
                              {entry.title}
                            </strong>
                            {!entry.singleton && (
                              <Badge variant="secondary" className="text-[10px]">
                                可多实例
                              </Badge>
                            )}
                          </div>
                          <p className="mt-0.5 text-xs leading-relaxed text-muted-foreground">
                            {entry.description}
                          </p>
                        </div>
                      </div>

                      {entry.type === 'bookmarks.folder' && availableFolders.length > 0 && (
                        <div className="flex flex-col gap-1.5 pt-1">
                          <label className="text-xs text-muted-foreground">选择分组文件夹</label>
                          <NativeSelect
                            aria-label="选择分组文件夹"
                            value={selectedFolderKey}
                            onChange={e => setSelectedFolderKey(e.target.value)}
                          >
                            {availableFolders.map(folder => (
                              <option
                                key={folder.id ?? '__ungrouped__'}
                                value={folder.id ?? '__ungrouped__'}
                              >
                                {folder.name}（{folder.count}）
                              </option>
                            ))}
                          </NativeSelect>
                        </div>
                      )}

                      {entry.type === 'efficiency.todos' && (
                        <div className="grid gap-2 pt-1 sm:grid-cols-2">
                          <NativeSelect
                            aria-label="待办筛选范围"
                            value={todoFilter}
                            onChange={e => setTodoFilter(e.target.value as TodoWidgetFilter)}
                          >
                            <option value="today">今日与逾期任务</option>
                            <option value="all">全部未完成待办</option>
                            <option value="high">仅高优先级待办</option>
                          </NativeSelect>
                          <Input
                            placeholder="自定义卡片标题（可选）"
                            maxLength={40}
                            value={todoTitle}
                            onChange={e => setTodoTitle(e.target.value)}
                          />
                        </div>
                      )}

                      {entry.type === 'efficiency.memo' && (
                        <div className="grid gap-2 pt-1 sm:grid-cols-2">
                          <NativeSelect
                            aria-label="备忘录筛选范围"
                            value={onlyPinnedMemos ? 'pinned' : 'all'}
                            onChange={e => setOnlyPinnedMemos(e.target.value === 'pinned')}
                          >
                            <option value="all">最新与置顶笔记</option>
                            <option value="pinned">仅显示置顶笔记</option>
                          </NativeSelect>
                          <Input
                            placeholder="自定义卡片标题（可选）"
                            maxLength={40}
                            value={memoTitle}
                            onChange={e => setMemoTitle(e.target.value)}
                          />
                        </div>
                      )}

                      {entry.type === 'nekops.node' && (
                        <div className="grid gap-2 pt-1 sm:grid-cols-2">
                          {nodes.length > 0 ? (
                            <NativeSelect
                              aria-label="选择监控节点"
                              value={nodeKey}
                              onChange={e => setNodeKey(e.target.value)}
                            >
                              {nodes.map(n => (
                                <option key={n.nodeKey} value={n.nodeKey}>
                                  {n.name} ({n.nodeKey})
                                </option>
                              ))}
                            </NativeSelect>
                          ) : (
                            <Input
                              placeholder="节点标识，例如 main-vps"
                              maxLength={64}
                              value={nodeKey}
                              onChange={e => setNodeKey(e.target.value)}
                            />
                          )}
                          <Input
                            placeholder="自定义标题（可选）"
                            maxLength={40}
                            value={nodeCustomTitle}
                            onChange={e => setNodeCustomTitle(e.target.value)}
                          />
                        </div>
                      )}

                      {entry.type === 'custom.shortcut-group' && (
                        <div className="grid gap-2 pt-1 sm:grid-cols-2">
                          <NativeSelect
                            aria-label="默认地址模式"
                            value={shortcutNetworkMode}
                            onChange={e => setShortcutNetworkMode(e.target.value as 'lan' | 'wan')}
                          >
                            <option value="lan">默认内网 IP 直连</option>
                            <option value="wan">默认公网 / 穿透域名</option>
                          </NativeSelect>
                          <Input
                            placeholder="分组标题（如 家庭 PVE）"
                            maxLength={40}
                            value={shortcutGroupTitle}
                            onChange={e => setShortcutGroupTitle(e.target.value)}
                          />
                        </div>
                      )}

                      {entry.type === 'custom.http-metric' && (
                        <div className="grid gap-2 pt-1 sm:grid-cols-2">
                          {customHttpConnections.length > 0 ? (
                            <NativeSelect
                              aria-label="选择自定义 JSON 连接器"
                              value={customConnId}
                              onChange={e => setCustomConnId(e.target.value)}
                            >
                              {customHttpConnections.map(c => (
                                <option key={c.id} value={c.id}>
                                  {c.name}
                                </option>
                              ))}
                            </NativeSelect>
                          ) : (
                            <Input
                              disabled
                              value=""
                              placeholder="添加后在设置中配置 JSON 接口"
                            />
                          )}
                          <Input
                            placeholder="自定义标题（可选）"
                            maxLength={40}
                            value={customMetricTitle}
                            onChange={e => setCustomMetricTitle(e.target.value)}
                          />
                        </div>
                      )}

                      <div className="flex justify-end">
                        <Button
                          type="button"
                          size="sm"
                          variant={disabled ? 'outline' : 'default'}
                          disabled={disabled}
                          onClick={() => handleAdd(entry.type)}
                        >
                          {alreadyAdded ? (
                            <>
                              <Check className="size-3.5" />
                              已在当前空间
                            </>
                          ) : noFoldersLeft ? (
                            '全部分组已添加'
                          ) : (
                            <>
                              <Plus className="size-3.5" />
                              添加到桌面
                            </>
                          )}
                        </Button>
                      </div>
                    </div>
                  );
                })}
              </div>
            </section>
          );
        })}
      </div>
    </Modal>
  );
}
