// Token Ferret's artwork for the prototypes: the original full-resolution frames (cut from the sprite
// sheet by build-assets.mjs) and the fallbacks derived from them for places that cannot show images.
//
// Fallbacks are made from the original frames, never redrawn:
//   halfBlock(frame, cols)  coloured "▀" cells, two art pixels per character cell
//   braille(frame, cols)    a minimal outline in braille dots, eight dots per cell
// Shrinking keeps the look: each new pixel takes the commonest colour under it (not a blurred mean),
// outline pixels count extra so edges stay closed, and near-white pixels count far more, so one-pixel
// highlights (eye glints, whiskers, sniff lines, "??") survive at small sizes.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPng } from '../../scripts/lib/png.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
export const ASSETS = path.join(here, '..', 'assets');
export const STATES = ['idle', 'searching', 'success', 'error'];

export function loadManifest() {
  return JSON.parse(fs.readFileSync(path.join(ASSETS, 'manifest.json'), 'utf8'));
}

export const framePath = (state, n) => path.join(ASSETS, 'frames', `${state}-${n}.png`);

/** Every frame of every state: { manifest, frames: { state: [{ width, height, data }] }, png: { state: [Buffer] } }. */
export function loadArt() {
  const manifest = loadManifest();
  const frames = {};
  const png = {};
  for (const s of STATES) {
    frames[s] = [];
    png[s] = [];
    for (let n = 0; n < manifest.states[s].frames; n++) {
      frames[s].push(readPng(framePath(s, n)));
      png[s].push(fs.readFileSync(framePath(s, n)));
    }
  }
  return { manifest, frames, png };
}

/** Frame durations for a state, from the manifest. */
export function durations(manifest, state) {
  const st = manifest.states[state];
  return Array.from({ length: st.frames }, (_, i) => (i === st.frames - 1 && st.lastMs ? st.lastMs : st.ms));
}

const lum = (r, g, b) => 0.299 * r + 0.587 * g + 0.114 * b;

/**
 * Shrink a frame to `width` × `height` art pixels. Returns an array of [r, g, b] or null (transparent),
 * row by row. Coverage below `minCover` (of the area, weighted by alpha) is transparent.
 */
export function shrink(img, width, height, { minCover = 0.42 } = {}) {
  const out = new Array(width * height).fill(null);
  const fx = img.width / width;
  const fy = img.height / height;
  for (let ty = 0; ty < height; ty++) {
    for (let tx = 0; tx < width; tx++) {
      const x0 = Math.floor(tx * fx);
      const x1 = Math.max(x0 + 1, Math.floor((tx + 1) * fx));
      const y0 = Math.floor(ty * fy);
      const y1 = Math.max(y0 + 1, Math.floor((ty + 1) * fy));
      const votes = new Map();
      let cover = 0;
      let area = 0;
      for (let y = y0; y < y1; y++) {
        for (let x = x0; x < x1; x++) {
          area++;
          const i = (y * img.width + x) * 4;
          const a = img.data[i + 3] / 255;
          if (a < 0.3) continue;
          cover += a;
          const [r, g, b] = [img.data[i], img.data[i + 1], img.data[i + 2]];
          const w = a * (Math.min(r, g, b) > 215 ? 5 : lum(r, g, b) < 70 ? 1.6 : 1);
          const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4);
          const v = votes.get(key) ?? { w: 0, n: 0, r: 0, g: 0, b: 0 };
          v.w += w;
          v.n += a;
          v.r += r * a;
          v.g += g * a;
          v.b += b * a;
          votes.set(key, v);
        }
      }
      const highlight = [...votes.values()].some((v) => v.r / v.n > 215 && v.g / v.n > 215 && v.b / v.n > 215 && v.w > 1.2);
      if (cover < minCover * area && !highlight) continue;
      let best = null;
      for (const v of votes.values()) if (!best || v.w > best.w) best = v;
      out[ty * width + tx] = [Math.round(best.r / best.n), Math.round(best.g / best.n), Math.round(best.b / best.n)];
    }
  }
  return out;
}

/** Art-pixel height for a width, keeping the frame's proportions (pixels are square). */
export const heightFor = (img, cols) => Math.round((img.height * cols) / img.width);

