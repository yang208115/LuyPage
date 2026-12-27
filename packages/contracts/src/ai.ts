import { z } from 'zod';
import { AppError } from './errors';
import type { Group, Id, Tag } from './types';
import { idSchema, normalizeUrl } from './validation';

export const AI_MAX_BATCH_SIZE = 80;
export const AI_DEFAULT_BATCH_SIZE = 50;
export const AI_MAX_INSTRUCTION_LENGTH = 500;
export const AI_MAX_MODEL_LENGTH = 120;
export const AI_MAX_KEY_LENGTH = 512;
export const AI_MAX_BASE_URL_LENGTH = 512;

const hasInvalidUnicode = (value: string): boolean => /[\uD800-\uDFFF]/u.test(value);
const codePointLength = (value: string): number => Array.from(value).length;

function text(min: number, max: number, trim = false) {
  return z
    .string()
    .refine(value => !hasInvalidUnicode(value), '文本包含不合法的 Unicode 字符')
    .transform(value => (trim ? value.trim() : value))
    .refine(value => codePointLength(value) >= min, '内容不能为空')
    .refine(value => codePointLength(value) <= max, `内容不能超过 ${max} 个 Unicode 码点`);
}

export function maskApiKey(key: string): string | null {
  if (!key) return null;
  if (key.length <= 8) return '••••';
  return `${key.slice(0, 3)}••••${key.slice(-4)}`;
}

function isLoopbackHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (lower === 'localhost' || lower.endsWith('.localhost') || lower === '[::1]') return true;
  if (/^127(?:\.[0-9]{1,3}){3}$/.test(lower)) return true;
  return false;
}

