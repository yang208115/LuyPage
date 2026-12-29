import { useRef, useState } from 'react';
import { ArrowDownToLine, ArrowUpFromLine } from 'lucide-react';
import { bookmarksHtml, MAX_TRANSFER_BYTES, type ImportResult, type TransferDocument } from '@luypage/contracts';
import { useSession } from './session';
import { useCommand } from './api';
import { useWorkspace } from './data';
import { ErrorNotice, useBeforeUnload } from './ui';
import { downloadFile, readImportFile, type ImportPreview } from './transfers';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { NativeSelect } from '@/components/ui/native-select';

export function TransferSettings({ onBusy }: { onBusy: (busy: boolean) => void }) {
  const { send, session } = useSession();
  const { refresh } = useWorkspace(false, false);
  const command = useCommand(send);
  const fileInput = useRef<HTMLInputElement>(null);
  const [preview, setPreview] = useState<ImportPreview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<Error | null>(null);
  const [message, setMessage] = useState('');
  const [format, setFormat] = useState<'json' | 'html'>('json');
  useBeforeUnload(busy);

  function working(value: boolean) {
    setBusy(value);
    onBusy(value);
  }

  async function choose(file: File) {
    working(true);
    setError(null);
    setMessage('');
    setPreview(null);
    command.clearError();
    try {
      setPreview(await readImportFile(file));
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error('无法读取文件。'));
    } finally {
      working(false);
    }
  }

  const canSeed = (session.authMode === 'mtls' || session.authMode === 'local') && !!preview?.icons.length;

  async function confirmImport(iconsOnly = false) {
    if (!preview || busy) return;
    working(true);
    setError(null);
    try {
      let summary = '';
      if (!iconsOnly) {
        const result = await command.execute<ImportResult>('/api/imports', 'POST', { document: preview.document });
        summary = `导入完成，新增 ${result.imported} 条，跳过 ${result.skipped} 条重复链接${preview.ignored ? `及 ${preview.ignored} 条非 HTTP / HTTPS 书签` : ''}。`;
      }
      setMessage(summary);
      if (canSeed) {
        try {
          const { added } = await send<{ added: number }>('/api/icon-cache/seed', {
            method: 'POST', body: JSON.stringify(preview.icons),
          });
          setMessage(`${summary}已为 ${added} 个域名补充图标。`);
        } catch (cause) {
          setError(cause instanceof Error ? cause : new Error('图标缓存写入失败。'));
          if (!iconsOnly) await refresh();
          return;
        }
      }
      setPreview(null);
      if (!iconsOnly) await refresh();
    } catch {
      /* Preserve the preview and command ID for retry after a lost response. */
    } finally {
      working(false);
    }
  }

  async function exportFile() {
    if (busy) return;
    working(true);
    setError(null);
    setMessage('');
    command.clearError();
    try {
      const document = await send<TransferDocument>('/api/exports');
      const content = format === 'json' ? JSON.stringify(document) : bookmarksHtml(document);
      if (new TextEncoder().encode(content).length > MAX_TRANSFER_BYTES) {
        throw new Error('文件超过 10 MiB，请尝试 JSON 格式。');
      }
      downloadFile(
        content,
        `luypage-bookmarks-${new Date().toISOString().slice(0, 10)}.${format}`,
        format === 'json' ? 'application/json;charset=utf-8' : 'text/html;charset=utf-8',
      );
      setMessage(`已生成 ${document.bookmarks.length} 条收藏的 ${format.toUpperCase()} 文件。`);
    } catch (cause) {
      setError(cause instanceof Error ? cause : new Error('导出失败，请重试。'));
    } finally {
      working(false);
    }
  }

  return (
    <Card className="flex flex-col gap-3 p-4 shadow-none">
      <h3 className="text-sm font-semibold text-foreground">数据迁移</h3>
      <p className="text-xs leading-relaxed text-muted-foreground">
        导入浏览器书签 HTML 或 LuyPage JSON。单次最多 5000 条、10 MiB；导出全部有效收藏，不含回收站与页面布局。
      </p>
      <input
        ref={fileInput}
        type="file"
        accept=".html,.htm,.json,text/html,application/json"
        aria-label="选择书签文件"
        hidden
        disabled={busy}
        onChange={event => {
          const file = event.target.files?.[0];
          event.target.value = '';
          if (file) void choose(file);
        }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="outline" disabled={busy} onClick={() => fileInput.current?.click()}>
          <ArrowUpFromLine data-icon="inline-start" />
          导入书签
        </Button>
        <NativeSelect
          aria-label="导出格式"
          value={format}
          disabled={busy}
          className="w-24"
          onChange={event => setFormat(event.target.value as 'json' | 'html')}
        >
          <option value="json">JSON</option>
          <option value="html">HTML</option>
        </NativeSelect>
        <Button variant="outline" disabled={busy} onClick={() => void exportFile()}>
          <ArrowDownToLine data-icon="inline-start" />
          导出收藏
        </Button>
      </div>
      {preview && (
        <div className="flex flex-col gap-2 rounded-xl border border-border bg-muted/40 p-3.5 text-xs wrap-anywhere">
          <strong className="text-sm font-semibold text-foreground">{preview.filename}</strong>
          <p className="text-muted-foreground">
            待导入 {preview.document.bookmarks.length} 条收藏、{preview.document.groups.length} 个分组、{preview.document.tags.length} 个标签。
            {preview.ignored > 0 && `忽略 ${preview.ignored} 条非 HTTP / HTTPS 书签。`}
          </p>
          <p className="text-muted-foreground">
            同名分组和标签将合并；已有链接（含回收站）将跳过，保留原有内容。嵌套文件夹按路径合并为分组。
          </p>
          {canSeed && (
            <p className="text-muted-foreground">
              检测到 {preview.icons.length} 个域名的内嵌图标。导入时会补充缺失的图标，也可仅为已有收藏补图。开启「自动获取网站图标」后显示。
            </p>
          )}
          <ul className="max-h-28 list-disc overflow-auto pl-5 text-muted-foreground">
            {preview.document.bookmarks.slice(0, 5).map((item, index) => (
              <li key={index}>{item.title || item.url}</li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" disabled={busy || !preview.document.bookmarks.length} onClick={() => void confirmImport()}>
              确认导入
            </Button>
            {canSeed && (
              <Button size="sm" variant="outline" disabled={busy} onClick={() => void confirmImport(true)}>
                仅补充图标
              </Button>
            )}
            <Button
              variant="outline"
              size="sm"
              disabled={busy}
              onClick={() => {
                setPreview(null);
                command.clearError();
              }}
            >
              取消导入
            </Button>
          </div>
        </div>
      )}
      {(busy || message) && (
        <p className="text-xs font-medium text-primary" role="status">
          {busy ? '正在处理，请稍候…' : message}
        </p>
      )}
      <ErrorNotice error={error || command.error} />
    </Card>
  );
}
