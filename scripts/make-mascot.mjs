// Builds everything derived from Token Ferret's sprite strips (assets/token-ferret/<state>.png and
// animations.json, made by scripts/extract-ferret.mjs):
//   src/mascot/frames.ts             indexed frames for terminals, 3:1 smaller (generated TypeScript)
//   assets/token-ferret/<state>.svg  one self-contained animated SVG per state (README)
// Output is deterministic, so CI can check the committed files are current.
//
// Usage: node scripts/make-mascot.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readPng } from './lib/png.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'assets', 'token-ferret');
const anim = JSON.parse(fs.readFileSync(path.join(dir, 'animations.json'), 'utf8'));
const { frameWidth: FW, frameHeight: FH, groundRow } = anim;
const states = Object.keys(anim.states);

const write = (file, text) => {
  fs.writeFileSync(path.join(root, file), text);
  console.error(`wrote ${file}`);
};

// ---------------------------------------------------------------------------------------------
// Terminal frames: each 3×3 block of the artwork becomes one pixel. A block is opaque when most of
// it is, and takes the colour of its most typical real pixel (the one nearest the block's mean),
// so outlines stay crisp and no blended colours are invented. Blocks are lined up so the ground
// row is the bottom of a block row.

const STEP = 3;
const KEYS = 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';
const COLOURS = 60;

const strips = Object.fromEntries(states.map((s) => [s, readPng(path.join(dir, anim.states[s].image))]));
let top = (groundRow + 1) % STEP;
const opaqueRow = (y) =>
  states.some((s) => {
    const im = strips[s];
    for (let x = 0; x < im.width; x++) if (im.data[(y * im.width + x) * 4 + 3]) return true;
    return false;
  });
for (let y = 0; y < top; y++) if (opaqueRow(y)) top -= STEP; // never cut art off the top
const W = Math.ceil(FW / STEP);
const H = Math.ceil((FH - top) / STEP);
// Transparent rows on top make the height a multiple of 8, so every terminal size (one, two or four
// pixels per cell, two rows per line) divides it evenly. Terminals trim them away again.
const PAD_TOP = Math.ceil(H / 8) * 8 - H;
const GROUND = PAD_TOP + (groundRow - top - (STEP - 1)) / STEP;
if (!Number.isInteger(GROUND)) throw new Error('ground row does not fall on a block edge');

/** One frame as an array of [r, g, b] or null (transparent), H rows of W. */
function shrink(im, frame) {
  const out = [];
  for (let by = 0; by < H; by++) {
    for (let bx = 0; bx < W; bx++) {
      const px = [];
      for (let dy = 0; dy < STEP; dy++) {
        for (let dx = 0; dx < STEP; dx++) {
          const x = bx * STEP + dx;
          const y = top + by * STEP + dy;
          if (x >= FW || y < 0 || y >= FH) continue;
          const i = (y * im.width + frame * FW + x) * 4;
          if (im.data[i + 3]) px.push([im.data[i], im.data[i + 1], im.data[i + 2]]);
        }
      }
      if (px.length * 2 < STEP * STEP) {
        out.push(null);
        continue;
      }
      const mean = [0, 1, 2].map((k) => px.reduce((s, p) => s + p[k], 0) / px.length);
      let best = px[0];
      let bestDistance = Infinity;
      for (const p of px) {
        const d = (p[0] - mean[0]) ** 2 + (p[1] - mean[1]) ** 2 + (p[2] - mean[2]) ** 2;
        if (d < bestDistance) [best, bestDistance] = [p, d];
      }
      out.push(best);
    }
  }
  return out;
}

const small = Object.fromEntries(
  states.map((s) => [s, Array.from({ length: anim.states[s].frames }, (_, i) => shrink(strips[s], i))]),
);

// Reduce to COLOURS colours: median cut, then a few rounds of k-means. Weighted by pixel count.
const counts = new Map();
for (const s of states) for (const f of small[s]) for (const p of f) if (p) counts.set(p.join(), (counts.get(p.join()) ?? 0) + 1);
const unique = [...counts].map(([k, n]) => ({ c: k.split(',').map(Number), n }));
const dist2 = (a, b) => 2 * (a[0] - b[0]) ** 2 + 4 * (a[1] - b[1]) ** 2 + 3 * (a[2] - b[2]) ** 2;

function medianCut(items, k) {
  let boxes = [items];
  while (boxes.length < k) {
    let pick = -1;
    let pickScore = 0;
    let pickChannel = 0;
    boxes.forEach((box, i) => {
      if (box.length < 2) return;
      for (let ch = 0; ch < 3; ch++) {
        const vals = box.map((it) => it.c[ch]);
        const range = Math.max(...vals) - Math.min(...vals);
        const score = range * Math.sqrt(box.reduce((s, it) => s + it.n, 0));
        if (score > pickScore) [pick, pickScore, pickChannel] = [i, score, ch];
      }
    });
    if (pick < 0) break;
    const box = boxes[pick].slice().sort((a, b) => a.c[pickChannel] - b.c[pickChannel] || a.c.join().localeCompare(b.c.join()));
    const total = box.reduce((s, it) => s + it.n, 0);
    let acc = 0;
    let cut = 1;
    for (; cut < box.length - 1; cut++) {
      acc += box[cut - 1].n;
      if (acc >= total / 2) break;
    }
    boxes = [...boxes.slice(0, pick), box.slice(0, cut), box.slice(cut), ...boxes.slice(pick + 1)];
  }
  return boxes.map((box) => {
    const n = box.reduce((s, it) => s + it.n, 0);
    return [0, 1, 2].map((ch) => box.reduce((s, it) => s + it.c[ch] * it.n, 0) / n);
  });
}

