import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { openDb, schemaVersion, MIGRATIONS } from '../src/storage/db.js';
import {
  needsIngest,
  upsertSession,
  queryPeriods,
  deleteAllData,
  queryByProject,
  queryByModel,
  topSessions,
  recentSessions,
  categoryTotals,
  recurringFindings,
  trend,
} from '../src/storage/history.js';
import type { ApiRequest } from '../src/types.js';
import type { SessionAnalytics } from '../src/core/analyze.js';

const PV = 'test-1';
const DAY = 86_400_000;
const T0 = new Date(2026, 0, 15, 12, 0, 0).getTime(); // local noon, 2026-01-15

function req(key: string, sessionThread: string, ts: number, input = 100, cacheRead = 1000, output = 50): ApiRequest {
  return {
    key,
    messageId: key,
    timestamp: ts,
    model: 'claude-sonnet-4-5',
    usage: { input, cacheRead, cacheWrite5m: 10, cacheWrite1h: 0, output },
    thread: sessionThread,
    webSearchRequests: 0,
    webFetchRequests: 0,
    hadThinking: false,
  } as ApiRequest;
}

function analytics(id: string, project: string, start: number, requests: ApiRequest[], cost = 1.5): SessionAnalytics {
  return {
    session: {
      id,
      agent: 'claude-code',
      project,
      versions: ['2.0.0'],
      start,
      end: start + 60_000,
      activeMs: 60_000,
      requests: requests.length,
      mainRequests: requests.length,
      userPrompts: 1,
      toolCalls: 2,
      subagentCalls: 0,
      compactions: 0,
    },
    usage: { input: 100, cacheRead: 1000, cacheWrite5m: 10, cacheWrite1h: 0, output: 50 },
    cost: { total: cost, noCacheTotal: cost * 2, input: 0, cacheRead: 0, cacheWrite: 0, output: 0, serverTools: 0, priced: true },
    models: [{ model: 'claude-sonnet-4-5', requests: requests.length }],
    context: { peak: 5000 },
    cache: { hitRatio: 0.9 },
    attribution: {
      categories: {
        'tool.read': { introduced: 500, cumulative: 800, cost: 0.4 },
        system: { introduced: 0, cumulative: 0, cost: 0 },
      },
      calibratedShare: 0.8,
    },
    hotspots: [
      { name: 'src/a.ts', category: 'tool.read', occurrences: 3, originalTokens: 400, cumulativeTokens: 800, cost: 0.2 },
    ],
  } as unknown as SessionAnalytics;
}

