#!/usr/bin/env node
/**
 * Generates a fully SYNTHETIC Claude Code session transcript for demonstrating TokenFerret.
 *
 * No real prompts, code, paths or credentials are used. The output is deterministic (seeded), so
 * re-running the script produces the same file. The record shapes follow docs/transcript-format.md
 * and test/helpers.ts.
 *
 * Usage:
 *   node scripts/make-demo-transcript.mjs [outDir]
 *
 * Default outDir is <os temp>/tokenferret-demo. The script writes:
 *   <outDir>/projects/demo-app/<sessionId>.jsonl
 *   <outDir>/projects/demo-app/<sessionId>/subagents/agent-<id>.jsonl (+ .meta.json)
 * and prints the main transcript path, to be passed to `tokenferret --transcript`.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const outDir = path.resolve(process.argv[2] ?? path.join(os.tmpdir(), 'tokenferret-demo'));
const projectDir = path.join(outDir, 'projects', 'demo-app');
const SESSION_ID = '0d3m0000-5e55-4a11-9c00-000000000001';
const SUBAGENT_ID = 'a7f3c21';
const MAIN_MODEL = 'claude-opus-5-5';
const SUB_MODEL = 'claude-haiku-5-5';
const VERSION = '2.1.351';
const CWD = 'C:/work/demo-app';
const MAIN_REQUESTS = 40;
const COMPACT_AT = 28;

// ---- deterministic helpers -------------------------------------------------------------------

let seed = 42;
const rand = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
const randInt = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1));
const hex = (n) => Array.from({ length: n }, () => Math.floor(rand() * 16).toString(16)).join('');
const uuid = () => `${hex(8)}-${hex(4)}-4${hex(3)}-8${hex(3)}-${hex(12)}`;
const WORDS = ['module', 'parser', 'cache', 'budget', 'record', 'window', 'report', 'session', 'handler', 'config', 'buffer', 'index', 'token', 'schema', 'metric', 'queue'];
const word = () => WORDS[randInt(0, WORDS.length - 1)];
const sentence = (n) => Array.from({ length: n }, word).join(' ') + '.';
/** Approximate token count used only to shape the synthetic usage numbers. */
const tokensOf = (text) => Math.ceil(text.length / 3.6);

let clock = Date.parse('2026-06-01T09:00:00.000Z');
const tick = (secs = randInt(4, 25)) => {
  clock += secs * 1000;
  return new Date(clock).toISOString();
};

// ---- synthetic content -----------------------------------------------------------------------

const SYSTEM_PROMPT = [
  'You are a coding assistant working inside a demo project. ' + sentence(60).repeat(40),
  'Follow the project conventions. ' + sentence(40).repeat(30),
];
const BUILTIN_TOOLS = ['Bash', 'Read', 'Edit', 'Write', 'Grep', 'Glob', 'Agent', 'TodoWrite'];
const MCP_TOOLS = ['mcp__docs__search_docs', 'mcp__docs__get_doc', 'mcp__issues__list_issues'];
const toolSchema = (name) => ({
  type: 'object',
  properties: { input: { type: 'string', description: `Input for ${name}. ${sentence(30)}` }, limit: { type: 'number' } },
  required: ['input'],
});
const TOOLS = [...BUILTIN_TOOLS, ...MCP_TOOLS].map((name) => ({
  name,
  description: `${name} tool. ${sentence(80)}`,
  schema: toolSchema(name),
}));
const INSTRUCTIONS = `Project instructions (synthetic). ${Array.from({ length: 90 }, () => sentence(25)).join('\n')}`;
const USER_PROMPT = 'Demo task: add a retry to the sync worker, make the tests pass and summarise the change.';

const testOutput = (n) => {
  const lines = [];
  for (let i = 0; lines.join('\n').length < 21000; i++) {
    lines.push(`PASS test/${word()}-${i}.test.ts > case ${i} ${word()} handled (${randInt(2, 40)} ms)`);
  }
  return `> demo-app@0.1.0 test\n> vitest run\n\n${lines.join('\n')}\n\nTest Files  ${n} passed\n     Tests  ${lines.length} passed`;
};
const gitDiff = () => {
  const out = ['diff --git a/src/sync/worker.ts b/src/sync/worker.ts', '--- a/src/sync/worker.ts', '+++ b/src/sync/worker.ts'];
  while (out.join('\n').length < 30000) {
    out.push(`@@ -${randInt(1, 900)},6 +${randInt(1, 900)},9 @@`);
    for (let i = 0; i < 8; i++) out.push(`+    const ${word()}Value = compute(${word()}, ${randInt(1, 99)}); // ${sentence(4)}`);
  }
  return out.join('\n');
};
const bigSource = () => Array.from({ length: 420 }, (_, i) => `export function step${i}(input: ${word()}): number { return input.${word()} * ${i} + ${randInt(1, 9)}; }`).join('\n');
const smallText = (n) => sentence(n);

