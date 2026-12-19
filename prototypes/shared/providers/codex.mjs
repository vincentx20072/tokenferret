// OpenAI Codex CLI session-log reader for Token Ferret.
//
// Reads only rollout-*.jsonl files under <codexHome>/sessions/YYYY/MM/DD/.
// Never opens auth.json, config.toml or any other file in the Codex home.
// Plain ESM, no dependencies.
//
// Log shape (per line): { timestamp, type, payload }
//   session_meta            payload.id, payload.cwd
//   turn_context            payload.model (applies to following token_count events)
//   event_msg/token_count   payload.info = { total_token_usage, last_token_usage,
//                           model_context_window } | null,
//                           payload.rate_limits = { primary, secondary } (window_minutes
//                           300 = five-hour, 10080 = weekly; resets_at in epoch seconds)

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import readline from 'node:readline';
import { matchingLines } from './lines.mjs';

const FIVE_HOUR_MIN = 300;
const WEEK_MIN = 10080;

export function codexHome(env = process.env) {
  if (env && env.CODEX_HOME) return env.CODEX_HOME;
  return path.join(os.homedir(), '.codex');
}

function sessionsDir(home) {
  return path.join(home ?? codexHome(), 'sessions');
}

// Recursively collect rollout files with their mtimes. Missing folders yield [].
async function collectRolloutFiles(home) {
  const out = [];
  async function walk(dir) {
    let entries;
    try {
      entries = await fs.promises.readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isDirectory()) {
        await walk(p);
      } else if (e.isFile() && e.name.startsWith('rollout-') && e.name.endsWith('.jsonl')) {
        try {
          const st = await fs.promises.stat(p);
          out.push({ file: p, mtime: st.mtimeMs, size: st.size });
        } catch {
          /* vanished between readdir and stat */
        }
      }
    }
  }
  await walk(sessionsDir(home));
  return out;
}

function parseLine(line) {
  if (!line || !line.trim()) return null;
  try {
    const o = JSON.parse(line);
    return o && typeof o === 'object' ? o : null;
  } catch {
    return null;
  }
}

function toMs(ts) {
  if (typeof ts !== 'string' && typeof ts !== 'number') return NaN;
  return Date.parse(ts);
}

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : 0;
}

// Map a Codex rate_limits object to { fiveHour, weekly }.
// Uses window_minutes when present; falls back to primary=fiveHour, secondary=weekly.
function mapRateLimits(rl) {
  if (!rl || typeof rl !== 'object') return null;
  const out = { fiveHour: null, weekly: null };
  const windows = [['primary', rl.primary], ['secondary', rl.secondary]];
  for (const [name, w] of windows) {
    if (!w || typeof w !== 'object') continue;
    const windowMinutes = typeof w.window_minutes === 'number' ? w.window_minutes : null;
    const resetsAt =
      typeof w.resets_at === 'number' && Number.isFinite(w.resets_at) ? w.resets_at * 1000 : null;
    const win = {
      usedPct: typeof w.used_percent === 'number' ? w.used_percent : null,
      resetsAt,
      windowMinutes,
    };
    let slot = null;
    if (windowMinutes === WEEK_MIN) slot = 'weekly';
    else if (windowMinutes === FIVE_HOUR_MIN) slot = 'fiveHour';
    else if (windowMinutes === null) slot = name === 'primary' ? 'fiveHour' : 'weekly';
    if (slot && !out[slot]) out[slot] = win;
  }
  if (!out.fiveHour && !out.weekly) return null;
  return out;
}

function emptyTotals() {
  return { requests: 0, input: 0, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0, total: 0 };
}

function emptyModel() {
  return { requests: 0, input: 0, cachedInput: 0, cacheWrite: 0, output: 0, reasoning: 0 };
}

// Add one request's usage to a bucket. `bucket` is either a totals object (with total)
// or a per-model object (without total); `total` is only added when present on the bucket.
function addUsage(bucket, last) {
  const cached = num(last.cached_input_tokens);
  const inputAll = num(last.input_tokens);
  bucket.requests += 1;
  bucket.input += Math.max(0, inputAll - cached); // uncached input only
  bucket.cachedInput += cached;
  bucket.cacheWrite += num(last.cache_write_input_tokens);
  bucket.output += num(last.output_tokens);
  bucket.reasoning += num(last.reasoning_output_tokens);
  if ('total' in bucket) bucket.total += num(last.total_tokens);
}