const count = (db: ReturnType<typeof openDb>, table: string, sid?: string): number => {
  const row = sid
    ? db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE session_id = ?`).get(sid)
    : db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get();
  return Number((row as { n: number }).n);
};

describe('migrations', () => {
  it('creates schema and is idempotent across reopen of a file DB', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-db-'));
    const file = path.join(dir, 'tokenferret.db');
    const db1 = openDb(file);
    const v1 = schemaVersion(db1);
    expect(v1).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version);
    db1.close();
    const db2 = openDb(file);
    expect(schemaVersion(db2)).toBe(v1);
    const applied = db2.prepare('SELECT COUNT(*) AS n FROM schema_migrations').get() as { n: number };
    expect(Number(applied.n)).toBe(MIGRATIONS.length);
    db2.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('creates the data tables in :memory:', () => {
    const db = openDb(':memory:');
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all() as { name: string }[]).map((r) => r.name);
    for (const t of ['files', 'sessions', 'requests', 'session_categories', 'session_hotspots', 'session_findings']) {
      expect(names).toContain(t);
    }
    db.close();
  });
});

describe('upsertSession', () => {
  it('re-upserting the same session does not duplicate rows', () => {
    const db = openDb(':memory:');
    const requests = [req('k1', 'main', T0), req('k2', 'main', T0 + 1000)];
    const a = analytics('s1', 'proj', T0, requests);
    const ref = { sessionId: 's1', main: '/nonexistent/main.jsonl', subagents: [] };
    const findings = [{ ruleId: 'R1', title: 'Rule one', priority: 'high', confidence: 'high' }];
    upsertSession(db, ref, requests, a, findings, PV);
    upsertSession(db, ref, requests, a, findings, PV);
    expect(count(db, 'sessions')).toBe(1);
    expect(count(db, 'requests')).toBe(2);
    expect(count(db, 'session_findings')).toBe(1);
    expect(count(db, 'session_hotspots')).toBe(1);
    expect(count(db, 'session_categories')).toBe(1); // zero-only category skipped
    const row = db.prepare('SELECT primary_model, cost_usd, no_cache_cost_usd FROM sessions').get() as Record<string, number | string>;
    expect(row.primary_model).toBe('claude-sonnet-4-5');
    expect(row.cost_usd).toBe(1.5);
    expect(row.no_cache_cost_usd).toBe(3);
    db.close();
  });

  it('two sessions sharing a request_key are not double counted', () => {
    const db = openDb(':memory:');
    const shared = req('shared', 'main', T0, 100, 1000, 50);
    const a1 = analytics('s1', 'proj', T0, [shared]);
    const a2 = analytics('s2', 'proj', T0 + 1000, [shared]);
    upsertSession(db, { sessionId: 's1', main: 'x', subagents: [] }, [shared], a1, [], PV);
    upsertSession(db, { sessionId: 's2', main: 'x', subagents: [] }, [shared], a2, [], PV);
    expect(count(db, 'requests')).toBe(1);
    const p = queryPeriods(db, 'day');
    expect(p).toHaveLength(1);
    expect(p[0]!.requests).toBe(1);
    expect(p[0]!.input).toBe(100);
    db.close();
  });
});

describe('queryPeriods', () => {
  it('buckets by local day, week and month, most recent first', () => {
    const db = openDb(':memory:');
    const d1 = [req('a1', 'main', T0), req('a2', 'main', T0 + 3600_000)];
    const d2 = [req('b1', 'main', T0 + DAY)];
    const m2 = [req('c1', 'main', new Date(2026, 1, 3, 12).getTime())];
    upsertSession(db, { sessionId: 's1', main: 'x', subagents: [] }, d1, analytics('s1', 'p', T0, d1), [], PV);
    upsertSession(db, { sessionId: 's2', main: 'x', subagents: [] }, [...d2, ...m2], analytics('s2', 'p', T0 + DAY, [...d2, ...m2]), [], PV);

    const days = queryPeriods(db, 'day');
    expect(days.map((d) => d.period)).toEqual(['2026-02-03', '2026-01-16', '2026-01-15']);
    expect(days[2]!.requests).toBe(2);
    expect(days[2]!.sessions).toBe(1);

    const months = queryPeriods(db, 'month');
    expect(months.map((m) => m.period)).toEqual(['2026-02', '2026-01']);
    expect(months[1]!.requests).toBe(3);

    const weeks = queryPeriods(db, 'week');
    expect(weeks.length).toBeGreaterThanOrEqual(2);
    expect(weeks[0]!.period).toMatch(/^2026-W\d{2}$/);
    const weekSum = weeks.reduce((s, w) => s + w.requests, 0);
    expect(weekSum).toBe(4);

    expect(queryPeriods(db, 'day', { limit: 1 })).toHaveLength(1);
    expect(queryPeriods(db, 'day', { project: 'nope' })).toHaveLength(0);
    db.close();
  });
});

describe('aggregations', () => {
  it('returns project, model, session, category, finding and trend views', () => {
    const db = openDb(':memory:');
    const r1 = [req('x1', 'main', T0)];
    const r2 = [req('x2', 'main', T0 + DAY)];
    upsertSession(db, { sessionId: 'a', main: 'x', subagents: [] }, r1, analytics('a', 'alpha', T0, r1, 2), [{ ruleId: 'R', title: 'T', priority: 'h', confidence: 'h' }], PV);
    upsertSession(db, { sessionId: 'b', main: 'x', subagents: [] }, r2, analytics('b', 'beta', T0 + DAY, r2, 5), [{ ruleId: 'R', title: 'T', priority: 'h', confidence: 'h' }], PV);
    expect(queryByProject(db).map((p) => p.project)).toEqual(['beta', 'alpha']);
    expect(queryByModel(db)[0]!.requests).toBe(2);
    expect(topSessions(db, 1)[0]!.session_id).toBe('b');
    expect(recentSessions(db, 1)[0]!.session_id).toBe('b');
    expect(topSessions(db, 10, 'alpha').map((s) => s.session_id)).toEqual(['a']);
    expect(categoryTotals(db)[0]!.category).toBe('tool.read');
    expect(recurringFindings(db)[0]).toMatchObject({ rule_id: 'R', sessions: 2 });
    const t = trend(db, 'month');
    expect(t[0]!.sessions).toBe(2);
    expect(t[0]!.avgCost).toBeCloseTo(3.5);
    expect(t[0]!.cacheHitRatio).toBeCloseTo(2000 / (2000 + 220), 5);
    db.close();
  });
});

describe('needsIngest', () => {
  it('detects unknown files, changes, and parser version changes', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-ing-'));
    const main = path.join(dir, 'main.jsonl');
    const sub = path.join(dir, 'sub.jsonl');
    fs.writeFileSync(main, '{"a":1}\n');
    fs.writeFileSync(sub, '{"b":2}\n');
    const db = openDb(':memory:');
    const ref = { main, subagents: [sub] };

    expect(needsIngest(db, ref, PV)).toBe(true);
    upsertSession(db, { sessionId: 's', main, subagents: [sub] }, [], analytics('s', 'p', T0, []), [], PV);
    expect(needsIngest(db, ref, PV)).toBe(false);
    expect(needsIngest(db, ref, 'other-version')).toBe(true);

    fs.appendFileSync(sub, '{"c":3}\n');
    expect(needsIngest(db, ref, PV)).toBe(true);

    db.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });
});

describe('deleteAllData', () => {
  it('removes all data rows but keeps the schema', () => {
    const db = openDb(':memory:');
    const r = [req('d1', 'main', T0)];
    upsertSession(db, { sessionId: 'd', main: 'x', subagents: [] }, r, analytics('d', 'p', T0, r), [{ ruleId: 'R', title: 'T', priority: 'h', confidence: 'h' }], PV);
    expect(count(db, 'sessions')).toBe(1);
    deleteAllData(db);
    for (const t of ['sessions', 'requests', 'session_categories', 'session_hotspots', 'session_findings', 'files']) {
      expect(count(db, t)).toBe(0);
    }
    expect(schemaVersion(db)).toBe(MIGRATIONS[MIGRATIONS.length - 1]!.version);
    db.close();
  });
});
