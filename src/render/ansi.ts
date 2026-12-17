/** Minimal ANSI styling with NO_COLOR / FORCE_COLOR support. No dependencies. */

let enabled = !!process.stdout.isTTY && !process.env.NO_COLOR;
if (process.env.FORCE_COLOR && process.env.FORCE_COLOR !== '0') enabled = true;

export function setColor(on: boolean) {
  enabled = on;
}

const wrap = (open: number, close: number) => (s: string | number) => (enabled ? `\x1b[${open}m${s}\x1b[${close}m` : String(s));

export const c = {
  bold: wrap(1, 22),
  dim: wrap(2, 22),
  italic: wrap(3, 23),
  red: wrap(31, 39),
  green: wrap(32, 39),
  yellow: wrap(33, 39),
  blue: wrap(34, 39),
  magenta: wrap(35, 39),
  cyan: wrap(36, 39),
  gray: wrap(90, 39),
};

// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1b\[[0-9;?]*[A-Za-z]/g;
export const visible = (s: string) => s.replace(ANSI_RE, '');
export const vlen = (s: string) => [...visible(s)].length;

export function padEnd(s: string, n: number): string {
  return s + ' '.repeat(Math.max(0, n - vlen(s)));
}
export function padStart(s: string, n: number): string {
  return ' '.repeat(Math.max(0, n - vlen(s))) + s;
}

export function bar(frac: number, width = 25, color: (s: string) => string = c.cyan): string {
  const f = Math.max(0, Math.min(1, Number.isFinite(frac) ? frac : 0));
  const full = Math.round(f * width);
  return color('█'.repeat(full)) + c.gray('░'.repeat(width - full));
}

const SPARK = '▁▂▃▄▅▆▇█';
export function sparkline(values: number[], min?: number, max?: number): string {
  if (values.length === 0) return '';
  const lo = min ?? Math.min(...values);
  const hi = max ?? Math.max(...values);
  const span = hi - lo || 1;
  return values.map((v) => SPARK[Math.max(0, Math.min(7, Math.round(((v - lo) / span) * 7)))]).join('');
}

/** Render rows as a compact, aligned table. Columns after the first are right-aligned. */
export function table(rows: string[][], opts: { indent?: number; leftCols?: number; gap?: number } = {}): string[] {
  const indent = ' '.repeat(opts.indent ?? 1);
  const left = opts.leftCols ?? 1;
  const gap = opts.gap ?? 2;
  const widths: number[] = [];
  for (const r of rows) r.forEach((cell, i) => (widths[i] = Math.max(widths[i] ?? 0, vlen(cell))));
  return rows.map((r) => indent + r.map((cell, i) => (i < left ? padEnd(cell, widths[i]) : padStart(cell, widths[i]))).join(' '.repeat(gap)).trimEnd());
}
