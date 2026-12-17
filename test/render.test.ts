import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { writeSession, cleanupSession, type TestSession } from './fixtures.js';
import { analyseFiles, bigText, scriptedLines, type Step } from './harness.js';
import { setColor } from '../src/render/ansi.js';
import { costHeadline } from '../src/render/reports.js';
import { usd } from '../src/render/format.js';
import {
  renderAnalytics,
  renderOptimise,
  toExport,
} from '../src/render/reports.js';
import { recommend } from '../src/optimise/engine.js';
import type { SessionAnalytics } from '../src/core/analyze.js';
import type { UsageSnapshot } from '../src/core/usage.js';

const ESC = '\x1b[';
const VERSION = '0.0.0-test';

const sessions: TestSession[] = [];
afterEach(() => {
  while (sessions.length) cleanupSession(sessions.pop()!);
});

beforeAll(() => setColor(false));
afterAll(() => setColor(true));

/** A small session with a handful of requests and one bash command. */
async function smallSession(tag: string, requests: number): Promise<SessionAnalytics> {
  const steps: Step[] = [];
  for (let i = 0; i < requests; i++) {
    steps.push({ kind: 'bash', target: 'git status', output: bigText('M src/file' + i + '.ts', 40), usage: { input: 900, cacheRead: 15_000 + i * 2000, output: 150 } });
  }
  const s = writeSession({ mainLines: scriptedLines(tag, steps), sessionId: `render-${tag}` });
  sessions.push(s);
  return analyseFiles(s);
}

/** Fixture that trips a recommendation (large test logs). */
async function heavySession(): Promise<SessionAnalytics> {
  const out = bigText('PASS test/module.test.ts > case passes without problems', 900);
  const steps: Step[] = [];
  let cacheRead = 10_000;
  for (let i = 0; i < 5; i++) {
    steps.push({ kind: 'bash', target: 'npm test', output: out, usage: { input: 1500, cacheRead, output: 200 } });
    cacheRead += 14_000;
  }
  const s = writeSession({ mainLines: scriptedLines('render-heavy', steps), sessionId: 'render-heavy' });
  sessions.push(s);
  return analyseFiles(s);
}

const noAnsi = (s: string) => expect(s.includes(ESC), 'output contains an ANSI escape').toBe(false);

describe('render: plain output', () => {
  it('renderAnalytics without a usage snapshot has no ANSI and shows Unavailable', async () => {
    const a = await smallSession('plain-a', 3);
    const out = renderAnalytics(a, recommend({ a }));
    noAnsi(out);
    expect(out).toContain('SESSION OVERVIEW');
    expect(out).toContain('TOKEN CONSUMPTION');
    expect(out).toContain('CONTEXT WINDOW');
    expect(out).toContain('INPUT TOKEN BREAKDOWN');
    expect(out).toContain('Unavailable');
  });

  it('the two reports are free of ANSI escapes and analytics carries every merged section', async () => {
    const a = await heavySession();
    const recs = recommend({ a });
    const analytics = renderAnalytics(a, recs);
    const optimise = renderOptimise(a, recs);
    for (const [name, text] of Object.entries({ analytics, optimise })) {
      expect(text.length, name).toBeGreaterThan(0);
      expect(text.includes(ESC), `${name} contains ANSI`).toBe(false);
    }
    for (const title of ['SESSION OVERVIEW', 'TOKEN CONSUMPTION', 'COST', 'CONTEXT WINDOW', 'INPUT TOKEN BREAKDOWN', 'TOP TOKEN HOTSPOTS', 'CACHE PERFORMANCE', 'SUBSCRIPTION USAGE', 'OPTIMISATION SUMMARY']) {
      expect(analytics, title).toContain(title);
    }
    // Every recommendation title is summarised in analytics and detailed (with trade-offs) in optimise.
    for (const r of recs) expect(analytics).toContain(r.title);
    expect(optimise).toContain('Trade-offs:');
  });

  it('renderOptimise lists the detected rule titles when recommendations exist', async () => {
    const a = await heavySession();
    const recs = recommend({ a });
    expect(recs.length).toBeGreaterThan(0);
    const out = renderOptimise(a, recs);
    expect(out).toContain(recs[0].title);
  });
});

