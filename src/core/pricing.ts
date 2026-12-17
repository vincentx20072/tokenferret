/**
 * Versioned pricing registry (USD per million tokens).
 *
 * Source: https://platform.claude.com/docs/en/about-claude/pricing (verified 2026-12-17).
 * Every entry carries an effective date and a source. When a model's price changes, add a new
 * entry with a later `effectiveFrom` rather than editing the old one: historical requests are
 * priced with the entry in force at the time of the request.
 */

export interface Rates {
  input: number;
  output: number;
  cacheWrite5m: number;
  cacheWrite1h: number;
  cacheRead: number;
}

export interface PriceEntry {
  /** Canonical model id prefix, e.g. 'claude-opus-5-5'. */
  id: string;
  displayName: string;
  /** ISO date (inclusive) from which these prices apply. */
  effectiveFrom: string;
  rates: Rates;
  /** Prompt-length tier: a request whose total prompt exceeds the threshold is priced entirely at these rates. */
  longContext?: { thresholdTokens: number; rates: Rates };
  /** Fast-mode base rates. Cache multipliers (1.25x / 2x / model cache-hit multiplier) apply on top. */
  fast?: { input: number; output: number; cacheReadMultiplier: number };
  /** Maximum context window supported by the API. */
  contextWindow: number;
  /** Default context window inside Claude Code when different (e.g. 200k unless the [1m] variant is chosen). */
  claudeCodeDefaultWindow?: number;
  source: string;
  verified: string | 'unverified';
}

export const PRICING_VERSION = '2026-12-17';
const SRC = 'https://platform.claude.com/docs/en/about-claude/pricing';
const V = '2026-12-17';

/** Standard Anthropic cache multipliers: 5m write 1.25x, 1h write 2x, read 0.1x (unless model differs). */
function r(input: number, output: number, cacheReadMultiplier = 0.1): Rates {
  return {
    input,
    output,
    cacheWrite5m: round(input * 1.25),
    cacheWrite1h: round(input * 2),
    cacheRead: round(input * cacheReadMultiplier),
  };
}
const round = (n: number) => Math.round(n * 1e6) / 1e6;

export const PRICING: PriceEntry[] = [
  // Claude 5 family
  { id: 'claude-fable-5-2', displayName: 'Claude Fable 5.2', effectiveFrom: '2026-01-01', rates: r(8, 40, 0.025), fast: { input: 16, output: 80, cacheReadMultiplier: 0.025 }, contextWindow: 1_000_000, source: SRC, verified: V },
  { id: 'claude-mythos-5-2', displayName: 'Claude Mythos 5.2', effectiveFrom: '2026-01-01', rates: r(8, 40, 0.025), fast: { input: 16, output: 80, cacheReadMultiplier: 0.025 }, contextWindow: 1_000_000, source: SRC, verified: V },
  { id: 'claude-fable-5-1', displayName: 'Claude Fable 5.1', effectiveFrom: '2026-01-01', rates: r(10, 50, 0.025), contextWindow: 1_000_000, source: SRC, verified: V },
  { id: 'claude-mythos-5-1', displayName: 'Claude Mythos 5.1', effectiveFrom: '2026-01-01', rates: r(10, 50, 0.025), contextWindow: 1_000_000, source: SRC, verified: V },
  { id: 'claude-fable-5', displayName: 'Claude Fable 5', effectiveFrom: '2026-01-01', rates: r(10, 50), contextWindow: 1_000_000, source: SRC, verified: V },
  { id: 'claude-mythos-5', displayName: 'Claude Mythos 5', effectiveFrom: '2026-01-01', rates: r(10, 50), contextWindow: 1_000_000, source: SRC, verified: V },
  { id: 'claude-opus-5-5', displayName: 'Claude Opus 5.5', effectiveFrom: '2026-01-01', rates: r(4, 20, 0.05), fast: { input: 8, output: 40, cacheReadMultiplier: 0.05 }, contextWindow: 1_000_000, source: SRC, verified: V },
  { id: 'claude-opus-5', displayName: 'Claude Opus 5', effectiveFrom: '2026-01-01', rates: r(5, 25), fast: { input: 10, output: 50, cacheReadMultiplier: 0.1 }, contextWindow: 1_000_000, source: SRC, verified: V },
  { id: 'claude-sonnet-5-5', displayName: 'Claude Sonnet 5.5', effectiveFrom: '2026-01-01', rates: r(2, 10, 0.05), contextWindow: 1_000_000, source: SRC, verified: V },
  { id: 'claude-sonnet-5', displayName: 'Claude Sonnet 5', effectiveFrom: '2026-01-01', rates: { input: 2, output: 10, cacheWrite5m: 2.5, cacheWrite1h: 4, cacheRead: 0.2 }, contextWindow: 1_000_000, source: SRC, verified: V },
  {
    id: 'claude-haiku-5-5', displayName: 'Claude Haiku 5.5', effectiveFrom: '2026-01-01', rates: r(0.1, 0.5),
    longContext: { thresholdTokens: 100_000, rates: r(0.5, 2.5) }, contextWindow: 1_000_000, source: SRC, verified: V,
  },
  // Claude 4 family
  { id: 'claude-opus-4-8', displayName: 'Claude Opus 4.8', effectiveFrom: '2025-01-01', rates: r(5, 25), contextWindow: 1_000_000, source: SRC, verified: V },
  { id: 'claude-opus-4-7', displayName: 'Claude Opus 4.7', effectiveFrom: '2025-01-01', rates: r(5, 25), contextWindow: 1_000_000, source: SRC, verified: V },
  { id: 'claude-opus-4-6', displayName: 'Claude Opus 4.6', effectiveFrom: '2025-01-01', rates: r(5, 25), contextWindow: 1_000_000, claudeCodeDefaultWindow: 200_000, source: SRC, verified: V },
  { id: 'claude-opus-4-5', displayName: 'Claude Opus 4.5', effectiveFrom: '2025-01-01', rates: r(5, 25), contextWindow: 200_000, source: SRC, verified: V },
  { id: 'claude-opus-4-1', displayName: 'Claude Opus 4.1', effectiveFrom: '2025-01-01', rates: r(15, 75), contextWindow: 200_000, source: SRC, verified: V },
  { id: 'claude-opus-4', displayName: 'Claude Opus 4', effectiveFrom: '2025-01-01', rates: r(15, 75), contextWindow: 200_000, source: SRC, verified: V },
  { id: 'claude-sonnet-4-6', displayName: 'Claude Sonnet 4.6', effectiveFrom: '2025-01-01', rates: r(3, 15), contextWindow: 1_000_000, claudeCodeDefaultWindow: 200_000, source: SRC, verified: V },
  {
    // Long-context (>200k, 1M beta) premium for Sonnet 4/4.5 is no longer listed (models retired);
    // rates below are the historical 2x input / 1.5x output premium.
    id: 'claude-sonnet-4-5', displayName: 'Claude Sonnet 4.5', effectiveFrom: '2025-01-01', rates: r(3, 15),
    longContext: { thresholdTokens: 200_000, rates: { input: 6, output: 22.5, cacheWrite5m: 7.5, cacheWrite1h: 12, cacheRead: 0.6 } },
    contextWindow: 200_000, source: SRC, verified: V,
  },
  {
    id: 'claude-sonnet-4', displayName: 'Claude Sonnet 4', effectiveFrom: '2025-01-01', rates: r(3, 15),
    longContext: { thresholdTokens: 200_000, rates: { input: 6, output: 22.5, cacheWrite5m: 7.5, cacheWrite1h: 12, cacheRead: 0.6 } },
    contextWindow: 200_000, source: SRC, verified: V,
  },
  { id: 'claude-haiku-4-5', displayName: 'Claude Haiku 4.5', effectiveFrom: '2025-01-01', rates: r(1, 5), contextWindow: 200_000, source: SRC, verified: V },
  // Retired models no longer on the pricing page: historical list prices, marked unverified.
  { id: 'claude-3-7-sonnet', displayName: 'Claude Sonnet 3.7', effectiveFrom: '2025-01-01', rates: r(3, 15), contextWindow: 200_000, source: 'historical list price (not on current pricing page)', verified: 'unverified' },
  { id: 'claude-3-5-sonnet', displayName: 'Claude Sonnet 3.5', effectiveFrom: '2024-01-01', rates: r(3, 15), contextWindow: 200_000, source: 'historical list price (not on current pricing page)', verified: 'unverified' },
  { id: 'claude-3-5-haiku', displayName: 'Claude Haiku 3.5', effectiveFrom: '2024-01-01', rates: r(0.8, 4), contextWindow: 200_000, source: 'historical list price (not on current pricing page)', verified: 'unverified' },
];

