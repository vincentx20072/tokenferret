import test from 'node:test';
import assert from 'node:assert/strict';
import { line } from '../statusline.mjs';

const strip = (s) => s.replace(/\x1b\[[0-9;]*m/g, '');
const NOW = Date.UTC(2026, 11, 18, 12, 0, 0);
const inSecs = (min) => (NOW + min * 60000) / 1000;
const MIN = 60000;

const live = (fiveUsed, resetMin, extra = {}) => ({
  cost: { total_cost_usd: 8.51 },
  rate_limits: {
    five_hour: { used_percentage: fiveUsed, resets_at: inSecs(resetMin) },
    seven_day: { used_percentage: 12 },
  },
  ...extra,
});
// Every call passes snapshot, rate and today, so nothing reads ~/.tokenferret or the spend file.
const run = (input, overrides = {}) =>
  strip(line(input, NOW, { snapshot: null, rate: null, today: 8.51, ...overrides }));

test('live limits: usage, then pace, then spend', () => {
  const out = run(live(41, 130), { rate: { pctPerHour: 14, etaMs: 4 * 3600000 } });
  assert.equal(
    out,
    '⦿ Ferret │ usage 5h ▰▰▰▱▱▱▱▱ 41% · resets in 2h 10m · week 12% │ pace +14%/h, lasts to reset │ spend $8.51 session',
  );
  const [usage, pace, spend] = [out.indexOf('usage'), out.indexOf('pace'), out.indexOf('spend')];
  assert.ok(usage > 0 && usage < pace && pace < spend);
});

test('today appears only when it exceeds the session cost', () => {
  const out = run(live(41, 130), { today: 23.4, rate: null });
  assert.match(out, /spend \$8\.51 session · \$23\.40 today$/);
});

test('reset times use plain units', () => {
  assert.match(run(live(10, 45)), /resets in 45m/);
  assert.match(run(live(10, 3 * 1440 + 4 * 60)), /resets in 3d 4h/);
});

test('snapshot fallback shows the reading with its age', () => {
  const snapshot = {
    capturedAt: NOW - 12 * MIN,
    fiveHour: { usedPct: 41, resetsAt: NOW + 130 * MIN },
    sevenDay: { usedPct: 12 },
  };
  const out = run({ cost: { total_cost_usd: 8.51 } }, { snapshot });
  assert.match(out, /^⦿ Ferret │ usage 5h ▰▰▰▱▱▱▱▱ 41% · resets in 2h 10m · week 12% · 12m ago │ pace –/);
});

test('snapshot whose five-hour window has reset says so', () => {
  const snapshot = { capturedAt: NOW - 3 * 3600000, fiveHour: { usedPct: 80, resetsAt: NOW - 1000 } };
  const out = run({}, { snapshot });
  assert.match(out, /usage 5h 0% · reset since last reading/);
  assert.doesNotMatch(out, /80%/);
});

test('no limits and no snapshot: after your first reply, never a token count', () => {
  const out = run({ cost: { total_cost_usd: 1 } });
  assert.match(out, /^⦿ Ferret │ usage after your first reply │ pace – │ spend \$1\.00 session/);
  assert.doesNotMatch(out, /tokens/);
  assert.doesNotMatch(out, /\d+%/);
});

test('pace green when the limit lasts to the reset', () => {
  const raw = line(live(41, 130), NOW, { snapshot: null, today: 8.51, rate: { pctPerHour: 14, etaMs: 4 * 3600000 } });
  assert.ok(raw.includes('\x1b[38;2;123;196;127m+14%/h, lasts to reset'));
});

test('pace amber when the limit comes in 30 minutes or more, red under 30 minutes', () => {
  const amber = line(live(78, 170), NOW, { snapshot: null, today: 8.51, rate: { pctPerHour: 30, etaMs: 44 * MIN } });
  assert.ok(amber.includes('\x1b[38;2;230;160;70m+30%/h, limit in 44m'));
  const red = line(live(90, 170), NOW, { snapshot: null, today: 8.51, rate: { pctPerHour: 50, etaMs: 20 * MIN } });
  assert.ok(red.includes('\x1b[38;2;220;90;80m+50%/h, limit in 20m'));
});

test('pace is dim when there is no rate yet', () => {
  const raw = line(live(41, 130), NOW, { snapshot: null, today: 8.51, rate: null });
  assert.ok(raw.includes('\x1b[2mpace –'));
  assert.match(strip(raw), /pace –/);
});

test('context shown only at 80% or more, amber then red', () => {
  const base = { cost: { total_cost_usd: 1 } };
  assert.doesNotMatch(run({ ...base, context_window: { used_percentage: 79 } }), /context/);
  assert.match(run({ ...base, context_window: { used_percentage: 80 } }), /│ context 80%$/);
  const red = line({ ...base, context_window: { used_percentage: 91 } }, NOW, { snapshot: null, rate: null, today: 1 });
  assert.ok(red.includes('\x1b[38;2;220;90;80mcontext 91%'));
});

test('no cache segment', () => {
  const out = run({ ...live(41, 130), transcript_path: '/nonexistent/x.jsonl', session_id: 'abc' });
  assert.doesNotMatch(out, /cache/);
});

test('exactly three parts after the label, plus context when shown', () => {
  const out = run(live(41, 130), { rate: { pctPerHour: 14, etaMs: 4 * 3600000 } });
  assert.equal(out.split(' │ ').length, 4);
});

test('malformed input does not throw and still prints a line', () => {
  const inputs = [null, 42, 'text', [], { rate_limits: 'x' }, { rate_limits: { five_hour: { used_percentage: 'high' } } }, { cost: { total_cost_usd: 'x' } }, { context_window: null }];
  for (const input of inputs) {
    const out = strip(line(input, NOW, { snapshot: null, rate: null, today: 0 }));
    assert.match(out, /^⦿ Ferret │ usage /);
    assert.doesNotMatch(out, /NaN|undefined/);
  }
  assert.doesNotThrow(() => line(undefined, NOW, {}));
  assert.doesNotThrow(() => line({ rate_limits: { five_hour: { used_percentage: 10, resets_at: 'soon' } } }, NOW, { snapshot: null, rate: null }));
});

test('another tool’s limit joins the usage part only when it is at least half used', () => {
  const others = [
    { name: 'codex', window: '5h', usedPct: 62 },
    { name: 'codex', window: 'wk', usedPct: 99 },
  ];
  const out = run(live(41, 130), { others });
  assert.match(out, /week \d+% · codex wk 99% │ pace/);
  assert.doesNotMatch(out, /codex 5h/);
  assert.doesNotMatch(run(live(41, 130), { others: [{ name: 'codex', window: 'wk', usedPct: 30 }] }), /codex/);
  assert.match(run({ cost: { total_cost_usd: 1 } }, { others }), /^⦿ Ferret │ usage after your first reply · codex wk 99% │/);
});
