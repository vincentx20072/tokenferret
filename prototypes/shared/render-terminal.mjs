// The Token Ferret report for a terminal: rounded panels, aligned columns, bars, sparklines and the agent
// tree in the ferret's colours. Draws the report model from report-model.mjs; used by Option 1
// (report.mjs). The ferret itself appears as the desktop popup, not here (ferret: true still draws the
// artwork beside the header, for terminals where someone asks for it).
// No dependencies: box drawing and 24-bit colour codes only. Colour is dropped for NO_COLOR, --plain
// and output that is not a terminal; the boxes stay.
import { loadArt, halfBlock, toAnsi } from './art.mjs';

const C = {
  gold: [232, 170, 40],
  cream: [243, 217, 177],
  good: [123, 196, 127],
  warn: [230, 160, 70],
  bad: [220, 90, 80],
  border: [110, 84, 70],
  track: [70, 64, 62],
  blue: [120, 140, 220],
};
const PRIORITY = {
  high: { mark: '▲', label: 'HIGH', colour: 'bad' },
  medium: { mark: '◆', label: 'MEDIUM', colour: 'warn' },
  low: { mark: '▽', label: 'LOW', colour: 'blue' },
};

const ANSI = /\x1b\[[0-9;]*m/g;
export const visible = (s) => s.replace(ANSI, '').length;

function painter(colour) {
  const rgb = (c) => (s) => (colour ? `\x1b[38;2;${c[0]};${c[1]};${c[2]}m${s}\x1b[39m` : s);
  const p = Object.fromEntries(Object.entries(C).map(([k, v]) => [k, rgb(v)]));
  p.bold = (s) => (colour ? `\x1b[1m${s}\x1b[22m` : s);
  p.dim = (s) => (colour ? `\x1b[2m${s}\x1b[22m` : s);
  p.tone = (tone, s) => (tone === 'dim' ? p.dim(s) : tone && p[tone] ? p[tone](s) : s);
  return p;
}

/** Cut a string (which may hold colour codes) to `width` visible characters, with an ellipsis. */
export function fit(s, width) {
  if (width <= 0) return '';
  if (visible(s) <= width) return s;
  let out = '';
  let n = 0;
  for (const part of s.split(/(\x1b\[[0-9;]*m)/)) {
    if (part.startsWith('\x1b[')) {
      out += part;
      continue;
    }
    for (const ch of part) {
      if (n >= width - 1) return `${out}…${out.includes('\x1b[') ? '\x1b[0m' : ''}`;
      out += ch;
      n++;
    }
  }
  return out;
}
const pad = (s, width, align = 'left') => {
  const s2 = fit(s, width);
  const gap = ' '.repeat(Math.max(0, width - visible(s2)));
  return align === 'right' ? gap + s2 : s2 + gap;
};
function wrap(text, width) {
  const lines = [];
  let line = '';
  for (const word of String(text).split(/\s+/)) {
    if (!word) continue;
    if (line && visible(line) + 1 + visible(word) > width) {
      lines.push(line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

const EIGHTHS = ['', '▏', '▎', '▍', '▌', '▋', '▊', '▉'];
function bar(p, ratio, width, tone = 'gold') {
  const r = Math.max(0, Math.min(1, Number.isFinite(ratio) ? ratio : 0));
  const cells = r * width;
  const full = Math.floor(cells);
  const part = EIGHTHS[Math.round((cells - full) * 8)] ?? '';
  const filled = '█'.repeat(full) + (full < width ? part : '');
  const rest = width - full - (part && full < width ? 1 : 0);
  return p.tone(tone, filled) + p.track('░'.repeat(Math.max(0, rest)));
}

const SPARK = '▁▂▃▄▅▆▇█';
/** Values squeezed (largest of each bucket) or stretched to exactly `width` cells. */
function resample(values, width) {
  return Array.from({ length: width }, (_, i) => {
    const from = Math.floor((i * values.length) / width);
    const to = Math.max(from + 1, Math.floor(((i + 1) * values.length) / width));
    return Math.max(...values.slice(from, to));
  });
}
function spark(values, width, max) {
  if (!values.length) return '';
  const buckets = values.length > width ? resample(values, width) : values;
  const top = max || Math.max(...buckets) || 1;
  return buckets.map((v) => (v <= 0 ? ' ' : SPARK[Math.min(7, Math.floor((v / top) * 7.999))])).join('');
}
/** A full-width chart: cells past `threshold` of `max` in amber, ▲ under each marked value. */
function sparkChart(p, b, width) {
  const n = Math.max(10, width);
  const cells = resample(b.values, n);
  const top = b.max || Math.max(...cells) || 1;
  const line = cells.map((v) => {
    const ch = v <= 0 ? ' ' : SPARK[Math.min(7, Math.floor((v / top) * 7.999))];
    return b.threshold && v / top >= b.threshold ? p.warn(ch) : p.gold(ch);
  }).join('');
  const out = [line];
  if (b.marks?.length) {
    const row = Array(n).fill(' ');
    for (const i of b.marks) row[Math.min(n - 1, Math.floor((i * n) / b.values.length))] = '▲';
    out.push(p.cream(row.join('')));
  }
  return out;
}

// ---- Blocks -------------------------------------------------------------------------------------

function drawBlock(p, b, w) {
  const out = [];
  if (b.kind === 'subhead') {
    out.push('', p.cream(p.bold(`▸ ${b.text}`)));
  } else if (b.kind === 'text') {
    for (const l of wrap(b.text, w)) out.push(p.tone(b.tone, l));
  } else if (b.kind === 'kv') {
    const lw = Math.min(30, Math.max(...b.rows.map((r) => r.label.length)) + 2);
    const vw = Math.min(18, Math.max(...b.rows.map((r) => String(r.value).length)) + 2);
    for (const r of b.rows) {
      const value = p.tone(r.tone, p.bold(String(r.value)));
      out.push(fit(`${p.dim(pad(r.label, lw))}${pad(value, vw)}${r.note ? p.dim(r.note) : ''}`, w));
    }
  } else if (b.kind === 'bars') {
    if (!b.rows.length) return out;
    const lw = Math.min(26, Math.max(...b.rows.map((r) => r.label.length)) + 2);
    const vw = Math.min(12, Math.max(...b.rows.map((r) => String(r.value).length)) + 1);
    const bw = Math.max(8, Math.min(24, w - lw - vw - 24));
    for (const r of b.rows) {
      const line = `${pad(r.label, lw)}${bar(p, r.ratio, bw, r.tone ?? 'gold')} ${pad(p.bold(String(r.value)), vw, 'right')}  ${r.note ? p.dim(r.note) : ''}`;
      out.push(fit(line, w));
    }
  } else if (b.kind === 'table') {
    const widths = b.columns.map((c, i) => Math.max(visible(c.label), ...b.rows.map((r) => visible(String(r[i] ?? '')))));
    const total = widths.reduce((x, v) => x + v + 2, 0);
    if (total > w) widths[widths.length - 1] = Math.max(4, widths.at(-1) - (total - w));
    const row = (cells, fmt) => cells.map((c, i) => pad(fmt(String(c ?? ''), i), widths[i], b.columns[i].align)).join('  ');
    out.push(p.dim(row(b.columns.map((c) => c.label), (s) => s)));
    b.rows.forEach((r, ri) => out.push(fit(row(r, (s, i) => (i === 0 ? p.tone(b.tones?.[ri], s) : b.columns[i].align === 'right' ? p.bold(s) : p.dim(s))), w)));
  } else if (b.kind === 'spark' && b.axis === 'hours') {
    // One bar per hour, three cells wide, with the hours marked underneath.
    const line = spark(b.values, 24).split('').map((c) => c.repeat(3)).join('');
    const axis = Array.from({ length: 24 }, (_, h) => (h % 3 === 0 ? String(h).padStart(2, '0').padEnd(3) : '   ')).join('');
    out.push('', p.dim(b.label), p.gold(line), p.dim(axis), b.note ? p.dim(b.note) : '');
  } else if (b.kind === 'spark') {
    out.push('', p.dim(b.label), ...sparkChart(p, b, w), ...(b.note ? [p.dim(b.note)] : []));
  } else if (b.kind === 'tree') {
    const vw = Math.max(...b.rows.map((r) => String(r.value).length)) + 1;
    for (const r of b.rows) {
      const branch = r.depth ? `${r.last ? '└─' : '├─'} ` : '';
      const name = r.depth ? p.cream(r.label) : p.bold(p.cream(r.label));
      const head = `${p.border(branch)}${name}`;
      out.push(fit(`${pad(head, 26)}${pad(p.tone(r.tone, p.bold(String(r.value))), vw, 'right')}  ${p.dim(r.note ?? '')}`, w));
      if (r.task) out.push(fit(`${p.border(r.depth ? (r.last ? '   ' : '│  ') : '')}${p.dim(`“${r.task}”`)}`, w));
    }
  }
  return out;
}

/** A rounded panel: title in the top border, a hint on its right. */
function panel(p, title, hint, body, width, { upper = true } = {}) {
  const inner = width - 4;
  // The title and hint share the top border; on a narrow terminal the hint is cut first, then the title.
  const room = width - 6;
  const t = upper ? title.toUpperCase() : title;
  const tShown = visible(t) > room ? `${[...t].slice(0, room - 1).join('')}…` : t;
  const hRoom = room - visible(tShown) - 1;
  const hShown = !hint || hRoom < 6 ? '' : visible(hint) > hRoom ? `${[...hint].slice(0, hRoom - 1).join('')}…` : hint;
  const head = ` ${p.gold(p.bold(tShown))}${hShown ? ` ${p.dim(hShown)}` : ''} `;
  const top = `${p.border('╭─')}${head}${p.border('─'.repeat(Math.max(1, width - 3 - visible(head))))}${p.border('╮')}`;
  const lines = [top];
  for (const l of body) lines.push(`${p.border('│')} ${pad(l, inner)} ${p.border('│')}`);
  lines.push(p.border(`╰${'─'.repeat(width - 2)}╯`));
  return lines;
}

// ---- The ferret ---------------------------------------------------------------------------------

let art = null;
export function ferretLines(state = 'success', colour = true, cols = 48) {
  if (!colour) return [];
  art ??= loadArt();
  const frame = state === 'error' ? art.frames.error[3] : art.frames[state]?.at(-1) ?? art.frames.idle[0];
  return toAnsi(halfBlock(frame, cols));
}

// ---- The report ---------------------------------------------------------------------------------

/**
 * Lines of the whole report. kind: 'analytics' (every section, findings in brief) or 'optimise'
 * (every finding in full). ferret: draw the artwork beside the header (off when an animation
 * already showed it). width: the terminal's columns.
 */
export function renderReport(m, { kind = 'analytics', width = 100, colour = true, ferret = false } = {}) {
  const p = painter(colour);
  const W = Math.max(60, Math.min(width, 118));
  const out = [];

  // Header: the ferret, then who/what/when, the tiles and the headline.
  const right = [];
  right.push(`${p.gold('⦿')} ${p.gold(p.bold('TOKEN FERRET'))} ${p.dim(`· /${kind === 'optimise' ? 'optimise' : 'analytics'} · No token left unturned.`)}`);
  right.push('');
  right.push(p.cream(p.bold(m.header.title)));
  for (const l of m.header.lines) right.push(p.dim(l));
  if (m.demo) right.push(p.warn('Demo data: made-up numbers, not your sessions.'));
  right.push('');
  const tileW = 14;
  right.push(m.tiles.map((t) => pad(p.tone(t.tone === 'plain' ? undefined : t.tone, p.bold(t.value)), tileW)).join(''));
  right.push(m.tiles.map((t) => pad(p.dim(t.label), tileW)).join(''));
  right.push('');
  const pic = ferret ? ferretLines('success', colour) : [];
  const beside = pic.length && W >= 104;
  const textW = beside ? W - 50 : W;
  wrap(m.headline, textW - 3).forEach((l, i) => right.push(`${i ? '   ' : `${p.gold('!!')} `}${p.bold(l)}`));
  for (let i = 0; i < right.length; i++) right[i] = fit(right[i], textW);
  if (beside) {
    const top = Math.max(0, Math.floor((pic.length - right.length) / 2));
    const rows = Math.max(pic.length, right.length + top);
    for (let i = 0; i < rows; i++) out.push(`${pic[i] ?? ' '.repeat(48)}  ${right[i - top] ?? ''}`.replace(/\s+$/, ''));
  } else {
    out.push(...pic, ...right);
  }
  out.push('');

  const sectionsAt = (level) => m.sections.filter((s) => (s.level ?? 'brief') === level);
  const drawSections = (list) => {
    for (const s of list) {
      const body = s.blocks.flatMap((b) => drawBlock(p, b, W - 4));
      out.push(...panel(p, s.title, s.hint, body, W));
    }
  };
  if (kind === 'analytics') {
    drawSections(sectionsAt('brief'));
    if (m.findings.length) {
      const body = [];
      m.findings.slice(0, 3).forEach((f, i) => {
        const pr = PRIORITY[f.priority] ?? PRIORITY.low;
        if (i) body.push('');
        const save = f.savings ? p.gold(`save ${f.savings}`) : '';
        const title = `${p[pr.colour](pr.mark)} ${p.bold(`${i + 1}. ${f.title}`)}`;
        body.push(`${pad(title, W - 6 - visible(save))}${save}`);
        if (f.actions[0]) wrap(f.actions[0], W - 10).forEach((l, j) => body.push(`  ${j ? '  ' : p.gold('→ ')}${l}`));
        if (f.tools?.length) body.push(fit(`  ${p.dim('Tools that help:')} ${f.tools.map((t) => p.blue(t.name)).join(p.dim(', '))}`, W - 4));
      });
      const more = m.findings.length > 3 ? `${m.findings.length - 3} more in /optimise` : 'details in /optimise';
      out.push(...panel(p, 'Fix these', `top ${Math.min(3, m.findings.length)} of ${m.findings.length} · ${more}`, body, W));
    }
    out.push(fit(p.dim('  Every fix and wasted item in full: /optimise  ·  ≈ estimated  ·  API-equivalent prices'), W));
  } else {
    if (!m.findings.length) out.push(p.good('✓ Nothing worth changing. A tidy session.'));
    m.findings.forEach((f, i) => {
      const pr = PRIORITY[f.priority] ?? PRIORITY.low;
      const body = [];
      body.push(p.dim(`${pr.label.toLowerCase()} priority · ${f.confidence} confidence`));
      if (f.savingsDetail) for (const l of wrap(`Could save: ${f.savingsDetail}`, W - 4)) body.push(p.gold(l));
      body.push('');
      for (const l of wrap(f.detected, W - 4)) body.push(p.bold(l));
      if (f.evidence.length) {
        body.push('', p.cream(p.bold('▸ Evidence')));
        for (const e of f.evidence) wrap(e, W - 8).forEach((l, j) => body.push(`  ${j ? '  ' : p.dim('· ')}${l}`));
      }
      if (f.why) {
        body.push('', p.cream(p.bold('▸ Why it costs you')));
        for (const l of wrap(f.why, W - 6)) body.push(`  ${l}`);
      }
      if (f.actions.length) {
        body.push('', p.cream(p.bold('▸ Try')));
        f.actions.forEach((a, k) => wrap(a, W - 9).forEach((l, j) => body.push(`  ${j ? '   ' : p.gold(`${k + 1}. `)}${l}`)));
      }
      if (f.tools?.length) {
        body.push('', p.cream(p.bold('▸ Tools that help')));
        for (const t of f.tools) {
          body.push(`  ${p.blue('↗')} ${p.bold(t.name)} ${p.dim(t.url)}`);
          for (const l of wrap(t.what, W - 8)) body.push(`    ${l}`);
          for (const l of wrap(`${t.claim} Trade-off: ${t.tradeoff}`, W - 8)) body.push(`    ${p.dim(l)}`);
        }
      }
      if (f.tradeoffs) {
        body.push('', p.cream(p.bold('▸ Trade-off')));
        for (const l of wrap(f.tradeoffs, W - 6)) body.push(`  ${p.dim(l)}`);
      }
      if (f.links.length) {
        body.push('');
        for (const l of f.links) body.push(`  ${p.blue('↗')} ${l.label} ${p.dim(l.url)}`);
      }
      out.push(...panel(p, `${pr.mark} ${i + 1}. ${f.title}`, f.savings ? `save ${f.savings}` : '', body, W, { upper: false }));
    });
    drawSections(sectionsAt('detail'));
    out.push(fit(p.dim('  Savings are upper bounds and overlap: don’t add them up.  ·  Tool savings are each project’s own claims.'), W));
  }
  return out;
}
