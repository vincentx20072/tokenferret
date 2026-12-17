import type { ApiRequest, CategoryId, Confidence, ContextItem, SessionModel, Thread, Usage } from '../types.js';
import { addUsage, cacheWrite, emptyUsage, promptTokens } from '../types.js';
import { addCost, emptyCost, requestCost, requestRates, type CostBreakdown } from './cost.js';
import { CATEGORY_IDS } from './categories.js';
import { findPrice } from './pricing.js';
import { safeLabel } from './redact.js';
import { CODE_CHARS_PER_TOKEN, PROSE_CHARS_PER_TOKEN } from './tokens.js';

/**
 * Attribution engine. See METHODOLOGY.md for the full method. In short:
 *
 *  1. Each thread (main conversation, each subagent) is replayed in order.
 *  2. Content items observed between two requests are "introduced" into the next request.
 *     Their heuristic token estimates are calibrated against the measured growth of the prompt
 *     (Δ prompt tokens between consecutive requests), so the interval total is authoritative and
 *     only the split between items in the interval is estimated.
 *  3. The hidden prefix (system prompt + tool definitions) is measured as the first request's
 *     prompt minus its visible items, and split using the logged prompt snapshot when present.
 *  4. For every request, the reconstructed prompt is laid out in order and mapped onto the
 *     request's measured cache ranges (cache read prefix → cache write → uncached tail), giving
 *     each item an exact share of that request's token counts and input cost. Whatever cannot be
 *     explained is assigned to "unattributed" — never spread across known categories.
 *  5. Compaction removes all prior items from the thread's context.
 */

export const CALIBRATION_MIN = 0.5;
export const CALIBRATION_MAX = 2.0;

export interface CategoryStats {
  introduced: number;
  current: number;
  cumulative: number;
  cacheRead: number;
  cacheWrite: number;
  uncached: number;
  cost: number;
  items: number;
}

const emptyStats = (): CategoryStats => ({ introduced: 0, current: 0, cumulative: 0, cacheRead: 0, cacheWrite: 0, uncached: 0, cost: 0, items: 0 });

export interface ItemImpact {
  id: number;
  thread: string;
  category: CategoryId;
  label: string;
  tool?: string;
  groupKey: string;
  filePath?: string;
  tokens: number;
  calibrated: boolean;
  introducedAt: number;
  timestamp: number;
  inclusions: number;
  cumulative: number;
  cacheRead: number;
  cacheWrite: number;
  uncached: number;
  cost: number;
  removedBy?: 'compaction';
  fingerprint?: string;
  range?: string;
}

export interface InheritedSummary {
  sessionId: string;
  requests: number;
  usage: Usage;
  cost: number;
}

export interface Hotspot {
  key: string;
  name: string;
  tool?: string;
  category: CategoryId;
  occurrences: number;
  originalTokens: number;
  cumulativeTokens: number;
  shareOfInput: number;
  cost: number;
  amplification: number;
  avgLifetime: number;
  largestSingle: number;
  confidence: Confidence;
}

export interface RepeatedRead {
  path: string;
  label: string;
  reads: number;
  unchangedReads: number;
  afterCompactionReads: number;
  changedReads: number;
  redundantTokens: number;
  redundantCumulative: number;
  redundantCost: number;
}

export interface CacheEvent {
  requestIndex: number;
  timestamp: number;
  thread: string;
  rebuiltTokens: number;
  likelyCause: string;
  evidence: 'strong' | 'weak';
}

export interface CacheStats {
  read: number;
  write5m: number;
  write1h: number;
  uncached: number;
  hitRatio: number | null;
  actualInputCost: number;
  noCacheInputCost: number;
  savings: number;
  rebuilds: CacheEvent[];
  hitSeries: number[];
  firstHalfUncachedShare: number | null;
  secondHalfUncachedShare: number | null;
}

export interface CompactionStat {
  timestamp: number;
  thread: string;
  trigger?: string;
  preTokens?: number;
  postTokens?: number;
}

export interface ContextStats {
  windowSize: number;
  windowSource: string;
  current: number;
  peak: number;
  peakAt: number;
  series: number[];
  seriesTimes: number[];
  compactions: CompactionStat[];
  growthPerRequest: number | null;
  shrinkEvents: number;
  composition: Partial<Record<CategoryId, number>>;
}

export interface ThreadSummary {
  id: string;
  label: string;
  isSubagent: boolean;
  requests: number;
  usage: Usage;
  cost: number;
  models: string[];
  promptTokens: number;
}

export interface ModelSummary {
  model: string;
  displayName: string;
  requests: number;
  usage: Usage;
  cost: number;
  priced: boolean;
}

