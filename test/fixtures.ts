/**
 * Synthetic fixture builders for Claude Code style JSONL transcripts.
 * Every record carries a unique uuid and ISO timestamp. No real prompts or code are used.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionFiles } from '../src/adapters/claude-code/parser.js';

const BASE_MS = Date.parse('2026-06-01T10:00:00.000Z');
let seq = 0;

/** Unique, deterministic uuid-shaped id. */
export const uuid = (): string => `00000000-0000-4000-8000-${(++seq).toString(16).padStart(12, '0')}`;

/** ISO timestamp `minutes` (and optional seconds) after the fixture base time. */
export const at = (minutes: number, seconds = 0): string => new Date(BASE_MS + minutes * 60_000 + seconds * 1000).toISOString();

/** Epoch milliseconds for the same offset as `at`. */
export const atMs = (minutes: number, seconds = 0): number => BASE_MS + minutes * 60_000 + seconds * 1000;

export interface UsageSpec {
  input?: number;
  cacheRead?: number;
  cacheWrite5m?: number;
  cacheWrite1h?: number;
  output?: number;
  /** Write only the aggregate cache_creation_input_tokens (older logs, no TTL breakdown). */
  legacyCacheCreation?: number;
  speed?: string;
  webSearch?: number;
}

/** Build a `message.usage` object shaped like the real API response. */
export function usageJson(u: UsageSpec): Record<string, unknown> {
  const w5 = u.cacheWrite5m ?? 0;
  const w1 = u.cacheWrite1h ?? 0;
  const out: Record<string, unknown> = {
    input_tokens: u.input ?? 0,
    cache_read_input_tokens: u.cacheRead ?? 0,
    output_tokens: u.output ?? 0,
    service_tier: 'standard',
    server_tool_use: { web_search_requests: u.webSearch ?? 0, web_fetch_requests: 0 },
  };
  if (u.legacyCacheCreation !== undefined) {
    out.cache_creation_input_tokens = u.legacyCacheCreation;
  } else {
    out.cache_creation_input_tokens = w5 + w1;
    out.cache_creation = { ephemeral_5m_input_tokens: w5, ephemeral_1h_input_tokens: w1 };
  }
  if (u.speed) out.speed = u.speed;
  return out;
}

export const textBlock = (text: string) => ({ type: 'text', text });
export const thinkingBlock = (text = 'synthetic reasoning placeholder') => ({ type: 'thinking', thinking: text, signature: 'sig' });
export const toolUseBlock = (id: string, name: string, input: Record<string, unknown>) => ({ type: 'tool_use', id, name, input, caller: { type: 'direct' } });

interface BaseOpts {
  ts: string;
  uuid?: string;
  isSidechain?: boolean;
}

const common = (o: BaseOpts) => ({
  uuid: o.uuid ?? uuid(),
  timestamp: o.ts,
  isSidechain: o.isSidechain ?? false,
  sessionId: 'fixture-session',
  version: '2.1.329',
  cwd: 'C:/work/demo',
  gitBranch: 'main',
  userType: 'external',
  entrypoint: 'cli',
});

export interface AssistantOpts extends BaseOpts {
  messageId: string;
  model?: string;
  usage?: UsageSpec;
  content?: unknown[];
  requestId?: string;
  stopReason?: string | null;
}

/** One assistant record. Streaming: call once per content block with the same messageId and usage. */
export function assistantLine(o: AssistantOpts): string {
  return JSON.stringify({
    type: 'assistant',
    ...common(o),
    requestId: o.requestId ?? `req_${o.messageId}`,
    message: {
      id: o.messageId,
      type: 'message',
      role: 'assistant',
      model: o.model ?? 'claude-opus-5-5',
      content: o.content ?? [textBlock('synthetic reply')],
      stop_reason: o.stopReason ?? null,
      stop_sequence: null,
      usage: usageJson(o.usage ?? { input: 2, output: 50 }),
    },
  });
}

/** A typed user prompt (plain string content). */
export function userPromptLine(text: string, o: BaseOpts): string {
  return JSON.stringify({ type: 'user', ...common(o), message: { role: 'user', content: text } });
}

