import { describe, it, expect, afterEach } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { analyseSession } from '../src/core/analyze.js';
import { parseSession, parseUsage } from '../src/adapters/claude-code/parser.js';
import {
  assistantLine, attachmentLine, cleanupSession, compactBoundaryLine, compactSummaryLine, promptSnapshotLine,
  rawLine, textBlock, thinkingBlock, toolResultLine, toolUseBlock, userPromptLine, uuid, at, writeSession, type TestSession,
} from './fixtures.js';

const sessions: TestSession[] = [];
afterEach(() => {
  while (sessions.length) cleanupSession(sessions.pop()!);
});
const make = (o: Parameters<typeof writeSession>[0]) => {
  const s = writeSession(o);
  sessions.push(s);
  return s;
};

describe('parser: streaming and dedup', () => {
  it('counts usage once for three streamed lines sharing a message.id', async () => {
    const usage = { input: 3, cacheRead: 5000, cacheWrite5m: 0, cacheWrite1h: 800, output: 120 };
    const s = make({
      mainLines: [
        userPromptLine('synthetic prompt A', { ts: at(0) }),
        assistantLine({ messageId: 'msg_stream_1', ts: at(0, 5), usage, content: [thinkingBlock()] }),
        assistantLine({ messageId: 'msg_stream_1', ts: at(0, 6), usage, content: [textBlock('streamed text part')] }),
        assistantLine({ messageId: 'msg_stream_1', ts: at(0, 7), usage, content: [toolUseBlock('toolu_s1', 'Bash', { command: 'echo hi' })], stopReason: 'tool_use' }),
      ],
    });
    const m = await parseSession(s);
    expect(m.requests).toHaveLength(1);
    expect(m.requests[0].usage).toEqual({ input: 3, cacheRead: 5000, cacheWrite5m: 0, cacheWrite1h: 800, output: 120 });
    expect(m.requests[0].hadThinking).toBe(true);
    expect(m.requests[0].stopReason).toBe('tool_use');
  });

  it('attributes content blocks from all streamed lines to the single request', async () => {
    const usage = { input: 1, cacheRead: 100, output: 10 };
    const s = make({
      mainLines: [
        assistantLine({ messageId: 'msg_stream_2', ts: at(1), usage, content: [textBlock('AAAA')] }),
        assistantLine({ messageId: 'msg_stream_2', ts: at(1, 1), usage, content: [textBlock('BBBBBB')] }),
        assistantLine({ messageId: 'msg_stream_2', ts: at(1, 2), usage, content: [toolUseBlock('toolu_s2', 'Read', { file_path: 'C:/work/demo/a.ts' })] }),
      ],
    });
    const m = await parseSession(s);
    const texts = m.threads[0].timeline.filter((e) => e.type === 'item' && e.item.category === 'assistant.text');
    expect(texts).toHaveLength(1);
    const item = (texts[0] as { item: { chars: number } }).item;
    // 4 + 6 text chars, plus the tool name and JSON input of the tool_use block.
    expect(item.chars).toBeGreaterThan(10);
    expect(m.toolCalls).toBe(1);
    expect(m.toolCallsByName).toEqual({ Read: 1 });
  });

  it('skips a line whose uuid already appeared in another file and counts it as duplicate', async () => {
    const shared = uuid();
    const sharedLine = userPromptLine('synthetic shared prompt', { ts: at(2), uuid: shared });
    const s = make({
      mainLines: [sharedLine, assistantLine({ messageId: 'msg_main_dup', ts: at(2, 1), usage: { input: 1, output: 5, cacheRead: 10 } })],
      subagents: [{ agentId: 'dup1', lines: [sharedLine, userPromptLine('subagent unique', { ts: at(2, 2) })] }],
    });
    const m = await parseSession(s);
    expect(m.duplicateLines).toBe(1);
    expect(m.userPrompts).toBe(1);
  });

  it('skips the same message.id copied into another file and counts it as duplicate', async () => {
    const usage = { input: 1, cacheRead: 10, output: 5 };
    const s = make({
      mainLines: [assistantLine({ messageId: 'msg_copied', ts: at(3), usage })],
      subagents: [{ agentId: 'copy1', lines: [assistantLine({ messageId: 'msg_copied', ts: at(3), usage })] }],
    });
    const m = await parseSession(s);
    expect(m.requests).toHaveLength(1);
    expect(m.duplicateLines).toBe(1);
  });

  it('counts a malformed line and keeps parsing the rest of the file', async () => {
    const s = make({
      mainLines: [
        userPromptLine('before the bad line', { ts: at(4) }),
        '{"type":"assistant","message": {not valid json',
        assistantLine({ messageId: 'msg_after_bad', ts: at(4, 30), usage: { input: 1, cacheRead: 50, output: 7 } }),
      ],
    });
    const m = await parseSession(s);
    expect(m.malformedLines).toBe(1);
    expect(m.requests).toHaveLength(1);
    expect(m.userPrompts).toBe(1);
  });

  it('skips <synthetic> model messages and counts them', async () => {
    const s = make({
      mainLines: [
        assistantLine({ messageId: 'msg_synth', ts: at(5), model: '<synthetic>', usage: { input: 0, output: 0 }, content: [textBlock('local error text')] }),
        assistantLine({ messageId: 'msg_real', ts: at(5, 10), usage: { input: 1, cacheRead: 10, output: 3 } }),
      ],
    });
    const m = await parseSession(s);
    expect(m.requests.map((r) => r.messageId)).toEqual(['msg_real']);
    expect(m.skippedSyntheticMessages).toBe(1);
  });
});

