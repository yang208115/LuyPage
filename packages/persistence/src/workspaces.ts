import {
  AppError,
  homepageLayoutSchema,
  homepagePreferencesSchema,
  isValidIsoDate,
  nameKey,
  searchKey,
  WALLPAPER_IDS,
  workspaceLayoutSchema,
  type CreateWorkspaceInput,
  type GlobalSearchResult,
  type HomepageShortcut,
  type IndexedResourceItem,
  type MutationResult,
  type ReorderWorkspacesInput,
  type SaveWorkspaceLayoutInput,
  type TodoPriority,
  type UpdateWorkspaceInput,
  type VersionInput,
  type Workspace,
  type WorkspaceBootstrap,
  type WorkspaceIconKey,
  type WorkspaceLayout,
  type WorkspaceSummary,
  type WorkspaceTemplate,
} from '@luypage/contracts';
import { upgradeV1LayoutToV2, widgetsOverlap } from '@luypage/domain';
import { conflict, missing, mutate, statement } from './database';
import { groupsQuery, type GroupRow } from './queries';

export interface WorkspaceRow {
  owner_id: string;
  id: string;
  slug: string;
  name: string;
  name_key: string;
  icon: WorkspaceIconKey;
  template: WorkspaceTemplate;
  position: number;
  is_default: number;
  wallpaper_id: typeof WALLPAPER_IDS[number] | null;
  layout_json: string;
  created_at: string;
  updated_at: string;
  version: number;
}

interface PreviewRow {
  id: string;
  title: string;
  url: string;
  group_id: string | null;
  icon_type: 'auto' | 'builtin';
  icon_key: string | null;
}

export function workspaceSummaryDto(row: WorkspaceRow): WorkspaceSummary {
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    icon: row.icon,
    template: row.template,
    position: row.position,
    isDefault: Boolean(row.is_default),
    wallpaperId: row.wallpaper_id,
    version: row.version,
  };
}

export function parseWorkspaceLayoutLossless(rawJson: string): WorkspaceLayout {
  let rawObj: unknown;
  try {
    rawObj = JSON.parse(rawJson);
  } catch {
    return { version: 2, desktop: null, mobile: null };
  }
  const parsed = workspaceLayoutSchema.safeParse(rawObj);
  if (parsed.success) {
    return parsed.data;
  }
  // Self-healing fallback for legacy / oversized persisted records without discarding valid widgets
  const rec = (rawObj && typeof rawObj === 'object' ? rawObj : {}) as Record<string, unknown>;
  const healProfile = (p: unknown) => {
    if (!p || typeof p !== 'object') return null;
    const prof = p as Record<string, unknown>;
    const rawItems = Array.isArray(prof.items) ? prof.items : [];
    const seenIds = new Set<string>();
    const validItems = [];
    for (const candidate of rawItems) {
      const res = workspaceLayoutSchema.shape.desktop.unwrap().shape.items.element.safeParse(candidate);
      if (res.success && !seenIds.has(res.data.id)) {
        seenIds.add(res.data.id);
        validItems.push(res.data);
      }
    }
    const pinnedOrder = Array.isArray(prof.pinnedOrder)
      ? prof.pinnedOrder.filter((x): x is string => typeof x === 'string')
      : [];
    return { items: validItems, pinnedOrder };
  };
  return {
    version: 2,
    desktop: healProfile(rec.desktop),
    mobile: healProfile(rec.mobile),
  };
}

