import { mkdirSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { DatabaseSync, type SQLInputValue } from 'node:sqlite';

function normalizeParam(value: unknown): SQLInputValue {
  if (value === undefined || value === null) return null;
  if (typeof value === 'boolean') return value ? 1 : 0;
  if (typeof value === 'number' || typeof value === 'string' || typeof value === 'bigint') {
    return value;
  }
  if (value instanceof Uint8Array) return value;
  return JSON.stringify(value);
}

function makeD1Meta(changes = 0, lastRowId = 0, duration = 0): D1Meta & Record<string, unknown> {
  return {
    duration,
    size_after: 0,
    rows_read: 0,
    rows_written: changes,
    last_row_id: lastRowId,
    changed_db: changes > 0,
    changes,
  };
}

class SqlitePreparedStatement {
  private readonly boundValues: SQLInputValue[];

  constructor(
    private readonly sqlite: DatabaseSync,
    private readonly sqlText: string,
    values: SQLInputValue[] = [],
  ) {
    this.boundValues = values;
  }

  bind(...values: unknown[]): D1PreparedStatement {
    return new SqlitePreparedStatement(
      this.sqlite,
      this.sqlText,
      values.map(normalizeParam),
    ) as unknown as D1PreparedStatement;
  }

  executeSync<T = Record<string, unknown>>(): D1Result<T> {
    const started = performance.now();
    const stmt = this.sqlite.prepare(this.sqlText);
    const hasColumns = stmt.columns().length > 0;
    if (hasColumns) {
      const rawRows = stmt.all(...this.boundValues) as Record<string, unknown>[];
      const results = rawRows.map(row => ({ ...row }) as T);
      return {
        results,
        success: true,
        meta: makeD1Meta(results.length, 0, performance.now() - started),
      };
    }
    const info = stmt.run(...this.boundValues);
    const changes = Number(info.changes ?? 0);
    const lastRowId = Number(info.lastInsertRowid ?? 0);
    return {
      results: [],
      success: true,
      meta: makeD1Meta(changes, lastRowId, performance.now() - started),
    };
  }

  async first<T = Record<string, unknown>>(colName?: string): Promise<T | null> {
    const res = this.executeSync<Record<string, unknown>>();
    const firstRow = res.results[0];
    if (!firstRow) return null;
    if (colName !== undefined) {
      const val = firstRow[colName];
      return (val === undefined ? null : val) as T | null;
    }
    return firstRow as unknown as T;
  }

  async run<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.executeSync<T>();
  }

  async all<T = Record<string, unknown>>(): Promise<D1Result<T>> {
    return this.executeSync<T>();
  }

  async raw<T = unknown[]>(options?: { columnNames?: boolean }): Promise<T[]> {
    const stmt = this.sqlite.prepare(this.sqlText);
    const cols = stmt.columns().map(c => c.name);
    const rows = (stmt.all(...this.boundValues) as Record<string, unknown>[]).map(
      row => cols.map(col => row[col]) as unknown as T,
    );
    if (options?.columnNames) {
      return [cols as unknown as T, ...rows];
    }
    return rows;
  }
}

interface ExpectedForeignKey {
  fromCols: readonly string[];
  parentTable: string;
  toCols: readonly string[];
  onDelete?: string;
}

interface SchemaInspector {
  tables: Set<string>;
  triggers: Set<string>;
  hasColumn: (table: string, col: string) => boolean;
  hasTableDdl: (table: string, pattern: RegExp) => boolean;
  assertTableColumns: (file: string, table: string, requiredCols: readonly string[]) => void;
  assertPrimaryKey: (file: string, table: string, expectedPkCols: readonly string[]) => void;
  assertUniqueConstraint: (file: string, table: string, expectedCols: readonly string[]) => void;
  assertForeignKey: (file: string, table: string, expected: ExpectedForeignKey) => void;
  assertTableDdlContains: (file: string, table: string, requiredPatterns: readonly RegExp[]) => void;
  assertMutationGuardsCheckEnforced: (file: string) => void;
  assertTriggers: (file: string, requiredTriggers: readonly string[]) => void;
}

