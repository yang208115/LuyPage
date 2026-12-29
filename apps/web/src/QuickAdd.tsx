import { useEffect, useRef, useState } from 'react';
import { BookmarkCheck, BookmarkPlus, LoaderCircle } from 'lucide-react';
import { ApiError, useCommand } from './api';
import { pairedCode, pairingKey, type QuickAddRequest } from './bookmarklet';
import { SessionNotice, useSession } from './session';
import { ErrorNotice } from './ui';
import { Button, buttonVariants } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

export function QuickAdd({ draft, pairing }: QuickAddRequest) {
  const { session, send } = useSession();
  const key = pairingKey(session);
  const command = useCommand(send);
  const [candidate, setCandidate] = useState<string | null>();
  const [saved, setSaved] = useState(false);
  const [storageError, setStorageError] = useState(false);
  const started = useRef(false);

  async function save() {
    try {
      await command.execute('/api/bookmarks/quick-add', 'POST', draft);
      setSaved(true);
    } catch {
      // useCommand keeps the operation ID for retries after a lost response.
    }
  }

  useEffect(() => {
    let active = true;
    void pairing.then(value => {
      if (!active || started.current) return;
      started.current = true;
      const current = pairedCode(key);
      setCandidate(current ? null : value);
      if (value && value === current) void save();
    });
    return () => { active = false; };
  }, [pairing, key]);

  function pairAndSave() {
    if (!candidate) return;
    if (pairedCode(key)) {
      setCandidate(null);
      return;
    }
    try {
      localStorage.setItem(key, candidate);
    } catch {
      setStorageError(true);
    }
    void save();
  }

  const errorCode = command.error instanceof ApiError ? command.error.code : '';
  const duplicate = errorCode === 'DUPLICATE_URL';
  const trashed = errorCode === 'URL_IN_TRASH';
  const done = saved || duplicate || trashed;
  const busy = candidate === undefined || command.pending;
  const autoClose = (saved || duplicate) && !storageError;
  const heading = saved ? '收藏成功' : duplicate ? '已收藏此网址' : trashed ? '此网址已在回收站'
    : command.error ? '收藏失败' : busy ? '正在处理收藏…' : '确认收藏';
  const Icon = busy ? LoaderCircle : done ? BookmarkCheck : BookmarkPlus;
  useEffect(() => { document.title = `${heading} · LuyPage`; }, [heading]);
  useEffect(() => {
    if (!autoClose) return;
    const timer = window.setTimeout(() => window.close(), 3000);
    return () => window.clearTimeout(timer);
  }, [autoClose]);

  return (
    <main className="flex min-h-dvh items-center justify-center bg-background p-4">
      <Card className="flex w-full min-w-0 max-w-md flex-col gap-4 p-6 shadow-lg">
        <div className="flex items-center gap-3">
          <span className="rounded-xl bg-primary/10 p-3 text-primary"><Icon className={busy ? 'spin' : ''} /></span>
          <div>
            <p className="text-xs text-muted-foreground">LuyPage · 快速收藏</p>
            <h1 role="status" className="text-xl font-semibold">{heading}</h1>
          </div>
        </div>
        <div className="max-h-48 overflow-auto rounded-xl bg-muted/50 p-3 wrap-anywhere">
          <p className="font-medium" dir="auto">{draft.title || new URL(draft.url).hostname}</p>
          <p className="mt-1 text-xs text-muted-foreground" dir="ltr">{draft.url}</p>
        </div>
        <SessionNotice />
        {storageError && <p role="alert">浏览器禁止存储配对码，下次仍需确认。</p>}
        {!done && <ErrorNotice error={command.error} />}
        {!busy && !done && !command.error && (
          <p className="text-sm text-muted-foreground">
            {candidate
              ? `仅当你刚点击自己的书签，且配对码末尾为 ${candidate.slice(-8)} 时，才启用一键收藏。以后会直接保存完整网址和标题。`
              : '无法验证书签配对，请检查网址后保存。'}
          </p>
        )}
        {autoClose && <p className="text-xs text-muted-foreground">此窗口将在 3 秒后自动关闭。</p>}
        <div className="flex flex-wrap justify-end gap-2">
          <Button variant="outline" onClick={() => window.close()} disabled={busy}>关闭</Button>
          {done ? (
            <a className={buttonVariants()} href={trashed ? '/bookmarks/trash' : '/bookmarks'}>
              {trashed ? '前往回收站恢复' : '查看收藏'}
            </a>
          ) : !busy && (
            <>
              <Button variant="outline" onClick={() => void save()}>{command.error ? '重试' : '仅保存这次'}</Button>
              {candidate && !command.error && (
                <Button onClick={pairAndSave}>配对并收藏</Button>
              )}
            </>
          )}
        </div>
      </Card>
    </main>
  );
}