describe('parser: usage parsing', () => {
  it('treats cache_creation_input_tokens without a breakdown as 5-minute writes', () => {
    const u = parseUsage({ input_tokens: 4, cache_read_input_tokens: 10, cache_creation_input_tokens: 777, output_tokens: 9 });
    expect(u).toEqual({ input: 4, cacheRead: 10, cacheWrite5m: 777, cacheWrite1h: 0, output: 9 });
  });

  it('keeps the 1h share when the TTL breakdown is present', () => {
    const u = parseUsage({
      input_tokens: 1, cache_read_input_tokens: 0, cache_creation_input_tokens: 1000,
      cache_creation: { ephemeral_5m_input_tokens: 200, ephemeral_1h_input_tokens: 800 }, output_tokens: 0,
    });
    expect(u.cacheWrite5m).toBe(200);
    expect(u.cacheWrite1h).toBe(800);
  });

  it('uses a session with only the aggregate cache field as 5-minute writes', async () => {
    const s = make({
      mainLines: [assistantLine({ messageId: 'msg_legacy', ts: at(6), usage: { input: 2, cacheRead: 0, legacyCacheCreation: 4321, output: 1 } })],
    });
    const m = await parseSession(s);
    expect(m.requests[0].usage.cacheWrite5m).toBe(4321);
    expect(m.requests[0].usage.cacheWrite1h).toBe(0);
  });
});