export interface SessionAnalytics {
  generatedAt: number;
  session: {
    id: string;
    agent: string;
    project: string;
    cwd?: string;
    gitBranch?: string;
    versions: string[];
    start: number;
    end: number;
    durationMs: number;
    activeMs: number;
    requests: number;
    mainRequests: number;
    userPrompts: number;
    toolCalls: number;
    toolCallsByName: Record<string, number>;
    subagentCalls: number;
    subagentRequests: number;
    compactions: number;
    modelSwitches: number;
    malformedLines: number;
    duplicateLines: number;
    apiErrors: number;
  };
  usage: Usage;
  cost: CostBreakdown;
  unpricedModels: string[];
  /** Responses copied from other sessions (forks), billed there and left out of every total above. */
  inherited: InheritedSummary[];
  models: ModelSummary[];
  threads: ThreadSummary[];
  rates: { tokensPerMinute: number | null; costPerMinute: number | null; costPerPrompt: number | null };
  attribution: {
    categories: Record<CategoryId, CategoryStats>;
    outputCost: number;
    totalPrompt: number;
    calibratedShare: number;
    baselineSource: 'snapshot' | 'inferred';
    baseline: { label: string; tokens: number }[];
  };
  items: ItemImpact[];
  hotspots: Hotspot[];
  repeatedReads: RepeatedRead[];
  context: ContextStats;
  cache: CacheStats;
  notes: string[];
}

function toImpact(item: ContextItem, tokens: number, calibrated: boolean, introducedAt: number): ItemImpact {
  return {
    id: item.id,
    thread: item.thread,
    category: item.category,
    label: item.label,
    tool: item.tool,
    groupKey: String(item.meta?.groupKey ?? `${item.category}:${item.label}`),
    filePath: item.filePath,
    tokens: Math.max(0, Math.round(tokens)),
    calibrated,
    introducedAt,
    timestamp: item.timestamp,
    inclusions: 0,
    cumulative: 0,
    cacheRead: 0,
    cacheWrite: 0,
    uncached: 0,
    cost: 0,
    fingerprint: item.fingerprint,
    range: item.range,
  };
}

let syntheticId = -1;
function synthetic(thread: string, category: CategoryId, label: string, tokens: number, at: number, ts: number): ItemImpact {
  return toImpact({ id: syntheticId--, thread, category, label, chars: 0, estTokens: tokens, timestamp: ts }, tokens, false, at);
}

const overlap = (a: number, b: number, lo: number, hi: number) => Math.max(0, Math.min(b, hi) - Math.max(a, lo));

interface ThreadResult {
  items: ItemImpact[];
  baseline: ItemImpact[];
  series: number[];
  seriesTimes: number[];
  compactions: CompactionStat[];
  shrinkEvents: number;
  composition: Partial<Record<CategoryId, number>>;
  rebuilds: CacheEvent[];
  baselineSource: 'snapshot' | 'inferred';
}

