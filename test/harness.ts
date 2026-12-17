/**
 * Scripted-session builders and CLI/hook runners for tests. Builds on test/fixtures.ts.
 * Every CLI run gets its own TOKENFERRET_HOME and CLAUDE_CONFIG_DIR so the real ~/.tokenferret and
 * ~/.claude are never touched.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  assistantLine,
  textBlock,
  toolResultLine,
  toolUseBlock,
  userPromptLine,
  writeSession,
  at,
  type TestSession,
  type UsageSpec,
} from './fixtures.js';
import { parseSession } from '../src/adapters/claude-code/parser.js';
import { analyseSession, type SessionAnalytics } from '../src/core/analyze.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const CLI = path.join(ROOT, 'dist', 'cli.js');
export const HOOK = path.join(ROOT, 'dist', 'hook.js');

/** Fresh temp directory (caller removes it). */
export function tmpDir(prefix = 'tl-test-'): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), prefix));
}

export interface Isolated {
  home: string;
  claudeDir: string;
}

/** Create a fresh TOKENFERRET_HOME and CLAUDE_CONFIG_DIR pair. */
export function isolated(): Isolated {
  return { home: tmpDir('tl-home-'), claudeDir: tmpDir('tl-claude-') };
}

export function removeIsolated(iso: Isolated): void {
  fs.rmSync(iso.home, { recursive: true, force: true });
  fs.rmSync(iso.claudeDir, { recursive: true, force: true });
}

export interface RunResult {
  status: number | null;
  stdout: string;
  stderr: string;
}

/** Run a node script with isolated state. Colours are off unless the caller passes extra env. */
export function runNode(
  script: string,
  args: string[],
  iso: Isolated,
  opts: { stdin?: string; cwd?: string; extraEnv?: Record<string, string> } = {},
): RunResult {
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    TOKENFERRET_HOME: iso.home,
    CLAUDE_CONFIG_DIR: iso.claudeDir,
    NO_COLOR: '1',
    FORCE_COLOR: '0',
    ...(opts.extraEnv ?? {}),
  };
  const r = spawnSync(process.execPath, [script, ...args], {
    input: opts.stdin ?? '',
    encoding: 'utf8',
    env,
    cwd: opts.cwd ?? iso.home,
    timeout: 60_000,
  });
  return { status: r.status, stdout: r.stdout ?? '', stderr: r.stderr ?? '' };
}

export const runCli = (args: string[], iso: Isolated, opts?: { stdin?: string; cwd?: string }) => runNode(CLI, args, iso, opts);
export const runHook = (input: unknown, iso: Isolated) => runNode(HOOK, [], iso, { stdin: typeof input === 'string' ? input : JSON.stringify(input) });

/** Parse and analyse a written session. */
export async function analyseFiles(s: TestSession, opts: { contextWindowHint?: number } = {}): Promise<SessionAnalytics> {
  const model = await parseSession(s);
  return analyseSession(model, opts);
}

export interface Step {
  kind: 'bash' | 'read' | 'text';
  /** bash: command; read: file path. */
  target?: string;
  /** Tool output text (bash/read). */
  output?: string;
  /** Per-request usage. */
  usage?: UsageSpec;
}

export const DEFAULT_USAGE: UsageSpec = { input: 1200, cacheRead: 20_000, cacheWrite5m: 0, output: 120 };

/**
 * Build a scripted main-thread transcript: one prompt, then one assistant request per step
 * (tool_use for bash/read, followed by its tool_result), then a closing text reply.
 * Returns the JSONL lines. Message ids and tool ids are unique per call.
 */
export function scriptedLines(sessionTag: string, steps: Step[], promptText = 'work on the task'): string[] {
  const lines: string[] = [];
  let minute = 0;
  lines.push(userPromptLine(promptText, { ts: at(minute++) }));
  steps.forEach((s, i) => {
    const msgId = `msg_${sessionTag}_${i}`;
    const tuId = `tu_${sessionTag}_${i}`;
    const usage = s.usage ?? DEFAULT_USAGE;
    if (s.kind === 'text') {
      lines.push(assistantLine({ messageId: msgId, ts: at(minute++), usage, content: [textBlock('thinking out loud')] }));
      return;
    }
    const block =
      s.kind === 'bash'
        ? toolUseBlock(tuId, 'Bash', { command: s.target ?? 'echo ok' })
        : toolUseBlock(tuId, 'Read', { file_path: s.target ?? 'src/index.ts' });
    lines.push(assistantLine({ messageId: msgId, ts: at(minute++), usage, content: [block] }));
    lines.push(toolResultLine({ ts: at(minute++), toolUseId: tuId, text: s.output ?? '' }));
  });
  lines.push(assistantLine({ messageId: `msg_${sessionTag}_end`, ts: at(minute++), usage: DEFAULT_USAGE, content: [textBlock('done')] }));
  return lines;
}

/** Repeat a block of text n times with newlines, for building large tool outputs. */
export function bigText(line: string, n: number): string {
  return Array.from({ length: n }, (_, i) => `${line} ${i}`).join('\n');
}
