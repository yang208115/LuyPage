import { useState, type FormEvent } from 'react';
import { Check, Folder, Pencil, Plus, Tag as TagIcon, Trash2, X } from 'lucide-react';
import { nameInputSchema, type Group, type Tag } from '@luypage/contracts';
import { useCommand } from './api';
import { useSession } from './session';
import { ErrorNotice, Modal, useBeforeUnload } from './ui';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { groupAccentColor } from '@/lib/group-color';
import { cn } from '@/lib/utils';

export function CollectionManager({
  groups,
  tags,
  initialTab,
  onRefresh,
  onClose,
}: {
  groups: Group[];
  tags: Tag[];
  initialTab: 'groups' | 'tags';
  onRefresh: () => void;
  onClose: () => void;
}) {
  const { send } = useSession();
  const command = useCommand(send);
  const [tab, setTab] = useState(initialTab);
  const [name, setName] = useState('');
  const [editing, setEditing] = useState<Group | Tag | null>(null);
  const [rename, setRename] = useState('');
  const [deleting, setDeleting] = useState<Group | Tag | null>(null);
  const [impact, setImpact] = useState<{ active: number; trash: number; total: number } | null>(null);
  const [impactLoading, setImpactLoading] = useState(false);
  const [impactError, setImpactError] = useState<Error | null>(null);
  const [validation, setValidation] = useState<Error | null>(null);
  const dirty = name.length > 0 || (!!editing && rename !== editing.name);
  useBeforeUnload(dirty);

  const close = () => {
    if (!command.pending && (!dirty || window.confirm('放弃尚未保存的名称修改？'))) onClose();
  };
  const items = tab === 'groups' ? groups : tags;

  function valid(value: string): boolean {
    const result = nameInputSchema.shape.name.safeParse(value);
    if (!result.success) {
      setValidation(new Error(result.error.issues.map(issue => issue.message).join('；')));
      return false;
    }
    setValidation(null);
    return true;
  }

  async function create(event: FormEvent) {
    event.preventDefault();
    if (!valid(name)) return;
    try {
      await command.execute(`/api/${tab}`, 'POST', { name: name.trim() });
      setName('');
      onRefresh();
    } catch {
      /* Retain input. */
    }
  }

  async function saveName() {
    if (!editing || !valid(rename)) return;
    try {
      await command.execute(`/api/${tab}/${encodeURIComponent(editing.id)}`, 'PATCH', {
        name: rename.trim(),
        version: editing.version,
      });
      setEditing(null);
      onRefresh();
    } catch {
      onRefresh();
    }
  }

  async function remove() {
    if (!deleting || !impact) return;
    try {
      await command.execute(`/api/${tab}/${encodeURIComponent(deleting.id)}`, 'DELETE', { version: deleting.version });
      setDeleting(null);
      onRefresh();
    } catch {
      onRefresh();
    }
  }

  async function requestDelete(item: Group | Tag) {
    setDeleting(item);
    setImpact(null);
    setImpactError(null);
    setImpactLoading(true);
    command.clearError();
    try {
      setImpact(await send<{ active: number; trash: number; total: number }>(`/api/${tab}/${encodeURIComponent(item.id)}/impact`));
    } catch (cause) {
      setImpactError(cause instanceof Error ? cause : new Error('无法读取影响数量。'));
    } finally {
      setImpactLoading(false);
    }
  }

  return (
    <Modal title="整理你的收藏目录" subtitle="分组让收藏各归其位，标签让灵感彼此相连。" onClose={close}>
      <div className="inline-flex rounded-xl border border-border bg-muted/60 p-1" role="tablist" aria-label="管理类别">
        {(['groups', 'tags'] as const).map(value => (
          <button
            key={value}
            type="button"
            role="tab"
            aria-selected={tab === value}
            disabled={command.pending}
            onClick={() => {
              if (tab === value || (dirty && !window.confirm('切换类别将放弃尚未保存的名称，是否继续？'))) return;
              setTab(value);
              setName('');
              setEditing(null);
              setDeleting(null);
              command.clearError();
              setValidation(null);
            }}
            className={cn(
              'inline-flex flex-1 items-center justify-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-medium transition-colors',
              tab === value ? 'bg-card text-foreground shadow-2xs' : 'text-muted-foreground hover:text-foreground',
            )}
          >
            {value === 'groups' ? <Folder size={14} /> : <TagIcon size={14} />}
            {value === 'groups' ? '分组管理' : '标签管理'}
          </button>
        ))}
      </div>

      <form className="flex gap-2" onSubmit={event => void create(event)}>
        <Input
          aria-label={tab === 'groups' ? '新分组名称' : '新标签名称'}
          placeholder={tab === 'groups' ? '新分组名称' : '新标签名称'}
          value={name}
          disabled={command.pending}
          onChange={event => setName(event.target.value)}
        />
        <Button type="submit" disabled={command.pending || !name.trim()}>
          <Plus data-icon="inline-start" />
          创建
        </Button>
      </form>

      <ErrorNotice error={validation || command.error} />

      {deleting && (
        <Alert variant="destructive" role="alert">
          <div className="flex flex-col gap-2">
            <AlertTitle>确认删除“{deleting.name}”？</AlertTitle>
            <AlertDescription>
              {impactLoading && <p>正在读取有效收藏与回收站的影响数量…</p>}
              <ErrorNotice error={impactError} retry={() => void requestDelete(deleting)} />
              {impact && (
                <p>
                  共影响 {impact.total} 条收藏（有效 {impact.active} 条，回收站 {impact.trash} 条）。
                  {tab === 'groups' ? '这些收藏将移入未分组，收藏本身不会删除。' : '仅移除这些收藏的标签关联，收藏本身不会删除。'}
                </p>
              )}
              <div className="mt-1 flex flex-wrap gap-2">
                <Button variant="outline" size="sm" disabled={command.pending || impactLoading} onClick={() => setDeleting(null)}>
                  取消
                </Button>
                <Button variant="destructive" size="sm" disabled={command.pending || !impact || impactLoading} onClick={() => void remove()}>
                  确认删除{tab === 'groups' ? '分组' : '标签'}
                </Button>
              </div>
            </AlertDescription>
          </div>
        </Alert>
      )}

      <fieldset disabled={impactLoading}>
        <div className="divide-y divide-border rounded-xl border border-border bg-card">
          {items.length ? (
            items.map(item => (
              <div className="flex items-center gap-3 px-3.5 py-2.5" key={item.id}>
                {tab === 'groups' ? (
                  <span
                    className="size-2.5 shrink-0 rounded-full"
                    style={{ backgroundColor: groupAccentColor(item.id) }}
                    aria-hidden="true"
                  />
                ) : (
                  <TagIcon size={15} className="shrink-0 text-muted-foreground" />
                )}
                {editing?.id === item.id ? (
                  <form
                    className="flex min-w-0 flex-1 items-center gap-1.5"
                    onSubmit={event => {
                      event.preventDefault();
                      void saveName();
                    }}
                  >
                    <Input
                      aria-label="新名称"
                      autoFocus
                      value={rename}
                      onChange={event => setRename(event.target.value)}
                      disabled={command.pending}
                      className="h-8 text-xs"
                    />
                    <Button variant="ghost" size="icon-sm" type="submit" aria-label="保存名称" disabled={command.pending}>
                      <Check />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      type="button"
                      aria-label="取消改名"
                      disabled={command.pending}
                      onClick={() => setEditing(null)}
                    >
                      <X />
                    </Button>
                  </form>
                ) : (
                  <>
                    <span className="min-w-0 flex-1 wrap-anywhere">
                      <span className="block text-sm font-medium text-foreground">{item.name}</span>
                      <small className="text-xs text-muted-foreground">{item.count} 条收藏</small>
                    </span>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`重命名${item.name}`}
                      disabled={command.pending}
                      onClick={() => {
                        setEditing(item);
                        setRename(item.name);
                        setDeleting(null);
                        command.clearError();
                      }}
                    >
                      <Pencil />
                    </Button>
                    <Button
                      variant="ghost"
                      size="icon-sm"
                      className="text-destructive hover:bg-destructive/10 hover:text-destructive"
                      aria-label={`删除${item.name}`}
                      disabled={command.pending}
                      onClick={() => void requestDelete(item)}
                    >
                      <Trash2 />
                    </Button>
                  </>
                )}
              </div>
            ))
          ) : (
            <p className="py-8 text-center text-xs text-muted-foreground">
              还没有{tab === 'groups' ? '分组' : '标签'}，从上方创建第一个吧。
            </p>
          )}
        </div>
      </fieldset>

      <p className="text-xs text-muted-foreground">
        {tab === 'groups'
          ? '“未分组”是系统区域，始终保留；分组顺序可在收藏管理「编辑布局」中调整。'
          : '一条收藏可以有多个标签；筛选多个标签时需同时包含全部标签。'}
      </p>

      <footer className="mt-1 flex justify-end border-t border-border pt-4">
        <Button variant="outline" onClick={close} disabled={command.pending}>完成</Button>
      </footer>
    </Modal>
  );
}
