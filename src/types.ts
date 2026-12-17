/**
 * Shared TokenFerret data model.
 *
 * Adapters (one per coding agent) turn raw agent logs into a SessionModel.
 * The analysis engine turns a SessionModel into SessionAnalytics.
 * Renderers, storage and the optimiser only ever consume SessionAnalytics.
 */

export type Confidence = 'high' | 'medium' | 'low';

/** Authoritative per-request token usage, as reported by the provider. */
export interface Usage {
  /** Uncached input tokens (Anthropic `input_tokens`). */
  input: number;
  cacheRead: number;
  /** Cache creation, 5-minute TTL. */
  cacheWrite5m: number;
  /** Cache creation, 1-hour TTL. */
  cacheWrite1h: number;
  output: number;
}

export const emptyUsage = (): Usage => ({ input: 0, cacheRead: 0, cacheWrite5m: 0, cacheWrite1h: 0, output: 0 });

export function addUsage(a: Usage, b: Usage): Usage {
  a.input += b.input;
  a.cacheRead += b.cacheRead;
  a.cacheWrite5m += b.cacheWrite5m;
  a.cacheWrite1h += b.cacheWrite1h;
  a.output += b.output;
  return a;
}

export const cacheWrite = (u: Usage) => u.cacheWrite5m + u.cacheWrite1h;
/** Total prompt size of a request: uncached + cache read + cache write. */
export const promptTokens = (u: Usage) => u.input + u.cacheRead + u.cacheWrite5m + u.cacheWrite1h;

/** One billed model request (deduplicated across streaming lines and files). */
export interface ApiRequest {
  key: string;
  messageId: string;
  requestId?: string;
  timestamp: number;
  model: string;
  usage: Usage;
  /** Thread this request belongs to: 'main' or a subagent id. */
  thread: string;
  serviceTier?: string;
  speed?: string;
  webSearchRequests: number;
  webFetchRequests: number;
  stopReason?: string;
  /** Output content of this request contained thinking blocks. */
  hadThinking: boolean;
  /** Thinking tokens, when the provider reports them separately (output_tokens_details). */
  thinkingTokens?: number;
  inferenceGeo?: string;
  /**
   * Set when this response was copied from another session's transcript (a fork, or a resume that
   * copied the history): the id of that session. It was billed there, so totals leave it out.
   */
  inheritedFrom?: string;
}

/** Hierarchical, mutually exclusive context categories (leaf ids). */
export type CategoryId =
  | 'system'
  | 'instructions'
  | 'user'
  | 'assistant.text'
  | 'assistant.thinking'
  | 'tool.read'
  | 'tool.edit'
  | 'tool.terminal.test'
  | 'tool.terminal.build'
  | 'tool.terminal.git_diff'
  | 'tool.terminal.search'
  | 'tool.terminal.other'
  | 'tool.search'
  | 'tool.web'
  | 'tool.mcp'
  | 'tool.subagent'
  | 'tool.skill'
  | 'tool.other'
  | 'injected'
  | 'compaction'
  | 'unattributed';

/** A piece of content observed entering a thread's context. */
export interface ContextItem {
  id: number;
  thread: string;
  category: CategoryId;
  /** Short, redacted human label: e.g. "npm test", "src/app.ts". */
  label: string;
  tool?: string;
  toolUseId?: string;
  /** Characters of observable content (what the model saw, as logged). */
  chars: number;
  /** Heuristic token estimate from content. */
  estTokens: number;
  /** Fingerprint of content (sha1, truncated). Raw content is never stored. */
  fingerprint?: string;
  filePath?: string;
  /** For Read: requested range, used for repeated-read detection. */
  range?: string;
  timestamp: number;
  isError?: boolean;
  /** Bytes the tool reported as total output (if logged), for truncation detection. */
  meta?: Record<string, string | number | boolean>;
}

export type TimelineEvent =
  | { type: 'request'; request: ApiRequest }
  | { type: 'item'; item: ContextItem }
  | { type: 'compaction'; timestamp: number; trigger?: string; preTokens?: number }
  | { type: 'edit'; timestamp: number; filePath: string }
  | { type: 'user-turn'; timestamp: number };

export interface Thread {
  id: string;
  isSubagent: boolean;
  /** Subagent type / description, when linkable to the spawning tool call. */
  agentType?: string;
  description?: string;
  model?: string;
  timeline: TimelineEvent[];
  /** Logged snapshot of the hidden prompt prefix (system prompt + tool definitions), if available. */
  promptSnapshot?: PromptSnapshot;
}

export interface PromptSnapshot {
  systemChars: number;
  builtinToolChars: number;
  mcpToolChars: number;
  builtinTools: number;
  mcpTools: number;
  mcpServers: string[];
}

/** Normalised, agent-independent session produced by an adapter. */
export interface SessionModel {
  agent: string;
  sessionId: string;
  project: string;
  cwd?: string;
  files: string[];
  versions: string[];
  gitBranch?: string;
  startTime: number;
  endTime: number;
  threads: Thread[];
  requests: ApiRequest[];
  userPrompts: number;
  toolCalls: number;
  toolCallsByName: Record<string, number>;
  subagentCalls: number;
  compactions: number;
  malformedLines: number;
  duplicateLines: number;
  /** Subagent transcript files that could not be read and were left out. */
  skippedFiles?: number;
  /** Usage values that were negative, fractional or implausibly large and were treated as 0. */
  implausibleUsage?: number;
  skippedSyntheticMessages: number;
  apiErrors: number;
  /** Context window size reported by the agent, if logged anywhere. */
  contextWindowHint?: number;
}

/** Static environment information used for attribution and recommendations. */
export interface EnvironmentInfo {
  instructionFiles: { path: string; scope: string; chars: number; estTokens: number }[];
  mcpServers: { name: string; scope: string }[];
  enabledPlugins: string[];
  hooksConfigured: string[];
  detectedTools: Record<string, boolean>;
  statusLineConfigured: boolean;
}
