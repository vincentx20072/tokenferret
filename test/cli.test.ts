import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import { writeSession, cleanupSession, type TestSession } from './fixtures.js';
import { bigText, HOOK, isolated, removeIsolated, runCli, runHook, runNode, scriptedLines, tmpDir, type Isolated, type Step } from './harness.js';

/** Sum usage across the assistant records of a JSONL transcript (independent of tokenferret). */
function expectedUsage(file: string) {
  const sum = { input: 0, cacheRead: 0, output: 0, requests: 0 };
  const seen = new Set<string>();
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    const rec = JSON.parse(line);
    if (rec.type !== 'assistant' || seen.has(rec.message.id)) continue;
    seen.add(rec.message.id);
    sum.requests++;
    sum.input += rec.message.usage.input_tokens;
    sum.cacheRead += rec.message.usage.cache_read_input_tokens;
    sum.output += rec.message.usage.output_tokens;
  }
  return sum;
}

let fixture: TestSession;
let iso: Isolated;
const steps: Step[] = [
  { kind: 'bash', target: 'npm test', output: bigText('PASS test/module.test.ts > case passes', 200), usage: { input: 1100, cacheRead: 20_000, output: 90 } },
  { kind: 'read', target: 'src/index.ts', output: bigText('export const x = 1;', 20), usage: { input: 1300, cacheRead: 24_000, output: 60 } },
  { kind: 'text', usage: { input: 1400, cacheRead: 26_000, output: 70 } },
];

beforeAll(() => {
  fixture = writeSession({ mainLines: scriptedLines('cli', steps, 'fix the bug'), sessionId: 'cli-fixture' });
  iso = isolated();
});

afterAll(() => {
  cleanupSession(fixture);
  removeIsolated(iso);
});

describe('cli: help and options', () => {
  it('--help exits 0 and lists the main commands', () => {
    const r = runCli(['--help'], iso);
    expect(r.status).toBe(0);
    for (const cmd of ['analytics', 'optimise', 'export', 'history', 'statusline', 'hook']) {
      expect(r.stdout, cmd).toContain(cmd);
    }
  });

  it('an unknown option exits non-zero with a helpful message', () => {
    const r = runCli(['analytics', '--definitely-not-an-option'], iso);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('Unknown option --definitely-not-an-option');
    expect(r.stderr).toContain('tokenferret --help');
  });
});

describe('cli: reports', () => {
  it('analytics --transcript --json emits valid JSON whose usage totals match the transcript', () => {
    const r = runCli(['analytics', '--transcript', fixture.main, '--json'], iso);
    expect(r.status).toBe(0);
    const json = JSON.parse(r.stdout);
    const want = expectedUsage(fixture.main);
    expect(json.usage.input).toBe(want.input);
    expect(json.usage.cacheRead).toBe(want.cacheRead);
    expect(json.usage.output).toBe(want.output);
    expect(json.session.requests).toBe(want.requests);
    expect(typeof json.pricingVersion).toBe('string');
  });

  it('export --format csv writes a CSV with a header row', () => {
    const r = runCli(['export', '--format', 'csv', '--transcript', fixture.main], iso);
    expect(r.status).toBe(0);
    const lines = r.stdout.trim().split('\n');
    expect(lines[0]).toBe('category,introduced_tokens,current_tokens,cumulative_tokens,cache_read,cache_write,uncached,attributed_cost_usd');
    expect(lines.length).toBeGreaterThan(1);
  });

  it('optimise --transcript --plain exits 0', () => {
    const r = runCli(['optimise', '--transcript', fixture.main, '--plain'], iso);
    expect(r.status).toBe(0);
    expect(r.stdout.length).toBeGreaterThan(0);
    expect(r.stdout.includes('\x1b[')).toBe(false);
  });
});

