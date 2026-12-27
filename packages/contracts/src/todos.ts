import { z } from 'zod';
import type { Id } from './types';
import { operationIdSchema, textSchema, versionSchema } from './validation';

export const MAX_TODO_TITLE = 200;
export const MAX_TODO_NOTE = 2_000;
export const TODO_PRIORITIES = ['normal', 'high'] as const;
export const TODO_STATUS_FILTERS = ['all', 'pending', 'completed', 'today', 'overdue'] as const;

export type TodoPriority = typeof TODO_PRIORITIES[number];
export type TodoStatusFilter = typeof TODO_STATUS_FILTERS[number];

export interface Todo {
  id: Id;
  title: string;
  note: string;
  priority: TodoPriority;
  dueDate: string | null;
  pinned: boolean;
  completed: boolean;
  completedAt: string | null;
  position: number;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface CreateTodoInput {
  operationId: Id;
  title: string;
  note: string;
  priority: TodoPriority;
  dueDate: string | null;
  pinned: boolean;
}

export interface UpdateTodoInput {
  operationId: Id;
  version: number;
  title?: string;
  note?: string;
  priority?: TodoPriority;
  dueDate?: string | null;
  pinned?: boolean;
  completed?: boolean;
}

export interface ClearCompletedTodosInput {
  operationId: Id;
}

export interface TodoQuery {
  q?: string;
  status?: TodoStatusFilter;
  priority?: TodoPriority;
  todayDate?: string;
  cursor?: string;
  limit?: number;
}

export interface TodoCounts {
  pending: number;
  completed: number;
  today: number;
  overdue: number;
  highPending: number;
}

export interface TodoPage {
  items: Todo[];
  total: number;
  counts: TodoCounts;
  nextCursor: string | null;
  revision: number;
}

export function isValidIsoDate(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const [y, m, d] = value.split('-').map(Number);
  if (!y || !m || !d) return false;
  const date = new Date(Date.UTC(y, m - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === m - 1 && date.getUTCDate() === d;
}

export const dueDateSchema = z.string()
  .refine(isValidIsoDate, '截止日期格式必须为有效的 YYYY-MM-DD')
  .nullable();

export const createTodoSchema = z.strictObject({
  operationId: operationIdSchema,
  title: textSchema(MAX_TODO_TITLE, true, 1),
  note: textSchema(MAX_TODO_NOTE, false).default(''),
  priority: z.enum(TODO_PRIORITIES).default('normal'),
  dueDate: dueDateSchema.default(null),
  pinned: z.boolean().default(false),
});

export const updateTodoSchema = z.strictObject({
  operationId: operationIdSchema,
  version: versionSchema,
  title: textSchema(MAX_TODO_TITLE, true, 1).optional(),
  note: textSchema(MAX_TODO_NOTE, false).optional(),
  priority: z.enum(TODO_PRIORITIES).optional(),
  dueDate: dueDateSchema.optional(),
  pinned: z.boolean().optional(),
  completed: z.boolean().optional(),
}).refine(
  input =>
    input.title !== undefined ||
    input.note !== undefined ||
    input.priority !== undefined ||
    input.dueDate !== undefined ||
    input.pinned !== undefined ||
    input.completed !== undefined,
  '至少需要提供一个待更新字段',
);

export const clearCompletedTodosSchema = z.strictObject({
  operationId: operationIdSchema,
});
