// Tests for the Antigravity CLI reader. All data is synthetic, built here in os.tmpdir()
// and removed afterwards. Nothing touches the real ~/.gemini folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import {
  antigravityHome,
  listAntigravitySessions,
  readAntigravitySession,
  latestAntigravityLimits,
  antigravityUsageSince,
} from '../providers/antigravity.mjs';

// ---- protobuf encoder (test-only) -----------------------------------------------------------

function varint(n) {
  let x = BigInt(n);
  const out = [];
  do {
    let byte = Number(x & 0x7fn);
    x >>= 7n;
    if (x) byte |= 0x80;
    out.push(byte);
  } while (x);
  return Buffer.from(out);
}
const key = (num, wt) => varint((num << 3) | wt);
const fInt = (num, v) => Buffer.concat([key(num, 0), varint(v)]);
const fBytes = (num, v) => {
  const b = Buffer.isBuffer(v) ? v : Buffer.from(v, 'utf8');
  return Buffer.concat([key(num, 2), varint(b.length), b]);
};

const SEC_BASE = 1797445899; // synthetic epoch seconds (Dec 2026)

function stepMetadata(seconds, nanos = 0, uuids = []) {
  return Buffer.concat([
    fBytes(1, Buffer.concat([fInt(1, seconds), fInt(2, nanos)])),
    ...uuids.map((u) => fBytes(20, u)),
  ]);
}

function genRow({ id, model = 'gemini-test-model', input, output, reasoning = 0, cached = 0 }) {
  const usage = Buffer.concat([
    fInt(2, input),
    fInt(3, output),
    fInt(9, reasoning),
    fInt(10, cached),
    fInt(5, 123456), // unused counter, must be ignored
  ]);
  const gen = Buffer.concat([fBytes(4, usage), fBytes(19, model)]);
  return Buffer.concat([fBytes(1, gen), fBytes(4, id)]);
}

// ---- fixture builders -----------------------------------------------------------------------

function makeHome() {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'agy-test-'));
  fs.mkdirSync(path.join(home, 'conversations'));
  return home;
}

// Writes a conversation DB with steps + gen_metadata. `gens` = [{ row, stepIndex }].
function writeConversation(home, id, { steps = [], gens = [] }) {
  const file = path.join(home, 'conversations', `${id}.db`);
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE steps (idx INTEGER, step_type INTEGER, status INTEGER, metadata BLOB, step_payload BLOB)');
  db.exec('CREATE TABLE gen_metadata (idx INTEGER, data BLOB, size INTEGER)');
  const insStep = db.prepare('INSERT INTO steps (idx, step_type, status, metadata, step_payload) VALUES (?, ?, ?, ?, ?)');
  steps.forEach((s, i) => insStep.run(i, 1, 1, s.metadata, s.payload ?? Buffer.alloc(0)));
  const insGen = db.prepare('INSERT INTO gen_metadata (idx, data, size) VALUES (?, ?, 0)');
  gens.forEach((g, i) => insGen.run(i, g));
  db.close();
  return file;
}

function uuid() {
  return crypto.randomUUID();
}

// ---- tests ----------------------------------------------------------------------------------

test('antigravityHome honours ANTIGRAVITY_HOME and defaults under the user home', () => {
  assert.equal(antigravityHome({ ANTIGRAVITY_HOME: '/x/y' }), '/x/y');
  assert.equal(antigravityHome({}), path.join(os.homedir(), '.gemini', 'antigravity-cli'));
});

test('missing folder yields empty results and never throws', async () => {
  const home = path.join(os.tmpdir(), 'agy-does-not-exist-' + crypto.randomUUID());
  assert.deepEqual(await listAntigravitySessions({ home }), []);
  assert.equal(await latestAntigravityLimits({ home }), null);
  const since = await antigravityUsageSince({ home, since: 0 });
  assert.equal(since.sessions, 0);
  assert.deepEqual(since.totals, { requests: 0, input: 0, cachedInput: 0, output: 0, reasoning: 0 });
});