describe('parser: content classification', () => {
  it('classifies a Bash npm test result as tool.terminal.test', async () => {
    const s = make({
      mainLines: [
        assistantLine({ messageId: 'msg_bash', ts: at(7), content: [toolUseBlock('toolu_bash1', 'Bash', { command: 'npm test' })], stopReason: 'tool_use' }),
        toolResultLine({ toolUseId: 'toolu_bash1', text: 'synthetic test output\n3 passed', ts: at(7, 5) }),
      ],
    });
    const m = await parseSession(s);
    const item = m.threads[0].timeline.find((e) => e.type === 'item' && e.item.tool === 'Bash') as { item: { category: string } };
    expect(item.item.category).toBe('tool.terminal.test');
  });

  it('records filePath, range and fingerprint for a Read result', async () => {
    const s = make({
      mainLines: [
        assistantLine({ messageId: 'msg_read', ts: at(8), content: [toolUseBlock('toolu_read1', 'Read', { file_path: 'C:/work/demo/src/app.ts' })], stopReason: 'tool_use' }),
        toolResultLine({ toolUseId: 'toolu_read1', text: 'export const x = 1;', ts: at(8, 2) }),
      ],
    });
    const m = await parseSession(s);
    const item = m.threads[0].timeline.find((e) => e.type === 'item' && e.item.tool === 'Read') as { item: { filePath?: string; range?: string; fingerprint?: string; category: string } };
    expect(item.item.category).toBe('tool.read');
    expect(item.item.filePath).toBe('C:/work/demo/src/app.ts');
    expect(item.item.range).toBe('full');
    expect(item.item.fingerprint).toMatch(/^[0-9a-f]{16}$/);
  });

  it('records a partial range for a Read with offset and limit', async () => {
    const s = make({
      mainLines: [
        assistantLine({ messageId: 'msg_read_range', ts: at(8, 30), content: [toolUseBlock('toolu_read2', 'Read', { file_path: 'C:/work/demo/a.ts', offset: 10, limit: 20 })], stopReason: 'tool_use' }),
        toolResultLine({ toolUseId: 'toolu_read2', text: 'slice', ts: at(8, 31) }),
      ],
    });
    const m = await parseSession(s);
    const item = m.threads[0].timeline.find((e) => e.type === 'item' && e.item.tool === 'Read') as { item: { range?: string } };
    expect(item.item.range).toBe('10+20');
  });

  it('turns an instructions attachment with rendered text into an instructions item', async () => {
    const s = make({
      mainLines: [attachmentLine({ attachmentType: 'instructions', ts: at(9), rendered: 'Synthetic project rule: use small functions.' })],
    });
    const m = await parseSession(s);
    const item = m.threads[0].timeline.find((e) => e.type === 'item') as { item: { category: string; label: string } };
    expect(item.item.category).toBe('instructions');
    expect(item.item.label).toBe('instruction files (CLAUDE.md / memory)');
  });

  it('ignores an attachment that has no rendered content', async () => {
    const s = make({
      mainLines: [
        attachmentLine({ attachmentType: 'file', ts: at(9, 30) }),
        assistantLine({ messageId: 'msg_att', ts: at(9, 40), usage: { input: 1, cacheRead: 9, output: 2 } }),
      ],
    });
    const m = await parseSession(s);
    const items = m.threads[0].timeline.filter((e) => e.type === 'item');
    expect(items.some((e) => (e as { item: { meta?: { attachment?: string } } }).item.meta?.attachment === 'file')).toBe(false);
  });

  it('reads a prompt_snapshot into thread.promptSnapshot, splitting builtin and mcp tools', async () => {
    const s = make({
      mainLines: [
        promptSnapshotLine({
          ts: at(10),
          systemPrompt: ['You are a synthetic assistant.', 'Rule one.'],
          tools: [
            { name: 'Read', description: 'Read a file' },
            { name: 'Bash', description: 'Run a command' },
            { name: 'mcp__docs__search', description: 'Search docs' },
            { name: 'mcp__docs__fetch', description: 'Fetch a doc' },
            { name: 'mcp__ci__status', description: 'Check CI' },
          ],
        }),
        assistantLine({ messageId: 'msg_snap', ts: at(10, 5), usage: { input: 1, cacheRead: 100, output: 2 } }),
      ],
    });
    const m = await parseSession(s);
    const snap = m.threads[0].promptSnapshot!;
    expect(snap).toBeDefined();
    expect(snap.systemChars).toBe('You are a synthetic assistant.'.length + 'Rule one.'.length);
    expect(snap.builtinTools).toBe(2);
    expect(snap.mcpTools).toBe(3);
    expect(snap.mcpServers.sort()).toEqual(['ci', 'docs']);
    expect(snap.mcpToolChars).toBeGreaterThan(0);
    expect(snap.builtinToolChars).toBeGreaterThan(0);
  });

  it('counts a plain string user prompt in userPrompts', async () => {
    const s = make({
      mainLines: [userPromptLine('synthetic first question', { ts: at(11) }), userPromptLine('synthetic second question', { ts: at(12) })],
    });
    const m = await parseSession(s);
    expect(m.userPrompts).toBe(2);
    expect(m.threads[0].timeline.filter((e) => e.type === 'user-turn')).toHaveLength(2);
  });
});

