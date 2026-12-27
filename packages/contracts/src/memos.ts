import { z } from 'zod';
import type { Id } from './types';
import { operationIdSchema, textSchema, versionSchema } from './validation';

export const MAX_MEMO_TITLE = 200;
export const MAX_MEMO_CONTENT = 50_000;

export interface Memo {
  id: Id;
  title: string;
  content: string;
  pinned: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface MemoInput {
  title: string;
  content: string;
  pinned: boolean;
}

export interface CreateMemoInput extends MemoInput {
  operationId: Id;
}

export interface UpdateMemoInput extends CreateMemoInput {
  version: number;
}

export interface MemoQuery {
  q?: string;
  pinned?: boolean;
  cursor?: string;
  limit?: number;
}

export interface MemoPage {
  items: Memo[];
  total: number;
  pinnedTotal: number;
  nextCursor: string | null;
  revision: number;
}

export const memoInputSchema = z.object({
  title: textSchema(MAX_MEMO_TITLE, true).default(''),
  content: textSchema(MAX_MEMO_CONTENT, false).default(''),
  pinned: z.boolean().default(false),
}).refine(value => value.title.length > 0 || value.content.trim().length > 0, '标题和内容不能同时为空');

export const createMemoSchema = memoInputSchema.extend({ operationId: operationIdSchema });
export const updateMemoSchema = createMemoSchema.extend({ version: versionSchema });
