import { describe, it, expect } from 'vitest';
import { findPrice, normaliseModelId, ratesFor, PRICING } from '../src/core/pricing.js';
import { requestCost, requestRates, usageCost } from '../src/core/cost.js';
import { emptyUsage, type ApiRequest, type Usage } from '../src/types.js';

const T = Date.parse('2026-06-01T00:00:00.000Z');
const M = 1_000_000;

const req = (model: string, usage: Partial<Usage>, extra: Partial<ApiRequest> = {}) => ({
  model,
  timestamp: T,
  usage: { ...emptyUsage(), ...usage },
  speed: undefined as string | undefined,
  webSearchRequests: 0,
  ...extra,
});

describe('pricing: Opus 5.5 base rates', () => {
  it('uses $4 input, $20 output, $0.20 cache read, $5 5m write, $8 1h write per MTok', () => {
    const r = requestRates(req('claude-opus-5-5', {}))!;
    expect(r.input).toBe(4);
    expect(r.output).toBe(20);
    expect(r.cacheRead).toBeCloseTo(0.2, 9);
    expect(r.cacheWrite5m).toBe(5);
    expect(r.cacheWrite1h).toBe(8);
  });

  it('prices one million tokens of each kind at the listed rates', () => {
    const c = requestCost(req('claude-opus-5-5', { input: M, cacheRead: M, cacheWrite5m: M, cacheWrite1h: M, output: M }));
    expect(c.input).toBeCloseTo(4, 9);
    expect(c.cacheRead).toBeCloseTo(0.2, 9);
    expect(c.cacheWrite).toBeCloseTo(13, 9);
    expect(c.output).toBeCloseTo(20, 9);
    expect(c.total).toBeCloseTo(37.2, 9);
    expect(c.priced).toBe(true);
  });
});

describe('pricing: long-context tier (Haiku 5.5)', () => {
  it('uses long-context input rate ($0.50) above 100,000 prompt tokens', () => {
    const r = requestRates(req('claude-haiku-5-5', { input: 100_001 }))!;
    expect(r.input).toBe(0.5);
  });

  it('uses base input rate ($0.10) at exactly 100,000 prompt tokens', () => {
    const r = requestRates(req('claude-haiku-5-5', { input: 100_000 }))!;
    expect(r.input).toBe(0.1);
  });

  it('counts cache read and write tokens toward the prompt threshold', () => {
    const r = requestRates(req('claude-haiku-5-5', { input: 1, cacheRead: 60_000, cacheWrite5m: 40_001 }))!;
    expect(r.input).toBe(0.5);
  });
});

describe('pricing: fast mode', () => {
  it('bills Opus 5.5 fast mode at $8 input, $40 output and $0.40 cache read', () => {
    const r = requestRates(req('claude-opus-5-5', {}, { speed: 'fast' }))!;
    expect(r.input).toBe(8);
    expect(r.output).toBe(40);
    expect(r.cacheRead).toBeCloseTo(0.4, 9);
  });

  it('ignores speed for models without a fast tier', () => {
    const r = requestRates(req('claude-haiku-5-5', {}, { speed: 'fast' }))!;
    expect(r.input).toBe(0.1);
  });
});

describe('pricing: server tools', () => {
  it('bills each web search request at $0.01', () => {
    const c = requestCost(req('claude-opus-5-5', { input: 0 }, { webSearchRequests: 3 }));
    expect(c.serverTools).toBeCloseTo(0.03, 9);
    expect(c.total).toBeCloseTo(0.03, 9);
  });

  it('usageCost adds the search charge to the total', () => {
    const c = usageCost(emptyUsage(), { input: 1, output: 1, cacheWrite5m: 1, cacheWrite1h: 1, cacheRead: 1 }, 2);
    expect(c.serverTools).toBeCloseTo(0.02, 9);
  });
});

describe('pricing: model id matching', () => {
  it('matches a dated Haiku 4.5 id to Haiku 4.5', () => {
    expect(findPrice('claude-haiku-4-5-20251001')?.displayName).toBe('Claude Haiku 4.5');
  });

  it('does not match claude-opus-4-5 to the claude-opus-4 entry', () => {
    const p = findPrice('claude-opus-4-5');
    expect(p?.id).toBe('claude-opus-4-5');
    expect(p?.rates.input).toBe(5);
    expect(findPrice('claude-opus-4')?.rates.input).toBe(15);
  });

  it('normalises the [1m] context suffix', () => {
    expect(normaliseModelId('claude-opus-4-6[1m]')).toBe('claude-opus-4-6');
    expect(findPrice('claude-opus-4-6[1m]')?.displayName).toBe('Claude Opus 4.6');
  });

  it('strips a dated suffix from a dated Opus id', () => {
    expect(normaliseModelId('claude-opus-4-5-20251101')).toBe('claude-opus-4-5');
  });

  it('returns priced:false for an unknown model', () => {
    expect(findPrice('mystery-model-9')).toBeUndefined();
    const c = requestCost(req('mystery-model-9', { input: 1000, output: 1000 }));
    expect(c.priced).toBe(false);
    expect(c.total).toBe(0);
  });

  it('every registry entry has non-negative rates and a positive context window', () => {
    for (const p of PRICING) {
      expect(p.rates.input).toBeGreaterThanOrEqual(0);
      expect(p.rates.output).toBeGreaterThanOrEqual(0);
      expect(p.contextWindow).toBeGreaterThan(0);
    }
  });

  it('ratesFor picks base rates for a model without a long-context tier', () => {
    const entry = findPrice('claude-opus-5-5')!;
    expect(ratesFor(entry, 5_000_000).input).toBe(4);
  });
});

describe('cost: no-cache baseline', () => {
  it('noCacheTotal bills all prompt tokens (uncached + read + write) at base input rate', () => {
    const c = requestCost(req('claude-opus-5-5', { input: 1000, cacheRead: 9000, cacheWrite5m: 0, cacheWrite1h: 0, output: 0 }));
    expect(c.noCacheTotal).toBeCloseTo((10_000 * 4) / M, 12);
    expect(c.total).toBeCloseTo((1000 * 4 + 9000 * 0.2) / M, 12);
  });

  it('noCacheTotal includes writes and output and search fees', () => {
    const c = requestCost(req('claude-opus-5-5', { input: 0, cacheRead: 0, cacheWrite5m: 2_000_000, output: 1_000_000 }, { webSearchRequests: 1 }));
    expect(c.noCacheTotal).toBeCloseTo(2_000_000 * 4 / M + 20 + 0.01, 9);
  });
});
