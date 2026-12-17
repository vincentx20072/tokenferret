import { describe, it, expect } from 'vitest';
import os from 'node:os';
import path from 'node:path';
import { cleanupSession, writeSession, type TestSession } from './fixtures.js';
import { redact, safeLabel, shortPath } from '../src/core/redact.js';
import { recommend, RULES, type Rule } from '../src/optimise/engine.js';
import { toExport } from '../src/render/reports.js';
import { analyseFiles, scriptedLines, type Step } from './harness.js';

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/;
const homeSlash = () => os.homedir().replace(/\\/g, '/');

describe('security: redaction of commands and labels', () => {
  it('masks a curl -u credential but leaves git push -u unchanged', () => {
    const out = redact('curl -u admin:hunter2 https://x.example');
    expect(out).not.toContain('hunter2');
    expect(redact('git push -u origin main')).toBe('git push -u origin main');
  });

  it('masks a mysql -p password glued to the flag but leaves mkdir -p unchanged', () => {
    const out = redact('mysql -uroot -prootSecretPw -e x');
    expect(out).not.toContain('rootSecretPw');
    expect(redact('mkdir -p src/a')).toBe('mkdir -p src/a');
  });

  it('masks a quoted "password" JSON value', () => {
    const out = redact('echo "password": "hunter2hunter2"');
    expect(out).not.toContain('hunter2hunter2');
  });

  it('masks an Authorization Basic header', () => {
    const out = redact('curl -H "Authorization: Basic dXNlcjpwYXNzd29yZA=="');
    expect(out).not.toContain('dXNlcjpwYXNzd29yZA');
  });

  it.each([
    ['Google API key', 'AIzaSyA1234567890abcdefghijklmnopqrstu', 'SyA1234567890'],
    ['Stripe live key', 'sk_live_abcdefghijklmnop', 'abcdefghijklmnop'],
    ['npm token', 'npm_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5pQ6rS7tU8vW9xY0zA1', 'a1B2c3D4e5F6'],
    ['PyPI token', 'pypi-' + 'AgEIcHlwaS5vcmcCJ0123456', 'AgEIcHlwaS5vcmc'],
    ['Hugging Face token', 'hf_' + 'abcdefghijklmnopqrstuvwxyz0123456789AB', 'abcdefghijklmnopqrstuvwxyz'],
    ['GitLab PAT', 'glpat-' + 'abcdefghij0123456789', 'abcdefghij0123'],
    ['Anthropic key', 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWX', 'ABCDEFGHIJKLMNOP'],
    ['GitHub token', 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8', 'a1B2c3D4e5F6'],
    ['AWS access key', 'AKIAIOSFODNN7EXAMPLE', 'IOSFODNN7EXAMPLE'],
    ['JWT', 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.abcdefghijklmnop', 'eyJzdWIiOi'],
    ['Bearer token', 'Authorization Bearer abcdefgh12345678ZZ', 'abcdefgh12345678ZZ'],
    ['KEY=value assignment', 'OPENAI_API_KEY=supersecretvalue99 node run.js', 'supersecretvalue99'],
  ])('masks a %s', (_name, secret, mustNotAppear) => {
    const out = redact(`run ${secret} now`);
    expect(out).not.toContain(mustNotAppear);
    expect(safeLabel(`run ${secret} now`)).not.toContain(mustNotAppear);
  });

  it('replaces a PEM private key block with a placeholder', () => {
    const out = redact('-----BEGIN RSA PRIVATE KEY-----\nMIIEabc\n-----END RSA PRIVATE KEY-----');
    expect(out).toContain('<private-key>');
    expect(out).not.toContain('MIIEabc');
  });
});

describe('security: control characters', () => {
  it('strips escape sequences and control characters from labels', () => {
    const label = safeLabel('tool\u001b]52;c;ZXZpbA==\u0007name');
    expect(label).not.toMatch(CONTROL_CHARS);
    expect(label).toContain('name');
  });
});

describe('security: ReDoS bound', () => {
  it('redacts a pathological input well under 500 ms', () => {
    const input = 'KEYa'.repeat(20_000);
    const t0 = performance.now();
    redact(input);
    const elapsed = performance.now() - t0;
    expect(elapsed).toBeLessThan(500);
  });
});

describe('security: shortPath', () => {
  it('shows a home-relative path as ~/ and never the home directory', () => {
    const cwd = os.homedir() + '/some-project';
    const p = os.homedir() + '/projects/other/x.ts';
    const out = shortPath(p, cwd);
    expect(out.startsWith('~/')).toBe(true);
    expect(out).not.toContain(homeSlash());
    expect(out).not.toContain(os.homedir());
  });

  it('shows a path under cwd relative to it', () => {
    const cwd = path.join(os.tmpdir(), 'proj-x');
    expect(shortPath(path.join(cwd, 'src', 'a.ts'), cwd)).toBe('src/a.ts');
  });
});

describe('security: export privacy', () => {
  const FAKE_KEY = 'sk-ant-api03-ABCDEFGHIJKLMNOPQRSTUVWX';
  const steps: Step[] = [
    { kind: 'bash', target: `npm run ${FAKE_KEY}`, output: 'PASS ok\n'.repeat(40), usage: { input: 1100, cacheRead: 20_000, output: 90 } },
    { kind: 'read', target: 'C:/work/demo/src/config.ts', output: 'export const config = { retries: 3 };', usage: { input: 1300, cacheRead: 24_000, output: 60 } },
    { kind: 'text', usage: { input: 1400, cacheRead: 26_000, output: 70 } },
  ];
  let fixture: TestSession;

  it('exports no key material, paths, or session cwd', async () => {
    fixture = writeSession({ mainLines: scriptedLines('sec', steps, 'check the build'), sessionId: 'sec-session' });
    try {
      const a = await analyseFiles(fixture);
      const recs = recommend({ a });
      const exp = toExport(a, recs, { version: 'test', items: true });
      const json = JSON.stringify(exp);

      expect(json).not.toContain(FAKE_KEY);
      expect(json).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWX');
      expect(exp.session.cwd).toBeUndefined();
      expect(exp.items ?? []).not.toHaveLength(0);
      for (const item of exp.items ?? []) {
        expect(item).not.toHaveProperty('filePath');
        expect(item).not.toHaveProperty('groupKey');
      }
      for (const r of exp.repeatedReads) {
        expect(r).not.toHaveProperty('path');
      }
      for (const h of exp.hotspots) {
        expect(h.name).not.toContain('sk-ant');
        expect(h.name).not.toContain('ABCDEFGHIJKLMNOPQRSTUVWX');
      }
    } finally {
      cleanupSession(fixture);
    }
  });
});

describe('security: export privacy (hotspot keys)', () => {
  // Regression: Hotspot.key is built from the raw groupKey (e.g. "Read:c:/work/demo/src/config.ts"),
  // so toExport must omit it.
  it('hotspot keys in the export do not carry absolute file paths', async () => {
    const fixture = writeSession({
      mainLines: scriptedLines('leak', [{ kind: 'read', target: 'C:/work/demo/src/config.ts', output: 'export const x = 1;', usage: { input: 1300, cacheRead: 24_000, output: 60 } }]),
      sessionId: 'leak-session',
    });
    try {
      const a = await analyseFiles(fixture);
      const exp = toExport(a, [], { version: 'test', items: true });
      expect(JSON.stringify(exp.hotspots).toLowerCase()).not.toContain('work/demo/src/config.ts');
    } finally {
      cleanupSession(fixture);
    }
  });
});

describe('security: rule failures are reported', () => {
  it('a throwing rule is recorded in notes and does not hide the others', async () => {
    const fixture = writeSession({
      mainLines: scriptedLines('boom', [{ kind: 'bash', target: 'npm test', output: 'ok', usage: { input: 1100, cacheRead: 20_000, output: 90 } }]),
      sessionId: 'boom-session',
    });
    const boom = { id: 'boom', title: 'Boom', detect: 'x', evaluate() { throw new Error('kaboom'); } } as unknown as Rule;
    try {
      const a = await analyseFiles(fixture);
      RULES.push(boom);
      try {
        expect(() => recommend({ a })).not.toThrow();
      } finally {
        RULES.splice(RULES.indexOf(boom), 1);
      }
      const notes = a.notes.join('\n');
      expect(notes).toContain('boom');
      expect(notes).toContain('kaboom');
    } finally {
      cleanupSession(fixture);
    }
  });
});
