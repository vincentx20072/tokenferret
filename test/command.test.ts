import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { COMMAND_RE, commandForHook, expandedCommand, matchCommand, parseCommand, submittedCommand } from '../src/command.js';

// Temp folders and an empty CLAUDE_CONFIG_DIR so the real ~/.claude is never consulted.
const tempDirs: string[] = [];
const mkdir = (...parts: string[]): string => {
  const dir = path.join(...parts);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
};
const touch = (file: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, '# command\n');
};
let savedConfigDir: string | undefined;
let configDir: string;

beforeEach(() => {
  savedConfigDir = process.env.CLAUDE_CONFIG_DIR;
  configDir = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-cmd-config-'));
  tempDirs.push(configDir);
  process.env.CLAUDE_CONFIG_DIR = configDir;
});

afterEach(() => {
  if (savedConfigDir === undefined) delete process.env.CLAUDE_CONFIG_DIR;
  else process.env.CLAUDE_CONFIG_DIR = savedConfigDir;
  for (const d of tempDirs.splice(0)) fs.rmSync(d, { recursive: true, force: true });
});

const newCwd = (): string => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'tl-cmd-cwd-'));
  tempDirs.push(root);
  return mkdir(root, 'work');
};

describe('command: analytics', () => {
  it.each(['/analytics', '  /analytics  ', '/ANALYTICS', '/tokenferret:analytics', '/analytics please'])('matches %j', (p) => {
    expect(matchCommand(p)).toBe('analytics');
  });
});

describe('command: optimise', () => {
  it.each(['/optimise', '/optimize', '/tokenferret:optimize', '/OPTIMISE'])('matches %j', (p) => {
    expect(matchCommand(p)).toBe('optimise');
  });
});

describe('command: non-matches', () => {
  it.each(['/optimize-images', '/analytics-dashboard', '/optimise.md', '/analyticsx', 'please /analytics', ''])('ignores %j', (p) => {
    expect(matchCommand(p)).toBeUndefined();
  });

  it('ignores non-string input', () => {
    expect(matchCommand(undefined)).toBeUndefined();
    expect(matchCommand(42)).toBeUndefined();
    expect(matchCommand({})).toBeUndefined();
    expect(matchCommand(null)).toBeUndefined();
  });
});

describe('command: COMMAND_RE', () => {
  it('is stateless across repeated tests (no global flag)', () => {
    expect(COMMAND_RE.global).toBe(false);
    expect(COMMAND_RE.test('/analytics')).toBe(true);
    expect(COMMAND_RE.test('/analytics')).toBe(true);
  });
});

describe('command: parseCommand', () => {
  it('reads a bare /analytics with no arguments', () => {
    expect(parseCommand('/analytics')).toEqual({ command: 'analytics', name: 'analytics', namespaced: false, hasArgs: false });
  });

  it('reads a namespaced optimize with arguments as optimise', () => {
    expect(parseCommand('/tokenferret:optimize now')).toEqual({ command: 'optimise', name: 'optimize', namespaced: true, hasArgs: true });
  });

  it('treats trailing whitespace alone as no arguments', () => {
    expect(parseCommand('/analytics   ')?.hasArgs).toBe(false);
  });

  it('returns undefined for non-commands and non-strings', () => {
    expect(parseCommand('fix the bug')).toBeUndefined();
    expect(parseCommand(undefined)).toBeUndefined();
  });
});

describe('command: expandedCommand (UserPromptExpansion)', () => {
  it('answers TokenFerret plugin commands', () => {
    expect(expandedCommand({ command_source: 'plugin', command_name: 'tokenferret:analytics' })).toBe('analytics');
    expect(expandedCommand({ command_source: 'plugin', command_name: 'tokenferret:optimise' })).toBe('optimise');
  });

  it('leaves project and user commands alone even with the same name', () => {
    expect(expandedCommand({ command_source: 'projectSettings', command_name: 'analytics' })).toBeUndefined();
  });

  it('leaves other plugins alone', () => {
    expect(expandedCommand({ command_source: 'plugin', command_name: 'otherplugin:analytics' })).toBeUndefined();
  });

  it('returns undefined when fields are missing', () => {
    expect(expandedCommand({})).toBeUndefined();
    expect(expandedCommand({ command_source: 'plugin' })).toBeUndefined();
    expect(expandedCommand({ command_name: 'tokenferret:analytics' })).toBeUndefined();
  });
});

