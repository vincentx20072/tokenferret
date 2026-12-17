import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import { writeSession, cleanupSession, type TestSession } from './fixtures.js';
import { analyseFiles, bigText, scriptedLines, type Step } from './harness.js';
import { setColor } from '../src/render/ansi.js';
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
