import { describe, it, expect } from 'vitest';
import { redact, safeLabel, shortPath } from '../src/core/redact.js';

describe('redact: secrets are masked', () => {
  it('masks an Anthropic sk-ant key', () => {
    const out = redact('the token is sk-ant-api03-AbCdEf0123456789xyz here');
    expect(out).not.toContain('AbCdEf0123456789xyz');
    expect(out).toBe('the token is sk-*** here');
  });

  it('masks a GitHub ghp_ token', () => {
    const token = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
    const out = redact(`git clone with ${token} now`);
    expect(out).not.toContain(token);
    expect(out).toContain('gh*_***');
  });

  it('masks a Bearer token', () => {
    const out = redact('curl -H "Authorization: Bearer abcdefgh12345678ZZ" https://api.example.test');
    expect(out).not.toContain('abcdefgh12345678ZZ');
    expect(out).toContain('***');
  });

  it('masks an API_KEY= assignment', () => {
    const out = redact('API_KEY=abc123 node run.js');
    expect(out).not.toContain('abc123');
    expect(out).toContain('API_KEY=***');
  });

  it('masks a --password flag value', () => {
    const out = redact('deploy --password hunter2 --verbose');
    expect(out).not.toContain('hunter2');
    expect(out).toContain('--verbose');
  });

  it('masks credentials embedded in a URL', () => {
    const out = redact('git fetch https://builder:s3cretPass@git.example.test/repo.git');
    expect(out).not.toContain('s3cretPass');
    expect(out).toContain('https://builder:***@git.example.test/repo.git');
  });

  it('masks an AWS access key id', () => {
    const out = redact('key AKIAABCDEFGHIJKLMNOP end');
    expect(out).not.toContain('AKIAABCDEFGHIJKLMNOP');
  });
});

describe('redact: normal text is left alone', () => {
  it('leaves ordinary file paths untouched', () => {
    expect(redact('src/core/redact.ts')).toBe('src/core/redact.ts');
    expect(redact('C:/work/demo/src/index.ts')).toBe('C:/work/demo/src/index.ts');
  });

  it('leaves ordinary words containing sk- or key untouched', () => {
    expect(redact('task-manager keyboard shortcut')).toBe('task-manager keyboard shortcut');
  });
});

describe('redact: safeLabel', () => {
  it('truncates to max characters with an ellipsis', () => {
    const s = safeLabel('lorem ipsum dolor sit amet '.repeat(5), 20);
    expect(s.length).toBe(20);
    expect(s.endsWith('…')).toBe(true);
  });

  it('returns short text unchanged apart from whitespace collapse', () => {
    expect(safeLabel('npm   test\n  now', 60)).toBe('npm test now');
  });

  it('redacts before truncating', () => {
    const s = safeLabel('run API_KEY=supersecretvalue now', 60);
    expect(s).not.toContain('supersecretvalue');
  });

  it('returns empty string for undefined input', () => {
    expect(safeLabel(undefined)).toBe('');
  });
});

describe('redact: shortPath', () => {
  it('shows a path relative to the project directory', () => {
    expect(shortPath('C:/work/demo/src/a.ts', 'C:/work/demo')).toBe('src/a.ts');
  });

  it('normalises backslashes', () => {
    expect(shortPath('C:\\work\\demo\\b.ts')).toBe('C:/work/demo/b.ts');
  });
});
