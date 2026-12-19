// Tests for the Codex CLI session-log reader. Uses only synthetic fixtures copied into a
// temporary CODEX-like folder, which is removed afterwards.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  codexHome,
  listCodexSessions,
  readCodexSession,
  latestCodexLimits,
  codexUsageSince,
} from '../providers/codex.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const fixtureDir = path.join(here, 'fixtures', 'codex');

let tmpRoot;
let home; // CODEX-like home: <home>/sessions/YYYY/MM/DD/rollout-*.jsonl
let switchFile;
let limitsFile;

// Copy a fixture into the temp home at a dated path and give it a fixed mtime.
function placeFixture(name, dest, mtime) {
  const target = path.join(home, 'sessions', '2026', '01', '05', dest);
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.copyFileSync(path.join(fixtureDir, name), target);
  fs.utimesSync(target, mtime, mtime);
  return target;
}

before(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'codex-test-'));
  home = path.join(tmpRoot, 'codex-home');
  fs.mkdirSync(home, { recursive: true });
  // Mtimes: switch session written at 12:00Z, limits session at 13:30Z (so it is newest).
  switchFile = placeFixture('switch-session.jsonl', 'rollout-switch.jsonl', new Date('2026-01-05T12:00:00Z'));
  limitsFile = placeFixture('limits-session.jsonl', 'rollout-limits.jsonl', new Date('2026-01-05T13:30:00Z'));
});

after(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

test('codexHome honours CODEX_HOME and defaults to ~/.codex', () => {
  assert.equal(codexHome({ CODEX_HOME: '/custom/codex' }), '/custom/codex');
  assert.equal(codexHome({}), path.join(os.homedir(), '.codex'));
});

test('per-model attribution follows turn_context across a model switch', async () => {
  const s = await readCodexSession(switchFile);
  assert.equal(s.id, 'synthetic-session-a');
  assert.equal(s.cwd, 'C:/synthetic/project-a');
  assert.deepEqual(Object.keys(s.models).sort(), ['model-one', 'model-two']);
  assert.equal(s.models['model-one'].requests, 2);
  assert.equal(s.models['model-two'].requests, 1);
  assert.equal(s.models['model-two'].reasoning, 20);
  assert.equal(s.models['model-one'].output, 14);
});

test('cached vs uncached input split; input excludes cached tokens', async () => {
  const s = await readCodexSession(switchFile);
  // A: 100 uncached. B: 500 incl. 400 cached -> 100 uncached. C: 40 incl. 10 cached -> 30 uncached.
  assert.equal(s.totals.input, 230);
  assert.equal(s.totals.cachedInput, 410);
  assert.equal(s.models['model-two'].input, 100);
  assert.equal(s.models['model-two'].cachedInput, 400);
  assert.equal(s.models['model-one'].input, 130);
  assert.equal(s.models['model-one'].cachedInput, 10);
  assert.equal(s.totals.output, 64);
  assert.equal(s.totals.total, 704);
  assert.equal(s.totals.requests, 3);
});

test('null-info and malformed lines are skipped; duplicate totals are not double counted', async () => {
  const s = await readCodexSession(switchFile);
  // 5 token_count lines with info, 1 null-info line, 1 malformed line, 1 exact duplicate of B.
  assert.equal(s.totals.requests, 3);
  assert.equal(s.peakContext, 500);
  assert.equal(s.contextWindow, 200000);
});

test('rate limits come from the latest event, mapped to five-hour and weekly windows', async () => {
  const s = await readCodexSession(switchFile);
  assert.deepEqual(s.rateLimits.fiveHour, {
    usedPct: 55,
    resetsAt: 1767625200 * 1000,
    windowMinutes: 300,
  });
  assert.deepEqual(s.rateLimits.weekly, {
    usedPct: 9,
    resetsAt: 1768176000 * 1000,
    windowMinutes: 10080,
  });
});

test('latestCodexLimits marks a window as reset once its resetsAt is past, and keeps future windows', async () => {
  // Latest rate_limits sit on a null-info event at 10:30Z; they must still win.
  const past = await latestCodexLimits({ home, now: Date.parse('2026-01-05T13:00:00Z') });
  assert.ok(past, 'expected limits');
  assert.equal(past.seenAt, Date.parse('2026-01-05T10:30:00Z'));
  assert.deepEqual(past.fiveHour, {
    usedPct: 0,
    resetsAt: 1767614400 * 1000,
    windowMinutes: 300,
    reset: true,
  });
  assert.deepEqual(past.weekly, {
    usedPct: 21,
    resetsAt: 1768176000 * 1000,
    windowMinutes: 10080,
    reset: false,
  });

  const notYet = await latestCodexLimits({ home, now: Date.parse('2026-01-05T11:00:00Z') });
  assert.equal(notYet.fiveHour.reset, false);
  assert.equal(notYet.fiveHour.usedPct, 85);
});

test('listCodexSessions returns newest first with id and cwd, honouring limit', async () => {
  const list = await listCodexSessions({ home });
  assert.equal(list.length, 2);
  assert.equal(list[0].id, 'synthetic-session-b');
  assert.equal(list[0].cwd, 'C:/synthetic/project-b');
  assert.equal(list[1].id, 'synthetic-session-a');
  assert.equal(list[1].file, switchFile);
  const one = await listCodexSessions({ home, limit: 1 });
  assert.equal(one.length, 1);
});

test('codexUsageSince filters events by timestamp across sessions modified since then', async () => {
  const r = await codexUsageSince({ home, since: Date.parse('2026-01-05T10:04:00Z') });
  // Counted: B (10:05, duplicate at 10:05:30 skipped) and C (10:20). A at 10:01 is excluded.
  assert.equal(r.totals.requests, 2);
  assert.equal(r.totals.input, 130);
  assert.equal(r.totals.cachedInput, 410);
  assert.equal(r.totals.output, 54);
  assert.equal(r.totals.total, 594);
  assert.deepEqual(r.models['model-one'], {
    requests: 1, input: 30, cachedInput: 10, cacheWrite: 0, output: 4, reasoning: 0,
  });
  assert.equal(r.models['model-two'].requests, 1);
  assert.equal(r.sessions, 1); // the limits session has no events at or after 10:04
});

test('missing folder: empty list, null limits, zero usage', async () => {
  const missing = path.join(tmpRoot, 'does-not-exist');
  assert.deepEqual(await listCodexSessions({ home: missing }), []);
  assert.equal(await latestCodexLimits({ home: missing }), null);
  const r = await codexUsageSince({ home: missing, since: 0 });
  assert.equal(r.totals.requests, 0);
  assert.deepEqual(r.models, {});
});
