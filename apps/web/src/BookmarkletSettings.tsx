import { useState } from 'react';
import { BookmarkPlus } from 'lucide-react';
import { bookmarkletScript, pairedCode, pairingKey } from './bookmarklet';
import { useSession } from './session';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

export function BookmarkletSettings() {
  const { session } = useSession();
  const key = pairingKey(session);
  const [code, setCode] = useState(() => pairedCode(key));
  const [notice, setNotice] = useState('');
  const [manualCopy, setManualCopy] = useState('');

  async function copy() {
    const current = pairedCode(key) ?? crypto.randomUUID();
    try {
      localStorage.setItem(key, current);
      setCode(current);
    } catch {
      setNotice('请允许本站存储配对码后重试。');
      return;
    }
    const script = bookmarkletScript(location.origin, current);
    try {
      await navigator.clipboard.writeText(script);
      setManualCopy('');
      setNotice('已复制，请粘贴到浏览器书签的网址栏。');
    } catch {
      setManualCopy(script);
      setNotice('浏览器未允许复制，请手动复制下面的整行代码。');
    }
  }

  function revoke() {
    try {
      localStorage.removeItem(key);
      setCode(null);
      setManualCopy('');
      setNotice('已解除配对，旧书签需重新确认才能收藏。');
    } catch {
      setNotice('无法解除配对，请检查本站的存储权限。');
    }
  }

  return (
    <Card className="flex flex-col gap-3 p-5 shadow-none">
      <h2 className="flex items-center gap-2 text-base font-semibold">
        <BookmarkPlus size={17} className="text-primary" />浏览器快速收藏
      </h2>
      <p className="text-xs leading-relaxed text-muted-foreground">
        新建浏览器书签，把脚本粘贴到网址栏。点击书签会保存当前网页的标题和完整网址，包括查询参数及锚点。请勿分享脚本或用于敏感页面。
      </p>
      <div className="flex flex-wrap gap-2">
        <Button size="sm" onClick={() => void copy()}>{code ? '复制书签脚本' : '配对并复制书签脚本'}</Button>
        {code && <Button size="sm" variant="outline" onClick={revoke}>解除配对</Button>}
      </div>
      {notice && <p role="status" className="text-xs text-muted-foreground">{notice}</p>}
      {manualCopy && <textarea className="rounded-lg border p-2 text-xs" aria-label="书签脚本" readOnly onFocus={event => event.target.select()} value={manualCopy} />}
    </Card>
  );
}
