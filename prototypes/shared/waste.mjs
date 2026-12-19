// Waste finder for the Token Ferret report: what in a session was paid for and bought nothing, with a
// pointer to the exact file, command or moment, plus the agent tree (main thread and subagents).
//
// Two kinds of result, kept apart so the headline number stays defensible:
//   wasted   money that bought nothing: unchanged re-reads, files read again after a compaction,
//            identical commands, searches and fetches that returned the same output, error loops,
//            failed edits, interrupted or rejected turns, cache rebuilds after idle expiry, cache
//            writes never read back, MCP tool definitions for servers never called.
//   leaner   could have been cheaper, not waste as such: very large tool results, the fixed overhead
//            on every request, lookups run on a top-tier model, prompts that look like corrections.
//
// Runs in the analysis worker on the parsed session (SessionModel), the production analytics and the
// extras from metrics.mjs. Read-only. Costs are API-equivalent list prices. A request's cost is shared
// equally between the tool calls it made, so one failed call in a batch of five is charged a fifth.
// Labels come from the engine and are already redacted (e.g. "npm test", "src/app.ts").
import fs from 'node:fs';

const M = 1e6;
const BIG_RESULT = 10_000;
const LOOP_MIN = 3;
const REPEAT_MIN = 300; // tokens of output before an identical re-run counts as waste
const LOOKUP_TOOLS = new Set(['Grep', 'Glob', 'LS', 'WebSearch']);
const COMMAND_TOOLS = new Set(['Bash', 'PowerShell']);
const EDIT_TOOLS = new Set(['Edit', 'MultiEdit', 'Write', 'NotebookEdit']);
const SIMPLE_TOOLS = new Set(['Read', 'Grep', 'Glob', 'LS', 'WebSearch']);
const CHEAP_MODEL = 'claude-haiku-5-5';
const CORRECTION = /^\s*(no\b|nope\b|wrong\b|that'?s (wrong|not)|that is (wrong|not)|undo\b|revert\b|roll ?back\b|not what i\b|don'?t do that|stop\b|actually,? (no|don'?t))/i;

const TYPES = ['input', 'cacheWrite5m', 'cacheWrite1h', 'cacheRead', 'output'];
const promptTokens = (u) => u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;

/** One finding row: where it happened, how often, when, and what it cost. */
function row(kind, where, extra = {}) {
  return { kind, where, count: 0, cost: 0, tokens: 0, first: Infinity, last: 0, thread: 'main', ...extra };
}
function add(r, cost, tokens, ts) {
  r.count++;
  r.cost += cost;
  r.tokens += tokens;
  if (ts < r.first) r.first = ts;
  if (ts > r.last) r.last = ts;
  return r;
}
const finish = (rows) => rows.filter((r) => r.count > 0).map((r) => ({ ...r, first: Number.isFinite(r.first) ? r.first : null })).sort((p, q) => q.cost - p.cost);

/**
 * @param model  the adapter's SessionModel
 * @param a      analyseSession(model)
 * @param lib    dist/core/cost.js ({ requestRates })
 * @param extras sessionMetrics(...) for this session
 */
export function scanWaste(model, a, lib, extras = {}) {
  const ratesOf = (r) => lib.requestRates?.(r);
  const costWith = (k, u) => (k ? TYPES.reduce((x, t) => x + ((u[t] ?? 0) * k[t]) / M, 0) : 0);
  const reqCost = new Map();
  for (const r of model.requests) reqCost.set(r.key, r.inheritedFrom ? 0 : costWith(ratesOf(r), r.usage));

  // Walk each thread in order: which request issued each tool call, and its share of that request.
  const impact = new Map((a.items ?? []).map((it) => [it.id, it]));
  const calls = []; // { item, impact, producer, share, epoch }
  const threadReqs = new Map();
  const compactions = new Map();
  const userTurns = new Map();
  for (const t of model.threads) {
    let producer = null;
    let batch = [];
    let epoch = 0;
    const reqs = [];
    const flush = () => {
      for (const c of batch) c.share = producer ? (reqCost.get(producer.key) ?? 0) / batch.length : 0;
      batch = [];
    };
    for (const ev of t.timeline) {
      if (ev.type === 'request') {
        flush();
        producer = ev.request;
        if (!producer.inheritedFrom) reqs.push(producer);
      } else if (ev.type === 'compaction') {
        epoch++;
        (compactions.get(t.id) ?? compactions.set(t.id, []).get(t.id)).push(ev.timestamp);
      } else if (ev.type === 'user-turn') {
        (userTurns.get(t.id) ?? userTurns.set(t.id, []).get(t.id)).push(ev.timestamp);
      } else if (ev.type === 'item' && ev.item.tool) {
        const c = { item: ev.item, impact: impact.get(ev.item.id), producer, share: 0, epoch, thread: t.id };
        calls.push(c);
        batch.push(c);
      }
    }
    flush();
    threadReqs.set(t.id, reqs);
  }
  const costOfItem = (c) => c.impact?.cost ?? 0;
  const tokensOf = (c) => c.impact?.tokens ?? c.item.estTokens ?? 0;
  const label = (c) => c.item.label || c.item.filePath || c.item.tool;
  const between = (thread, from, to) => (threadReqs.get(thread) ?? []).filter((r) => r.timestamp > from && r.timestamp <= to).reduce((x, r) => x + (reqCost.get(r.key) ?? 0), 0);

  // ---- Duplicate work: the same output fetched again ---------------------------------------------
  const rereads = new Map();
  const afterCompaction = new Map();
  const repeats = new Map();
  const seen = new Map();
  for (const c of [...calls].sort((p, q) => p.item.timestamp - q.item.timestamp)) {
    const it = c.item;
    if (it.isError || !it.fingerprint) continue;
    const isRead = it.tool === 'Read' && it.filePath;
    const isRepeatable = LOOKUP_TOOLS.has(it.tool) || COMMAND_TOOLS.has(it.tool) || it.tool === 'WebFetch';
    if (!isRead && !isRepeatable) continue;
    // Commands and searches are matched by their short label, which can hide differences (two scripts
    // that both print "ok"), so only outputs big enough to matter count as repeats.
    if (!isRead && tokensOf(c) < REPEAT_MIN) continue;
    const key = `${c.thread}|${it.tool}|${isRead ? `${it.filePath.toLowerCase()}|${it.range ?? 'full'}` : label(c)}`;
    const prev = seen.get(key);
    seen.set(key, { fp: it.fingerprint, epoch: c.epoch });
    if (!prev || prev.fp !== it.fingerprint) continue; // first time, or the content changed: needed
    if (isRead) {
      const target = prev.epoch === c.epoch ? rereads : afterCompaction;
      const r = target.get(it.filePath.toLowerCase()) ?? row(target === rereads ? 'reread' : 'compaction-reread', label(c), { thread: c.thread });
      target.set(it.filePath.toLowerCase(), add(r, costOfItem(c) + c.share, tokensOf(c), it.timestamp));
    } else {
      const kind = it.tool === 'WebFetch' ? 'refetch' : COMMAND_TOOLS.has(it.tool) ? 'repeat-command' : 'repeat-search';
      const k = `${kind}|${label(c)}`;
      const r = repeats.get(k) ?? row(kind, label(c), { tool: it.tool, thread: c.thread });
      repeats.set(k, add(r, costOfItem(c) + c.share, tokensOf(c), it.timestamp));
    }
  }

  // ---- Error loops and failed edits --------------------------------------------------------------
  const loops = [];
  const failedEdits = new Map();
  const streaks = new Map();
  const closeStreak = (key, passed) => {
    const s = streaks.get(key);
    streaks.delete(key);
    if (!s || s.calls.length < LOOP_MIN) return;
    const r = row('error-loop', s.where, { thread: s.thread, passed });
    for (const c of s.calls) add(r, c.share + costOfItem(c), tokensOf(c), c.item.timestamp);
    loops.push(r);
  };
  for (const c of calls) {
    const it = c.item;
    if (COMMAND_TOOLS.has(it.tool)) {
      const key = `${c.thread}|${label(c)}`;
      if (it.isError) {
        const s = streaks.get(key) ?? { where: label(c), thread: c.thread, calls: [] };
        s.calls.push(c);
        streaks.set(key, s);
      } else closeStreak(key, true);
    } else if (EDIT_TOOLS.has(it.tool) && it.isError) {
      const k = (it.filePath ?? label(c)).toLowerCase();
      const r = failedEdits.get(k) ?? row('failed-edit', it.filePath ? label(c) : `${it.tool} call`, { thread: c.thread });
      failedEdits.set(k, add(r, c.share, 0, it.timestamp));
    }
  }
  for (const key of [...streaks.keys()]) closeStreak(key, false);

  // ---- Big results, lookups on a top-tier model -------------------------------------------------
  const big = calls
    .filter((c) => tokensOf(c) >= BIG_RESULT && !c.item.isError)
    .map((c) => ({ ...row('big-result', label(c), { tool: c.item.tool, thread: c.thread }), count: 1, cost: costOfItem(c), tokens: tokensOf(c), first: c.item.timestamp, last: c.item.timestamp }))
    .sort((p, q) => q.cost - p.cost);
  const byProducer = new Map();
  for (const c of calls) if (c.producer) (byProducer.get(c.producer.key) ?? byProducer.set(c.producer.key, []).get(c.producer.key)).push(c);
  const lookups = row('model-fit', 'lookups (reads and searches) on the main model');
  for (const r of threadReqs.get('main') ?? []) {
    const cs = byProducer.get(r.key);
    if (!cs?.length || (r.usage.output ?? 0) > 400 || !/opus/i.test(r.model) || !cs.every((c) => SIMPLE_TOOLS.has(c.item.tool))) continue;
    const cheap = costWith(ratesOf({ ...r, model: CHEAP_MODEL }), r.usage);
    const full = reqCost.get(r.key) ?? 0;
    if (full > cheap) add(lookups, full - cheap, promptTokens(r.usage), r.timestamp);
  }

  // ---- What the transcript text says: interruptions, rejections, corrections -------------------
  const text = scanText(model.files ?? []);
  const lastTurnBefore = (thread, ts) => (userTurns.get(thread) ?? []).filter((u) => u < ts).at(-1) ?? 0;
  const interrupted = row('interrupted', 'replies you stopped (Esc)');
  for (const ts of text.interrupted) add(interrupted, between('main', lastTurnBefore('main', ts), ts), 0, ts);
  const rejected = row('rejected', 'tool calls you rejected');
  const shareById = new Map(calls.filter((c) => c.item.toolUseId).map((c) => [c.item.toolUseId, c.share]));
  for (const { ts, id } of text.rejected) add(rejected, shareById.get(id) ?? 0, 0, ts);
  const corrections = text.corrections.map(({ ts, snippet }) => {
    const prev = lastTurnBefore('main', ts - 1);
    return { ...row('correction', `“${snippet}”`), count: 1, cost: between('main', prev, ts), first: ts, last: ts, confidence: 'low' };
  });

  // ---- Cache and loaded-but-unused, from metrics.mjs and the engine -----------------------------
  const x = extras;
  const writeRate = x.types && x.types.cacheWrite5m.tokens + x.types.cacheWrite1h.tokens ? (x.types.cacheWrite5m.cost + x.types.cacheWrite1h.cost) / (x.types.cacheWrite5m.tokens + x.types.cacheWrite1h.tokens) : 0;
  const idle = row('idle-rebuild', 'cache rebuilt after an idle gap');
  for (const e of a.cache?.rebuilds ?? []) if (/expir/i.test(e.likelyCause)) add(idle, e.rebuiltTokens * writeRate, e.rebuiltTokens, e.timestamp);
  const wastedWrites = x.cache?.wastedTokens ? { ...row('wasted-writes', 'cache writes never read back'), count: 1, cost: x.cache.wastedCost, tokens: x.cache.wastedTokens, first: null } : null;
  const mainReqs = threadReqs.get('main')?.length ?? 0;
  const readRate = x.types?.cacheRead?.tokens ? x.types.cacheRead.cost / x.types.cacheRead.tokens : 0;
  const unused = x.waste?.unusedMcp ?? [];
  const unusedMcp = unused.length && x.waste.loadedMcp
    ? { ...row('unused-mcp', unused.join(', ')), count: unused.length, tokens: Math.round((x.waste.mcpToolTokens * unused.length) / x.waste.loadedMcp), first: null, confidence: 'low' }
    : null;
  if (unusedMcp) unusedMcp.cost = unusedMcp.tokens * readRate * mainReqs;
  const overhead = x.context?.overheadTokens ? { ...row('overhead', 'system prompt and tool definitions on every request'), count: mainReqs, cost: x.context.overheadCost, tokens: x.context.overheadTokens, first: null } : null;

  const wasted = finish([...rereads.values(), ...afterCompaction.values(), ...repeats.values(), ...loops, ...failedEdits.values(), interrupted, rejected, idle, ...(wastedWrites ? [wastedWrites] : []), ...(unusedMcp ? [unusedMcp] : [])]);
  const leaner = finish([...big.slice(0, 8), lookups, ...corrections, ...(overhead ? [overhead] : [])]);
  return { wasted, leaner, agents: agentTree(model, a, calls, threadReqs, reqCost), scanned: { interrupted: text.interrupted.length, prompts: text.prompts } };
}

/** The main thread and its subagents: cost, start-up, errors, the slowest, files more than one read. */
function agentTree(model, a, calls, threadReqs, reqCost) {
  const nodes = [];
  const readers = new Map();
  for (const c of calls) {
    if (c.item.tool !== 'Read' || !c.item.filePath || c.item.isError) continue;
    const k = c.item.filePath.toLowerCase();
    const r = readers.get(k) ?? { label: c.item.label || c.item.filePath, threads: new Map() };
    const t = r.threads.get(c.thread) ?? { first: c.item.timestamp, cost: 0 };
    t.cost += c.impact?.cost ?? 0;
    r.threads.set(c.thread, t);
    readers.set(k, r);
  }
  for (const t of model.threads) {
    const reqs = threadReqs.get(t.id) ?? [];
    if (!reqs.length) continue;
    const own = calls.filter((c) => c.thread === t.id);
    nodes.push({
      id: t.id,
      parent: t.isSubagent ? 'main' : null,
      name: t.isSubagent ? t.agentType || 'subagent' : 'Main thread',
      task: t.isSubagent ? t.description ?? null : null,
      model: (t.model ?? reqs[0]?.model ?? '').replace(/^claude-/, ''),
      requests: reqs.length,
      cost: reqs.reduce((x, r) => x + (reqCost.get(r.key) ?? 0), 0),
      startTokens: promptTokens(reqs[0].usage),
      toolCalls: own.length,
      errors: own.filter((c) => c.item.isError).length,
      start: reqs[0].timestamp,
      end: reqs.at(-1).timestamp,
    });
  }
  const handoff = calls.filter((c) => c.thread === 'main' && (c.item.tool === 'Agent' || c.item.tool === 'Task'));
  const subs = nodes.filter((n) => n.parent);
  const slowest = subs.length > 1 ? subs.reduce((p, q) => (q.end - q.start > p.end - p.start ? q : p)) : null;
  if (slowest) slowest.slowest = true;
  const shared = [...readers.values()]
    .filter((r) => r.threads.size > 1)
    .map((r) => {
      const ts = [...r.threads.values()].sort((p, q) => p.first - q.first);
      return { where: r.label, agents: r.threads.size, cost: ts.slice(1).reduce((x, t) => x + t.cost, 0) };
    })
    .sort((p, q) => q.cost - p.cost);
  return {
    nodes,
    handoff: { reports: handoff.length, tokens: handoff.reduce((x, c) => x + (c.impact?.tokens ?? 0), 0), cost: handoff.reduce((x, c) => x + (c.impact?.cost ?? 0), 0) },
    shared: shared.slice(0, 8),
    sharedCost: shared.reduce((x, s) => x + s.cost, 0),
  };
}

/**
 * The few things only the transcript text shows. Lines are filtered by plain substrings first, so
 * only a handful are parsed. Keeps timestamps, tool ids and, for corrections, the first few words.
 */
function scanText(files) {
  const out = { interrupted: [], rejected: [], corrections: [], prompts: 0 };
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line.includes('"type":"user"') || line.includes('"isSidechain":true')) continue;
      const hasResult = line.includes('"tool_result"');
      const interrupt = line.includes('[Request interrupted by user');
      const reject = hasResult && line.includes("doesn't want to proceed");
      if (hasResult && !reject) continue;
      let e;
      try {
        e = JSON.parse(line);
      } catch {
        continue;
      }
      const ts = Date.parse(e.timestamp);
      if (!Number.isFinite(ts)) continue;
      const content = e.message?.content;
      if (reject) {
        for (const b of Array.isArray(content) ? content : []) if (b?.type === 'tool_result') out.rejected.push({ ts, id: b.tool_use_id });
        continue;
      }
      if (interrupt) {
        out.interrupted.push(ts);
        continue;
      }
      if (e.isMeta || e.isCompactSummary) continue;
      const said = typeof content === 'string' ? content : Array.isArray(content) ? content.filter((b) => b?.type === 'text').map((b) => b.text).join(' ') : '';
      if (!said || said.startsWith('<') || said.startsWith('Caveat:')) continue;
      out.prompts++;
      if (CORRECTION.test(said)) out.corrections.push({ ts, snippet: said.trim().replace(/\s+/g, ' ').slice(0, 40) });
    }
  }
  return out;
}
