import { useState } from 'react';
import { Check, FolderInput, Tags, Trash2 } from 'lucide-react';
import { batchInputSchema, type BatchAction, type BatchResult, type Bookmark, type Group, type Tag } from '@luypage/contracts';
import { useCommand } from './api';
import { useSession } from './session';
import { ErrorNotice, Modal } from './ui';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { NativeSelect } from '@/components/ui/native-select';
import { cn } from '@/lib/utils';

export function BatchEditor({
  selected,
  latest,
  groups,
  tags,
  trash,
  onRefresh,
  onSelection,
  onClose,
}: {
  selected: Bookmark[];
  latest: Bookmark[];
  groups: Group[];
  tags: Tag[];
  trash: boolean;
  onRefresh: () => void;
  onSelection: (ids: string[]) => void;
  onClose: () => void;
}) {
  const { send } = useSession();
  const command = useCommand(send);
  const [items, setItems] = useState(selected);
  const [action, setAction] = useState<BatchAction>(trash ? 'restore' : 'move');
  const [groupId, setGroupId] = useState('');
  const [tagIds, setTagIds] = useState<string[]>([]);
  const [result, setResult] = useState<BatchResult | null>(null);
  const [validation, setValidation] = useState<Error | null>(null);
  const [confirmed, setConfirmed] = useState(false);

  async function apply() {
    const input = {
      action,
      items: items.map(({ id, version }) => ({ id, version })),
      ...(action === 'move' ? { groupId: groupId || null } : {}),
      ...(['addTags', 'removeTags'].includes(action) ? { tagIds } : {}),
    };
    const parsed = batchInputSchema.safeParse({ ...input, operationId: crypto.randomUUID() });
    if (!parsed.success) {
      setValidation(new Error(parsed.error.issues.map(issue => issue.message).join('；')));
      return;
    }
    setValidation(null);
    try {
      const outcome = await command.execute<BatchResult>('/api/bookmarks/batch', 'POST', input);
      setResult(outcome);
      const failed = new Set(outcome.items.filter(item => !item.success).map(item => item.id));
      setItems(current => current.filter(item => failed.has(item.id)));
      onSelection([...failed]);
      onRefresh();
      setConfirmed(false);
    } catch {
      /* Preserve selected versions and operation ID when the outcome is unknown. */
    }
  }

  return (
    <Modal
      title="批量整理"
      subtitle={`本次仅处理明确选择的 ${selected.length} 条收藏，不包含尚未加载的结果。`}
      onClose={() => {
        if (!command.pending) onClose();
      }}
    >
      <fieldset disabled={command.pending || items.length === 0}>
        <FieldGroup>
          <Field>
            <FieldLabel>操作</FieldLabel>
            <NativeSelect
              aria-label="操作"
              value={action}
              onChange={event => {
                setAction(event.target.value as BatchAction);
                setConfirmed(false);
                setResult(null);
                command.clearError();
              }}
            >
              {trash ? (
                <>
                  <option value="restore">恢复所选收藏</option>
                  <option value="delete">永久删除所选收藏</option>
                </>
              ) : (
                <>
                  <option value="move">移动到分组</option>
                  <option value="addTags">添加指定标签</option>
                  <option value="removeTags">移除指定标签</option>
                  <option value="trash">移入回收站</option>
                </>
              )}
            </NativeSelect>
          </Field>

          {action === 'move' && (
            <Field>
              <FieldLabel>
                <FolderInput size={14} />
                目标分组
              </FieldLabel>
              <NativeSelect aria-label="目标分组" value={groupId} onChange={event => setGroupId(event.target.value)}>
                <option value="">未分组</option>
                {groups.map(group => (
                  <option key={group.id} value={group.id}>{group.name}</option>
                ))}
              </NativeSelect>
            </Field>
          )}

          {['addTags', 'removeTags'].includes(action) && (
            <Field>
              <FieldLabel>
                <Tags size={14} />
                选择标签
              </FieldLabel>
              <div className="flex flex-wrap gap-1.5">
                {tags.map(tag => {
                  const chosen = tagIds.includes(tag.id);
                  return (
                    <button
                      type="button"
                      key={tag.id}
                      aria-pressed={chosen}
                      onClick={() =>
                        setTagIds(current => (chosen ? current.filter(id => id !== tag.id) : [...current, tag.id]))
                      }
                      className={cn(
                        'inline-flex items-center gap-1 rounded-md border px-2.5 py-1 text-xs transition-colors',
                        chosen
                          ? 'border-primary/40 bg-primary/10 font-medium text-primary'
                          : 'border-border bg-background text-muted-foreground hover:bg-accent',
                      )}
                    >
                      {chosen && <Check size={12} />}
                      {tag.name}
                    </button>
                  );
                })}
              </div>
              <FieldDescription>仅{action === 'addTags' ? '添加' : '移除'}选中标签，其他标签保持不变。</FieldDescription>
            </Field>
          )}

          {action === 'delete' && (
            <Alert variant="destructive">
              <Trash2 />
              <div className="flex flex-col gap-2">
                <AlertTitle>永久删除 {items.length} 条收藏</AlertTitle>
                <AlertDescription>
                  <p>这些收藏及其信息将无法恢复。</p>
                  <label className="mt-1 flex cursor-pointer items-center gap-2 text-xs font-medium text-foreground">
                    <input
                      type="checkbox"
                      className="size-4 accent-destructive"
                      checked={confirmed}
                      onChange={event => setConfirmed(event.target.checked)}
                    />
                    <span>我确认永久删除这 {items.length} 条收藏</span>
                  </label>
                </AlertDescription>
              </div>
            </Alert>
          )}
        </FieldGroup>
      </fieldset>

      <ErrorNotice error={validation || command.error} />

      {result && (
        <Alert variant={result.failed ? 'warning' : 'success'} role="status">
          <div className="flex flex-col gap-1.5">
            <AlertTitle>本次成功 {result.succeeded} 条，失败 {result.failed} 条</AlertTitle>
            {result.failed > 0 && (
              <AlertDescription>
                <p>失败条目仍选中，可检查原因后重试。</p>
                <ul className="list-disc pl-4">
                  {result.items
                    .filter(item => !item.success)
                    .map(item => (
                      <li key={item.id}>
                        {selected.find(bookmark => bookmark.id === item.id)?.title ?? '收藏'}：{item.message || item.code || '未完成'}
                      </li>
                    ))}
                </ul>
                <div className="pt-1">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      if (window.confirm('使用最新读取的版本重新确认失败项？请先检查其他设备的修改。')) {
                        setItems(current => current.map(item => latest.find(bookmark => bookmark.id === item.id) ?? item));
                      }
                    }}
                  >
                    使用最新版本重新确认
                  </Button>
                </div>
              </AlertDescription>
            )}
          </div>
        </Alert>
      )}

      <footer className="mt-2 flex flex-wrap items-center justify-end gap-2 border-t border-border pt-4">
        <Button variant="outline" disabled={command.pending} onClick={onClose}>
          {items.length ? '关闭' : '完成'}
        </Button>
        {items.length > 0 && (
          <Button
            variant={action === 'delete' ? 'destructive' : 'default'}
            disabled={command.pending || (action === 'delete' && !confirmed)}
            onClick={() => void apply()}
          >
            {command.pending ? '正在处理…' : result?.failed ? `重试 ${items.length} 条失败项` : `确认处理 ${items.length} 条`}
          </Button>
        )}
      </footer>
    </Modal>
  );
}
