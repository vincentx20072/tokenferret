import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import path from 'node:path';
import { cleanupSession, writeSession, type TestSession } from './fixtures.js';
import { isolated, removeIsolated, runCli, scriptedLines, tmpDir, type Isolated } from './harness.js';
import fs from 'node:fs';

let fixture: TestSession;
let iso: Isolated;
let missingDir: string;

beforeAll(() => {
  fixture = writeSession({
    mainLines: scriptedLines('opts', [{ kind: 'bash', target: 'npm test', output: 'ok' }]),
    sessionId: 'opts-session',
  });
  iso = isolated();
  missingDir = tmpDir('tl-missing-');
});

afterAll(() => {
  cleanupSession(fixture);
  removeIsolated(iso);
  fs.rmSync(missingDir, { recursive: true, force: true });
});

describe('cli options: validation', () => {
  it('export rejects an unknown --format value', () => {
    const r = runCli(['export', '--format', 'xml', '--transcript', fixture.main], iso);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('--format');
  });

  it.each([['abc'], ['0']])('analytics rejects --limit %s', (value) => {
    const r = runCli(['analytics', '--limit', value, '--transcript', fixture.main], iso);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('--limit');
  });

  it('analytics reports a missing transcript', () => {
    const missing = path.join(missingDir, 'does-not-exist.jsonl');
    const r = runCli(['analytics', '--transcript', missing], iso);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('Transcript not found');
  });

  it('removed command "breakdown" exits non-zero', () => {
    const r = runCli(['breakdown'], iso);
    expect(r.status).not.toBe(0);
  });
});

describe('cli options: help', () => {
  it('--help lists aliases and omits the nonexistent --verbose flag', () => {
    const r = runCli(['--help'], iso);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Aliases');
    expect(r.stdout).not.toContain('--verbose');
  });
});
