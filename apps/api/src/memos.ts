import type { Hono } from 'hono';
import {
  AppError, createMemoSchema, idSchema, updateMemoSchema, versionInputSchema, type MemoQuery,
} from '@luypage/contracts';
import { createMemo, deleteMemo, findMemo, listMemos, memoDto, updateMemo } from '@luypage/persistence';
import type { AppEnv } from './context';

function parseMemoQuery(values: Record<string, string>): MemoQuery {
  if (values.pinned !== undefined && !['true', 'false'].includes(values.pinned)) {
    throw new AppError('VALIDATION_ERROR', '置顶筛选必须为 true 或 false。');
  }
  const query: MemoQuery = {};
  if (values.q !== undefined) query.q = values.q;
  if (values.pinned !== undefined) query.pinned = values.pinned === 'true';
  if (values.limit !== undefined) query.limit = Number(values.limit);
  if (values.cursor !== undefined) query.cursor = values.cursor;
  return query;
}

export function registerMemoRoutes(app: Hono<AppEnv>): void {
  app.get('/api/memos', async c => c.json(await listMemos(c.env.DB, c.get('ownerId'), parseMemoQuery(c.req.query()))));
  app.get('/api/memos/:id', async c => {
    const row = await findMemo(c.env.DB, c.get('ownerId'), idSchema.parse(c.req.param('id')));
    if (!row) throw new AppError('NOT_FOUND', '找不到该备忘录。', 404);
    return c.json(memoDto(row));
  });
  app.post('/api/memos', async c => c.json(await createMemo(c.env.DB, c.get('ownerId'), createMemoSchema.parse(await c.req.json())), 201));
  app.patch('/api/memos/:id', async c => c.json(await updateMemo(c.env.DB, c.get('ownerId'), idSchema.parse(c.req.param('id')), updateMemoSchema.parse(await c.req.json()))));
  app.delete('/api/memos/:id', async c => c.json(await deleteMemo(c.env.DB, c.get('ownerId'), idSchema.parse(c.req.param('id')), versionInputSchema.parse(await c.req.json()))));
}
