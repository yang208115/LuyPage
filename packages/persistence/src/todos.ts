import {
  AppError,
  isValidIsoDate,
  searchKey,
  TODO_PRIORITIES,
  TODO_STATUS_FILTERS,
  type ClearCompletedTodosInput,
  type CreateTodoInput,
  type MutationResult,
  type Todo,
  type TodoPage,
  type TodoPriority,
  type TodoQuery,
  type TodoStatusFilter,
  type UpdateTodoInput,
  type VersionInput,
} from '@luypage/contracts';
import { conflict, missing, mutate, statement, type SqlValue } from './database';

export interface TodoRow {
  owner_id: string;
  id: string;
  title: string;
  note: string;
  search_key: string;
  priority: TodoPriority;
  due_date: string | null;
  pinned: number;
  completed: number;
  completed_at: string | null;
  position: number;
  created_at: string;
  updated_at: string;
  version: number;
}

export function todoDto(row: TodoRow): Todo {
  return {
    id: row.id,
    title: row.title,
    note: row.note,
    priority: row.priority,
    dueDate: row.due_date,
    pinned: Boolean(row.pinned),
    completed: Boolean(row.completed),
    completedAt: row.completed_at,
    position: row.position,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    version: row.version,
  };
}

export async function findTodo(db: D1Database, ownerId: string, id: string): Promise<TodoRow | null> {
  return statement(db, 'SELECT * FROM todos WHERE owner_id = ? AND id = ?', ownerId, id).first<TodoRow>();
}

function resolveTodayIso(todayDate?: string): string {
  if (todayDate && isValidIsoDate(todayDate)) return todayDate;
  return new Date().toISOString().slice(0, 10);
}

export async function listTodos(db: D1Database, ownerId: string, query: TodoQuery = {}): Promise<TodoPage> {
  const limit = query.limit ?? 100;
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 200) {
    throw new AppError('VALIDATION_ERROR', '每页数量必须为 1–200。');
  }
  const status: TodoStatusFilter = query.status ?? 'all';
  if (!TODO_STATUS_FILTERS.includes(status)) {
    throw new AppError('VALIDATION_ERROR', '无效的待办状态筛选。');
  }
  if (query.priority !== undefined && !TODO_PRIORITIES.includes(query.priority)) {
    throw new AppError('VALIDATION_ERROR', '无效的待办优先级筛选。');
  }

  const words = searchKey(query.q ?? '').trim().split(/\s+/u).filter(Boolean);
  if (words.length > 50 || (query.q?.length ?? 0) > 2000) {
    throw new AppError('VALIDATION_ERROR', '筛选条件过长。');
  }

  const today = resolveTodayIso(query.todayDate);
  const where: string[] = ['t.owner_id = ?'];
  const args: SqlValue[] = [ownerId];

  if (status === 'pending') {
    where.push('t.completed = 0');
  } else if (status === 'completed') {
    where.push('t.completed = 1');
  } else if (status === 'today') {
    where.push('t.completed = 0 AND t.due_date IS NOT NULL AND t.due_date <= ?');
    args.push(today);
  } else if (status === 'overdue') {
    where.push('t.completed = 0 AND t.due_date IS NOT NULL AND t.due_date < ?');
    args.push(today);
  }

  if (query.priority !== undefined) {
    where.push('t.priority = ?');
    args.push(query.priority);
  }

  if (words.length > 0) {
    where.push('NOT EXISTS (SELECT 1 FROM json_each(?) word WHERE instr(t.search_key, word.value) = 0)');
    args.push(JSON.stringify(words));
  }

  const results = await db.batch([
    statement(db, 'SELECT data_revision FROM workspace_state WHERE owner_id = ?', ownerId),
    statement(db, `SELECT count(*) AS total FROM todos t WHERE ${where.join(' AND ')}`, ...args),
    statement(
      db,
      `SELECT
        count(CASE WHEN completed = 0 THEN 1 END) AS pending,
        count(CASE WHEN completed = 1 THEN 1 END) AS completed,
        count(CASE WHEN completed = 0 AND due_date = ? THEN 1 END) AS today,
        count(CASE WHEN completed = 0 AND due_date IS NOT NULL AND due_date < ? THEN 1 END) AS overdue,
        count(CASE WHEN completed = 0 AND priority = 'high' THEN 1 END) AS high_pending
       FROM todos WHERE owner_id = ?`,
      today,
      today,
      ownerId,
    ),
    statement(
      db,
      `SELECT * FROM todos t
       WHERE ${where.join(' AND ')}
       ORDER BY
         t.completed ASC,
         t.pinned DESC,
         CASE WHEN t.priority = 'high' THEN 0 ELSE 1 END ASC,
         CASE WHEN t.due_date IS NULL THEN 1 ELSE 0 END ASC,
         t.due_date ASC,
         t.updated_at DESC,
         t.id ASC
       LIMIT ?`,
      ...args,
      limit,
    ),
  ]);

  const state = results[0]!.results[0] as { data_revision: number } | undefined;
  if (!state) throw missing();
  const countsRow = results[2]!.results[0] as {
    pending: number;
    completed: number;
    today: number;
    overdue: number;
    high_pending: number;
  };
  const rows = results[3]!.results as unknown as TodoRow[];

  return {
    items: rows.map(todoDto),
    total: (results[1]!.results[0] as { total: number }).total,
    counts: {
      pending: countsRow.pending,
      completed: countsRow.completed,
      today: countsRow.today,
      overdue: countsRow.overdue,
      highPending: countsRow.high_pending,
    },
    nextCursor: null,
    revision: state.data_revision,
  };
}

