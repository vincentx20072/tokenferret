// Tests for the report model (shared/report-model.mjs), built from the engine's demo path only:
// no transcript is read. The demo's numbers are made up; these tests check the shape and the rules.
process.env.TOKENFERRET_COMPANION = 'off';

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildModel, toMarkdown, planUsage, providerUsage } from '../report-model.mjs';
import { pct } from '../format.mjs';

const engine = await import('../engine.mjs');
const demo = await engine.analyse({ simulate: true });
const pool = await engine.pooled({ limit: 3, simulate: true });
const usage = planUsage(Date.now(), { simulate: true });
const providers = await providerUsage({ simulate: true });

const model = buildModel(demo, { ...usage, providers });
const section = (m, id) => m.sections.find((s) => s.id === id);
const blocksOf = (m, id) => section(m, id)?.blocks ?? [];

// ---- Sections -----------------------------------------------------------------------------------

test('brief sections are usage, waste, context and agents; detail sections follow', () => {
  const brief = model.sections.filter((s) => s.level === 'brief').map((s) => s.id);
  const detail = model.sections.filter((s) => s.level === 'detail').map((s) => s.id);
  assert.deepEqual(brief, ['usage', 'waste', 'context', 'agents']);
  assert.deepEqual(detail, ['waste-all', 'leaner', 'cost', 'cache', 'context-detail', 'agents-detail']);
});

test('no "Token types" section or heading exists anywhere in the model', () => {
  const titles = model.sections.map((s) => s.title);
  assert.ok(!titles.some((t) => /token types/i.test(t)), `titles: ${titles.join(', ')}`);
  assert.ok(!/token types/i.test(JSON.stringify(model)), 'no block or subhead mentions it either');
});

// ---- Headline and tiles -------------------------------------------------------------------------

test('the headline names the waste share', () => {
  const share = pct(model.waste.share);
  assert.ok(model.headline.startsWith(share), `headline: ${model.headline}`);
  assert.ok(model.headline.includes('bought nothing'));
  assert.ok(model.waste.cost > 0);
});

test('the tiles are spent, wasted, 5h limit left, cache hits and to fix, with no token count', () => {
  assert.deepEqual(model.tiles.map((t) => t.label), ['spent', 'wasted', '5h limit left', 'cache hits', 'to fix']);
  assert.equal(model.tiles[2].value, usage.fiveHour.left);
  assert.ok(!model.tiles.some((t) => /token/i.test(t.label)));
});

// ---- Usage --------------------------------------------------------------------------------------

test('the usage section has Codex limit bars, an \'All your AI tools\' table per tool, and the models detail', async () => {
  const { usageHub } = await import('../usage-hub.mjs');
  const hub = await usageHub({ simulate: true });
  const m = buildModel(demo, { ...usage, providers, hub });

  const bars = blocksOf(m, 'usage').find((b) => b.kind === 'bars').rows.map((r) => r.label);
  assert.ok(bars.includes('Codex · 5-hour'), bars.join(', '));
  assert.ok(bars.includes('Codex · weekly'), bars.join(', '));

  const usageBlocks = blocksOf(m, 'usage');
  const subhead = usageBlocks.findIndex((b) => b.kind === 'subhead' && b.text === 'All your AI tools');
  assert.ok(subhead >= 0, 'an \'All your AI tools\' subhead exists');
  const table = usageBlocks.slice(subhead + 1).find((b) => b.kind === 'table');
  assert.ok(table, 'a table follows the subhead');
  assert.deepEqual(table.rows.map((r) => r[0]), ['Claude', 'Codex', 'Antigravity']);
  assert.deepEqual(table.columns.map((c) => c.label).slice(0, 4), ['Tokens used', 'Today', '7 days', '30 days']);
  assert.ok(table.columns.some((c) => c.label === 'Limit used'), 'a Limit used column exists');
  const note = usageBlocks.find((b) => b.kind === 'text' && b.text.includes('Claude at API prices'));
  assert.ok(note, 'a dim note mentions Claude at API prices');
  assert.equal(note.tone, 'dim');

  const models = m.sections.find((s) => s.id === 'usage-models');
  assert.ok(models, 'the usage-models detail section exists');
  const modelRows = models.blocks.find((b) => b.kind === 'table').rows;
  for (const t of hub.tools) {
    for (const mod of t.models) assert.ok(modelRows.some((r) => r[0] === t.name && r[1] === mod.name.replace(/^claude-/, '')), `${t.name} ${mod.name} is listed`);
  }

  const pending = buildModel(demo, { ...usage, providers, hub: { pending: true, periods: [], tools: [] } });
  const texts = blocksOf(pending, 'usage').filter((b) => b.kind === 'text').map((b) => b.text);
  assert.ok(texts.some((t) => t.includes('for the first time')), texts.join(' | '));
});

test('the usage section shows "no reading yet" when plan usage is unavailable', () => {
  const m = buildModel(demo, { available: false, note: 'x' });
  const row = blocksOf(m, 'usage').filter((b) => b.kind === 'kv').flatMap((b) => b.rows).find((r) => r.label === 'Claude limits');
  assert.ok(row, 'a Claude limits row exists');
  assert.equal(row.value, 'no reading yet');
  assert.equal(row.note, 'x');
  assert.equal(m.tiles[2].label, 'per prompt', 'without a limit reading the tile falls back to per-prompt cost');
});

// ---- Findings -----------------------------------------------------------------------------------

