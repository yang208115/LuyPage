import { bookmarkInputSchema, type Bookmark, type Session } from '@luypage/contracts';

type Draft = Pick<Bookmark, 'url' | 'title'>;
const codePattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

export function pairingKey(session: Session) {
  return `luypage.bookmarklet.v1:${session.user.id}:${session.spiffeId ?? ''}`;
}

export function pairedCode(key: string) {
  try {
    const code = localStorage.getItem(key);
    return code && codePattern.test(code) ? code : null;
  } catch {
    return null;
  }
}

// The pairing code is only sent to the exact LuyPage window, never in a URL or API request.
export function bookmarkletScript(origin: string, code: string) {
  if (!codePattern.test(code) || !/^https?:\/\//.test(origin) || new URL(origin).origin !== origin) {
    throw new Error('无效的书签配置');
  }
  return [
    "javascript:(()=>{",
    "if(!/^https?:$/.test(location.protocol))return alert('仅支持 HTTP 或 HTTPS 网页');",
    `const o='${origin}',pair='${code}',w=window.open(o+'/bookmarks/add#'+new URLSearchParams({quick:1,url:location.href,title:Array.from(document.title.trim()).slice(0,200).join('')}),'_blank');`,
    "if(!w)return alert('请允许弹窗后重试');",
    "function stop(){removeEventListener('message',ready)}",
    "function ready(e){if(e.source===w&&e.origin===o&&e.data==='luypage:ready'){",
    "stop();w.postMessage({pair},o)}}",
    "addEventListener('message',ready);setTimeout(stop,30000)})()",
  ].join('');
}

function receiveCode(source: Window, origin: string): Promise<string | null> {
  return new Promise(resolve => {
    function finish(code: string | null) {
      clearTimeout(timer);
      window.removeEventListener('message', receive);
      resolve(code);
    }
    function receive(event: MessageEvent) {
      if (event.source !== source || event.origin !== origin) return;
      const code = event.data?.pair;
      if (typeof code === 'string' && codePattern.test(code)) finish(code);
    }
    const timer = window.setTimeout(() => finish(null), 2000);
    window.addEventListener('message', receive);
    try {
      source.postMessage('luypage:ready', origin);
    } catch {
      finish(null);
    }
  });
}

export interface QuickAddRequest {
  draft: Draft;
  pairing: Promise<string | null>;
}

// Consume the fragment before session checks. A URL alone can only prefill a draft.
export function readBookmarklet(): QuickAddRequest | { draft: Draft; pairing: null } | null {
  if (location.pathname !== '/bookmarks/add') return null;
  const params = new URLSearchParams(location.hash.slice(1));
  history.replaceState(null, '', '/bookmarks');
  const source: Window | null = window.opener;
  window.opener = null;
  const draft = {
    url: params.get('url') ?? '',
    title: Array.from((params.get('title') ?? '').trim()).slice(0, 200).join(''),
  };
  if (source && window.top === window && params.get('quick') === '1'
    && /^https?:\/\//i.test(draft.url) && bookmarkInputSchema.safeParse(draft).success) {
    return { draft, pairing: receiveCode(source, new URL(draft.url).origin) };
  }
  return { draft, pairing: null };
}