export async function createTodo(
  db: D1Database,
  ownerId: string,
  input: CreateTodoInput,
): Promise<MutationResult<Todo>> {
  return mutate(db, ownerId, input.operationId, ['todo.create', input], async state => {
    const id = crypto.randomUUID();
    const now = new Date().toISOString();
    const key = searchKey(`${input.title}\n${input.note}`);
    const maxRow = await statement(
      db,
      'SELECT COALESCE(MAX(position), 0) AS max_pos FROM todos WHERE owner_id = ?',
      ownerId,
    ).first<{ max_pos: number }>();
    const position = (maxRow?.max_pos ?? 0) + 1024;
    const todo: Todo = {
      id,
      title: input.title,
      note: input.note,
      priority: input.priority,
      dueDate: input.dueDate,
      pinned: input.pinned,
      completed: false,
      completedAt: null,
      position,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };
    return {
      result: { data: todo, revision: state.data_revision + 1 },
      statements: [
        statement(
          db,
          `INSERT INTO todos (
            owner_id, id, title, note, search_key, priority, due_date,
            pinned, completed, completed_at, position, created_at, updated_at, version
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, 1)`,
          ownerId,
          id,
          input.title,
          input.note,
          key,
          input.priority,
          input.dueDate,
          Number(input.pinned),
          position,
          now,
          now,
        ),
      ],
    };
  });
}

export async function updateTodo(
  db: D1Database,
  ownerId: string,
  id: string,
  input: UpdateTodoInput,
): Promise<MutationResult<Todo>> {
  return mutate(db, ownerId, input.operationId, ['todo.update', id, input], async state => {
    const row = await findTodo(db, ownerId, id);
    if (!row) throw missing();
    if (row.version !== input.version) throw conflict();

    const now = new Date().toISOString();
    const title = input.title ?? row.title;
    const note = input.note ?? row.note;
    const priority = input.priority ?? row.priority;
    const dueDate = input.dueDate === undefined ? row.due_date : input.dueDate;
    const pinned = input.pinned === undefined ? Boolean(row.pinned) : input.pinned;
    const wasCompleted = Boolean(row.completed);
    const completed = input.completed === undefined ? wasCompleted : input.completed;
    const completedAt =
      completed === wasCompleted
        ? row.completed_at
        : completed
          ? now
          : null;
    const key = searchKey(`${title}\n${note}`);

    const todo: Todo = {
      id: row.id,
      title,
      note,
      priority,
      dueDate,
      pinned,
      completed,
      completedAt,
      position: row.position,
      createdAt: row.created_at,
      updatedAt: now,
      version: row.version + 1,
    };

    return {
      result: { data: todo, revision: state.data_revision + 1 },
      statements: [
        statement(
          db,
          `UPDATE todos
           SET title = ?, note = ?, search_key = ?, priority = ?, due_date = ?,
               pinned = ?, completed = ?, completed_at = ?, updated_at = ?, version = version + 1
           WHERE owner_id = ? AND id = ?`,
          title,
          note,
          key,
          priority,
          dueDate,
          Number(pinned),
          Number(completed),
          completedAt,
          now,
          ownerId,
          id,
        ),
      ],
    };
  });
}

export async function deleteTodo(
  db: D1Database,
  ownerId: string,
  id: string,
  input: VersionInput,
): Promise<MutationResult<null>> {
  return mutate(db, ownerId, input.operationId, ['todo.delete', id, input], async state => {
    const row = await findTodo(db, ownerId, id);
    if (!row) throw missing();
    if (row.version !== input.version) throw conflict();
    return {
      result: { data: null, revision: state.data_revision + 1 },
      statements: [statement(db, 'DELETE FROM todos WHERE owner_id = ? AND id = ?', ownerId, id)],
    };
  });
}

export async function clearCompletedTodos(
  db: D1Database,
  ownerId: string,
  input: ClearCompletedTodosInput,
): Promise<MutationResult<{ deleted: number }>> {
  return mutate(db, ownerId, input.operationId, ['todo.clearCompleted', input], async state => {
    const countRow = await statement(
      db,
      'SELECT count(*) AS cnt FROM todos WHERE owner_id = ? AND completed = 1',
      ownerId,
    ).first<{ cnt: number }>();
    const deleted = countRow?.cnt ?? 0;
    return {
      result: { data: { deleted }, revision: state.data_revision + 1 },
      statements: [statement(db, 'DELETE FROM todos WHERE owner_id = ? AND completed = 1', ownerId)],
    };
  });
}