describe('parser: compaction and subagents', () => {
  it('records compact_boundary as model.compactions and a compaction timeline event', async () => {
    const s = make({
      mainLines: [
        userPromptLine('synthetic prompt before compaction', { ts: at(13) }),
        compactBoundaryLine({ ts: at(14), trigger: 'auto', preTokens: 180_000 }),
        compactSummaryLine('Synthetic summary of earlier work.', { ts: at(14, 1) }),
      ],
    });
    const m = await parseSession(s);
    expect(m.compactions).toBe(1);
    const ev = m.threads[0].timeline.find((e) => e.type === 'compaction') as { trigger?: string; preTokens?: number };
    expect(ev).toBeDefined();
    expect(ev.trigger).toBe('auto');
    expect(ev.preTokens).toBe(180_000);
    const summary = m.threads[0].timeline.find((e) => e.type === 'item' && e.item.category === 'compaction');
    expect(summary).toBeDefined();
  });

  it('creates a subagent thread agent:<id> with agentType from .meta.json', async () => {
    const s = make({
      mainLines: [
        userPromptLine('synthetic parent prompt', { ts: at(15) }),
        assistantLine({ messageId: 'msg_parent', ts: at(15, 5), usage: { input: 1, cacheRead: 100, output: 4 }, content: [toolUseBlock('toolu_task', 'Task', { subagent_type: 'Explore', description: 'look around', prompt: 'synthetic' })], stopReason: 'tool_use' }),
      ],
      subagents: [
        {
          agentId: 'abc123',
          meta: { agentType: 'Explore', description: 'look around' },
          lines: [
            userPromptLine('synthetic subagent task', { ts: at(15, 10), isSidechain: true }),
            assistantLine({ messageId: 'msg_sub_1', ts: at(15, 12), isSidechain: true, usage: { input: 1, cacheRead: 500, output: 8 } }),
          ],
        },
      ],
    });
    const m = await parseSession(s);
    const t = m.threads.find((x) => x.id === 'agent:abc123');
    expect(t).toBeDefined();
    expect(t!.isSubagent).toBe(true);
    expect(t!.agentType).toBe('Explore');
    expect(m.requests.find((r) => r.messageId === 'msg_sub_1')!.thread).toBe('agent:abc123');
    expect(m.subagentCalls).toBe(1);
    // Subagent user records are not user prompts of the session.
    expect(m.userPrompts).toBe(1);
  });
});

describe('parser: cache write fallback in a real session', () => {
  it('counts cache_creation_input_tokens without breakdown as cacheWrite5m end to end', async () => {
    const s = make({
      mainLines: [assistantLine({ messageId: 'msg_nobreak', ts: at(16), usage: { input: 3, cacheRead: 0, legacyCacheCreation: 2500, output: 1 } })],
    });
    const m = await parseSession(s);
    expect(m.requests[0].usage).toEqual({ input: 3, cacheRead: 0, cacheWrite5m: 2500, cacheWrite1h: 0, output: 1 });
  });
});

describe('parser: raw line handling', () => {
  it('ignores unknown record types without counting them as malformed', async () => {
    const s = make({ mainLines: [rawLine({ type: 'mode', mode: 'default', sessionId: 'x', uuid: uuid() })] });
    const m = await parseSession(s);
    expect(m.malformedLines).toBe(0);
    expect(m.requests).toHaveLength(0);
  });
});

describe('parser: fork marker (forkedFrom)', () => {
  it('marks only the records carrying forkedFrom as inherited', async () => {
    const forked = (line: string) => JSON.stringify({ ...JSON.parse(line), forkedFrom: { sessionId: 'parent-session-1234', messageUuid: 'synthetic-message-uuid' } });
    const s = make({
      mainLines: [
        userPromptLine('synthetic prompt before fork', { ts: at(20) }),
        forked(assistantLine({ messageId: 'msg_fork_1', ts: at(20, 5), usage: { input: 2, cacheRead: 9000, output: 30 } })),
        forked(assistantLine({ messageId: 'msg_fork_2', ts: at(20, 6), usage: { input: 2, cacheRead: 9100, output: 31 } })),
        assistantLine({ messageId: 'msg_own_1', ts: at(20, 9), usage: { input: 2, cacheRead: 9200, output: 32 } }),
      ],
    });
    const m = await parseSession(s);
    const byId = (id: string) => m.requests.find((r) => r.messageId === id)!;
    expect(byId('msg_fork_1').inheritedFrom).toBe('parent-session-1234');
    expect(byId('msg_fork_2').inheritedFrom).toBe('parent-session-1234');
    expect(byId('msg_own_1').inheritedFrom).toBeUndefined();
  });
});