describe('cli: hook', () => {
  const hookInput = (prompt: string, extra: Record<string, unknown> = {}) => ({
    prompt,
    transcript_path: fixture.main,
    cwd: iso.home,
    ...extra,
  });

  it('/analytics blocks the prompt with a TOKENFERRET report and suppresses the original prompt', () => {
    const r = runHook(hookInput('/analytics'), iso);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.decision).toBe('block');
    expect(out.reason).toContain('TOKENFERRET');
    expect(out.hookSpecificOutput.suppressOriginalPrompt).toBe(true);
  });

  it('/tokenferret:optimise with trailing text also blocks (the text is ignored)', () => {
    const r = runHook(hookInput('/tokenferret:optimise please'), iso);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.decision).toBe('block');
    expect(out.reason).toContain('TOKENFERRET');
  });

  it('other slash commands that merely start with the same word are never blocked', () => {
    for (const p of ['/optimize-images now', '/analytics-dashboard fix', '/optimise.md', '/analyticsx', 'please /analytics']) {
      const r = runHook(hookInput(p), iso);
      expect(r.status, p).toBe(0);
      expect(r.stdout, p).toBe('');
    }
  });

  it('an ordinary prompt produces no stdout and exits 0', () => {
    const r = runHook(hookInput('fix the bug'), iso);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });

  it('invalid JSON on stdin produces no stdout and exits 0', () => {
    const r = runHook('{not json', iso);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });

  it('a non-existent transcript_path blocks with a no-requests reason', () => {
    const missing = tmpDir('tl-missing-') + '/nope.jsonl';
    const r = runHook(hookInput('/analytics', { transcript_path: missing }), iso);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.decision).toBe('block');
    expect(out.reason).toContain('No model requests recorded');
  });

  it('a UserPromptExpansion of the TokenFerret plugin command blocks with a plain reason and no hookSpecificOutput', () => {
    const r = runHook(
      hookInput('/tokenferret:analytics', { hook_event_name: 'UserPromptExpansion', command_source: 'plugin', command_name: 'tokenferret:analytics' }),
      iso,
    );
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.decision).toBe('block');
    expect(out.reason.length).toBeGreaterThan(0);
    expect(out).not.toHaveProperty('hookSpecificOutput');
  });

  it('a UserPromptExpansion of the project own analytics command produces no stdout so it runs', () => {
    const r = runHook(hookInput('/analytics', { hook_event_name: 'UserPromptExpansion', command_source: 'projectSettings', command_name: 'analytics' }), iso);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });

  it('a UserPromptSubmit of /analytics with a question after it produces no stdout', () => {
    const r = runHook(hookInput('/analytics why is the dashboard empty?'), iso);
    expect(r.status).toBe(0);
    expect(r.stdout).toBe('');
  });

  it('a bare /analytics with neither transcript_path nor session_id blocks and never reports another session', () => {
    const r = runHook({ prompt: '/analytics', cwd: iso.home }, iso);
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.decision).toBe('block');
    expect(out.reason).toContain('did not say which session');
    expect(out.reason).not.toContain('TOKENFERRET');
  });

  it('the hook reason contains no ANSI colour codes even when FORCE_COLOR is set', () => {
    const r = runNode(HOOK, [], iso, { stdin: JSON.stringify(hookInput('/analytics')), extraEnv: { FORCE_COLOR: '3' } });
    expect(r.status).toBe(0);
    const out = JSON.parse(r.stdout);
    expect(out.reason).toContain('TOKENFERRET');
    expect(out.reason).not.toContain('\u001b[');
  });
});

describe('cli: statusline and usage', () => {
  it('removed sub-view commands are rejected', () => {
    for (const cmd of ['breakdown', 'hotspots', 'context', 'cache', 'usage']) {
      const r = runCli([cmd, '--transcript', fixture.main], iso);
      expect(r.status, cmd).not.toBe(0);
    }
  });

  it('statusline prints context and usage, and analytics --json then reports subscription availability', () => {
    const resetsAt = Math.floor(Date.now() / 1000) + 3600;
    const input = JSON.stringify({
      session_id: 'cli-fixture',
      transcript_path: fixture.main,
      rate_limits: { five_hour: { used_percentage: 42, resets_at: resetsAt } },
      context_window: { used_percentage: 30 },
    });
    const sl = runCli(['statusline'], iso, { stdin: input });
    expect(sl.status).toBe(0);
    expect(sl.stdout).toContain('30% ctx');
    expect(sl.stdout).toContain('42% usage');

    const u = runCli(['analytics', '--json', '--transcript', fixture.main], iso);
    expect(u.status).toBe(0);
    const json = JSON.parse(u.stdout);
    expect(json.subscription.available).toBe(true);
    expect(json.subscription.snapshot.fiveHour.usedPct).toBe(42);
  });
});