describe('render: usage snapshot', () => {
  it('shows the five-hour percentage from a snapshot', async () => {
    const a = await smallSession('usage', 2);
    const snap: UsageSnapshot = { capturedAt: Date.now(), fiveHour: { usedPct: 72, resetsAt: Date.now() + 3_600_000 } };
    const out = renderAnalytics(a, recommend({ a }), snap);
    noAnsi(out);
    expect(out).toContain('72%');
    expect(out).not.toContain('Unavailable');
  });
});

describe('render: numbers come from the session', () => {
  it('two different sessions render different totals', async () => {
    const small = await smallSession('num-small', 2);
    const large = await smallSession('num-large', 7);
    const outSmall = renderAnalytics(small, recommend({ a: small }));
    const outLarge = renderAnalytics(large, recommend({ a: large }));
    expect(outSmall).not.toEqual(outLarge);
    expect(outLarge).toContain(String(large.session.requests));
    expect(large.session.requests).not.toBe(small.session.requests);
  });
});

describe('render: export', () => {
  it('toExport is JSON-serialisable and includes pricingVersion and recommendations without score', async () => {
    const a = await heavySession();
    const recs = recommend({ a });
    const exp = toExport(a, recs, { version: VERSION });
    const round = JSON.parse(JSON.stringify(exp));
    expect(round.pricingVersion).toBeTruthy();
    expect(Array.isArray(round.recommendations)).toBe(true);
    expect(round.recommendations.length).toBe(recs.length);
    for (const r of round.recommendations) expect(r).not.toHaveProperty('score');
  });

  it('toExport omits per-item attribution unless items is requested', async () => {
    const a = await smallSession('export-items', 2);
    const recs = recommend({ a });
    expect(toExport(a, recs, { version: VERSION })).not.toHaveProperty('items');
    expect(toExport(a, recs, { version: VERSION, items: true })).toHaveProperty('items');
  });
});

const DAY = 86_400_000;
const MIN = 60_000;

describe('render: unpriced models (M3)', () => {
  it('costHeadline shows the plain total when every model is priced', async () => {
    const a = await smallSession('m3-priced', 2);
    expect(a.unpricedModels).toEqual([]);
    expect(costHeadline(a)).toBe(usd(a.cost.total));
  });

  it('costHeadline is n/a when unpriced models exist and none has priced requests', async () => {
    const a = await smallSession('m3-none', 2);
    const base = a.models[0];
    const allUnpriced = { ...a, unpricedModels: ['mystery-model'], models: [{ ...base, priced: false, requests: 2 }] };
    expect(costHeadline(allUnpriced)).toBe('n/a');
  });

  it('costHeadline is a lower bound (≥ ) when some models are priced and some are not', async () => {
    const a = await smallSession('m3-mixed', 2);
    const base = a.models[0];
    const mixed = {
      ...a,
      unpricedModels: ['mystery-model'],
      models: [
        { ...base, priced: true, requests: 2 },
        { ...base, model: 'mystery-model', displayName: 'mystery-model', priced: false, requests: 1 },
      ],
    };
    const head = costHeadline(mixed);
    expect(head.startsWith('≥ ')).toBe(true);
    expect(head).toBe(`≥ ${usd(mixed.cost.total)}`);
  });

  it('renderAnalytics for an all-unpriced session shows no $0.0000 cost and the unknown-price notice', async () => {
    const a = await smallSession('m3-render', 2);
    const unpriced = {
      ...a,
      unpricedModels: ['mystery-model'],
      cost: { ...a.cost, total: 0 },
      models: a.models.map((m) => ({ ...m, priced: false })),
    };
    const out = renderAnalytics(unpriced, recommend({ a: unpriced }));
    const costLine = out.split('\n').find((l) => l.includes('API-equivalent cost'));
    expect(costLine, 'API-equivalent cost line present').toBeDefined();
    expect(costLine).not.toContain('$0.0000');
    expect(costLine).toContain('n/a');
    expect(out).toContain('No price known for');
    expect(out).toContain('Prices as of');
  });
});

