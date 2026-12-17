/**
 * Renderers for the Token Ferret sprite: terminal (half-block pixels) and SVG (crisp, transparent,
 * self-contained, with reduced-motion support). No dependencies and no I/O.
 */
import { MASCOT_HEIGHT, MASCOT_WIDTH, PALETTE, mascotAnimation, type MascotFrame, type MascotState } from './sprite.js';

export type ColorDepth = 'truecolor' | '256';

type Pixels = readonly string[];
const pixelsOf = (f: MascotFrame | Pixels): Pixels => ('pixels' in f ? f.pixels : f);

function rgb(hex: string): [number, number, number] {
  return [parseInt(hex.slice(1, 3), 16), parseInt(hex.slice(3, 5), 16), parseInt(hex.slice(5, 7), 16)];
}

/** Nearest xterm-256 colour (6×6×6 cube or grey ramp). */
function xterm256([r, g, b]: [number, number, number]): number {
  const level = (v: number) => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.floor((v - 35) / 40)));
  const steps = [0, 95, 135, 175, 215, 255];
  const [cr, cg, cb] = [level(r), level(g), level(b)];
  const cube = 16 + 36 * cr + 6 * cg + cb;
  const cubeErr = (steps[cr] - r) ** 2 + (steps[cg] - g) ** 2 + (steps[cb] - b) ** 2;
  const grey = Math.max(0, Math.min(23, Math.round(((r + g + b) / 3 - 8) / 10)));
  const gv = 8 + grey * 10;
  const greyErr = (gv - r) ** 2 + (gv - g) ** 2 + (gv - b) ** 2;
  return greyErr < cubeErr ? 232 + grey : cube;
}

function sgr(key: string, layer: 'fg' | 'bg', depth: ColorDepth): string {
  const c = rgb(PALETTE[key]);
  if (depth === 'truecolor') return `\x1b[${layer === 'fg' ? 38 : 48};2;${c[0]};${c[1]};${c[2]}m`;
  return `\x1b[${layer === 'fg' ? 38 : 48};5;${xterm256(c)}m`;
}

/** Rows that are transparent in every frame of a state, so stills and animations can be trimmed alike. */
export function emptyRows(frames: readonly (MascotFrame | Pixels)[]): { top: number; bottom: number } {
  const blank = (y: number) => frames.every((f) => !/[^.]/.test(pixelsOf(f)[y]));
  let top = 0;
  while (top < MASCOT_HEIGHT && blank(top)) top++;
  let bottom = 0;
  while (bottom < MASCOT_HEIGHT - top && blank(MASCOT_HEIGHT - 1 - bottom)) bottom++;
  return { top, bottom };
}

export interface AnsiOptions {
  depth?: ColorDepth;
  /** Spaces before each line. */
  indent?: number;
  /** Source pixels between samples. Use 2 or 4 to fit smaller terminal windows. */
  pixelStep?: 1 | 2 | 4;
  /** Rows to drop from the top and bottom (see emptyRows). Rounded to whole terminal lines. */
  trim?: { top: number; bottom: number };
}

/**
 * Render a frame for a terminal: two pixels per character cell using '▀'/'▄', transparent pixels
 * left as the terminal's own background. Every line has the same visible width, and ends with a reset.
 */
export function renderMascotAnsi(frame: MascotFrame | Pixels, opts: AnsiOptions = {}): string[] {
  const px = pixelsOf(frame);
  const depth = opts.depth ?? 'truecolor';
  const pad = ' '.repeat(opts.indent ?? 0);
  const step = opts.pixelStep ?? 1;
  const lineHeight = step * 2;
  const start = Math.floor((opts.trim?.top ?? 0) / lineHeight) * lineHeight;
  const end = MASCOT_HEIGHT - Math.floor((opts.trim?.bottom ?? 0) / lineHeight) * lineHeight;
  const lines: string[] = [];
  for (let y = start; y < end; y += lineHeight) {
    let line = pad;
    let fg = '';
    let bg = '';
    const set = (f: string, b: string) => {
      if (f !== fg) line += f || '\x1b[39m';
      if (b !== bg) line += b || '\x1b[49m';
      fg = f;
      bg = b;
    };
    for (let x = 0; x < MASCOT_WIDTH; x += step) {
      const top = px[y]?.[x] ?? '.';
      const bot = px[y + step]?.[x] ?? '.';
      if (top === '.' && bot === '.') {
        set(fg, '');
        line += ' ';
      } else if (bot === '.') {
        set(sgr(top, 'fg', depth), '');
        line += '▀';
      } else if (top === '.') {
        set(sgr(bot, 'fg', depth), '');
        line += '▄';
      } else {
        set(sgr(top, 'fg', depth), sgr(bot, 'bg', depth));
        line += '▀';
      }
    }
    lines.push(line + '\x1b[0m');
  }
  return lines;
}

