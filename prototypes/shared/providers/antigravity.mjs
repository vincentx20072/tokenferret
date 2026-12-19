// Google Antigravity CLI ("agy") local-data reader for Token Ferret.
//
// Reads only <home>/conversations/<uuid>.db (SQLite, opened read-only via node:sqlite).
// Never writes under the Antigravity home, never opens credential/auth files, never reads
// cache/, settings.json, history.jsonl or logs. Plain ESM, no dependencies.
//
// Storage (observed on disk; semantics are INFERRED from value shapes, so every result is
// marked confidence: 'low'):
//
//   steps (rows = trajectory steps)
//     metadata        protobuf. Field map used:
//                       /1/1  seconds since epoch   (Timestamp-like, step creation time)
//                       /1/2  nanoseconds
//                     Also carries generation UUID strings, which is the join key to gen_metadata.
//     step_payload    protobuf. Scanned only for UUID-shaped strings (join key). Not decoded further.
//
//   gen_metadata (rows = one per model generation / request)
//     data            protobuf. Field map used:
//                       /4          generation UUID (string)                   -> join to steps
//                       /1          generation message
//                       /1/19       model name (string, e.g. "gemini-...")
//                       /1/4        usage message (fallback /1/17/2, same shape):
//                         /2        input / prompt tokens (includes cached; cached <= input held
//                                   for every row checked)
//                         /3        output (candidate) tokens
//                         /9        reasoning ("thoughts") tokens
//                         /10       cached input tokens
//                         /5        running total-like counter; NOT used (does not equal /2+/3)
//                       /1/11, /1/12  latencies in ns (not used)
//                     Usage values per request are available here; no per-request timestamp is
//                     stored on the row, so the time comes from the step that carries its UUID.
//
// Quota/limit data: none found in the conversation databases, cache/, settings.json or history.jsonl.
// latestAntigravityLimits therefore returns null. Prose mentions of limits inside conversation text
// are not parsed.
//
// Plain-text fields are never returned, only ids, model names and numbers.

import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';

// ---- paths ---------------------------------------------------------------------------------

export function antigravityHome(env = process.env) {
  if (env && env.ANTIGRAVITY_HOME) return env.ANTIGRAVITY_HOME;
  return path.join(os.homedir(), '.gemini', 'antigravity-cli');
}

function conversationsDir(home) {
  return path.join(home ?? antigravityHome(), 'conversations');
}

// ---- sqlite loading (dynamic so a missing module degrades to empty results) ------------------

let sqlitePromise = null;
// node:sqlite prints an "experimental feature" warning on first use; that is noise in a report, so this
// one warning is dropped and every other warning still goes to Node's usual handlers.
function quietSqliteWarning() {
  const handlers = process.listeners('warning');
  process.removeAllListeners('warning');
  process.on('warning', (w) => {
    if (w?.name === 'ExperimentalWarning' && /sqlite/i.test(w.message)) return;
    for (const h of handlers) h(w);
  });
}
function loadDatabaseSync() {
  if (!sqlitePromise) quietSqliteWarning();
  sqlitePromise ??= import('node:sqlite').then(
    (m) => m.DatabaseSync ?? null,
    () => null,
  );
  return sqlitePromise;
}

// ---- minimal protobuf wire-format reader ----------------------------------------------------

function readVarint(buf, pos, end) {
  let result = 0n;
  let shift = 0n;
  for (;;) {
    if (pos >= end) throw new RangeError('truncated varint');
    const b = buf[pos++];
    result |= BigInt(b & 0x7f) << shift;
    if (!(b & 0x80)) break;
    shift += 7n;
    if (shift > 63n) throw new RangeError('varint too long');
  }
  return [result, pos];
}

// Returns [{ num, wt, v? (number, wt 0), raw? (Buffer, wt 2) }]. Throws on malformed input.
function parseFields(buf, start = 0, end = buf.length) {
  const out = [];
  let pos = start;
  while (pos < end) {
    let key;
    [key, pos] = readVarint(buf, pos, end);
    const num = Number(key >> 3n);
    const wt = Number(key & 7n);
    if (num === 0) throw new RangeError('field number 0');
    if (wt === 0) {
      let v;
      [v, pos] = readVarint(buf, pos, end);
      out.push({ num, wt, v: Number(v) });
    } else if (wt === 1) {
      if (pos + 8 > end) throw new RangeError('truncated fixed64');
      pos += 8;
      out.push({ num, wt });
    } else if (wt === 5) {
      if (pos + 4 > end) throw new RangeError('truncated fixed32');
      pos += 4;
      out.push({ num, wt });
    } else if (wt === 2) {
      let len;
      [len, pos] = readVarint(buf, pos, end);
      const n = Number(len);
      if (pos + n > end) throw new RangeError('truncated length-delimited field');
      out.push({ num, wt, raw: buf.subarray(pos, pos + n) });
      pos += n;
    } else {
      throw new RangeError('unsupported wire type ' + wt);
    }
  }
  return out;
}