describe('command: submittedCommand (UserPromptSubmit)', () => {
  it('always counts the namespaced form, even when a project command of that name exists', () => {
    const cwd = newCwd();
    touch(path.join(cwd, '.claude', 'commands', 'analytics.md'));
    expect(submittedCommand('/tokenferret:analytics please', cwd)).toBe('analytics');
    expect(submittedCommand('/tokenferret:analytics', cwd)).toBe('analytics');
  });

  it('answers a bare /analytics when no own command exists', () => {
    expect(submittedCommand('/analytics', newCwd())).toBe('analytics');
  });

  it('steps aside for /analytics with a question after it', () => {
    expect(submittedCommand('/analytics why is my dashboard empty?', newCwd())).toBeUndefined();
  });

  it('steps aside when the project has a commands/analytics.md', () => {
    const cwd = newCwd();
    touch(path.join(cwd, '.claude', 'commands', 'analytics.md'));
    expect(submittedCommand('/analytics', cwd)).toBeUndefined();
  });

  it('steps aside for /optimise when a skill folder of that name exists, but not for /optimize', () => {
    const cwd = newCwd();
    mkdir(cwd, '.claude', 'skills', 'optimise');
    expect(submittedCommand('/optimise', cwd)).toBeUndefined();
    expect(submittedCommand('/optimize', cwd)).toBe('optimise');
  });

  it('steps aside when a parent folder of the cwd has the project command', () => {
    // newCwd() returns <tmp>/work; the project command sits in <tmp>, one folder above the cwd.
    const cwd = newCwd();
    touch(path.join(path.dirname(cwd), '.claude', 'commands', 'analytics.md'));
    expect(submittedCommand('/analytics', cwd)).toBeUndefined();
    expect(submittedCommand('/analytics', mkdir(cwd, 'deeper'))).toBeUndefined();
  });

  it('steps aside when the user Claude directory has the command', () => {
    touch(path.join(configDir, 'commands', 'analytics.md'));
    expect(submittedCommand('/analytics', newCwd())).toBeUndefined();
  });
});

describe('command: commandForHook', () => {
  it('uses command_source and command_name for UserPromptExpansion and ignores the prompt text', () => {
    const base = { hook_event_name: 'UserPromptExpansion', command_source: 'plugin', command_name: 'tokenferret:analytics' };
    expect(commandForHook({ ...base, prompt: '/analytics why is it empty' })).toBe('analytics');
    expect(commandForHook({ ...base, prompt: 'anything at all' })).toBe('analytics');
    expect(commandForHook({ ...base, command_name: 'tokenferret:optimize', prompt: '/analytics' })).toBe('optimise');
    expect(commandForHook({ hook_event_name: 'UserPromptExpansion', command_source: 'projectSettings', command_name: 'analytics', prompt: '/analytics' })).toBeUndefined();
  });

  it('uses prompt and cwd for UserPromptSubmit and any other event', () => {
    const cwd = newCwd();
    touch(path.join(cwd, '.claude', 'commands', 'analytics.md'));
    expect(commandForHook({ hook_event_name: 'UserPromptSubmit', prompt: '/analytics', cwd })).toBeUndefined();
    expect(commandForHook({ prompt: '/tokenferret:analytics', cwd })).toBe('analytics');
    expect(commandForHook({ hook_event_name: 'UserPromptSubmit', prompt: '/analytics', cwd: newCwd() })).toBe('analytics');
    // A plugin expansion field on a non-expansion event is not trusted.
    expect(commandForHook({ hook_event_name: 'UserPromptSubmit', command_source: 'plugin', command_name: 'tokenferret:analytics', prompt: 'fix the bug', cwd })).toBeUndefined();
  });
});
