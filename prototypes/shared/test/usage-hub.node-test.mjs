// Tests for the usage hub (shared/usage-hub.mjs) and the line picker and Claude reader it uses.
// Everything is synthetic and lives in a temporary folder that is removed afterwards. No real
// ~/.claude, ~/.codex or ~/.gemini folder is read: every call passes its own homes and an index file.
process.env.TOKENFERRET_COMPANION = 'off';

import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { usageHub, hubForReport, PERIODS } from '../usage-hub.mjs';
import { matchingLines } from '../providers/lines.mjs';
import { claudeFiles, claudeFileRecords } from '../providers/claude.mjs';
import { codexUsageSince } from '../providers/codex.mjs';

const DAY = 864e5;
const HOUR = 36e5;
const here = path.dirname(fileURLToPath(import.meta.url));
const codexFixture = path.join(here, 'fixtures', 'codex', 'switch-session.jsonl');

// A fixed "now": local noon, so "today" (local midnight onwards) holds the same-day requests.
const now = new Date(2026, 11, 18, 12).getTime();

let root; // temp folder for the whole file
const fresh = (name) => fs.mkdtempSync(path.join(root, `${name}-`));

before(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'usage-hub-test-'));
});

after(() => {
  fs.rmSync(root, { recursive: true, force: true });
});

// ---- Synthetic transcript lines -----------------------------------------------------------------

const iso = (t) => new Date(t).toISOString();

/** A usage object shaped like the Anthropic API's, with the cache write split by TTL. */
function usage({ input = 0, cacheRead = 0, cw5m = 0, cw1h = 0, output = 0 } = {}) {
  return {
    input_tokens: input,
    cache_read_input_tokens: cacheRead,
    cache_creation_input_tokens: cw5m + cw1h,
    cache_creation: { ephemeral_5m_input_tokens: cw5m, ephemeral_1h_input_tokens: cw1h },
    output_tokens: output,
  };
}

/** One assistant line (one API request) as Claude Code writes it. */
function assistant({ id, ts, model = 'claude-opus-5-5', u }) {
  return JSON.stringify({
    type: 'assistant',
    timestamp: iso(ts),
    requestId: `req_${id}`,
    message: { id, model, usage: u },
  });
}

const userLine = (ts) => JSON.stringify({ type: 'user', timestamp: iso(ts), message: { role: 'user', content: 'a prompt' } });

/** Writes lines to a file (creating folders), with a fixed mtime. */
function writeJsonl(file, lines, mtime = now - HOUR) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, lines.join('\n') + '\n');
  fs.utimesSync(file, mtime / 1000, mtime / 1000);
}

// The Claude fixture used by the hub tests. Requests (id: tokens = input + cache read + cache writes + output):
//   msg_1  now - 1h    opus   1260   in proj-a/sess-1 (twice: streaming) and again in proj-b/sess-3 (resumed)
//   msg_2  now - 3d    opus    150   in proj-a/sess-1
//   msg_4  now - 2h    opus      2   in proj-a/sess-1/subagents/agent-1 (a subagent)
//   msg_3  now - 20d   haiku    10   in proj-b/sess-2
//   msg_5  now - 40d   opus    ...   in proj-b/sess-2 (must count nowhere)
// Expected: today 1262 tokens / 2 requests; 7 days 1412 / 3; 30 days 1422 / 4.
function makeClaudeHome(name) {
  const claude = path.join(fresh(name), 'claude');
  const m1 = { id: 'msg_1', ts: now - HOUR, u: usage({ input: 10, cacheRead: 1000, cw5m: 200, output: 50 }) };
  const m2 = { id: 'msg_2', ts: now - 3 * DAY, u: usage({ input: 20, cw1h: 100, output: 30 }) };
  const m3 = { id: 'msg_3', ts: now - 20 * DAY, model: 'claude-haiku-5-5', u: usage({ input: 5, output: 5 }) };
  const m4 = { id: 'msg_4', ts: now - 2 * HOUR, u: usage({ input: 1, output: 1 }) };
  const m5 = { id: 'msg_5', ts: now - 40 * DAY, u: usage({ input: 999_999, output: 1 }) };
  writeJsonl(path.join(claude, 'projects', 'proj-a', 'sess-1.jsonl'), [
    userLine(now - 2 * HOUR),
    assistant(m1),
    assistant(m1), // the same message id again (a streamed reply has one line per content block)
    assistant(m2),
  ]);
  writeJsonl(path.join(claude, 'projects', 'proj-a', 'sess-1', 'subagents', 'agent-1.jsonl'), [assistant(m4)]);
  writeJsonl(path.join(claude, 'projects', 'proj-b', 'sess-2.jsonl'), [assistant(m3), assistant(m5)]);
  writeJsonl(path.join(claude, 'projects', 'proj-b', 'sess-3.jsonl'), [assistant(m1)]); // a resumed session copies history
  return claude;
}

