import { describe, it, expect, afterEach } from 'vitest';
import { parseSession } from '../src/adapters/claude-code/parser.js';
import { analyseSession, type SessionAnalytics } from '../src/core/analyze.js';
import { detectRepeatedReads } from '../src/core/analyze.js';
import type { SessionModel } from '../src/types.js';
import {
  assistantLine, cleanupSession, compactBoundaryLine, compactSummaryLine, textBlock, toolResultLine, toolUseBlock,
  userPromptLine, at, writeSession, type TestSession,
} from './fixtures.js';

const sessions: TestSession[] = [];
afterEach(() => {
  while (sessions.length) cleanupSession(sessions.pop()!);
});

/** Usage for a request whose prompt grows from `prevP` to `P` (cache read of prior prompt, write of the delta). */
const turn = (prevP: number, P: number, output = 40) => ({ input: 2, cacheRead: prevP, cacheWrite5m: Math.max(0, P - prevP - 2), output });

const code = (n: number) => 'export const value = 42;\n'.repeat(n);
const log = (n: number) => 'synthetic log line with 3 passed\n'.repeat(n);

async function analyse(mainLines: string[], subagents?: Parameters<typeof writeSession>[0]['subagents']) {
  const s = writeSession({ mainLines, subagents });
  sessions.push(s);
  const model: SessionModel = await parseSession(s);
  const a: SessionAnalytics = analyseSession(model);
  return { model, a };
}

/** Sum of heuristic estimates of items logged on `thread` after request `i` and before request i+1. */
function estAfterRequest(model: SessionModel, i: number, thread = 'main'): number {
  const t = model.threads.find((x) => x.id === thread)!;
  let k = -1;
  let sum = 0;
  for (const ev of t.timeline) {
    if (ev.type === 'request') {
      k++;
      if (k > i) break;
      continue;
    }
    if (k === i && ev.type === 'item') sum += ev.item.estTokens;
  }
  return sum;
}

/** Two-request session: a Read result is logged between request 1 and request 2 with growth D. */
const calibSession = (D: number) => [
  userPromptLine('synthetic task', { ts: at(0) }),
  assistantLine({ messageId: 'm1', ts: at(0, 10), usage: turn(0, 20000), content: [toolUseBlock('t1', 'Read', { file_path: 'C:/work/demo/src/big.ts' })], stopReason: 'tool_use' }),
  toolResultLine({ toolUseId: 't1', text: code(400), ts: at(0, 20) }),
  assistantLine({ messageId: 'm2', ts: at(0, 30), usage: turn(20000, 20000 + D), content: [textBlock('reply two')] }),
];

describe('analyse: attribution reconciliation', () => {
  it('category cumulative tokens sum to totalPrompt, and category costs sum to input cost (multi-request, tools, compaction, subagent)', async () => {
    const { a } = await analyse(
      [
        userPromptLine('synthetic task one', { ts: at(0) }),
        assistantLine({ messageId: 'm1', ts: at(0, 10), usage: turn(0, 20000), content: [toolUseBlock('t1', 'Bash', { command: 'npm test' })], stopReason: 'tool_use' }),
        toolResultLine({ toolUseId: 't1', text: log(300), ts: at(0, 20) }),
        assistantLine({ messageId: 'm2', ts: at(0, 30), usage: turn(20000, 21500), content: [toolUseBlock('t2', 'Read', { file_path: 'C:/work/demo/src/core.ts' })], stopReason: 'tool_use' }),
        toolResultLine({ toolUseId: 't2', text: code(80), ts: at(0, 40) }),
        assistantLine({ messageId: 'm3', ts: at(0, 50), usage: turn(21500, 23000), content: [toolUseBlock('t3', 'Task', { subagent_type: 'Explore', description: 'scan', prompt: 'synthetic' })], stopReason: 'tool_use' }),
        toolResultLine({ toolUseId: 't3', text: 'synthetic subagent summary', ts: at(0, 60), toolUseResult: { agentId: 'sub1' } }),
        assistantLine({ messageId: 'm4', ts: at(0, 70), usage: turn(23000, 24000), content: [textBlock('synthetic answer')] }),
        compactBoundaryLine({ ts: at(0, 80), trigger: 'auto', preTokens: 24000 }),
        compactSummaryLine('synthetic summary of earlier work', { ts: at(0, 81) }),
        assistantLine({ messageId: 'm5', ts: at(0, 90), usage: turn(0, 9000), content: [textBlock('after compaction reply')] }),
        userPromptLine('synthetic task two', { ts: at(1) }),
        assistantLine({ messageId: 'm6', ts: at(1, 10), usage: turn(9000, 9500), content: [textBlock('final reply')] }),
      ],
      [
        {
          agentId: 'sub1',
          meta: { agentType: 'Explore', description: 'scan' },
          lines: [
            userPromptLine('synthetic subagent task', { ts: at(0, 55), isSidechain: true }),
            assistantLine({ messageId: 'sa1', ts: at(0, 56), isSidechain: true, usage: turn(0, 5000), content: [toolUseBlock('ts1', 'Read', { file_path: 'C:/work/demo/src/x.ts' })], stopReason: 'tool_use' }),
            toolResultLine({ toolUseId: 'ts1', text: code(50), ts: at(0, 57), isError: false }),
            assistantLine({ messageId: 'sa2', ts: at(0, 58), isSidechain: true, usage: turn(5000, 6000), content: [textBlock('sub done')] }),
          ],
        },
      ],
    );
    const cats = Object.values(a.attribution.categories);
    const sumCum = cats.reduce((n, c) => n + c.cumulative, 0);
    expect(Math.abs(sumCum - a.attribution.totalPrompt)).toBeLessThanOrEqual(1);
    const sumCost = cats.reduce((n, c) => n + c.cost, 0);
    expect(Math.abs(sumCost - (a.cost.input + a.cost.cacheRead + a.cost.cacheWrite))).toBeLessThan(1e-9);
    // Subagent items are present and the compaction removed earlier main-thread items.
    expect(a.items.some((i) => i.thread === 'agent:sub1')).toBe(true);
    expect(a.items.some((i) => i.removedBy === 'compaction')).toBe(true);
    expect(a.session.compactions).toBe(1);
    expect(a.session.subagentRequests).toBe(2);
  });
});

