import path from 'node:path';
import { bucket, type SessionAnalytics } from '../core/analyze.js';
import type { Recommendation } from '../optimise/engine.js';
import type { UsageRate, UsageSnapshot } from '../core/usage.js';
import { CATEGORIES, categoryName, rollup } from '../core/categories.js';
import { displayModel, PRICING_VERSION } from '../core/pricing.js';
import { cacheWrite, promptTokens, type CategoryId } from '../types.js';
import { bar, c, sparkline, table, visible } from './ansi.js';
import { dateTime, duration, int, pct, tok, usd } from './format.js';

/**
 * Two reports: ANALYTICS (one complete view of the session) and OPTIMISE (recommendations).
 * Plus history/sessions listings for the standalone CLI. Presentation only — no calculations.
 */

const WIDTH = 58;
const rule = () => ' ' + c.gray('─'.repeat(WIDTH - 2));
const header = (title: string) => [' ' + c.bold(c.cyan('TOKENFERRET')) + c.gray(' / ') + c.bold(title), rule(), ''];
const section = (title: string, tag?: string) => ['', ' ' + c.bold(title) + (tag ? '  ' + c.gray(tag) : ''), ''];
// Right-align short (numeric) values; left-align when any value is long text.
const kv = (rows: [string, string][]) =>
  table(rows.map(([k, v]) => [c.dim(k), v]), { indent: 1, gap: 4, leftCols: rows.some(([, v]) => visible(v).length > 18) ? 2 : 1 });
const footer = (extra: string[] = []) => ['', ...extra, rule()];
// Built when a report is rendered, not at import, so --plain and the hook (which turn colour off
// first) never carry colour codes even when FORCE_COLOR is set.
const tagline = () => c.gray(' TokenFerret · No token left unturned.');
const legend = () => c.gray(' ≈ estimated · n/a unavailable · cost = API-equivalent at list price');
const plural = (n: number, one: string, many = one + 's') => `${int(n)} ${n === 1 ? one : many}`;
/** Snapshots older than this are labelled "last seen" rather than "current". */
const USAGE_STALE_MS = 15 * 60_000;

/**
 * The session cost as a headline. Models missing from the pricing table cannot be costed, so the
 * figure is a lower bound when some are, and unknown when all are, never a silent $0.0000.
 */
export function costHeadline(a: SessionAnalytics): string {
  if (!a.unpricedModels.length) return usd(a.cost.total);
  const pricedRequests = a.models.filter((m) => m.priced).reduce((n, m) => n + m.requests, 0);
  return pricedRequests === 0 ? 'n/a' : `≥ ${usd(a.cost.total)}`;
}

/** "main" for a branch, nothing for a detached HEAD or no repository. */
const branchTag = (branch?: string) => (branch && branch !== 'HEAD' ? c.gray(` (${branch})`) : '');
const trunc = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + '…' : s);
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1);

function projectName(a: SessionAnalytics): string {
  return a.session.cwd ? path.basename(a.session.cwd) : prettyProject(a.session.project);
}

function modelsLine(a: SessionAnalytics): string {
  const ms = a.models.filter((m) => m.requests > 0); // sorted by cost
  if (ms.length === 0) return 'n/a';
  return ms.slice(0, 3).map((m) => m.displayName).join(', ') + (ms.length > 3 ? ` +${ms.length - 3}` : '');
}