const emptyHome = (name) => {
  const d = path.join(fresh(name), 'empty');
  fs.mkdirSync(d, { recursive: true });
  return d;
};

const homesFor = (claude) => ({ claude, codex: emptyHome('codex'), antigravity: emptyHome('agy') });

// ---- 1. matchingLines ---------------------------------------------------------------------------

test('matchingLines returns only lines with a needle, in file order, when two needles interleave', async () => {
  const file = path.join(fresh('lines'), 'log.jsonl');
  const text = ['alpha needle-a 1', 'beta needle-b 2', 'gamma nothing', 'delta needle-a needle-b 3', 'needle-b 4'].join('\n') + '\n';
  fs.writeFileSync(file, text);
  const { lines, end } = await matchingLines(file, ['needle-a', 'needle-b']);
  assert.deepEqual(lines, ['alpha needle-a 1', 'beta needle-b 2', 'delta needle-a needle-b 3', 'needle-b 4']);
  assert.equal(end, Buffer.byteLength(text), 'end is the byte after the last newline');
});

test('matchingLines leaves a half-written last line for the next read', async () => {
  const file = path.join(fresh('partial'), 'log.jsonl');
  const first = 'x needle-a 1\n';
  fs.writeFileSync(file, first + 'partial needle-a');
  const a = await matchingLines(file, ['needle-a']);
  assert.deepEqual(a.lines, ['x needle-a 1']);
  assert.equal(a.end, Buffer.byteLength(first), 'end stops before the unfinished line');

  fs.appendFileSync(file, ' rest\n');
  const b = await matchingLines(file, ['needle-a'], a.end);
  assert.deepEqual(b.lines, ['partial needle-a rest']);
  assert.equal(b.end, fs.statSync(file).size);
});

test('matchingLines lines still JSON.parse when the file has CRLF line endings', async () => {
  const file = path.join(fresh('crlf'), 'log.jsonl');
  const objs = [{ type: 'assistant', n: 1 }, { type: 'user', n: 2 }, { type: 'assistant', n: 3 }];
  fs.writeFileSync(file, objs.map((o) => JSON.stringify(o)).join('\r\n') + '\r\n');
  const { lines } = await matchingLines(file, ['"assistant"']);
  assert.equal(lines.length, 2);
  assert.deepEqual(lines.map((l) => JSON.parse(l).n), [1, 3]);
});

// ---- 2. claudeFileRecords -----------------------------------------------------------------------

test('claudeFileRecords gives one record per message id and skips synthetic, error and user lines', async () => {
  const file = path.join(fresh('records'), 'transcript.jsonl');
  const ts1 = now - HOUR;
  const ts2 = now - 2 * HOUR;
  writeJsonl(file, [
    userLine(ts1),
    JSON.stringify({ type: 'user', timestamp: iso(ts1), message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: 't1', content: 'ok' }] }, toolUseResult: { usage: { input_tokens: 77, output_tokens: 7 } } }),
    assistant({ id: 'msg_1', ts: ts1, u: usage({ input: 10, cacheRead: 1000, cw5m: 200, output: 50 }) }),
    assistant({ id: 'msg_1', ts: ts1, u: usage({ input: 10, cacheRead: 1000, cw5m: 200, output: 50 }) }),
    JSON.stringify({ type: 'assistant', timestamp: iso(ts2), message: { id: 'msg_s', model: '<synthetic>', usage: usage({ input: 4, output: 4 }) } }),
    JSON.stringify({ type: 'assistant', timestamp: iso(ts2), isApiErrorMessage: true, message: { id: 'msg_e', model: 'claude-opus-5-5', usage: usage({ input: 5, output: 5 }) } }),
    assistant({ id: 'msg_2', ts: ts2, model: 'claude-sonnet-5-5', u: usage({ input: 3, output: 4 }) }),
  ]);
  const { records, end } = await claudeFileRecords(file);
  assert.equal(records.length, 2, JSON.stringify(records));
  assert.equal(end, fs.statSync(file).size);

  const [r1, r2] = records;
  assert.equal(r1.id, 'msg_1');
  assert.equal(r1.ts, ts1);
  assert.equal(r1.model, 'claude-opus-5-5');
  assert.equal(r1.input, 10);
  assert.equal(r1.cacheRead, 1000);
  assert.equal(r1.cacheWrite5m, 200);
  assert.equal(r1.cacheWrite1h, 0);
  assert.equal(r1.output, 50);

  assert.equal(r2.id, 'msg_2');
  assert.equal(r2.model, 'claude-sonnet-5-5');
  assert.equal(r2.input, 3);
  assert.equal(r2.output, 4);
});

