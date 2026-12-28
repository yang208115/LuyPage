import { useRef, useState } from 'react';
import { ApiError } from '@/api';
import { safeWebsite } from '@/ui';

export interface DirectUpstreamOptions {
  method?: string;
  body?: unknown;
  headers?: Record<string, string>;
}

/**
 * Executes a privileged L3 operation directly from the user's browser to the target
 * origin (e.g. https://ca.int.lyuy.top or https://ops.int.lyuy.top) using `credentials: 'include'`
 * so the browser presents its own hardware/OS LuyCA mTLS client certificate (`admin` or `personal`).
 *
 * No `operationId` wrapper key is injected, preserving exact upstream Zod/Go contract compatibility,
 * and no high-privilege private key ever touches the LuyPage BFF server.
 */
export async function directUpstreamRequest<T>(
  baseBrowserUrl: string,
  path: string,
  options: DirectUpstreamOptions = {},
): Promise<T> {
  const safeBase = safeWebsite(baseBrowserUrl)?.replace(/\/+$/, '');
  if (!safeBase) {
    throw new ApiError('上游控制台地址无效，请先在连接器设置中配置有效的 HTTPS 地址。', 'INVALID_UPSTREAM_URL', 422);
  }

  const targetUrl = `${safeBase}${path.startsWith('/') ? path : `/${path}`}`;
  let response: Response;
  try {
    response = await fetch(targetUrl, {
      method: options.method ?? 'POST',
      mode: 'cors',
      credentials: 'include',
      cache: 'no-store',
      redirect: 'manual',
      headers: {
        Accept: 'application/json',
        ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
        ...options.headers,
      },
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') throw err;
    throw new ApiError(
      `浏览器直连 ${safeBase} 未完成：请确认当前浏览器已安装个人/管理员 mTLS 证书、服务端已配置 LUYPAGE_DIRECT_CONNECT_ORIGINS 且上游已放行当前工作台 Origin CORS，或点击右上角进入原生控制台操作。`,
      'DIRECT_MTLS_NETWORK_ERROR',
      0,
    );
  }

  if (response.type === 'opaqueredirect' || response.redirected) {
    throw new ApiError('上游拒绝直连或发生了跨域重定向，请前往原生控制台完成认证。', 'DIRECT_REDIRECT_BLOCKED', 403);
  }

  const text = await response.text();
  let parsed: unknown = {};
  if (text) {
    try {
      parsed = JSON.parse(text);
    } catch {
      if (!response.ok) {
        throw new ApiError(`上游返回错误 (HTTP ${response.status})：${text.slice(0, 160)}`, 'UPSTREAM_ERROR', response.status);
      }
      throw new ApiError('上游返回了非 JSON 响应。', 'INVALID_UPSTREAM_JSON', response.status);
    }
  }

  if (!response.ok) {
    const rec = (parsed && typeof parsed === 'object' ? parsed : {}) as {
      message?: string;
      error?: string | { message?: string; code?: string };
    };
    const msg =
      rec.message ??
      (typeof rec.error === 'string' ? rec.error : rec.error?.message) ??
      `上游请求未通过 (HTTP ${response.status})`;
    const code =
      (typeof rec.error === 'object' && rec.error?.code) || 'DIRECT_UPSTREAM_REJECTED';
    throw new ApiError(msg, code, response.status);
  }

  return parsed as T;
}

export function useDirectUpstreamAction() {
  const inFlight = useRef(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<Error | null>(null);

  async function execute<T>(
    baseBrowserUrl: string,
    path: string,
    options: DirectUpstreamOptions = {},
  ): Promise<T> {
    if (inFlight.current) {
      throw new ApiError('操作正在进行，请稍候。', 'BUSY');
    }
    inFlight.current = true;
    setPending(true);
    setError(null);
    try {
      return await directUpstreamRequest<T>(baseBrowserUrl, path, options);
    } catch (cause) {
      const failure = cause instanceof Error ? cause : new Error('直连操作未完成。');
      setError(failure);
      throw failure;
    } finally {
      inFlight.current = false;
      setPending(false);
    }
  }

  return {
    execute,
    pending,
    error,
    clearError: () => setError(null),
  };
}
