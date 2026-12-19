// Tests for the waste finder (shared/waste.mjs). Every session here is synthetic: built in the test, with
// fake prices, and at most one temporary .jsonl file in os.tmpdir() for the transcript text scan.
process.env.TOKENFERRET_COMPANION = 'off';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { scanWaste } from '../waste.mjs';

// ---- Fixtures -----------------------------------------------------------------------------------

const T0 = Date.UTC(2026, 0, 1, 10);
const at = (sec) => T0 + sec * 1000;

// Fake prices, dollars per million tokens. 200,000 output tokens at 5 $/M = $1 exactly.
const lib = { requestRates: () => ({ input: 1, cacheWrite5m: 1.25, cacheWrite1h: 2, cacheRead: 0.1, output: 5 }) };

const ZERO = { input: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0 };

/** An API request costing `output`/5 dollars (plus input at $1/M). */
function req(key, sec, { output = 200_000, input = 0, thread = 'main' } = {}) {
  return { key, messageId: key, timestamp: at(sec), model: 'claude-opus-5-5', usage: { ...ZERO, input, output }, thread, webSearchRequests: 0, webFetchRequests: 0, hadThinking: false };
}
const rq = (r) => ({ type: 'request', request: r });
const ev = (item) => ({ type: 'item', item });
const userTurn = (sec) => ({ type: 'user-turn', timestamp: at(sec) });
const compaction = (sec) => ({ type: 'compaction', timestamp: at(sec) });

/** A tool result (ContextItem). `o` sets any field; estTokens is what the scan reads when no impact is given. */
function item(id, sec, o = {}) {
  return { id, thread: 'main', category: 'tool.read', label: '', tool: 'Read', chars: 0, estTokens: 100, timestamp: at(sec), ...o };
}

/** The ItemImpact the engine would report for an item (cost is the item's own cost). */
function impactOf(it, over = {}) {
  return { id: it.id, thread: it.thread, category: it.category, label: it.label, tool: it.tool, groupKey: '', filePath: it.filePath, tokens: it.estTokens, calibrated: false, introducedAt: it.timestamp, timestamp: it.timestamp, inclusions: 1, cumulative: 0, cacheRead: 0, cacheWrite: 0, uncached: 0, cost: 0, fingerprint: it.fingerprint, ...over };
}

const thread = (id, timeline, o = {}) => ({ id, isSubagent: false, timeline, ...o });

/** A SessionModel with the requests collected from the timelines. */
function session(threads, o = {}) {
  const requests = threads.flatMap((t) => t.timeline.filter((e) => e.type === 'request').map((e) => e.request));
  return { agent: 'claude-code', sessionId: 'synthetic', project: 'synthetic', files: [], versions: [], startTime: at(0), endTime: at(3600), threads, requests, userPrompts: 0, toolCalls: 0, toolCallsByName: {}, subagentCalls: 0, compactions: 0, malformedLines: 0, duplicateLines: 0, skippedSyntheticMessages: 0, apiErrors: 0, ...o };
}

/** The analytics object: one impact per item in the timelines, with optional per-id overrides and rebuilds. */
function analyticsFor(threads, { impact = {}, rebuilds = [] } = {}) {
  const items = threads.flatMap((t) => t.timeline).filter((e) => e.type === 'item').map((e) => impactOf(e.item, impact[e.item.id]));
  return { items, cache: { rebuilds }, repeatedReads: [] };
}

function scan(threads, { files, impact, rebuilds, extras } = {}) {
  return scanWaste(session(threads, { files: files ?? [] }), analyticsFor(threads, { impact, rebuilds }), lib, extras ?? {});
}

const ofKind = (rows, kind) => rows.filter((r) => r.kind === kind);

// ---- Duplicate reads ----------------------------------------------------------------------------

test('an unchanged re-read in the same context is a reread row, costed at its request share', () => {
  const r = scan([
    thread('main', [
      rq(req('r1', 1)),
      ev(item(1, 2, { label: 'src/a.ts', filePath: 'src/a.ts', fingerprint: 'f1' })),
      rq(req('r2', 3)),
      ev(item(2, 4, { label: 'src/a.ts', filePath: 'src/a.ts', fingerprint: 'f1' })),
    ]),
  ]);
  const rows = ofKind(r.wasted, 'reread');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].count, 1);
  assert.equal(rows[0].where, 'src/a.ts');
  assert.equal(rows[0].cost, 1, 'the re-read request cost $1 and it was the only tool call in it');
  assert.equal(ofKind(r.wasted, 'compaction-reread').length, 0);
});