/** Web search server tool: $10 per 1,000 searches. */
export const WEB_SEARCH_USD_PER_REQUEST = 0.01;

/** Normalise a logged model id: strip context suffixes such as "[1m]" and trailing date stamps. */
export function normaliseModelId(model: string): string {
  return model
    .toLowerCase()
    .replace(/\[.*?\]/g, '')
    .replace(/^anthropic[./]/, '')
    .replace(/^(us|eu|apac|global)\.anthropic\./, '')
    .replace(/-v\d+(:\d+)?$/, '')
    .replace(/@\d{8}$/, '')
    .replace(/-\d{8}$/, '')
    .replace(/-latest$/, '')
    .trim();
}

/**
 * Find the price entry for a model at a point in time. Matching uses the longest id that is a
 * prefix of the normalised model id, so 'claude-opus-4-5-20251101' matches 'claude-opus-4-5'
 * and not 'claude-opus-4'.
 */
export function findPrice(model: string, at: number = Date.now()): PriceEntry | undefined {
  const id = normaliseModelId(model);
  const candidates = PRICING.filter((p) => id === p.id || id.startsWith(p.id + '-'));
  if (candidates.length === 0) return undefined;
  const longest = Math.max(...candidates.map((c) => c.id.length));
  const sameModel = candidates.filter((c) => c.id.length === longest);
  const atIso = new Date(at).toISOString().slice(0, 10);
  const effective = sameModel
    .filter((c) => c.effectiveFrom <= atIso)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom));
  return effective[0] ?? sameModel.sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom))[0];
}

export function displayModel(model: string): string {
  return findPrice(model)?.displayName ?? model;
}

/** Rates applicable to one request, after prompt-length tiers and fast mode. */
export function ratesFor(entry: PriceEntry, promptTokens: number, speed?: string): Rates {
  if (speed === 'fast' && entry.fast) {
    const f = entry.fast;
    return {
      input: f.input,
      output: f.output,
      cacheWrite5m: round(f.input * 1.25),
      cacheWrite1h: round(f.input * 2),
      cacheRead: round(f.input * f.cacheReadMultiplier),
    };
  }
  if (entry.longContext && promptTokens > entry.longContext.thresholdTokens) return entry.longContext.rates;
  return entry.rates;
}
