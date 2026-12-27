import {
  AppError, searchKey, type CreateMemoInput, type Memo, type MemoPage, type MemoQuery, type MutationResult,
  type UpdateMemoInput, type VersionInput,
} from '@luypage/contracts';
import { conflict, missing, mutate, statement, type SqlValue } from './database';

export interface MemoRow {
  owner_id: string;
  id: string;
  title: string;
  content: string;
  search_key: string;
  pinned: number;
  created_at: string;
  updated_at: string;
  version: number;
}

export function memoDto(row: MemoRow): Memo {
  return {
    id: row.id,
    title: row.title,
    content: row.content,
    pinned: Boolean(row.pinned),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
  };
}

export async function findMemo(db: D1Database, ownerId: string, id: string): Promise<MemoRow | null> {
  return statement(db, 'SELECT * FROM memos WHERE owner_id = ? AND id = ?', ownerId, id).first<MemoRow>();
}

interface MemoCursor {
  revision: number;
  query: string;
  key: [number, string, string];
}

function encodeCursor(cursor: MemoCursor): string {
  return btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(cursor))));
}

function decodeCursor(value: string): MemoCursor {
  try {
    if (value.length > 32768) throw new Error('cursor too long');
    const parsed: unknown = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Uint8Array.from(atob(value), c => c.charCodeAt(0))));
    if (!parsed || typeof parsed !== 'object') throw new Error('invalid cursor');
    const c = parsed as MemoCursor;
    if (
      !Number.isSafeInteger(c.revision) || c.revision < 0 || typeof c.query !== 'string' ||
      !Array.isArray(c.key) || c.key.length !== 3 ||
      typeof c.key[0] !== 'number' || typeof c.key[1] !== 'string' || typeof c.key[2] !== 'string'
    ) {
      throw new Error('invalid cursor');
    }
    return c;
  } catch {
    throw new AppError('INVALID_CURSOR', '分页游标无效，请重新加载列表。', 422);
  }
}

export async function listMemos(db: D1Database, ownerId: string, query: MemoQuery = {}): Promise<MemoPage> {
  const limit = query.limit ?? 50;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) {
    throw new AppError('VALIDATION_ERROR', '每页数量必须为 1–100。');
  }
  const words = searchKey(query.q ?? '').trim().split(/\s+/u).filter(Boolean);
  if (words.length > 50 || (query.q?.length ?? 0) > 2000) {
    throw new AppError('VALIDATION_ERROR', '筛选条件过长。');
  }
  const fingerprint = JSON.stringify([ownerId, words, query.pinned ?? null]);
  const cursor = query.cursor ? decodeCursor(query.cursor) : null;
  if (cursor && cursor.query !== fingerprint) {
    throw new AppError('INVALID_CURSOR', '筛选条件已变化，请重新加载列表。', 422);
  }

  const where = ['m.owner_id = ?'];
  const args: SqlValue[] = [ownerId];
  if (query.pinned !== undefined) {
    where.push('m.pinned = ?');
    args.push(Number(query.pinned));
  }
  if (words.length) {
    where.push('NOT EXISTS (SELECT 1 FROM json_each(?) word WHERE instr(m.search_key, word.value) = 0)');
    args.push(JSON.stringify(words));
  }

  const listWhere = [...where];
  const listArgs = [...args];
  if (cursor) {
    listWhere.push('(-m.pinned > ? OR (-m.pinned = ? AND m.updated_at < ?) OR (-m.pinned = ? AND m.updated_at = ? AND m.id > ?))');
    listArgs.push(cursor.key[0], cursor.key[0], cursor.key[1], cursor.key[0], cursor.key[1], cursor.key[2]);
  }

  const results = await db.batch([
    statement(db, 'SELECT data_revision FROM workspace_state WHERE owner_id = ?', ownerId),
    statement(db, `SELECT count(*) AS total FROM memos m WHERE ${where.join(' AND ')}`, ...args),
    statement(db, 'SELECT count(*) AS pinned_total FROM memos WHERE owner_id = ? AND pinned = 1', ownerId),
    statement(db, `SELECT * FROM memos m WHERE ${listWhere.join(' AND ')} ORDER BY m.pinned DESC, m.updated_at DESC, m.id ASC LIMIT ?`, ...listArgs, limit + 1),
  ]);

  const state = results[0]!.results[0] as { data_revision: number } | undefined;
  if (!state) throw missing();
  const revision = state.data_revision;
  if (cursor && cursor.revision !== revision) {
    throw new AppError('CURSOR_STALE', '列表已更新，请从第一页重新加载。', 409, { revision });
  }

  const rows = results[3]!.results as unknown as MemoRow[];
  const visible = rows.slice(0, limit);
  const last = visible.at(-1);
  return {
    items: visible.map(memoDto),
    total: (results[1]!.results[0] as { total: number }).total,
    pinnedTotal: (results[2]!.results[0] as { pinned_total: number }).pinned_total,
    revision,
    nextCursor: rows.length > limit && last
      ? encodeCursor({ revision, query: fingerprint, key: [-last.pinned, last.updated_at, last.id] })
      : null,
  };
}

export async function createMemo(db: D1Database, ownerId: string, input: CreateMemoInput): Promise<MutationResult<Memo>> {
  return mutate(db, ownerId, input.operationId, ['memo.create', input], async state => {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const key = searchKey(`${input.title}\n${input.content}`);
    const memo: Memo = {
      id,
      title: input.title,
      content: input.content,
      pinned: input.pinned,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    return {
      result: { data: memo, revision: state.data_revision + 1 },
      statements: [
        statement(
          db,
          `INSERT INTO memos (owner_id, id, title, content, search_key, pinned, created_at, updated_at, version)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1)`,
          ownerId, id, input.title, input.content, key, Number(input.pinned), now, now,
        ),
      ],
    };
  });
}

export async function updateMemo(db: D1Database, ownerId: string, id: string, input: UpdateMemoInput): Promise<MutationResult<Memo>> {
  return mutate(db, ownerId, input.operationId, ['memo.update', id, input], async state => {
    const row = await findMemo(db, ownerId, id);
    if (!row) throw missing();
    if (row.version !== input.version) throw conflict();
    const now = new Date().toISOString();
    const key = searchKey(`${input.title}\n${input.content}`);
    const memo: Memo = {
      ...memoDto(row),
      title: input.title,
      content: input.content,
      pinned: input.pinned,
      updatedAt: now,
      version: row.version + 1,
    };
    return {
      result: { data: memo, revision: state.data_revision + 1 },
      statements: [
        statement(
          db,
          `UPDATE memos SET title = ?, content = ?, search_key = ?, pinned = ?, updated_at = ?, version = version + 1
           WHERE owner_id = ? AND id = ?`,
          input.title, input.content, key, Number(input.pinned), now, ownerId, id,
        ),
      ],
    };
  });
}

export async function deleteMemo(db: D1Database, ownerId: string, id: string, input: VersionInput): Promise<MutationResult<null>> {
  return mutate(db, ownerId, input.operationId, ['memo.delete', id, input], async state => {
    const row = await findMemo(db, ownerId, id);
    if (!row) throw missing();
    if (row.version !== input.version) throw conflict();
    return {
      result: { data: null, revision: state.data_revision + 1 },
      statements: [statement(db, 'DELETE FROM memos WHERE owner_id = ? AND id = ?', ownerId, id)],
    };
  });
}
