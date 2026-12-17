import { describe, it, expect } from 'vitest';
import { COMMAND_RE, matchCommand } from '../src/command.js';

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