function createSchemaInspector(sqlite: DatabaseSync): SchemaInspector {
  const masterRows = sqlite
    .prepare("SELECT type, name, sql FROM sqlite_master WHERE type IN ('table', 'trigger')")
    .all() as { type: string; name: string; sql: string | null }[];
  const tables = new Set(masterRows.filter(r => r.type === 'table').map(r => r.name));
  const triggers = new Set(masterRows.filter(r => r.type === 'trigger').map(r => r.name));
  const tableDdlMap = new Map<string, string>(
    masterRows
      .filter(r => r.type === 'table')
      .map(r => [r.name, (r.sql ?? '').replace(/\s+/g, ' ').trim()]),
  );

  const tableInfoCache = new Map<string, { name: string; pk: number }[]>();
  const getTableInfo = (table: string): { name: string; pk: number }[] => {
    let cached = tableInfoCache.get(table);
    if (!cached) {
      cached = tables.has(table)
        ? (sqlite.prepare(`PRAGMA table_info("${table}")`).all() as { name: string; pk: number }[])
        : [];
      tableInfoCache.set(table, cached);
    }
    return cached;
  };

  const hasColumn = (table: string, col: string): boolean =>
    getTableInfo(table).some(c => c.name === col);

  const assertTableColumns = (
    file: string,
    table: string,
    requiredCols: readonly string[],
  ): void => {
    if (!tables.has(table)) {
      throw new Error(
        `SQLite schema integrity failure in ${file}: missing required table "${table}". Restore from backup or recreate missing table before starting LuyPage.`,
      );
    }
    const existingCols = new Set(getTableInfo(table).map(c => c.name));
    for (const col of requiredCols) {
      if (!existingCols.has(col)) {
        throw new Error(
          `SQLite schema integrity failure in ${file}: table "${table}" is missing required column "${col}".`,
        );
      }
    }
  };

  const assertPrimaryKey = (
    file: string,
    table: string,
    expectedPkCols: readonly string[],
  ): void => {
    const pkCols = getTableInfo(table)
      .filter(c => c.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map(c => c.name);
    if (
      pkCols.length !== expectedPkCols.length ||
      pkCols.some((col, idx) => col !== expectedPkCols[idx])
    ) {
      throw new Error(
        `SQLite schema integrity failure in ${file}: table "${table}" primary key [${pkCols.join(', ')}] does not match expected [${expectedPkCols.join(', ')}].`,
      );
    }
  };

  const assertUniqueConstraint = (
    file: string,
    table: string,
    expectedCols: readonly string[],
  ): void => {
    const pkCols = getTableInfo(table)
      .filter(c => c.pk > 0)
      .sort((a, b) => a.pk - b.pk)
      .map(c => c.name);
    if (
      pkCols.length === expectedCols.length &&
      pkCols.every((col, idx) => col === expectedCols[idx])
    ) {
      return;
    }

    const indexList = sqlite
      .prepare(`PRAGMA index_list("${table}")`)
      .all() as { name: string; unique: number; partial: number }[];
    for (const idx of indexList) {
      if (idx.unique !== 1 || idx.partial !== 0) continue;
      const info = sqlite
        .prepare(`PRAGMA index_info("${idx.name}")`)
        .all() as { seqno: number; name: string }[];
      const cols = info.sort((a, b) => a.seqno - b.seqno).map(c => c.name);
      if (
        cols.length === expectedCols.length &&
        cols.every((col, i) => col === expectedCols[i])
      ) {
        return;
      }
    }

    throw new Error(
      `SQLite schema integrity failure in ${file}: table "${table}" is missing required UNIQUE(${expectedCols.join(', ')}) constraint.`,
    );
  };

  const assertForeignKey = (
    file: string,
    table: string,
    expected: ExpectedForeignKey,
  ): void => {
    const fkRows = sqlite
      .prepare(`PRAGMA foreign_key_list("${table}")`)
      .all() as {
      id: number;
      seq: number;
      table: string;
      from: string;
      to: string;
      on_delete: string;
    }[];

    const grouped = new Map<
      number,
      { parentTable: string; onDelete: string; pairs: { seq: number; from: string; to: string }[] }
    >();
    for (const r of fkRows) {
      let g = grouped.get(r.id);
      if (!g) {
        g = {
          parentTable: r.table.replace(/^"|"$/g, ''),
          onDelete: (r.on_delete ?? 'NO ACTION').toUpperCase(),
          pairs: [],
        };
        grouped.set(r.id, g);
      }
      g.pairs.push({ seq: r.seq, from: r.from, to: r.to });
    }

    const expectedDelete = expected.onDelete?.toUpperCase();
    for (const g of grouped.values()) {
      if (g.parentTable !== expected.parentTable) continue;
      if (expectedDelete && g.onDelete !== expectedDelete) continue;
      const sorted = [...g.pairs].sort((a, b) => a.seq - b.seq);
      const fromCols = sorted.map(p => p.from);
      const toCols = sorted.map(p => p.to);
      if (
        fromCols.length === expected.fromCols.length &&
        fromCols.every((c, i) => c === expected.fromCols[i]) &&
        toCols.length === expected.toCols.length &&
        toCols.every((c, i) => c === expected.toCols[i])
      ) {
        return;
      }
    }

    throw new Error(
      `SQLite schema integrity failure in ${file}: table "${table}" is missing required FOREIGN KEY (${expected.fromCols.join(', ')}) REFERENCES ${expected.parentTable}(${expected.toCols.join(', ')})${expectedDelete ? ` ON DELETE ${expectedDelete}` : ''}.`,
    );
  };

  const assertTableDdlContains = (
    file: string,
    table: string,
    requiredPatterns: readonly RegExp[],
  ): void => {
    const ddl = tableDdlMap.get(table) ?? '';
    for (const pattern of requiredPatterns) {
      if (!pattern.test(ddl)) {
        throw new Error(
          `SQLite schema integrity failure in ${file}: table "${table}" is missing required CHECK constraint matching ${String(pattern)}.`,
        );
      }
    }
  };

  const assertMutationGuardsCheckEnforced = (file: string): void => {
    assertTableDdlContains(file, 'mutation_guards', [/CHECK\s*\(\s*passed\s*=\s*1\s*\)/i]);
    sqlite.exec('SAVEPOINT _luypage_guard_check_probe');
    let rejectedInvalidGuard = false;
    try {
      sqlite
        .prepare('INSERT INTO mutation_guards (id, passed) VALUES (?, 0)')
        .run(`__probe_invalid_guard_${Date.now()}`);
    } catch {
      rejectedInvalidGuard = true;
    } finally {
      sqlite.exec('ROLLBACK TO _luypage_guard_check_probe');
      sqlite.exec('RELEASE _luypage_guard_check_probe');
    }
    if (!rejectedInvalidGuard) {
      throw new Error(
        `SQLite schema integrity failure in ${file}: table "mutation_guards" failed behavioral CHECK(passed = 1) enforcement probe.`,
      );
    }
  };

  const assertTriggers = (file: string, requiredTriggers: readonly string[]): void => {
    for (const trig of requiredTriggers) {
      if (!triggers.has(trig)) {
        throw new Error(
          `SQLite schema integrity failure in ${file}: missing required trigger "${trig}".`,
        );
      }
    }
  };

  return {
    tables,
    triggers,
    hasColumn,
    hasTableDdl: (table, pattern) => pattern.test(tableDdlMap.get(table) ?? ''),
    assertTableColumns,
    assertPrimaryKey,
    assertUniqueConstraint,
    assertForeignKey,
    assertTableDdlContains,
    assertMutationGuardsCheckEnforced,
    assertTriggers,
  };
}

interface MigrationInvariantSpec {
  prefix: string;
  anyArtifactPresent: (ctx: SchemaInspector) => boolean;
  verifyComplete: (ctx: SchemaInspector, file: string) => void;
}

const MIGRATION_SPECS: readonly MigrationInvariantSpec[] = [
  {
    prefix: '0001_',
    anyArtifactPresent: ctx =>
      [
        'users',
        'auth_identities',
        'workspace_state',
        'groups',
        'tags',
        'bookmarks',
        'bookmark_tags',
        'mutation_receipts',
        'mutation_guards',
      ].some(t => ctx.tables.has(t)),
    verifyComplete: (ctx, file) => {
      ctx.assertTableColumns(file, 'users', ['id', 'created_at']);
      ctx.assertPrimaryKey(file, 'users', ['id']);
      ctx.assertTableColumns(file, 'auth_identities', [
        'provider',
        'issuer',
        'subject',
        'owner_id',
        'display_name',
      ]);
      ctx.assertPrimaryKey(file, 'auth_identities', ['provider', 'issuer', 'subject']);
      ctx.assertTableColumns(file, 'workspace_state', [
        'owner_id',
        'data_revision',
        'preferences',
      ]);
      ctx.assertPrimaryKey(file, 'workspace_state', ['owner_id']);
      ctx.assertTableColumns(file, 'groups', [
        'owner_id',
        'id',
        'name',
        'name_key',
        'position',
        'created_at',
        'version',
      ]);
      ctx.assertPrimaryKey(file, 'groups', ['owner_id', 'id']);
      ctx.assertUniqueConstraint(file, 'groups', ['owner_id', 'name_key']);
      ctx.assertTableColumns(file, 'tags', [
        'owner_id',
        'id',
        'name',
        'name_key',
        'created_at',
        'version',
      ]);
      ctx.assertPrimaryKey(file, 'tags', ['owner_id', 'id']);
      ctx.assertUniqueConstraint(file, 'tags', ['owner_id', 'name_key']);
      ctx.assertTableColumns(file, 'bookmarks', [
        'owner_id',
        'id',
        'url',
        'normalized_url',
        'title',
        'title_key',
        'note',
        'search_key',
        'group_id',
        'pinned',
        'position',
        'pinned_position',
        'icon_type',
        'icon_key',
        'created_at',
        'updated_at',
        'deleted_at',
        'version',
      ]);
      ctx.assertPrimaryKey(file, 'bookmarks', ['owner_id', 'id']);
      ctx.assertUniqueConstraint(file, 'bookmarks', ['owner_id', 'normalized_url']);
      ctx.assertTableColumns(file, 'bookmark_tags', ['owner_id', 'bookmark_id', 'tag_id']);
      ctx.assertPrimaryKey(file, 'bookmark_tags', ['owner_id', 'bookmark_id', 'tag_id']);
      ctx.assertTableColumns(file, 'mutation_receipts', [
        'owner_id',
        'operation_id',
        'request_hash',
        'response_json',
        'created_at',
      ]);
      ctx.assertPrimaryKey(file, 'mutation_receipts', ['owner_id', 'operation_id']);
      ctx.assertTableColumns(file, 'mutation_guards', ['id', 'passed']);
      ctx.assertPrimaryKey(file, 'mutation_guards', ['id']);
      ctx.assertMutationGuardsCheckEnforced(file);
      ctx.assertTableDdlContains(file, 'workspace_state', [
        /CHECK\s*\(\s*data_revision\s*>=\s*0\s*\)/i,
        /json_valid\s*\(\s*preferences\s*\)/i,
      ]);
      ctx.assertTableDdlContains(file, 'bookmarks', [/CHECK\s*\(\s*version\s*>\s*0\s*\)/i]);
      ctx.assertForeignKey(file, 'auth_identities', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
        onDelete: 'CASCADE',
      });
      ctx.assertForeignKey(file, 'workspace_state', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
        onDelete: 'CASCADE',
      });
      ctx.assertForeignKey(file, 'groups', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
        onDelete: 'CASCADE',
      });
      ctx.assertForeignKey(file, 'tags', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
        onDelete: 'CASCADE',
      });
      ctx.assertForeignKey(file, 'bookmarks', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
        onDelete: 'CASCADE',
      });
      ctx.assertForeignKey(file, 'bookmarks', {
        fromCols: ['owner_id', 'group_id'],
        parentTable: 'groups',
        toCols: ['owner_id', 'id'],
      });
      ctx.assertForeignKey(file, 'bookmark_tags', {
        fromCols: ['owner_id', 'bookmark_id'],
        parentTable: 'bookmarks',
        toCols: ['owner_id', 'id'],
        onDelete: 'CASCADE',
      });
      ctx.assertForeignKey(file, 'bookmark_tags', {
        fromCols: ['owner_id', 'tag_id'],
        parentTable: 'tags',
        toCols: ['owner_id', 'id'],
        onDelete: 'CASCADE',
      });
      ctx.assertForeignKey(file, 'mutation_receipts', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
        onDelete: 'CASCADE',
      });
    },
  },
  {
    prefix: '0002_',
    anyArtifactPresent: ctx =>
      [
        'background_control',
        'background_jobs',
        'job_chunks',
        'job_item_results',
        'outbox_events',
        'background_failures',
      ].some(t => ctx.tables.has(t)),
    verifyComplete: (ctx, file) => {
      ctx.assertTableColumns(file, 'background_control', ['singleton', 'dispatch_epoch', 'paused']);
      ctx.assertTableColumns(file, 'background_jobs', [
        'id',
        'owner_id',
        'kind',
        'status',
        'dispatch_epoch',
        'total',
        'cursor',
        'lease_generation',
        'created_at',
        'updated_at',
        'expires_at',
        'results_expires_at',
      ]);
      ctx.assertUniqueConstraint(file, 'background_jobs', ['id', 'owner_id']);
      ctx.assertUniqueConstraint(file, 'background_jobs', ['id', 'dispatch_epoch']);
      ctx.assertTableColumns(file, 'job_chunks', [
        'job_id',
        'stage',
        'chunk_index',
        'object_key',
        'byte_length',
        'sha256',
        'created_at',
      ]);
      ctx.assertUniqueConstraint(file, 'job_chunks', ['object_key']);
      ctx.assertTableColumns(file, 'job_item_results', [
        'job_id',
        'source_index',
        'outcome',
        'lease_generation',
        'updated_at',
      ]);
      ctx.assertTableColumns(file, 'outbox_events', [
        'id',
        'job_id',
        'event_type',
        'dispatch_epoch',
        'status',
        'available_at',
        'created_at',
      ]);
      ctx.assertTableColumns(file, 'background_failures', [
        'queue_name',
        'message_id',
        'status',
        'error_code',
        'attempts',
      ]);
      ctx.assertTableDdlContains(file, 'background_control', [
        /CHECK\s*\(\s*singleton\s*=\s*1\s*\)/i,
        /CHECK\s*\(\s*dispatch_epoch\s*>\s*0\s*\)/i,
      ]);
      ctx.assertForeignKey(file, 'background_jobs', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
      });
      ctx.assertForeignKey(file, 'job_chunks', {
        fromCols: ['job_id'],
        parentTable: 'background_jobs',
        toCols: ['id'],
      });
      ctx.assertForeignKey(file, 'job_item_results', {
        fromCols: ['job_id'],
        parentTable: 'background_jobs',
        toCols: ['id'],
      });
      ctx.assertForeignKey(file, 'outbox_events', {
        fromCols: ['job_id', 'dispatch_epoch'],
        parentTable: 'background_jobs',
        toCols: ['id', 'dispatch_epoch'],
      });
      ctx.assertTriggers(file, [
        'background_job_transition',
        'background_job_identity',
        'input_chunk_frozen',
        'immutable_chunk',
        'live_chunk_retention',
        'item_result_insert_fence',
        'item_result_update_fence',
        'item_result_insert_counts',
        'item_result_update_counts',
        'import_cursor_contiguous',
        'item_result_retention',
        'immutable_outbox_identity',
      ]);
    },
  },
  {
    prefix: '0003_',
    anyArtifactPresent: ctx => ctx.hasColumn('workspace_state', 'homepage_preferences'),
    verifyComplete: (ctx, file) => {
      ctx.assertTableColumns(file, 'workspace_state', ['homepage_preferences']);
    },
  },
  {
    prefix: '0004_',
    anyArtifactPresent: ctx => ctx.hasColumn('workspace_state', 'homepage_layout'),
    verifyComplete: (ctx, file) => {
      ctx.assertTableColumns(file, 'workspace_state', ['homepage_layout']);
    },
  },
  {
    prefix: '0005_',
    anyArtifactPresent: ctx => ctx.tables.has('ai_settings'),
    verifyComplete: (ctx, file) => {
      ctx.assertTableColumns(file, 'ai_settings', [
        'owner_id',
        'base_url',
        'api_key',
        'model',
        'updated_at',
      ]);
      ctx.assertPrimaryKey(file, 'ai_settings', ['owner_id']);
      ctx.assertForeignKey(file, 'ai_settings', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
        onDelete: 'CASCADE',
      });
    },
  },
  {
    prefix: '0006_',
    anyArtifactPresent: ctx => ctx.tables.has('memos'),
    verifyComplete: (ctx, file) => {
      ctx.assertTableColumns(file, 'memos', [
        'owner_id',
        'id',
        'title',
        'content',
        'search_key',
        'pinned',
        'created_at',
        'updated_at',
        'version',
      ]);
      ctx.assertPrimaryKey(file, 'memos', ['owner_id', 'id']);
      ctx.assertForeignKey(file, 'memos', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
        onDelete: 'CASCADE',
      });
    },
  },
  {
    prefix: '0007_',
    anyArtifactPresent: ctx => ctx.tables.has('workspaces') || ctx.tables.has('todos'),
    verifyComplete: (ctx, file) => {
      ctx.assertTableColumns(file, 'workspaces', [
        'owner_id',
        'id',
        'slug',
        'name',
        'name_key',
        'icon',
        'template',
        'position',
        'is_default',
        'wallpaper_id',
        'layout_json',
        'created_at',
        'updated_at',
        'version',
      ]);
      ctx.assertPrimaryKey(file, 'workspaces', ['owner_id', 'id']);
      ctx.assertUniqueConstraint(file, 'workspaces', ['owner_id', 'slug']);
      ctx.assertUniqueConstraint(file, 'workspaces', ['owner_id', 'name_key']);
      ctx.assertTableColumns(file, 'todos', [
        'owner_id',
        'id',
        'title',
        'note',
        'search_key',
        'priority',
        'due_date',
        'pinned',
        'completed',
        'completed_at',
        'position',
        'created_at',
        'updated_at',
        'version',
      ]);
      ctx.assertPrimaryKey(file, 'todos', ['owner_id', 'id']);
      ctx.assertTableDdlContains(file, 'workspaces', [/json_valid\s*\(\s*layout_json\s*\)/i]);
      ctx.assertTableDdlContains(file, 'todos', [/CHECK\s*\(\s*priority\s+IN/i]);
      ctx.assertForeignKey(file, 'workspaces', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
        onDelete: 'CASCADE',
      });
      ctx.assertForeignKey(file, 'todos', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
        onDelete: 'CASCADE',
      });
    },
  },
  {
    prefix: '0008_',
    anyArtifactPresent: ctx =>
      ['service_connections', 'service_snapshots', 'inbox_items', 'resource_index'].some(t =>
        ctx.tables.has(t),
      ),
    verifyComplete: (ctx, file) => {
      ctx.assertTableColumns(file, 'service_connections', [
        'owner_id',
        'id',
        'provider',
        'name',
        'base_url',
        'browser_url',
        'auth_mode',
        'encrypted_credentials',
        'credential_flags_json',
        'enabled',
        'poll_interval_sec',
        'last_sync_at',
        'last_status',
        'last_error',
        'created_at',
        'updated_at',
        'version',
      ]);
      ctx.assertPrimaryKey(file, 'service_connections', ['owner_id', 'id']);
      ctx.assertTableColumns(file, 'service_snapshots', [
        'owner_id',
        'connection_id',
        'provider',
        'payload_json',
        'fetched_at',
      ]);
      ctx.assertTableColumns(file, 'inbox_items', [
        'owner_id',
        'id',
        'source',
        'dedup_key',
        'severity',
        'title',
        'summary',
        'target_url',
        'target_view',
        'read_at',
        'archived_at',
        'first_seen_at',
        'last_seen_at',
      ]);
      ctx.assertPrimaryKey(file, 'inbox_items', ['owner_id', 'id']);
      ctx.assertUniqueConstraint(file, 'inbox_items', ['owner_id', 'dedup_key']);
      ctx.assertTableColumns(file, 'resource_index', [
        'owner_id',
        'id',
        'source',
        'resource_type',
        'title',
        'subtitle',
        'search_key',
        'target_url',
        'target_view',
        'updated_at',
      ]);
      ctx.assertPrimaryKey(file, 'resource_index', ['owner_id', 'id']);
      ctx.assertTableDdlContains(file, 'service_connections', [
        /CHECK\s*\(\s*auth_mode\s+IN/i,
        /CHECK\s*\(\s*version\s*>\s*0\s*\)/i,
      ]);
      ctx.assertTableDdlContains(file, 'service_snapshots', [
        /json_valid\s*\(\s*payload_json\s*\)/i,
      ]);
      ctx.assertTableDdlContains(file, 'inbox_items', [/CHECK\s*\(\s*severity\s+IN/i]);
      ctx.assertForeignKey(file, 'service_connections', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
        onDelete: 'CASCADE',
      });
      ctx.assertForeignKey(file, 'service_snapshots', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
        onDelete: 'CASCADE',
      });
      ctx.assertForeignKey(file, 'service_snapshots', {
        fromCols: ['owner_id', 'connection_id'],
        parentTable: 'service_connections',
        toCols: ['owner_id', 'id'],
        onDelete: 'CASCADE',
      });
      ctx.assertForeignKey(file, 'inbox_items', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
        onDelete: 'CASCADE',
      });
      ctx.assertForeignKey(file, 'resource_index', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
        onDelete: 'CASCADE',
      });
    },
  },
  {
    prefix: '0009_',
    anyArtifactPresent: ctx => ctx.hasColumn('service_connections', 'config_json'),
    verifyComplete: (ctx, file) => {
      ctx.assertTableColumns(file, 'service_connections', ['config_json']);
      ctx.assertPrimaryKey(file, 'service_snapshots', ['owner_id', 'connection_id']);
      ctx.assertTableDdlContains(file, 'service_connections', [
        /json_valid\s*\(\s*config_json\s*\)/i,
      ]);
    },
  },
  {
    prefix: '0010_',
    anyArtifactPresent: ctx =>
      ctx.hasColumn('service_connections', 'instance_uid') ||
      ctx.hasColumn('service_connections', 'sync_seq') ||
      ctx.hasColumn('inbox_items', 'archived_reason'),
    verifyComplete: (ctx, file) => {
      ctx.assertTableColumns(file, 'service_connections', ['instance_uid', 'sync_seq']);
      ctx.assertTableColumns(file, 'inbox_items', ['archived_reason']);
      ctx.assertTableDdlContains(file, 'service_connections', [
        /CHECK\s*\(\s*sync_seq\s*>=\s*0\s*\)/i,
        /'mtls_workload'/,
      ]);
      ctx.assertTableDdlContains(file, 'inbox_items', [
        /archived_reason\s+IN\s*\(\s*'manual'\s*,\s*'auto'\s*\)/i,
      ]);
    },
  },
  {
    prefix: '0011_',
    anyArtifactPresent: ctx => ctx.tables.has('github_workflow_failures'),
    verifyComplete: (ctx, file) => {
      ctx.assertTableColumns(file, 'github_workflow_failures', [
        'owner_id',
        'repo_full_name',
        'branch',
        'workflow_key',
        'workflow_name',
        'failed_run_id',
        'failed_at',
        'html_url',
        'updated_at',
      ]);
      ctx.assertPrimaryKey(file, 'github_workflow_failures', [
        'owner_id',
        'repo_full_name',
        'branch',
        'workflow_key',
      ]);
      ctx.assertForeignKey(file, 'github_workflow_failures', {
        fromCols: ['owner_id'],
        parentTable: 'users',
        toCols: ['id'],
        onDelete: 'CASCADE',
      });
    },
  },
  {
    prefix: '0013_',
    anyArtifactPresent: ctx =>
      ctx.hasTableDdl('service_connections', /'sub2api'/) ||
      ctx.hasTableDdl('service_snapshots', /'sub2api'/),
    verifyComplete: (ctx, file) => {
      for (const table of ['service_connections', 'service_snapshots']) {
        ctx.assertTableDdlContains(file, table, [/provider\s+IN\s*\([^)]*'sub2api'/i]);
      }
    },
  },
];