describe('analyse: amplification', () => {
  it('a tool result introduced before request 2 of 5 is included 4 times, with cumulative = tokens x 4', async () => {
    const base = await analyse(calibSession(100));
    const est = estAfterRequest(base.model, 0);
    const { a } = await analyse([
      userPromptLine('synthetic task', { ts: at(0) }),
      assistantLine({ messageId: 'm1', ts: at(0, 10), usage: turn(0, 20000), content: [toolUseBlock('t1', 'Read', { file_path: 'C:/work/demo/src/big.ts' })], stopReason: 'tool_use' }),
      toolResultLine({ toolUseId: 't1', text: code(400), ts: at(0, 20) }),
      assistantLine({ messageId: 'm2', ts: at(0, 30), usage: turn(20000, 20000 + est), content: [textBlock('r2')] }),
      assistantLine({ messageId: 'm3', ts: at(0, 40), usage: turn(20000 + est, 20000 + est + 50), content: [textBlock('r3')] }),
      assistantLine({ messageId: 'm4', ts: at(0, 50), usage: turn(20000 + est + 50, 20000 + est + 100), content: [textBlock('r4')] }),
      assistantLine({ messageId: 'm5', ts: at(0, 60), usage: turn(20000 + est + 100, 20000 + est + 150), content: [textBlock('r5')] }),
    ]);
    const tool = a.items.find((i) => i.tool === 'Read' && i.category === 'tool.read')!;
    expect(tool).toBeDefined();
    expect(tool.inclusions).toBe(4);
    expect(Math.abs(tool.cumulative - tool.tokens * 4)).toBeLessThanOrEqual(tool.tokens * 0.05);
    expect(tool.tokens).toBeGreaterThan(0);
  });
});

describe('analyse: compaction', () => {
  it('stops including items logged before a compaction and marks them removedBy compaction', async () => {
    const { a } = await analyse([
      userPromptLine('synthetic task', { ts: at(0) }),
      assistantLine({ messageId: 'm1', ts: at(0, 10), usage: turn(0, 20000), content: [toolUseBlock('t1', 'Read', { file_path: 'C:/work/demo/src/keep.ts' })], stopReason: 'tool_use' }),
      toolResultLine({ toolUseId: 't1', text: code(200), ts: at(0, 20) }),
      assistantLine({ messageId: 'm2', ts: at(0, 30), usage: turn(20000, 21000), content: [textBlock('r2')] }),
      compactBoundaryLine({ ts: at(0, 40), trigger: 'auto', preTokens: 21000 }),
      compactSummaryLine('synthetic summary', { ts: at(0, 41) }),
      assistantLine({ messageId: 'm3', ts: at(0, 50), usage: turn(0, 5000), content: [textBlock('r3')] }),
      assistantLine({ messageId: 'm4', ts: at(0, 60), usage: turn(5000, 5100), content: [textBlock('r4')] }),
    ]);
    const tool = a.items.find((i) => i.tool === 'Read')!;
    expect(tool.inclusions).toBe(1);
    expect(tool.removedBy).toBe('compaction');
    expect(a.context.compactions).toHaveLength(1);
  });
});