function analyseThread(thread: Thread): ThreadResult {
  const items: ItemImpact[] = [];
  let baseline: ItemImpact[] = [];
  let context: ItemImpact[] = [];
  let pending: ContextItem[] = [];
  const series: number[] = [];
  const seriesTimes: number[] = [];
  const compactions: CompactionStat[] = [];
  const rebuilds: CacheEvent[] = [];
  let shrinkEvents = 0;
  let shrankThisInterval = false; // set by calibrate; counted once per request interval
  let prev: ApiRequest | undefined;
  let prevP = 0;
  let j = 0;
  let compacted = false;
  let userTurn = false;
  let lastComposition: Partial<Record<CategoryId, number>> = {};
  let baselineSource: 'snapshot' | 'inferred' = 'inferred';

  // The live context in prompt order, with prefix sums of its tokens, so the item at any prompt
  // position can be found by binary search. In each request every context item that lies wholly in
  // one cache range (read, written or uncached) gains the same amount per token as its neighbours,
  // so those gains are recorded as range additions on difference arrays and settled into the items
  // once, when the context is cleared by a compaction or the thread ends. Only the (at most two)
  // items straddling a range boundary are updated one by one. A request costs O(log n) instead of
  // O(n), which keeps long uncompacted threads linear rather than quadratic.
  let prefix: number[] = [0];
  const FIELDS = ['inclusions', 'cumulative', 'cacheRead', 'cacheWrite', 'uncached', 'cost'] as const;
  type Field = (typeof FIELDS)[number];
  let gains: Record<Field, number[]> = { inclusions: [0], cumulative: [0], cacheRead: [0], cacheWrite: [0], uncached: [0], cost: [0] };
  let byCategory = new Map<CategoryId, number>();
  const gain = (from: number, to: number, field: Field, perToken: number) => {
    if (from >= to || perToken === 0) return;
    gains[field][from] += perToken;
    gains[field][to] -= perToken;
  };
  /** Fold the recorded range gains into the context items, then start an empty context. */
  const settleContext = () => {
    const run: Record<Field, number> = { inclusions: 0, cumulative: 0, cacheRead: 0, cacheWrite: 0, uncached: 0, cost: 0 };
    context.forEach((it, i) => {
      for (const field of FIELDS) run[field] += gains[field][i];
      if (it.tokens <= 0) return; // a zero-size item is never part of a prompt
      it.inclusions += run.inclusions;
      it.cumulative += it.tokens * run.cumulative;
      it.cacheRead += it.tokens * run.cacheRead;
      it.cacheWrite += it.tokens * run.cacheWrite;
      it.uncached += it.tokens * run.uncached;
      it.cost += it.tokens * run.cost;
    });
    context = [];
    prefix = [0];
    gains = { inclusions: [0], cumulative: [0], cacheRead: [0], cacheWrite: [0], uncached: [0], cost: [0] };
    byCategory = new Map();
  };

  const calibrate = (list: ContextItem[], budget: number, at: number, allowCalibration: boolean): ItemImpact[] => {
    const est = list.reduce((n, i) => n + i.estTokens, 0);
    const out: ItemImpact[] = [];
    if (list.length === 0) {
      if (budget > 0) out.push(synthetic(thread.id, 'unattributed', 'unlogged context growth', budget, at, prev?.timestamp ?? 0));
      return out;
    }
    const s = est > 0 ? budget / est : 0;
    if (allowCalibration && s >= CALIBRATION_MIN && s <= CALIBRATION_MAX) {
      for (const i of list) out.push(toImpact(i, i.estTokens * s, true, at));
    } else {
      for (const i of list) out.push(toImpact(i, i.estTokens, false, at));
      if (allowCalibration && budget > est) out.push(synthetic(thread.id, 'unattributed', 'unexplained context growth', budget - est, at, list[0].timestamp));
      if (budget < est) shrankThisInterval = true;
    }
    return out;
  };

  for (const ev of thread.timeline) {
    if (ev.type === 'item') {
      pending.push(ev.item);
      continue;
    }
    if (ev.type === 'user-turn') {
      userTurn = true;
      continue;
    }
    if (ev.type === 'compaction') {
      for (const c of context) c.removedBy = 'compaction';
      settleContext();
      compacted = true;
      compactions.push({ timestamp: ev.timestamp, thread: thread.id, trigger: ev.trigger, preTokens: ev.preTokens });
      continue;
    }
    if (ev.type !== 'request') continue;

    const req = ev.request;
    const P = promptTokens(req.usage);
    if (P <= 0) continue;
    let introduced: ItemImpact[];

    if (j === 0) {
      const visibleEst = pending.reduce((n, i) => n + i.estTokens, 0);
      const snap = thread.promptSnapshot;
      const parts: { label: string; est: number }[] = [];
      if (snap) {
        parts.push({ label: 'System prompt', est: snap.systemChars / PROSE_CHARS_PER_TOKEN });
        parts.push({ label: 'Built-in tool definitions', est: snap.builtinToolChars / CODE_CHARS_PER_TOKEN });
        if (snap.mcpToolChars > 0) parts.push({ label: `MCP tool definitions (${snap.mcpTools} tools)`, est: snap.mcpToolChars / CODE_CHARS_PER_TOKEN });
      }
      const snapEst = parts.reduce((n, p) => n + p.est, 0);
      const s = snapEst + visibleEst > 0 ? P / (snapEst + visibleEst) : 0;
      if (snap && s >= CALIBRATION_MIN && s <= CALIBRATION_MAX) {
        baselineSource = 'snapshot';
        baseline = parts.map((p) => synthetic(thread.id, 'system', p.label, p.est * s, 0, req.timestamp));
        introduced = pending.map((i) => toImpact(i, i.estTokens * s, true, 0));
      } else {
        const hidden = P - visibleEst;
        if (hidden >= 0) {
          baseline = [synthetic(thread.id, 'system', 'System prompt & tool definitions', hidden, 0, req.timestamp)];
          introduced = pending.map((i) => toImpact(i, i.estTokens, false, 0));
        } else {
          baseline = [];
          const f = P / visibleEst;
          introduced = pending.map((i) => toImpact(i, i.estTokens * f, false, 0));
        }
      }
      for (const b of baseline) b.calibrated = baselineSource === 'snapshot';
    } else if (compacted) {
      const baseTokens = baseline.reduce((n, b) => n + b.tokens, 0);
      shrankThisInterval = false;
      introduced = calibrate(pending, P - baseTokens, j, true);
      if (shrankThisInterval) shrinkEvents++;
    } else {
      const D = P - prevP;
      const modelChanged = prev && prev.model !== req.model;
      let budget = D;
      introduced = [];
      // Attribute excess growth first to retained thinking from the previous response (bounded by
      // the provider-reported thinking tokens), since thinking text is not logged verbatim.
      const visibleEst = pending.reduce((n, i) => n + i.estTokens, 0);
      if (prev?.hadThinking && prev.thinkingTokens && !userTurn && D > visibleEst) {
        const t = Math.min(D - visibleEst, prev.thinkingTokens);
        if (t > 0) {
          introduced.push(synthetic(thread.id, 'assistant.thinking', 'retained thinking', t, j, prev.timestamp));
          budget -= t;
        }
      }
      shrankThisInterval = false;
      introduced.push(...calibrate(pending, budget, j, !modelChanged));
      if (D < 0 || shrankThisInterval) shrinkEvents++;
    }

    for (const it of introduced) {
      items.push(it);
      context.push(it);
      prefix.push(prefix[prefix.length - 1] + it.tokens);
      for (const field of FIELDS) gains[field].push(0);
      byCategory.set(it.category, (byCategory.get(it.category) ?? 0) + it.tokens);
    }
    pending = [];

    // Positional mapping of the reconstructed prompt (baseline, context, residual) onto the measured
    // cache ranges: [0, R) read from cache, [R, R + W) written to it, the rest uncached.
    const n = context.length;
    const baseTotal = baseline.reduce((t, b) => t + b.tokens, 0);
    const ctxTotal = prefix[n];
    let fBase = 1;
    let fCtx = 1;
    let residual = 0;
    if (baseTotal + ctxTotal > P) {
      if (P > baseTotal && ctxTotal > 0) fCtx = (P - baseTotal) / ctxTotal;
      else {
        fBase = baseTotal > 0 ? Math.min(1, P / baseTotal) : 1;
        fCtx = 0;
      }
    } else {
      residual = P - baseTotal - ctxTotal;
    }
    const residualSeg = residual > 0 ? synthetic(thread.id, 'unattributed', 'unexplained prompt content', residual, j, req.timestamp) : undefined;

    const R = req.usage.cacheRead;
    const W = cacheWrite(req.usage);
    const rates = requestRates(req);
    const pr = rates?.cacheRead ?? 0;
    const pw = rates && W > 0 ? (req.usage.cacheWrite5m * rates.cacheWrite5m + req.usage.cacheWrite1h * rates.cacheWrite1h) / W : 0;
    const pi = rates?.input ?? 0;
    const composition: Partial<Record<CategoryId, number>> = {};
    // A request copied from another session shapes the context but was billed there: attribute none of it.
    const own = !req.inheritedFrom;
    /** Cache read, write and uncached shares of the span [a, b), added to `it`. */
    const split = (it: ItemImpact, a: number, b: number) => {
      const read = overlap(a, b, 0, R);
      const write = overlap(a, b, R, R + W);
      const unc = b - a - read - write;
      it.cacheRead += read;
      it.cacheWrite += write;
      it.uncached += unc;
      it.cost += (read * pr + write * pw + unc * pi) / 1_000_000;
    };
    /** A segment placed on its own (baseline parts, the residual). */
    const place = (it: ItemImpact, a: number, size: number) => {
      if (own) {
        it.inclusions++;
        it.cumulative += size;
        split(it, a, a + size);
      }
      composition[it.category] = (composition[it.category] ?? 0) + size;
    };
    let pos = 0;
    for (const b of baseline) {
      const size = b.tokens * fBase;
      if (size <= 0) continue;
      place(b, pos, size);
      pos += size;
    }
    if (fCtx > 0 && ctxTotal > 0 && !own) pos += fCtx * ctxTotal;
    else if (fCtx > 0 && ctxTotal > 0) {
      const B = pos;
      const startOf = (i: number) => B + fCtx * prefix[i];
      const endOf = (i: number) => B + fCtx * prefix[i + 1];
      /** The first context item that ends after prompt position x (n if none). */
      const firstEndingAfter = (x: number) => {
        let lo = 0;
        let hi = n;
        while (lo < hi) {
          const mid = (lo + hi) >> 1;
          if (endOf(mid) > x) hi = mid;
          else lo = mid + 1;
        }
        return lo;
      };
      const i1 = firstEndingAfter(R); // items before i1 are wholly read
      const i2 = firstEndingAfter(R + W); // items between i1 and i2 wholly written, after i2 wholly uncached
      gain(0, n, 'inclusions', 1);
      gain(0, n, 'cumulative', fCtx);
      gain(0, i1, 'cacheRead', fCtx);
      gain(0, i1, 'cost', (fCtx * pr) / 1_000_000);
      gain(i1 + 1, i2, 'cacheWrite', fCtx);
      gain(i1 + 1, i2, 'cost', (fCtx * pw) / 1_000_000);
      gain(i2 + 1, n, 'uncached', fCtx);
      gain(i2 + 1, n, 'cost', (fCtx * pi) / 1_000_000);
      if (i1 < n && context[i1].tokens > 0) split(context[i1], startOf(i1), endOf(i1));
      if (i2 < n && i2 !== i1 && context[i2].tokens > 0) split(context[i2], startOf(i2), endOf(i2));
      pos = B + fCtx * ctxTotal;
    }
    if (fCtx > 0 && ctxTotal > 0) {
      for (const [category, tokens] of byCategory) {
        if (tokens > 0) composition[category] = (composition[category] ?? 0) + tokens * fCtx;
      }
    }
    if (residualSeg && residualSeg.tokens > 0) place(residualSeg, pos, residualSeg.tokens);
    if (residualSeg) items.push(residualSeg);
    lastComposition = composition;

    // Cache rebuild detection: a large share of the prompt re-written after the first request.
    if (own && j > 0 && W > 20_000 && W > 0.5 * P) {
      const gapMin = prev ? (req.timestamp - prev.timestamp) / 60_000 : 0;
      const ttl = req.usage.cacheWrite1h > req.usage.cacheWrite5m ? 60 : 5;
      let cause = 'unknown — possibly a change to system prompt, tools or instructions';
      let evidence: 'strong' | 'weak' = 'weak';
      if (compacted) { cause = 'context compaction'; evidence = 'strong'; }
      else if (prev && prev.model !== req.model) { cause = `model switch (${prev.model} → ${req.model})`; evidence = 'strong'; }
      else if (gapMin > ttl) { cause = `cache expiry after ${Math.round(gapMin)} min idle (TTL ${ttl} min)`; evidence = 'strong'; }
      rebuilds.push({ requestIndex: j, timestamp: req.timestamp, thread: thread.id, rebuiltTokens: W, likelyCause: cause, evidence });
    }

    series.push(P + req.usage.output);
    seriesTimes.push(req.timestamp);
    prev = req;
    prevP = P;
    compacted = false;
    userTurn = false;
    j++;
  }
  settleContext();
  // Items still pending after the last request (e.g. the final response) are introduced but never sent.
  for (const i of pending) items.push(toImpact(i, i.estTokens, false, j));
  return { items, baseline, series, seriesTimes, compactions, shrinkEvents, composition: lastComposition, rebuilds, baselineSource };
}

