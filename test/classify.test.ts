import { describe, it, expect } from 'vitest';
import { classifyCommand, commandKey, classifyTool } from '../src/adapters/claude-code/classify.js';

describe('classify: commandKey', () => {
  it('strips a leading cd and groups npm run scripts with their name', () => {
    expect(commandKey('cd x && npm run build -- --watch')).toBe('npm run build');
  });

  // BUG (src/adapters/claude-code/classify.ts, commandKey): 'words' drops every token starting with '-'
  // before the python branch checks for '-m', so the '-m' branch is unreachable and the key is
  // 'python pytest' instead of 'python -m pytest'. Expected to fail until fixed.
  it('keys python -m invocations by module', () => {
    expect(commandKey('python -m pytest -q tests')).toBe('python -m pytest');
  });

  it('returns the bare head for a single-word command', () => {
    expect(commandKey('ls -la')).toBe('ls');
  });

  it('returns shell for an empty command', () => {
    expect(commandKey('   ')).toBe('shell');
  });
});

describe('classify: classifyCommand', () => {
  it('classifies pytest as a test command', () => {
    expect(classifyCommand('pytest -q')).toBe('tool.terminal.test');
  });

  it('classifies git diff as a git diff', () => {
    expect(classifyCommand('git diff HEAD~1')).toBe('tool.terminal.git_diff');
  });

  it('classifies tsc --noEmit as build/typecheck output', () => {
    expect(classifyCommand('tsc --noEmit')).toBe('tool.terminal.build');
  });

  it('classifies rg as a search', () => {
    expect(classifyCommand('rg foo')).toBe('tool.terminal.search');
  });

  it('classifies echo as other terminal output', () => {
    expect(classifyCommand('echo hi')).toBe('tool.terminal.other');
  });

  it('looks through a cd prefix when classifying', () => {
    expect(classifyCommand('cd C:/work/demo && npm test')).toBe('tool.terminal.test');
  });
});

describe('classify: classifyTool', () => {
  it('gives Bash commands a grouping key and category', () => {
    const c = classifyTool('Bash', { command: 'npm test' });
    expect(c.category).toBe('tool.terminal.test');
    expect(c.groupKey).toBe('Bash:npm test');
  });

  it('records the file path and full range for a Read', () => {
    const c = classifyTool('Read', { file_path: 'C:/work/demo/a.ts' });
    expect(c.category).toBe('tool.read');
    expect(c.filePath).toBe('C:/work/demo/a.ts');
    expect(c.range).toBe('full');
  });

  it('maps an MCP tool to tool.mcp', () => {
    expect(classifyTool('mcp__github__list_prs', {}).category).toBe('tool.mcp');
  });
});