// ---- script of main-session steps ------------------------------------------------------------

const SOURCE_FILE = 'src/sync/engine.ts';
const plan = {
  0: { tool: 'Read', input: { file_path: 'package.json' }, result: smallText(60), out: 280 },
  1: { tool: 'Bash', input: { command: 'git status --short' }, result: 'M src/sync/worker.ts', out: 120 },
  2: { tool: 'Grep', input: { pattern: 'retry', path: 'src' }, result: 'src/sync/worker.ts:14\nsrc/sync/engine.ts:88', out: 140 },
  3: { tool: 'Read', input: { file_path: SOURCE_FILE }, result: bigSource(), out: 180 },
  4: { tool: 'Bash', input: { command: 'npm test' }, result: testOutput(12), out: 160 },
  5: { tool: 'Edit', input: { file_path: SOURCE_FILE, old_string: 'retry = 0', new_string: 'retry = 3' }, result: 'edited', out: 210 },
  6: { tool: 'Read', input: { file_path: SOURCE_FILE }, result: null, out: 150, repeatOf: 3 },
  7: { tool: 'mcp__docs__search_docs', input: { input: 'retry backoff' }, result: sentence(300), out: 140 },
  8: { tool: 'Glob', input: { pattern: 'src/**/*.ts' }, result: 'src/sync/worker.ts\nsrc/sync/engine.ts\nsrc/sync/util.ts', out: 110 },
  9: { tool: 'Bash', input: { command: 'npm run build' }, result: sentence(120), out: 120 },
  10: { tool: 'Write', input: { file_path: 'src/sync/backoff.ts', content: 'export const delay = 100;' }, result: 'written', out: 260 },
  11: { tool: 'Bash', input: { command: 'npm run lint' }, result: sentence(40), out: 100 },
  12: { tool: 'Bash', input: { command: 'git diff' }, result: gitDiff(), out: 170 },
  13: { tool: 'Edit', input: { file_path: 'src/sync/backoff.ts', old_string: 'delay = 100', new_string: 'delay = 250' }, result: 'edited', out: 190 },
  14: { tool: 'Bash', input: { command: 'npm test' }, result: testOutput(12), out: 150 },
  15: { tool: 'Agent', input: { subagent_type: 'Explore', description: 'Survey sync tests', prompt: sentence(30) }, result: 'Found 3 relevant test files.', out: 200, agent: true },
  16: { tool: 'Bash', input: { command: 'ls src/sync' }, result: 'backoff.ts\nengine.ts\nutil.ts\nworker.ts', out: 110 },
  17: { tool: 'Read', input: { file_path: 'src/sync/util.ts' }, result: sentence(700), out: 130 },
  18: { tool: 'Edit', input: { file_path: 'src/sync/util.ts', old_string: 'a', new_string: 'b' }, result: 'edited', out: 160 },
  19: { tool: 'Grep', input: { pattern: 'delay', path: 'src' }, result: sentence(200), out: 120 },
  20: { tool: 'Bash', input: { command: 'npm run typecheck' }, result: sentence(80), out: 110 },
  21: { tool: 'mcp__issues__list_issues', input: { input: 'sync' }, result: sentence(400), out: 120 },
  22: { tool: 'Read', input: { file_path: 'src/sync/worker.ts' }, result: sentence(900), out: 130 },
  23: { tool: 'Edit', input: { file_path: 'src/sync/worker.ts', old_string: 'x', new_string: 'y' }, result: 'edited', out: 200 },
  24: { tool: 'Bash', input: { command: 'npm test' }, result: testOutput(12), out: 150 },
  25: { tool: 'Bash', input: { command: 'git diff --stat' }, result: sentence(60), out: 100 },
  26: { tool: 'mcp__docs__get_doc', input: { input: 'backoff' }, result: sentence(500), out: 120 },
  27: { tool: 'Edit', input: { file_path: 'src/sync/engine.ts', old_string: 'x', new_string: 'y' }, result: 'edited', out: 180 },
  // Index COMPACT_AT: compaction happens before this request.
  28: { tool: 'Bash', input: { command: 'npm test' }, result: testOutput(12), out: 150 },
};
for (let i = 29; i < MAIN_REQUESTS - 1; i++) {
  plan[i] = i % 2
    ? { tool: 'Read', input: { file_path: `src/sync/part-${i}.ts` }, result: sentence(120), out: 140 }
    : { tool: 'Edit', input: { file_path: 'src/sync/worker.ts', old_string: 'a', new_string: 'b' }, result: 'edited', out: 170 };
}

