import type { ApiRequest, Usage } from '../types.js';
import { promptTokens } from '../types.js';
import { findPrice, ratesFor, WEB_SEARCH_USD_PER_REQUEST, type Rates } from './pricing.js';

export interface CostBreakdown {
  input: number;
  cacheRead: number;
  cacheWrite: number;
  output: number;
  serverTools: number;
  total: number;
  /** Cost had no prompt caching been used: every prompt token billed at the base input rate. */
  noCacheTotal: number;
  priced: boolean;
}

export const emptyCost = (): CostBreakdown => ({
  input: 0, cacheRead: 0, cacheWrite: 0, output: 0, serverTools: 0, total: 0, noCacheTotal: 0, priced: true,
});

export function addCost(a: CostBreakdown, b: CostBreakdown): CostBreakdown {
  a.input += b.input;
  a.cacheRead += b.cacheRead;
  a.cacheWrite += b.cacheWrite;
  a.output += b.output;
  a.serverTools += b.serverTools;
  a.total += b.total;
  a.noCacheTotal += b.noCacheTotal;
  a.priced = a.priced && b.priced;
  return a;
}

const M = 1_000_000;

/** Rates in force for a given request, or undefined when the model is not in the registry. */
export function requestRates(req: Pick<ApiRequest, 'model' | 'timestamp' | 'usage' | 'speed' | 'inferenceGeo'>): Rates | undefined {
  const entry = findPrice(req.model, req.timestamp);
  if (!entry) return undefined;
  const rates = ratesFor(entry, promptTokens(req.usage), req.speed);
  // US-only inference (inference_geo "us") is billed at 1.1x on Claude 4.6+ models; global is standard.
  if (req.inferenceGeo === 'us') {
    const m = 1.1;
    return { input: rates.input * m, output: rates.output * m, cacheWrite5m: rates.cacheWrite5m * m, cacheWrite1h: rates.cacheWrite1h * m, cacheRead: rates.cacheRead * m };
  }
  return rates;
}

/** API-equivalent cost of a single request. */
export function requestCost(req: Pick<ApiRequest, 'model' | 'timestamp' | 'usage' | 'speed' | 'webSearchRequests'>): CostBreakdown {
  const rates = requestRates(req);
  if (!rates) return { ...emptyCost(), priced: false };
  return usageCost(req.usage, rates, req.webSearchRequests);
}

export function usageCost(u: Usage, rates: Rates, webSearchRequests = 0): CostBreakdown {
  const input = (u.input * rates.input) / M;
  const cacheRead = (u.cacheRead * rates.cacheRead) / M;
  const cacheWrite = (u.cacheWrite5m * rates.cacheWrite5m + u.cacheWrite1h * rates.cacheWrite1h) / M;
  const output = (u.output * rates.output) / M;
  const serverTools = webSearchRequests * WEB_SEARCH_USD_PER_REQUEST;
  const total = input + cacheRead + cacheWrite + output + serverTools;
  const noCacheTotal = (promptTokens(u) * rates.input) / M + output + serverTools;
  return { input, cacheRead, cacheWrite, output, serverTools, total, noCacheTotal, priced: true };
}
