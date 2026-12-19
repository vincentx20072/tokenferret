// The prototypes' one door to TokenFerret's real analytics engine (../../dist, built by `npm run build`).
// Analysis runs in a worker thread, so a mascot animating on the main thread never stalls while a
// transcript is parsed. Every result says where it came from: `source: 'real'` (your local Claude Code
// transcripts, read-only) or `source: 'simulated'` (made-up numbers, for demos), and the UIs show it.
import { Worker } from 'node:worker_threads';
import { SIMULATED_ANALYTICS, SIMULATED_RECOMMENDATIONS, SIMULATED_EXTRAS, simulatedHistory } from './sim-data.mjs';

const workerUrl = new URL('./analysis-worker.mjs', import.meta.url);

function inWorker(task) {
  return new Promise((resolve, reject) => {
    const w = new Worker(workerUrl, { workerData: task });
    let answered = false;
    w.once('message', (m) => {
      answered = true;
      m.ok ? resolve(m.value) : reject(Object.assign(new Error(m.error), { code: m.code }));
    });
    w.once('error', reject);
    w.once('exit', (code) => answered || reject(new Error(`analysis worker exited with ${code} without an answer`)));
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Analyse one session: the given id (a prefix is fine), else the latest for `cwd`.
 * Options: simulate (no files read), delayMs (minimum duration, to let animations play),
 * fail (simulate an error). Resolves { source, sessionId, analytics, recommendations, summary }.
 */
export async function analyse({ sessionId, cwd = process.cwd(), simulate = false, delayMs = 0, fail = false } = {}) {
  const started = Date.now();
  let result;
  if (fail) {
    await sleep(Math.max(delayMs, 600));
    throw new Error('Simulated failure: the transcript could not be read.');
  }
  if (simulate) {
    result = { source: 'simulated', sessionId: SIMULATED_ANALYTICS.session.id, analytics: SIMULATED_ANALYTICS, recommendations: SIMULATED_RECOMMENDATIONS, extras: SIMULATED_EXTRAS };
  } else {
    result = { source: 'real', ...(await inWorker({ kind: 'analyse', sessionId, cwd })) };
  }
  const left = delayMs - (Date.now() - started);
  if (left > 0) await sleep(left);
  return { ...result, summary: summarise(result.analytics, result.recommendations, result.source) };
}

/**
 * The last `limit` sessions, each analysed in full (pass them to buildModel together to pool them).
 * Sessions without requests or that cannot be read are skipped. `onProgress(done, total)` as each ends.
 */
export async function pooled({ limit = 10, simulate = false, onProgress } = {}) {
  if (simulate) {
    const projects = ['demo-shop-frontend', 'demo-api', 'demo-docs'];
    return Array.from({ length: limit }, (_, i) => {
      const a = structuredClone(SIMULATED_ANALYTICS);
      a.session.id = `demo${String(i).padStart(4, '0')}-0000-4000-8000-000000000000`;
      a.session.project = projects[i % 3];
      a.session.cwd = `/home/demo/${projects[i % 3]}`;
      a.session.start -= i * 86_400_000;
      a.session.end -= i * 86_400_000;
      return { source: 'simulated', sessionId: a.session.id, analytics: a, recommendations: SIMULATED_RECOMMENDATIONS, extras: SIMULATED_EXTRAS };
    });
  }
  // Three at a time: each is its own worker thread, newest sessions first.
  const refs = await listSessions({ limit: limit * 2 });
  const out = [];
  for (let i = 0; i < refs.length && out.length < limit; i += 3) {
    const batch = await Promise.all(
      refs.slice(i, i + 3).map((ref) =>
        inWorker({ kind: 'analyse', sessionId: ref.sessionId, light: true }).then(
          (r) => (r.analytics.session.requests ? { source: 'real', ...r } : null),
          () => null, // unreadable or empty session: skipped
        ),
      ),
    );
    for (const r of batch) if (r && out.length < limit) out.push(r);
    onProgress?.(out.length, limit);
  }
  return out;
}

/** Recent sessions, newest first: { sessionId, project, mtimeMs, size } (real) or simulated ones. */
export async function listSessions({ limit = 40, simulate = false } = {}) {
  if (simulate) return simulatedHistory().map(({ sessionId, project, end }) => ({ sessionId, project, mtimeMs: end, size: 0 }));
  return inWorker({ kind: 'list', limit });
}

/**
 * Per-session summaries for trends, newest first, analysing up to `limit` recent sessions.
 * `onProgress(done, total)` is called as each one finishes.
 */
export async function history({ limit = 25, simulate = false, onProgress } = {}) {
  if (simulate) {
    const h = simulatedHistory().slice(0, limit);
    for (let i = 1; i <= h.length; i++) {
      await sleep(40);
      onProgress?.(i, h.length);
    }
    return h;
  }
  const refs = await listSessions({ limit });
  const out = [];
  for (const [i, ref] of refs.entries()) {
    try {
      const r = await inWorker({ kind: 'analyse', sessionId: ref.sessionId, light: true });
      if (r.analytics.session.requests) out.push(historyRow(r.analytics, r.recommendations));
    } catch {
      // unreadable or empty session: skipped
    }
    onProgress?.(i + 1, refs.length);
  }
  return out;
}

function historyRow(a, recs) {
  const s = summarise(a, recs, 'real');
  return {
    sessionId: a.session.id,
    project: a.session.project,
    start: a.session.start,
    end: a.session.end,
    requests: a.session.requests,
    tokens: s.tokens.total,
    cost: s.cost,
    cacheHit: s.cacheHit,
    findings: recs.length,
  };
}

/** The handful of numbers every interface shows. */
export function summarise(a, recs = [], source = 'real') {
  const u = a.usage;
  const prompt = u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;
  const top = recs[0];
  return {
    source,
    sessionId: a.session.id,
    project: a.session.project,
    requests: a.session.requests,
    durationMs: a.session.durationMs,
    tokens: { input: u.input, cacheRead: u.cacheRead, cacheWrite: u.cacheWrite5m + u.cacheWrite1h, output: u.output, prompt, total: prompt + u.output },
    cost: a.cost.priced ? a.cost.total : null,
    noCacheCost: a.cost.priced ? a.cost.noCacheTotal : null,
    cacheHit: a.cache.hitRatio,
    cacheSavings: a.cache.savings,
    context: {
      current: a.context.current,
      window: a.context.windowSize,
      pct: a.context.windowSize ? a.context.current / a.context.windowSize : null,
      peak: a.context.peak,
    },
    findings: recs.length,
    top: top ? { title: top.title, savings: top.savings ?? null, priority: top.priority } : null,
  };
}
