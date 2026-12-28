import { z } from 'zod';
import {
  homepageColumns,
  MAX_HOMEPAGE_PIN_SLOT,
  type HomepageDevice,
} from './homepage-layout';
import type { Memo } from './memos';
import type { IndexedResourceItem } from './integrations';
import type { Todo } from './todos';
import {
  MAX_SHORTCUT_ICON_SIZE,
  MIN_SHORTCUT_ICON_SIZE,
  WALLPAPER_IDS,
  type HomepageFolder,
  type HomepagePreferences,
  type HomepageShortcut,
  type Id,
} from './types';
import { idSchema, normalizeUrl, operationIdSchema, textSchema, versionSchema } from './validation';

export const WIDGET_TYPES = [
  'core.search',
  'core.clock',
  'core.calendar',
  'core.weather',
  'bookmarks.favorites',
  'bookmarks.folder',
  'efficiency.memo',
  'efficiency.todos',
  'luyca.overview',
  'nekops.overview',
  'nekops.node',
  'nekops.renewals',
  'metapi.usage',
  'github.activity',
  'cloudflare.overview',
  'custom.shortcut-group',
  'custom.http-metric',
] as const;

export type WidgetType = typeof WIDGET_TYPES[number];

export const SINGLETON_WIDGET_TYPES: readonly WidgetType[] = [
  'core.search',
  'core.clock',
  'core.calendar',
  'bookmarks.favorites',
  'luyca.overview',
  'nekops.overview',
  'nekops.renewals',
  'metapi.usage',
  'github.activity',
  'cloudflare.overview',
];

export const WORKSPACE_ICONS = [
  'home',
  'server',
  'code',
  'bot',
  'layers',
  'terminal',
  'shield',
  'sparkles',
] as const;
export type WorkspaceIconKey = typeof WORKSPACE_ICONS[number];

export const WORKSPACE_TEMPLATES = ['daily', 'ops', 'dev', 'ai', 'blank'] as const;
export type WorkspaceTemplate = typeof WORKSPACE_TEMPLATES[number];

export const TODO_WIDGET_FILTERS = ['all', 'today', 'high'] as const;
export type TodoWidgetFilter = typeof TODO_WIDGET_FILTERS[number];

export interface CustomServiceLink {
  id: string;
  name: string;
  lanUrl: string;
  wanUrl?: string;
  badge?: string;
}

export interface WorkspaceWidgetConfig {
  groupId?: string | null;
  title?: string;
  todoFilter?: TodoWidgetFilter;
  memoId?: string | null;
  onlyPinnedMemos?: boolean;
  nodeKey?: string;
  connectionId?: string;
  networkMode?: 'lan' | 'wan';
  links?: CustomServiceLink[];
}

export interface WorkspaceWidgetItem {
  id: string;
  type: WidgetType;
  x: number;
  y: number;
  w: number;
  h: number;
  config?: WorkspaceWidgetConfig;
}

export interface WorkspaceLayoutProfile {
  items: WorkspaceWidgetItem[];
  pinnedOrder: string[];
  pinnedSlots?: number[];
  pinnedSizes?: Record<string, number>;
}

export interface WorkspaceLayout {
  version: 2;
  desktop: WorkspaceLayoutProfile | null;
  mobile: WorkspaceLayoutProfile | null;
}

export const DEFAULT_WORKSPACE_LAYOUT: WorkspaceLayout = {
  version: 2,
  desktop: null,
  mobile: null,
};

export interface WorkspaceSummary {
  id: Id;
  slug: string;
  name: string;
  icon: WorkspaceIconKey;
  template: WorkspaceTemplate;
  position: number;
  isDefault: boolean;
  wallpaperId: typeof WALLPAPER_IDS[number] | null;
  version: number;
}

