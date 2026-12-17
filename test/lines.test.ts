import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { readLines } from '../src/core/lines.js';

let dir: string;
beforeAll(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tokenferret-lines-'));
});
afterAll(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

const write = (name: string, content: string | Buffer) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, content);
  return p;
};

async function collect(file: string, start = 0) {
  const out: string[] = [];
  let end = -1;
  for await (const l of readLines(file, start, (o) => (end = o))) out.push(l);
  return { out, end };
}

describe('lines: CRLF', () => {
  it('strips CRLF line endings and yields clean JSON', async () => {
    const f = write('crlf.jsonl', '{"a":1}\r\n{"b":2}\r\n');
    const { out, end } = await collect(f);
    expect(out).toEqual(['{"a":1}', '{"b":2}']);
    expect(end).toBe(Buffer.byteLength('{"a":1}\r\n{"b":2}\r\n'));
  });
});

describe('lines: large lines', () => {
  it('yields a single 3 MB line intact across 1 MiB chunk boundaries', async () => {
    const big = JSON.stringify({ s: 'x'.repeat(3 * 1024 * 1024 + 17) });
    const f = write('big.jsonl', `{"first":true}\n${big}\n{"last":true}\n`);
    const { out } = await collect(f);
    expect(out).toHaveLength(3);
    expect(out[1].length).toBe(big.length);
    expect(JSON.parse(out[1]).s.length).toBe(3 * 1024 * 1024 + 17);
    expect(out[2]).toBe('{"last":true}');
  });
});

describe('lines: trailing incomplete line', () => {
  it('does not yield a partial JSON tail and stops the offset before it', async () => {
    const complete = '{"ok":1}\n';
    const f = write('partial.jsonl', complete + '{"partial":');
    const { out, end } = await collect(f);
    expect(out).toEqual(['{"ok":1}']);
    expect(end).toBe(Buffer.byteLength(complete));
  });

  it('yields a final line without newline when it is complete JSON', async () => {
    const f = write('nonl.jsonl', '{"x":1}\n{"y":2}');
    const { out, end } = await collect(f);
    expect(out).toEqual(['{"x":1}', '{"y":2}']);
    expect(end).toBe(Buffer.byteLength('{"x":1}\n{"y":2}'));
  });
});

describe('lines: start offset', () => {
  it('reads from a start offset and resumes after appended data', async () => {
    const f = write('resume.jsonl', '{"n":1}\n{"n":2}\n');
    const first = await collect(f);
    expect(first.out).toEqual(['{"n":1}', '{"n":2}']);
    fs.appendFileSync(f, '{"n":3}\n');
    const second = await collect(f, first.end);
    expect(second.out).toEqual(['{"n":3}']);
    expect(second.end).toBe(Buffer.byteLength('{"n":1}\n{"n":2}\n{"n":3}\n'));
  });

  it('a start offset in the middle of the file skips earlier lines', async () => {
    const f = write('mid.jsonl', 'A\nB\nC\n');
    const { out, end } = await collect(f, 2);
    expect(out).toEqual(['B', 'C']);
    expect(end).toBe(6);
  });

  it('a partial tail that is completed later is yielded on the next read', async () => {
    const f = write('growing.jsonl', '{"a":1}\n{"b":');
    const first = await collect(f);
    expect(first.out).toEqual(['{"a":1}']);
    fs.appendFileSync(f, '2}\n');
    const second = await collect(f, first.end);
    expect(second.out).toEqual(['{"b":2}']);
  });
});