let palette = medianCut(unique, COLOURS);
for (let round = 0; round < 12; round++) {
  const sums = palette.map(() => [0, 0, 0, 0]);
  for (const it of unique) {
    let best = 0;
    for (let i = 1; i < palette.length; i++) if (dist2(it.c, palette[i]) < dist2(it.c, palette[best])) best = i;
    for (let ch = 0; ch < 3; ch++) sums[best][ch] += it.c[ch] * it.n;
    sums[best][3] += it.n;
  }
  palette = palette.map((p, i) => (sums[i][3] ? sums[i].slice(0, 3).map((v) => v / sums[i][3]) : p));
}
const hex = (c) => '#' + c.map((v) => Math.round(v).toString(16).padStart(2, '0')).join('');
// Dark to light, so the keys read in a stable order.
const lum = (c) => 0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2];
palette = [...new Map(palette.map((c) => [hex(c), c])).values()].sort((a, b) => lum(a) - lum(b) || hex(a).localeCompare(hex(b)));
const nearest = new Map();
const keyOf = (c) => {
  const id = c.join();
  if (!nearest.has(id)) {
    let best = 0;
    for (let i = 1; i < palette.length; i++) if (dist2(c, palette[i]) < dist2(c, palette[best])) best = i;
    nearest.set(id, KEYS[best]);
  }
  return nearest.get(id);
};

const rowsOf = (frame) => [
  ...Array(PAD_TOP).fill(''),
  ...Array.from({ length: H }, (_, y) =>
    frame
      .slice(y * W, (y + 1) * W)
      .map((p) => (p ? keyOf(p) : '.'))
      .join('')
      .replace(/\.+$/, ''),
  ),
];

const ts = [];
ts.push(
  '// Generated by scripts/make-mascot.mjs from assets/token-ferret (sprite strips and animations.json).',
  '// Do not edit: change the artwork or timings there, then run `npm run mascot`.',
  `// Token Ferret at one third of the artwork's size for terminals. Each character is a pixel; dots are`,
  '// transparent, and trailing transparent pixels are left off.',
  '',
  'export const PALETTE: Readonly<Record<string, string>> = {',
  ...palette.map((c, i) => `  ${/\d/.test(KEYS[i]) ? `'${KEYS[i]}'` : KEYS[i]}: '${hex(c)}',`),
  '};',
  '',
  `export const SPRITE_WIDTH = ${W};`,
  `export const SPRITE_HEIGHT = ${PAD_TOP + H};`,
  '/** The row the paws stand on in every frame. Props such as a coin may sit a little lower. */',
  `export const SPRITE_GROUND = ${GROUND};`,
  '',
  'export const ANIMATIONS = {',
);
for (const s of states) {
  const a = anim.states[s];
  ts.push(`  ${s}: {`, `    loop: ${a.loop},`);
  if (a.next) ts.push(`    next: '${a.next}',`);
  ts.push(`    still: ${a.still},`, '    frames: [');
  small[s].forEach((f, i) => ts.push(`      { ms: ${a.durations[i]}, art: \``, ...rowsOf(f), '` },'));
  ts.push('    ],', '  },');
}
ts.push('} as const;', '');
write('src/mascot/frames.ts', ts.join('\n'));

// ---------------------------------------------------------------------------------------------
// README SVGs: the real strip, embedded, shown one frame at a time with stepped CSS keyframes.
// Pixelated scaling, no external references (GitHub blocks them), and the still pose under
// prefers-reduced-motion. A state that plays once in the app loops here so the README shows it.

for (const s of states) {
  const a = anim.states[s];
  const strip = fs.readFileSync(path.join(dir, a.image)).toString('base64');
  const total = a.durations.reduce((t, ms) => t + ms, 0);
  const at = (i) => `translateX(-${i * FW}px)`;
  let t = 0;
  const keys = a.durations.map((ms, i) => {
    const pct = +((t / total) * 100).toFixed(3);
    t += ms;
    return `${pct}%{transform:${at(i)}}`;
  });
  keys.push(`100%{transform:${at(a.frames - 1)}}`);
  const title = `Token Ferret (${s})`;
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${FW * 2}" height="${FH * 2}" viewBox="0 0 ${FW} ${FH}" role="img" aria-label="${title}">` +
    `<title>${title}</title>` +
    `<style>image{image-rendering:crisp-edges;image-rendering:pixelated}` +
    `.strip{transform:${at(a.still)};animation:play ${total}ms step-end infinite}` +
    `@keyframes play{${keys.join('')}}` +
    `@media (prefers-reduced-motion:reduce){.strip{animation:none}}</style>` +
    `<g class="strip"><image width="${FW * a.frames}" height="${FH}" href="data:image/png;base64,${strip}"/></g>` +
    `</svg>\n`;
  write(`assets/token-ferret/${s}.svg`, svg);
}