test('claudeFiles lists transcripts in subagent folders too, with mtime and size', async () => {
  const claude = makeClaudeHome('list');
  const files = (await claudeFiles({ root: claude })).map((f) => path.relative(claude, f.file).split(path.sep).join('/')).sort();
  assert.deepEqual(files, [
    'projects/proj-a/sess-1.jsonl',
    'projects/proj-a/sess-1/subagents/agent-1.jsonl',
    'projects/proj-b/sess-2.jsonl',
    'projects/proj-b/sess-3.jsonl',
  ]);
});

// ---- 3. usageHub with a Claude folder -----------------------------------------------------------

test('usageHub totals Claude per period, counts each message id once, and prices it', async () => {
  const claude = makeClaudeHome('totals');
  const hub = await usageHub({ now, homes: homesFor(claude), indexFile: null });
  assert.deepEqual(hub.tools.map((t) => t.id), ['claude']);
  const c = hub.tools[0];
  assert.equal(c.name, 'Claude');
  assert.equal(c.costed, true);

  assert.deepEqual(c.totals.today, { tokens: 1262, requests: 2, cost: c.totals.today.cost });
  assert.deepEqual({ tokens: c.totals.week.tokens, requests: c.totals.week.requests }, { tokens: 1412, requests: 3 });
  assert.deepEqual({ tokens: c.totals.month.tokens, requests: c.totals.month.requests }, { tokens: 1422, requests: 4 });
  assert.ok(c.totals.today.tokens <= c.totals.week.tokens && c.totals.week.tokens <= c.totals.month.tokens);

  assert.ok(c.totals.month.cost > 0, 'claude-opus-5-5 is priced');
  assert.ok(c.totals.today.cost <= c.totals.week.cost && c.totals.week.cost <= c.totals.month.cost);
});

test('usageHub lists Claude models by tokens, most first', async () => {
  const claude = makeClaudeHome('models');
  const hub = await usageHub({ now, homes: homesFor(claude), indexFile: null });
  const models = hub.tools[0].models;
  assert.deepEqual(models.map((m) => [m.name, m.tokens, m.requests]), [
    ['claude-opus-5-5', 1412, 3],
    ['claude-haiku-5-5', 10, 1],
  ]);
});

// ---- 4. Codex in the hub ------------------------------------------------------------------------