describe('parser: unreadable subagent files (L1)', () => {
  it('skips a subagent path that is a directory, keeps parsing, and notes it in the analysis', async () => {
    const s = make({
      mainLines: [
        userPromptLine('synthetic prompt', { ts: at(21) }),
        assistantLine({ messageId: 'msg_l1_main', ts: at(21, 5), usage: { input: 1, cacheRead: 100, output: 4 } }),
      ],
      subagents: [
        {
          agentId: 'good1',
          lines: [
            userPromptLine('synthetic subagent task', { ts: at(21, 10), isSidechain: true }),
            assistantLine({ messageId: 'msg_l1_sub', ts: at(21, 12), isSidechain: true, usage: { input: 1, cacheRead: 200, output: 5 } }),
          ],
        },
      ],
    });
    const dirPath = path.join(s.root, s.sessionId, 'subagents', 'agent-broken.jsonl');
    fs.mkdirSync(dirPath, { recursive: true });
    s.subagents.push(dirPath);
    const m = await parseSession(s);
    expect(m.skippedFiles).toBe(1);
    expect(m.requests.some((r) => r.messageId === 'msg_l1_main')).toBe(true);
    const a = analyseSession(m);
    expect(a.notes.some((n) => n.includes('subagent file') && n.includes('skipped'))).toBe(true);
  });
});

describe('parser: implausible usage counts (L9)', () => {
  it('zeroes negative, fractional and oversized counts and reports each one', () => {
    let calls = 0;
    const u = parseUsage({ input_tokens: -5, output_tokens: 1e308, cache_read_input_tokens: 12.5, cache_creation_input_tokens: 100 }, () => calls++);
    expect(u).toEqual({ input: 0, output: 0, cacheRead: 0, cacheWrite5m: 100, cacheWrite1h: 0 });
    expect(calls).toBe(3);
  });

  it('reports nothing for normal integers', () => {
    let calls = 0;
    parseUsage({ input_tokens: 10, output_tokens: 0, cache_read_input_tokens: 5000, cache_creation_input_tokens: 0 }, () => calls++);
    expect(calls).toBe(0);
  });

  it('reads a missing field as 0 without reporting it', () => {
    let calls = 0;
    const u = parseUsage({ input_tokens: 7 }, () => calls++);
    expect(u.input).toBe(7);
    expect(u.cacheRead).toBe(0);
    expect(calls).toBe(0);
  });

  it('records implausible usage on the model and as an analysis note', async () => {
    const s = make({
      mainLines: [
        userPromptLine('synthetic prompt', { ts: at(22) }),
        assistantLine({ messageId: 'msg_bad_usage', ts: at(22, 5), usage: { input: -5, output: 1e308, cacheRead: 12.5, cacheWrite5m: 100 } }),
      ],
    });
    const m = await parseSession(s);
    expect(m.implausibleUsage ?? 0).toBeGreaterThan(0);
    const a = analyseSession(m);
    expect(a.notes.some((n) => n.includes('implausible usage'))).toBe(true);
  });
});

describe('parser: byte order mark (L5)', () => {
  it('parses every request in a transcript that starts with a UTF-8 BOM', async () => {
    const lines = [
      userPromptLine('synthetic prompt', { ts: at(23) }),
      assistantLine({ messageId: 'msg_bom_1', ts: at(23, 5), usage: { input: 1, cacheRead: 10, output: 2 } }),
      assistantLine({ messageId: 'msg_bom_2', ts: at(23, 6), usage: { input: 1, cacheRead: 20, output: 2 } }),
    ];
    const plain = make({ mainLines: lines });
    const bom = make({ mainLines: lines });
    fs.writeFileSync(bom.main, '\uFEFF' + fs.readFileSync(bom.main, 'utf8'));
    const mp = await parseSession(plain);
    const mb = await parseSession(bom);
    expect(mp.requests).toHaveLength(2);
    expect(mb.requests).toHaveLength(mp.requests.length);
    expect(mb.userPrompts).toBe(mp.userPrompts);
  });
});
