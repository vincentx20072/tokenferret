import fs from 'node:fs';
import type { DatabaseSync } from 'node:sqlite';
import type { ApiRequest } from '../types.js';
import { requestCost } from '../core/cost.js';
import type { SessionAnalytics } from '../core/analyze.js';
import { inTransaction } from './db.js';

/** Files that make up one session: the main transcript plus its subagent transcripts. */
export interface SessionFileRef {
  main: string;
  subagents: string[];
}

export interface FindingRecord {
  ruleId: string;
  title: string;
  priority: string;
  confidence: string;
}

export interface PeriodRow {
  period: string;
  sessions: number;
  requests: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  cost: number;
}

export interface ProjectRow {
  project: string;
  sessions: number;
  requests: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  cost: number;
}

export interface ModelRow {
  model: string;
  sessions: number;
  requests: number;
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  cost: number;
}

export interface SessionRow {
  session_id: string;
  agent: string | null;
  project: string | null;
  cwd: string | null;
  git_branch: string | null;
  version: string | null;
  start_ms: number | null;
  end_ms: number | null;
  active_ms: number | null;
  requests: number | null;
  main_requests: number | null;
  user_prompts: number | null;
  tool_calls: number | null;
  subagent_calls: number | null;
  compactions: number | null;
  primary_model: string | null;
  input: number | null;
  cache_read: number | null;
  cache_write_5m: number | null;
  cache_write_1h: number | null;
  output: number | null;
  cost_usd: number | null;
  no_cache_cost_usd: number | null;
  peak_context: number | null;
  cache_hit_ratio: number | null;
  calibrated_share: number | null;
  updated_at: number | null;
}

export interface CategoryTotalRow {
  category: string;
  sessions: number;
  introduced: number;
  cumulative: number;
  cost: number;
}

export interface RecurringFindingRow {
  rule_id: string;
  title: string;
  sessions: number;
  last_seen: number | null;
}

export interface TrendRow {
  period: string;
  sessions: number;
  avgCost: number;
  avgTokens: number;
  cacheHitRatio: number | null;
}

export type PeriodKind = 'day' | 'week' | 'month';

const PERIOD_FORMAT: Record<PeriodKind, string> = {
  day: '%Y-%m-%d',
  week: '%Y-W%W',
  month: '%Y-%m',
};

/** Local-time bucket expression over a millisecond timestamp column. */
function periodExpr(column: string): string {
  return `strftime(?, ${column} / 1000.0, 'unixepoch', 'localtime')`;
}

/** True when any file is unknown, changed in size/mtime, or was parsed by another parser version. */
export function needsIngest(db: DatabaseSync, ref: SessionFileRef, parserVersion: string): boolean {
  const get = db.prepare('SELECT size, mtime_ms, parser_version FROM files WHERE path = ?');
  for (const file of [ref.main, ...ref.subagents]) {
    let stat: fs.Stats;
    try {
      stat = fs.statSync(file);
    } catch {
      return true;
    }
    const row = get.get(file) as { size: number; mtime_ms: number; parser_version: string } | undefined;
    if (!row) return true;
    if (row.size !== stat.size || row.mtime_ms !== Math.round(stat.mtimeMs)) return true;
    if (row.parser_version !== parserVersion) return true;
  }
  return false;
}

/**
 * Replace everything stored for one session in a single transaction.
 * Requests use INSERT OR IGNORE: a response shared by a resumed session is kept by its first writer.
 */
