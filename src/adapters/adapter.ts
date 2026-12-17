import type { EnvironmentInfo, SessionModel } from '../types.js';
import { listSessions, resolveSession, type SessionRef } from './claude-code/locate.js';
import { parseSession } from './claude-code/parser.js';
import { detectEnvironment } from './claude-code/environment.js';

/**
 * Interface every coding-agent adapter implements. Everything downstream (analysis, optimiser,
 * storage, renderers) depends only on SessionModel, so supporting another agent (Codex, OpenCode,
 * Pi, …) means implementing this interface — nothing else changes.
 */
export interface AgentAdapter<Ref extends { sessionId: string } = SessionRef> {
  readonly id: string;
  readonly displayName: string;
  /** All sessions, most recently active first. */
  listSessions(opts?: { project?: string }): Ref[];
  /** Pick one session from explicit ids/paths or the working directory. */
  resolveSession(opts: { sessionId?: string; transcriptPath?: string; cwd?: string }): Ref | undefined;
  /** Parse raw logs into the agent-independent model. Must tolerate malformed input. */
  parse(ref: Ref): Promise<SessionModel>;
  /** Read-only inspection of local configuration (names and flags only, never secrets). */
  detectEnvironment(cwd?: string): EnvironmentInfo;
}

export const claudeCodeAdapter: AgentAdapter<SessionRef> = {
  id: 'claude-code',
  displayName: 'Claude Code',
  listSessions: (opts) => listSessions(opts),
  resolveSession: (opts) => resolveSession(opts),
  parse: (ref) => parseSession(ref),
  detectEnvironment: (cwd) => detectEnvironment(cwd),
};

export const ADAPTERS: AgentAdapter<SessionRef>[] = [claudeCodeAdapter];