function usageLines(usage?: UsageSnapshot, rate?: UsageRate | null, now = Date.now()): string[] {
  if (!usage || (!usage.fiveHour && !usage.sevenDay)) {
    return [
      c.dim(' Unavailable. Claude Code exposes plan limits only to status'),
      c.dim(' line commands; run `tokenferret setup` to enable capture, or'),
      c.dim(' use /usage in Claude Code.'),
    ];
  }
  const age = now - usage.capturedAt;
  const stale = age > USAGE_STALE_MS;
  const rows: [string, string][] = [];
  const used = (w: { usedPct: number }) => `${pct(w.usedPct / 100)} used  ${bar(w.usedPct / 100, 12, w.usedPct > 80 ? c.red : c.cyan)}`;
  // A window whose reset time has passed since the capture has started again: its figure is unknown.
  const reset = (w: { resetsAt?: number }) => w.resetsAt !== undefined && w.resetsAt <= now;
  const resetText = c.yellow('reset since last capture; current usage unknown');
  if (usage.fiveHour) {
    const label = stale ? `5h window, last seen` : 'Current 5h window';
    rows.push([reset(usage.fiveHour) ? '5h window' : label, reset(usage.fiveHour) ? resetText : used(usage.fiveHour)]);
  }
  if (usage.sevenDay) rows.push([stale && !reset(usage.sevenDay) ? 'Weekly, last seen' : 'Weekly allowance', reset(usage.sevenDay) ? resetText : used(usage.sevenDay)]);
  const live = usage.fiveHour && !reset(usage.fiveHour);
  if (live && usage.fiveHour?.resetsAt) rows.push(['Time until reset', duration(usage.fiveHour.resetsAt - now)]);
  if (rate && live && !stale) {
    rows.push(['Consumption rate', `≈${rate.pctPerHour.toFixed(1)}%/hour`]);
    if (rate.etaMs !== null && usage.fiveHour?.resetsAt && rate.etaMs < usage.fiveHour.resetsAt - now) rows.push(['Limit reached in', `≈${duration(rate.etaMs)}`]);
  }
  return [...kv(rows), c.gray(` Reported by Claude Code ${duration(age)} ago. Plan usage is not`), c.gray(' derived from token counts or cost.')];
}

/** Category table: top-level groups, with sub-categories expanded where they matter (≥ 2%). */
function breakdownTable(a: SessionAnalytics): string[] {
  const cats = a.attribution.categories;
  const values: Partial<Record<CategoryId, number>> = {};
  for (const [id, s] of Object.entries(cats)) values[id as CategoryId] = s.cumulative;
  const groups = rollup(values);
  const total = groups.reduce((x, g) => x + g.value, 0);
  if (total <= 0) return [c.dim(' No attributable input.')];
  const rows: string[][] = [[c.dim('Category'), c.dim('Share'), '', c.dim('Now'), c.dim('Cost')]];
  for (const g of groups) {
    const ids = g.children.length ? g.children.map((ch) => ch.id) : [g.id as CategoryId];
    const now = ids.reduce((x, id) => x + cats[id].current, 0);
    const cost = ids.reduce((x, id) => x + cats[id].cost, 0);
    rows.push([g.name, pct(g.value / total), bar(g.value / total, 14), tok(now), usd(cost)]);
    if (g.children.length > 1) {
      for (const ch of g.children.sort((x, y) => y.value - x.value)) {
        if (ch.value / total < 0.02) continue;
        rows.push(['  ' + c.dim(ch.name), c.dim(pct(ch.value / total)), '', c.dim(tok(cats[ch.id].current)), c.dim(usd(cats[ch.id].cost))]);
      }
    }
  }
  rows.push([c.dim('Output generation'), '', '', '', usd(a.attribution.outputCost)]);
  return table(rows, { indent: 1, leftCols: 1 });
}

/**
 * ANALYTICS: the whole session on one page — overview, tokens, cost, context, attribution,
 * hotspots, cache, subscription usage and a summary of optimisation opportunities.
 */