test('a re-read whose content changed is not waste', () => {
  const r = scan([
    thread('main', [
      rq(req('r1', 1)),
      ev(item(1, 2, { label: 'src/a.ts', filePath: 'src/a.ts', fingerprint: 'f1' })),
      rq(req('r2', 3)),
      ev(item(2, 4, { label: 'src/a.ts', filePath: 'src/a.ts', fingerprint: 'f2' })),
    ]),
  ]);
  assert.equal(ofKind(r.wasted, 'reread').length, 0);
  assert.equal(ofKind(r.wasted, 'compaction-reread').length, 0);
});

test('an unchanged read after a compaction is a compaction-reread row, not a reread', () => {
  const r = scan([
    thread('main', [
      rq(req('r1', 1)),
      ev(item(1, 2, { label: 'src/a.ts', filePath: 'src/a.ts', fingerprint: 'f1' })),
      compaction(3),
      rq(req('r2', 4)),
      ev(item(2, 5, { label: 'src/a.ts', filePath: 'src/a.ts', fingerprint: 'f1' })),
    ]),
  ]);
  assert.equal(ofKind(r.wasted, 'compaction-reread').length, 1);
  assert.equal(ofKind(r.wasted, 'compaction-reread')[0].where, 'src/a.ts');
  assert.equal(ofKind(r.wasted, 'reread').length, 0);
});

// ---- Repeated commands --------------------------------------------------------------------------

test('the same command with the same output, over 300 tokens, is a repeat-command row', () => {
  const r = scan([
    thread('main', [
      rq(req('r1', 1)),
      ev(item(1, 2, { tool: 'Bash', label: 'npm test', fingerprint: 'x', estTokens: 500 })),
      rq(req('r2', 3)),
      ev(item(2, 4, { tool: 'Bash', label: 'npm test', fingerprint: 'x', estTokens: 500 })),
    ]),
  ]);
  const rows = ofKind(r.wasted, 'repeat-command');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].where, 'npm test');
  assert.equal(rows[0].count, 1);
});

test('the same command with a tiny output (under 300 tokens) is not waste', () => {
  const r = scan([
    thread('main', [
      rq(req('r1', 1)),
      ev(item(1, 2, { tool: 'Bash', label: 'echo ok', fingerprint: 'x', estTokens: 40 })),
      rq(req('r2', 3)),
      ev(item(2, 4, { tool: 'Bash', label: 'echo ok', fingerprint: 'x', estTokens: 40 })),
    ]),
  ]);
  assert.equal(ofKind(r.wasted, 'repeat-command').length, 0);
});

// ---- Error loops and failed edits ---------------------------------------------------------------

const bash = (id, sec, label, isError) => ev(item(id, sec, { tool: 'Bash', label, isError, fingerprint: `fp${id}` }));

test('three failures of the same command, then a success, is one error-loop row that passed', () => {
  const r = scan([
    thread('main', [
      rq(req('r1', 1)), bash(1, 2, 'npm test', true),
      rq(req('r2', 3)), bash(2, 4, 'npm test', true),
      rq(req('r3', 5)), bash(3, 6, 'npm test', true),
      rq(req('r4', 7)), bash(4, 8, 'npm test', false),
    ]),
  ]);
  const rows = ofKind(r.wasted, 'error-loop');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].passed, true);
  assert.equal(rows[0].count, 3);
  assert.equal(rows[0].where, 'npm test');
});

test('two failures followed by a success is not an error loop', () => {
  const r = scan([
    thread('main', [
      rq(req('r1', 1)), bash(1, 2, 'npm test', true),
      rq(req('r2', 3)), bash(2, 4, 'npm test', true),
      rq(req('r3', 5)), bash(3, 6, 'npm test', false),
    ]),
  ]);
  assert.equal(ofKind(r.wasted, 'error-loop').length, 0);
});

test('failures that never get a success are an error loop with passed: false', () => {
  const r = scan([
    thread('main', [
      rq(req('r1', 1)), bash(1, 2, 'npm run build', true),
      rq(req('r2', 3)), bash(2, 4, 'npm run build', true),
      rq(req('r3', 5)), bash(3, 6, 'npm run build', true),
    ]),
  ]);
  const rows = ofKind(r.wasted, 'error-loop');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].passed, false);
  assert.equal(rows[0].count, 3);
});