// ---- record builders -------------------------------------------------------------------------

const records = [];
const base = (type, extra = {}) => ({
  type,
  uuid: uuid(),
  timestamp: tick(),
  sessionId: SESSION_ID,
  version: VERSION,
  cwd: CWD,
  gitBranch: 'main',
  userType: 'external',
  entrypoint: 'cli',
  ...extra,
});
const usage = ({ input, cacheRead, cacheWrite, output, thinking = 0 }) => ({
  input_tokens: input,
  cache_creation_input_tokens: cacheWrite,
  cache_read_input_tokens: cacheRead,
  cache_creation: { ephemeral_5m_input_tokens: cacheWrite, ephemeral_1h_input_tokens: 0 },
  output_tokens: output,
  output_tokens_details: { thinking_tokens: thinking },
  service_tier: 'standard',
  speed: 'standard',
  inference_geo: 'global',
  server_tool_use: { web_search_requests: 0, web_fetch_requests: 0 },
});
const assistant = (messageId, model, content, u, stop = 'tool_use', agentId) =>
  base('assistant', {
    ...(agentId ? { isSidechain: true, agentId } : { isSidechain: false }),
    requestId: `req_${messageId}`,
    message: { id: messageId, type: 'message', role: 'assistant', model, content, stop_reason: stop, stop_sequence: null, usage: u },
  });
const toolResult = (toolUseId, text, toolUseResult, agentId) =>
  base('user', {
    ...(agentId ? { isSidechain: true, agentId } : { isSidechain: false }),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: toolUseId, content: text, is_error: false }] },
    ...(toolUseResult ? { toolUseResult } : {}),
  });

// Session preamble: prompt, hidden prefix snapshot, instructions.
records.push(base('user', { parentUuid: null, isSidechain: false, promptId: uuid(), permissionMode: 'default', message: { role: 'user', content: USER_PROMPT } }));
records.push(base('attachment', { isSidechain: false, attachment: { type: 'prompt_snapshot', systemPrompt: SYSTEM_PROMPT, tools: TOOLS } }));
records.push(base('attachment', { isSidechain: false, attachment: { type: 'instructions' }, rendered: [{ content: INSTRUCTIONS }], renderedRole: 'user' }));

let prompt = tokensOf(SYSTEM_PROMPT.join('') + TOOLS.map((t) => t.description + JSON.stringify(t.schema)).join('') + INSTRUCTIONS + USER_PROMPT);
let cached = 0;
let reqN = 0;
let subagentSpawned = false;

for (let i = 0; i < MAIN_REQUESTS - 1; i++) {
  if (i === COMPACT_AT) {
    const pre = prompt;
    const summary = sentence(900);
    const post = tokensOf(summary) + 9000;
    records.push(base('system', { parentUuid: null, isSidechain: false, subtype: 'compact_boundary', content: 'Conversation compacted', level: 'info', isMeta: false, compactMetadata: { trigger: 'auto', preTokens: pre, postTokens: post, durationMs: 6400 } }));
    records.push(base('user', { isCompactSummary: true, isVisibleInTranscriptOnly: true, message: { role: 'user', content: [{ type: 'text', text: summary }] } }));
    prompt = post;
    cached = 0; // the summary and prefix are written to the cache again
  }
  const step = plan[i];
  const messageId = `msg_demo_${String(++reqN).padStart(3, '0')}`;
  const toolUseId = `toolu_demo_${String(i).padStart(3, '0')}`;
  const out = step.out + randInt(0, 40);
  const thinkingTokens = Math.round(out * 0.6);
  const cacheRead = cached;
  const cacheWrite = prompt - cached;
  records.push(assistant(messageId, MAIN_MODEL, [
    { type: 'thinking', thinking: sentence(40), signature: hex(24) },
    { type: 'tool_use', id: toolUseId, name: step.tool, input: step.input, caller: { type: 'direct' } },
  ], usage({ input: randInt(1, 4), cacheRead, cacheWrite, output: out, thinking: thinkingTokens })));
  // Streaming: Claude Code writes one line per content block, with identical usage.
  records.push(assistant(messageId, MAIN_MODEL, [
    { type: 'thinking', thinking: sentence(40), signature: hex(24) },
  ], usage({ input: records.at(-1).message.usage.input_tokens, cacheRead, cacheWrite, output: out, thinking: thinkingTokens })));
  cached = prompt;
  prompt += out;

  let resultText = step.result;
  if (step.repeatOf !== undefined) resultText = plan[step.repeatOf].result; // identical content re-read
  let toolUseResult;
  let agentId;
  if (step.agent && !subagentSpawned) {
    subagentSpawned = true;
    agentId = SUBAGENT_ID;
    toolUseResult = { agentId, agentType: 'Explore', status: 'completed', content: [{ type: 'text', text: resultText }], totalTokens: 9800, totalToolUseCount: 3 };
  } else if (step.tool === 'Bash') {
    toolUseResult = { stdout: resultText, stderr: '', interrupted: false, isImage: false, noOutputExpected: false };
  } else if (step.tool === 'Read') {
    toolUseResult = { type: 'text', file: { filePath: step.input.file_path, content: resultText } };
  }
  records.push(toolResult(toolUseId, resultText, toolUseResult, undefined));
  prompt += tokensOf(resultText) + 20;
}