function assertDatabaseForeignKeysAndQuickCheck(sqlite: DatabaseSync): void {
  const quickRows = sqlite.prepare('PRAGMA quick_check').all() as { quick_check?: string }[];
  if (quickRows.length !== 1 || quickRows[0]?.quick_check !== 'ok') {
    throw new Error(
      `Refusing to open corrupted SQLite database: PRAGMA quick_check returned ${JSON.stringify(quickRows)}`,
    );
  }

  const fkErrors = sqlite.prepare('PRAGMA foreign_key_check').all() as {
    table?: string;
    rowid?: number;
    parent?: string;
    fkid?: number;
  }[];
  if (fkErrors.length > 0) {
    const first = fkErrors[0]!;
    throw new Error(
      `Refusing to adopt/open SQLite database with ${fkErrors.length} foreign key violation(s) (first: table="${first.table ?? 'unknown'}", rowid=${String(first.rowid ?? '?')}, parent="${first.parent ?? 'unknown'}"). Repair orphaned rows before starting LuyPage.`,
    );
  }
}

function verifyRecordedMigrationSet(
  sqlite: DatabaseSync,
  migrationFiles: string[],
  recordedSet: ReadonlySet<string>,
  sourceLabel: string,
): string[] {
  const ctx = createSchemaInspector(sqlite);
  const unknown = [...recordedSet].filter(name => !migrationFiles.includes(name));
  if (unknown.length > 0) {
    throw new Error(
      `SQLite migration history (${sourceLabel}) contains unrecognized migration(s): ${unknown.join(', ')}`,
    );
  }

  const contiguous: string[] = [];
  let seenGap = false;
  for (const file of migrationFiles) {
    const isRecorded = recordedSet.has(file);
    const spec = MIGRATION_SPECS.find(s => file.startsWith(s.prefix));
    if (isRecorded) {
      if (seenGap) {
        throw new Error(
          `SQLite migration history (${sourceLabel}) is non-contiguous: "${file}" is recorded while an earlier migration is missing.`,
        );
      }
      if (spec) {
        spec.verifyComplete(ctx, file);
      }
      contiguous.push(file);
    } else {
      seenGap = true;
      if (spec && spec.anyArtifactPresent(ctx)) {
        throw new Error(
          `SQLite schema integrity failure (${sourceLabel}): migration "${file}" is not recorded in history, yet its schema objects already exist in the database.`,
        );
      }
    }
  }

  assertDatabaseForeignKeysAndQuickCheck(sqlite);
  return contiguous;
}