test('failed edits are grouped by file', () => {
  const edit = (id, sec, file) => ev(item(id, sec, { tool: 'Edit', label: file, filePath: file, isError: true }));
  const r = scan([
    thread('main', [
      rq(req('r1', 1)), edit(1, 2, 'src/b.ts'),
      rq(req('r2', 3)), edit(2, 4, 'src/b.ts'),
      rq(req('r3', 5)), edit(3, 6, 'src/c.ts'),
    ]),
  ]);
  const rows = ofKind(r.wasted, 'failed-edit');
  assert.equal(rows.length, 2);
  const b = rows.find((x) => x.where === 'src/b.ts');
  const c = rows.find((x) => x.where === 'src/c.ts');
  assert.equal(b.count, 2);
  assert.equal(c.count, 1);
});

test('a request with two tool calls charges each call half its cost', () => {
  // The request costs 400,000 output tokens = $2. Its two calls are a failed Edit and a good Read.
  const edit = item(1, 2, { tool: 'Edit', label: 'src/d.ts', filePath: 'src/d.ts', isError: true });
  const read = item(2, 2.5, { label: 'src/e.ts', filePath: 'src/e.ts', fingerprint: 'fe' });
  const r = scan([
    thread('main', [rq(req('r1', 1, { output: 400_000 })), ev(edit), ev(read)]),
  ]);
  const rows = ofKind(r.wasted, 'failed-edit');
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cost, 1, 'half of $2');
});

// ---- Cache rebuilds -----------------------------------------------------------------------------

test('a cache rebuild after an idle gap is an idle-rebuild row, costed at the cache-write rate', () => {
  const extras = {
    types: {
      input: { tokens: 0, cost: 0 },
      cacheWrite5m: { tokens: 1_000_000, cost: 1.25 }, // $1.25 per million: 1.25e-6 a token
      cacheWrite1h: { tokens: 0, cost: 0 },
      cacheRead: { tokens: 0, cost: 0 },
      output: { tokens: 0, cost: 0 },
    },
  };
  const rebuilds = [
    { requestIndex: 1, timestamp: at(10), thread: 'main', rebuiltTokens: 400_000, likelyCause: 'cache expired after an idle gap', evidence: 'strong' },
    { requestIndex: 2, timestamp: at(20), thread: 'main', rebuiltTokens: 999_999, likelyCause: 'compaction (the conversation was summarised)', evidence: 'strong' },
  ];
  const r = scan([thread('main', [rq(req('r1', 1))])], { rebuilds, extras });
  const rows = ofKind(r.wasted, 'idle-rebuild');
  assert.equal(rows.length, 1, 'only the rebuild whose cause mentions expiry');
  assert.equal(rows[0].tokens, 400_000);
  assert.ok(Math.abs(rows[0].cost - 0.5) < 1e-9, `expected $0.50, got ${rows[0].cost}`);
});

// ---- Agent tree ---------------------------------------------------------------------------------

test('the agent tree: main thread plus two subagents, costs, start-up, slowest, and a shared read', () => {
  const sub = (id, agentType, description, timeline) => thread(id, timeline, { isSubagent: true, agentType, description });
  const threads = [
    thread('main', [rq(req('rm', 0))]),
    sub('agent-a', 'Explore', 'find the tests', [
      rq(req('a1', 1, { input: 5000, thread: 'agent-a' })),
      ev(item(1, 2, { thread: 'agent-a', label: 'src/shared.ts', filePath: 'src/shared.ts', fingerprint: 'fs' })),
      rq(req('a2', 3, { thread: 'agent-a' })),
    ]),
    sub('agent-b', 'general-purpose', 'check the docs', [
      rq(req('b1', 12, { thread: 'agent-b' })),
      ev(item(2, 13, { thread: 'agent-b', label: 'src/shared.ts', filePath: 'src/shared.ts', fingerprint: 'fs' })),
      rq(req('b2', 40, { thread: 'agent-b' })),
    ]),
  ];
  const r = scan(threads, { impact: { 1: { cost: 0.1 }, 2: { cost: 0.3 } } });
  const { nodes, shared, sharedCost } = r.agents;

  assert.equal(nodes.length, 3);
  const main = nodes.find((n) => n.id === 'main');
  assert.equal(main.parent, null);
  assert.equal(main.name, 'Main thread');

  const a = nodes.find((n) => n.id === 'agent-a');
  assert.equal(a.parent, 'main');
  assert.equal(a.name, 'Explore');
  assert.equal(a.task, 'find the tests');
  assert.equal(a.requests, 2);
  assert.equal(a.startTokens, 5000, 'the first request\'s prompt size');
  assert.ok(Math.abs(a.cost - 2.005) < 1e-9, `cost ${a.cost}`);
  assert.ok(!a.slowest);

  const b = nodes.find((n) => n.id === 'agent-b');
  assert.equal(b.slowest, true, 'agent-b ran 28 s, agent-a 2 s');

  assert.equal(shared.length, 1);
  assert.equal(shared[0].where, 'src/shared.ts');
  assert.equal(shared[0].agents, 2);
  assert.ok(Math.abs(shared[0].cost - 0.3) < 1e-9, 'the second reader pays for its own read');
  assert.ok(Math.abs(sharedCost - 0.3) < 1e-9);
});

