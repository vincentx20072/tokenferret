// TokenFerret dashboard (prototype). Reads the local server's JSON, draws plain SVG charts, and drives
// Token Ferret from the server's activity events. No libraries, no network beyond this computer.
// Every name and label from the data is inserted with textContent.
import { Ferret } from '/ferret.js';

const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';

// ---- Small helpers ----------------------------------------------------------------------------------

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'text') node.textContent = v;
    else if (k === 'class') node.className = v;
    else if (v !== undefined && v !== null && v !== false) node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children.flat()) if (c != null) node.append(c);
  return node;
}
function svg(tag, attrs = {}, text) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) node.setAttribute(k, v);
  if (text !== undefined) node.textContent = text;
  return node;
}

const nf = new Intl.NumberFormat();
const compact = (n) => {
  if (n == null || !Number.isFinite(n)) return '–';
  const a = Math.abs(n);
  if (a >= 1e9) return `${(n / 1e9).toFixed(a >= 1e10 ? 0 : 1)}B`;
  if (a >= 1e6) return `${(n / 1e6).toFixed(a >= 1e7 ? 0 : 1)}M`;
  if (a >= 1e4) return `${Math.round(n / 1e3)}k`;
  if (a >= 1e3) return `${(n / 1e3).toFixed(1)}k`;
  return String(Math.round(n));
};
const money = (n) => (n == null || !Number.isFinite(n) ? '–' : n === 0 ? '$0' : n >= 100 ? `$${Math.round(n)}` : n >= 1 ? `$${n.toFixed(2)}` : `$${n.toFixed(3)}`);
const pct = (r, d = 0) => (r == null || !Number.isFinite(r) ? '–' : `${(r * 100).toFixed(d)}%`);
const clock = (t) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
const day = (t) => new Date(t).toLocaleDateString([], { day: 'numeric', month: 'short' });
const when = (t) => new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
function duration(ms) {
  if (!ms) return '–';
  const m = Math.round(ms / 60000);
  return m < 60 ? `${m}m` : `${Math.floor(m / 60)}h ${m % 60}m`;
}
/** Clean axis ticks: about `count` steps of 1, 2 or 5 × 10^n up to at least max. */
function niceTicks(max, count = 4) {
  if (!(max > 0)) return [0, 1];
  const raw = max / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw);
  const ticks = [];
  for (let v = 0; v <= max + step * 0.001; v += step) ticks.push(v);
  if (ticks[ticks.length - 1] < max) ticks.push(ticks[ticks.length - 1] + step);
  return ticks;
}

// ---- Theme ------------------------------------------------------------------------------------------

function setTheme(choice) {
  if (choice === 'auto') document.documentElement.removeAttribute('data-theme');
  else document.documentElement.setAttribute('data-theme', choice);
  for (const b of document.querySelectorAll('[data-theme-choice]')) b.setAttribute('aria-pressed', String(b.dataset.themeChoice === choice));
  try { localStorage.setItem('tf-theme', choice); } catch { /* private mode */ }
}
setTheme((() => { try { return localStorage.getItem('tf-theme') || 'auto'; } catch { return 'auto'; } })());
for (const b of document.querySelectorAll('[data-theme-choice]')) b.addEventListener('click', () => setTheme(b.dataset.themeChoice));

// ---- Tooltip ----------------------------------------------------------------------------------------

const tip = $('tooltip');
function showTip(x, y, head, rows) {
  tip.replaceChildren(el('div', { class: 't-head', text: head }), ...rows.map(([value, label, keyed]) =>
    el('div', { class: 't-row' }, keyed ? el('span', { class: 't-key' }) : null, el('strong', { text: value }), el('span', { text: label }))));
  tip.hidden = false;
  const r = tip.getBoundingClientRect();
  tip.style.left = `${Math.min(window.innerWidth - r.width - 8, x + 14)}px`;
  tip.style.top = `${Math.max(8, y - r.height - 10)}px`;
}
const hideTip = () => { tip.hidden = true; };

// ---- Table views (the old charts each have one) -------------------------------------------------------

const tablesOn = () => $('table-views').checked;
function tableView(columns, rows) {
  const t = el('table', {},
    el('thead', {}, el('tr', {}, columns.map((c) => el('th', { class: c.num ? 'num' : '', text: c.label })))),
    el('tbody', {}, rows.map((r) => el('tr', {}, columns.map((c, i) => el('td', { class: c.num ? 'num' : 'name', text: r[i] }))))));
  const wrap = el('div', { class: 'table-view' }, t);
  wrap.hidden = !tablesOn();
  return wrap;
}
$('table-views').addEventListener('change', () => {
  for (const t of document.querySelectorAll('.table-view')) t.hidden = !tablesOn();
});

// ---- Charts -----------------------------------------------------------------------------------------

