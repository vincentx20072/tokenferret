import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/**
 * Deciding whether a prompt is one of the two commands TokenFerret answers. Shared by the fast hook
 * entry (src/hook.ts) and the CLI, and limited to Node built-ins so the hook stays cheap.
 *
 * Two Claude Code hooks call it:
 *  - UserPromptExpansion fires after Claude Code has resolved a slash command, and says which command
 *    it resolved to and where that command came from. It is the reliable signal: TokenFerret answers
 *    only when the command is its own plugin command, so a project's or user's own `/analytics` runs.
 *  - UserPromptSubmit sees the raw typed text before resolution. It is kept as a narrow safety net
 *    for when no expansion happens (for example `claude -p`, where a bare `/analytics` is not
 *    resolved to a plugin command), and steps aside whenever the text could mean something else.
 */

export type Command = 'analytics' | 'optimise';

/**
 * `/analytics`, `/optimise`, `/optimize` or their `/tokenferret:` namespaced forms, followed by
 * whitespace or the end of the prompt — never other commands such as `/optimize-images`.
 */
export const COMMAND_RE = /^\s*\/(tokenferret:)?(analytics|optimi[sz]e)(?=\s|$)/i;

const toCommand = (name: string): Command => (name.toLowerCase().startsWith('optimi') ? 'optimise' : 'analytics');

export interface TypedCommand {
  command: Command;
  /** The name as typed, lower-cased and without the namespace: `analytics`, `optimise` or `optimize`. */
  name: string;
  /** Typed as `/tokenferret:…`, which can only mean TokenFerret. */
  namespaced: boolean;
  /** Anything but whitespace follows the command. */
  hasArgs: boolean;
}

/** What the prompt text starts with, whoever owns that command name. */
export function parseCommand(prompt: unknown): TypedCommand | undefined {
  if (typeof prompt !== 'string') return undefined;
  const m = COMMAND_RE.exec(prompt);
  if (!m) return undefined;
  return { command: toCommand(m[2]), name: m[2].toLowerCase(), namespaced: !!m[1], hasArgs: /\S/.test(prompt.slice(m[0].length)) };
}

/** The command the prompt starts with, ignoring who owns it. */
export function matchCommand(prompt: unknown): Command | undefined {
  return parseCommand(prompt)?.command;
}

/** UserPromptExpansion: answer only when Claude Code resolved the prompt to TokenFerret's own command. */
export function expandedCommand(input: Record<string, unknown>): Command | undefined {
  if (input.command_source !== 'plugin' || typeof input.command_name !== 'string') return undefined;
  const m = /^tokenferret:(analytics|optimi[sz]e)$/i.exec(input.command_name.trim());
  return m ? toCommand(m[1]) : undefined;
}

/**
 * UserPromptSubmit safety net. `/tokenferret:analytics` always counts. A bare `/analytics` counts only
 * when nothing follows it (`/analytics why is my dashboard empty?` is a question for the model) and
 * no project or user command or skill of that name exists, because the bare name is theirs first.
 */
export function submittedCommand(prompt: unknown, cwd?: string): Command | undefined {
  const typed = parseCommand(prompt);
  if (!typed) return undefined;
  if (typed.namespaced) return typed.command;
  if (typed.hasArgs || hasOwnCommand(typed.name, cwd)) return undefined;
  return typed.command;
}

/** The command a hook input asks TokenFerret to answer, if any. */
export function commandForHook(input: Record<string, unknown>): Command | undefined {
  if (input.hook_event_name === 'UserPromptExpansion') return expandedCommand(input);
  return submittedCommand(input.prompt, typeof input.cwd === 'string' ? input.cwd : undefined);
}

/**
 * Whether a project or user command or skill called `name` exists: `.claude/commands/<name>.md` or
 * `.claude/skills/<name>/` in the working directory or any folder above it, or in the user's Claude
 * directory (`$CLAUDE_CONFIG_DIR`, else `~/.claude`; the home folder itself is not walked again, so
 * a custom config directory is respected). Erring towards "exists" only means TokenFerret steps aside
 * for the bare name.
 */
export function hasOwnCommand(name: string, cwd?: string): boolean {
  const roots: string[] = [process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude')];
  if (cwd) {
    const home = path.resolve(os.homedir());
    let dir = path.resolve(cwd);
    for (let depth = 0; depth < 32; depth++) {
      if (dir !== home) roots.push(path.join(dir, '.claude'));
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }
  return roots.some((root) => {
    try {
      return fs.existsSync(path.join(root, 'commands', `${name}.md`)) || fs.existsSync(path.join(root, 'skills', name));
    } catch {
      return false;
    }
  });
}
