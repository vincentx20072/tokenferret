// The Token Ferret report as data, shared by every view: the terminal report (shared/render-terminal.mjs,
// used by Options 1 and 2), the Claude Code mod's inline /analytics and /optimise rows, and the
// dashboard. One session, or several pooled ("the last 10 sessions").
//
// Built from the production engine's output (analytics + recommendations), the extra measurements in
// metrics.mjs, and the plan-usage reading Claude Code gives status line commands
// (~/.tokenferret/usage-latest.json). Everything arrives formatted, as a list of sections made of a few
// block types, so each view only needs to know how to draw those blocks:
//
//   { kind: 'kv',    rows: [{ label, value, note?, tone? }] }
//   { kind: 'bars',  rows: [{ label, ratio, value, note?, tone? }] }
//   { kind: 'table', columns: [{ label, align }], rows: [[cell, ...]] }
//   { kind: 'spark', label, values: number[], note? }
//   { kind: 'text',  text, tone? }
//   { kind: 'subhead', text }
//
// tone is one of: gold, good, warn, bad, dim. Nothing here calls a model or reads anything but local files.
import { money, tokens, pct, duration } from './format.mjs';
import { toolsFor } from './tool-catalogue.mjs';

const dist = (p) => new URL(`../../dist/${p}`, import.meta.url).href;
const categories = await import(dist('core/categories.js')).catch(() => null);
const usageLib = await import(dist('core/usage.js')).catch(() => null);

const PRIORITY_ORDER = { high: 0, medium: 1, low: 2 };
const clamp01 = (r) => Math.max(0, Math.min(1, Number.isFinite(r) ? r : 0));
const sum = (xs, f) => xs.reduce((x, v) => x + (f(v) ?? 0), 0);
const per = (cost, n) => (n > 0 ? money(cost / n) : 'n/a');