const charts = new Map(); // container id -> draw function, redrawn on resize and when a view is shown
function mount(id, draw) {
  charts.set(id, draw);
  draw();
}
const redrawCharts = () => charts.forEach((draw) => draw());
let resizeTimer = 0;
new ResizeObserver(() => {
  clearTimeout(resizeTimer);
  resizeTimer = setTimeout(redrawCharts, 120);
}).observe(document.querySelector('main'));

/** A bar with a 4px rounded data end and a square end on the baseline. */
function barPath(x, y, w, h, horizontal) {
  const r = Math.min(4, horizontal ? h / 2 : w / 2, horizontal ? w : h);
  if (horizontal) return `M${x},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h - r}Q${x + w},${y + h} ${x + w - r},${y + h}H${x}Z`;
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

/**
 * One-series line chart with a crosshair tooltip.
 * opts: { xs, ys, xTicks(x0, x1) -> [{x, label}], yMax, yFormat, head(i), value(i), ref: {value, label}, events: [{x, label}], area }
 */
function lineChart(container, opts) {
  const W = Math.max(280, container.clientWidth);
  const H = 230;
  const m = { top: 18, right: 56, bottom: 28, left: 46 };
  const pw = W - m.left - m.right;
  const ph = H - m.top - m.bottom;
  const { xs, ys } = opts;
  const x0 = xs[0];
  const x1 = xs[xs.length - 1] === x0 ? x0 + 1 : xs[xs.length - 1];
  const ticks = niceTicks(opts.yMax, 4);
  const yTop = ticks[ticks.length - 1];
  const X = (x) => m.left + ((x - x0) / (x1 - x0)) * pw;
  const Y = (v) => m.top + ph - (v / yTop) * ph;

  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': opts.label });
  const grid = svg('g', { class: 'grid' });
  for (const t of ticks) {
    grid.append(svg('line', { x1: m.left, x2: m.left + pw, y1: Y(t), y2: Y(t) }));
    root.append(svg('text', { class: 'tick', x: m.left - 6, y: Y(t) + 4, 'text-anchor': 'end' }, opts.yFormat(t)));
  }
  root.prepend(grid);
  for (const t of opts.xTicks(x0, x1)) root.append(svg('text', { class: 'tick', x: X(t.x), y: H - 8, 'text-anchor': 'middle' }, t.label));
  root.append(svg('line', { class: 'baseline', x1: m.left, x2: m.left + pw, y1: Y(0), y2: Y(0) }));

  const pts = xs.map((x, i) => `${X(x).toFixed(1)},${Y(ys[i]).toFixed(1)}`);
  if (opts.area) root.append(svg('path', { class: 'area-1', d: `M${X(x0)},${Y(0)}L${pts.join('L')}L${X(xs[xs.length - 1])},${Y(0)}Z` }));
  if (opts.ref && opts.ref.value <= yTop) {
    root.append(svg('line', { class: 'ref', x1: m.left, x2: m.left + pw, y1: Y(opts.ref.value), y2: Y(opts.ref.value) }));
    root.append(svg('text', { class: 'ref-label', x: m.left + pw + 4, y: Y(opts.ref.value) + 4 }, opts.ref.label));
  }
  for (const e of opts.events ?? []) {
    root.append(svg('line', { class: 'ref', x1: X(e.x), x2: X(e.x), y1: m.top, y2: Y(0) }));
    const nearEnd = X(e.x) > m.left + pw - 70;
    root.append(svg('text', { class: 'ref-label', x: X(e.x) + (nearEnd ? -5 : 5), y: m.top + 24, 'text-anchor': nearEnd ? 'end' : 'start' }, e.label));
  }
  root.append(svg('path', { class: 'line-1', d: `M${pts.join('L')}` }));
  const last = xs.length - 1;
  root.append(svg('circle', { class: 'dot-1', cx: X(xs[last]), cy: Y(ys[last]), r: 4.5 }));
  root.append(svg('text', { class: 'end-label', x: X(xs[last]) + 8, y: Y(ys[last]) + 4 }, opts.yFormat(ys[last], true)));

  // Crosshair: snaps to the nearest point; the hit area is the whole plot.
  const cross = svg('line', { class: 'crosshair', y1: m.top, y2: Y(0), visibility: 'hidden' });
  const focus = svg('circle', { class: 'dot-1', r: 4.5, visibility: 'hidden' });
  const hit = svg('rect', { class: 'hit', x: m.left, y: m.top, width: pw, height: ph, tabindex: 0 });
  root.append(cross, focus, hit);
  let index = last;
  const showAt = (i, clientX, clientY) => {
    index = i;
    cross.setAttribute('x1', X(xs[i]));
    cross.setAttribute('x2', X(xs[i]));
    cross.setAttribute('visibility', 'visible');
    focus.setAttribute('cx', X(xs[i]));
    focus.setAttribute('cy', Y(ys[i]));
    focus.setAttribute('visibility', 'visible');
    showTip(clientX, clientY, opts.head(i), [[opts.value(i), '', true]]);
  };
  hit.addEventListener('pointermove', (ev) => {
    const r = root.getBoundingClientRect();
    const sx = ((ev.clientX - r.left) / r.width) * W;
    const xv = x0 + ((sx - m.left) / pw) * (x1 - x0);
    let best = 0;
    for (let i = 1; i < xs.length; i++) if (Math.abs(xs[i] - xv) < Math.abs(xs[best] - xv)) best = i;
    showAt(best, ev.clientX, ev.clientY);
  });
  const clear = () => { cross.setAttribute('visibility', 'hidden'); focus.setAttribute('visibility', 'hidden'); hideTip(); };
  hit.addEventListener('pointerleave', clear);
  hit.addEventListener('blur', clear);
  hit.addEventListener('keydown', (ev) => {
    if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
    ev.preventDefault();
    const i = Math.max(0, Math.min(last, index + (ev.key === 'ArrowRight' ? 1 : -1)));
    const r = hit.getBoundingClientRect();
    showAt(i, r.left + ((X(xs[i]) - m.left) / pw) * r.width, r.top);
  });
  hit.addEventListener('focus', () => {
    const r = hit.getBoundingClientRect();
    showAt(index, r.left + ((X(xs[index]) - m.left) / pw) * r.width, r.top);
  });
  return root;
}

/** Horizontal bars, one series: rows [{ label, value, text, tip: [[value, label]] }], value in 0..max. */
function hbarChart(container, rows, { label, max }) {
  const W = Math.max(280, container.clientWidth);
  const rowH = 30;
  const labelW = Math.min(230, W * 0.42);
  const m = { top: 4, right: 48, left: labelW + 10 };
  const pw = W - m.left - m.right;
  const H = m.top + rows.length * rowH + 4;
  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img', 'aria-label': label });
  root.append(svg('line', { class: 'baseline', x1: m.left, x2: m.left, y1: 0, y2: H }));
  rows.forEach((r, i) => {
    const y = m.top + i * rowH;
    const bh = 16;
    const w = Math.max(1, (r.value / max) * pw);
    root.append(svg('text', { class: 'row-label', x: labelW, y: y + rowH / 2 + 4, 'text-anchor': 'end' }, r.label));
    const bar = svg('path', { class: 'bar-1', d: barPath(m.left, y + (rowH - bh) / 2, w, bh, true) });
    root.append(bar);
    root.append(svg('text', { class: 'bar-label', x: m.left + w + 6, y: y + rowH / 2 + 4 }, r.text));
    const hit = svg('rect', { class: 'bar-hit', x: 0, y, width: W, height: rowH, tabindex: 0 });
    const on = (cx, cy) => { bar.classList.add('hover'); showTip(cx, cy, r.label, r.tip); };
    hit.addEventListener('pointermove', (ev) => on(ev.clientX, ev.clientY));
    hit.addEventListener('focus', () => { const b = hit.getBoundingClientRect(); on(b.left + labelW, b.top); });
    const off = () => { bar.classList.remove('hover'); hideTip(); };
    hit.addEventListener('pointerleave', off);
    hit.addEventListener('blur', off);
    root.append(hit);
  });
  return root;
}

// ---- Data -------------------------------------------------------------------------------------------

class ApiError extends Error {}
async function api(path) {
  const res = await fetch(path, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
  if (res.status === 401) throw new ApiError('This page needs the link printed in the terminal. Open that link again.');
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(body.error || `The server answered ${res.status}.`);
  return body;
}

const GROUPS = { assistant: 'Assistant responses', tool: 'Tool results', 'tool.terminal': 'Terminal output' };
const NAMES = {
  system: 'System prompt & tool definitions', instructions: 'Project instructions & memory', user: 'User prompts',
  'assistant.text': 'Assistant text & tool calls', 'assistant.thinking': 'Retained thinking',
  'tool.read': 'Source files & file reads', 'tool.edit': 'File edit results', 'tool.terminal.test': 'Test logs',
  'tool.terminal.build': 'Build, lint & typecheck logs', 'tool.terminal.git_diff': 'Git diffs',
  'tool.terminal.search': 'Shell searches & listings', 'tool.terminal.other': 'Other terminal output',
  'tool.search': 'Search results (Grep/Glob)', 'tool.web': 'Web content', 'tool.mcp': 'MCP tool results',
  'tool.subagent': 'Subagent results', 'tool.skill': 'Skills', 'tool.other': 'Other tool results',
  injected: 'Injected context', compaction: 'Compaction summaries', unattributed: 'Unattributed',
};
const groupOf = (id) => (id.startsWith('assistant.') ? 'assistant' : id.startsWith('tool.terminal.') ? 'tool.terminal' : id.startsWith('tool.') ? 'tool' : id);

// ---- Tones and priorities (the model's words, mapped to CSS classes) --------------------------------

const TONES = new Set(['gold', 'good', 'warn', 'bad', 'dim']);
const toneClass = (t) => (TONES.has(t) ? `tone-${t}` : '');
const PRIORITY_LABEL = { high: 'High priority', medium: 'Medium priority', low: 'Low priority' };
const priorityOf = (p) => (PRIORITY_LABEL[p] ? p : 'low');
const clamp01 = (r) => Math.max(0, Math.min(1, Number.isFinite(r) ? r : 0));
const safeUrl = (u) => (typeof u === 'string' && /^https?:\/\//.test(u) ? u : null);

function priorityBadge(p) {
  const pr = priorityOf(String(p ?? '').toLowerCase());
  return el('span', { class: `priority ${pr}` }, el('span', { class: 'dot', 'aria-hidden': 'true' }), el('span', { text: PRIORITY_LABEL[pr] }));
}

// ---- Rendering a session ----------------------------------------------------------------------------

function tile(label, value, note, meter, tone) {
  return el('div', { class: 'tile' }, el('p', { class: 'label', text: label }), el('p', { class: `value ${toneClass(tone)}`, text: value }), note ? el('p', { class: 'note', text: note }) : null, meter ?? null);
}

/** One session's charts for "More detail": cache hits, what fills the context, repeat costs. */
function renderSession(result) {
  const s = result.summary;
  const a = result.analytics;

  // The context window is drawn by the report model's own Context window section (full width,
  // the 80% line and compactions marked), so it isn't drawn twice here.

  // Cache hit ratio through the session.
  const hs = a.cache?.hitSeries ?? [];
  mount('cache-chart', () => {
    const host = $('cache-chart');
    if (hs.length < 2) return host.replaceChildren(el('p', { class: 'empty', text: 'Not enough requests to chart yet.' }));
    const xs = hs.map((_, i) => i / (hs.length - 1));
    host.replaceChildren(
      lineChart(host, {
        label: 'Cache hit ratio through the session',
        xs, ys: hs, yMax: 1, area: false,
        yFormat: (v) => pct(v),
        xTicks: () => [{ x: 0, label: 'Start' }, { x: 0.5, label: 'Halfway' }, { x: 1, label: 'End' }],
        head: (i) => `${pct(xs[i])} through the session`,
        value: (i) => `${pct(hs[i], 1)} read from cache`,
      }),
      tableView([{ label: 'Point in session' }, { label: 'Cache hits', num: true }], hs.map((v, i) => [pct(xs[i]), pct(v, 1)])),
    );
  });

  // Where the input goes, by top-level group.
  const cats = a.attribution?.categories ?? {};
  const groups = new Map();
  for (const [id, c] of Object.entries(cats)) {
    if (!c.cumulative) continue;
    const g = groupOf(id);
    const e = groups.get(g) ?? { id: g, tokens: 0, cost: 0, children: [] };
    e.tokens += c.cumulative;
    e.cost += c.cost ?? 0;
    e.children.push({ name: NAMES[id] ?? id, tokens: c.cumulative });
    groups.set(g, e);
  }
  const allInput = [...groups.values()].reduce((n, g) => n + g.tokens, 0) || 1;
  const rows = [...groups.values()].sort((x, y) => y.tokens - x.tokens).map((g) => ({
    label: GROUPS[g.id] ?? NAMES[g.id] ?? g.id,
    value: g.tokens / allInput,
    text: pct(g.tokens / allInput),
    tip: [[pct(g.tokens / allInput, 1), 'of input'], [compact(g.tokens), 'tokens'], [money(g.cost), 'estimated cost'],
      ...(g.children.length > 1 ? g.children.sort((x, y) => y.tokens - x.tokens).slice(0, 4).map((c) => [compact(c.tokens), c.name]) : [])],
    cost: g.cost, tokens: g.tokens,
  }));
  mount('where-chart', () => {
    const host = $('where-chart');
    if (!rows.length) return host.replaceChildren(el('p', { class: 'empty', text: 'No input was attributed.' }));
    host.replaceChildren(
      hbarChart(host, rows, { label: 'Share of input tokens by source', max: Math.max(...rows.map((r) => r.value)) }),
      tableView([{ label: 'Source' }, { label: 'Share', num: true }, { label: 'Tokens', num: true }, { label: 'Cost', num: true }], rows.map((r) => [r.label, pct(r.value, 1), nf.format(r.tokens), money(r.cost)])),
    );
  });

  // Biggest repeat costs.
  const hot = (a.hotspots ?? []).slice(0, 8);
  $('hotspots').replaceChildren(hot.length
    ? el('div', { class: 'table-wrap' }, el('table', {},
      el('thead', {}, el('tr', {}, ['What', 'Tool', 'Times', 'Size', 'Paid for in total', 'Share of input', 'Cost'].map((h, i) => el('th', { class: i > 1 ? 'num' : '', text: h })))),
      el('tbody', {}, hot.map((h) => el('tr', {},
        el('td', { class: 'name', text: h.name }), el('td', { text: h.tool ?? '' }), el('td', { class: 'num', text: String(h.occurrences ?? '') }),
        el('td', { class: 'num', text: compact(h.originalTokens) }), el('td', { class: 'num', text: compact(h.cumulativeTokens) }),
        el('td', { class: 'num', text: pct(h.shareOfInput, 1) }), el('td', { class: 'num', text: money(h.cost) }))))))
    : el('p', { class: 'empty', text: 'No content stood out.' }));
}

// ---- Model blocks: the same generic renderer for every section of every scope -----------------------

/** kv: label, bold value and a muted note, in a grid of columns. */
function kvBlock(b) {
  return el('div', { class: 'kv' }, b.rows.map((r) => el('div', { class: 'kv-item' },
    el('p', { class: 'kv-label', text: r.label }),
    el('p', { class: `kv-value ${toneClass(r.tone)}`, text: r.value }),
    r.note ? el('p', { class: 'kv-note', text: r.note }) : null)));
}

/** bars: label and amount over a rounded bar on a subtle track. */
function barsBlock(b) {
  return el('div', { class: 'bars' }, b.rows.map((r) => {
    const fill = el('span', { class: `bar-fill ${toneClass(r.tone)}` });
    fill.style.width = `${(clamp01(r.ratio) * 100).toFixed(1)}%`;
    return el('div', { class: 'bar-row' },
      el('div', { class: 'bar-head' }, el('span', { class: 'bar-name', text: r.label }), el('span', { class: 'bar-amount', text: r.value })),
      el('div', { class: 'bar-track', role: 'presentation' }, fill),
      r.note ? el('p', { class: 'bar-note', text: r.note }) : null);
  }));
}

/** table: right-aligned numeric columns; tones (one per row) colour a whole row. */
function tableBlock(b) {
  const right = (j) => b.columns[j]?.align === 'right';
  return el('div', { class: 'table-wrap' }, el('table', {},
    el('thead', {}, el('tr', {}, b.columns.map((c) => el('th', { class: c.align === 'right' ? 'num' : '', text: c.label })))),
    el('tbody', {}, b.rows.map((r, i) => el('tr', { class: toneClass(b.tones?.[i]) },
      r.map((cell, j) => el('td', { class: right(j) ? 'num' : 'name', text: String(cell ?? '') })))))));
}

const hh = (i) => String(i).padStart(2, '0');

/** spark: one bar per value. axis 'hours' is 24 values, one per hour of the day, labelled every third hour. */
function sparkBlock(b) {
  const values = (b.values ?? []).map((v) => (Number.isFinite(v) ? v : 0));
  const hours = b.axis === 'hours';
  const W = 480;
  const H = hours ? 92 : 64;
  const labelH = hours ? 18 : 0;
  const n = Math.max(1, values.length);
  const max = b.max || Math.max(0, ...values) || 1;
  const slot = W / n;
  const marks = new Set(b.marks ?? []);
  const bw = Math.max(2, slot * 0.68);
  const root = svg('svg', { viewBox: `0 0 ${W} ${H + labelH}`, role: 'img', 'aria-label': b.label, class: 'spark-svg' });
  values.forEach((v, i) => {
    const h = v > 0 ? Math.max(2, (v / max) * (H - 4)) : 0;
    const x = i * slot + (slot - bw) / 2;
    const name = hours ? `${hh(i)}:00` : String(i + 1);
    const hot = b.threshold && v / max >= b.threshold;
    const bar = svg('rect', { class: `spark-bar${hot ? ' hot' : ''}`, x, y: H - h, width: bw, height: Math.max(h, 0), rx: 2 });
    if (marks.has(i)) root.append(svg('line', { class: 'spark-mark', x1: i * slot + slot / 2, x2: i * slot + slot / 2, y1: 0, y2: H }));
    bar.append(svg('title', {}, `${name}: ${String(Math.round(v * 100) / 100)}`));
    root.append(bar);
    if (hours && i % 3 === 0) root.append(svg('text', { class: 'tick', x: i * slot + slot / 2, y: H + 14, 'text-anchor': 'middle' }, hh(i)));
  });
  root.append(svg('line', { class: 'baseline', x1: 0, x2: W, y1: H, y2: H }));
  if (b.threshold && b.max) {
    const y = H - b.threshold * (H - 4);
    root.append(svg('line', { class: 'spark-threshold', x1: 0, x2: W, y1: y, y2: y }));
  }
  return el('div', { class: 'spark' },
    el('p', { class: 'spark-label' }, el('span', { text: b.label }), b.note ? el('span', { class: 'spark-note', text: b.note }) : null),
    el('div', { class: 'spark-chart' }, root));
}

/** tree: the main thread, then each subagent on an indented branch, with what it was asked to do. */
function treeBlock(b) {
  return el('ul', { class: 'tree' }, b.rows.map((r) => el('li', { class: `tree-row depth-${r.depth ? 1 : 0}` },
    el('div', { class: 'tree-line' },
      el('span', { class: 'tree-name', text: r.label }),
      el('span', { class: `tree-value ${toneClass(r.tone)}`, text: String(r.value ?? '') }),
      r.note ? el('span', { class: 'tree-note', text: r.note }) : null),
    r.task ? el('p', { class: 'tree-task', text: `“${r.task}”` }) : null)));
}

function renderBlock(b) {
  switch (b.kind) {
    case 'kv': return kvBlock(b);
    case 'bars': return barsBlock(b);
    case 'table': return tableBlock(b);
    case 'spark': return sparkBlock(b);
    case 'tree': return treeBlock(b);
    case 'text': return el('p', { class: `block-text ${toneClass(b.tone)}`, text: b.text });
    case 'subhead': return el('h3', { class: 'subhead', text: b.text });
    default: return null;
  }
}

function sectionCard(s) {
  return el('section', { class: 'card section-card', 'aria-labelledby': `sec-${s.id}` },
    el('h2', { id: `sec-${s.id}`, text: s.title }),
    s.hint ? el('p', { class: 'sub', text: s.hint }) : null,
    (s.blocks ?? []).map(renderBlock));
}

// ---- Findings: the short list (Analytics) and one card each (Optimise) -------------------------------

/** "Tools that help": each named tool links out, with its own claim and the trade-off beside it. */
function toolsList(tools, full) {
  const ok = (tools ?? []).filter((t) => safeUrl(t.url));
  if (!ok.length) return null;
  const link = (t) => el('a', { href: safeUrl(t.url), target: '_blank', rel: 'noopener noreferrer', text: t.name });
  if (!full) return el('p', { class: 'tools-line' }, el('span', { class: 'muted', text: 'Tools that help: ' }), ok.flatMap((t, i) => (i ? [', ', link(t)] : [link(t)])));
  return el('div', { class: 'tools' }, el('h3', { text: 'Tools that help' }), el('ul', {}, ok.map((t) => el('li', {},
    el('p', {}, link(t), el('span', { class: 'muted', text: ` · ${t.what}` })),
    el('p', { class: 'muted small', text: `${t.claim} Trade-off: ${t.tradeoff}` })))));
}

/** The top three fixes on the first screen, one line each, and the way to every fix in full. */
function fixCard(findings) {
  const top = findings.slice(0, 3);
  const all = el('button', { type: 'button', class: 'link-button', text: findings.length > 3 ? `All ${findings.length} fixes in full →` : 'Each fix in full →' });
  all.addEventListener('click', () => {
    state.view = 'optimise';
    applyLayout();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  });
  return el('section', { class: 'card fix-card', 'aria-labelledby': 'fix-title' },
    el('h2', { id: 'fix-title', text: top.length ? 'Fix these' : 'Nothing worth changing' }),
    el('p', { class: 'sub', text: top.length ? `The ${top.length === 1 ? 'one' : `${top.length}`} most worth doing, from ${findings.length} found` : 'No findings for this scope.' }),
    top.length ? el('ol', { class: 'recs' }, top.map((f) => {
      const pr = priorityOf(String(f.priority ?? '').toLowerCase());
      const first = Array.isArray(f.actions) && f.actions.length ? String(f.actions[0]) : null;
      return el('li', { class: pr },
        el('div', { class: 'rec-head' }, priorityBadge(pr), el('span', { class: 'rec-title', text: f.title }), f.savings ? el('span', { class: 'savings', text: `save ${f.savings}` }) : null),
        first ? el('p', { class: 'rec-action', text: `Try: ${first}` }) : null,
        toolsList(f.tools, false));
    })) : null,
    findings.length ? all : null);
}

function findingCard(f) {
  const pr = priorityOf(String(f.priority ?? '').toLowerCase());
  const saving = f.savingsDetail ?? f.savings;
  const links = (f.links ?? []).filter((l) => safeUrl(l.url));
  return el('section', { class: `card finding ${pr}`, 'aria-label': f.title },
    el('div', { class: 'finding-head' },
      priorityBadge(pr),
      f.confidence ? el('span', { class: 'confidence', text: `${String(f.confidence)} confidence` }) : null),
    el('h2', { class: 'finding-title', text: f.title }),
    saving ? el('p', { class: 'could-save' }, el('span', { class: 'muted', text: 'Could save: ' }), el('strong', { text: String(saving) })) : null,
    f.detected ? el('p', { class: 'detected', text: f.detected }) : null,
    Array.isArray(f.evidence) && f.evidence.length ? el('div', {}, el('h3', { text: 'Evidence' }), el('ul', { class: 'evidence' }, f.evidence.map((e) => el('li', { text: String(e) })))) : null,
    f.why ? el('div', {}, el('h3', { text: 'Why it costs you' }), el('p', { class: 'why', text: f.why })) : null,
    Array.isArray(f.actions) && f.actions.length ? el('div', {}, el('h3', { text: 'Try' }), el('ol', { class: 'tries' }, f.actions.map((a) => el('li', { text: String(a) })))) : null,
    toolsList(f.tools, true),
    f.tradeoffs ? el('p', { class: 'tradeoff' }, el('span', { class: 'muted', text: 'Trade-off: ' }), el('span', { class: 'muted', text: String(f.tradeoffs) })) : null,
    links.length ? el('p', { class: 'finding-links' }, links.map((l) => el('a', { href: safeUrl(l.url), target: '_blank', rel: 'noopener noreferrer', text: l.label || l.url }))) : null);
}

const FIRST = new Set(['usage', 'waste']);

/**
 * Sends a model to the page: its header and tiles in the top card; usage, waste and the top three fixes
 * on the first screen; the other brief sections under "More detail"; every fix in full and the detail
 * sections in Optimise.
 */
function renderModel(model, kicker) {
  $('pool-kicker').textContent = `${kicker}${model.demo ? ' · demo data' : ''}`;
  $('pool-title').textContent = model.header?.title ?? '';
  $('pool-lines').replaceChildren(...(model.header?.lines ?? []).slice(0, 2).map((l) => el('p', { class: 'sub', text: String(l) })));
  $('pool-headline').textContent = model.headline ?? '';
  $('pool-tiles').replaceChildren(...(model.tiles ?? []).map((t) => tile(t.label, t.value, null, null, t.tone)));

  const sections = model.sections ?? [];
  const level = (s) => s.level ?? 'brief';
  const findings = model.findings ?? [];
  $('first').replaceChildren(...sections.filter((s) => FIRST.has(s.id)).map(sectionCard), fixCard(findings));
  $('sections').replaceChildren(...sections.filter((s) => level(s) === 'brief' && !FIRST.has(s.id)).map(sectionCard));
  $('findings').replaceChildren(
    ...(findings.length
      ? findings.map(findingCard)
      : [el('section', { class: 'card' }, el('h2', { text: 'Nothing to optimise' }),
        el('p', { class: 'sub', text: 'No findings for this scope. Nothing worth changing right now.' }))]),
    ...sections.filter((s) => level(s) === 'detail').map(sectionCard));
}

// ---- Token Ferret and activity --------------------------------------------------------------------------

let ferret = null;
let streamOpen = false;
let loadingPooled = false;
const speech = (text) => { $('speech').textContent = text; };
function react(state, label) {
  if (label) speech(state === 'success' ? `!! ${label}` : state === 'error' ? `?? ${label}` : label);
  ferret?.play(state);
}

// ---- Scope, view and loading -----------------------------------------------------------------------------

const state = { scope: 'session', view: 'analytics', poolSize: 10 };
const SESSION_ONLY = ['cache-card', 'where-card', 'hotspots-card'];
let loadSeq = 0; // a newer load makes any older answer stale

/** Shows the parts for the current scope and view. Charts are redrawn when their view appears. */
function applyLayout() {
  const pooled = state.scope === 'pooled';
  const analytics = state.view === 'analytics';
  for (const id of SESSION_ONLY) $(id).hidden = pooled;
  $('session-field').hidden = pooled;
  $('pool-field').hidden = !pooled;
  $('analytics-view').hidden = !analytics;
  $('optimise-view').hidden = analytics;
  for (const b of document.querySelectorAll('[data-scope]')) b.setAttribute('aria-pressed', String(b.dataset.scope === state.scope));
  for (const b of document.querySelectorAll('[data-view]')) b.setAttribute('aria-pressed', String(b.dataset.view === state.view));
  if (analytics && $('more').open) requestAnimationFrame(redrawCharts);
}

function setLoading(on) {
  for (const id of ['analytics-view', 'optimise-view', 'pool-card']) $(id).classList.toggle('loading', on);
}

async function loadSession(seq, announce) {
  const id = $('session-select').value;
  if (!streamOpen && announce) react('searching', 'Sniffing through your session…');
  try {
    const result = await api(`/api/session?id=${encodeURIComponent(id)}`);
    if (seq !== loadSeq) return;
    renderSession(result);
    renderModel(result.model, 'This session');
    if (!streamOpen) react('success', result.model?.headline ?? money(result.summary.cost));
  } catch (err) {
    if (seq !== loadSeq) return;
    if (!streamOpen) react('error', err.message);
    $('pool-title').textContent = 'Could not read this session';
    $('pool-headline').replaceChildren(el('span', { class: 'error-text', text: err.message }));
  }
}

async function loadPooled(seq, announce) {
  const n = state.poolSize;
  loadingPooled = true;
  $('pool-kicker').textContent = 'Pooled sessions';
  $('pool-title').textContent = `Pooling your last ${n} sessions…`;
  $('pool-lines').replaceChildren();
  $('pool-headline').textContent = 'Reading your transcripts. Ten sessions can take a little while.';
  $('pool-tiles').replaceChildren();
  $('first').replaceChildren(el('p', { class: 'empty', text: 'Pooling sessions…' }));
  $('sections').replaceChildren();
  $('findings').replaceChildren();
  try {
    const body = await api(`/api/pooled?n=${n}`);
    if (seq !== loadSeq) return;
    renderModel(body.model, 'Pooled sessions');
    if (!streamOpen && announce) react('success', `Pooled ${body.model.sessions} sessions`);
  } catch (err) {
    if (seq !== loadSeq) return;
    if (!streamOpen) react('error', err.message);
    $('pool-title').textContent = 'Could not pool these sessions';
    $('pool-headline').replaceChildren(el('span', { class: 'error-text', text: err.message }));
    $('first').replaceChildren();
    $('sections').replaceChildren();
  } finally {
    if (seq === loadSeq) loadingPooled = false;
  }
}

/** Loads the current scope. Only the newest load is shown. */
async function load(announce = true) {
  lastRefresh = Date.now();
  const seq = ++loadSeq;
  setLoading(true);
  try {
    if (state.scope === 'pooled') await loadPooled(seq, announce);
    else await loadSession(seq, announce);
  } finally {
    if (seq === loadSeq) setLoading(false);
  }
}

function connectEvents() {
  return new Promise((resolve) => {
    const es = new EventSource('/api/events');
    const done = setTimeout(resolve, 800);
    es.addEventListener('open', () => { streamOpen = true; clearTimeout(done); resolve(); });
    es.addEventListener('error', () => { streamOpen = false; });
    es.addEventListener('activity', (ev) => {
      const { state: s, label } = JSON.parse(ev.data);
      react(s, label);
    });
    es.addEventListener('pooled-progress', (ev) => {
      const { done: d, total, limit } = JSON.parse(ev.data);
      if (loadingPooled && state.scope === 'pooled' && limit === state.poolSize) {
        $('pool-headline').textContent = `Reading your sessions… ${d} of ${total}`;
      }
    });
    es.addEventListener('session-changed', () => {
      if (state.scope === 'pooled' || $('session-select').value === 'latest') scheduleRefresh();
    });
  });
}

// The latest session changes while you work in Claude Code: refresh it at most every 15 seconds,
// and only while this tab is visible.
let refreshTimer = 0;
let lastRefresh = 0;
function scheduleRefresh() {
  if (refreshTimer) return;
  const wait = Math.max(0, 15000 - (Date.now() - lastRefresh));
  refreshTimer = setTimeout(() => {
    refreshTimer = 0;
    if (document.visibilityState === 'visible') load(false);
    else document.addEventListener('visibilitychange', () => load(false), { once: true });
  }, wait);
}

for (const b of document.querySelectorAll('[data-scope]')) {
  b.addEventListener('click', () => {
    if (state.scope === b.dataset.scope) return;
    state.scope = b.dataset.scope;
    applyLayout();
    load();
  });
}
for (const b of document.querySelectorAll('[data-view]')) {
  b.addEventListener('click', () => {
    state.view = b.dataset.view;
    applyLayout();
  });
}
// Charts inside "More detail" have no width while it is closed: draw them when it opens.
$('more').addEventListener('toggle', () => {
  if ($('more').open) requestAnimationFrame(redrawCharts);
});
$('pool-size').addEventListener('change', () => {
  state.poolSize = Number($('pool-size').value);
  $('pool-count').textContent = String(state.poolSize);
  if (state.scope === 'pooled') load();
});

async function start() {
  let meta = null;
  try {
    meta = await api('/api/meta');
  } catch (err) {
    speech(err.message);
    return;
  }
  $('tagline').textContent = meta.tagline;
  const badge = $('source-badge');
  badge.hidden = false;
  badge.textContent = meta.mode === 'simulated' ? 'Demo data: every number is made up' : 'Your sessions, read locally';

  try {
    const manifest = await (await fetch('/assets/manifest.json')).json();
    ferret = new Ferret($('ferret'), manifest);
    await ferret.load();
  } catch {
    $('ferret').hidden = true; // the numbers still work without the mascot
  }
  speech(meta.tagline);
  await connectEvents();

  api('/api/sessions').then((list) => {
    const select = $('session-select');
    for (const s of list) select.append(el('option', { value: s.sessionId, text: `${s.project} · ${when(s.mtimeMs)}` }));
  }).catch(() => {});
  $('session-select').addEventListener('change', () => load());

  applyLayout();
  await load();
}

start();