function varintField(fields, num) {
  const f = fields.find((x) => x.num === num && x.wt === 0);
  return f ? f.v : null;
}

function bytesField(fields, num) {
  const f = fields.find((x) => x.num === num && x.wt === 2);
  return f ? f.raw : null;
}

function subMessage(fields, num) {
  const raw = bytesField(fields, num);
  if (!raw) return null;
  try {
    return parseFields(raw);
  } catch {
    return null;
  }
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UUID_SCAN_RE = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const MODEL_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{1,63}$/;

// ---- decoding -------------------------------------------------------------------------------

function num(v) {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : 0;
}

// Timestamp-like message { 1: seconds, 2: nanos } -> epoch ms, or null.
function decodeStepTime(metaFields) {
  const ts = subMessage(metaFields, 1);
  if (!ts) return null;
  const seconds = varintField(ts, 1);
  if (seconds == null || seconds <= 0) return null;
  const nanos = varintField(ts, 2) ?? 0;
  return seconds * 1000 + Math.floor(nanos / 1e6);
}

// One gen_metadata row -> { id, model, input, cached, output, reasoning } or null.
function decodeGeneration(buf) {
  const top = parseFields(buf);
  const gen = subMessage(top, 1);
  if (!gen) return null;
  let usage = subMessage(gen, 4);
  if (!usage) {
    const alt = subMessage(gen, 17);
    usage = alt ? subMessage(alt, 2) : null;
  }
  if (!usage) return null;
  const input = varintField(usage, 2);
  const output = varintField(usage, 3);
  if (input == null && output == null) return null;

  const idRaw = bytesField(top, 4);
  const id = idRaw ? idRaw.toString('utf8') : null;
  const modelRaw = bytesField(gen, 19);
  const modelText = modelRaw ? modelRaw.toString('utf8') : '';
  return {
    id: id && UUID_RE.test(id) ? id : null,
    model: MODEL_RE.test(modelText) ? modelText : 'unknown',
    input: num(input),
    cached: num(varintField(usage, 10)),
    output: num(output),
    reasoning: num(varintField(usage, 9)),
  };
}

// Opens one conversation DB read-only and returns its usage rows with step timestamps.
// Any failure (missing file, locked, corrupt, unknown schema) yields an empty result.
async function loadConversation(file) {
  const empty = { stepTimes: [], gens: [], skipped: 0 };
  const DatabaseSync = await loadDatabaseSync();
  if (!DatabaseSync) return empty;

  let db;
  try {
    db = new DatabaseSync(file, { readOnly: true });
  } catch {
    return empty;
  }
  try {
    const timeline = new Map(); // generation UUID -> epoch ms of the step that carries it
    const stepTimes = [];
    try {
      const rows = db.prepare('SELECT metadata, step_payload FROM steps').all();
      for (const row of rows) {
        let stepMs = null;
        if (row.metadata) {
          try {
            stepMs = decodeStepTime(parseFields(Buffer.from(row.metadata)));
          } catch {
            stepMs = null;
          }
        }
        if (stepMs != null) stepTimes.push(stepMs);
        const texts = [row.metadata, row.step_payload]
          .filter(Boolean)
          .map((b) => Buffer.from(b).toString('latin1'));
        for (const t of texts) {
          for (const m of t.matchAll(UUID_SCAN_RE)) {
            const id = m[0].toLowerCase();
            if (!timeline.has(id) && stepMs != null) timeline.set(id, stepMs);
          }
        }
      }
    } catch {
      /* no steps table (unknown schema): usage can still be read without times */
    }

    const gens = [];
    let skipped = 0;
    try {
      const rows = db.prepare('SELECT data FROM gen_metadata ORDER BY idx').all();
      for (const row of rows) {
        if (!row.data) {
          skipped++;
          continue;
        }
        let g = null;
        try {
          g = decodeGeneration(Buffer.from(row.data));
        } catch {
          g = null;
        }
        if (!g) {
          skipped++;
          continue;
        }
        gens.push({ ...g, ts: g.id ? timeline.get(g.id.toLowerCase()) ?? null : null });
      }
    } catch {
      /* no gen_metadata table: unknown schema */
    }
    return { stepTimes, gens, skipped };
  } catch {
    return empty;
  } finally {
    try {
      db.close();
    } catch {
      /* already closed */
    }
  }
}

// ---- aggregation helpers --------------------------------------------------------------------

function emptyTotals() {
  return { requests: 0, input: 0, cachedInput: 0, output: 0, reasoning: 0 };
}

function emptyModel() {
  return { requests: 0, input: 0, cachedInput: 0, output: 0, reasoning: 0 };
}

// Same convention as codex.mjs: `input` is uncached input only.
function addUsage(bucket, g) {
  const cached = Math.min(g.cached, g.input);
  bucket.requests += 1;
  bucket.input += g.input - cached;
  bucket.cachedInput += cached;
  bucket.output += g.output;
  bucket.reasoning += g.reasoning;
}

// mtime of a DB, including its WAL (recent writes may sit there until checkpoint).
async function dbMtime(file) {
  let mtime = 0;
  for (const f of [file, file + '-wal']) {
    try {
      const st = await fs.promises.stat(f);
      mtime = Math.max(mtime, st.mtimeMs);
    } catch {
      /* missing WAL is normal */
    }
  }
  return mtime;
}

async function collectConversationFiles(home) {
  let names;
  try {
    names = await fs.promises.readdir(conversationsDir(home));
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    if (!name.endsWith('.db')) continue; // skips -wal / -shm sidecars
    const file = path.join(conversationsDir(home), name);
    out.push({ file, mtime: await dbMtime(file) });
  }
  return out;
}

// ---- public API -----------------------------------------------------------------------------

// Newest first by mtime. Returns [{ id, file, mtime }]. Missing folder yields [].
export async function listAntigravitySessions({ home = antigravityHome(), limit = 40 } = {}) {
  const files = await collectConversationFiles(home);
  files.sort((a, b) => b.mtime - a.mtime);
  return files.slice(0, Math.max(0, limit)).map((f) => ({
    id: path.basename(f.file, '.db'),
    file: f.file,
    mtime: f.mtime,
  }));
}

// Session-level summary for one conversation DB.
export async function readAntigravitySession(file) {
  const summary = {
    id: path.basename(file, '.db'),
    startedAt: null,
    endedAt: null,
    models: {},
    totals: emptyTotals(),
    limits: null,
    confidence: 'low',
    skipped: 0,
  };
  const conv = await loadConversation(file);
  summary.skipped = conv.skipped;

  const times = [...conv.stepTimes];
  for (const g of conv.gens) {
    if (g.ts != null) times.push(g.ts);
    if (!summary.models[g.model]) summary.models[g.model] = emptyModel();
    addUsage(summary.models[g.model], g);
    addUsage(summary.totals, g);
  }
  if (times.length) {
    summary.startedAt = Math.min(...times);
    summary.endedAt = Math.max(...times);
  }
  return summary;
}

// Quota/limit data is not stored in the local files (see header comment). Always null for now.
export async function latestAntigravityLimits() {
  return null;
}

// Sum usage for generations whose step time is at or after `since` (ms epoch or date string).
export async function antigravityUsageSince({ home = antigravityHome(), since } = {}) {
  const sinceMs = typeof since === 'number' ? since : Date.parse(since);
  const result = {
    since: Number.isFinite(sinceMs) ? sinceMs : null,
    totals: emptyTotals(),
    models: {},
    sessions: 0,
    confidence: 'low',
  };
  if (!Number.isFinite(sinceMs)) return result;

  const files = (await collectConversationFiles(home)).filter((f) => f.mtime >= sinceMs);
  for (const f of files) {
    const conv = await loadConversation(f.file);
    let touched = false;
    for (const g of conv.gens) {
      if (g.ts == null || g.ts < sinceMs) continue;
      if (!result.models[g.model]) result.models[g.model] = emptyModel();
      addUsage(result.models[g.model], g);
      addUsage(result.totals, g);
      touched = true;
    }
    if (touched) result.sessions += 1;
  }
  return result;
}

// ---- for the usage hub (shared/usage-hub.mjs) ---------------------------------------------------

/**
 * One record per generation at or after `since`: { ts, model, input (uncached), cached, output }.
 * Gemini counts thinking apart from the answer, so output here includes the reasoning tokens.
 */
export async function antigravityRecordsSince({ home = antigravityHome(), since = 0 } = {}) {
  const out = [];
  for (const f of await collectConversationFiles(home)) {
    if (f.mtime < since) continue;
    let conv;
    try {
      conv = await loadConversation(f.file);
    } catch {
      continue;
    }
    for (const g of conv.gens) {
      if (g.ts == null || g.ts < since) continue;
      const cached = Math.min(g.cached, g.input);
      out.push({ ts: g.ts, model: g.model, input: g.input - cached, cached, output: g.output + g.reasoning });
    }
  }
  return out;
}