function detectPreExistingMigrations(sqlite: DatabaseSync, migrationFiles: string[]): string[] {
  const ctx = createSchemaInspector(sqlite);

  // 1. If Wrangler / Cloudflare D1 `d1_migrations` history table exists and has entries, verify BOTH
  //    history continuity, actual table/column/unique/trigger completeness, AND foreign key integrity!
  if (ctx.tables.has('d1_migrations')) {
    const d1Rows = sqlite
      .prepare('SELECT name FROM d1_migrations ORDER BY id ASC')
      .all() as { name: string }[];
    if (d1Rows.length > 0) {
      return verifyRecordedMigrationSet(
        sqlite,
        migrationFiles,
        new Set(d1Rows.map(r => r.name)),
        'd1_migrations',
      );
    }
  }

  // 2. Fresh database check: if no migration artifacts exist at all, verify quick_check & return []
  const anyBusinessArtifact = MIGRATION_SPECS.some(s => s.anyArtifactPresent(ctx));
  if (!anyBusinessArtifact) {
    assertDatabaseForeignKeysAndQuickCheck(sqlite);
    return [];
  }

  // 3. Historyless pre-existing database: detect contiguous prefix and verify EVERY required table,
  //    column, primary key, unique index, trigger, and foreign key constraint!
  const detected: string[] = [];
  let stopped = false;

  for (const file of migrationFiles) {
    const spec = MIGRATION_SPECS.find(s => file.startsWith(s.prefix));
    if (!spec) continue;
    const hasArtifact = spec.anyArtifactPresent(ctx);
    if (!stopped && hasArtifact) {
      spec.verifyComplete(ctx, file);
      detected.push(file);
    } else if (!hasArtifact) {
      stopped = true;
    } else {
      throw new Error(
        `SQLite schema integrity failure: migration "${file}" artifacts exist while an earlier migration is missing.`,
      );
    }
  }

  assertDatabaseForeignKeysAndQuickCheck(sqlite);
  return detected;
}