export function upsertSession(
  db: DatabaseSync,
  ref: { sessionId: string; main: string; subagents: string[] },
  requests: ApiRequest[],
  a: SessionAnalytics,
  findings: FindingRecord[],
  parserVersion: string,
): void {
  const sid = ref.sessionId;
  const now = Date.now();

  const primaryModel = a.models.length
    ? [...a.models].sort((x, y) => y.requests - x.requests)[0]!.model
    : null;

  inTransaction(db, () => {
    for (const table of ['requests', 'sessions', 'session_categories', 'session_hotspots', 'session_findings']) {
      db.prepare(`DELETE FROM ${table} WHERE session_id = ?`).run(sid);
    }

    const insReq = db.prepare(`INSERT OR IGNORE INTO requests
      (request_key, session_id, thread, ts, model, input, cache_read, cache_write_5m, cache_write_1h, output, cost_usd)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
    for (const r of requests) {
      insReq.run(
        r.key,
        sid,
        r.thread,
        r.timestamp,
        r.model,
        r.usage.input,
        r.usage.cacheRead,
        r.usage.cacheWrite5m,
        r.usage.cacheWrite1h,
        r.usage.output,
        requestCost(r).total,
      );
    }

    const u = a.usage;
    db.prepare(`INSERT INTO sessions (
      session_id, agent, project, cwd, git_branch, version, start_ms, end_ms, active_ms,
      requests, main_requests, user_prompts, tool_calls, subagent_calls, compactions, primary_model,
      input, cache_read, cache_write_5m, cache_write_1h, output, cost_usd, no_cache_cost_usd,
      peak_context, cache_hit_ratio, calibrated_share, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
      sid,
      a.session.agent,
      a.session.project,
      a.session.cwd ?? null,
      a.session.gitBranch ?? null,
      a.session.versions.at(-1) ?? null,
      a.session.start,
      a.session.end,
      a.session.activeMs,
      a.session.requests,
      a.session.mainRequests,
      a.session.userPrompts,
      a.session.toolCalls,
      a.session.subagentCalls,
      a.session.compactions,
      primaryModel,
      u.input,
      u.cacheRead,
      u.cacheWrite5m,
      u.cacheWrite1h,
      u.output,
      a.cost.total,
      a.cost.noCacheTotal,
      a.context.peak,
      a.cache.hitRatio ?? null,
      a.attribution.calibratedShare,
      now,
    );

    const insCat = db.prepare(`INSERT OR REPLACE INTO session_categories
      (session_id, category, introduced, cumulative, cost_usd) VALUES (?, ?, ?, ?, ?)`);
    for (const [category, s] of Object.entries(a.attribution.categories)) {
      if (s.introduced === 0 && s.cumulative === 0 && s.cost === 0) continue;
      insCat.run(sid, category, s.introduced, s.cumulative, s.cost);
    }

    const insHot = db.prepare(`INSERT OR REPLACE INTO session_hotspots
      (session_id, rank, name, category, occurrences, original_tokens, cumulative_tokens, cost_usd)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)`);
    a.hotspots.slice(0, 10).forEach((h, i) => {
      insHot.run(sid, i + 1, h.name, h.category, h.occurrences, h.originalTokens, h.cumulativeTokens, h.cost);
    });

    const insFind = db.prepare(`INSERT OR REPLACE INTO session_findings
      (session_id, rule_id, title, priority, confidence) VALUES (?, ?, ?, ?, ?)`);
    for (const f of findings) {
      insFind.run(sid, f.ruleId, f.title, f.priority, f.confidence);
    }

    const upFile = db.prepare(`INSERT OR REPLACE INTO files
      (path, session_id, size, mtime_ms, parser_version, ingested_at) VALUES (?, ?, ?, ?, ?, ?)`);
    for (const file of [ref.main, ...ref.subagents]) {
      let stat: fs.Stats;
      try {
        stat = fs.statSync(file);
      } catch {
        continue;
      }
      upFile.run(file, sid, stat.size, Math.round(stat.mtimeMs), parserVersion, now);
    }
  });
}

/** Cost, tokens and sessions per local day, week or month, most recent first. Requests are de-duplicated by key. */
export function queryPeriods(
  db: DatabaseSync,
  period: PeriodKind,
  opts: { limit?: number; project?: string } = {},
): PeriodRow[] {
  const sql = `
    SELECT ${periodExpr('r.ts')} AS period,
      COUNT(DISTINCT r.session_id) AS sessions,
      COUNT(*) AS requests,
      COALESCE(SUM(r.input), 0) AS input,
      COALESCE(SUM(r.cache_read), 0) AS cacheRead,
      COALESCE(SUM(r.cache_write_5m + r.cache_write_1h), 0) AS cacheWrite,
      COALESCE(SUM(r.output), 0) AS output,
      COALESCE(SUM(r.cost_usd), 0) AS cost
    FROM requests r
    LEFT JOIN sessions s ON s.session_id = r.session_id
    WHERE (? IS NULL OR s.project = ?)
    GROUP BY period
    ORDER BY period DESC
    LIMIT ?`;
  return db
    .prepare(sql)
    .all(PERIOD_FORMAT[period], opts.project ?? null, opts.project ?? null, opts.limit ?? 60) as unknown as PeriodRow[];
}

export function queryByProject(db: DatabaseSync, limit = 20): ProjectRow[] {
  return db
    .prepare(`
      SELECT COALESCE(project, '(unknown)') AS project,
        COUNT(*) AS sessions,
        COALESCE(SUM(requests), 0) AS requests,
        COALESCE(SUM(input), 0) AS input,
        COALESCE(SUM(cache_read), 0) AS cacheRead,
        COALESCE(SUM(cache_write_5m + cache_write_1h), 0) AS cacheWrite,
        COALESCE(SUM(output), 0) AS output,
        COALESCE(SUM(cost_usd), 0) AS cost
      FROM sessions
      GROUP BY project
      ORDER BY cost DESC
      LIMIT ?`)
    .all(limit) as unknown as ProjectRow[];
}

export function queryByModel(db: DatabaseSync, limit = 20): ModelRow[] {
  return db
    .prepare(`
      SELECT COALESCE(model, '(unknown)') AS model,
        COUNT(DISTINCT session_id) AS sessions,
        COUNT(*) AS requests,
        COALESCE(SUM(input), 0) AS input,
        COALESCE(SUM(cache_read), 0) AS cacheRead,
        COALESCE(SUM(cache_write_5m + cache_write_1h), 0) AS cacheWrite,
        COALESCE(SUM(output), 0) AS output,
        COALESCE(SUM(cost_usd), 0) AS cost
      FROM requests
      GROUP BY model
      ORDER BY cost DESC
      LIMIT ?`)
    .all(limit) as unknown as ModelRow[];
}

export function topSessions(db: DatabaseSync, limit = 10, project?: string): SessionRow[] {
  return db
    .prepare('SELECT * FROM sessions WHERE (? IS NULL OR project = ?) ORDER BY cost_usd DESC LIMIT ?')
    .all(project ?? null, project ?? null, limit) as unknown as SessionRow[];
}

export function recentSessions(db: DatabaseSync, limit = 20, project?: string): SessionRow[] {
  return db
    .prepare('SELECT * FROM sessions WHERE (? IS NULL OR project = ?) ORDER BY end_ms DESC LIMIT ?')
    .all(project ?? null, project ?? null, limit) as unknown as SessionRow[];
}

export function categoryTotals(db: DatabaseSync, project?: string): CategoryTotalRow[] {
  return db
    .prepare(`
      SELECT c.category AS category,
        COUNT(DISTINCT c.session_id) AS sessions,
        COALESCE(SUM(c.introduced), 0) AS introduced,
        COALESCE(SUM(c.cumulative), 0) AS cumulative,
        COALESCE(SUM(c.cost_usd), 0) AS cost
      FROM session_categories c
      JOIN sessions s ON s.session_id = c.session_id
      WHERE (? IS NULL OR s.project = ?)
      GROUP BY c.category
      ORDER BY cost DESC`)
    .all(project ?? null, project ?? null) as unknown as CategoryTotalRow[];
}

export function recurringFindings(db: DatabaseSync, minSessions = 2): RecurringFindingRow[] {
  return db
    .prepare(`
      SELECT f.rule_id AS rule_id,
        MAX(f.title) AS title,
        COUNT(DISTINCT f.session_id) AS sessions,
        MAX(s.end_ms) AS last_seen
      FROM session_findings f
      JOIN sessions s ON s.session_id = f.session_id
      GROUP BY f.rule_id
      HAVING COUNT(DISTINCT f.session_id) >= ?
      ORDER BY sessions DESC`)
    .all(minSessions) as unknown as RecurringFindingRow[];
}

/** Per-period session averages and cache hit ratio, oldest first, limited to the latest `limit` periods. */
export function trend(db: DatabaseSync, period: 'week' | 'month', limit = 8): TrendRow[] {
  const rows = db
    .prepare(`
      SELECT ${periodExpr('start_ms')} AS period,
        COUNT(*) AS sessions,
        COALESCE(AVG(cost_usd), 0) AS avgCost,
        COALESCE(AVG(input + cache_read + cache_write_5m + cache_write_1h + output), 0) AS avgTokens,
        CAST(SUM(cache_read) AS REAL)
          / NULLIF(SUM(input + cache_read + cache_write_5m + cache_write_1h), 0) AS cacheHitRatio
      FROM sessions
      GROUP BY period
      ORDER BY period DESC
      LIMIT ?`)
    .all(PERIOD_FORMAT[period], limit) as unknown as TrendRow[];
  return rows.reverse();
}

/** Remove all stored data. The schema and schema_migrations are kept. */
export function deleteAllData(db: DatabaseSync): void {
  inTransaction(db, () => {
    for (const table of ['session_findings', 'session_hotspots', 'session_categories', 'requests', 'sessions', 'files']) {
      db.exec(`DELETE FROM ${table}`);
    }
  });
}