export interface SvgOptions {
  /** Size of one sprite pixel in CSS pixels. Default 8. */
  scale?: number;
  /** Animate through the frames (default true when there is more than one frame). */
  animate?: boolean;
  /** Accessible name. Default "Token Ferret". */
  title?: string;
}

/** One <path> per colour: horizontal runs merged into rectangles. */
function framePaths(px: Pixels): string {
  const runs = new Map<string, string[]>();
  for (let y = 0; y < px.length; y++) {
    const row = px[y];
    let x = 0;
    while (x < row.length) {
      const k = row[x];
      let n = 1;
      while (x + n < row.length && row[x + n] === k) n++;
      if (k !== '.' && PALETTE[k]) {
        const list = runs.get(k) ?? [];
        list.push(`M${x} ${y}h${n}v1h-${n}z`);
        runs.set(k, list);
      }
      x += n;
    }
  }
  return [...runs].map(([k, d]) => `<path fill="${PALETTE[k]}" d="${d.join('')}"/>`).join('');
}

const esc = (s: string) => s.replace(/[<>&"]/g, (ch) => `&#${ch.charCodeAt(0)};`);

/**
 * Render a state (or explicit frames) as a standalone SVG: transparent background, crisp pixel edges,
 * CSS-stepped animation that stops on the state's still pose (the first of explicit frames) under
 * prefers-reduced-motion. Loops, including states that play once in the terminal.
 */
export function renderMascotSvg(source: MascotState | readonly MascotFrame[], opts: SvgOptions = {}): string {
  const { frames, still } = typeof source === 'string' ? mascotAnimation(source) : { frames: source, still: 0 };
  const scale = opts.scale ?? 8;
  const title = opts.title ?? `Token Ferret${typeof source === 'string' ? ` (${source})` : ''}`;
  const animate = (opts.animate ?? true) && frames.length > 1;
  const total = frames.reduce((n, f) => n + f.ms, 0);
  const css: string[] = [`.f{opacity:0}.f${still}{opacity:1}`];
  if (animate) {
    let t = 0;
    frames.forEach((f, i) => {
      const a = +((t / total) * 100).toFixed(3);
      const b = +(((t + f.ms) / total) * 100).toFixed(3);
      const keys = [a > 0 ? '0%{opacity:0}' : '', `${a}%{opacity:1}`, b < 100 ? `${b}%{opacity:0}` : '', `100%{opacity:${b < 100 ? 0 : 1}}`];
      css.push(`@keyframes k${i}{${keys.join('')}}.f${i}{animation:k${i} ${total}ms step-end infinite}`);
      t += f.ms;
    });
    css.push('@media (prefers-reduced-motion:reduce){.f{animation:none!important}}');
  }
  const shown = animate ? frames.map((f, i) => [f, i] as const) : [[frames[still], still] as const];
  const body = shown.map(([f, i]) => `<g class="f f${i}">${framePaths(f.pixels)}</g>`).join('');
  return (
    `<svg xmlns="http://www.w3.org/2000/svg" width="${MASCOT_WIDTH * scale}" height="${MASCOT_HEIGHT * scale}" ` +
    `viewBox="0 0 ${MASCOT_WIDTH} ${MASCOT_HEIGHT}" shape-rendering="crispEdges" role="img" aria-label="${esc(title)}">` +
    `<title>${esc(title)}</title><style>${css.join('')}</style>${body}</svg>\n`
  );
}