function until(ms, now) {
  const left = ms - now;
  if (left <= 0) return 'now';
  const m = Math.round(left / 60000);
  if (m < 60) return `${m}m`;
  if (m < 48 * 60) return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, '0')}m`;
  return `${Math.round(m / 1440)}d`;
}

const when = (t) => new Date(t).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

// "C--Users-me-my-app" → "app"; the engine's project is the encoded folder name.
function prettyProject(project, cwd) {
  if (cwd) return cwd.split(/[\\/]/).filter(Boolean).pop() ?? project;
  return String(project).split('-').filter(Boolean).pop() ?? project;
}

// ---- Plan usage ---------------------------------------------------------------------------------

/** Plan usage (5-hour and weekly limits) from the last status line reading, or why there is none. */
export function planUsage(now = Date.now(), { simulate = false } = {}) {
  if (simulate) {
    return {
      available: true,
      fiveHour: { pct: 0.41, label: '41%', left: '59%', resetsIn: '2h 10m' },
      sevenDay: { pct: 0.12, label: '12%', left: '88%', resetsIn: '4d' },
      pace: { label: '+14% an hour', verdict: 'ok', detail: 'lasts until the reset' },
      seen: 'just now',
    };
  }
  const snap = usageLib?.readLatestSnapshot?.();
  if (!snap || (!snap.fiveHour && !snap.sevenDay)) {
    return { available: false, note: 'turn on the status line (launcher 1g)' };
  }
  const window = (w) => {
    if (!w) return null;
    if (w.resetsAt && w.resetsAt <= now) return { pct: 0, label: '0%', left: '100%', resetsIn: null, reset: true };
    return { pct: clamp01(w.usedPct / 100), label: `${Math.round(w.usedPct)}%`, left: `${Math.max(0, 100 - Math.round(w.usedPct))}%`, resetsIn: w.resetsAt ? until(w.resetsAt, now) : null };
  };
  const fiveHour = window(snap.fiveHour);
  let pace = null;
  const rate = usageLib.fiveHourRate?.(now);
  if (rate && fiveHour && !fiveHour.reset) {
    const resetLeft = snap.fiveHour?.resetsAt ? snap.fiveHour.resetsAt - now : null;
    const lasts = rate.etaMs == null || (resetLeft != null && rate.etaMs >= resetLeft);
    pace = {
      label: `+${Math.round(rate.pctPerHour)}% an hour`,
      verdict: lasts ? 'ok' : rate.etaMs < 30 * 60000 ? 'bad' : 'warn',
      detail: lasts ? 'lasts until the reset' : `limit in about ${until(now + rate.etaMs, now)}`,
    };
  }
  const age = now - snap.capturedAt;
  return { available: true, fiveHour, sevenDay: window(snap.sevenDay), pace, seen: age < 120000 ? 'just now' : `${until(now + age, now)} ago` };
}

// ---- Pooling ------------------------------------------------------------------------------------

/** Short savings figure from a recommendation's savings sentence: "≤ $1.82", "≤ 5.5M tokens" or null. */
function shortSavings(s) {
  if (!s) return null;
  const usd = /≤\s*\$[\d.,]+/.exec(s);
  if (usd) return usd[0].replace(/\s+/, ' ');
  const tok = /≤\s*[\d.,]+\s*[kMB]?\s*(?:processed )?tokens/.exec(s);
  return tok ? tok[0].replace(' processed', '') : null;
}

function addInto(target, source) {
  for (const [k, v] of Object.entries(source ?? {})) {
    if (typeof v === 'number') target[k] = (target[k] ?? 0) + v;
    else if (v && typeof v === 'object' && !Array.isArray(v)) addInto((target[k] ??= {}), v);
  }
  return target;
}

/** One session's or several sessions' figures, in one shape. */
function aggregate(results) {
  const as = results.map((r) => r.analytics);
  const xs = results.map((r) => r.extras ?? {});
  const usage = addInto({}, Object.fromEntries(Object.entries(as[0].usage).map(([k]) => [k, 0])));
  for (const a of as) addInto(usage, a.usage);
  const cost = { total: sum(as, (a) => a.cost.total), noCacheTotal: sum(as, (a) => a.cost.noCacheTotal), output: sum(as, (a) => a.cost.output), priced: as.every((a) => a.cost.priced) };
  const x = {};
  for (const e of xs) addInto(x, { types: e.types, cache: e.cache, outcomes: e.outcomes, subagents: e.subagents, byTool: e.byTool, thinkingTokens: e.thinkingTokens });
  x.waste = {
    failed: sum(xs, (e) => e.waste?.failed),
    retried: sum(xs, (e) => e.waste?.retried),
    apiErrors: sum(xs, (e) => e.waste?.apiErrors),
    failedByTool: {},
    large: xs.flatMap((e) => e.waste?.large ?? []).sort((p, q) => q.tokens - p.tokens).slice(0, 5),
    largeCount: sum(xs, (e) => e.waste?.largeCount),
    unusedMcp: [...new Set(xs.flatMap((e) => e.waste?.unusedMcp ?? []))],
    mcpToolTokens: Math.max(0, ...xs.map((e) => e.waste?.mcpToolTokens ?? 0)),
  };
  for (const e of xs) addInto(x.waste.failedByTool, e.waste?.failedByTool);
  const byHour = Array.from({ length: 24 }, (_, h) => sum(xs, (e) => e.byHour?.[h]?.cost));

  const models = new Map();
  for (const a of as) {
    for (const m of a.models ?? []) {
      if (!m.requests) continue;
      const row = models.get(m.displayName) ?? { name: m.displayName.replace(/^Claude /, ''), cost: 0, requests: 0 };
      row.cost += m.cost;
      row.requests += m.requests;
      models.set(m.displayName, row);
    }
  }
  const threads = { main: { cost: 0, requests: 0 }, sub: { cost: 0, requests: 0, count: 0 } };
  for (const a of as) {
    for (const t of a.threads ?? []) {
      const row = t.isSubagent ? threads.sub : threads.main;
      row.cost += t.cost;
      row.requests += t.requests;
      if (t.isSubagent) threads.sub.count++;
    }
  }
  const hotspots = new Map();
  for (const a of as) {
    for (const h of a.hotspots ?? []) {
      const row = hotspots.get(h.key) ?? { name: h.tool && h.tool !== h.name ? `${h.name} (${h.tool})` : h.name, tokens: 0, cost: 0, runs: 0, weighted: 0 };
      row.tokens += h.cumulativeTokens;
      row.cost += h.cost;
      row.runs += h.occurrences;
      row.weighted += h.amplification * h.cost;
      hotspots.set(h.key, row);
    }
  }
  const catTotals = {};
  for (const a of as) for (const [id, c] of Object.entries(a.attribution?.categories ?? {})) addInto((catTotals[id] ??= {}), { cumulative: c.cumulative, cost: c.cost });
  const findings = new Map();
  results.forEach((r) => {
    for (const rec of r.recommendations ?? []) {
      const prev = findings.get(rec.id);
      if (!prev || (rec.score ?? 0) > (prev.rec.score ?? 0)) findings.set(rec.id, { rec, sessions: (prev?.sessions ?? 0) + 1 });
      else prev.sessions++;
    }
  });
  const projects = new Map();
  for (const a of as) {
    const name = a.session.gitBranch ? `${prettyProject(a.session.project, a.session.cwd)} (${a.session.gitBranch})` : prettyProject(a.session.project, a.session.cwd);
    const row = projects.get(name) ?? { cost: 0, sessions: 0 };
    row.cost += a.cost.total;
    row.sessions++;
    projects.set(name, row);
  }
  const repeated = as.flatMap((a) => a.repeatedReads ?? []).filter((r) => r.unchangedReads > 0);
  return {
    sessions: results.length,
    as,
    usage,
    cost,
    x,
    byHour,
    models: [...models.values()].sort((p, q) => q.cost - p.cost),
    threads,
    hotspots: [...hotspots.values()].sort((p, q) => q.cost - p.cost),
    catTotals,
    findings: [...findings.values()],
    projects: [...projects.entries()].map(([name, v]) => ({ name, ...v })).sort((p, q) => q.cost - p.cost),
    repeated,
    prompts: sum(as, (a) => a.session.userPrompts),
    requests: sum(as, (a) => a.session.requests),
    toolCalls: sum(as, (a) => a.session.toolCalls),
    activeMs: sum(as, (a) => a.session.activeMs),
    durationMs: sum(as, (a) => a.session.durationMs),
    compactions: sum(as, (a) => a.context.compactions.length),
    cacheSavings: sum(as, (a) => a.cache.savings),
    rebuilds: as.flatMap((a) => a.cache.rebuilds),
    waste: poolWaste(xs.map((e) => e.wasteScan)),
  };
}

function cacheCause(rebuilds) {
  if (!rebuilds.length) return null;
  const causes = new Map();
  for (const r of rebuilds) {
    const first = r.likelyCause.split(/[ —(]/)[0];
    const key = first === 'cache' ? 'idle cache expiry' : first === 'unknown' ? 'unknown cause' : r.likelyCause.replace(/\s*\(.*$/, '');
    causes.set(key, (causes.get(key) ?? 0) + 1);
  }
  const [name, n] = [...causes.entries()].sort((p, q) => q[1] - p[1])[0];
  return `${name} (${n} of ${rebuilds.length})`;
}

function rollupBars(catTotals) {
  const values = Object.fromEntries(Object.entries(catTotals).map(([id, c]) => [id, c.cumulative ?? 0]));
  const groups = categories?.rollup
    ? categories.rollup(values)
    : Object.entries(values).map(([id, value]) => ({ id, name: id, value, children: [] })).sort((p, q) => q.value - p.value);
  const total = groups.reduce((t, g) => t + g.value, 0) || 1;
  const costOf = (id) => Object.entries(catTotals).filter(([cid]) => cid === id || cid.startsWith(`${id}.`)).reduce((t, [, c]) => t + (c.cost ?? 0), 0);
  return groups
    .filter((g) => g.value > 0)
    .slice(0, 8)
    .map((g) => {
      const top = [...g.children].sort((p, q) => q.value - p.value)[0];
      return { label: g.name, ratio: g.value / total, value: pct(g.value / total), note: `${money(costOf(g.id))}${top && g.children.length > 1 ? ` · mostly ${top.name.toLowerCase()}` : ''}` };
    });
}

// ---- Waste: labels, pooling, findings, tools, agents ------------------------------------------

const hm = (t) => new Date(t).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
/** "10:12" or "10:12–11:40" (with dates when pooled), or "" when there's no time. */
function span(r, pooled) {
  if (!Number.isFinite(r.first)) return '';
  if (pooled) {
    const day = (t) => new Date(t).toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });
    if (!r.last || day(r.last) === day(r.first)) return day(r.first);
    const [a, b] = [new Date(r.first), new Date(r.last)];
    return a.getMonth() === b.getMonth() ? `${a.getDate()}–${day(r.last)}` : `${day(r.first)}–${day(r.last)}`;
  }
  return r.last && r.last - r.first > 60000 ? `${hm(r.first)}–${hm(r.last)}` : hm(r.first);
}

/** How each kind of waste reads: a short label, and a phrase for the headline. */
const KIND = {
  reread: { label: 'Re-read, unchanged', short: (r) => `${r.where} re-read ${r.count}× unchanged` },
  'compaction-reread': { label: 'Re-read after compaction', short: (r) => `${r.where} read again after a compaction` },
  'repeat-command': { label: 'Same command, same output', short: (r) => `“${r.where}” run ${r.count + 1}× with the same output` },
  'repeat-search': { label: 'Same search, same result', short: (r) => `the same search repeated ${r.count}×` },
  refetch: { label: 'Page fetched again', short: (r) => `${r.where} fetched again` },
  'error-loop': { label: 'Error loop', short: (r) => `“${r.where}” failed ${r.count}× in a row` },
  'failed-edit': { label: 'Failed edits', short: (r) => `${r.count} failed edits to ${r.where}` },
  interrupted: { label: 'Replies you stopped', short: (r) => `${r.count} replies stopped part-way`, where: (r) => `${r.count} stopped with Esc` },
  rejected: { label: 'Tool calls refused', short: (r) => `${r.count} refused tool call${r.count === 1 ? '' : 's'}`, where: (r) => `${r.count} refused (by you or a permission rule)` },
  'idle-rebuild': { label: 'Cache rebuilt after idle', short: (r) => `the cache rebuilt ${r.count}× after idle gaps`, where: (r) => `${tokens(r.tokens)} re-written after breaks` },
  'wasted-writes': { label: 'Cache writes never read', short: () => 'cache writes that were never read back', where: (r) => `${tokens(r.tokens)} written, never read back` },
  'unused-mcp': { label: 'Unused MCP servers', short: (r) => `MCP server${r.count === 1 ? '' : 's'} ${r.where} loaded but never used`, where: (r) => `${r.where}: tools loaded, never called` },
  'big-result': { label: 'Very large result', short: (r) => `${r.where} (${tokens(r.tokens)})` },
  'model-fit': { label: 'Lookups on the top model', short: () => 'simple lookups on the top model' },
  correction: { label: 'Looks like a correction', short: (r) => r.where },
  overhead: { label: 'Fixed overhead', short: () => 'the fixed overhead on every request' },
};

/** Where a row points: its file or command, or a short description for kinds without one. */
const whereOf = (r) => KIND[r.kind]?.where?.(r) ?? r.where;

function mergeRows(lists) {
  const m = new Map();
  for (const r of lists.flat()) {
    const k = `${r.kind}|${r.where}`;
    const p = m.get(k);
    if (!p) {
      m.set(k, { ...r });
      continue;
    }
    p.count += r.count;
    p.cost += r.cost;
    p.tokens += r.tokens;
    const firsts = [p.first, r.first].filter(Number.isFinite);
    p.first = firsts.length ? Math.min(...firsts) : null;
    p.last = Math.max(p.last ?? 0, r.last ?? 0);
  }
  return [...m.values()].sort((p, q) => q.cost - p.cost);
}

/** Pooled waste: rows merged by kind and place; subagents grouped by type. */
function poolWaste(scans) {
  const ok = scans.filter((w) => w && !w.error);
  const empty = { nodes: [], handoff: { reports: 0, tokens: 0, cost: 0 }, shared: [], sharedCost: 0 };
  if (ok.length <= 1) return { wasted: ok[0]?.wasted ?? [], leaner: ok[0]?.leaner ?? [], agents: ok[0]?.agents ?? empty };
  const nodes = new Map();
  for (const w of ok) {
    for (const n of w.agents.nodes) {
      const k = n.parent ? `sub|${n.name}|${n.model}` : 'main';
      const p = nodes.get(k) ?? { ...n, id: k, task: null, requests: 0, cost: 0, startTokens: 0, toolCalls: 0, errors: 0, runs: 0, slowest: false };
      p.requests += n.requests;
      p.cost += n.cost;
      p.startTokens += n.startTokens;
      p.toolCalls += n.toolCalls;
      p.errors += n.errors;
      p.runs++;
      nodes.set(k, p);
    }
  }
  const handoff = { reports: sum(ok, (w) => w.agents.handoff.reports), tokens: sum(ok, (w) => w.agents.handoff.tokens), cost: sum(ok, (w) => w.agents.handoff.cost) };
  return {
    wasted: mergeRows(ok.map((w) => w.wasted)),
    leaner: mergeRows(ok.map((w) => w.leaner)),
    agents: { nodes: [...nodes.values()].sort((p, q) => (p.parent ? 1 : 0) - (q.parent ? 1 : 0) || q.cost - p.cost), handoff, shared: [], sharedCost: sum(ok, (w) => w.agents.sharedCost) },
  };
}

const priorityFor = (cost, total) => (cost / total > 0.03 ? 'high' : cost / total > 0.01 ? 'medium' : 'low');
const scoreFor = (cost, total) => 0.3 + Math.min(0.6, (cost / total) * 10);

/** Findings only the waste finder sees: error loops, failed edits, stopped and corrected work. */
function derivedFindings(ws, g, total, pooled) {
  const out = [];
  const when = (r) => span(r, pooled);
  for (const r of ws.wasted.filter((x) => x.kind === 'error-loop' && x.cost >= 0.01).slice(0, 3)) {
    out.push({
      id: `error-loop:${r.where}`,
      priority: priorityFor(r.cost, total),
      confidence: 'high',
      title: `Break the error loop on “${r.where}”`,
      detected: `“${r.where}” failed ${r.count} times in a row (${when(r)})${r.passed ? ' before it passed' : ' and never passed'}: ≈${money(r.cost)} went on retries.`,
      savings: `≤ ${money(r.cost)}`,
      savingsDetail: `up to ${money(r.cost)}: what the failed runs and the requests that made them cost`,
      evidence: [`${r.count} failed runs of “${r.where}”, ${when(r)}`, r.thread !== 'main' ? 'in a subagent' : 'in the main thread'],
      why: 'Every failed run adds its error output to the context, and every later request pays to carry it. Running the same thing again without new information rarely changes the result.',
      actions: ['Fix the first error the output shows before running it again', 'Tell Claude to stop after two identical failures and explain the cause', 'Run only the failing test or step, not the whole suite'],
      tradeoffs: 'Stopping early means stepping in sooner yourself.',
      links: [],
      score: scoreFor(r.cost, total) + 0.05,
      tools: [],
    });
  }
  const edits = ws.wasted.filter((x) => x.kind === 'failed-edit');
  const editCost = sum(edits, (r) => r.cost);
  if (edits.length && sum(edits, (r) => r.count) >= 2) {
    out.push({
      id: 'failed-edits',
      priority: priorityFor(editCost, total),
      confidence: 'high',
      title: `Edits kept failing${edits[0] ? ` on ${edits[0].where}` : ''}`,
      detected: `${sum(edits, (r) => r.count)} edits failed (${edits.slice(0, 3).map((r) => `${r.where} ${r.count}×`).join(', ')}), usually because the text to replace had changed or wasn’t unique.`,
      savings: editCost >= 0.01 ? `≤ ${money(editCost)}` : null,
      savingsDetail: null,
      evidence: edits.slice(0, 4).map((r) => `${r.where}: ${r.count} failed, ${when(r)}`),
      why: 'A failed edit costs a whole request, and the retry usually needs the file read again.',
      actions: ['Re-read just the lines you are changing before editing a file that has changed', 'Ask for smaller edits with enough surrounding text to be unique'],
      tradeoffs: 'Slightly longer edit requests.',
      links: [],
      score: scoreFor(editCost, total),
      tools: [],
    });
  }
  const stopped = ws.wasted.filter((x) => x.kind === 'interrupted' || x.kind === 'rejected');
  const corrections = ws.leaner.filter((x) => x.kind === 'correction');
  const stopCost = sum(stopped, (r) => r.cost) + sum(corrections, (r) => r.cost);
  if (stopCost >= 0.05) {
    out.push({
      id: 'course-corrections',
      priority: priorityFor(stopCost, total),
      confidence: corrections.length ? 'low' : 'medium',
      title: 'Agree the approach before Claude starts',
      detected: [
        stopped.length ? `${sum(stopped, (r) => r.count)} replies or tool calls were stopped or refused` : null,
        corrections.length ? `${corrections.length} prompt${corrections.length === 1 ? '' : 's'} read like corrections (${corrections.slice(0, 2).map((c) => c.where).join(', ')})` : null,
      ].filter(Boolean).join('; ') + `: ≈${money(stopCost)} of work was thrown away.`,
      savings: `≤ ${money(stopCost)}`,
      savingsDetail: null,
      evidence: [...stopped.map((r) => `${KIND[r.kind].label}: ${r.count}, ${when(r)}`), ...corrections.slice(0, 3).map((c) => `${c.where} at ${when(c)} (a guess from the wording)`)],
      why: 'Work that is stopped or undone was still paid for, and the corrections themselves add to the context.',
      actions: ['Use plan mode for bigger changes, so you agree the approach before any edits', 'Put rules you keep repeating into CLAUDE.md'],
      tradeoffs: 'Planning first adds a step to small tasks: keep it for bigger ones.',
      links: [],
      score: scoreFor(stopCost, total) - 0.05,
      tools: [],
    });
  }
  const overhead = ws.leaner.find((x) => x.kind === 'overhead');
  if (overhead && overhead.cost / total >= 0.1 && !g.findings.some(({ rec }) => /tool-definitions|instructions/.test(rec.id))) {
    out.push({
      id: 'fixed-overhead',
      priority: overhead.cost / total > 0.2 ? 'medium' : 'low',
      confidence: 'medium',
      title: 'Cut the fixed overhead on every request',
      detected: `${tokens(overhead.tokens)} of system prompt, tool definitions and instructions ride along with every request: ≈${money(overhead.cost)}, ${pct(overhead.cost / total)} of the cost.`,
      savings: null,
      savingsDetail: null,
      evidence: [`${tokens(overhead.tokens)} before your first word, on ${overhead.count} requests`],
      why: 'The fixed part of the prompt is paid again (at the cache-read price) on every single request, so it adds up over a long session.',
      actions: ['Disconnect MCP servers you don’t use in this project', 'Keep CLAUDE.md to what this project needs', 'For simple scripted jobs, try a minimal agent with a small prompt'],
      tradeoffs: 'Fewer tools loaded means fewer things Claude can do without asking.',
      links: [],
      score: 0.35,
      tools: [],
    });
  }
  return out;
}

/** Suggest a tool only where this session's own numbers show the problem it fixes. */
function attachTools(findings, ws, g, total) {
  const costOf = (kinds) => sum(ws.wasted.concat(ws.leaner).filter((r) => kinds.includes(r.kind)), (r) => r.cost);
  const show = {
    rereads: costOf(['reread', 'compaction-reread']) >= Math.max(0.1, total * 0.02),
    output: ws.leaner.some((r) => r.kind === 'big-result') && costOf(['big-result', 'repeat-command']) >= Math.max(0.1, total * 0.02),
    overhead: (ws.leaner.find((r) => r.kind === 'overhead')?.cost ?? 0) / total >= 0.1,
  };
  const problemOf = (f) =>
    /^(error-loop|failed-edits|course-corrections)/.test(f.id) ? null : /re-?read|large-file|research/i.test(f.id) ? 'rereads' : /terminal|test|output|log/i.test(f.id) ? 'output' : /tool-definitions|instructions|overhead/i.test(f.id) ? 'overhead' : null;
  for (const f of findings) {
    const problem = problemOf(f);
    if (!problem || !show[problem]) continue;
    // The engine names some tools itself (in its links and actions): don't suggest those twice.
    const named = `${(f.links ?? []).map((l) => l.url).join(' ')} ${(f.actions ?? []).join(' ')}`.toLowerCase();
    f.tools = toolsFor(problem).filter((t) => !named.includes(t.url.toLowerCase()) && !named.includes(t.name.toLowerCase()));
  }
}

/** The agent tree and what crossed between agents. */
function agentBlocks(ag, total, full, pooled) {
  const blocks = [];
  const main = ag.nodes.find((n) => !n.parent);
  const subs = ag.nodes.filter((n) => n.parent);
  const line = (n) => `${n.model || 'unknown model'} · ${n.requests} requests${pooled && n.runs ? ` · ${n.runs} run${n.runs === 1 ? '' : 's'}` : ''}`;
  const rows = [];
  if (main) rows.push({ depth: 0, label: main.name, value: money(main.cost), note: line(main), ratio: main.cost / total });
  subs.forEach((n, i) => {
    const flags = [n.errors ? `${n.errors} failed call${n.errors === 1 ? '' : 's'}` : null, n.slowest ? 'slowest' : null, full ? `start-up ${tokens(n.startTokens)}` : null].filter(Boolean);
    rows.push({ depth: 1, last: i === subs.length - 1, label: n.name, value: money(n.cost), note: [line(n), ...flags].join(' · '), task: n.task, ratio: n.cost / total, tone: n.errors ? 'warn' : undefined });
  });
  blocks.push({ kind: 'tree', rows: full ? rows : rows.slice(0, 9) });
  const kv = [];
  const startUp = sum(subs, (n) => n.startTokens);
  if (subs.length) kv.push({ label: 'Start-up', value: tokens(startUp), note: `what ${subs.length} subagent${subs.length === 1 ? '' : 's'} read before doing any work`, tone: 'dim' });
  if (ag.handoff.reports) kv.push({ label: 'Reports back', value: String(ag.handoff.reports), note: `${tokens(ag.handoff.tokens)} handed to the main thread, ≈${money(ag.handoff.cost)} to carry`, tone: 'dim' });
  if (ag.shared.length || ag.sharedCost) kv.push({ label: 'Read twice', value: money(ag.sharedCost), note: ag.shared.length ? `files more than one agent read: ${ag.shared.slice(0, 3).map((s) => s.where).join(', ')}` : 'files more than one agent read', tone: ag.sharedCost > 0.05 ? 'warn' : 'dim' });
  if (kv.length) blocks.push({ kind: 'kv', rows: kv });
  return blocks;
}

// ---- Other tools: Codex and Antigravity --------------------------------------------------------

/**
 * The other tools' plan limits: Codex's 5-hour and weekly limits from its logs (Antigravity keeps
 * none locally). Their token use is in the usage hub (shared/usage-hub.mjs). Read-only; never throws.
 */
export async function providerUsage({ simulate = false, now = Date.now() } = {}) {
  if (simulate) {
    return [{ id: 'codex', name: 'Codex', fiveHour: { pct: 0.27, label: '27%', left: '73%', resetsIn: '3h 40m' }, weekly: { pct: 0.64, label: '64%', left: '36%', resetsIn: '3d' }, seen: '20m ago' }];
  }
  const window = (w) => (w ? (w.reset ? { pct: 0, label: '0%', left: '100%', reset: true } : { pct: clamp01(w.usedPct / 100), label: `${Math.round(w.usedPct)}%`, left: `${Math.max(0, 100 - Math.round(w.usedPct))}%`, resetsIn: w.resetsAt ? until(w.resetsAt, now) : null }) : null);
  try {
    const codex = await import('./providers/codex.mjs');
    const limits = await codex.latestCodexLimits({ now });
    if (!limits) return [];
    const seen = limits.seenAt ? (now - limits.seenAt < 120000 ? 'just now' : `${until(now + (now - limits.seenAt), now)} ago`) : null;
    return [{ id: 'codex', name: 'Codex', fiveHour: window(limits.fiveHour), weekly: window(limits.weekly), seen }];
  } catch {
    return []; // no Codex on this computer, or its logs changed shape
  }
}

/** The usage hub as report blocks: one row per tool (today, 7 days, 30 days, its tightest limit). */
function hubBlocks(hub, usage) {
  if (!hub) return [];
  if (hub.pending) return [{ kind: 'text', text: 'Counting your last 30 days across Claude, Codex and Antigravity for the first time: the totals appear on the next run.', tone: 'dim' }];
  if (!hub.tools?.length) return [];
  const limitOf = (tool) => {
    if (tool.id === 'claude') {
      if (!usage.available) return 'no reading yet';
      return [usage.fiveHour && `5h ${usage.fiveHour.label}`, usage.sevenDay && `week ${usage.sevenDay.label}`].filter(Boolean).join(' · ');
    }
    const pv = (usage.providers ?? []).find((x) => x.id === tool.id);
    if (!pv) return tool.id === 'antigravity' ? 'not kept locally' : '–';
    return [pv.fiveHour && !pv.fiveHour.reset && `5h ${pv.fiveHour.label}`, pv.weekly && !pv.weekly.reset && `week ${pv.weekly.label}`].filter(Boolean).join(' · ') || 'reset';
  };
  const approx = (tool, v) => (tool.confidence === 'low' && v !== '0' ? `≈${v}` : v);
  const cell = (tool, b) => (b.requests ? approx(tool, tokens(b.tokens)) : '–');
  const rows = hub.tools.map((tool) => [tool.name, ...hub.periods.map((p) => cell(tool, tool.totals[p.id])), limitOf(tool)]);
  const tightest = (tool) => {
    const l = limitOf(tool).match(/(\d+)%/g)?.map((x) => parseInt(x, 10)) ?? [];
    return l.length ? Math.max(...l) : 0;
  };
  const blocks = [{
    kind: 'table',
    columns: [{ label: 'Tokens used' }, ...hub.periods.map((p) => ({ label: p.label, align: 'right' })), { label: 'Limit used' }],
    rows,
    tones: hub.tools.map((tool) => (tightest(tool) > 85 ? 'bad' : tightest(tool) > 60 ? 'warn' : undefined)),
  }];
  const claude = hub.tools.find((tool) => tool.costed);
  const notes = [];
  if (claude) notes.push(`Claude at API prices: ${money(claude.totals.today.cost)} today, ${money(claude.totals.week.cost)} in 7 days, ${money(claude.totals.month.cost)} in 30.`);
  notes.push('Tokens include cached input, which is most of it and is read cheaply.');
  if (hub.tools.some((tool) => tool.confidence === 'low')) notes.push('≈ Antigravity’s counts come from an undocumented format.');
  blocks.push({ kind: 'text', text: notes.join(' '), tone: 'dim' });
  return blocks;
}

/** Every model across the tools for the last 30 days, for the detail view. */
function hubModelBlocks(hub) {
  if (!hub?.tools?.length) return [];
  const rows = [];
  for (const tool of hub.tools) for (const m of tool.models) rows.push([tool.name, m.name.replace(/^claude-/, ''), String(m.requests), tokens(m.tokens), tool.costed ? money(m.cost) : '–']);
  return [{ kind: 'table', columns: [{ label: 'Tool' }, { label: 'Model' }, { label: 'Requests', align: 'right' }, { label: 'Tokens', align: 'right' }, { label: 'API price', align: 'right' }], rows }];
}

// ---- The model ----------------------------------------------------------------------------------

/**
 * The whole report. `input` is one analyse() result or an array of them (pooled). `usage` is
 * planUsage()'s answer. Returns { scope, demo, header, tiles, headline, sections, findings }.
 */
export function buildModel(input, usage) {
  const results = Array.isArray(input) ? input : [input];
  const demo = results.some((r) => r.source === 'simulated');
  usage ??= planUsage(Date.now(), { simulate: demo });
  const g = aggregate(results);
  const pooled = results.length > 1;
  const first = g.as[0];
  const priced = g.cost.priced;
  const t = g.x.types ?? {};
  const processed = g.usage.input + g.usage.cacheRead + g.usage.cacheWrite5m + g.usage.cacheWrite1h + g.usage.output;
  const total = g.cost.total || 1;
  const o = g.x.outcomes ?? {};
  const lines = (o.linesAdded ?? 0) + (o.linesRemoved ?? 0);

  // Header
  const s = first.session;
  const header = pooled
    ? {
        title: `Last ${results.length} sessions, pooled`,
        lines: [
          `${when(Math.min(...g.as.map((a) => a.session.start)))} – ${when(Math.max(...g.as.map((a) => a.session.end)))} · ${g.projects.length} project${g.projects.length === 1 ? '' : 's'}`,
          `${duration(g.activeMs)} active · ${g.models.map((m) => m.name).join(' + ') || 'n/a'}`,
          `${g.requests} requests · ${g.prompts} prompts · ${g.toolCalls} tool calls`,
        ],
      }
    : {
        title: `${prettyProject(s.project, s.cwd)}${s.gitBranch ? ` (${s.gitBranch})` : ''}`,
        lines: [
          `Session ${String(s.id).slice(0, 8)} · ${when(s.start)} · ${duration(s.durationMs)}${s.activeMs && s.activeMs < s.durationMs * 0.9 ? ` (${duration(s.activeMs)} active)` : ''}`,
          g.models.map((m) => m.name).join(' + ') || 'n/a',
          [`${s.requests} requests`, `${s.userPrompts} prompts`, `${s.toolCalls} tool calls`, s.subagentCalls ? `${s.subagentCalls} subagents` : null, s.compactions ? `${s.compactions} compaction${s.compactions === 1 ? '' : 's'}` : null].filter(Boolean).join(' · '),
        ],
      };

  // Waste: what bought nothing, and what could have been leaner (shared/waste.mjs)
  const ws = g.waste;
  const wastedCost = sum(ws.wasted, (r) => r.cost);
  const wasteShare = g.cost.total ? wastedCost / g.cost.total : 0;
  const byKind = (rows) => {
    const m = new Map();
    for (const r of rows) {
      const k = m.get(r.kind) ?? { kind: r.kind, cost: 0, count: 0, rows: [] };
      k.cost += r.cost;
      k.count += r.count;
      k.rows.push(r);
      m.set(r.kind, k);
    }
    return [...m.values()].sort((p, q) => q.cost - p.cost);
  };
  const wasteKinds = byKind(ws.wasted);
  const at = (r) => span(r, pooled);

  // Findings: the engine's, then the ones only the waste finder sees, each with tools where they fit.
  const findings = g.findings
    .map(({ rec: r, sessions }) => ({
      id: r.id,
      priority: r.priority,
      confidence: r.confidence,
      title: r.title,
      detected: pooled ? `Seen in ${sessions} of ${results.length} sessions. Worst: ${r.detected}` : r.detected,
      savings: pooled ? null : shortSavings(r.savings),
      savingsDetail: pooled ? null : (r.savings ?? null),
      evidence: r.evidence ?? [],
      why: r.why,
      actions: r.actions ?? [],
      tradeoffs: r.tradeoffs,
      links: r.links ?? [],
      score: r.score ?? 0.5,
      tools: [],
    }))
    .concat(derivedFindings(ws, g, total, pooled))
    .sort((p, q) => q.score - p.score || PRIORITY_ORDER[p.priority] - PRIORITY_ORDER[q.priority]);
  attachTools(findings, ws, g, total);

  const topWaste = ws.wasted[0];
  const headline = wastedCost >= 0.01
    ? `${pct(wasteShare)} of ${pooled ? 'these sessions' : 'this session'} bought nothing (${money(wastedCost)}). Biggest: ${KIND[topWaste.kind].short(topWaste)}.`
    : findings.length
      ? `Nothing wasted worth mentioning. ${findings.length} way${findings.length === 1 ? '' : 's'} to be leaner: ${findings[0].title}.`
      : 'Nothing wasted and nothing to change. A tidy session.';

  // Tiles: spend, waste, the limit that runs out, cache, fixes. (No token counts: they don't tell you what to do.)
  const five = usage.available ? usage.fiveHour : null;
  const hit = g.usage.cacheRead / ((g.usage.input + g.usage.cacheRead + g.usage.cacheWrite5m + g.usage.cacheWrite1h) || 1);
  const tiles = [
    { label: 'spent', value: priced ? money(g.cost.total) : 'n/a', tone: 'gold' },
    { label: 'wasted', value: `${pct(wasteShare)} · ${money(wastedCost)}`, tone: wasteShare > 0.15 ? 'bad' : wasteShare > 0.05 ? 'warn' : 'good' },
    five ? { label: '5h limit left', value: five.left, tone: five.pct > 0.8 ? 'bad' : five.pct > 0.6 ? 'warn' : 'good' } : { label: 'per prompt', value: per(g.cost.total, g.prompts), tone: 'plain' },
    { label: 'cache hits', value: pct(hit), tone: hit < 0.8 ? 'bad' : 'good' },
    { label: 'to fix', value: String(findings.length), tone: findings.length ? 'gold' : 'good' },
  ];

  const sections = [];
  const brief = (sec) => sections.push({ level: 'brief', ...sec });
  const detail = (sec) => sections.push({ level: 'detail', ...sec });

  // ---- Usage: every limit that can run out, then what it cost ----------------------------------
  {
    const blocks = [];
    const bars = [];
    const limitBar = (label, w, seen) => ({
      label,
      ratio: w.pct,
      value: w.reset ? 'reset' : `${w.label} used`,
      note: w.reset ? 'window reset since the last reading' : `${w.left} left${w.resetsIn ? ` · resets in ${w.resetsIn}` : ''}${seen ? ` · ${seen}` : ''}`,
      tone: w.pct > 0.85 ? 'bad' : w.pct > 0.6 ? 'warn' : 'good',
    });
    if (usage.available) {
      if (usage.fiveHour) bars.push(limitBar('Claude · 5-hour', usage.fiveHour, usage.seen !== 'just now' ? `read ${usage.seen}` : ''));
      if (usage.sevenDay) bars.push(limitBar('Claude · weekly', usage.sevenDay));
    }
    for (const pv of usage.providers ?? []) {
      if (pv.fiveHour) bars.push(limitBar(`${pv.name} · 5-hour`, pv.fiveHour, pv.seen ? `read ${pv.seen}` : ''));
      if (pv.weekly) bars.push(limitBar(`${pv.name} · weekly`, pv.weekly));
    }
    if (bars.length) blocks.push({ kind: 'bars', rows: bars });
    const rows = [];
    if (usage.available) rows.push(usage.pace ? { label: 'Claude pace', value: usage.pace.label, note: usage.pace.detail, tone: usage.pace.verdict === 'ok' ? 'good' : usage.pace.verdict } : { label: 'Claude pace', value: 'needs two readings', tone: 'dim' });
    else rows.push({ label: 'Claude limits', value: 'no reading yet', note: usage.note, tone: 'dim' });
    rows.push(priced
      ? { label: pooled ? 'Spent, these sessions' : 'Spent, this session', value: money(g.cost.total), note: `${per(g.cost.total, g.prompts)} a prompt · caching saved ${money(g.cacheSavings)}`, tone: 'gold' }
      : { label: 'Spent', value: 'n/a', note: 'a model here has no list price' });
    blocks.push({ kind: 'kv', rows });
    blocks.push({ kind: 'text', text: 'On Pro or Max the dollar figure is what this would cost on the API: the limits above are what actually run out.', tone: 'dim' });
    const hub = hubBlocks(usage.hub, usage);
    if (hub.length) blocks.push({ kind: 'subhead', text: 'All your AI tools' }, ...hub);
    brief({ id: 'usage', title: 'Usage', blocks });
  }

  // ---- Wasted: grouped by cause, each pointing at its biggest hotspot ---------------------------
  {
    const blocks = [];
    if (wasteKinds.length) {
      blocks.push({
        kind: 'table',
        columns: [{ label: 'What' }, { label: 'Biggest hotspot' }, { label: 'Times', align: 'right' }, { label: 'Cost', align: 'right' }, { label: 'When' }],
        rows: wasteKinds.slice(0, 7).map((k) => [KIND[k.kind].label, k.rows.length > 1 ? `${whereOf(k.rows[0])} +${k.rows.length - 1} more` : whereOf(k.rows[0]), String(k.count), money(k.cost), at(k.rows[0])]),
        tones: wasteKinds.slice(0, 7).map((k) => (k.cost / total > 0.03 ? 'bad' : k.cost / total > 0.01 ? 'warn' : undefined)),
      });
    } else blocks.push({ kind: 'text', text: 'Nothing found: no repeated reads, error loops, failed edits or idle cache rebuilds.', tone: 'good' });
    blocks.push({ kind: 'bars', rows: [{ label: 'Cache hit ratio', ratio: hit, value: pct(hit, 1), note: hit >= 0.9 ? 'good: most input is read cheaply from cache' : 'low: much of the input is paid at full price', tone: hit < 0.8 ? 'bad' : 'good' }] });
    brief({ id: 'waste', title: 'Wasted', hint: `${pct(wasteShare)} · ${money(wastedCost)}`, blocks });
  }

  // ---- Context: how full, how fast it grows, where it was compacted -----------------------------
  {
    const blocks = [];
    const ex = results[0].extras?.context ?? {};
    if (!pooled) {
      const c = first.context;
      blocks.push({
        kind: 'kv',
        rows: [
          { label: 'Now', value: c.windowSize ? pct(c.current / c.windowSize) : 'n/a', note: `${tokens(c.current)} of ${tokens(c.windowSize)}`, tone: c.windowSize && c.current / c.windowSize > 0.8 ? 'warn' : undefined },
          { label: 'Peak', value: c.windowSize ? pct(c.peak / c.windowSize) : tokens(c.peak), note: `${tokens(c.peak)} in one request`, tone: c.windowSize && c.peak / c.windowSize > 0.8 ? 'warn' : undefined },
          { label: 'Growth', value: c.growthPerRequest != null ? `+${tokens(c.growthPerRequest)}` : 'n/a', note: 'a request, since the last compaction' },
          { label: 'Compactions', value: String(c.compactions.length), note: c.compactions.at(-1)?.preTokens ? `last: ${tokens(c.compactions.at(-1).preTokens)} → ${tokens(c.compactions.at(-1).postTokens ?? 0)}` : 'none' },
        ],
      });
      if (c.series?.length > 2) {
        const marks = (c.compactions ?? []).map((k) => (c.seriesTimes ?? []).findIndex((t) => t >= k.timestamp)).filter((i) => i >= 0);
        blocks.push({ kind: 'spark', label: 'Context, request by request (full height = the whole window)', values: c.series, max: c.windowSize || undefined, threshold: c.windowSize ? 0.8 : undefined, marks, note: `${marks.length ? '▲ compaction · ' : ''}${c.windowSize ? 'amber past 80% of the window' : ''}` });
      }
    } else {
      const peaks = g.as.filter((a) => a.context.windowSize).map((a) => a.context.peak / a.context.windowSize);
      blocks.push({
        kind: 'kv',
        rows: [
          { label: 'Average peak', value: peaks.length ? pct(sum(peaks, (p) => p) / peaks.length) : 'n/a', note: 'of the context window' },
          { label: 'Highest peak', value: peaks.length ? pct(Math.max(...peaks)) : 'n/a', tone: peaks.some((p) => p > 0.8) ? 'warn' : undefined },
          { label: 'Compactions', value: String(g.compactions) },
        ],
      });
    }
    if (ex.overheadTokens) blocks.push({ kind: 'text', text: `Fixed overhead: ${tokens(ex.overheadTokens)} rides along with every request (system prompt, tool definitions, instructions): ≈${money(ex.overheadCost)}${pooled ? ' in the first session' : ' this session'}.`, tone: 'dim' });
    brief({ id: 'context', title: 'Context window', blocks });
  }

  // ---- Agents: the tree, brief ---------------------------------------------------------------
  const ag = ws.agents;
  if (ag.nodes.length > 1) {
    brief({ id: 'agents', title: 'Agents', hint: `main thread + ${ag.nodes.length - 1} subagent${ag.nodes.length === 2 ? '' : 's'}`, blocks: agentBlocks(ag, total, false, pooled) });
  }

  // ---- Detail (shown by /optimise and on request) --------------------------------------------
  if (ws.wasted.length) {
    detail({
      id: 'waste-all',
      title: 'Every wasted item',
      hint: 'with where and when',
      blocks: [{
        kind: 'table',
        columns: [{ label: 'What' }, { label: 'Where' }, { label: 'Times', align: 'right' }, { label: 'Cost', align: 'right' }, { label: 'When' }, { label: '' }],
        rows: ws.wasted.slice(0, 25).map((r) => [KIND[r.kind].label, whereOf(r), String(r.count), money(r.cost), at(r), [r.thread !== 'main' ? 'subagent' : '', r.passed === false ? 'never passed' : r.passed ? 'then passed' : '', r.confidence === 'low' ? 'estimate' : ''].filter(Boolean).join(' · ')]),
      }],
    });
  }
  if (ws.leaner.length) {
    detail({
      id: 'leaner',
      title: 'Could be leaner',
      hint: 'not waste, but cheaper ways exist',
      blocks: [{
        kind: 'table',
        columns: [{ label: 'What' }, { label: 'Where' }, { label: 'Tokens', align: 'right' }, { label: 'Cost', align: 'right' }, { label: 'When' }],
        rows: ws.leaner.slice(0, 15).map((r) => [KIND[r.kind].label, r.where, tokens(r.tokens), r.kind === 'model-fit' ? `≈${money(r.cost)} more` : money(r.cost), at(r)]),
      }],
    });
  }

  // Cost: unit economics and where the money went, in one place.
  {
    const blocks = [];
    blocks.push({
      kind: 'kv',
      rows: priced
        ? [
            { label: pooled ? 'Total' : 'This session', value: money(g.cost.total), tone: 'gold', note: pooled ? `${per(g.cost.total, results.length)} a session` : '' },
            { label: 'Per prompt', value: per(g.cost.total, g.prompts), note: `${g.prompts} prompts` },
            { label: 'Per active minute', value: per(g.cost.total, g.activeMs / 60000), note: `${duration(g.activeMs)} active` },
            { label: 'Per commit', value: o.commits ? per(g.cost.total, o.commits) : 'none', note: o.commits ? `${o.commits} commit${o.commits === 1 ? '' : 's'}` : '', tone: o.commits ? undefined : 'dim' },
            { label: 'Per 100 lines changed', value: lines ? per(g.cost.total * 100, lines) : 'none', note: lines ? `+${o.linesAdded} −${o.linesRemoved} in ${o.filesChanged} files` : '', tone: lines ? undefined : 'dim' },
            { label: 'Caching saved', value: money(g.cacheSavings), note: `${money(g.cost.noCacheTotal)} without it`, tone: 'good' },
          ]
        : [{ label: 'Cost', value: 'n/a', note: 'a model in this session has no list price' }],
    });
    blocks.push({ kind: 'subhead', text: 'By model' });
    blocks.push({ kind: 'bars', rows: g.models.map((m) => ({ label: m.name, ratio: m.cost / total, value: money(m.cost), note: `${m.requests} requests` })) });
    const tools = Object.entries(g.x.byTool ?? {}).sort((p, q) => q[1].cost - p[1].cost).slice(0, 6);
    if (tools.length) {
      blocks.push({ kind: 'subhead', text: 'By tool (what its results cost to carry in context)' });
      blocks.push({ kind: 'bars', rows: tools.map(([name, v]) => ({ label: name, ratio: v.cost / total, value: money(v.cost), note: `${v.calls} calls` })) });
    }
    if (pooled) {
      blocks.push({ kind: 'subhead', text: 'By project and branch' });
      blocks.push({ kind: 'bars', rows: g.projects.slice(0, 6).map((p) => ({ label: p.name, ratio: p.cost / total, value: money(p.cost), note: `${p.sessions} session${p.sessions === 1 ? '' : 's'}` })) });
    }
    const peakHour = g.byHour.indexOf(Math.max(...g.byHour));
    blocks.push({ kind: 'spark', axis: 'hours', label: 'By time of day (cost per hour, your local time)', values: g.byHour, note: g.byHour[peakHour] ? `busiest ${String(peakHour).padStart(2, '0')}:00 (${money(g.byHour[peakHour])})` : '' });
    detail({ id: 'cost', title: 'Cost', hint: 'API-equivalent at list prices', blocks });
  }

  // ---- Every model across the tools, last 30 days -----------------------------------------------
  {
    const blocks = hubModelBlocks(usage.hub);
    if (blocks.length) detail({ id: 'usage-models', title: 'Models', hint: 'every tool, last 30 days', blocks });
  }

  // Cache, in detail.
  {
    const c = g.x.cache ?? {};
    const idle = ws.wasted.find((r) => r.kind === 'idle-rebuild');
    detail({
      id: 'cache',
      title: 'Cache',
      blocks: [
        { kind: 'bars', rows: [{ label: 'Hit ratio', ratio: hit, value: pct(hit, 1), note: 'reads ÷ all input-side tokens', tone: hit < 0.8 ? 'bad' : 'good' }] },
        {
          kind: 'kv',
          rows: [
            { label: 'Rebuilds after idle', value: String(c.expiryRebuilds ?? 0), note: idle ? `${tokens(idle.tokens)} rewritten · ≈${money(idle.cost)} · ${at(idle)}` : 'none: no idle gaps past the cache lifetime', tone: c.expiryRebuilds ? 'warn' : 'good' },
            { label: 'Writes never read', value: c.wastedTokens ? `≈${money(c.wastedCost)}` : 'none', note: c.wastedTokens ? `${tokens(c.wastedTokens)} written and never read back (${pct(c.wastedTokens / (c.writeTokens || 1))} of writes)` : '', tone: c.wastedCost > 1 ? 'warn' : undefined },
            { label: 'All rebuilds', value: String(g.rebuilds.length), note: cacheCause(g.rebuilds) ?? '' },
          ],
        },
      ],
    });
  }

  // Context, in detail: what fills it and the fixed overhead.
  {
    const blocks = [];
    const ex = results[0].extras?.context ?? {};
    if (ex.overhead?.length) {
      blocks.push({ kind: 'subhead', text: `Fixed overhead: ${tokens(ex.overheadTokens)} on every request, ≈${money(ex.overheadCost)}` });
      blocks.push({ kind: 'kv', rows: ex.overhead.map((b) => ({ label: b.label, value: tokens(b.tokens), tone: 'dim' })) });
    }
    if (!pooled && ex.earlyRequestCost) blocks.push({ kind: 'kv', rows: [{ label: 'Request cost', value: `${money(ex.earlyRequestCost)} → ${money(ex.lateRequestCost)}`, note: 'first quarter → last quarter of the session: a fuller context costs more per request' }] });
    blocks.push({ kind: 'subhead', text: 'What fills it (share of all input processed)' });
    blocks.push({ kind: 'bars', rows: rollupBars(g.catTotals) });
    detail({ id: 'context-detail', title: 'Context in detail', blocks });
  }

  if (ag.nodes.length > 1) detail({ id: 'agents-detail', title: 'Agents in detail', blocks: agentBlocks(ag, total, true, pooled) });

  return { scope: pooled ? 'pooled' : 'session', sessions: results.length, demo, header, tiles, headline, usage, waste: { cost: wastedCost, share: wasteShare, top: topWaste ?? null }, sections, findings };
}

// ---- Plain markdown -----------------------------------------------------------------------------

/** A plain markdown version: what Claude Code keeps as the command's row where the rich view can't draw. */
export function toMarkdown(m, kind = 'analytics') {
  const out = [];
  out.push(`${m.demo ? '_Demo data, not your sessions._ ' : ''}**${m.header.title}** · ${m.header.lines[0]}`);
  out.push('', m.tiles.map((t) => `**${t.value}** ${t.label}`).join(' · '), '', `!! ${m.headline}`);
  const level = kind === 'analytics' ? 'brief' : 'detail';
  const sections = m.sections.filter((s) => (s.level ?? 'brief') === level);
  const drawSections = () => {
    for (const s of sections) {
      out.push('', `**${s.title}**${s.hint ? ` · ${s.hint}` : ''}`);
      for (const b of s.blocks) {
        if (b.kind === 'kv' || b.kind === 'bars') for (const r of b.rows) out.push(`- ${r.label}: ${r.value}${r.note ? ` (${r.note})` : ''}`);
        else if (b.kind === 'table') out.push('', `| ${b.columns.map((c) => c.label).join(' | ')} |`, `|${b.columns.map((c) => (c.align === 'right' ? '---:' : '---')).join('|')}|`, ...b.rows.map((r) => `| ${r.join(' | ')} |`), '');
        else if (b.kind === 'tree') for (const r of b.rows) out.push(`${r.depth ? '  - ' : '- '}**${r.label}** ${r.value} · ${r.note ?? ''}${r.task ? ` · “${r.task}”` : ''}`);
        else if (b.kind === 'text' || b.kind === 'subhead') out.push(`_${b.text}_`);
      }
    }
  };
  if (kind === 'analytics') drawSections();
  const fixes = kind === 'analytics' ? m.findings.slice(0, 3) : m.findings;
  if (fixes.length) {
    out.push('', `**Fix these** (${fixes.length} of ${m.findings.length})`);
    for (const f of fixes) {
      out.push(`- **${f.title}** (${f.priority}${f.savings ? `, save ${f.savings}` : ''}): ${f.detected}${f.actions[0] ? ` Try: ${f.actions[0]}` : ''}`);
      if (f.tools?.length) out.push(`  Tools that help: ${f.tools.map((t) => `[${t.name}](${t.url})`).join(', ')}`);
    }
  }
  if (kind !== 'analytics') drawSections();
  return out.join('\n');
}
