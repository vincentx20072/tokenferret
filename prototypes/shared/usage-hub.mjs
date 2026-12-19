// The usage hub: every AI coding tool's use in one place (Claude, then Codex, then Antigravity), for
// today, the last 7 days and the last 30, by tool and by model, with Claude's API-equivalent cost.
//
//   const hub = await usageHub();   // { asOf, periods, tools: [{ id, name, totals, models, ... }] }
//
// Reads Claude Code transcripts, Codex's session logs and Antigravity's conversation databases, all
// read-only (see shared/providers/). A month of transcripts can be hundreds of MB, so each file's
// requests are kept in a small index (time, model, token counts and the message id; never content) in
// the temp folder. Later runs read only what was added to each file since (logs only grow), so a run
// with the index takes about a second. Losing the index costs one slow run, nothing else.
//
// The first count can take half a minute on a month of logs, mostly disk reads. Reports don't wait for
// it: hubForReport() starts it in the background (`node shared/usage-hub.mjs --refresh`, one at a
// time) and says the totals arrive on the next run.
//
// "Tokens" are everything the model processed: input (cached or not), cache writes and output. Cached
// input is most of it and costs about a tenth, so for Claude the cost is the fairer comparison.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DAY = 864e5;
export const PERIODS = [
  { id: 'today', label: 'Today' },
  { id: 'week', label: '7 days' },
  { id: 'month', label: '30 days' },
];
const VERSION = 1;
export const defaultIndexFile = () => path.join(os.tmpdir(), 'token-ferret-usage', `index-v${VERSION}.json`);

const startOfDay = (t) => {
  const d = new Date(t);
  d.setHours(0, 0, 0, 0);
  return d.getTime();
};

function readIndex(file) {
  if (!file) return {};
  try {
    const x = JSON.parse(fs.readFileSync(file, 'utf8'));
    return x?.version === VERSION && x.files && typeof x.files === 'object' ? x.files : {};
  } catch {
    return {};
  }
}

