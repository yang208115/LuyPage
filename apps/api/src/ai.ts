import type { Hono } from 'hono';
import { z } from 'zod';
import {
  AppError,
  aiOrganizeApplyInputSchema,
  aiOrganizePlanInputSchema,
  aiSettingsInputSchema,
  aiTestInputSchema,
  assertSafeAiBaseUrl,
  resolveChatCompletionsUrl,
  type AiOrganizePlan,
  type AiTestResult,
} from '@luypage/contracts';
import {
  buildAiOrganizeMessages,
  extractJsonObject,
  reconcileAiOrganizePlan,
  type AiChatMessage,
} from '@luypage/domain';
import {
  applyAiOrganization,
  deleteAiSettings,
  getAiCredentials,
  getAiSettings,
  loadAiOrganizeContext,
  saveAiSettings,
} from '@luypage/persistence';
import type { AppEnv } from './context';
import { assertAdminForPrivilegedConfig, resolveOptionalMasterKeys } from './integrations';

const contentPartSchema = z.object({
  type: z.string().optional(),
  text: z.string().optional(),
});

const chatCompletionResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z
          .object({
            content: z.union([z.string(), z.array(contentPartSchema)]).nullable().optional(),
          })
          .optional(),
      }),
    )
    .min(1),
});

function extractAssistantText(payload: z.infer<typeof chatCompletionResponseSchema>): string {
  const content = payload.choices[0]?.message?.content;
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map(part => (typeof part.text === 'string' ? part.text : ''))
      .join('');
  }
  return '';
}

async function readBoundedBody(response: Response, maxBytes: number): Promise<Uint8Array> {
  if (!response.body) throw new Error('AI_EMPTY_BODY');
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      length += value.byteLength;
      if (length > maxBytes) {
        await reader.cancel();
        throw new Error('AI_RESPONSE_TOO_LARGE');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

interface CallOpenAiOptions {
  baseUrl: string;
  apiKey: string;
  model: string;
  messages: AiChatMessage[];
  temperature?: number;
  maxTokens?: number;
  jsonMode?: boolean;
  timeoutMs: number;
  maxBytes: number;
}

async function postChatCompletion(
  url: URL,
  apiKey: string,
  body: Record<string, unknown>,
  timeoutMs: number,
  maxBytes: number,
): Promise<{ status: number; text: string }> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let stage = 'fetch';
  let upstreamStatus: number | undefined;
  try {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      Accept: 'application/json',
    };
    if (apiKey) headers.Authorization = `Bearer ${apiKey}`;

    const response = await fetch(url, {
      method: 'POST',
      signal: controller.signal,
      redirect: 'manual',
      headers,
      body: JSON.stringify(body),
    });
    upstreamStatus = response.status;

    if (response.status >= 300 && response.status < 400) {
      throw new AppError('AI_UPSTREAM_UNAVAILABLE', 'AI 接口发生重定向，请检查填写的接口地址。', 502);
    }
    if (response.status === 401 || response.status === 403) {
      throw new AppError('AI_AUTH_FAILED', 'AI 接口认证失败，请检查 API Key 是否正确。', 502);
    }
    if (response.status === 404) {
      throw new AppError('AI_ENDPOINT_ERROR', 'AI 接口地址或模型路径不存在，请检查 Base URL。', 502);
    }
    if (response.status === 429) {
      throw new AppError('AI_RATE_LIMITED', 'AI 接口请求过于频繁或额度不足，请稍后重试。', 503);
    }
    if (response.status === 400) {
      return { status: 400, text: '' };
    }
    if (!response.ok) {
      throw new AppError('AI_UPSTREAM_UNAVAILABLE', `AI 服务返回异常状态（${response.status}），请稍后重试。`, 503);
    }

    stage = 'body';
    const bytes = await readBoundedBody(response, maxBytes);
    stage = 'parse';
    const parsed = chatCompletionResponseSchema.parse(JSON.parse(new TextDecoder().decode(bytes)));
    const text = extractAssistantText(parsed);
    if (!text.trim()) {
      throw new AppError('AI_INVALID_RESPONSE', 'AI 返回了空内容，请重试或更换模型。', 502);
    }
    return { status: response.status, text };
  } catch (cause) {
    if (cause instanceof AppError) throw cause;
    console.warn(
      JSON.stringify({
        event: 'ai_upstream_error',
        stage,
        upstreamStatus,
        type: cause instanceof Error ? cause.name : 'unknown',
      }),
    );
    if (cause instanceof Error && cause.name === 'AbortError') {
      throw new AppError('AI_TIMEOUT', 'AI 服务响应超时，请减少单次数量或稍后重试。', 504);
    }
    if (cause instanceof z.ZodError || cause instanceof SyntaxError) {
      throw new AppError('AI_INVALID_RESPONSE', 'AI 接口响应格式不兼容 OpenAI 协议。', 502);
    }
    throw new AppError('AI_UPSTREAM_UNAVAILABLE', '无法连接到 AI 服务，请检查接口地址和网络状态。', 503);
  } finally {
    clearTimeout(timeout);
    controller.abort();
  }
}

async function callOpenAiChat(options: CallOpenAiOptions): Promise<string> {
  const url = resolveChatCompletionsUrl(options.baseUrl);
  const baseBody: Record<string, unknown> = {
    model: options.model,
    messages: options.messages,
    ...(options.temperature !== undefined ? { temperature: options.temperature } : {}),
    ...(options.maxTokens !== undefined ? { max_tokens: options.maxTokens } : {}),
  };

  if (options.jsonMode) {
    const first = await postChatCompletion(
      url,
      options.apiKey,
      { ...baseBody, response_format: { type: 'json_object' } },
      options.timeoutMs,
      options.maxBytes,
    );
    if (first.status !== 400) return first.text;
  }

  const fallback = await postChatCompletion(url, options.apiKey, baseBody, options.timeoutMs, options.maxBytes);
  if (fallback.status === 400) {
    throw new AppError('AI_BAD_REQUEST', 'AI 接口拒绝了请求参数，请检查模型名称是否正确。', 422);
  }
  return fallback.text;
}