test('usageHub Codex month totals equal codexUsageSince over the same window', async () => {
  const codexHome = fresh('codex-hub');
  // The fixture's events are at 10:00-10:20Z; move its dates to the test's day.
  const text = fs.readFileSync(codexFixture, 'utf8').replaceAll('2026-01-05T', '2026-12-18T');
  const file = path.join(codexHome, 'sessions', '2026', '12', '18', 'rollout-hub.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, text);
  fs.utimesSync(file, (now - HOUR) / 1000, (now - HOUR) / 1000);

  const hub = await usageHub({ now, homes: { claude: emptyHome('no-claude'), codex: codexHome, antigravity: emptyHome('no-agy') }, indexFile: null });
  const codex = hub.tools.find((t) => t.id === 'codex');
  assert.ok(codex, 'Codex has a tool entry');

  const since = now - 30 * DAY;
  const want = await codexUsageSince({ home: codexHome, since });
  assert.ok(want.totals.requests > 0, 'the fixture has counted requests in the window');
  assert.equal(codex.totals.month.requests, want.totals.requests);
  assert.equal(codex.totals.month.tokens, want.totals.input + want.totals.cachedInput + want.totals.output);
  assert.deepEqual(codex.models.map((m) => [m.name, m.requests]).sort(), Object.entries(want.models).map(([n, m]) => [n, m.requests]).sort());
});

// ---- 5. The index -------------------------------------------------------------------------------

test('the index: a first run writes it, an unchanged run reads nothing, an appended request counts once', async () => {
  const claude = makeClaudeHome('index');
  const homes = homesFor(claude);
  const indexFile = path.join(fresh('index-file'), 'nested', 'index.json');

  const r1 = await usageHub({ now, homes, indexFile });
  assert.ok(r1.read > 0, `first run read ${r1.read} files`);
  assert.ok(fs.existsSync(indexFile), 'the index was written');

  const r2 = await usageHub({ now, homes, indexFile });
  assert.equal(r2.read, 0);
  assert.deepEqual(r2.tools[0].totals, r1.tools[0].totals);

  // Append one request to a file and bump its mtime: the next run reads only that file.
  const sess1 = path.join(claude, 'projects', 'proj-a', 'sess-1.jsonl');
  const newer = now - HOUR / 2;
  fs.appendFileSync(sess1, assistant({ id: 'msg_6', ts: newer, u: usage({ input: 7, output: 3 }) }) + '\n');
  fs.utimesSync(sess1, newer / 1000, newer / 1000);

  const r3 = await usageHub({ now, homes, indexFile });
  assert.equal(r3.read, 1);
  const before = r2.tools[0].totals;
  const after = r3.tools[0].totals;
  assert.equal(after.today.requests - before.today.requests, 1);
  assert.equal(after.today.tokens - before.today.tokens, 10, 'the new request adds its 10 tokens and nothing else');
  assert.equal(after.month.requests - before.month.requests, 1);
  assert.deepEqual(r3.tools[0].totals, (await usageHub({ now, homes, indexFile: null })).tools[0].totals);
});

test('the index: a file rewritten smaller is read whole, without double counting', async () => {
  const claude = makeClaudeHome('shrink');
  const homes = homesFor(claude);
  const indexFile = path.join(fresh('shrink-index'), 'index.json');
  await usageHub({ now, homes, indexFile });

  // Rewrite sess-1 so it holds only msg_1: the old msg_2 (3 days ago) and msg_6-style growth must go.
  const sess1 = path.join(claude, 'projects', 'proj-a', 'sess-1.jsonl');
  writeJsonl(sess1, [assistant({ id: 'msg_1', ts: now - HOUR, u: usage({ input: 10, cacheRead: 1000, cw5m: 200, output: 50 }) })]);

  const r = await usageHub({ now, homes, indexFile });
  assert.equal(r.read, 1, 'only the rewritten file is read');
  const c = r.tools[0];
  // msg_1 (also in sess-3, counted once), msg_4 (today) and msg_3 (20 days ago).
  assert.equal(c.totals.today.requests, 2);
  assert.equal(c.totals.today.tokens, 1262);
  assert.equal(c.totals.week.requests, 2);
  assert.equal(c.totals.month.requests, 3);
  assert.equal(c.totals.month.tokens, 1272);
  assert.deepEqual(c, (await usageHub({ now, homes, indexFile: null })).tools[0]);
});

// ---- 6. Missing tools and folders ---------------------------------------------------------------

test('a tool with no files has no entry in tools', async () => {
  const claude = makeClaudeHome('only-claude');
  const hub = await usageHub({ now, homes: homesFor(claude), indexFile: null });
  assert.deepEqual(hub.tools.map((t) => t.id), ['claude']);

  const none = await usageHub({ now, homes: homesFor(emptyHome('none')), indexFile: null });
  assert.deepEqual(none.tools, []);
});

test('usageHub never throws when a home folder does not exist', async () => {
  const base = fresh('missing');
  const hub = await usageHub({
    now,
    indexFile: null,
    homes: { claude: path.join(base, 'no-claude'), codex: path.join(base, 'no-codex'), antigravity: path.join(base, 'no-agy') },
  });
  assert.deepEqual(hub.tools, []);
  assert.deepEqual(hub.periods, PERIODS);
});

// ---- 7. Simulated hub ---------------------------------------------------------------------------

test('usageHub({ simulate: true }) gives three tools in order, each with today <= week <= month', async () => {
  const hub = await usageHub({ simulate: true });
  assert.deepEqual(hub.tools.map((t) => t.id), ['claude', 'codex', 'antigravity']);
  for (const t of hub.tools) {
    assert.ok(t.totals.today.tokens <= t.totals.week.tokens, `${t.id}: today <= week`);
    assert.ok(t.totals.week.tokens <= t.totals.month.tokens, `${t.id}: week <= month`);
  }
  const agy = hub.tools.find((t) => t.id === 'antigravity');
  assert.equal(agy.confidence, 'low');
});

// ---- 8. hubForReport, simulated only ------------------------------------------------------------

test('hubForReport({ simulate: true }) returns the simulated hub', async () => {
  const hub = await hubForReport({ simulate: true, now });
  assert.equal(hub.demo, true);
  assert.deepEqual(hub.tools.map((t) => t.id), ['claude', 'codex', 'antigravity']);
});