// Stream a session file, calling handlers.onUsage once per non-duplicate token_count with usable
// info, handlers.onRateLimits for every token_count carrying limits, and handlers.onLine for every line.
async function streamSession(file, handlers) {
  const stream = fs.createReadStream(file, { encoding: 'utf8' });
  stream.on('error', () => stream.destroy());
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let model = 'unknown';
  let prevTotalKey = null;
  try {
    for await (const line of rl) {
      const o = parseLine(line);
      if (!o) continue;
      const ts = toMs(o.timestamp);
      const payload = o.payload && typeof o.payload === 'object' ? o.payload : {};
      if (handlers.onLine) handlers.onLine({ o, ts, payload });

      if (o.type === 'turn_context') {
        if (typeof payload.model === 'string' && payload.model) model = payload.model;
        continue;
      }
      if (o.type !== 'event_msg' || payload.type !== 'token_count') continue;

      const info = payload.info;
      const rateLimits = mapRateLimits(payload.rate_limits);
      if (!info || typeof info !== 'object') {
        if (rateLimits && handlers.onRateLimits) handlers.onRateLimits(rateLimits, ts);
        continue;
      }
      const last = info.last_token_usage;
      const total = info.total_token_usage;
      if (!last || typeof last !== 'object') continue;

      // Duplicate emission: identical running total to the previous counted event.
      const totalKey = total ? JSON.stringify(total) : null;
      const duplicate = totalKey !== null && totalKey === prevTotalKey;
      if (totalKey !== null) prevTotalKey = totalKey;
      if (rateLimits && handlers.onRateLimits) handlers.onRateLimits(rateLimits, ts);
      if (duplicate) continue;

      handlers.onUsage?.({
        ts,
        model,
        last,
        contextWindow: typeof info.model_context_window === 'number' ? info.model_context_window : null,
      });
    }
  } finally {
    rl.close();
    stream.destroy();
  }
}

// Session-level summary for one rollout file.
export async function readCodexSession(file) {
  const base = path.basename(file, '.jsonl');
  const summary = {
    id: base,
    cwd: null,
    startedAt: null,
    endedAt: null,
    models: {},
    totals: emptyTotals(),
    peakContext: 0,
    contextWindow: null,
    rateLimits: null,
  };
  let minTs = Infinity;
  let maxTs = -Infinity;
  let metaSeen = false;

  await streamSession(file, {
    onLine({ o, ts, payload }) {
      if (Number.isFinite(ts)) {
        if (ts < minTs) minTs = ts;
        if (ts > maxTs) maxTs = ts;
      }
      if (!metaSeen && o.type === 'session_meta') {
        metaSeen = true;
        if (typeof payload.id === 'string') summary.id = payload.id;
        else if (typeof payload.session_id === 'string') summary.id = payload.session_id;
        if (typeof payload.cwd === 'string') summary.cwd = payload.cwd;
      }
    },
    onRateLimits(rl) {
      summary.rateLimits = rl; // later lines overwrite: latest wins
    },
    onUsage({ model, last, contextWindow }) {
      if (!summary.models[model]) summary.models[model] = emptyModel();
      addUsage(summary.models[model], last);
      addUsage(summary.totals, last);
      const ctx = num(last.input_tokens);
      if (ctx > summary.peakContext) summary.peakContext = ctx;
      if (contextWindow != null) summary.contextWindow = contextWindow;
    },
  });

  summary.startedAt = Number.isFinite(minTs) ? minTs : null;
  summary.endedAt = Number.isFinite(maxTs) ? maxTs : null;
  return summary;
}

// Newest session files first, by mtime. Returns [{ id, file, mtime, cwd? }].
export async function listCodexSessions({ home = codexHome(), limit = 40 } = {}) {
  const files = await collectRolloutFiles(home);
  files.sort((a, b) => b.mtime - a.mtime);
  const top = files.slice(0, Math.max(0, limit));
  const out = [];
  for (const f of top) {
    const meta = await readSessionMeta(f.file);
    out.push({
      id: meta.id ?? path.basename(f.file, '.jsonl'),
      file: f.file,
      mtime: f.mtime,
      ...(meta.cwd ? { cwd: meta.cwd } : {}),
    });
  }
  return out;
}

// Read only the first few lines to find session_meta (id, cwd).
async function readSessionMeta(file) {
  const stream = fs.createReadStream(file, { encoding: 'utf8' });
  stream.on('error', () => stream.destroy());
  const rl = readline.createInterface({ input: stream, crlfDelay: Infinity });
  let n = 0;
  try {
    for await (const line of rl) {
      if (++n > 20) break;
      const o = parseLine(line);
      if (o && o.type === 'session_meta' && o.payload && typeof o.payload === 'object') {
        const id = typeof o.payload.id === 'string' ? o.payload.id : typeof o.payload.session_id === 'string' ? o.payload.session_id : null;
        return { id, cwd: typeof o.payload.cwd === 'string' ? o.payload.cwd : null };
      }
    }
  } catch {
    /* unreadable: fall back to filename */
  } finally {
    rl.close();
    stream.destroy();
  }
  return {};
}