// Final answer (no tool call).
{
  const messageId = `msg_demo_${String(++reqN).padStart(3, '0')}`;
  const out = 380;
  records.push(assistant(messageId, MAIN_MODEL, [{ type: 'text', text: sentence(120) }], usage({ input: 2, cacheRead: cached, cacheWrite: prompt - cached, output: out, thinking: 200 }), 'end_turn'));
}

// Subagent (Explore) on a smaller model. The Agent tool result above links it by agentId.
const subLines = [];
const subPrompt = sentence(30);
let subPromptTokens = tokensOf(subPrompt) + 6000;
let subCached = 0;
subLines.push(JSON.stringify({ parentUuid: null, isSidechain: true, agentId: SUBAGENT_ID, type: 'user', uuid: uuid(), timestamp: tick(), sessionId: SESSION_ID, version: VERSION, cwd: CWD, userType: 'external', entrypoint: 'cli', message: { role: 'user', content: subPrompt } }));
for (let k = 0; k < 4; k++) {
  const messageId = `msg_sub_${k + 1}`;
  const out = 180 + k * 20;
  const toolUseId = `toolu_sub_${k}`;
  subLines.push(JSON.stringify(base('assistant', {
    isSidechain: true, agentId: SUBAGENT_ID, requestId: `req_${messageId}`,
    message: { id: messageId, type: 'message', role: 'assistant', model: SUB_MODEL, content: [{ type: 'tool_use', id: toolUseId, name: k === 3 ? 'Bash' : 'Grep', input: { pattern: 'retry', path: 'test' }, caller: { type: 'direct' } }], stop_reason: 'tool_use', stop_sequence: null, usage: usage({ input: 2, cacheRead: subCached, cacheWrite: subPromptTokens - subCached, output: out }) },
  })));
  subCached = subPromptTokens;
  const res = sentence(150);
  subLines.push(JSON.stringify(toolResult(toolUseId, res, undefined, SUBAGENT_ID)));
  subPromptTokens += tokensOf(res) + out;
}
subLines.push(JSON.stringify(base('assistant', {
  isSidechain: true, agentId: SUBAGENT_ID, requestId: 'req_msg_sub_5',
  message: { id: 'msg_sub_5', type: 'message', role: 'assistant', model: SUB_MODEL, content: [{ type: 'text', text: sentence(60) }], stop_reason: 'end_turn', stop_sequence: null, usage: usage({ input: 2, cacheRead: subCached, cacheWrite: subPromptTokens - subCached, output: 240 }) },
})));

// ---- write files -----------------------------------------------------------------------------

const mainFile = path.join(projectDir, `${SESSION_ID}.jsonl`);
const subDir = path.join(projectDir, SESSION_ID, 'subagents');
fs.mkdirSync(subDir, { recursive: true });
fs.writeFileSync(mainFile, records.map((r) => JSON.stringify(r)).join('\n') + '\n');
fs.writeFileSync(path.join(subDir, `agent-${SUBAGENT_ID}.jsonl`), subLines.join('\n') + '\n');
fs.writeFileSync(path.join(subDir, `agent-${SUBAGENT_ID}.meta.json`), JSON.stringify({ agentType: 'Explore', description: 'Survey sync tests' }) + '\n');

console.log(`Wrote synthetic demo session (${reqN} main requests, 1 compaction, 1 subagent):`);
console.log(mainFile);