test('the demo has derived findings for its error loop and its failed edits', () => {
  const ids = model.findings.map((f) => f.id);
  assert.ok(ids.some((id) => id.startsWith('error-loop:')), ids.join(', '));
  assert.ok(ids.includes('failed-edits'), ids.join(', '));
});

test('findings are sorted by score, highest first', () => {
  for (let i = 1; i < model.findings.length; i++) {
    assert.ok(model.findings[i - 1].score >= model.findings[i].score, `${model.findings[i - 1].id} before ${model.findings[i].id}`);
  }
});

test('error-loop findings never get tool suggestions', () => {
  const loops = model.findings.filter((f) => f.id.startsWith('error-loop'));
  assert.ok(loops.length >= 1);
  for (const f of loops) assert.deepEqual(f.tools, []);
});

test('the re-read finding in the demo suggests tools, each with a link', () => {
  const f = model.findings.find((x) => x.id === 'demo-large-file-rereads');
  assert.ok(f, 'the engine finding is present');
  assert.ok(f.tools.length > 0);
  for (const t of f.tools) assert.match(t.url, /^https:\/\/github\.com\//);
});

test('without re-read waste in the scan, the re-read finding gets no tools but still exists', () => {
  const copy = structuredClone(demo);
  const ws = copy.extras.wasteScan;
  ws.wasted = ws.wasted.filter((r) => r.kind !== 'reread' && r.kind !== 'compaction-reread');
  const m = buildModel(copy, usage);
  const f = m.findings.find((x) => x.id === 'demo-large-file-rereads');
  assert.ok(f, 'the engine finding still exists');
  assert.deepEqual(f.tools, []);
});

// ---- Context and agents -------------------------------------------------------------------------

test('the context section has a spark with max, threshold and compaction marks', () => {
  const spark = blocksOf(model, 'context').find((b) => b.kind === 'spark');
  assert.ok(spark, 'spark block present');
  assert.equal(spark.max, 200_000);
  assert.equal(spark.threshold, 0.8);
  assert.ok(Array.isArray(spark.marks) && spark.marks.includes(74), `marks: ${spark.marks}`);
  assert.equal(spark.values.length, 120);
});

test('the agents section has a tree whose depth-1 rows match the demo subagents', () => {
  const tree = blocksOf(model, 'agents').find((b) => b.kind === 'tree');
  assert.ok(tree, 'tree block present');
  assert.equal(tree.rows[0].depth, 0);
  assert.equal(tree.rows[0].label, 'Main thread');
  const children = tree.rows.filter((r) => r.depth === 1);
  const subs = demo.extras.wasteScan.agents.nodes.filter((n) => n.parent);
  assert.deepEqual(children.map((r) => r.label), subs.map((n) => n.name));
  assert.deepEqual(children.map((r) => r.task), subs.map((n) => n.task));
  assert.ok(children.find((r) => r.label === 'code-reviewer').note.includes('slowest'));
});

// ---- Pooled -------------------------------------------------------------------------------------

test('pooled sessions build a pooled model and merge the waste rows', () => {
  assert.equal(pool.length, 3);
  const m = buildModel(pool, usage);
  assert.equal(m.scope, 'pooled');
  assert.equal(m.sessions, 3);
  assert.equal(m.header.title, 'Last 3 sessions, pooled');

  // The demo's three sessions carry the same waste rows, so the pooled total is three times one session's.
  assert.ok(Math.abs(m.waste.cost - model.waste.cost * 3) < 1e-6, `pooled ${m.waste.cost} vs 3 × ${model.waste.cost}`);

  // Rows with the same kind and place merge into one, with counts and costs added up.
  const wasteAll = m.sections.find((s) => s.id === 'waste-all').blocks[0];
  const uniqueRows = demo.extras.wasteScan.wasted.length;
  assert.equal(wasteAll.rows.length, uniqueRows, 'one merged row per kind and place');
  const reread = wasteAll.rows.find((r) => r[0] === 'Re-read, unchanged');
  assert.equal(reread[2], '12', 'four unchanged re-reads in each of three sessions');
});

// ---- Markdown -----------------------------------------------------------------------------------

test('toMarkdown for analytics lists at most three fixes and no detail section titles', () => {
  const md = toMarkdown(model, 'analytics');
  const lines = md.split('\n');
  const head = lines.findIndex((l) => l.startsWith('**Fix these**'));
  assert.ok(head >= 0, 'a Fix these list exists');
  const fixes = lines.slice(head + 1).filter((l) => l.startsWith('- **'));
  assert.ok(fixes.length >= 1 && fixes.length <= 3, `fixes: ${fixes.length}`);
  for (const title of ['Every wasted item', 'Could be leaner', 'Cost', 'Cache', 'Context in detail', 'Agents in detail']) {
    assert.ok(!lines.some((l) => l.startsWith(`**${title}**`)), `no ${title} section in analytics`);
  }
});

test('toMarkdown for optimise includes the detail sections and tool links', () => {
  const md = toMarkdown(model, 'optimise');
  const lines = md.split('\n');
  for (const title of ['Every wasted item', 'Could be leaner', 'Cost', 'Cache', 'Context in detail', 'Agents in detail']) {
    assert.ok(lines.some((l) => l.startsWith(`**${title}**`)), `${title} section present`);
  }
  assert.match(md, /\]\(https:\/\/github\.com\//, 'a tool link is present');
});
