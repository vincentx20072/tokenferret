// Fast line picking for big JSONL logs. Reads a file from byte `from` and returns, in file order, only
// the complete lines that contain one of `needles` (found with Buffer.indexOf, so the rest are never
// turned into strings), and `end`: the byte after the last complete line. Passing `end` back as `from`
// next time reads only what was appended since; a half-written last line waits for the next read.
import fs from 'node:fs';

export async function matchingLines(file, needles, from = 0) {
  const fh = await fs.promises.open(file, 'r');
  let data;
  try {
    const { size } = await fh.stat();
    const start = from > 0 && from <= size ? from : 0;
    data = Buffer.allocUnsafe(size - start);
    let got = 0;
    while (got < data.length) {
      const { bytesRead } = await fh.read(data, got, data.length - got, start + got);
      if (!bytesRead) break;
      got += bytesRead;
    }
    data = data.subarray(0, data.lastIndexOf(10, got - 1) + 1);
    from = start;
  } finally {
    await fh.close();
  }
  const ns = needles.map((n) => Buffer.from(n));
  const next = ns.map((n) => data.indexOf(n, 0));
  const lines = [];
  for (;;) {
    let at = -1;
    for (const p of next) if (p >= 0 && (at < 0 || p < at)) at = p;
    if (at < 0) break;
    const lineStart = at === 0 ? 0 : data.lastIndexOf(10, at) + 1;
    let lineEnd = data.indexOf(10, at);
    if (lineEnd < 0) lineEnd = data.length;
    lines.push(data.toString('utf8', lineStart, lineEnd));
    for (let k = 0; k < ns.length; k++) if (next[k] >= 0 && next[k] <= lineEnd) next[k] = data.indexOf(ns[k], lineEnd + 1);
  }
  return { lines, end: from + data.length };
}