/** A user record carrying tool_result blocks for earlier tool_use ids. */
export function toolResultLine(o: BaseOpts & { toolUseId: string; text: string; isError?: boolean; toolUseResult?: Record<string, unknown> }): string {
  return JSON.stringify({
    type: 'user',
    ...common(o),
    message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: o.toolUseId, content: o.text, is_error: o.isError ?? false }] },
    ...(o.toolUseResult ? { toolUseResult: o.toolUseResult } : {}),
  });
}

/** System record marking a compaction boundary. */
export function compactBoundaryLine(o: BaseOpts & { trigger?: string; preTokens?: number }): string {
  return JSON.stringify({
    type: 'system',
    subtype: 'compact_boundary',
    content: 'Conversation compacted',
    isMeta: false,
    ...common(o),
    compactMetadata: { trigger: o.trigger ?? 'auto', preTokens: o.preTokens ?? 150_000 },
  });
}

/** The summary user record that follows a compaction. */
export function compactSummaryLine(text: string, o: BaseOpts): string {
  return JSON.stringify({ type: 'user', isCompactSummary: true, ...common(o), message: { role: 'user', content: [textBlock(text)] } });
}

/** Attachment record. Only records with `rendered` reach the model. */
export function attachmentLine(o: BaseOpts & { attachmentType: string; rendered?: string; extra?: Record<string, unknown> }): string {
  return JSON.stringify({
    type: 'attachment',
    ...common(o),
    attachment: { type: o.attachmentType, ...(o.extra ?? {}) },
    ...(o.rendered !== undefined ? { rendered: [{ content: o.rendered }] } : {}),
  });
}

/** prompt_snapshot attachment: hidden prefix (system prompt and tool definitions). */
export function promptSnapshotLine(o: BaseOpts & { systemPrompt: string[]; tools: { name: string; description: string; schema?: Record<string, unknown> }[] }): string {
  return JSON.stringify({
    type: 'attachment',
    ...common(o),
    attachment: { type: 'prompt_snapshot', systemPrompt: o.systemPrompt, tools: o.tools.map((t) => ({ name: t.name, description: t.description, schema: t.schema ?? { type: 'object', properties: {} } })) },
  });
}

/** Any other record, passed through as-is (for malformed or bookkeeping lines). */
export const rawLine = (obj: unknown): string => JSON.stringify(obj);

/** Join lines into file content. */
export const jsonl = (lines: string[]): string => lines.join('\n') + '\n';

export interface TestSession extends SessionFiles {
  root: string;
}

export interface SubagentSpec {
  agentId: string;
  lines: string[];
  meta?: { agentType?: string; description?: string };
}

/**
 * Write a session to a fresh temp dir:
 *   <root>/<sessionId>.jsonl
 *   <root>/<sessionId>/subagents/agent-<id>.jsonl (+ .meta.json when meta is given)
 */
export function writeSession(opts: { mainLines: string[]; sessionId?: string; project?: string; subagents?: SubagentSpec[] }): TestSession {
  const sessionId = opts.sessionId ?? `session-${(++seq).toString(16)}`;
  const project = opts.project ?? 'demo-project';
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenferret-test-'));
  const main = path.join(root, `${sessionId}.jsonl`);
  fs.writeFileSync(main, jsonl(opts.mainLines));
  const subagents: string[] = [];
  for (const sa of opts.subagents ?? []) {
    const dir = path.join(root, sessionId, 'subagents');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `agent-${sa.agentId}.jsonl`);
    fs.writeFileSync(file, jsonl(sa.lines));
    if (sa.meta) fs.writeFileSync(path.join(dir, `agent-${sa.agentId}.meta.json`), JSON.stringify(sa.meta));
    subagents.push(file);
  }
  return { root, sessionId, project, main, subagents };
}

/** Remove a session's temp directory. */
export function cleanupSession(s: TestSession): void {
  fs.rmSync(s.root, { recursive: true, force: true });
}