export function workspaceDto(row: WorkspaceRow): Workspace {
  return {
    ...workspaceSummaryDto(row),
    layout: parseWorkspaceLayoutLossless(row.layout_json),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

export async function ensureDefaultWorkspace(db: D1Database, ownerId: string): Promise<void> {
  const existing = await statement(
    db,
    'SELECT id FROM workspaces WHERE owner_id = ? LIMIT 1',
    ownerId,
  ).first<{ id: string }>();
  if (existing) return;

  const state = await statement(
    db,
    'SELECT homepage_layout, homepage_preferences FROM workspace_state WHERE owner_id = ?',
    ownerId,
  ).first<{ homepage_layout: string; homepage_preferences: string }>();
  if (!state) throw missing();

  const prefs = homepagePreferencesSchema.parse(JSON.parse(state.homepage_preferences));
  const v1Layout = homepageLayoutSchema.parse(JSON.parse(state.homepage_layout));
  const upgradedLayout = workspaceLayoutSchema.parse(upgradeV1LayoutToV2(v1Layout, prefs));
  const now = new Date().toISOString();

  await statement(
    db,
    `INSERT INTO workspaces (
      owner_id, id, slug, name, name_key, icon, template,
      position, is_default, wallpaper_id, layout_json, created_at, updated_at, version
    ) VALUES (?, 'ws-daily', 'daily', '日常', ?, 'home', 'daily', 1024, 1, NULL, ?, ?, ?, 1)
    ON CONFLICT(owner_id, slug) DO NOTHING`,
    ownerId,
    nameKey('日常'),
    JSON.stringify(upgradedLayout),
    now,
    now,
  ).run();
}

export async function listWorkspaces(db: D1Database, ownerId: string): Promise<WorkspaceSummary[]> {
  await ensureDefaultWorkspace(db, ownerId);
  const res = await statement(
    db,
    'SELECT * FROM workspaces WHERE owner_id = ? ORDER BY position ASC, id ASC',
    ownerId,
  ).all<WorkspaceRow>();
  return res.results.map(workspaceSummaryDto);
}

export async function getWorkspaceBootstrap(
  db: D1Database,
  ownerId: string,
  slugOrId?: string,
  todayDate?: string,
): Promise<WorkspaceBootstrap> {
  await ensureDefaultWorkspace(db, ownerId);
  const today = todayDate && isValidIsoDate(todayDate) ? todayDate : new Date().toISOString().slice(0, 10);

  const results = await db.batch([
    statement(db, 'SELECT data_revision, homepage_preferences FROM workspace_state WHERE owner_id = ?', ownerId),
    statement(db, 'SELECT * FROM workspaces WHERE owner_id = ? ORDER BY position ASC, id ASC', ownerId),
    statement(db, groupsQuery, ownerId),
    statement(
      db,
      `SELECT count(*) AS active,
              count(CASE WHEN pinned = 1 THEN 1 END) AS pinned,
              count(CASE WHEN group_id IS NULL THEN 1 END) AS ungrouped
       FROM bookmarks WHERE owner_id = ? AND deleted_at IS NULL`,
      ownerId,
    ),
    statement(
      db,
      `SELECT id, title, url, group_id, icon_type, icon_key FROM (
        SELECT id, title, url, group_id, icon_type, icon_key,
          row_number() OVER (PARTITION BY group_id ORDER BY position, id) AS slot
        FROM bookmarks WHERE owner_id = ? AND deleted_at IS NULL
      ) WHERE slot <= 4 ORDER BY group_id, slot`,
      ownerId,
    ),
    statement(
      db,
      'SELECT id FROM bookmarks WHERE owner_id = ? AND pinned = 1 AND deleted_at IS NULL ORDER BY pinned_position, id',
      ownerId,
    ),
    statement(
      db,
      `SELECT
        count(CASE WHEN completed = 0 THEN 1 END) AS pending_todos,
        count(CASE WHEN completed = 0 AND due_date IS NOT NULL AND due_date < ? THEN 1 END) AS overdue_todos
       FROM todos WHERE owner_id = ?`,
      today,
      ownerId,
    ),
    statement(
      db,
      'SELECT DISTINCT due_date FROM todos WHERE owner_id = ? AND completed = 0 AND due_date IS NOT NULL ORDER BY due_date ASC LIMIT 366',
      ownerId,
    ),
    statement(db, 'SELECT count(*) AS memo_count FROM memos WHERE owner_id = ?', ownerId),
    statement(
      db,
      'SELECT count(*) AS unread_inbox FROM inbox_items WHERE owner_id = ? AND archived_at IS NULL AND read_at IS NULL',
      ownerId,
    ),
  ]);

  const state = results[0]!.results[0] as { data_revision: number; homepage_preferences: string } | undefined;
  if (!state) throw missing();

  const workspaceRows = results[1]!.results as unknown as WorkspaceRow[];
  const targetRow =
    (slugOrId
      ? workspaceRows.find(w => w.slug === slugOrId || w.id === slugOrId)
      : undefined) ??
    workspaceRows.find(w => Boolean(w.is_default)) ??
    workspaceRows[0];
  if (!targetRow) throw missing();

  const groups = results[2]!.results as unknown as GroupRow[];
  const bmCounts = results[3]!.results[0] as { active: number; pinned: number; ungrouped: number };
  const previews = new Map<string | null, HomepageShortcut[]>();
  for (const row of results[4]!.results as unknown as PreviewRow[]) {
    const list = previews.get(row.group_id) ?? [];
    list.push({ id: row.id, title: row.title, url: row.url, icon: { type: row.icon_type, key: row.icon_key } });
    previews.set(row.group_id, list);
  }

  const todoCounts = results[6]!.results[0] as { pending_todos: number; overdue_todos: number };
  const dueDates = (results[7]!.results as { due_date: string }[]).map(r => r.due_date);
  const memoCount = (results[8]!.results[0] as { memo_count: number }).memo_count;
  const unreadInbox = (results[9]!.results[0] as { unread_inbox: number } | undefined)?.unread_inbox ?? 0;

  return {
    revision: state.data_revision,
    workspaces: workspaceRows.map(workspaceSummaryDto),
    activeWorkspace: workspaceDto(targetRow),
    preferences: homepagePreferencesSchema.parse(JSON.parse(state.homepage_preferences)),
    pinnedIds: (results[5]!.results as { id: string }[]).map(r => r.id),
    counts: {
      active: bmCounts.active,
      pinned: bmCounts.pinned,
      pendingTodos: todoCounts.pending_todos,
      overdueTodos: todoCounts.overdue_todos,
      memos: memoCount,
      unreadInbox,
    },
    folders: [
      ...groups.map(group => ({
        id: group.id,
        name: group.name,
        count: group.count,
        preview: previews.get(group.id) ?? [],
      })),
      { id: null, name: '未分组', count: bmCounts.ungrouped, preview: previews.get(null) ?? [] },
    ],
    todoDueDates: dueDates,
  };
}

function generateSlugCandidate(template: WorkspaceTemplate, existingSlugs: Set<string>): string {
  const base = template === 'blank' ? 'space' : template;
  if (!existingSlugs.has(base)) return base;
  for (let i = 2; i < 100; i++) {
    const candidate = `${base}-${i}`;
    if (!existingSlugs.has(candidate)) return candidate;
  }
  return `ws-${crypto.randomUUID().slice(0, 8)}`;
}

export async function createWorkspace(
  db: D1Database,
  ownerId: string,
  input: CreateWorkspaceInput,
): Promise<MutationResult<Workspace>> {
  await ensureDefaultWorkspace(db, ownerId);
  return mutate(db, ownerId, input.operationId, ['workspace.create', input], async state => {
    const rowsRes = await statement(
      db,
      'SELECT * FROM workspaces WHERE owner_id = ? ORDER BY position ASC, id ASC',
      ownerId,
    ).all<WorkspaceRow>();
    const existing = rowsRes.results;
    if (existing.length >= 24) {
      throw new AppError('LIMIT_EXCEEDED', '工作空间数量已达上限（最多 24 个）。', 422);
    }

    const key = nameKey(input.name);
    if (existing.some(w => w.name_key === key)) {
      throw new AppError('DUPLICATE_NAME', '已存在同名工作空间。', 409);
    }

    const slugSet = new Set(existing.map(w => w.slug));
    const slug = input.slug ?? generateSlugCandidate(input.template, slugSet);
    if (slugSet.has(slug)) {
      throw new AppError('DUPLICATE_SLUG', '该工作空间标识已被占用。', 409);
    }

    const id = `ws-${crypto.randomUUID().slice(0, 12)}`;
    const now = new Date().toISOString();
    const maxPos = existing.reduce((max, w) => Math.max(max, w.position), 0);
    const position = maxPos + 1024;
    const layout: WorkspaceLayout = { version: 2, desktop: null, mobile: null };
    const isDefault = input.isDefault || existing.length === 0;

    const stmts: D1PreparedStatement[] = [];
    if (isDefault) {
      stmts.push(
        statement(
          db,
          'UPDATE workspaces SET is_default = 0, updated_at = ?, version = version + 1 WHERE owner_id = ? AND is_default = 1',
          now,
          ownerId,
        ),
      );
    }
    stmts.push(
      statement(
        db,
        `INSERT INTO workspaces (
          owner_id, id, slug, name, name_key, icon, template,
          position, is_default, wallpaper_id, layout_json, created_at, updated_at, version
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`,
        ownerId,
        id,
        slug,
        input.name,
        key,
        input.icon,
        input.template,
        position,
        Number(isDefault),
        input.wallpaperId,
        JSON.stringify(layout),
        now,
        now,
      ),
    );

    const created: Workspace = {
      id,
      slug,
      name: input.name,
      icon: input.icon,
      template: input.template,
      position,
      isDefault,
      wallpaperId: input.wallpaperId,
      layout,
      createdAt: now,
      updatedAt: now,
      version: 1,
    };

    return {
      statements: stmts,
      result: { data: created, revision: state.data_revision + 1 },
    };
  });
}

export async function updateWorkspace(
  db: D1Database,
  ownerId: string,
  id: string,
  input: UpdateWorkspaceInput,
): Promise<MutationResult<Workspace>> {
  await ensureDefaultWorkspace(db, ownerId);
  return mutate(db, ownerId, input.operationId, ['workspace.update', id, input], async state => {
    const rowsRes = await statement(
      db,
      'SELECT * FROM workspaces WHERE owner_id = ? ORDER BY position ASC, id ASC',
      ownerId,
    ).all<WorkspaceRow>();
    const existing = rowsRes.results;
    const row = existing.find(w => w.id === id);
    if (!row) throw missing();
    if (row.version !== input.version) throw conflict();

    const name = input.name ?? row.name;
    const key = nameKey(name);
    if (existing.some(w => w.id !== id && w.name_key === key)) {
      throw new AppError('DUPLICATE_NAME', '已存在同名工作空间。', 409);
    }

    const icon = input.icon ?? row.icon;
    const wallpaperId = input.wallpaperId === undefined ? row.wallpaper_id : input.wallpaperId;
    const isDefault =
      input.isDefault === undefined
        ? Boolean(row.is_default)
        : input.isDefault || Boolean(row.is_default); // Cannot unset default directly without choosing another default
    const now = new Date().toISOString();

    const stmts: D1PreparedStatement[] = [];
    if (input.isDefault === true && !row.is_default) {
      stmts.push(
        statement(
          db,
          'UPDATE workspaces SET is_default = 0, updated_at = ?, version = version + 1 WHERE owner_id = ? AND is_default = 1',
          now,
          ownerId,
        ),
      );
    }
    stmts.push(
      statement(
        db,
        `UPDATE workspaces
         SET name = ?, name_key = ?, icon = ?, wallpaper_id = ?, is_default = ?, updated_at = ?, version = version + 1
         WHERE owner_id = ? AND id = ?`,
        name,
        key,
        icon,
        wallpaperId,
        Number(isDefault),
        now,
        ownerId,
        id,
      ),
    );

    const updated: Workspace = {
      ...workspaceDto(row),
      name,
      icon,
      wallpaperId,
      isDefault,
      updatedAt: now,
      version: row.version + 1,
    };

    return {
      statements: stmts,
      result: { data: updated, revision: state.data_revision + 1 },
    };
  });
}

export async function reorderWorkspaces(
  db: D1Database,
  ownerId: string,
  input: ReorderWorkspacesInput,
): Promise<MutationResult<WorkspaceSummary[]>> {
  await ensureDefaultWorkspace(db, ownerId);
  return mutate(
    db,
    ownerId,
    input.operationId,
    ['workspace.reorder', input],
    async state => {
      const rowsRes = await statement(
        db,
        'SELECT * FROM workspaces WHERE owner_id = ? ORDER BY position ASC, id ASC',
        ownerId,
      ).all<WorkspaceRow>();
      const byId = new Map(rowsRes.results.map(r => [r.id, r]));
      if (byId.size !== input.workspaceIds.length || input.workspaceIds.some(id => !byId.has(id))) {
        throw new AppError('INVALID_WORKSPACE_LIST', '工作空间列表已变化，请刷新后重试。', 409);
      }

      const now = new Date().toISOString();
      const stmts: D1PreparedStatement[] = [];
      const summaries: WorkspaceSummary[] = [];
      input.workspaceIds.forEach((id, index) => {
        const row = byId.get(id)!;
        const position = (index + 1) * 1024;
        const nextVersion = row.position !== position ? row.version + 1 : row.version;
        if (row.position !== position) {
          stmts.push(
            statement(
              db,
              'UPDATE workspaces SET position = ?, updated_at = ?, version = version + 1 WHERE owner_id = ? AND id = ?',
              position,
              now,
              ownerId,
              id,
            ),
          );
        }
        summaries.push({ ...workspaceSummaryDto(row), position, version: nextVersion });
      });

      return {
        statements: stmts,
        result: { data: summaries, revision: state.data_revision + 1 },
      };
    },
    input.baseRevision,
  );
}

export async function saveWorkspaceLayout(
  db: D1Database,
  ownerId: string,
  workspaceId: string,
  input: SaveWorkspaceLayoutInput,
): Promise<MutationResult<WorkspaceLayout>> {
  await ensureDefaultWorkspace(db, ownerId);
  return mutate(
    db,
    ownerId,
    input.operationId,
    ['workspace.layout', workspaceId, input],
    async state => {
      const results = await db.batch([
        statement(db, 'SELECT * FROM workspaces WHERE owner_id = ? AND id = ?', ownerId, workspaceId),
        statement(db, 'SELECT id FROM groups WHERE owner_id = ?', ownerId),
        statement(db, 'SELECT id FROM bookmarks WHERE owner_id = ? AND pinned = 1 AND deleted_at IS NULL', ownerId),
      ]);

      const row = results[0]!.results[0] as WorkspaceRow | undefined;
      if (!row) throw missing();

      const validGroups = new Set((results[1]!.results as { id: string }[]).map(r => r.id));
      const validPins = new Set((results[2]!.results as { id: string }[]).map(r => r.id));

      const { items, pinnedOrder } = input.profile;
      for (const item of items) {
        if (item.type === 'bookmarks.folder') {
          const gid = item.config?.groupId ?? null;
          if (gid !== null && !validGroups.has(gid)) {
            throw new AppError('INVALID_LAYOUT_REFERENCE', '部分分组文件夹已被删除，请刷新布局后重试。', 409);
          }
        }
      }
      if (pinnedOrder.some(id => !validPins.has(id))) {
        throw new AppError('INVALID_LAYOUT_REFERENCE', '部分常用网站已变更，请刷新布局后重试。', 409);
      }

      for (let i = 0; i < items.length; i++) {
        for (let j = i + 1; j < items.length; j++) {
          if (widgetsOverlap(items[i]!, items[j]!)) {
            throw new AppError('VALIDATION_ERROR', '工作空间组件不能重叠。', 422);
          }
        }
      }

      const currentLayout = parseWorkspaceLayoutLossless(row.layout_json);
      const existingDeviceProfile = currentLayout[input.device];
      let nextProfile =
        input.profile.pinnedSlots === undefined &&
        existingDeviceProfile?.pinnedSlots &&
        JSON.stringify(existingDeviceProfile.pinnedOrder) === JSON.stringify(pinnedOrder)
          ? { ...input.profile, pinnedSlots: existingDeviceProfile.pinnedSlots }
          : input.profile;

      if (nextProfile.pinnedSizes === undefined && existingDeviceProfile?.pinnedSizes) {
        const pinSet = new Set(pinnedOrder);
        nextProfile = {
          ...nextProfile,
          pinnedSizes: Object.fromEntries(
            Object.entries(existingDeviceProfile.pinnedSizes).filter(([id]) => pinSet.has(id)),
          ),
        };
      }

      const nextLayout: WorkspaceLayout = {
        ...currentLayout,
        [input.device]: nextProfile,
      };
      const now = new Date().toISOString();

      return {
        statements: [
          statement(
            db,
            'UPDATE workspaces SET layout_json = ?, updated_at = ?, version = version + 1 WHERE owner_id = ? AND id = ?',
            JSON.stringify(nextLayout),
            now,
            ownerId,
            workspaceId,
          ),
        ],
        result: { data: nextLayout, revision: state.data_revision + 1 },
      };
    },
    input.baseRevision,
  );
}

export async function deleteWorkspace(
  db: D1Database,
  ownerId: string,
  id: string,
  input: VersionInput,
): Promise<MutationResult<{ nextDefaultId: string }>> {
  await ensureDefaultWorkspace(db, ownerId);
  return mutate(db, ownerId, input.operationId, ['workspace.delete', id, input], async state => {
    const rowsRes = await statement(
      db,
      'SELECT * FROM workspaces WHERE owner_id = ? ORDER BY position ASC, id ASC',
      ownerId,
    ).all<WorkspaceRow>();
    const existing = rowsRes.results;
    const target = existing.find(w => w.id === id);
    if (!target) throw missing();
    if (target.version !== input.version) throw conflict();
    if (existing.length <= 1) {
      throw new AppError('LAST_WORKSPACE', '至少需要保留一个工作空间。', 422);
    }

    const remaining = existing.filter(w => w.id !== id);
    const currentDefault = remaining.find(w => Boolean(w.is_default));
    const fallbackDefault = currentDefault ?? remaining[0]!;
    const stmts: D1PreparedStatement[] = [
      statement(db, 'DELETE FROM workspaces WHERE owner_id = ? AND id = ?', ownerId, id),
    ];
    if (!currentDefault) {
      stmts.push(
        statement(
          db,
          'UPDATE workspaces SET is_default = 1, updated_at = ?, version = version + 1 WHERE owner_id = ? AND id = ?',
          new Date().toISOString(),
          ownerId,
          fallbackDefault.id,
        ),
      );
    }

    return {
      statements: stmts,
      result: { data: { nextDefaultId: fallbackDefault.id }, revision: state.data_revision + 1 },
    };
  });
}

export async function searchGlobalWorkspace(
  db: D1Database,
  ownerId: string,
  rawQuery = '',
): Promise<GlobalSearchResult> {
  const words = searchKey(rawQuery).trim().split(/\s+/u).filter(Boolean).slice(0, 20);

  if (words.length === 0) {
    const results = await db.batch([
      statement(
        db,
        `SELECT id, title, url, note, group_id, pinned, icon_type, icon_key
         FROM bookmarks
         WHERE owner_id = ? AND deleted_at IS NULL
         ORDER BY pinned DESC, updated_at DESC, id ASC
         LIMIT 12`,
        ownerId,
      ),
      statement(
        db,
        `SELECT id, title, content, pinned, updated_at
         FROM memos
         WHERE owner_id = ?
         ORDER BY pinned DESC, updated_at DESC, id ASC
         LIMIT 8`,
        ownerId,
      ),
      statement(
        db,
        `SELECT id, title, priority, due_date, completed, pinned
         FROM todos
         WHERE owner_id = ? AND completed = 0
         ORDER BY pinned DESC, CASE WHEN priority = 'high' THEN 0 ELSE 1 END ASC, due_date ASC, updated_at DESC
         LIMIT 8`,
        ownerId,
      ),
      statement(
        db,
        `SELECT id, source, resource_type, title, subtitle, target_url, target_view
         FROM resource_index
         WHERE owner_id = ?
         ORDER BY updated_at DESC, id ASC
         LIMIT 12`,
        ownerId,
      ),
    ]);

    return mapSearchRows(results);
  }

  const wordsJson = JSON.stringify(words);
  const results = await db.batch([
    statement(
      db,
      `SELECT id, title, url, note, group_id, pinned, icon_type, icon_key
       FROM bookmarks b
       WHERE b.owner_id = ? AND b.deleted_at IS NULL
         AND NOT EXISTS (SELECT 1 FROM json_each(?) word WHERE instr(b.search_key, word.value) = 0)
       ORDER BY b.pinned DESC, b.updated_at DESC, b.id ASC
       LIMIT 16`,
      ownerId,
      wordsJson,
    ),
    statement(
      db,
      `SELECT id, title, content, pinned, updated_at
       FROM memos m
       WHERE m.owner_id = ?
         AND NOT EXISTS (SELECT 1 FROM json_each(?) word WHERE instr(m.search_key, word.value) = 0)
       ORDER BY m.pinned DESC, m.updated_at DESC, m.id ASC
       LIMIT 10`,
      ownerId,
      wordsJson,
    ),
    statement(
      db,
      `SELECT id, title, priority, due_date, completed, pinned
       FROM todos t
       WHERE t.owner_id = ?
         AND NOT EXISTS (SELECT 1 FROM json_each(?) word WHERE instr(t.search_key, word.value) = 0)
       ORDER BY t.completed ASC, t.pinned DESC, t.updated_at DESC, t.id ASC
       LIMIT 10`,
      ownerId,
      wordsJson,
    ),
    statement(
      db,
      `SELECT id, source, resource_type, title, subtitle, target_url, target_view
       FROM resource_index r
       WHERE r.owner_id = ?
         AND NOT EXISTS (SELECT 1 FROM json_each(?) word WHERE instr(r.search_key, word.value) = 0)
       ORDER BY r.updated_at DESC, r.id ASC
       LIMIT 16`,
      ownerId,
      wordsJson,
    ),
  ]);

  return mapSearchRows(results);
}

function mapSearchRows(results: D1Result<unknown>[]): GlobalSearchResult {
  const bmRows = results[0]!.results as {
    id: string;
    title: string;
    url: string;
    note: string;
    group_id: string | null;
    pinned: number;
    icon_type: 'auto' | 'builtin';
    icon_key: string | null;
  }[];
  const memoRows = results[1]!.results as {
    id: string;
    title: string;
    content: string;
    pinned: number;
    updated_at: string;
  }[];
  const todoRows = results[2]!.results as {
    id: string;
    title: string;
    priority: TodoPriority;
    due_date: string | null;
    completed: number;
    pinned: number;
  }[];
  const resourceRows = (results[3]?.results ?? []) as {
    id: string;
    source: IndexedResourceItem['source'];
    resource_type: IndexedResourceItem['resourceType'];
    title: string;
    subtitle: string;
    target_url: string | null;
    target_view: IndexedResourceItem['targetView'];
  }[];

  return {
    bookmarks: bmRows.map(row => ({
      id: row.id,
      title: row.title,
      url: row.url,
      note: row.note,
      groupId: row.group_id,
      pinned: Boolean(row.pinned),
      icon: { type: row.icon_type, key: row.icon_key },
    })),
    memos: memoRows.map(row => ({
      id: row.id,
      title: row.title,
      content: row.content.slice(0, 160),
      pinned: Boolean(row.pinned),
      updatedAt: row.updated_at,
    })),
    todos: todoRows.map(row => ({
      id: row.id,
      title: row.title,
      priority: row.priority,
      dueDate: row.due_date,
      completed: Boolean(row.completed),
      pinned: Boolean(row.pinned),
    })),
    resources: resourceRows.map(row => ({
      id: row.id,
      source: row.source,
      resourceType: row.resource_type,
      title: row.title,
      subtitle: row.subtitle,
      targetUrl: row.target_url,
      targetView: row.target_view,
    })),
  };
}