function confidenceOf(calibratedShare: number): Confidence {
  return calibratedShare >= 0.8 ? 'high' : calibratedShare >= 0.4 ? 'medium' : 'low';
}

export function analyseSession(model: SessionModel, opts: { contextWindowHint?: number } = {}): SessionAnalytics {
  const notes: string[] = [];
  // Responses copied from another session (a fork) were billed there: report them apart.
  const requests = model.requests.filter((r) => !r.inheritedFrom);
  const inheritedBy = new Map<string, InheritedSummary>();
  for (const r of model.requests) {
    if (!r.inheritedFrom) continue;
    const x = inheritedBy.get(r.inheritedFrom) ?? { sessionId: r.inheritedFrom, requests: 0, usage: emptyUsage(), cost: 0 };
    x.requests++;
    addUsage(x.usage, r.usage);
    x.cost += requestCost(r).total;
    inheritedBy.set(r.inheritedFrom, x);
  }
  if (model.skippedFiles) notes.push(`${model.skippedFiles} subagent ${model.skippedFiles === 1 ? 'file' : 'files'} could not be read and ${model.skippedFiles === 1 ? 'was' : 'were'} skipped.`);
  if (model.implausibleUsage) notes.push(`${model.implausibleUsage} implausible usage ${model.implausibleUsage === 1 ? 'value was' : 'values were'} ignored (negative, fractional or over a billion tokens).`);
  const usage = emptyUsage();
  const cost = emptyCost();
  const unpriced = new Set<string>();
  const byModel = new Map<string, ModelSummary>();
  for (const r of requests) {
    addUsage(usage, r.usage);
    const c = requestCost(r);
    addCost(cost, c);
    if (!c.priced) unpriced.add(r.model);
    const m = byModel.get(r.model) ?? { model: r.model, displayName: findPrice(r.model)?.displayName ?? r.model, requests: 0, usage: emptyUsage(), cost: 0, priced: c.priced };
    m.requests++;
    addUsage(m.usage, r.usage);
    m.cost += c.total;
    byModel.set(r.model, m);
  }

  const categories = Object.fromEntries(CATEGORY_IDS.map((id) => [id, emptyStats()])) as Record<CategoryId, CategoryStats>;
  const allItems: ItemImpact[] = [];
  const threadSummaries: ThreadSummary[] = [];
  const compactions: CompactionStat[] = [];
  const rebuilds: CacheEvent[] = [];
  let main: ThreadResult | undefined;
  let baselineSource: 'snapshot' | 'inferred' = 'inferred';
  let shrinkEvents = 0;

  for (const thread of model.threads) {
    const res = analyseThread(thread);
    if (thread.id === 'main') {
      main = res;
      baselineSource = res.baselineSource;
    }
    shrinkEvents += res.shrinkEvents;
    compactions.push(...res.compactions);
    rebuilds.push(...res.rebuilds);
    for (const it of [...res.baseline, ...res.items]) {
      allItems.push(it);
      const s = categories[it.category];
      s.introduced += it.tokens;
      s.cumulative += it.cumulative;
      s.cacheRead += it.cacheRead;
      s.cacheWrite += it.cacheWrite;
      s.uncached += it.uncached;
      s.cost += it.cost;
      s.items++;
    }
    const reqs = requests.filter((r) => r.thread === thread.id);
    const tu = emptyUsage();
    let tc = 0;
    for (const r of reqs) {
      addUsage(tu, r.usage);
      tc += requestCost(r).total;
    }
    threadSummaries.push({
      id: thread.id,
      label: thread.id === 'main' ? 'Main conversation' : `${safeLabel(thread.agentType ?? 'subagent', 40)}${thread.description ? ': ' + thread.description : ''}`,
      isSubagent: thread.isSubagent,
      requests: reqs.length,
      usage: tu,
      cost: tc,
      models: [...new Set(reqs.map((r) => r.model))],
      promptTokens: promptTokens(tu),
    });
  }
  if (main) for (const [k, v] of Object.entries(main.composition)) categories[k as CategoryId].current = v ?? 0;

  // Output generation cost is not part of input attribution.
  let outputCost = 0;
  for (const r of requests) outputCost += requestCost(r).output;

  const totalPrompt = promptTokens(usage);
  const nonBaseline = allItems.filter((i) => i.category !== 'system' && i.category !== 'unattributed');
  const introducedNonBase = nonBaseline.reduce((n, i) => n + i.tokens, 0);
  const calibratedShare = introducedNonBase > 0 ? nonBaseline.filter((i) => i.calibrated).reduce((n, i) => n + i.tokens, 0) / introducedNonBase : 0;

  // Main-thread request list for model switches and cache halves.
  const mainReqs = requests.filter((r) => r.thread === 'main');
  let modelSwitches = 0;
  for (let i = 1; i < mainReqs.length; i++) if (mainReqs[i].model !== mainReqs[i - 1].model) modelSwitches++;

  // Context window.
  const peak = main ? Math.max(0, ...main.series) : 0;
  const peakIdx = main ? main.series.indexOf(peak) : -1;
  const primaryModel = [...byModel.values()].filter((m) => mainReqs.some((r) => r.model === m.model)).sort((a, b) => b.requests - a.requests)[0]?.model ?? mainReqs[0]?.model ?? '';
  const entry = findPrice(primaryModel);
  let windowSize = entry?.claudeCodeDefaultWindow ?? entry?.contextWindow ?? 200_000;
  let windowSource = entry ? `${entry.displayName} default in Claude Code` : 'assumed default';
  if (opts.contextWindowHint) {
    windowSize = opts.contextWindowHint;
    windowSource = 'reported by Claude Code status line';
  } else if (peak > windowSize) {
    windowSize = entry?.contextWindow && entry.contextWindow > peak ? entry.contextWindow : 1_000_000;
    windowSource = 'inferred from observed prompt size';
  }
  const series = main?.series ?? [];
  const current = series.length ? series[series.length - 1] : 0;
  let growth: number | null = null;
  if (series.length >= 4) {
    // Average growth per request since the last compaction (or session start).
    const lastCompactTs = compactions.filter((c) => c.thread === 'main').map((c) => c.timestamp).pop() ?? 0;
    const idx = main!.seriesTimes.findIndex((t) => t >= lastCompactTs);
    const seg = series.slice(Math.max(0, idx));
    if (seg.length >= 2) growth = (seg[seg.length - 1] - seg[0]) / (seg.length - 1);
  }
  // Post-compaction size: the first main request after each boundary.
  for (const c of compactions) {
    if (c.thread !== 'main' || !main) continue;
    const k = main.seriesTimes.findIndex((t) => t >= c.timestamp);
    if (k >= 0) c.postTokens = main.series[k];
  }

  // Cache analytics (all threads).
  const write5m = usage.cacheWrite5m;
  const write1h = usage.cacheWrite1h;
  const hitRatio = totalPrompt > 0 ? usage.cacheRead / totalPrompt : null;
  const actualInputCost = cost.input + cost.cacheRead + cost.cacheWrite;
  const noCacheInputCost = cost.noCacheTotal - cost.output - cost.serverTools;
  const hitSeries = bucket(mainReqs.map((r) => (promptTokens(r.usage) ? r.usage.cacheRead / promptTokens(r.usage) : 0)), 40);
  const half = Math.floor(mainReqs.length / 2);
  const uncShare = (rs: ApiRequest[]) => {
    const p = rs.reduce((n, r) => n + promptTokens(r.usage), 0);
    return p > 0 ? rs.reduce((n, r) => n + r.usage.input + cacheWrite(r.usage), 0) / p : null;
  };

  // Hotspots: group by operation.
  const groups = new Map<string, ItemImpact[]>();
  for (const it of allItems) {
    if (it.category === 'user' || it.category === 'assistant.text' || it.category === 'assistant.thinking' || it.category === 'unattributed' || it.category === 'compaction') continue;
    const key = it.category === 'system' ? `system:${it.label.replace(/\s*\(\d+ tools\)/, '')}` : it.groupKey;
    const list = groups.get(key) ?? [];
    list.push(it);
    groups.set(key, list);
  }
  const hotspots: Hotspot[] = [...groups.entries()].map(([key, list]) => {
    const original = list.reduce((n, i) => n + i.tokens, 0);
    const cum = list.reduce((n, i) => n + i.cumulative, 0);
    const calib = original > 0 ? list.filter((i) => i.calibrated).reduce((n, i) => n + i.tokens, 0) / original : 0;
    const biggest = list.reduce((a, b) => (b.tokens > a.tokens ? b : a));
    const isSubagentOnly = list.every((i) => i.thread !== 'main');
    return {
      key,
      name: groupName(key, biggest) + (isSubagentOnly ? ' (in subagents)' : ''),
      tool: biggest.tool,
      category: biggest.category,
      occurrences: list.length,
      originalTokens: original,
      cumulativeTokens: cum,
      shareOfInput: totalPrompt > 0 ? cum / totalPrompt : 0,
      cost: list.reduce((n, i) => n + i.cost, 0),
      amplification: original > 0 ? cum / original : 0,
      avgLifetime: list.reduce((n, i) => n + i.inclusions, 0) / list.length,
      largestSingle: biggest.tokens,
      confidence: confidenceOf(calib),
    };
  });
  // Compare at nano-dollar and whole-token precision, then by key, so equal hotspots keep one order
  // whatever the floating-point summation order.
  hotspots.sort(
    (a, b) =>
      Math.round(b.cost * 1e9) - Math.round(a.cost * 1e9) ||
      Math.round(b.cumulativeTokens) - Math.round(a.cumulativeTokens) ||
      (a.key < b.key ? -1 : a.key > b.key ? 1 : 0),
  );

  const repeatedReads = detectRepeatedReads(model, allItems);

  const sessionMs = Math.max(0, model.endTime - model.startTime);
  const activeMs = activeTime(requests.map((r) => r.timestamp).concat(allItems.map((i) => i.timestamp)).filter((t) => t > 0));
  const activeMin = activeMs / 60_000;
  if (shrinkEvents > 0) notes.push(`${shrinkEvents} interval(s) where the prompt shrank or grew less than observed content (e.g. thinking or tool-result clearing); estimates were used there.`);
  if (baselineSource === 'inferred') notes.push('System prompt & tool definitions inferred from the first request (no prompt snapshot logged).');

  return {
    generatedAt: Date.now(),
    session: {
      id: model.sessionId,
      agent: model.agent,
      project: model.project,
      cwd: model.cwd,
      gitBranch: model.gitBranch,
      versions: model.versions,
      start: model.startTime,
      end: model.endTime,
      durationMs: sessionMs,
      activeMs,
      requests: requests.length,
      mainRequests: mainReqs.length,
      userPrompts: model.userPrompts,
      toolCalls: model.toolCalls,
      toolCallsByName: model.toolCallsByName,
      subagentCalls: model.subagentCalls,
      subagentRequests: requests.length - mainReqs.length,
      compactions: model.compactions,
      modelSwitches,
      malformedLines: model.malformedLines,
      duplicateLines: model.duplicateLines,
      apiErrors: model.apiErrors,
    },
    usage,
    cost,
    unpricedModels: [...unpriced],
    inherited: [...inheritedBy.values()],
    models: [...byModel.values()].sort((a, b) => b.cost - a.cost),
    threads: threadSummaries,
    rates: {
      tokensPerMinute: activeMin >= 1 ? (totalPrompt + usage.output) / activeMin : null,
      costPerMinute: activeMin >= 1 ? cost.total / activeMin : null,
      costPerPrompt: model.userPrompts > 0 ? cost.total / model.userPrompts : null,
    },
    attribution: {
      categories,
      outputCost,
      totalPrompt,
      calibratedShare,
      baselineSource,
      baseline: (main?.baseline ?? []).map((b) => ({ label: b.label, tokens: b.tokens })),
    },
    items: allItems,
    hotspots,
    repeatedReads,
    context: {
      windowSize,
      windowSource,
      current,
      peak,
      peakAt: peakIdx >= 0 && main ? main.seriesTimes[peakIdx] : 0,
      series: bucket(series, 60, 'max'),
      seriesTimes: main?.seriesTimes ?? [],
      compactions,
      growthPerRequest: growth,
      shrinkEvents,
      composition: main?.composition ?? {},
    },
    cache: {
      read: usage.cacheRead,
      write5m,
      write1h,
      uncached: usage.input,
      hitRatio,
      actualInputCost,
      noCacheInputCost,
      savings: noCacheInputCost - actualInputCost,
      rebuilds,
      hitSeries,
      firstHalfUncachedShare: half >= 5 ? uncShare(mainReqs.slice(0, half)) : null,
      secondHalfUncachedShare: half >= 5 ? uncShare(mainReqs.slice(half)) : null,
    },
    notes,
  };
}

