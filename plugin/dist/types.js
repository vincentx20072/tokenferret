/**
 * Shared TokenFerret data model.
 *
 * Adapters (one per coding agent) turn raw agent logs into a SessionModel.
 * The analysis engine turns a SessionModel into SessionAnalytics.
 * Renderers, storage and the optimiser only ever consume SessionAnalytics.
 */
export const emptyUsage = () => ({ input: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0 });
export function addUsage(a, b) {
    a.input += b.input;
    a.cacheRead += b.cacheRead;
    a.cacheWrite5m += b.cacheWrite5m;
    a.cacheWrite1h += b.cacheWrite1h;
    a.output += b.output;
    return a;
}
export const cacheWrite = (u) => u.cacheWrite5m + u.cacheWrite1h;
/** Total prompt size of a request: uncached + cache read + cache write. */
export const promptTokens = (u) => u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