describe('render: stale subscription usage (M4)', () => {
  it('a fresh snapshot with a future reset shows the current window and time until reset', async () => {
    const a = await smallSession('m4-fresh', 2);
    const now = Date.now();
    const snap: UsageSnapshot = { capturedAt: now, fiveHour: { usedPct: 40, resetsAt: now + 2 * 60 * MIN } };
    const out = renderAnalytics(a, recommend({ a }), snap);
    expect(out).toContain('Current 5h window');
    expect(out).toContain('Time until reset');
    expect(out).not.toContain('last seen');
  });

  it('a snapshot whose reset passed since capture shows the unknown-usage notice, not the window', async () => {
    const a = await smallSession('m4-reset', 2);
    const now = Date.now();
    const snap: UsageSnapshot = { capturedAt: now - 3 * DAY, fiveHour: { usedPct: 97, resetsAt: now - 2.9 * DAY } };
    const out = renderAnalytics(a, recommend({ a }), snap);
    expect(out).not.toContain('Current 5h window');
    expect(out).toContain('reset since last capture; current usage unknown');
    expect(out).not.toContain('Time until reset');
  });

  it('a 30-minute-old snapshot with a future reset is labelled last seen', async () => {
    const a = await smallSession('m4-old', 2);
    const now = Date.now();
    const snap: UsageSnapshot = { capturedAt: now - 30 * MIN, fiveHour: { usedPct: 40, resetsAt: now + 2 * 60 * MIN } };
    const out = renderAnalytics(a, recommend({ a }), snap);
    expect(out).toContain('5h window, last seen');
    expect(out).not.toContain('Current 5h window');
  });
});

describe('render: colour off after import (L2)', () => {
  it('analytics and optimise contain no ANSI escapes once colour is switched off', async () => {
    const a = await heavySession();
    const recs = recommend({ a });
    setColor(true);
    // Sanity: with colour on, the renderer does emit escapes, so the check below is meaningful.
    expect(renderOptimise(a, recs).includes(ESC)).toBe(true);
    setColor(false);
    try {
      expect(renderAnalytics(a, recs).includes(ESC)).toBe(false);
      expect(renderOptimise(a, recs).includes(ESC)).toBe(false);
    } finally {
      setColor(false);
    }
  });
});

describe('render: header wording (L9)', () => {
  it('uses the singular for one request and the plural otherwise', async () => {
    const a = await smallSession('l9-count', 2);
    const one = { ...a, session: { ...a.session, requests: 1 } };
    const many = { ...a, session: { ...a.session, requests: 5 } };
    const headerOne = renderOptimise(one, []).split('\n').find((l) => l.includes('session ')) ?? '';
    const headerMany = renderOptimise(many, []).split('\n').find((l) => l.includes('session ')) ?? '';
    expect(headerOne).toContain('1 request ·');
    expect(headerOne).not.toContain('1 requests');
    expect(headerMany).toContain('5 requests');
  });

  it('hides a detached HEAD branch but shows a real branch name', async () => {
    const a = await smallSession('l9-branch', 2);
    const cwd = '/work/demo-project';
    const detached = renderAnalytics({ ...a, session: { ...a.session, cwd, gitBranch: 'HEAD' } }, []);
    const onMain = renderAnalytics({ ...a, session: { ...a.session, cwd, gitBranch: 'main' } }, []);
    const projectLine = (s: string) => s.split('\n').find((l) => l.includes('Project')) ?? '';
    expect(projectLine(detached)).toContain('demo-project');
    expect(projectLine(detached)).not.toContain('(HEAD)');
    expect(projectLine(onMain)).toContain('demo-project (main)');
  });
});