describe('analyse: unattributed growth', () => {
  it('prompt growth with no logged content goes to an unattributed item', async () => {
    const { a } = await analyse([
      userPromptLine('synthetic task', { ts: at(0) }),
      // Empty content: the response contributes no estimated tokens.
      assistantLine({ messageId: 'm1', ts: at(0, 10), usage: turn(0, 20000), content: [] }),
      assistantLine({ messageId: 'm2', ts: at(0, 20), usage: turn(20000, 25000), content: [] }),
    ]);
    const unattr = a.items.filter((i) => i.category === 'unattributed');
    expect(unattr.length).toBeGreaterThan(0);
    expect(unattr.reduce((n, i) => n + i.tokens, 0)).toBeGreaterThanOrEqual(5000 - 2);
    expect(a.attribution.categories.unattributed.introduced).toBeGreaterThanOrEqual(5000 - 2);
  });
});

describe('analyse: calibration', () => {
  it('marks items calibrated and scales them when growth is 1.2x the estimate', async () => {
    const probe = await analyse(calibSession(100));
    const est = estAfterRequest(probe.model, 0);
    // Probe with growth far below the estimate: the Read item keeps its own raw estimate.
    const toolEst = probe.a.items.find((i) => i.tool === 'Read')!.tokens;
    const D = Math.round(est * 1.2);
    const { a } = await analyse(calibSession(D));
    const tool = a.items.find((i) => i.tool === 'Read')!;
    expect(tool.calibrated).toBe(true);
    expect(Math.abs(tool.tokens - toolEst * 1.2)).toBeLessThanOrEqual(1);
    expect(a.attribution.calibratedShare).toBeGreaterThan(0.9);
    expect(a.items.some((i) => i.category === 'unattributed' && i.introducedAt === 1)).toBe(false);
  });

  it('does not calibrate when growth is 5x the estimate and routes the excess to unattributed', async () => {
    const probe = await analyse(calibSession(100));
    const est = estAfterRequest(probe.model, 0);
    const toolEst = probe.a.items.find((i) => i.tool === 'Read')!.tokens;
    const D = est * 5;
    const { a } = await analyse(calibSession(D));
    const tool = a.items.find((i) => i.tool === 'Read')!;
    expect(tool.calibrated).toBe(false);
    expect(tool.tokens).toBe(toolEst);
    const excess = a.items.filter((i) => i.category === 'unattributed' && i.introducedAt === 1).reduce((n, i) => n + i.tokens, 0);
    expect(Math.abs(excess - (D - est))).toBeLessThanOrEqual(2);
  });
});

describe('analyse: repeated reads', () => {
  const readTurn = (id: string, file: string, text: string, ts: number) => [
    assistantLine({ messageId: `r-${id}`, ts: at(ts, 0), usage: turn(20000 + ts * 10, 20000 + ts * 10 + 2000), content: [toolUseBlock(`tu-${id}`, 'Read', { file_path: file })], stopReason: 'tool_use' }),
    toolResultLine({ toolUseId: `tu-${id}`, text, ts: at(ts, 5) }),
  ];

  it('counts a same file, range and content read twice as one unchanged read', async () => {
    const { a } = await analyse([
      userPromptLine('synthetic task', { ts: at(0) }),
      ...readTurn('a', 'C:/work/demo/src/a.ts', code(20), 1),
      ...readTurn('b', 'C:/work/demo/src/a.ts', code(20), 2),
      assistantLine({ messageId: 'end', ts: at(3), usage: turn(20000, 21000), content: [textBlock('done')] }),
    ]);
    const rr = a.repeatedReads.find((r) => r.path.endsWith('a.ts'))!;
    expect(rr).toBeDefined();
    expect(rr.reads).toBe(2);
    expect(rr.unchangedReads).toBe(1);
    expect(rr.changedReads).toBe(0);
    expect(rr.redundantTokens).toBeGreaterThan(0);
  });

  it('counts a re-read whose content changed as one changed read', async () => {
    const { a } = await analyse([
      userPromptLine('synthetic task', { ts: at(0) }),
      ...readTurn('a', 'C:/work/demo/src/a.ts', code(20), 1),
      ...readTurn('b', 'C:/work/demo/src/a.ts', code(21), 2),
      assistantLine({ messageId: 'end', ts: at(3), usage: turn(20000, 21000), content: [textBlock('done')] }),
    ]);
    const rr = a.repeatedReads.find((r) => r.path.endsWith('a.ts'))!;
    expect(rr.changedReads).toBe(1);
    expect(rr.unchangedReads).toBe(0);
  });

  it('counts a read after a compaction as afterCompactionReads', async () => {
    const { a } = await analyse([
      userPromptLine('synthetic task', { ts: at(0) }),
      ...readTurn('a', 'C:/work/demo/src/a.ts', code(20), 1),
      compactBoundaryLine({ ts: at(2), trigger: 'auto' }),
      compactSummaryLine('synthetic summary', { ts: at(2, 1) }),
      ...readTurn('b', 'C:/work/demo/src/a.ts', code(20), 3),
      assistantLine({ messageId: 'end', ts: at(4), usage: turn(0, 3000), content: [textBlock('done')] }),
    ]);
    const rr = a.repeatedReads.find((r) => r.path.endsWith('a.ts'))!;
    expect(rr.afterCompactionReads).toBe(1);
    expect(rr.unchangedReads).toBe(0);
  });

  it('detectRepeatedReads ignores a file that was read only once', async () => {
    const { model, a } = await analyse([
      userPromptLine('synthetic task', { ts: at(0) }),
      ...readTurn('a', 'C:/work/demo/src/once.ts', code(5), 1),
      assistantLine({ messageId: 'end', ts: at(3), usage: turn(20000, 21000), content: [textBlock('done')] }),
    ]);
    expect(a.repeatedReads).toHaveLength(0);
    expect(detectRepeatedReads(model, a.items)).toHaveLength(0);
  });
});