// ---- Transcript text scan -----------------------------------------------------------------------

test('transcript text: an interruption, a rejected tool call and a correction are found, with the right costs', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenferret-waste-'));
  const file = path.join(dir, 'session.jsonl');
  const iso = (sec) => new Date(at(sec)).toISOString();
  const lines = [
    JSON.stringify({ type: 'user', timestamp: iso(0), message: { role: 'user', content: 'add a test for the form' } }),
    JSON.stringify({ type: 'user', timestamp: iso(2), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 'tu-edit-1', is_error: true, content: "The user doesn't want to proceed with this tool use." }] } }),
    JSON.stringify({ type: 'user', timestamp: iso(4), message: { role: 'user', content: [{ type: 'text', text: '[Request interrupted by user]' }] } }),
    JSON.stringify({ type: 'user', timestamp: iso(7), message: { role: 'user', content: 'no, keep the old validation and just add the check' } }),
    JSON.stringify({ type: 'user', isSidechain: true, timestamp: iso(8), message: { role: 'user', content: 'no, a subagent prompt' } }),
  ].join('\n');
  fs.writeFileSync(file, lines + '\n');
  try {
    const threads = [
      thread('main', [
        userTurn(0),
        rq(req('r1', 1)),
        ev(item(1, 2, { tool: 'Edit', label: 'src/x.ts', filePath: 'src/x.ts', isError: true, toolUseId: 'tu-edit-1' })),
        rq(req('r2', 3)),
        userTurn(5),
        rq(req('r3', 6)),
      ]),
    ];
    const r = scan(threads, { files: [file] });

    const interrupted = ofKind(r.wasted, 'interrupted');
    assert.equal(interrupted.length, 1);
    assert.equal(interrupted[0].count, 1);
    assert.ok(Math.abs(interrupted[0].cost - 2) < 1e-9, 'r1 and r2 both fall between the turn start and the stop');

    const rejected = ofKind(r.wasted, 'rejected');
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].count, 1);
    assert.ok(Math.abs(rejected[0].cost - 1) < 1e-9, 'the rejected Edit shared r1 alone');

    const corrections = ofKind(r.leaner, 'correction');
    assert.equal(corrections.length, 1, 'the sidechain prompt is ignored');
    assert.equal(corrections[0].confidence, 'low');
    assert.ok(corrections[0].where.startsWith('“no, keep the old validation'));
    assert.ok(Math.abs(corrections[0].cost - 1) < 1e-9, 'the request after the last turn before the correction');

    assert.equal(r.scanned.interrupted, 1);
    assert.equal(r.scanned.prompts, 2, 'the normal prompt and the correction; not the stop or the rejection');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---- Ordering -----------------------------------------------------------------------------------

test('wasted and leaner rows are sorted by cost, most first', () => {
  const edit = (id, sec, file) => ev(item(id, sec, { tool: 'Edit', label: file, filePath: file, isError: true }));
  const threads = [
    thread('main', [
      rq(req('r1', 1, { output: 1_000_000 })), // $5
      ev(item(1, 2, { label: 'src/cheap.ts', filePath: 'src/cheap.ts', fingerprint: 'c' })),
      rq(req('r2', 3, { output: 1_000_000 })),
      ev(item(2, 4, { label: 'src/cheap.ts', filePath: 'src/cheap.ts', fingerprint: 'c' })), // reread, $5
      rq(req('r3', 5, { output: 100_000 })), // $0.5
      edit(3, 6, 'src/d.ts'),
      rq(req('r4', 7, { output: 300_000 })), // $1.5
      edit(4, 8, 'src/e.ts'),
      edit(5, 9, 'src/e.ts'),
      rq(req('r5', 10, { output: 200_000 })),
    ]),
  ];
  const r = scan(threads);
  assert.ok(r.wasted.length >= 2);
  for (let i = 1; i < r.wasted.length; i++) assert.ok(r.wasted[i - 1].cost >= r.wasted[i].cost, `wasted[${i - 1}] before wasted[${i}]`);
  for (let i = 1; i < r.leaner.length; i++) assert.ok(r.leaner[i - 1].cost >= r.leaner[i].cost, `leaner[${i - 1}] before leaner[${i}]`);
});