function writeIndex(file, files) {
  if (!file) return;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    const tmp = `${file}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify({ version: VERSION, files }));
    fs.renameSync(tmp, file);
  } catch {
    /* next run reads the files again */
  }
}

/** Runs `fn` over `items`, `n` at a time. */
async function inPool(items, n, fn) {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    while (next < items.length) await fn(items[next++]);
  }));
}

/**
 * Records from every file touched since `since`. An unchanged file comes from the index; a file that
 * grew is read on from where the last run stopped (`end`); anything else is read whole. Files gone or
 * older than `since` drop out of the index. Returns { records, read } (read = files parsed now).
 */
async function recordsFrom(kind, list, readFile, index, since) {
  const entries = (index[kind] ??= {});
  const live = list.filter((f) => f.mtime >= since);
  const keep = new Set(live.map((f) => f.file));
  for (const k of Object.keys(entries)) if (!keep.has(k)) delete entries[k];
  const records = [];
  let read = 0;
  await inPool(live, 4, async (f) => {
    const e = entries[f.file];
    if (e && e.mtime === f.mtime && e.size === f.size) {
      records.push(...e.records);
      return;
    }
    try {
      const grew = e && Number.isFinite(e.end) && f.size >= e.end;
      const got = grew
        ? await readFile(f.file, { from: e.end, state: e.state, seen: new Set(e.records.map((r) => r.id).filter(Boolean)) })
        : await readFile(f.file, {});
      const all = grew ? e.records.concat(got.records) : got.records;
      entries[f.file] = { mtime: f.mtime, size: f.size, end: got.end, ...(got.state ? { state: got.state } : {}), records: all };
      records.push(...all);
      read++;
    } catch {
      delete entries[f.file];
    }
  });
  return { records, read };
}

const emptyBucket = () => ({ tokens: 0, requests: 0, cost: 0 });

/**
 * Adds records up by period and by model. `tokensOf(r)` and `costOf(r)` (null when the tool has no
 * prices here) are per tool. Records with the same `id` count once (a resumed Claude session copies
 * its history into the new file).
 */
function tally(records, { now, tokensOf, costOf }) {
  const from = { today: startOfDay(now), week: now - 7 * DAY, month: now - 30 * DAY };
  const totals = Object.fromEntries(PERIODS.map((p) => [p.id, emptyBucket()]));
  const models = {};
  const seen = new Set();
  let unpriced = 0;
  let last = 0;
  for (const r of records) {
    if (!(r.ts >= from.month) || r.ts > now + DAY) continue;
    if (r.id) {
      if (seen.has(r.id)) continue;
      seen.add(r.id);
    }
    const t = tokensOf(r);
    const c = costOf ? costOf(r) : null;
    if (costOf && c === null) unpriced++;
    for (const p of PERIODS) {
      if (r.ts < from[p.id]) continue;
      totals[p.id].tokens += t;
      totals[p.id].requests += 1;
      totals[p.id].cost += c ?? 0;
    }
    const m = (models[r.model] ??= emptyBucket());
    m.tokens += t;
    m.requests += 1;
    m.cost += c ?? 0;
    last = Math.max(last, r.ts);
  }
  return {
    totals,
    models: Object.entries(models).map(([name, b]) => ({ name, ...b })).sort((a, b) => b.tokens - a.tokens),
    unpriced,
    lastUsed: last || null,
  };
}

const SIMULATED = (now) => ({
  asOf: now,
  periods: PERIODS,
  demo: true,
  tools: [
    {
      id: 'claude', name: 'Claude', costed: true, lastUsed: now - 6 * 60000,
      totals: { today: { tokens: 41_300_000, requests: 384, cost: 18.62 }, week: { tokens: 296_000_000, requests: 2_910, cost: 131.4 }, month: { tokens: 1_140_000_000, requests: 11_204, cost: 512.9 } },
      models: [
        { name: 'claude-opus-5-5', tokens: 1_010_000_000, requests: 8_830, cost: 489.1 },
        { name: 'claude-haiku-5-5', tokens: 130_000_000, requests: 2_374, cost: 23.8 },
      ],
    },
    {
      id: 'codex', name: 'Codex', lastUsed: now - 2 * 3600000,
      totals: { today: { tokens: 6_100_000, requests: 88, cost: 0 }, week: { tokens: 41_200_000, requests: 612, cost: 0 }, month: { tokens: 133_000_000, requests: 2_031, cost: 0 } },
      models: [{ name: 'gpt-6.2-sol', tokens: 133_000_000, requests: 2_031, cost: 0 }],
    },
    {
      id: 'antigravity', name: 'Antigravity', confidence: 'low', lastUsed: now - 3 * DAY,
      totals: { today: { tokens: 0, requests: 0, cost: 0 }, week: { tokens: 6_800_000, requests: 140, cost: 0 }, month: { tokens: 9_900_000, requests: 201, cost: 0 } },
      models: [{ name: 'gemini-4-hydrogen', tokens: 9_900_000, requests: 201, cost: 0 }],
    },
  ],
});

/**
 * The hub. Tools with nothing in the last 30 days are left out. Never throws: a tool whose files
 * can't be read is skipped.
 *   now        the time to count back from
 *   simulate   demo figures instead of your files
 *   indexFile  where the per-file index lives (null: no index; every run reads everything)
 *   homes      { claude, codex, antigravity } folders, for tests
 */
export async function usageHub({ now = Date.now(), simulate = false, indexFile = defaultIndexFile(), homes = {} } = {}) {
  if (simulate) return SIMULATED(now);
  const since = now - 30 * DAY;
  const index = readIndex(indexFile);
  const tools = [];
  let read = 0;

  try {
    const claude = await import('./providers/claude.mjs');
    const { requestCost } = await import(new URL('../../dist/core/cost.js', import.meta.url).href);
    const list = await claude.claudeFiles(homes.claude ? { root: homes.claude } : {});
    const got = await recordsFrom('claude', list, claude.claudeFileRecords, index, since);
    read += got.read;
    const t = tally(got.records, {
      now,
      tokensOf: (r) => r.input + r.cacheRead + r.cacheWrite5m + r.cacheWrite1h + r.output,
      costOf: (r) => {
        const c = requestCost({ model: r.model, timestamp: r.ts, usage: r, speed: r.speed, inferenceGeo: r.geo, webSearchRequests: r.web ?? 0 });
        return c.priced === false ? null : c.total;
      },
    });
    if (t.totals.month.requests) tools.push({ id: 'claude', name: 'Claude', costed: true, ...t });
  } catch {
    /* no Claude Code transcripts, or the engine isn't built */
  }

  try {
    const codex = await import('./providers/codex.mjs');
    const list = await codex.codexFiles(homes.codex ? { home: homes.codex } : {});
    const got = await recordsFrom('codex', list, codex.codexFileRecords, index, since);
    read += got.read;
    const t = tally(got.records, { now, tokensOf: (r) => r.input + r.cached + r.output });
    if (t.totals.month.requests) tools.push({ id: 'codex', name: 'Codex', ...t });
  } catch {
    /* no Codex on this computer */
  }

  try {
    // Antigravity keeps a few small databases: read directly, no index.
    const agy = await import('./providers/antigravity.mjs');
    const records = await agy.antigravityRecordsSince({ since, ...(homes.antigravity ? { home: homes.antigravity } : {}) });
    const t = tally(records, { now, tokensOf: (r) => r.input + r.cached + r.output });
    if (t.totals.month.requests) tools.push({ id: 'antigravity', name: 'Antigravity', confidence: 'low', ...t });
  } catch {
    /* no Antigravity on this computer */
  }

  if (read || (indexFile && !fs.existsSync(indexFile))) writeIndex(indexFile, index);
  return { asOf: now, periods: PERIODS, tools, read };
}

// ---- For reports: never wait on the first count ---------------------------------------------------

const lockFile = (indexFile) => `${indexFile}.lock`;

/** True while a background count holds the lock (a lock older than 10 minutes is stale). */
function counting(indexFile) {
  try {
    return Date.now() - fs.statSync(lockFile(indexFile)).mtimeMs < 10 * 60000;
  } catch {
    return false;
  }
}

/** Starts the first count in its own process, so the report can finish now. */
function countInBackground() {
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), '--refresh'], { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => {});
    child.unref();
  } catch {
    /* the next report tries again */
  }
}

/**
 * The hub for a report. With an index, it's counted here (only what changed). Without one, the first
 * count starts in the background and the answer is { pending: true }; the totals appear next run.
 */
export async function hubForReport({ simulate = false, now = Date.now(), indexFile = defaultIndexFile() } = {}) {
  if (simulate) return usageHub({ simulate, now });
  if (!fs.existsSync(indexFile)) {
    if (!counting(indexFile)) countInBackground();
    return { pending: true, periods: PERIODS, tools: [] };
  }
  return usageHub({ now, indexFile });
}

// node shared/usage-hub.mjs --refresh   builds or updates the index (one count at a time), then exits.
const isMain = (() => {
  try {
    return path.resolve(process.argv[1] ?? '').toLowerCase() === path.resolve(fileURLToPath(import.meta.url)).toLowerCase();
  } catch {
    return false;
  }
})();
if (isMain && process.argv.includes('--refresh')) {
  const indexFile = defaultIndexFile();
  const lock = lockFile(indexFile);
  if (!counting(indexFile)) {
    fs.mkdirSync(path.dirname(lock), { recursive: true });
    fs.writeFileSync(lock, String(process.pid));
    try {
      await usageHub({ indexFile });
    } finally {
      fs.rmSync(lock, { force: true });
    }
  }
}