test('listAntigravitySessions returns newest first, honours limit, ignores -wal/-shm', async () => {
  const home = makeHome();
  try {
    const a = uuid();
    const b = uuid();
    const fa = writeConversation(home, a, {});
    const fb = writeConversation(home, b, {});
    fs.writeFileSync(fa + '-wal', '');
    fs.utimesSync(fa + '-wal', new Date(2026, 11, 1), new Date(2026, 11, 1));
    fs.utimesSync(fa, new Date(2026, 11, 1), new Date(2026, 11, 1));
    fs.utimesSync(fb, new Date(2026, 11, 5), new Date(2026, 11, 5));
    const list = await listAntigravitySessions({ home });
    assert.deepEqual(list.map((s) => s.id), [b, a]);
    assert.equal(list[0].file, fb);
    assert.ok(typeof list[0].mtime === 'number');
    assert.equal((await listAntigravitySessions({ home, limit: 1 })).length, 1);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('readAntigravitySession decodes usage, joins steps for time, subtracts cached input', async () => {
  const home = makeHome();
  try {
    const id = uuid();
    const g1 = uuid();
    const g2 = uuid();
    const g3 = uuid();
    // Two steps; each carries generation UUIDs. Step 1 at t0, step 2 at t0 + 60s (+500ms).
    const file = writeConversation(home, id, {
      steps: [
        { metadata: stepMetadata(SEC_BASE, 0, [g1]), payload: fBytes(114, g1) },
        { metadata: stepMetadata(SEC_BASE + 60, 500_000_000, [g2, g3]) },
      ],
      gens: [
        genRow({ id: g1, model: 'model-a', input: 10258, output: 388, reasoning: 229, cached: 159 }),
        genRow({ id: g2, model: 'model-a', input: 13780, output: 198, reasoning: 130, cached: 68 }),
        genRow({ id: g3, model: 'model-b', input: 3139, output: 351, reasoning: 91, cached: 260 }),
      ],
    });
    const s = await readAntigravitySession(file);
    assert.equal(s.id, id);
    assert.equal(s.confidence, 'low');
    assert.equal(s.limits, null);
    assert.equal(s.startedAt, SEC_BASE * 1000);
    assert.equal(s.endedAt, (SEC_BASE + 60) * 1000 + 500);
    assert.deepEqual(s.models['model-a'], {
      requests: 2,
      input: (10258 - 159) + (13780 - 68),
      cachedInput: 159 + 68,
      output: 388 + 198,
      reasoning: 229 + 130,
    });
    assert.deepEqual(s.models['model-b'], {
      requests: 1,
      input: 3139 - 260,
      cachedInput: 260,
      output: 351,
      reasoning: 91,
    });
    assert.equal(s.totals.requests, 3);
    assert.equal(s.totals.input, s.models['model-a'].input + s.models['model-b'].input);
    assert.equal(s.totals.output, 388 + 198 + 351);
    assert.equal(s.skipped, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('usage with no matching step still counts, with null times and model name kept', async () => {
  const home = makeHome();
  try {
    const id = uuid();
    const file = writeConversation(home, id, {
      steps: [],
      gens: [genRow({ id: uuid(), model: 'orphan-model', input: 100, output: 7 })],
    });
    const s = await readAntigravitySession(file);
    assert.equal(s.startedAt, null);
    assert.equal(s.endedAt, null);
    assert.equal(s.models['orphan-model'].requests, 1);
    assert.equal(s.models['orphan-model'].input, 100);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('truncated or malformed generation blobs are skipped, the rest still counted', async () => {
  const home = makeHome();
  try {
    const g1 = uuid();
    const good = genRow({ id: g1, model: 'model-a', input: 50, output: 5 });
    const truncated = good.subarray(0, good.length - 3);
    const garbage = Buffer.from([0xff, 0xff, 0xff, 0x01]);
    const file = writeConversation(home, uuid(), {
      steps: [{ metadata: stepMetadata(SEC_BASE, 0, [g1]) }],
      gens: [good, truncated, garbage],
    });
    const s = await readAntigravitySession(file);
    assert.equal(s.models['model-a'].requests, 1);
    assert.equal(s.totals.requests, 1);
    assert.equal(s.skipped, 2);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('corrupt, non-database and unknown-schema files return empty results', async () => {
  const home = makeHome();
  try {
    const corrupt = path.join(home, 'conversations', 'corrupt.db');
    fs.writeFileSync(corrupt, 'this is not a sqlite database at all'.repeat(50));
    const s1 = await readAntigravitySession(corrupt);
    assert.equal(s1.totals.requests, 0);
    assert.equal(s1.confidence, 'low');

    const unknownFile = path.join(home, 'conversations', 'unknown.db');
    const db = new DatabaseSync(unknownFile);
    db.exec('CREATE TABLE something_else (a INTEGER)');
    db.close();
    const s2 = await readAntigravitySession(unknownFile);
    assert.equal(s2.totals.requests, 0);
    assert.deepEqual(s2.models, {});

    const absent = await readAntigravitySession(path.join(home, 'conversations', 'nope.db'));
    assert.equal(absent.totals.requests, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('reading never modifies the database file', async () => {
  const home = makeHome();
  try {
    const g1 = uuid();
    const file = writeConversation(home, uuid(), {
      steps: [{ metadata: stepMetadata(SEC_BASE, 0, [g1]) }],
      gens: [genRow({ id: g1, input: 9, output: 1 })],
    });
    const before = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    await readAntigravitySession(file);
    await antigravityUsageSince({ home, since: 0 });
    const after = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    assert.equal(after, before);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('antigravityUsageSince sums only generations at or after `since`', async () => {
  const home = makeHome();
  try {
    const old = uuid();
    const recent = uuid();
    writeConversation(home, uuid(), {
      steps: [
        { metadata: stepMetadata(SEC_BASE - 3600, 0, [old]) },
        { metadata: stepMetadata(SEC_BASE + 10, 0, [recent]) },
      ],
      gens: [
        genRow({ id: old, model: 'model-m', input: 1000, output: 100, cached: 500 }),
        genRow({ id: recent, model: 'model-m', input: 200, output: 20, cached: 50, reasoning: 5 }),
      ],
    });
    const since = (SEC_BASE + 5) * 1000;
    // Make the file look recently modified so it passes the mtime pre-filter.
    const [entry] = await listAntigravitySessions({ home });
    fs.utimesSync(entry.file, new Date(), new Date());

    const r = await antigravityUsageSince({ home, since });
    assert.equal(r.since, since);
    assert.equal(r.sessions, 1);
    assert.equal(r.confidence, 'low');
    assert.deepEqual(r.totals, { requests: 1, input: 150, cachedInput: 50, output: 20, reasoning: 5 });
    assert.equal(r.models['model-m'].requests, 1);

    const none = await antigravityUsageSince({ home, since: 'not a date' });
    assert.equal(none.since, null);
    assert.equal(none.sessions, 0);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});

test('latestAntigravityLimits is null because no quota data exists locally', async () => {
  const home = makeHome();
  try {
    writeConversation(home, uuid(), { gens: [genRow({ id: uuid(), input: 1, output: 1 })] });
    assert.equal(await latestAntigravityLimits({ home, now: Date.now() }), null);
  } finally {
    fs.rmSync(home, { recursive: true, force: true });
  }
});