export interface Workspace extends WorkspaceSummary {
  layout: WorkspaceLayout;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceBootstrap {
  revision: number;
  workspaces: WorkspaceSummary[];
  activeWorkspace: Workspace;
  preferences: HomepagePreferences;
  pinnedIds: Id[];
  counts: {
    active: number;
    pinned: number;
    pendingTodos: number;
    overdueTodos: number;
    memos: number;
    unreadInbox?: number;
  };
  folders: HomepageFolder[];
  todoDueDates: string[];
}

export interface GlobalSearchResult {
  bookmarks: (HomepageShortcut & { note: string; groupId: Id | null; pinned: boolean })[];
  memos: Pick<Memo, 'id' | 'title' | 'content' | 'pinned' | 'updatedAt'>[];
  todos: Pick<Todo, 'id' | 'title' | 'priority' | 'dueDate' | 'completed' | 'pinned'>[];
  resources?: IndexedResourceItem[];
}

export function widgetMinimumSize(type: WidgetType, device: HomepageDevice): { w: number; h: number } {
  const mobile = device === 'mobile';
  switch (type) {
    case 'core.search':
      return { w: mobile ? 4 : 6, h: 1 };
    case 'core.clock':
      return { w: mobile ? 4 : 4, h: 3 };
    case 'core.calendar':
      return { w: mobile ? 2 : 4, h: 3 };
    case 'core.weather':
      return { w: mobile ? 2 : 3, h: 3 };
    case 'bookmarks.favorites':
      return { w: 4, h: 4 };
    case 'bookmarks.folder':
      return { w: mobile ? 2 : 3, h: 3 };
    case 'efficiency.memo':
      return { w: 4, h: 3 };
    case 'efficiency.todos':
      return { w: 4, h: 3 };
    case 'luyca.overview':
      return { w: 4, h: 3 };
    case 'nekops.overview':
      return { w: 4, h: 3 };
    case 'nekops.node':
      return { w: mobile ? 4 : 4, h: 3 };
    case 'nekops.renewals':
      return { w: 4, h: 3 };
    case 'metapi.usage':
      return { w: 4, h: 3 };
    case 'github.activity':
      return { w: 4, h: 3 };
    case 'cloudflare.overview':
      return { w: 4, h: 3 };
    case 'custom.shortcut-group':
      return { w: mobile ? 2 : 3, h: 3 };
    case 'custom.http-metric':
      return { w: mobile ? 2 : 3, h: 3 };
  }
}

export function widgetDefaultSize(type: WidgetType, device: HomepageDevice): { w: number; h: number } {
  const mobile = device === 'mobile';
  switch (type) {
    case 'core.search':
      return { w: mobile ? 4 : 6, h: 1 };
    case 'core.clock':
      return { w: mobile ? 4 : 4, h: 3 };
    case 'core.calendar':
      return { w: mobile ? 4 : 4, h: 3 };
    case 'core.weather':
      return { w: mobile ? 4 : 4, h: 3 };
    case 'bookmarks.favorites':
      return { w: mobile ? 4 : 7, h: 5 };
    case 'bookmarks.folder':
      return { w: mobile ? 2 : 3, h: 3 };
    case 'efficiency.memo':
      return { w: mobile ? 4 : 6, h: 4 };
    case 'efficiency.todos':
      return { w: mobile ? 4 : 5, h: 5 };
    case 'luyca.overview':
      return { w: mobile ? 4 : 4, h: 4 };
    case 'nekops.overview':
      return { w: mobile ? 4 : 4, h: 4 };
    case 'nekops.node':
      return { w: mobile ? 4 : 4, h: 3 };
    case 'nekops.renewals':
      return { w: mobile ? 4 : 4, h: 4 };
    case 'metapi.usage':
      return { w: mobile ? 4 : 5, h: 4 };
    case 'github.activity':
      return { w: mobile ? 4 : 6, h: 4 };
    case 'cloudflare.overview':
      return { w: mobile ? 4 : 4, h: 4 };
    case 'custom.shortcut-group':
      return { w: mobile ? 4 : 4, h: 3 };
    case 'custom.http-metric':
      return { w: mobile ? 4 : 4, h: 3 };
  }
}

export const widgetInstanceIdSchema = z
  .string()
  .regex(/^[A-Za-z0-9:_-]{1,64}$/, '组件实例标识必须是 1–64 个字母、数字、冒号、短横线或下划线');

export const workspaceSlugSchema = z
  .string()
  .regex(/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/, '工作空间标识必须是 1–32 个小写字母、数字或短横线');

const safeServiceLinkUrlSchema = z.string().transform((raw, ctx) => {
  try {
    const normalized = normalizeUrl(raw).url;
    const parsed = new URL(normalized);
    if (parsed.username || parsed.password) {
      ctx.addIssue({ code: 'custom', message: '快捷入口地址不能包含内嵌账号密码' });
      return z.NEVER;
    }
    return normalized;
  } catch {
    ctx.addIssue({ code: 'custom', message: '快捷入口必须是有效的 http/https 地址' });
    return z.NEVER;
  }
});

export const customServiceLinkSchema = z.strictObject({
  id: idSchema,
  name: textSchema(32, true, 1),
  lanUrl: safeServiceLinkUrlSchema,
  wanUrl: safeServiceLinkUrlSchema.optional(),
  badge: textSchema(16, true).optional(),
});

export const workspaceWidgetConfigSchema = z.strictObject({
  groupId: idSchema.nullable().optional(),
  title: textSchema(40, true).optional(),
  todoFilter: z.enum(TODO_WIDGET_FILTERS).optional(),
  memoId: idSchema.nullable().optional(),
  onlyPinnedMemos: z.boolean().optional(),
  nodeKey: textSchema(64, true).optional(),
  connectionId: idSchema.optional(),
  networkMode: z.enum(['lan', 'wan']).optional(),
  links: z.array(customServiceLinkSchema).max(24).optional(),
});

export const workspaceWidgetItemSchema = z.strictObject({
  id: widgetInstanceIdSchema,
  type: z.enum(WIDGET_TYPES),
  x: z.number().int().min(0).max(11),
  y: z.number().int().min(0).max(100_000),
  w: z.number().int().min(1).max(12),
  h: z.number().int().min(1).max(24),
  config: workspaceWidgetConfigSchema.optional(),
});

export const MAX_WORKSPACE_WIDGET_ITEMS = 5_200;

export const workspaceLayoutProfileSchema = z
  .strictObject({
    items: z
      .array(workspaceWidgetItemSchema)
      .max(MAX_WORKSPACE_WIDGET_ITEMS)
      .refine(items => new Set(items.map(item => item.id)).size === items.length, '组件实例 ID 不能重复')
      .refine(items => {
        const seenSingletons = new Set<WidgetType>();
        for (const item of items) {
          if (SINGLETON_WIDGET_TYPES.includes(item.type)) {
            if (seenSingletons.has(item.type)) return false;
            seenSingletons.add(item.type);
          }
        }
        return true;
      }, '单例组件在同一工作空间中只能添加一次'),
    pinnedOrder: z
      .array(idSchema)
      .max(50_000)
      .refine(ids => new Set(ids).size === ids.length, '常用网站不能重复'),
    pinnedSlots: z.array(z.number().int().min(0).max(MAX_HOMEPAGE_PIN_SLOT)).max(50_000).optional(),
    pinnedSizes: z.record(idSchema, z.number().int().min(MIN_SHORTCUT_ICON_SIZE).max(MAX_SHORTCUT_ICON_SIZE)).optional(),
  })
  .refine(
    profile =>
      !profile.pinnedSlots ||
      (profile.pinnedSlots.length === profile.pinnedOrder.length &&
        profile.pinnedSlots.every((slot, index, slots) => index === 0 || slot > slots[index - 1]!)),
    '网站位置必须与常用网站一一对应，且不能重叠',
  )
  .refine(profile => {
    const ids = new Set(profile.pinnedOrder);
    return Object.keys(profile.pinnedSizes ?? {}).every(id => ids.has(id));
  }, '图标大小只能应用到当前布局中的常用网站');

export const workspaceLayoutSchema = z.strictObject({
  version: z.literal(2),
  desktop: workspaceLayoutProfileSchema.nullable(),
  mobile: workspaceLayoutProfileSchema.nullable(),
});

export const saveWorkspaceLayoutSchema = z
  .strictObject({
    operationId: operationIdSchema,
    baseRevision: z.number().int().nonnegative(),
    device: z.enum(['desktop', 'mobile']),
    profile: workspaceLayoutProfileSchema,
  })
  .superRefine(({ device, profile }, context) => {
    const columns = homepageColumns(device);
    for (const item of profile.items) {
      const min = widgetMinimumSize(item.type, device);
      if (item.x + item.w > columns || item.w < min.w || item.h < min.h) {
        context.addIssue({ code: 'custom', message: `组件 ${item.id} 超出网格边界或小于最小尺寸` });
      }
    }
  });

export type SaveWorkspaceLayoutInput = z.infer<typeof saveWorkspaceLayoutSchema>;

export const createWorkspaceSchema = z.strictObject({
  operationId: operationIdSchema,
  name: textSchema(24, true, 1),
  slug: workspaceSlugSchema.optional(),
  icon: z.enum(WORKSPACE_ICONS).default('layers'),
  template: z.enum(WORKSPACE_TEMPLATES).default('blank'),
  wallpaperId: z.enum(WALLPAPER_IDS).nullable().default(null),
  isDefault: z.boolean().default(false),
});

export type CreateWorkspaceInput = z.infer<typeof createWorkspaceSchema>;

export const updateWorkspaceSchema = z
  .strictObject({
    operationId: operationIdSchema,
    version: versionSchema,
    name: textSchema(24, true, 1).optional(),
    icon: z.enum(WORKSPACE_ICONS).optional(),
    wallpaperId: z.enum(WALLPAPER_IDS).nullable().optional(),
    isDefault: z.boolean().optional(),
  })
  .refine(
    input =>
      input.name !== undefined ||
      input.icon !== undefined ||
      input.wallpaperId !== undefined ||
      input.isDefault !== undefined,
    '至少需要提供一个待更新字段',
  );

export type UpdateWorkspaceInput = z.infer<typeof updateWorkspaceSchema>;

export const reorderWorkspacesSchema = z.strictObject({
  operationId: operationIdSchema,
  baseRevision: z.number().int().nonnegative(),
  workspaceIds: z
    .array(idSchema)
    .min(1)
    .max(50)
    .refine(ids => new Set(ids).size === ids.length, '工作空间标识不能重复'),
});

export type ReorderWorkspacesInput = z.infer<typeof reorderWorkspacesSchema>;