// Most recent rate limits across the newest few session files.
// Windows whose resetsAt is already past are marked reset: true with usedPct 0.
export async function latestCodexLimits({ home = codexHome(), now = Date.now() } = {}) {
  const files = await collectRolloutFiles(home);
  files.sort((a, b) => b.mtime - a.mtime);
  let best = null;
  for (const f of files.slice(0, 5)) {
    let fileLatest = null;
    try {
      await streamSession(f.file, {
        onRateLimits(rl, ts) {
          fileLatest = { rl, ts: Number.isFinite(ts) ? ts : f.mtime };
        },
        onUsage() {},
      });
    } catch {
      continue;
    }
    if (fileLatest && (!best || fileLatest.ts > best.seenAt)) {
      best = { rl: fileLatest.rl, seenAt: fileLatest.ts };
    }
  }
  if (!best) return null;
  const mark = (w) => {
    if (!w) return null;
    const past = w.resetsAt != null && w.resetsAt <= now;
    return past
      ? { usedPct: 0, resetsAt: w.resetsAt, windowMinutes: w.windowMinutes, reset: true }
      : { usedPct: w.usedPct, resetsAt: w.resetsAt, windowMinutes: w.windowMinutes, reset: false };
  };
  return { fiveHour: mark(best.rl.fiveHour), weekly: mark(best.rl.weekly), seenAt: best.seenAt };
}

// Sum token usage for events at or after `since` (ms epoch) across sessions modified since then.
export async function codexUsageSince({ home = codexHome(), since } = {}) {
  const sinceMs = typeof since === 'number' ? since : toMs(since);
  const result = { since: Number.isFinite(sinceMs) ? sinceMs : null, totals: emptyTotals(), models: {}, sessions: 0 };
  if (!Number.isFinite(sinceMs)) return result;
  const files = (await collectRolloutFiles(home)).filter((f) => f.mtime >= sinceMs);
  for (const f of files) {
    let touched = false;
    try {
      await streamSession(f.file, {
        onUsage({ ts, model, last }) {
          if (!Number.isFinite(ts) || ts < sinceMs) return;
          if (!result.models[model]) result.models[model] = emptyModel();
          addUsage(result.models[model], last);
          addUsage(result.totals, last);
          touched = true;
        },
      });
    } catch {
      continue; // file vanished or unreadable: skip
    }
    if (touched) result.sessions += 1;
  }
  return result;
}

// ---- for the usage hub (shared/usage-hub.mjs) ---------------------------------------------------

/** Every rollout file with its mtime: [{ file, mtime }]. */
export async function codexFiles({ home = codexHome() } = {}) {
  return collectRolloutFiles(home);
}

/**
 * The counted requests in a rollout file, from byte `from` on: { records, end, state }. Each record is
 * { ts, model, input (uncached), cached, output }; pass `end` and `state` back to read on from there.
 * The same rules as streamSession (model from turn_context, repeated running totals skipped), but only
 * the lines that can matter are parsed, which makes a month of logs several times quicker to read.
 */
export async function codexFileRecords(file, { from = 0, state = {} } = {}) {
  const out = [];
  let model = state.model ?? 'unknown';
  let prevTotalKey = state.prevTotalKey ?? null;
  const { lines, end } = await matchingLines(file, ['"turn_context"', '"token_count"'], from);
  for (const line of lines) {
    const o = parseLine(line);
    if (!o) continue;
    const payload = o.payload && typeof o.payload === 'object' ? o.payload : {};
    if (o.type === 'turn_context') {
      if (typeof payload.model === 'string' && payload.model) model = payload.model;
      continue;
    }
    if (o.type !== 'event_msg' || payload.type !== 'token_count') continue;
    const info = payload.info;
    if (!info || typeof info !== 'object') continue;
    const last = info.last_token_usage;
    const total = info.total_token_usage;
    if (!last || typeof last !== 'object') continue;
    const totalKey = total ? JSON.stringify(total) : null;
    const duplicate = totalKey !== null && totalKey === prevTotalKey;
    if (totalKey !== null) prevTotalKey = totalKey;
    if (duplicate) continue;
    const ts = toMs(o.timestamp);
    if (!Number.isFinite(ts)) continue;
    const cached = num(last.cached_input_tokens);
    out.push({ ts, model, input: Math.max(0, num(last.input_tokens) - cached), cached, output: num(last.output_tokens) });
  }
  return { records: out, end, state: { model, prevTotalKey } };
}