function isPrivateOrLocalHost(hostname: string): boolean {
  const lower = hostname.toLowerCase();
  if (isLoopbackHost(lower)) return true;
  if (lower.endsWith('.local') || lower.endsWith('.internal')) return true;

  if (/^[0-9.]+$/.test(lower)) {
    const parts = lower.split('.').map(Number);
    if (parts.length !== 4 || parts.some(n => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 192 && b === 168) return true;
    if (a === 172 && b !== undefined && b >= 16 && b <= 31) return true;
    if (a === 100 && b !== undefined && b >= 64 && b <= 127) return true;
  }

  if (lower.startsWith('[') && lower.endsWith(']')) {
    const ipv6 = lower.slice(1, -1);
    if (
      ipv6 === '::' ||
      ipv6 === '::1' ||
      ipv6.startsWith('fe80:') ||
      ipv6.startsWith('fc') ||
      ipv6.startsWith('fd') ||
      ipv6.startsWith('::ffff:')
    ) {
      return true;
    }
  }

  return false;
}

export function assertSafeAiBaseUrl(baseUrl: string, allowLocal: boolean): URL {
  const normalized = normalizeUrl(baseUrl);
  if (codePointLength(normalized.url) > AI_MAX_BASE_URL_LENGTH) {
    throw new AppError('INVALID_AI_ENDPOINT', `接口地址不能超过 ${AI_MAX_BASE_URL_LENGTH} 个字符。`, 422);
  }
  const parsed = new URL(normalized.url);
  if (parsed.username || parsed.password) {
    throw new AppError('INVALID_AI_ENDPOINT', '接口地址不能包含用户名或密码。', 422);
  }
  const loopback = isLoopbackHost(parsed.hostname);
  const privateHost = isPrivateOrLocalHost(parsed.hostname);
  if (!allowLocal) {
    if (parsed.protocol !== 'https:' || privateHost) {
      throw new AppError('INVALID_AI_ENDPOINT', '生产环境仅支持公网 HTTPS 接口地址。', 422);
    }
  } else {
    if (!loopback && (parsed.protocol !== 'https:' || privateHost)) {
      throw new AppError('INVALID_AI_ENDPOINT', '仅支持公网 HTTPS 地址或本机回环地址。', 422);
    }
  }
  return parsed;
}

export function resolveChatCompletionsUrl(baseUrl: string): URL {
  const url = new URL(baseUrl);
  const trimmedPath = url.pathname.replace(/\/+$/, '');
  url.pathname = trimmedPath.endsWith('/chat/completions')
    ? trimmedPath
    : `${trimmedPath}/chat/completions`;
  url.hash = '';
  return url;
}

export interface AiSettings {
  configured: boolean;
  baseUrl: string;
  model: string;
  hasApiKey: boolean;
  apiKeyHint: string | null;
  updatedAt: string | null;
}

export const aiSettingsInputSchema = z.object({
  baseUrl: text(1, AI_MAX_BASE_URL_LENGTH, true),
  model: text(1, AI_MAX_MODEL_LENGTH, true),
  apiKey: text(0, AI_MAX_KEY_LENGTH, true).optional(),
  clearApiKey: z.boolean().optional(),
});
export type AiSettingsInput = z.infer<typeof aiSettingsInputSchema>;

export const aiTestInputSchema = z.object({
  baseUrl: text(0, AI_MAX_BASE_URL_LENGTH, true).optional(),
  model: text(0, AI_MAX_MODEL_LENGTH, true).optional(),
  apiKey: text(0, AI_MAX_KEY_LENGTH, true).optional(),
});
export type AiTestInput = z.infer<typeof aiTestInputSchema>;

export interface AiTestResult {
  ok: true;
  model: string;
  latencyMs: number;
}

export type AiOrganizeScope = 'ungrouped' | 'selected' | 'group' | 'all';

export const aiOrganizePlanInputSchema = z.object({
  scope: z.enum(['ungrouped', 'selected', 'group', 'all']),
  groupId: idSchema.optional(),
  bookmarkIds: z
    .array(idSchema)
    .max(AI_MAX_BATCH_SIZE)
    .refine(ids => new Set(ids).size === ids.length, '收藏标识不能重复')
    .optional(),
  limit: z.number().int().min(1).max(AI_MAX_BATCH_SIZE).default(AI_DEFAULT_BATCH_SIZE),
  assignGroups: z.boolean().default(true),
  allowNewGroups: z.boolean().default(true),
  assignTags: z.boolean().default(true),
  allowNewTags: z.boolean().default(true),
  instruction: text(0, AI_MAX_INSTRUCTION_LENGTH, true).default(''),
}).superRefine((input, context) => {
  if (!input.assignGroups && !input.assignTags) {
    context.addIssue({ code: 'custom', message: '请至少启用自动分组或自动打标签之一。' });
  }
  if (input.scope === 'group' && !input.groupId) {
    context.addIssue({ code: 'custom', path: ['groupId'], message: '请选择要整理的分组。' });
  }
  if (input.scope === 'selected' && (!input.bookmarkIds || input.bookmarkIds.length === 0)) {
    context.addIssue({ code: 'custom', path: ['bookmarkIds'], message: '请先选择要整理的收藏。' });
  }
});
export type AiOrganizePlanInput = z.infer<typeof aiOrganizePlanInputSchema>;

export type AiGroupTarget =
  | { mode: 'keep' }
  | { mode: 'ungrouped' }
  | { mode: 'existing'; id: Id; name: string }
  | { mode: 'new'; name: string };

export type AiTagTarget =
  | { mode: 'existing'; id: Id; name: string }
  | { mode: 'new'; name: string };

export interface AiOrganizeSuggestion {
  bookmarkId: Id;
  version: number;
  title: string;
  url: string;
  currentGroupId: Id | null;
  currentGroupName: string | null;
  currentTags: { id: Id; name: string }[];
  suggestedGroup: AiGroupTarget;
  addTags: AiTagTarget[];
  reason: string;
}

export interface AiOrganizePlan {
  summary: string;
  totalInScope: number;
  analyzedCount: number;
  unchangedCount: number;
  newGroups: string[];
  newTags: string[];
  items: AiOrganizeSuggestion[];
}

const applyGroupSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('keep') }),
  z.strictObject({ mode: z.literal('ungrouped') }),
  z.strictObject({ mode: z.literal('existing'), id: idSchema }),
  z.strictObject({ mode: z.literal('new'), name: text(1, 40, true) }),
]);

const applyTagSchema = z.discriminatedUnion('mode', [
  z.strictObject({ mode: z.literal('existing'), id: idSchema }),
  z.strictObject({ mode: z.literal('new'), name: text(1, 40, true) }),
]);

export const aiOrganizeApplyInputSchema = z.object({
  operationId: z.uuid(),
  items: z
    .array(
      z.object({
        bookmarkId: idSchema,
        version: z.number().int().positive(),
        group: applyGroupSchema,
        addTags: z.array(applyTagSchema).max(20),
      }),
    )
    .min(1)
    .max(AI_MAX_BATCH_SIZE)
    .refine(items => new Set(items.map(item => item.bookmarkId)).size === items.length, '收藏标识不能重复'),
});
export type AiOrganizeApplyInput = z.infer<typeof aiOrganizeApplyInputSchema>;

export interface AiOrganizeApplyResult {
  items: { bookmarkId: Id; success: boolean; code?: string; message?: string }[];
  succeeded: number;
  failed: number;
  createdGroups: Group[];
  createdTags: Tag[];
  revision: number;
}
