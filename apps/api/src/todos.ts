import type { Hono } from 'hono';
import {
  AppError,
  clearCompletedTodosSchema,
  createTodoSchema,
  idSchema,
  TODO_PRIORITIES,
  TODO_STATUS_FILTERS,
  updateTodoSchema,
  versionInputSchema,
  type TodoPriority,
  type TodoQuery,
  type TodoStatusFilter,
} from '@luypage/contracts';
import {
  clearCompletedTodos,
  createTodo,
  deleteTodo,
  findTodo,
  listTodos,
  todoDto,
  updateTodo,
} from '@luypage/persistence';
import type { AppEnv } from './context';

function parseTodoQuery(values: Record<string, string>): TodoQuery {
  const query: TodoQuery = {};
  if (values.q !== undefined) query.q = values.q;
  if (values.status !== undefined) {
    if (!TODO_STATUS_FILTERS.includes(values.status as TodoStatusFilter)) {
      throw new AppError('VALIDATION_ERROR', '待办状态筛选无效。');
    }
    query.status = values.status as TodoStatusFilter;
  }
  if (values.priority !== undefined) {
    if (!TODO_PRIORITIES.includes(values.priority as TodoPriority)) {
      throw new AppError('VALIDATION_ERROR', '待办优先级筛选无效。');
    }
    query.priority = values.priority as TodoPriority;
  }
  if (values.today !== undefined) query.todayDate = values.today;
  if (values.limit !== undefined) query.limit = Number(values.limit);
  if (values.cursor !== undefined) query.cursor = values.cursor;
  return query;
}

export function registerTodoRoutes(app: Hono<AppEnv>): void {
  app.get('/api/todos', async c =>
    c.json(await listTodos(c.env.DB, c.get('ownerId'), parseTodoQuery(c.req.query()))),
  );

  app.get('/api/todos/:id', async c => {
    const row = await findTodo(c.env.DB, c.get('ownerId'), idSchema.parse(c.req.param('id')));
    if (!row) throw new AppError('NOT_FOUND', '找不到该待办事项。', 404);
    return c.json(todoDto(row));
  });

  app.post('/api/todos', async c =>
    c.json(await createTodo(c.env.DB, c.get('ownerId'), createTodoSchema.parse(await c.req.json())), 201),
  );

  app.patch('/api/todos/:id', async c =>
    c.json(
      await updateTodo(
        c.env.DB,
        c.get('ownerId'),
        idSchema.parse(c.req.param('id')),
        updateTodoSchema.parse(await c.req.json()),
      ),
    ),
  );

  app.delete('/api/todos/:id', async c =>
    c.json(
      await deleteTodo(
        c.env.DB,
        c.get('ownerId'),
        idSchema.parse(c.req.param('id')),
        versionInputSchema.parse(await c.req.json()),
      ),
    ),
  );

  app.post('/api/todos/clear-completed', async c =>
    c.json(
      await clearCompletedTodos(
        c.env.DB,
        c.get('ownerId'),
        clearCompletedTodosSchema.parse(await c.req.json()),
      ),
    ),
  );
}