export class SqliteD1Database {
  public readonly sqlite: DatabaseSync;
  private inTransaction = false;

  constructor(dbPath: string) {
    if (dbPath !== ':memory:') {
      mkdirSync(path.dirname(path.resolve(dbPath)), { recursive: true });
    }
    this.sqlite = new DatabaseSync(dbPath);
    this.sqlite.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
    `);
  }

  applyMigrations(migrationsDir: string): string[] {
    this.sqlite.exec(`
      CREATE TABLE IF NOT EXISTS _luypage_migrations (
        name TEXT PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);

    const files = readdirSync(migrationsDir)
      .filter(f => f.endsWith('.sql'))
      .sort((a, b) => a.localeCompare(b));

    const appliedRows = this.sqlite
      .prepare('SELECT name FROM _luypage_migrations')
      .all() as { name: string }[];
    const applied = new Set(appliedRows.map(r => r.name));

    if (applied.size > 0) {
      verifyRecordedMigrationSet(this.sqlite, files, applied, '_luypage_migrations');
    } else {
      const preExisting = detectPreExistingMigrations(this.sqlite, files);
      if (preExisting.length > 0) {
        const now = new Date().toISOString();
        this.sqlite.exec('BEGIN IMMEDIATE');
        try {
          const insertStmt = this.sqlite.prepare(
            'INSERT INTO _luypage_migrations (name, applied_at) VALUES (?, ?)',
          );
          for (const file of preExisting) {
            insertStmt.run(file, now);
            applied.add(file);
          }
          this.sqlite.exec('COMMIT');
        } catch (err) {
          this.sqlite.exec('ROLLBACK');
          throw err;
        }
      }
    }

    const newlyApplied: string[] = [];
    for (const file of files) {
      if (applied.has(file)) continue;
      const sqlContent = readFileSync(path.join(migrationsDir, file), 'utf8');
      this.sqlite.exec('BEGIN IMMEDIATE');
      try {
        this.sqlite.exec(sqlContent);
        this.sqlite
          .prepare('INSERT INTO _luypage_migrations (name, applied_at) VALUES (?, ?)')
          .run(file, new Date().toISOString());
        this.sqlite.exec('COMMIT');
        newlyApplied.push(file);
      } catch (err) {
        this.sqlite.exec('ROLLBACK');
        throw err;
      }
    }

    assertDatabaseForeignKeysAndQuickCheck(this.sqlite);
    return newlyApplied;
  }

