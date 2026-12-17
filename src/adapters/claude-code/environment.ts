import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import type { EnvironmentInfo } from '../../types.js';
import { claudeDir } from './locate.js';

/**
 * Reads local Claude Code configuration to detect installed optimisation tools and MCP servers.
 *
 * Privacy: only names and booleans are extracted. Values of environment variables (other than
 * two documented feature flags), credentials, OAuth/account data and any other keys of
 * ~/.claude.json are never read into the result, displayed or stored.
 */

type Rec = Record<string, any>;

function readJson(file: string): Rec | undefined {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8')) as Rec;
  } catch {
    return undefined;
  }
}

function onPath(bin: string): boolean {
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  const exts = process.platform === 'win32' ? (process.env.PATHEXT ?? '.EXE;.CMD;.BAT').split(';').concat(['']) : [''];
  for (const d of dirs) {
    for (const e of exts) {
      try {
        if (fs.statSync(path.join(d, bin + e.toLowerCase())).isFile()) return true;
      } catch {
        /* not here */
      }
    }
  }
  return false;
}

function hookCommands(settings: Rec | undefined): string[] {
  const out: string[] = [];
  const hooks = settings?.hooks as Rec | undefined;
  if (!hooks || typeof hooks !== 'object') return out;
  for (const groups of Object.values(hooks)) {
    if (!Array.isArray(groups)) continue;
    for (const g of groups) for (const h of (g?.hooks ?? []) as Rec[]) if (typeof h?.command === 'string') out.push(h.command);
  }
  return out;
}

export function detectEnvironment(cwd?: string): EnvironmentInfo {
  const home = claudeDir();
  const settingsFiles: [string, string][] = [
    ['user', path.join(home, 'settings.json')],
    ['user-local', path.join(home, 'settings.local.json')],
  ];
  if (cwd) {
    settingsFiles.push(['project', path.join(cwd, '.claude', 'settings.json')]);
    settingsFiles.push(['project-local', path.join(cwd, '.claude', 'settings.local.json')]);
  }
  const enabledPlugins = new Set<string>();
  const hookCmds: string[] = [];
  let toolSearchFlag: string | undefined;
  let codeModeFlag: string | undefined;
  let statusLineConfigured = false;
  let statusLineIsTokenFerret = false;
  for (const [, file] of settingsFiles) {
    const s = readJson(file);
    if (!s) continue;
    if (s.enabledPlugins && typeof s.enabledPlugins === 'object') {
      for (const [k, v] of Object.entries(s.enabledPlugins)) if (v) enabledPlugins.add(k);
    }
    hookCmds.push(...hookCommands(s));
    if (s.env && typeof s.env === 'object') {
      if (typeof s.env.ENABLE_TOOL_SEARCH === 'string') toolSearchFlag = s.env.ENABLE_TOOL_SEARCH;
      if (s.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE !== undefined) codeModeFlag = String(s.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE);
    }
    if (s.statusLine) {
      statusLineConfigured = true;
      if (typeof s.statusLine.command === 'string' && /tokenferret/i.test(s.statusLine.command)) statusLineIsTokenFerret = true;
    }
  }
  toolSearchFlag ??= process.env.ENABLE_TOOL_SEARCH;
  codeModeFlag ??= process.env.CLAUDE_CODE_EXPERIMENTAL_CODE_MODE;

  // MCP servers: names only.
  const mcp: { name: string; scope: string }[] = [];
  const userCfg = readJson(path.join(os.homedir(), '.claude.json'));
  if (userCfg?.mcpServers && typeof userCfg.mcpServers === 'object') for (const n of Object.keys(userCfg.mcpServers)) mcp.push({ name: n, scope: 'user' });
  if (cwd && userCfg?.projects && typeof userCfg.projects === 'object') {
    const norm = (p: string) => path.resolve(p).toLowerCase();
    for (const [p, v] of Object.entries(userCfg.projects as Rec)) {
      if (norm(p) === norm(cwd) && v?.mcpServers) for (const n of Object.keys(v.mcpServers)) mcp.push({ name: n, scope: 'local' });
    }
  }
  if (cwd) {
    const proj = readJson(path.join(cwd, '.mcp.json'));
    if (proj?.mcpServers) for (const n of Object.keys(proj.mcpServers)) mcp.push({ name: n, scope: 'project' });
  }

  // Instruction files on disk (sizes only), used when transcripts do not log them.
  const instructionFiles: EnvironmentInfo['instructionFiles'] = [];
  const addFile = (p: string, scope: string) => {
    try {
      const st = fs.statSync(p);
      if (st.isFile()) instructionFiles.push({ path: p, scope, chars: st.size, estTokens: Math.round(st.size / 3.9) });
    } catch {
      /* absent */
    }
  };
  addFile(path.join(home, 'CLAUDE.md'), 'user');
  if (cwd) {
    let dir = path.resolve(cwd);
    for (let i = 0; i < 20; i++) {
      addFile(path.join(dir, 'CLAUDE.md'), dir === path.resolve(cwd) ? 'project' : 'ancestor');
      addFile(path.join(dir, 'CLAUDE.local.md'), 'project-local');
      addFile(path.join(dir, '.claude', 'CLAUDE.md'), 'project');
      const parent = path.dirname(dir);
      if (parent === dir) break;
      dir = parent;
    }
  }

  const pluginNames = [...enabledPlugins];
  const hasPlugin = (re: RegExp) => pluginNames.some((p) => re.test(p));
  const detectedTools: Record<string, boolean> = {
    rtk: hookCmds.some((c) => /\brtk\b/.test(c)) || onPath('rtk'),
    contextMode: hasPlugin(/context-mode/i) || mcp.some((m) => /context-mode/i.test(m.name)),
    serena: mcp.some((m) => /serena/i.test(m.name)),
    toolSearch: toolSearchFlag === undefined ? true : !/^(false|0|off)$/i.test(toolSearchFlag),
    codeMode: codeModeFlag !== undefined && /^(1|true|on)$/i.test(codeModeFlag),
    tokenferretStatusLine: statusLineIsTokenFerret,
  };
  return {
    instructionFiles,
    mcpServers: mcp,
    enabledPlugins: pluginNames,
    hooksConfigured: hookCmds.map((c) => c.split(/\s+/)[0]?.replace(/^.*[\\/]/, '') ?? ''),
    detectedTools,
    statusLineConfigured,
  };
}
