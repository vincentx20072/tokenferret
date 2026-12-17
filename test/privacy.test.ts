import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { cleanupSession, writeSession, type TestSession } from './fixtures.js';
import { isolated, removeIsolated, runCli, scriptedLines, type Isolated, type Step } from './harness.js';

const PROMPT_MARKER = 'SECRET_MARKER_PROMPT_7f3';
const OUTPUT_MARKER = 'SECRET_MARKER_OUTPUT_9a1';
const API_KEY = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUV';
const SECRETS = [PROMPT_MARKER, OUTPUT_MARKER, API_KEY, 'ABCDEFGHIJKLMNOPQRSTUV'];

const steps: Step[] = [
  {
    kind: 'bash',
    target: `echo ${API_KEY}; npm test`,
    output: `${OUTPUT_MARKER} build log line\n` + 'PASS suite case ok\n'.repeat(60),
    usage: { input: 1100, cacheRead: 20_000, output: 90 },
  },
  {
    kind: 'read',
    target: 'C:/work/demo/src/config.ts',
    output: `${OUTPUT_MARKER} export const config = { retries: 3 };`,
    usage: { input: 1300, cacheRead: 24_000, output: 60 },
  },
  { kind: 'text', usage: { input: 1400, cacheRead: 26_000, output: 70 } },
];

let transcript: TestSession;
let iso: Isolated;

/** Every file under a directory, as absolute paths. */
function walk(dir: string): string[] {
  const out: string[] = [];
  if (!fs.existsSync(dir)) return out;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) out.push(...walk(p));
    else out.push(p);
  }
  return out;
}

/** Assert a buffer or string contains none of the secrets. */
function expectNoSecrets(hay: string | Buffer, where: string) {
  const buf = typeof hay === 'string' ? Buffer.from(hay, 'utf8') : hay;
  for (const secret of SECRETS) {
    expect(buf.indexOf(Buffer.from(secret, 'utf8')), `${secret} found in ${where}`).toBe(-1);
  }
}

beforeAll(() => {
  iso = isolated();
  // The transcript lives where Claude Code would put it: $CLAUDE_CONFIG_DIR/projects/<project>/<session>.jsonl
  transcript = writeSession({ mainLines: scriptedLines('priv', steps, `${PROMPT_MARKER} please check the deploy`), sessionId: 'priv-session' });
  const projectDir = path.join(iso.claudeDir, 'projects', 'demo-project');
  fs.mkdirSync(projectDir, { recursive: true });
  fs.copyFileSync(transcript.main, path.join(projectDir, 'priv-session.jsonl'));
});

afterAll(() => {
  cleanupSession(transcript);
  removeIsolated(iso);
});

describe('privacy: export', () => {
  it('analytics export JSON with --items contains no prompt, output or key material', () => {
    const r = runCli(['export', '--items', '--transcript', transcript.main], iso);
    expect(r.status).toBe(0);
    expect(() => JSON.parse(r.stdout)).not.toThrow();
    expectNoSecrets(r.stdout, 'export --items stdout');
  });

  it('a command label that appears in the export is redacted to sk-***', () => {
    const r = runCli(['export', '--items', '--transcript', transcript.main], iso);
    const json = JSON.parse(r.stdout);
    const labels: string[] = (json.items ?? []).map((i: { label?: string }) => i.label ?? '');
    const commandLabels = labels.filter((l) => /echo|npm/.test(l));
    expect(commandLabels.length).toBeGreaterThan(0);
    expect(commandLabels.some((l) => l.includes('sk-***'))).toBe(true);
  });
});

describe('privacy: history ingestion and storage', () => {
  it('history --json output contains no prompt, output or key material', () => {
    const r = runCli(['history', '--json'], iso);
    expect(r.status).toBe(0);
    expectNoSecrets(r.stdout, 'history --json stdout');
  });

  it('nothing under TOKENFERRET_HOME (including the SQLite database) contains the markers or key', () => {
    const files = walk(iso.home);
    expect(files.length, 'history should have written something').toBeGreaterThan(0);
    expect(files.some((f) => f.endsWith('tokenferret.db'))).toBe(true);
    for (const f of files) {
      expectNoSecrets(fs.readFileSync(f), f);
    }
  });
});
