import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SessionFiles } from './parser.js';

/** Root of Claude Code's per-project transcripts (respects CLAUDE_CONFIG_DIR). */
export function claudeDir(): string {
  return process.env.CLAUDE_CONFIG_DIR || path.join(os.homedir(), '.claude');
}

export function projectsDir(): string {
  return path.join(claudeDir(), 'projects');
}

/** Claude Code encodes a working directory by replacing every non-alphanumeric character with '-'. */
export function encodeCwd(cwd: string): string {
  return path.resolve(cwd).replace(/[^A-Za-z0-9]/g, '-');
}

export interface SessionRef extends SessionFiles {
  mtimeMs: number;
  size: number;
}

function subagentFiles(projectPath: string, sessionId: string): string[] {
  const dir = path.join(projectPath, sessionId, 'subagents');
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.jsonl'))
      .map((f) => path.join(dir, f));
  } catch {
    return [];
  }
}

/** List main session files (one per session) with their subagent files. */
export function listSessions(opts: { project?: string; root?: string } = {}): SessionRef[] {
  const root = opts.root ?? projectsDir();
  let projects: string[];
  try {
    projects = fs.readdirSync(root, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name);
  } catch {
    return [];
  }
  if (opts.project) projects = projects.filter((p) => p === opts.project);
  const out: SessionRef[] = [];
  for (const project of projects) {
    const pdir = path.join(root, project);
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(pdir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      if (!e.isFile() || !e.name.endsWith('.jsonl')) continue;
      const main = path.join(pdir, e.name);
      const sessionId = e.name.replace(/\.jsonl$/, '');
      const subagents = subagentFiles(pdir, sessionId);
      let mtimeMs = 0;
      let size = 0;
      for (const f of [main, ...subagents]) {
        try {
          const st = fs.statSync(f);
          mtimeMs = Math.max(mtimeMs, st.mtimeMs);
          size += st.size;
        } catch {
          /* file vanished */
        }
      }
      out.push({ sessionId, project, main, subagents, mtimeMs, size });
    }
  }
  return out.sort((a, b) => b.mtimeMs - a.mtimeMs);
}

/**
 * Resolve which session to analyse:
 *  1. an explicit transcript path,
 *  2. an explicit session id (prefix match allowed),
 *  3. the most recently active session for the current working directory,
 *  4. the most recently active session anywhere.
 */
export function resolveSession(opts: { sessionId?: string; transcriptPath?: string; cwd?: string; root?: string }): SessionRef | undefined {
  if (opts.transcriptPath) {
    // An explicit transcript that does not exist yet (brand-new session) must not fall back to another session.
    if (!fs.existsSync(opts.transcriptPath)) return undefined;
    const main = path.resolve(opts.transcriptPath);
    const pdir = path.dirname(main);
    const sessionId = path.basename(main).replace(/\.jsonl$/, '');
    const subagents = subagentFiles(pdir, sessionId);
    const st = fs.statSync(main);
    return { sessionId, project: path.basename(pdir), main, subagents, mtimeMs: st.mtimeMs, size: st.size };
  }
  const all = listSessions({ root: opts.root });
  if (opts.sessionId) {
    const exact = all.find((s) => s.sessionId === opts.sessionId);
    if (exact) return exact;
    const prefixed = all.filter((s) => s.sessionId.startsWith(opts.sessionId!));
    return prefixed.length === 1 ? prefixed[0] : undefined;
  }
  if (opts.cwd) {
    const enc = encodeCwd(opts.cwd).toLowerCase();
    const match = all.find((s) => s.project.toLowerCase() === enc);
    if (match) return match;
  }
  return all[0];
}