/**
 * Half-block cells for a frame `cols` characters wide: rows of { ch, fg, bg } where fg/bg are
 * [r, g, b] or null for the terminal's own colour. Rows that are fully transparent at the top are
 * kept so every frame of an animation has the same height.
 */
export function halfBlock(img, cols) {
  let h = heightFor(img, cols);
  if (h % 2) h++;
  const px = shrink(img, cols, h);
  const rows = [];
  for (let y = 0; y < h; y += 2) {
    const row = [];
    for (let x = 0; x < cols; x++) {
      const top = px[y * cols + x];
      const bottom = px[(y + 1) * cols + x];
      if (!top && !bottom) row.push({ ch: ' ', fg: null, bg: null });
      else if (!bottom) row.push({ ch: '▀', fg: top, bg: null });
      else if (!top) row.push({ ch: '▄', fg: bottom, bg: null });
      else row.push({ ch: '▀', fg: top, bg: bottom });
    }
    rows.push(row);
  }
  return rows;
}

/** A minimal braille outline, `cols` characters wide; each cell coloured with its commonest colour. */
export function braille(img, cols) {
  const w = cols * 2;
  let h = heightFor(img, w);
  h += (4 - (h % 4)) % 4;
  const px = shrink(img, w, h, { minCover: 0.5 });
  const BITS = [[0x01, 0x08], [0x02, 0x10], [0x04, 0x20], [0x40, 0x80]];
  const rows = [];
  for (let y = 0; y < h; y += 4) {
    const row = [];
    for (let x = 0; x < w; x += 2) {
      let bits = 0;
      const tally = new Map();
      for (let dy = 0; dy < 4; dy++) {
        for (let dx = 0; dx < 2; dx++) {
          const p = px[(y + dy) * w + x + dx];
          if (!p) continue;
          bits |= BITS[dy][dx];
          const k = p.join();
          tally.set(k, (tally.get(k) ?? 0) + 1);
        }
      }
      const fg = bits ? [...tally].sort((a, b) => b[1] - a[1])[0][0].split(',').map(Number) : null;
      row.push({ ch: bits ? String.fromCharCode(0x2800 + bits) : ' ', fg, bg: null });
    }
    rows.push(row);
  }
  return rows;
}

// ---- Terminal output -----------------------------------------------------------------------------

function to256([r, g, b]) {
  const q = (v) => (v < 48 ? 0 : v < 115 ? 1 : Math.min(5, Math.floor((v - 35) / 40)));
  return 16 + 36 * q(r) + 6 * q(g) + q(b);
}

/** Cells to ANSI lines: 'truecolor', '256' or 'none' (characters only). Every line ends reset. */
export function toAnsi(rows, depth = 'truecolor') {
  const fgCode = (c) => (depth === 'truecolor' ? `38;2;${c[0]};${c[1]};${c[2]}` : `38;5;${to256(c)}`);
  const bgCode = (c) => (depth === 'truecolor' ? `48;2;${c[0]};${c[1]};${c[2]}` : `48;5;${to256(c)}`);
  return rows.map((row) => {
    if (depth === 'none') return row.map((c) => c.ch).join('').replace(/\s+$/, '');
    let line = '';
    let last = '';
    for (const c of row) {
      const sgr = `${c.fg ? fgCode(c.fg) : '39'};${c.bg ? bgCode(c.bg) : '49'}`;
      if (sgr !== last) line += `\x1b[${sgr}m`;
      last = sgr;
      line += c.ch;
    }
    return line + '\x1b[0m';
  });
}

/**
 * Cells packed for Claude Code's Raster element (a mod's cell grid): base64 of little-endian u32
 * triplets [codePoint, foreground, background], 0x01000000 meaning the terminal's own colour.
 */
export function toRaster(rows) {
  const DEFAULT = 0x01000000;
  const words = new Uint32Array(rows.length * rows[0].length * 3);
  let i = 0;
  for (const row of rows) {
    for (const c of row) {
      words[i++] = c.ch.codePointAt(0);
      words[i++] = c.fg ? (c.fg[0] << 16) | (c.fg[1] << 8) | c.fg[2] : DEFAULT;
      words[i++] = c.bg ? (c.bg[0] << 16) | (c.bg[1] << 8) | c.bg[2] : DEFAULT;
    }
  }
  return Buffer.from(words.buffer).toString('base64');
}
