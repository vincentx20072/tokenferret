// Extra measurements for the Token Ferret report that the production engine does not compute yet:
// token types with the 5-minute and 1-hour cache writes priced apart, wasted cache writes, the cost of
// rebuilds after idle expiry, cost per outcome (commits, lines changed, tasks finished), waste signals
// (failed tool calls and retries, very large tool results, MCP servers loaded but never used, subagent
// start-up cost), and attribution by tool and by hour of day.
//
// Runs in the analysis worker on the parsed session (SessionModel) and the production analytics.
// Read-only: it reads the session's own transcript files and nothing else. Results are plain numbers
// (pooled.mjs adds them across sessions); the report model formats them. When this moves into src/,
// it belongs next to core/analyze.ts.
import fs from 'node:fs';

const M = 1e6;
const LARGE_RESULT = 10_000; // tokens: a tool result this big is a waste signal

const prompt = (u) => u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
const lineCount = (s) => (typeof s === 'string' && s.length ? s.split('\n').length : 0);

/**
 * @param model      the adapter's parsed SessionModel
 * @param a          analyseSession(model)
 * @param lib        the dist modules: { requestRates }
 * @param env        detectEnvironment() (configured MCP servers), optional
 */
export function sessionMetrics(model, a, lib, env) {
  const rates = (r) => lib.requestRates?.(r);

  // ---- 1. Token types, each priced on its own --------------------------------------------------
  const types = {
    input: { tokens: 0, cost: 0 },
    cacheWrite5m: { tokens: 0, cost: 0 },
    cacheWrite1h: { tokens: 0, cost: 0 },
    cacheRead: { tokens: 0, cost: 0 },
    output: { tokens: 0, cost: 0 },
  };
  let thinkingTokens = 0;
  const byHour = Array.from({ length: 24 }, () => ({ cost: 0, requests: 0 }));
  const costOf = new Map(); // request key → total cost
  for (const r of model.requests) {
    const k = rates(r);
    if (r.thinkingTokens) thinkingTokens += r.thinkingTokens;
    let total = 0;
    for (const t of Object.keys(types)) {
      const tokens = r.usage[t] ?? 0;
      const cost = k ? (tokens * k[t]) / M : 0;
      types[t].tokens += tokens;
      types[t].cost += cost;
      total += cost;
    }
    costOf.set(r.key, total);
    const h = new Date(r.timestamp).getHours();
    byHour[h].cost += total;
    byHour[h].requests += 1;
  }

  // ---- 2. Cache: wasted writes and rebuilds after idle expiry ---------------------------------
  // A write is wasted when the next request in the same thread does not read it back: the cache
  // expired in between, a compaction replaced the context, the prefix changed, or no request came.
  const threads = new Map();
  for (const r of model.requests) {
    if (r.inheritedFrom) continue;
    if (!threads.has(r.thread)) threads.set(r.thread, []);
    threads.get(r.thread).push(r);
  }
  const wasted = { tokens: 0, cost: 0, writes: 0, writeTokens: 0 };
  const subagents = [];
  const subagentIds = new Set(model.threads.filter((t) => t.isSubagent).map((t) => t.id));
  for (const [id, reqs] of threads) {
    reqs.sort((x, y) => x.timestamp - y.timestamp);
    for (let i = 0; i < reqs.length; i++) {
      const r = reqs[i];
      const written = r.usage.cacheWrite5m + r.usage.cacheWrite1h;
      if (!written) continue;
      wasted.writes += 1;
      wasted.writeTokens += written;
      const next = reqs[i + 1];
      const prefix = r.usage.cacheRead + written;
      const lost = next ? Math.min(written, Math.max(0, prefix - next.usage.cacheRead)) : written;
      if (lost <= 0) continue;
      const k = rates(r);
      const share1h = r.usage.cacheWrite1h / written;
      wasted.tokens += lost;
      if (k) wasted.cost += (lost * (share1h * k.cacheWrite1h + (1 - share1h) * k.cacheWrite5m)) / M;
    }
    if (subagentIds.has(id) && reqs.length) {
      const first = reqs[0];
      subagents.push({ startTokens: prompt(first.usage), requests: reqs.length, cost: reqs.reduce((x, r) => x + (costOf.get(r.key) ?? 0), 0) });
    }
  }
  const writeRate = types.cacheWrite5m.tokens + types.cacheWrite1h.tokens ? (types.cacheWrite5m.cost + types.cacheWrite1h.cost) / (types.cacheWrite5m.tokens + types.cacheWrite1h.tokens) : 0;
  const expiry = a.cache.rebuilds.filter((e) => /expir/i.test(e.likelyCause));
  const expiryTokens = expiry.reduce((x, e) => x + e.rebuiltTokens, 0);

  // ---- 3. Context: cost growth, fixed overhead ------------------------------------------------
  const main = (threads.get('main') ?? [...threads.values()][0] ?? []).filter((r) => !r.inheritedFrom);
  const quarter = Math.max(1, Math.floor(main.length / 4));
  const avgCost = (rs) => (rs.length ? rs.reduce((x, r) => x + (costOf.get(r.key) ?? 0), 0) / rs.length : 0);
  const early = avgCost(main.slice(0, quarter));
  const late = avgCost(main.slice(-quarter));
  const baseline = (a.attribution.baseline ?? []).filter((b) => b.tokens > 0);
  const overheadTokens = baseline.reduce((x, b) => x + b.tokens, 0);
  const avgReadRate = types.cacheRead.tokens ? types.cacheRead.cost / types.cacheRead.tokens : 0;

  // ---- 4/5. Tool calls: failures and retries, very large results, by-tool cost ---------------
  const items = [];
  for (const t of model.threads) for (const ev of t.timeline) if (ev.type === 'item' && ev.item.tool) items.push(ev.item);
  items.sort((x, y) => x.timestamp - y.timestamp);
  const failedByTool = {};
  let failed = 0;
  let retried = 0;
  const errored = new Set();
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (!it.isError) continue;
    failed++;
    if (it.toolUseId) errored.add(it.toolUseId);
    failedByTool[it.tool] = (failedByTool[it.tool] ?? 0) + 1;
    const next = items.slice(i + 1, i + 4).find((x) => x.thread === it.thread);
    if (next && next.tool === it.tool) retried++;
  }
  const large = items
    .filter((it) => it.estTokens >= LARGE_RESULT)
    .sort((x, y) => y.estTokens - x.estTokens)
    .map((it) => ({ label: it.label, tool: it.tool, tokens: it.estTokens }));
  const byTool = {};
  for (const it of a.items ?? []) {
    if (!it.tool) continue;
    const name = it.tool.startsWith('mcp__') ? `MCP: ${it.tool.split('__')[1]}` : it.tool;
    const row = (byTool[name] ??= { cost: 0, tokens: 0, calls: 0 });
    row.cost += it.cost;
    row.tokens += it.cumulative;
    row.calls += 1;
  }

  // MCP servers whose tool definitions ride along with requests but whose tools were never called.
  const snapshotServers = new Set();
  let mcpToolChars = 0;
  for (const t of model.threads) {
    for (const s of t.promptSnapshot?.mcpServers ?? []) snapshotServers.add(s);
    mcpToolChars = Math.max(mcpToolChars, t.promptSnapshot?.mcpToolChars ?? 0);
  }
  const usedServers = new Set(Object.keys(model.toolCallsByName ?? {}).filter((n) => n.startsWith('mcp__')).map((n) => n.split('__')[1]));
  const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, '');
  const usedNorm = new Set([...usedServers].map(norm));
  const loaded = snapshotServers.size ? [...snapshotServers] : (env?.mcpServers ?? []).map((s) => s.name);
  const unusedMcp = loaded.filter((s) => !usedNorm.has(norm(s)) && ![...usedNorm].some((u) => u.endsWith(norm(s)) || norm(s).endsWith(u)));

  // ---- 4. Outcomes: commits, lines changed, tasks finished (from the transcripts' tool calls) --
  const outcomes = scanOutcomes(model.files ?? [], errored);

  return {
    types,
    thinkingTokens,
    cache: {
      wastedTokens: wasted.tokens,
      wastedCost: wasted.cost,
      writeTokens: wasted.writeTokens,
      expiryRebuilds: expiry.length,
      expiryTokens,
      expiryCost: expiryTokens * writeRate,
    },
    context: {
      earlyRequestCost: early,
      lateRequestCost: late,
      overhead: baseline.map((b) => ({ label: b.label, tokens: b.tokens })),
      overheadTokens,
      overheadCost: overheadTokens * avgReadRate * main.length,
      requests: main.length,
    },
    outcomes,
    waste: {
      failed,
      retried,
      failedByTool,
      apiErrors: model.apiErrors ?? 0,
      large: large.slice(0, 5),
      largeCount: large.length,
      unusedMcp,
      loadedMcp: loaded.length,
      mcpToolTokens: Math.round(mcpToolChars / 4),
    },
    subagents: {
      count: subagents.length,
      startTokens: subagents.reduce((x, s) => x + s.startTokens, 0),
      cost: subagents.reduce((x, s) => x + s.cost, 0),
      requests: subagents.reduce((x, s) => x + s.requests, 0),
    },
    byTool,
    byHour,
  };
}