  prepare(query: string): D1PreparedStatement {
    return new SqlitePreparedStatement(this.sqlite, query) as unknown as D1PreparedStatement;
  }

  async batch<T = unknown>(statements: D1PreparedStatement[]): Promise<D1Result<T>[]> {
    const startedOuter = !this.inTransaction;
    if (startedOuter) {
      this.sqlite.exec('BEGIN IMMEDIATE');
      this.inTransaction = true;
    }
    try {
      const results: D1Result<T>[] = [];
      for (const stmt of statements) {
        const internal = stmt as unknown as SqlitePreparedStatement;
        results.push(internal.executeSync<T>());
      }
      if (startedOuter) {
        this.sqlite.exec('COMMIT');
        this.inTransaction = false;
      }
      return results;
    } catch (err) {
      if (startedOuter) {
        try {
          this.sqlite.exec('ROLLBACK');
        } catch {
          /* ignore rollback failure */
        }
        this.inTransaction = false;
      }
      throw err;
    }
  }

  async exec(query: string): Promise<D1ExecResult> {
    const started = performance.now();
    this.sqlite.exec(query);
    return {
      count: 1,
      duration: performance.now() - started,
    };
  }

  withSession(): D1DatabaseSession {
    return {
      prepare: (q: string) => this.prepare(q),
      batch: <T = unknown>(stmts: D1PreparedStatement[]) => this.batch<T>(stmts),
      getBookmark: () => null,
    } as unknown as D1DatabaseSession;
  }

