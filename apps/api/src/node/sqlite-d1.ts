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
        meta: makeD1Meta(0, 0, performance.now() - started),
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

    const appliedRows = this.sqlite
      .prepare('SELECT name FROM _luypage_migrations')
      .all() as { name: string }[];
    const applied = new Set(appliedRows.map(r => r.name));

    const files = readdirSync(migrationsDir)
      .filter(f => f.endsWith('.sql'))
      .sort((a, b) => a.localeCompare(b));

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