/** Commits, lines added and removed, and tasks finished, from the tool calls in the transcripts. */
function scanOutcomes(files, errored) {
  const seen = new Set();
  const out = { commits: 0, linesAdded: 0, linesRemoved: 0, filesChanged: 0, tasksDone: 0 };
  const changed = new Set();
  const doneTodos = new Set();
  for (const file of files) {
    let text;
    try {
      text = fs.readFileSync(file, 'utf8');
    } catch {
      continue;
    }
    for (const line of text.split('\n')) {
      if (!line.includes('"tool_use"')) continue;
      let entry;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      const content = entry?.message?.content;
      if (!Array.isArray(content)) continue;
      for (const b of content) {
        if (b?.type !== 'tool_use' || !b.id || seen.has(b.id)) continue;
        seen.add(b.id);
        if (errored.has(b.id)) continue; // a failed call changed nothing
        const i = b.input ?? {};
        switch (b.name) {
          case 'Bash':
          case 'PowerShell':
            if (/\bgit\s+(?:-c\s+\S+\s+)*commit\b/.test(String(i.command ?? ''))) out.commits++;
            break;
          case 'Edit':
            out.linesAdded += lineCount(i.new_string);
            out.linesRemoved += lineCount(i.old_string);
            if (i.file_path) changed.add(i.file_path);
            break;
          case 'MultiEdit':
            for (const e of i.edits ?? []) {
              out.linesAdded += lineCount(e.new_string);
              out.linesRemoved += lineCount(e.old_string);
            }
            if (i.file_path) changed.add(i.file_path);
            break;
          case 'Write':
            out.linesAdded += lineCount(i.content);
            if (i.file_path) changed.add(i.file_path);
            break;
          case 'NotebookEdit':
            out.linesAdded += lineCount(i.new_source);
            if (i.notebook_path) changed.add(i.notebook_path);
            break;
          case 'TodoWrite':
            for (const t of i.todos ?? []) if (t?.status === 'completed' && t.content) doneTodos.add(t.content);
            break;
          case 'TaskUpdate':
            if (i.status === 'completed') out.tasksDone++;
            break;
          default:
        }
      }
    }
  }
  out.tasksDone += doneTodos.size;
  out.filesChanged = changed.size;
  return out;
}