describe('analyse: cache rebuild', () => {
  it('reports a cache rebuild after a >60 minute idle gap with 1h writes as idle expiry', async () => {
    const { a } = await analyse([
      userPromptLine('synthetic task', { ts: at(0) }),
      assistantLine({ messageId: 'c1', ts: at(0, 10), usage: { input: 2, cacheRead: 0, cacheWrite1h: 10000, output: 10 } }),
      userPromptLine('synthetic follow-up', { ts: at(65) }),
      assistantLine({ messageId: 'c2', ts: at(65, 10), usage: { input: 2, cacheRead: 0, cacheWrite1h: 30000, output: 10 } }),
    ]);
    expect(a.cache.rebuilds).toHaveLength(1);
    const ev = a.cache.rebuilds[0];
    expect(ev.likelyCause).toMatch(/idle/);
    expect(ev.evidence).toBe('strong');
    expect(ev.rebuiltTokens).toBe(30000);
  });
});

describe('analyse: model switches', () => {
  it('counts a change of model between consecutive main requests', async () => {
    const { a } = await analyse([
      userPromptLine('synthetic task', { ts: at(0) }),
      assistantLine({ messageId: 'x1', ts: at(0, 10), model: 'claude-opus-5-5', usage: turn(0, 5000) }),
      userPromptLine('synthetic next', { ts: at(1) }),
      assistantLine({ messageId: 'x2', ts: at(1, 10), model: 'claude-sonnet-5-5', usage: turn(5000, 5100) }),
      userPromptLine('synthetic last', { ts: at(2) }),
      assistantLine({ messageId: 'x3', ts: at(2, 10), model: 'claude-sonnet-5-5', usage: turn(5100, 5200) }),
    ]);
    expect(a.session.modelSwitches).toBe(1);
    expect(a.models.map((m) => m.model).sort()).toEqual(['claude-opus-5-5', 'claude-sonnet-5-5']);
  });
});

describe('analyse: fork marker', () => {
  it('leaves inherited responses out of every total and reports them apart', async () => {
    const forked = (line: string) => JSON.stringify({ ...JSON.parse(line), forkedFrom: { sessionId: 'parent-session-1234', messageUuid: 'synthetic-message-uuid' } });
    const prompt = userPromptLine('synthetic task', { ts: at(0) });
    const f1 = forked(assistantLine({ messageId: 'msg_f1', ts: at(0, 10), usage: turn(0, 20000), content: [textBlock('inherited one')] }));
    const f2 = forked(assistantLine({ messageId: 'msg_f2', ts: at(0, 20), usage: turn(20000, 21000), content: [textBlock('inherited two')] }));
    const own1 = assistantLine({ messageId: 'msg_o1', ts: at(0, 30), usage: turn(21000, 22000), content: [textBlock('own one')] });
    const own2 = assistantLine({ messageId: 'msg_o2', ts: at(0, 40), usage: turn(22000, 23500), content: [textBlock('own two')] });
    const withFork = await analyse([prompt, f1, f2, own1, own2]);
    const onlyOwn = await analyse([prompt, own1, own2]);
    const a = withFork.a;
    const b = onlyOwn.a;
    expect(a.session.requests).toBe(2);
    expect(a.usage).toEqual(b.usage);
    expect(Math.abs(a.cost.total - b.cost.total)).toBeLessThanOrEqual(1e-9 * Math.max(1, b.cost.total));
    expect(a.inherited).toHaveLength(1);
    expect(a.inherited[0].sessionId).toBe('parent-session-1234');
    expect(a.inherited[0].requests).toBe(2);
    const catSum = Object.values(a.attribution.categories).reduce((n, c) => n + c.cost, 0) + a.attribution.outputCost;
    expect(Math.abs(catSum - a.cost.total)).toBeLessThanOrEqual(1e-9 * Math.max(1, a.cost.total));
  });
});