  async dump(): Promise<ArrayBuffer> {
    return new ArrayBuffer(0);
  }

  backupTo(destinationPath: string): void {
    mkdirSync(path.dirname(path.resolve(destinationPath)), { recursive: true });
    const escaped = destinationPath.replace(/'/g, "''");
    this.sqlite.exec(`VACUUM INTO '${escaped}'`);
  }

  close(): void {
    this.sqlite.close();
  }

  asD1(): D1Database {
    return this as unknown as D1Database;
  }
}

/**
 * Ensures a single canonical owner record exists in single-user VPS mode so multiple
 * personal/admin SPIFFE certificates (workstation, laptop, phone) sync the same workspace.
 */
export async function ensureSingleOwner(db: D1Database, displayName: string): Promise<string> {
  const existing = await db
    .prepare('SELECT id FROM users ORDER BY created_at ASC, id ASC LIMIT 1')
    .first<{ id: string }>();
  if (existing) {
    await db
      .prepare('INSERT INTO workspace_state (owner_id) VALUES (?) ON CONFLICT(owner_id) DO NOTHING')
      .bind(existing.id)
      .run();
    return existing.id;
  }

  const ownerId = 'owner-single';
  const now = new Date().toISOString();
  await db.batch([
    db.prepare('INSERT INTO users (id, created_at) VALUES (?, ?) ON CONFLICT(id) DO NOTHING').bind(ownerId, now),
    db
      .prepare(
        `INSERT INTO auth_identities (provider, issuer, subject, owner_id, display_name)
         VALUES ('luyca-mtls', 'spiffe://luyca.internal', 'canonical-owner', ?, ?)
         ON CONFLICT(provider, issuer, subject) DO UPDATE SET display_name = excluded.display_name`,
      )
      .bind(ownerId, displayName),
    db.prepare('INSERT INTO workspace_state (owner_id) VALUES (?) ON CONFLICT(owner_id) DO NOTHING').bind(ownerId),
  ]);
  return ownerId;
}
