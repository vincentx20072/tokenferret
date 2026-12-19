// Worker thread for shared/engine.mjs: runs TokenFerret's real engine off the main thread.
// Read-only: it parses local Claude Code transcripts and writes nothing.
import { parentPort, workerData } from 'node:worker_threads';
import { sessionMetrics } from './metrics.mjs';
import { scanWaste } from './waste.mjs';

const dist = (p) => new URL(`../../dist/${p}`, import.meta.url).href;
const lib = await import(dist('index.js')).catch(() => null);
const costLib = await import(dist('core/cost.js')).catch(() => ({}));

function fail(error, code) {
  parentPort.postMessage({ ok: false, error, code });
}

try {
  if (!lib) {
    fail('TokenFerret is not built yet. Run `npm run build` in the repository first.', 'NOT_BUILT');
  } else if (workerData.kind === 'list') {
    const refs = lib.claudeCodeAdapter.listSessions().slice(0, workerData.limit ?? 40);
    parentPort.postMessage({ ok: true, value: refs.map(({ sessionId, project, mtimeMs, size }) => ({ sessionId, project, mtimeMs, size })) });
  } else {
    const { sessionId, cwd } = workerData;
    const adapter = lib.claudeCodeAdapter;
    const ref = adapter.resolveSession(sessionId ? { sessionId } : { cwd });
    if (!ref) {
      fail(sessionId ? `No session matches "${sessionId}".` : 'No Claude Code session found for this folder yet.', 'NO_SESSION');
    } else {
      const model = await adapter.parse(ref);
      if (!model.requests.length) {
        fail('This session has no model requests yet.', 'EMPTY');
      } else {
        const analytics = lib.analyseSession(model);
        const env = adapter.detectEnvironment(model.cwd ?? cwd ?? process.cwd());
        const recommendations = lib.recommend({ a: analytics, env });
        const extras = sessionMetrics(model, analytics, costLib, env);
        try {
          extras.wasteScan = scanWaste(model, analytics, costLib, extras);
        } catch (e) {
          extras.wasteScan = { error: e?.message ?? String(e) };
        }
        // Pooled rows need only totals: drop the large per-item arrays before crossing threads.
        if (workerData.light) analytics.items = [];
        parentPort.postMessage({ ok: true, value: { sessionId: ref.sessionId, analytics, recommendations, extras } });
      }
    }
  }
} catch (e) {
  fail(e?.message ?? String(e), 'FAILED');
}