function isLoopbackUrl(url: URL): boolean {
  const host = url.hostname.toLowerCase();
  return host === 'localhost' || host.endsWith('.localhost') || host === '[::1]' || /^127(?:\.[0-9]{1,3}){3}$/.test(host);
}

export function registerAiRoutes(app: Hono<AppEnv>): void {
  app.get('/api/ai/settings', async c => {
    const { masterKey, previousMasterKey } = resolveOptionalMasterKeys(c);
    return c.json(await getAiSettings(c.env.DB, c.get('ownerId'), masterKey, previousMasterKey));
  });

  app.put('/api/ai/settings', async c => {
    assertAdminForPrivilegedConfig(c);
    const input = aiSettingsInputSchema.parse(await c.req.json());
    const { masterKey, previousMasterKey } = resolveOptionalMasterKeys(c);
    return c.json(
      await saveAiSettings(
        c.env.DB,
        c.get('ownerId'),
        input,
        c.get('isLocal'),
        masterKey,
        previousMasterKey,
      ),
    );
  });

  app.delete('/api/ai/settings', async c => {
    assertAdminForPrivilegedConfig(c);
    await deleteAiSettings(c.env.DB, c.get('ownerId'));
    return c.json({ cleared: true });
  });

  app.post('/api/ai/test', async c => {
    assertAdminForPrivilegedConfig(c);
    const input = aiTestInputSchema.parse(await c.req.json());
    const { masterKey, previousMasterKey } = resolveOptionalMasterKeys(c);
    const saved = await getAiCredentials(c.env.DB, c.get('ownerId'), masterKey, previousMasterKey);
    const baseUrl = input.baseUrl || saved?.baseUrl || '';
    const model = input.model || saved?.model || '';

    if (!baseUrl) throw new AppError('VALIDATION_ERROR', '请填写接口地址 (Base URL)。', 422);
    if (!model) throw new AppError('VALIDATION_ERROR', '请填写模型名称。', 422);

    const parsedUrl = assertSafeAiBaseUrl(baseUrl, c.get('isLocal'));

    // Cross-origin credential isolation: never transmit saved.apiKey to a different origin or downgraded HTTP URL!
    let canReuseSavedKey = false;
    if (saved?.baseUrl && saved.apiKey) {
      try {
        const savedUrl = new URL(saved.baseUrl);
        const tlsDowngraded = savedUrl.protocol === 'https:' && parsedUrl.protocol === 'http:';
        canReuseSavedKey = savedUrl.origin === parsedUrl.origin && !tlsDowngraded;
      } catch {
        canReuseSavedKey = false;
      }
    }

    const apiKey = input.apiKey || (canReuseSavedKey ? (saved?.apiKey ?? '') : '');
    if (!apiKey && !(c.get('isLocal') && isLoopbackUrl(parsedUrl))) {
      throw new AppError(
        'VALIDATION_ERROR',
        input.baseUrl && saved?.apiKey && !canReuseSavedKey
          ? '测试地址 (Origin) 与已保存配置不一致，请显式填写该测试站点的 API Key。'
          : '请填写 API Key。',
        422,
      );
    }

    const startedAt = Date.now();
    await callOpenAiChat({
      baseUrl,
      apiKey,
      model,
      messages: [{ role: 'user', content: 'Reply with OK' }],
      maxTokens: 16,
      temperature: 0,
      timeoutMs: 15_000,
      maxBytes: 64 * 1024,
    });

    return c.json({
      ok: true,
      model,
      latencyMs: Math.max(1, Date.now() - startedAt),
    } satisfies AiTestResult);
  });

  app.post('/api/ai/organize/plan', async c => {
    const input = aiOrganizePlanInputSchema.parse(await c.req.json());
    const { masterKey, previousMasterKey } = resolveOptionalMasterKeys(c);
    const credentials = await getAiCredentials(
      c.env.DB,
      c.get('ownerId'),
      masterKey,
      previousMasterKey,
    );
    if (!credentials) {
      throw new AppError('AI_NOT_CONFIGURED', '尚未配置 AI 模型，请先在设置中填写接口信息。', 422);
    }
    assertSafeAiBaseUrl(credentials.baseUrl, c.get('isLocal'));

    const context = await loadAiOrganizeContext(c.env.DB, c.get('ownerId'), input);
    if (context.bookmarks.length === 0) {
      return c.json({
        summary: '当前范围内没有可整理的收藏。',
        totalInScope: context.totalInScope,
        analyzedCount: 0,
        unchangedCount: 0,
        newGroups: [],
        newTags: [],
        items: [],
      } satisfies AiOrganizePlan);
    }

    const messages = buildAiOrganizeMessages(context, input);
    const rawText = await callOpenAiChat({
      baseUrl: credentials.baseUrl,
      apiKey: credentials.apiKey,
      model: credentials.model,
      messages,
      temperature: 0.2,
      jsonMode: true,
      timeoutMs: 180_000,
      maxBytes: 512 * 1024,
    });

    const parsedJson = extractJsonObject(rawText);
    const plan = reconcileAiOrganizePlan(parsedJson, context, input);
    return c.json(plan);
  });

  app.post('/api/ai/organize/apply', async c => {
    const input = aiOrganizeApplyInputSchema.parse(await c.req.json());
    return c.json(await applyAiOrganization(c.env.DB, c.get('ownerId'), input));
  });
}