export function renderAnalytics(a: SessionAnalytics, recs: Recommendation[], usage?: UsageSnapshot, rate?: UsageRate | null): string {
  const u = a.usage;
  const out: string[] = [...header('ANALYTICS')];

  out.push(' ' + c.bold('SESSION OVERVIEW'), '');
  out.push(
    ...kv([
      ['Project', projectName(a) + branchTag(a.session.gitBranch)],
      ['Session', a.session.id.slice(0, 8) + c.gray(`  ${dateTime(a.session.start)}`)],
      ['Duration', `${duration(a.session.durationMs)}${c.gray(` (active ${duration(a.session.activeMs)})`)}`],
      ['Model', modelsLine(a) + (a.session.modelSwitches ? c.gray(` (${a.session.modelSwitches} switches)`) : '')],
      ['API requests', `${int(a.session.requests)}${a.session.subagentRequests ? c.gray(` (${int(a.session.subagentRequests)} in subagents)`) : ''}`],
      ['User prompts', int(a.session.userPrompts)],
      ['Tool calls', int(a.session.toolCalls)],
      ['Subagents', int(a.threads.filter((t) => t.isSubagent).length)],
      ['Compactions', int(a.session.compactions)],
    ]),
  );

  out.push(...section('TOKEN CONSUMPTION', 'measured'));
  out.push(
    ...kv([
      ['Total processed', int(promptTokens(u) + u.output)],
      ['Uncached input', int(u.input)],
      ['Cache reads', int(u.cacheRead)],
      ['Cache writes', int(cacheWrite(u)) + (u.cacheWrite1h && u.cacheWrite5m ? c.gray(` (${tok(u.cacheWrite5m)} 5m, ${tok(u.cacheWrite1h)} 1h)`) : u.cacheWrite1h ? c.gray(' (1h TTL)') : '')],
      ['Output', int(u.output)],
    ]),
  );

  out.push(...section('COST', 'API-equivalent'));
  const costRows: [string, string][] = [
    ['API-equivalent cost', c.bold(costHeadline(a))],
    ['Cost per active minute', usd(a.rates.costPerMinute)],
    ['Cost per prompt', usd(a.rates.costPerPrompt)],
  ];
  const subCost = a.threads.filter((t) => t.isSubagent).reduce((x, t) => x + t.cost, 0);
  if (subCost > 0) costRows.push(['Spent in subagents', `${usd(subCost)} ${c.gray(`(${pct(subCost / (a.cost.total || 1))})`)}`]);
  if (a.models.length > 1) for (const m of a.models.slice(0, 3)) costRows.push([`  ${m.displayName}`, usd(m.cost)]);
  out.push(...kv(costRows));
  if (a.unpricedModels.length) {
    out.push(c.yellow(` No price known for ${a.unpricedModels.join(', ')}; ${a.cost.total > 0 ? 'their requests are not in the total' : 'cost unknown'}.`));
    out.push(c.gray(` Prices as of ${PRICING_VERSION}. Update TokenFerret for newer models.`));
  }
  for (const x of a.inherited) {
    out.push(c.gray(` Copied from session ${x.sessionId.slice(0, 8)} (fork): ${plural(x.requests, 'request')}, ${usd(x.cost)},`), c.gray(' billed there and left out of these totals.'));
  }
  out.push(c.gray(' Subscription plans: this is not an additional bill.'));

  const cx = a.context;
  const frac = cx.windowSize ? cx.current / cx.windowSize : 0;
  out.push(...section('CONTEXT WINDOW', 'measured at last request'));
  out.push(...kv([['Used', `${pct(frac)}  ${c.gray(`${tok(cx.current)} / ${tok(cx.windowSize)}`)}`]]));
  out.push(' ' + bar(frac, 25, frac > 0.8 ? c.red : frac > 0.6 ? c.yellow : c.cyan));
  const ctxRows: [string, string][] = [
    ['Remaining', pct(1 - frac)],
    ['Peak', `${tok(cx.peak)} ${c.gray(`(${pct(cx.peak / (cx.windowSize || 1))})`)}`],
  ];
  if (cx.growthPerRequest !== null) ctxRows.push(['Growth / request', `${cx.growthPerRequest >= 0 ? '+' : ''}${tok(cx.growthPerRequest)}`]);
  const mainCompactions = cx.compactions.filter((x) => x.thread === 'main');
  if (mainCompactions.length) {
    const last = mainCompactions[mainCompactions.length - 1];
    ctxRows.push(['Last compaction', last.preTokens && last.postTokens ? `${tok(last.preTokens)} → ${tok(last.postTokens)}` : dateTime(last.timestamp)]);
  }
  out.push(...kv(ctxRows));
  if (cx.series.length > 1) out.push(' ' + c.cyan(sparkline(bucket(cx.series, 40, 'max'), 0)) + c.gray('  growth over the session'));

  out.push(...section('INPUT TOKEN BREAKDOWN', '≈ share of processed input'));
  out.push(...breakdownTable(a));
  out.push(c.gray(` Now = in context at the last request. ${pct(a.attribution.calibratedShare)} of added tokens`), c.gray(' calibrated against measured prompt growth.'));

  const hs = a.hotspots.slice(0, 5);
  if (hs.length) {
    out.push(...section('TOP TOKEN HOTSPOTS', '≈'));
    out.push(...table(hs.map((h, i) => [`${i + 1}. ${trunc(h.name, 28)}`, `${tok(h.cumulativeTokens)}`, c.gray(`${h.amplification.toFixed(0)}×`), usd(h.cost)]), { indent: 1 }));
    out.push(c.gray(' Cumulative tokens · amplification (times re-processed) · cost'));
    const rr = a.repeatedReads.filter((r) => r.unchangedReads > 0);
    if (rr.length) {
      const n = rr.reduce((x, r) => x + r.unchangedReads, 0);
      out.push('', ` Repeated reads: ${rr.length} file(s) re-read ${n}× unchanged ${c.gray(`(≈${usd(rr.reduce((x, r) => x + r.redundantCost, 0))})`)}`);
    }
  }

  out.push(...section('CACHE PERFORMANCE', 'measured'));
  const k = a.cache;
  const cacheRows: [string, string][] = [
    ['Cache hit ratio', pct(k.hitRatio, 1)],
    ['Saved by caching', usd(k.savings)],
    ['Cache rebuilds', String(k.rebuilds.length)],
  ];
  if (k.rebuilds.length) {
    const causes = new Map<string, number>();
    for (const r of k.rebuilds) {
      const key = r.likelyCause.split(' ')[0] === 'cache' ? 'idle cache expiry' : r.likelyCause.split(/[ —(]/)[0] === 'unknown' ? 'unknown cause' : r.likelyCause.replace(/\s*\(.*$/, '');
      causes.set(key, (causes.get(key) ?? 0) + 1);
    }
    const top = [...causes.entries()].sort((x, y) => y[1] - x[1])[0];
    cacheRows.push(['Most common cause', `${top[0]} ${c.gray(`(${top[1]})`)}`]);
  }
  out.push(...kv(cacheRows));
  if (k.hitSeries.length > 1) out.push(' ' + c.cyan(sparkline(k.hitSeries, 0, 1)) + c.gray('  hit ratio over the session'));

  out.push(...section('SUBSCRIPTION USAGE'));
  out.push(...usageLines(usage, rate));

  out.push(...section('OPTIMISATION SUMMARY'));
  if (!recs.length) out.push(' No significant optimisation opportunities detected.');
  else {
    out.push(` ${c.bold(String(recs.length))} potential optimisation ${recs.length === 1 ? 'opportunity' : 'opportunities'} found:`, '');
    const pc = (p: string) => (p === 'high' ? c.red(p) : p === 'medium' ? c.yellow(p) : c.gray(p));
    out.push(...table(recs.map((r) => [`· ${r.title}`, pc(r.priority)]), { indent: 1 }));
    out.push('', ` Run ${c.cyan('/optimise')} for recommendations.`);
  }

  if (a.notes.length) out.push('', ...a.notes.map((n) => c.gray(' • ' + n)));
  out.push(...footer([legend(), tagline()]));
  return out.join('\n');
}

/** OPTIMISE: every recommendation with its evidence, actions, savings, trade-offs and links. */
export function renderOptimise(a: SessionAnalytics, recs: Recommendation[]): string {
  const out = [...header('OPTIMISE'), c.gray(` ${projectName(a)} · session ${a.session.id.slice(0, 8)} · ${plural(a.session.requests, 'request')} · ${costHeadline(a)}`), ''];
  if (!recs.length) {
    out.push(' No optimisation opportunities met the evidence thresholds', ' for this session. Nice work.');
    out.push(...footer());
    return out.join('\n');
  }
  out.push(` ${c.bold(String(recs.length))} optimisation ${recs.length === 1 ? 'opportunity' : 'opportunities'} detected.`, '');
  const pc = (p: string) => (p === 'high' ? c.red(cap(p)) : p === 'medium' ? c.yellow(cap(p)) : c.gray(cap(p)));
  recs.forEach((r, i) => {
    out.push(` ${c.cyan(String(i + 1).padStart(2, '0'))}  ${c.bold(r.title.toUpperCase())}`);
    out.push(`     Priority: ${pc(r.priority)}`, '');
    out.push(...wrapText(r.detected, 52).map((l) => '     ' + l));
    if (r.evidence.length) {
      out.push('');
      for (const e of r.evidence.slice(0, 4)) out.push(...wrapText(e, 50).map((l, j) => (j === 0 ? '     ' + c.gray('· ') : '       ') + c.gray(l)));
    }
    out.push('', ...wrapText('Why it matters: ' + r.why, 52).map((l) => '     ' + c.dim(l)));
    out.push('', '     Recommended actions:');
    for (const act of r.actions) out.push(...wrapText(act, 50).map((l, j) => (j === 0 ? '     - ' : '       ') + l));
    if (r.savings) out.push('', ...wrapText('Potential savings: ' + r.savings, 52).map((l) => '     ' + c.green(l)));
    out.push('', ...wrapText('Trade-offs: ' + r.tradeoffs, 52).map((l) => '     ' + c.dim(l)));
    out.push('', `     Potential impact: ${cap(r.impact)}`, `     Confidence: ${cap(r.confidence)}`);
    if (r.links.length) out.push(...r.links.slice(0, 2).map((l) => '     ' + c.gray(`↗ ${l.label}: ${l.url}`)));
    out.push('');
  });
  out.push(c.gray(' Savings estimates overlap — do not add them together.'));
  out.push(...footer([tagline()]));
  return out.join('\n');
}

export function wrapText(s: string, width: number): string[] {
  const words = s.split(/\s+/);
  const lines: string[] = [];
  let cur = '';
  for (const w of words) {
    if (cur && (cur + ' ' + w).length > width) {
      lines.push(cur);
      cur = w;
    } else cur = cur ? cur + ' ' + w : w;
  }
  if (cur) lines.push(cur);
  return lines;
}

export interface HistoryData {
  periods: { period: string; sessions: number; requests: number; input: number; cacheRead: number; cacheWrite: number; output: number; cost: number }[];
  projects: { project: string; sessions: number; cost: number; tokens?: number }[];
  models: { model: string; requests: number; cost: number; tokens?: number }[];
  top: { session_id: string; project: string; cost_usd: number; start_ms: number; requests: number; primary_model?: string }[];
  categories: { category: string; cumulative: number; cost: number; sessions: number }[];
  recurring: { rule_id: string; title: string; sessions: number }[];
  trend: { period: string; sessions: number; avgCost: number; avgTokens: number; cacheHitRatio: number | null }[];
  ingested: number;
  skipped: number;
  periodKind: string;
}

export function renderHistory(h: HistoryData): string {
  const out = [...header('HISTORY')];
  out.push(c.gray(` Ingested ${h.ingested} changed session(s); ${h.skipped} unchanged.`));
  out.push(...section(`${h.periodKind.toUpperCase()} USAGE`, 'measured tokens · API-equivalent cost'));
  if (!h.periods.length) out.push(c.dim(' No sessions recorded yet.'));
  else {
    const maxCost = Math.max(...h.periods.map((p) => p.cost), 0.0001);
    out.push(...table([[c.dim('Period'), c.dim('Sessions'), c.dim('Tokens'), c.dim('Cost'), ''], ...h.periods.map((p) => [p.period, String(p.sessions), tok(p.input + p.cacheRead + p.cacheWrite + p.output), usd(p.cost), bar(p.cost / maxCost, 14)])], { indent: 1 }));
  }
  if (h.trend.length >= 2) {
    out.push(...section('TREND', 'descriptive, not a controlled comparison'));
    out.push(...table([[c.dim('Period'), c.dim('Sessions'), c.dim('Avg cost'), c.dim('Avg tokens'), c.dim('Cache hit')], ...h.trend.map((t) => [t.period, String(t.sessions), usd(t.avgCost), tok(t.avgTokens), pct(t.cacheHitRatio, 1)])], { indent: 1 }));
  }
  if (h.projects.length) {
    out.push(...section('BY PROJECT'));
    out.push(...table(h.projects.slice(0, 8).map((p) => [trunc(prettyProject(p.project), 34), `${p.sessions} sess`, usd(p.cost)]), { indent: 1 }));
  }
  if (h.models.length) {
    out.push(...section('BY MODEL'));
    out.push(...table(h.models.slice(0, 8).map((m) => [displayModel(m.model), `${int(m.requests)} req`, usd(m.cost)]), { indent: 1 }));
  }
  if (h.top.length) {
    out.push(...section('MOST EXPENSIVE SESSIONS'));
    out.push(...table(h.top.slice(0, 5).map((s) => [s.session_id.slice(0, 8), trunc(prettyProject(s.project), 22), dateTime(s.start_ms).slice(0, 10), usd(s.cost_usd)]), { indent: 1, leftCols: 3 }));
  }
  if (h.categories.length) {
    out.push(...section('MOST EXPENSIVE CATEGORIES', '≈ attributed'));
    const tot = h.categories.reduce((x, k) => x + k.cost, 0) || 1;
    out.push(...table(h.categories.slice(0, 6).map((k) => [categoryName(k.category), usd(k.cost), pct(k.cost / tot)]), { indent: 1 }));
  }
  if (h.recurring.length) {
    out.push(...section('RECURRING OPPORTUNITIES'));
    out.push(...table(h.recurring.slice(0, 6).map((r) => [r.title, `${r.sessions} sessions`]), { indent: 1 }));
  }
  out.push('', c.gray(' Sessions differ in task, model and length; comparisons are'), c.gray(' descriptive only.'));
  out.push(...footer());
  return out.join('\n');
}

function prettyProject(p: string): string {
  // Encoded cwd (C--Users-me-proj) → last segment.
  const parts = p.split('-').filter(Boolean);
  return parts.length ? parts[parts.length - 1] : p;
}

export function renderSessions(list: { sessionId: string; project: string; mtimeMs: number; size: number }[]): string {
  const out = [...header('SESSIONS')];
  out.push(...table([[c.dim('Session'), c.dim('Project'), c.dim('Last active'), c.dim('Size')], ...list.map((s) => [s.sessionId.slice(0, 8), trunc(prettyProject(s.project), 26), dateTime(s.mtimeMs), `${(s.size / 1e6).toFixed(1)} MB`])], { indent: 1, leftCols: 3 }));
  out.push('', c.gray(' Use --session <id> (prefix is fine) with analytics or optimise.'));
  out.push(...footer());
  return out.join('\n');
}

/**
 * Structured export: everything except per-item detail (opt-in) and raw content (never stored).
 * Exports are made to be shared, so absolute paths, the working directory and raw grouping keys
 * are left out: only redacted labels, project-relative paths and numbers remain.
 */
export function toExport(a: SessionAnalytics, recs: Recommendation[], opts: { items?: boolean; version: string; usage?: UsageSnapshot; rate?: UsageRate | null }) {
  return {
    tokenferret: opts.version,
    pricingVersion: PRICING_VERSION,
    generatedAt: new Date(a.generatedAt).toISOString(),
    quality: {
      measured: ['usage', 'cost (calculated from measured tokens)', 'context.series', 'context.current', 'cache', 'subscription (when captured)'],
      estimated: ['attribution', 'hotspots', 'repeatedReads.redundantCost', 'context.composition', 'subscription.rate'],
      unavailableWhenMissing: ['subscription usage (requires status line capture)'],
    },
    session: { ...a.session, cwd: undefined, project: projectName(a) },
    usage: a.usage,
    cost: a.cost,
    unpricedModels: a.unpricedModels,
    inherited: a.inherited,
    models: a.models,
    threads: a.threads,
    rates: a.rates,
    attribution: {
      ...a.attribution,
      categories: Object.fromEntries(Object.entries(a.attribution.categories).filter(([, s]) => s.items > 0 || s.cumulative > 0).map(([k, s]) => [k, { name: CATEGORIES[k as CategoryId].name, ...s }])),
    },
    hotspots: a.hotspots.slice(0, 25).map(({ key: _key, ...h }) => h), // keys hold raw paths
    repeatedReads: a.repeatedReads.map(({ path: _path, ...r }) => r),
    context: { ...a.context, seriesTimes: undefined },
    cache: a.cache,
    subscription: { available: !!(opts.usage?.fiveHour || opts.usage?.sevenDay), snapshot: opts.usage ?? null, rate: opts.rate ?? null },
    recommendations: recs.map(({ score, ...r }) => r),
    notes: a.notes,
    ...(opts.items ? { items: a.items.map(({ fingerprint: _f, filePath: _p, groupKey: _k, ...i }) => i) } : {}),
  };
}
