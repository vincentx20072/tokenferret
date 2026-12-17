import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { DIR_MODE, tokenferretDir } from '../core/paths.js';

export const MIGRATIONS: { version: number; sql: string }[] = [
  {
    version: 1,
    sql: `
CREATE TABLE files (
  path TEXT PRIMARY KEY,
  session_id TEXT,
  size INTEGER,
  mtime_ms INTEGER,
  parser_version TEXT,
  ingested_at INTEGER
);

CREATE TABLE sessions (
  session_id TEXT PRIMARY KEY,
  agent TEXT,
  project TEXT,
  cwd TEXT,
  git_branch TEXT,
  version TEXT,
  start_ms INTEGER,
  end_ms INTEGER,
  active_ms INTEGER,
  requests INTEGER,
  main_requests INTEGER,
  user_prompts INTEGER,
  tool_calls INTEGER,
  subagent_calls INTEGER,
  compactions INTEGER,
  primary_model TEXT,
  input INTEGER,
  cache_read INTEGER,
  cache_write_5m INTEGER,
  cache_write_1h INTEGER,
  output INTEGER,
  cost_usd REAL,
  no_cache_cost_usd REAL,
  peak_context INTEGER,
  cache_hit_ratio REAL,
  calibrated_share REAL,
  updated_at INTEGER
);

CREATE TABLE requests (
  request_key TEXT PRIMARY KEY,
  session_id TEXT,
  thread TEXT,
  ts INTEGER,
  model TEXT,
  input INTEGER,
  cache_read INTEGER,
  cache_write_5m INTEGER,
  cache_write_1h INTEGER,
  output INTEGER,
  cost_usd REAL
);
CREATE INDEX idx_requests_ts ON requests(ts);
CREATE INDEX idx_requests_session ON requests(session_id);

CREATE TABLE session_categories (
  session_id TEXT,
  category TEXT,
  introduced INTEGER,
  cumulative INTEGER,
  cost_usd REAL,
  PRIMARY KEY (session_id, category)
);

CREATE TABLE session_hotspots (
  session_id TEXT,
  rank INTEGER,
  name TEXT,
  category TEXT,
  occurrences INTEGER,
  original_tokens INTEGER,
  cumulative_tokens INTEGER,
  cost_usd REAL,
  PRIMARY KEY (session_id, rank)
);

CREATE TABLE session_findings (
  session_id TEXT,
  rule_id TEXT,
  title TEXT,
  priority TEXT,
  confidence TEXT,
  PRIMARY KEY (session_id, rule_id)
);
`,
  },
];

/** Run `fn` inside BEGIN/COMMIT, rolling back on error. */
export function inTransaction<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN');
  try {
    const result = fn();
    db.exec('COMMIT');
    return result;
  } catch (err) {
    db.exec('ROLLBACK');
    throw err;
  }
}

function migrate(db: DatabaseSync): void {
  db.exec(`CREATE TABLE IF NOT EXISTS schema_migrations (
    version INTEGER PRIMARY KEY,
    applied_at INTEGER
  )`);
  const applied = new Set(
    (db.prepare('SELECT version FROM schema_migrations').all() as { version: number }[]).map((r) => r.version),
  );
  const insert = db.prepare('INSERT INTO schema_migrations (version, applied_at) VALUES (?, ?)');
  for (const m of [...MIGRATIONS].sort((a, b) => a.version - b.version)) {
    if (applied.has(m.version)) continue;
    inTransaction(db, () => {
      db.exec(m.sql);
      insert.run(m.version, Date.now());
    });
  }
}

/**
 * Open (creating if needed) the TokenFerret database and apply pending migrations.
 * `file` defaults to <tokenferretDir()>/tokenferret.db; ':memory:' is allowed.
 */
export function openDb(file?: string): DatabaseSync {
  const target = file ?? path.join(tokenferretDir(), 'tokenferret.db');
  if (target !== ':memory:') {
    fs.mkdirSync(path.dirname(path.resolve(target)), { recursive: true, mode: DIR_MODE });
  }
  const db = new DatabaseSync(target);
  if (target !== ':memory:') {
    db.exec('PRAGMA journal_mode=WAL');
  }
  migrate(db);
  return db;
}

/** Highest applied migration version (0 when none). */
export function schemaVersion(db: DatabaseSync): number {
  const row = db.prepare('SELECT COALESCE(MAX(version), 0) AS v FROM schema_migrations').get() as { v: number };
  return Number(row.v);
}
