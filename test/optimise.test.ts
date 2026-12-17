import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import { writeSession, cleanupSession, userPromptLine, at, type TestSession } from './fixtures.js';
import { analyseFiles, bigText, scriptedLines, DEFAULT_USAGE, type Step } from './harness.js';
import { recommend, RULES, type Recommendation } from '../src/optimise/engine.js';
import type { EnvironmentInfo } from '../src/types.js';

const sessions: TestSession[] = [];
afterEach(() => {
  while (sessions.length) cleanupSession(sessions.pop()!);
});

const env = (detectedTools: Record<string, boolean> = {}): EnvironmentInfo => ({
  instructionFiles: [],
  mcpServers: [],
  enabledPlugins: [],
  hooksConfigured: [],
  detectedTools,
  statusLineConfigured: false,
});

async function sessionFrom(tag: string, lines: string[]) {
  const s = writeSession({ mainLines: lines, sessionId: `opt-${tag}` });
  sessions.push(s);
  return analyseFiles(s);
}

/** Five large test runs, each ~5k+ tokens of passing listings, then several more requests. */
function testHeavySteps(): Step[] {
  // Context grows with each log: each request re-reads everything produced so far.
  const out = bigText('PASS test/module.test.ts > case passes without problems', 900);
  const steps: Step[] = [];
  let cacheRead = 10_000;
  for (let i = 0; i < 5; i++) {
    steps.push({ kind: 'bash', target: 'npm test', output: out, usage: { input: 1500, cacheRead, output: 200 } });
    cacheRead += 14_000;
  }
  for (let i = 0; i < 6; i++) {
    steps.push({ kind: 'text', usage: { input: 1500, cacheRead, output: 200 } });
  }
  return steps;
}

describe('optimise: rule outcomes', () => {
  it('a session dominated by large npm test outputs triggers test-build-logs and terminal-output', async () => {
    const a = await sessionFrom('tests', scriptedLines('tests', testHeavySteps()));
    const ids = recommend({ a, env: env() }).map((r) => r.id);
    expect(ids).toContain('test-build-logs');
    expect(ids).toContain('terminal-output');
  });

  it('suggests RTK in actions only when RTK is not already detected', async () => {
    const a = await sessionFrom('rtk', scriptedLines('rtk', testHeavySteps()));
    const withRtk = recommend({ a, env: env({ rtk: true }) }).find((r) => r.id === 'terminal-output');
    const withoutRtk = recommend({ a, env: env({ rtk: false }) }).find((r) => r.id === 'terminal-output');
    expect(withRtk).toBeDefined();
    expect(withoutRtk).toBeDefined();
    expect(withRtk!.actions.some((x) => /RTK/.test(x))).toBe(false);
    expect(withoutRtk!.actions.some((x) => /RTK/.test(x))).toBe(true);
  });

  it('flags an unchanged file re-read 3+ times as repeated-reads with savings text', async () => {
    const same = bigText('export function helper() { return 42; }', 30);
    const steps: Step[] = [];
    for (let i = 0; i < 4; i++) steps.push({ kind: 'read', target: 'src/helper.ts', output: same, usage: { input: 1200, cacheRead: 25_000, output: 100 } });
    for (let i = 0; i < 3; i++) steps.push({ kind: 'text', usage: { input: 1200, cacheRead: 25_000, output: 100 } });
    const a = await sessionFrom('reads', scriptedLines('reads', steps));
    const rec = recommend({ a }).find((r) => r.id === 'repeated-reads');
    expect(rec).toBeDefined();
    expect(rec!.savings).toBeDefined();
    expect(rec!.savings).toMatch(/processed tokens/);
    expect(rec!.detected).toMatch(/re-read/);
  });

  it('a clean, small session yields no recommendations', async () => {
    const steps: Step[] = [
      { kind: 'bash', target: 'git status', output: 'nothing to commit', usage: { input: 300, cacheRead: 2000, output: 40 } },
      { kind: 'text', usage: { input: 300, cacheRead: 2000, output: 40 } },
    ];
    const a = await sessionFrom('clean', scriptedLines('clean', steps, 'hello'));
    expect(recommend({ a, env: env() })).toEqual([]);
  });

  it('returns recommendations sorted by score, descending', async () => {
    const a = await sessionFrom('sorted', scriptedLines('sorted', testHeavySteps()));
    const recs = recommend({ a, env: env() });
    expect(recs.length).toBeGreaterThan(1);
    for (let i = 1; i < recs.length; i++) expect(recs[i - 1].score).toBeGreaterThanOrEqual(recs[i].score);
  });

  it('every recommendation carries the required fields', async () => {
    const a = await sessionFrom('fields', scriptedLines('fields', testHeavySteps()));
    const recs = recommend({ a, env: env() });
    expect(recs.length).toBeGreaterThan(0);
    for (const r of recs as Recommendation[]) {
      expect(typeof r.detected).toBe('string');
      expect(Array.isArray(r.evidence)).toBe(true);
      expect(Array.isArray(r.actions)).toBe(true);
      expect(r.actions.length).toBeGreaterThan(0);
      expect(typeof r.tradeoffs).toBe('string');
      expect(['high', 'medium', 'low']).toContain(r.priority);
      expect(['high', 'medium', 'low']).toContain(r.confidence);
      expect(typeof r.score).toBe('number');
    }
  });

  it('no rule throws on an empty session with no requests', async () => {
    const s = writeSession({ mainLines: [userPromptLine('just a prompt', { ts: at(0) })], sessionId: 'opt-empty' });
    sessions.push(s);
    const model = await (await import('../src/adapters/claude-code/parser.js')).parseSession(s);
    expect(model.requests.length).toBe(0);
    const { analyseSession } = await import('../src/core/analyze.js');
    const a = analyseSession(model);
    for (const rule of RULES) {
      expect(() => rule.evaluate({ a, env: env() }), rule.id).not.toThrow();
    }
    expect(() => recommend({ a })).not.toThrow();
  });

  it('every rule has a non-empty detect description', () => {
    expect(RULES.length).toBeGreaterThan(0);
    for (const r of RULES) {
      expect(typeof r.detect, r.id).toBe('string');
      expect(r.detect.trim().length, r.id).toBeGreaterThan(0);
    }
  });
});

describe('optimise: fixture sanity', () => {
  it('scripted transcripts are written to disk and parse', async () => {
    const s = writeSession({ mainLines: scriptedLines('sanity', [{ kind: 'text', usage: DEFAULT_USAGE }]), sessionId: 'opt-sanity' });
    sessions.push(s);
    expect(fs.existsSync(s.main)).toBe(true);
    const a = await analyseFiles(s);
    expect(a.session.requests).toBeGreaterThan(0);
  });
});
