import { desc, sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, primaryKey, sqliteTable, text, unique } from 'drizzle-orm/sqlite-core';
import { DEFAULT_PREFERENCES, DEFAULT_HOMEPAGE_PREFERENCES, DEFAULT_HOMEPAGE_LAYOUT, DEFAULT_WORKSPACE_LAYOUT, type ConnectionAuthMode, type ConnectionStatus, type HomepageLayout, type HubTargetView, type InboxSeverity, type InboxSource, type IndexedResourceItem, type LayoutPreferences, type HomepagePreferences, type ServiceConnectionConfig, type ServiceCredentialSummary, type ServiceProvider, type TodoPriority, type WorkspaceIconKey, type WorkspaceLayout, type WorkspaceTemplate } from '@luypage/contracts';

export const users = sqliteTable('users', {
  id: text('id').primaryKey(), createdAt: text('created_at').notNull(),
});
export const authIdentities = sqliteTable('auth_identities', {
  provider: text('provider').notNull(), issuer: text('issuer').notNull(), subject: text('subject').notNull(),
  ownerId: text('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  displayName: text('display_name').notNull(),
}, t => [primaryKey({ columns: [t.provider, t.issuer, t.subject] }), index('auth_identities_owner').on(t.ownerId)]);
export const workspaceState = sqliteTable('workspace_state', {
  ownerId: text('owner_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  dataRevision: integer('data_revision').notNull().default(0),
  preferences: text('preferences', { mode: 'json' }).$type<LayoutPreferences>().notNull().default(DEFAULT_PREFERENCES),
  homepageLayout: text('homepage_layout', { mode: 'json' }).$type<HomepageLayout>().notNull().default(DEFAULT_HOMEPAGE_LAYOUT),
  homepagePreferences: text('homepage_preferences', { mode: 'json' }).$type<HomepagePreferences>().notNull().default(DEFAULT_HOMEPAGE_PREFERENCES),
}, t => [check('revision_nonnegative', sql`${t.dataRevision} >= 0`), check('preferences_json', sql`json_valid(${t.preferences})`), check('homepage_layout_json', sql`json_valid(${t.homepageLayout})`), check('homepage_preferences_json', sql`json_valid(${t.homepagePreferences})`)]);
export const groups = sqliteTable('groups', {
  ownerId: text('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  id: text('id').notNull(), name: text('name').notNull(), nameKey: text('name_key').notNull(),
  position: integer('position').notNull(), createdAt: text('created_at').notNull(), version: integer('version').notNull().default(1),
}, t => [primaryKey({ columns: [t.ownerId, t.id] }), unique().on(t.ownerId, t.nameKey),
  index('groups_order').on(t.ownerId, t.position, t.id), check('group_version_positive', sql`${t.version} > 0`),
  check('group_position_safe', sql`${t.position} BETWEEN 0 AND 9007199254740991`)]);
export const tags = sqliteTable('tags', {
  ownerId: text('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  id: text('id').notNull(), name: text('name').notNull(), nameKey: text('name_key').notNull(),
  createdAt: text('created_at').notNull(), version: integer('version').notNull().default(1),
}, t => [primaryKey({ columns: [t.ownerId, t.id] }), unique().on(t.ownerId, t.nameKey), check('tag_version_positive', sql`${t.version} > 0`)]);
export const bookmarks = sqliteTable('bookmarks', {
  ownerId: text('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }), id: text('id').notNull(),
  url: text('url').notNull(), normalizedUrl: text('normalized_url').notNull(), title: text('title').notNull(),
  titleKey: text('title_key').notNull(), note: text('note').notNull(), searchKey: text('search_key').notNull(), groupId: text('group_id'),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false), position: integer('position').notNull(),
  pinnedPosition: integer('pinned_position').notNull(), iconType: text('icon_type', { enum: ['auto', 'builtin'] }).notNull(), iconKey: text('icon_key'),
  createdAt: text('created_at').notNull(), updatedAt: text('updated_at').notNull(), deletedAt: text('deleted_at'),
  version: integer('version').notNull().default(1),
}, t => [primaryKey({ columns: [t.ownerId, t.id] }), unique().on(t.ownerId, t.normalizedUrl),
  foreignKey({ columns: [t.ownerId, t.groupId], foreignColumns: [groups.ownerId, groups.id] }),
  index('bookmarks_group_order').on(t.ownerId, t.deletedAt, t.groupId, t.position, t.id),
  index('bookmarks_pinned_order').on(t.ownerId, t.deletedAt, t.pinned, t.pinnedPosition, t.id),
  index('bookmarks_created').on(t.ownerId, t.deletedAt, t.pinned, t.createdAt, t.id),
  index('bookmarks_updated').on(t.ownerId, t.deletedAt, t.pinned, t.updatedAt, t.id),
  index('bookmarks_title').on(t.ownerId, t.deletedAt, t.pinned, t.titleKey, t.id),
  check('bookmark_version_positive', sql`${t.version} > 0`), check('pinned_boolean', sql`${t.pinned} IN (0, 1)`),
  check('icon_type_valid', sql`${t.iconType} IN ('auto', 'builtin')`),
  check('bookmark_position_safe', sql`${t.position} BETWEEN 0 AND 9007199254740991`),
  check('pinned_position_safe', sql`${t.pinnedPosition} BETWEEN 0 AND 9007199254740991`)]);
export const bookmarkTags = sqliteTable('bookmark_tags', {
  ownerId: text('owner_id').notNull(), bookmarkId: text('bookmark_id').notNull(), tagId: text('tag_id').notNull(),
}, t => [primaryKey({ columns: [t.ownerId, t.bookmarkId, t.tagId] }),
  foreignKey({ columns: [t.ownerId, t.bookmarkId], foreignColumns: [bookmarks.ownerId, bookmarks.id] }).onDelete('cascade'),
  foreignKey({ columns: [t.ownerId, t.tagId], foreignColumns: [tags.ownerId, tags.id] }).onDelete('cascade'),
  index('bookmark_tags_tag').on(t.ownerId, t.tagId, t.bookmarkId)]);
export const mutationReceipts = sqliteTable('mutation_receipts', {
  ownerId: text('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }), operationId: text('operation_id').notNull(),
  requestHash: text('request_hash').notNull(), responseJson: text('response_json').notNull(), createdAt: text('created_at').notNull(),
}, t => [primaryKey({ columns: [t.ownerId, t.operationId] }), check('receipt_json', sql`json_valid(${t.responseJson})`)]);
export const mutationGuards = sqliteTable('mutation_guards', {
  id: text('id').primaryKey(), passed: integer('passed').notNull(),
}, t => [check('guard_passed', sql`${t.passed} = 1`)]);
export const aiSettings = sqliteTable('ai_settings', {
  ownerId: text('owner_id').primaryKey().references(() => users.id, { onDelete: 'cascade' }),
  baseUrl: text('base_url').notNull(),
  apiKey: text('api_key').notNull(),
  model: text('model').notNull(),
  updatedAt: text('updated_at').notNull(),
});
export const memos = sqliteTable('memos', {
  ownerId: text('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  id: text('id').notNull(),
  title: text('title').notNull(),
  content: text('content').notNull(),
  searchKey: text('search_key').notNull(),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  version: integer('version').notNull().default(1),
}, t => [
  primaryKey({ columns: [t.ownerId, t.id] }),
  index('memos_list_order').on(t.ownerId, desc(t.pinned), desc(t.updatedAt), t.id),
  check('memo_pinned_boolean', sql`${t.pinned} IN (0, 1)`),
  check('memo_version_positive', sql`${t.version} > 0`),
]);

export const workspaces = sqliteTable('workspaces', {
  ownerId: text('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  id: text('id').notNull(),
  slug: text('slug').notNull(),
  name: text('name').notNull(),
  nameKey: text('name_key').notNull(),
  icon: text('icon').$type<WorkspaceIconKey>().notNull().default('home'),
  template: text('template').$type<WorkspaceTemplate>().notNull().default('daily'),
  position: integer('position').notNull(),
  isDefault: integer('is_default', { mode: 'boolean' }).notNull().default(false),
  wallpaperId: text('wallpaper_id'),
  layoutJson: text('layout_json', { mode: 'json' }).$type<WorkspaceLayout>().notNull().default(DEFAULT_WORKSPACE_LAYOUT),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  version: integer('version').notNull().default(1),
}, t => [
  primaryKey({ columns: [t.ownerId, t.id] }),
  unique().on(t.ownerId, t.slug),
  unique().on(t.ownerId, t.nameKey),
  index('workspaces_order').on(t.ownerId, t.position, t.id),
  check('workspace_position_safe', sql`${t.position} BETWEEN 0 AND 9007199254740991`),
  check('workspace_default_boolean', sql`${t.isDefault} IN (0, 1)`),
  check('workspace_layout_json', sql`json_valid(${t.layoutJson})`),
  check('workspace_version_positive', sql`${t.version} > 0`),
]);

export const todos = sqliteTable('todos', {
  ownerId: text('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  id: text('id').notNull(),
  title: text('title').notNull(),
  note: text('note').notNull().default(''),
  searchKey: text('search_key').notNull(),
  priority: text('priority').$type<TodoPriority>().notNull().default('normal'),
  dueDate: text('due_date'),
  pinned: integer('pinned', { mode: 'boolean' }).notNull().default(false),
  completed: integer('completed', { mode: 'boolean' }).notNull().default(false),
  completedAt: text('completed_at'),
  position: integer('position').notNull().default(0),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  version: integer('version').notNull().default(1),
}, t => [
  primaryKey({ columns: [t.ownerId, t.id] }),
  index('todos_pending_order').on(t.ownerId, t.completed, desc(t.pinned), t.dueDate, desc(t.updatedAt), t.id),
  index('todos_due_date').on(t.ownerId, t.completed, t.dueDate),
  check('todo_priority_valid', sql`${t.priority} IN ('normal', 'high')`),
  check('todo_pinned_boolean', sql`${t.pinned} IN (0, 1)`),
  check('todo_completed_boolean', sql`${t.completed} IN (0, 1)`),
  check('todo_position_safe', sql`${t.position} BETWEEN 0 AND 9007199254740991`),
  check('todo_version_positive', sql`${t.version} > 0`),
]);

export const serviceConnections = sqliteTable('service_connections', {
  ownerId: text('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  id: text('id').notNull(),
  instanceUid: text('instance_uid').notNull(),
  syncSeq: integer('sync_seq').notNull().default(0),
  provider: text('provider').$type<ServiceProvider>().notNull(),
  name: text('name').notNull(),
  baseUrl: text('base_url').notNull(),
  browserUrl: text('browser_url').notNull(),
  authMode: text('auth_mode').$type<ConnectionAuthMode>().notNull().default('none'),
  configJson: text('config_json', { mode: 'json' }).$type<ServiceConnectionConfig>().notNull().default({}),
  encryptedCredentials: text('encrypted_credentials'),
  credentialFlagsJson: text('credential_flags_json', { mode: 'json' }).$type<ServiceCredentialSummary>().notNull(),
  enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
  pollIntervalSec: integer('poll_interval_sec').notNull().default(120),
  lastSyncAt: text('last_sync_at'),
  lastStatus: text('last_status').$type<ConnectionStatus>().notNull().default('idle'),
  lastError: text('last_error'),
  createdAt: text('created_at').notNull(),
  updatedAt: text('updated_at').notNull(),
  version: integer('version').notNull().default(1),
}, t => [
  primaryKey({ columns: [t.ownerId, t.id] }),
  index('service_connections_provider').on(t.ownerId, t.provider, t.id),
  check('service_connection_sync_seq_nonnegative', sql`${t.syncSeq} >= 0`),
]);

export const serviceSnapshots = sqliteTable('service_snapshots', {
  ownerId: text('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  connectionId: text('connection_id').notNull(),
  provider: text('provider').$type<ServiceProvider>().notNull(),
  payloadJson: text('payload_json').notNull(),
  fetchedAt: text('fetched_at').notNull(),
}, t => [
  primaryKey({ columns: [t.ownerId, t.connectionId] }),
  foreignKey({ columns: [t.ownerId, t.connectionId], foreignColumns: [serviceConnections.ownerId, serviceConnections.id] }).onDelete('cascade'),
]);

export const inboxItems = sqliteTable('inbox_items', {
  ownerId: text('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  id: text('id').notNull(),
  source: text('source').$type<InboxSource>().notNull(),
  dedupKey: text('dedup_key').notNull(),
  severity: text('severity').$type<InboxSeverity>().notNull(),
  title: text('title').notNull(),
  summary: text('summary').notNull(),
  targetUrl: text('target_url'),
  targetView: text('target_view').$type<HubTargetView>(),
  readAt: text('read_at'),
  archivedAt: text('archived_at'),
  archivedReason: text('archived_reason').$type<'manual' | 'auto'>(),
  firstSeenAt: text('first_seen_at').notNull(),
  lastSeenAt: text('last_seen_at').notNull(),
}, t => [
  primaryKey({ columns: [t.ownerId, t.id] }),
  unique().on(t.ownerId, t.dedupKey),
  index('inbox_list_order').on(t.ownerId, t.archivedAt, t.readAt, desc(t.lastSeenAt), t.id),
]);

export const resourceIndex = sqliteTable('resource_index', {
  ownerId: text('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  id: text('id').notNull(),
  source: text('source').$type<IndexedResourceItem['source']>().notNull(),
  resourceType: text('resource_type').$type<IndexedResourceItem['resourceType']>().notNull(),
  title: text('title').notNull(),
  subtitle: text('subtitle').notNull(),
  searchKey: text('search_key').notNull(),
  targetUrl: text('target_url'),
  targetView: text('target_view').$type<IndexedResourceItem['targetView']>().notNull(),
  updatedAt: text('updated_at').notNull(),
}, t => [
  primaryKey({ columns: [t.ownerId, t.id] }),
  index('resource_index_source').on(t.ownerId, t.source, t.resourceType),
]);

export const githubWorkflowFailures = sqliteTable('github_workflow_failures', {
  ownerId: text('owner_id').notNull().references(() => users.id, { onDelete: 'cascade' }),
  repoFullName: text('repo_full_name').notNull(),
  branch: text('branch').notNull(),
  workflowKey: text('workflow_key').notNull(),
  workflowName: text('workflow_name').notNull(),
  failedRunId: integer('failed_run_id'),
  failedAt: text('failed_at'),
  htmlUrl: text('html_url'),
  updatedAt: text('updated_at').notNull(),
}, t => [
  primaryKey({ columns: [t.ownerId, t.repoFullName, t.branch, t.workflowKey] }),
  index('github_workflow_failures_repo').on(t.ownerId, t.repoFullName, t.branch),
]);