function groupName(key: string, sample: ItemImpact): string {
  if (key.startsWith('system:')) return key.slice(7);
  const [kind, ...rest] = key.split(':');
  const tail = rest.join(':');
  if (kind === 'Bash' || kind === 'PowerShell') return tail || sample.label;
  if (kind === 'Read') return sample.label;
  if (kind === 'Agent') return `subagent ${tail}`;
  if (kind === 'WebFetch') return `WebFetch ${tail}`;
  return sample.label || key;
}

/** Repeated reads of the same file+range. Content fingerprints decide whether it changed. */
export function detectRepeatedReads(model: SessionModel, items: ItemImpact[]): RepeatedRead[] {
  const compactTimes = new Map<string, number[]>();
  for (const t of model.threads) {
    compactTimes.set(t.id, t.timeline.filter((e) => e.type === 'compaction').map((e) => (e as { timestamp: number }).timestamp));
  }
  const epoch = (thread: string, ts: number) => (compactTimes.get(thread) ?? []).filter((c) => c <= ts).length;
  const byFile = new Map<string, RepeatedRead>();
  const last = new Map<string, { fp?: string; epoch: number }>();
  const reads = items.filter((i) => i.tool === 'Read' && i.filePath).sort((a, b) => a.timestamp - b.timestamp || a.id - b.id);
  for (const it of reads) {
    const fileKey = `${it.thread}|${it.filePath!.toLowerCase()}`;
    const rangeKey = `${fileKey}|${it.range ?? 'full'}`;
    const rr = byFile.get(fileKey) ?? { path: it.filePath!, label: it.label, reads: 0, unchangedReads: 0, afterCompactionReads: 0, changedReads: 0, redundantTokens: 0, redundantCumulative: 0, redundantCost: 0 };
    rr.reads++;
    const e = epoch(it.thread, it.timestamp);
    const prev = last.get(rangeKey);
    if (prev) {
      if (prev.epoch !== e) rr.afterCompactionReads++;
      else if (prev.fp && prev.fp === it.fingerprint) {
        rr.unchangedReads++;
        rr.redundantTokens += it.tokens;
        rr.redundantCumulative += it.cumulative;
        rr.redundantCost += it.cost;
      } else rr.changedReads++;
    }
    last.set(rangeKey, { fp: it.fingerprint, epoch: e });
    byFile.set(fileKey, rr);
  }
  // Merge threads for display: same path across threads summed.
  const merged = new Map<string, RepeatedRead>();
  for (const rr of byFile.values()) {
    const k = rr.path.toLowerCase();
    const m = merged.get(k);
    if (!m) merged.set(k, { ...rr });
    else {
      m.reads += rr.reads;
      m.unchangedReads += rr.unchangedReads;
      m.afterCompactionReads += rr.afterCompactionReads;
      m.changedReads += rr.changedReads;
      m.redundantTokens += rr.redundantTokens;
      m.redundantCumulative += rr.redundantCumulative;
      m.redundantCost += rr.redundantCost;
    }
  }
  return [...merged.values()].filter((r) => r.reads > 1).sort((a, b) => b.redundantCost - a.redundantCost || b.reads - a.reads);
}

/** Active time: sum of gaps between consecutive events, each capped at 5 minutes. */
export function activeTime(times: number[]): number {
  const t = [...times].sort((a, b) => a - b);
  let total = 0;
  for (let i = 1; i < t.length; i++) total += Math.min(t[i] - t[i - 1], 5 * 60_000);
  return total;
}

/** Downsample a series to at most n points. */
export function bucket(values: number[], n: number, mode: 'mean' | 'max' = 'mean'): number[] {
  if (values.length <= n) return values.slice();
  const out: number[] = [];
  const size = values.length / n;
  for (let i = 0; i < n; i++) {
    const s = values.slice(Math.floor(i * size), Math.max(Math.floor((i + 1) * size), Math.floor(i * size) + 1));
    out.push(mode === 'max' ? Math.max(...s) : s.reduce((a, b) => a + b, 0) / s.length);
  }
  return out;
}
