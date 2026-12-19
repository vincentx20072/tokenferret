// Cuts Token Ferret's frames out of the original sprite sheet at full resolution, for every prototype.
//   in:  prototypes/assets/source/ferret-sheet.png   (4 rows: idle, searching, success, error; 8 frames each, on magenta)
//   out: prototypes/assets/frames/<state>-<n>.png    one transparent PNG per frame, all the same size
//        prototypes/assets/strips/<state>.png        the frames of a state side by side (web and desktop use)
//        prototypes/assets/manifest.json             sizes, ground line, timings
//        prototypes/assets/contact-sheet.png         every frame on light and dark backgrounds, for checking
//
// The background is keyed out by "magenta strength", min(red, blue) - green: about 228 on the background
// and 0 or below for every colour the ferret uses. That gives a true soft alpha along the edges, and the
// magenta is unmixed from edge colours, so no pink fringe is left on light or dark backgrounds.
//
// Usage: node prototypes/shared/build-assets.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng, readPng } from '../../scripts/lib/png.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));
const assets = path.join(here, '..', 'assets');
const STATES = ['idle', 'searching', 'success', 'error'];
const PAD = 6; // transparent margin around the art in every frame

const sheet = readPng(path.join(assets, 'source', 'ferret-sheet.png'));
const { width: W, height: H, data } = sheet;

// --- Background colour and strength, from the border ------------------------------------------
const border = [];
for (let x = 0; x < W; x += 2) for (const y of [0, 1, H - 2, H - 1]) border.push((y * W + x) * 4);
for (let y = 0; y < H; y += 2) for (const x of [0, 1, W - 2, W - 1]) border.push((y * W + x) * 4);
const median = (vals) => vals.sort((a, b) => a - b)[vals.length >> 1];
const bg = [0, 1, 2].map((k) => median(border.map((i) => data[i + k])));
const strength = (r, g, b) => Math.min(r, b) - g;
const bgStrength = strength(...bg);

// --- Soft alpha and unmixed colour for every pixel ---------------------------------------------
const rgba = Buffer.alloc(W * H * 4);
for (let p = 0; p < W * H; p++) {
  const i = p * 4;
  const [r, g, b] = [data[i], data[i + 1], data[i + 2]];
  const s = strength(r, g, b);
  let a = 1 - Math.max(0, s) / bgStrength;
  if (a < 0.08) continue; // background
  if (a > 0.94) a = 1;
  const un = (c, k) => Math.max(0, Math.min(255, Math.round((c - (1 - a) * bg[k]) / a)));
  rgba[i] = un(r, 0);
  rgba[i + 1] = un(g, 1);
  rgba[i + 2] = un(b, 2);
  rgba[i + 3] = Math.round(a * 255);
}
const solid = (x, y) => rgba[(y * W + x) * 4 + 3] >= 128;

// --- Frames: bands of rows, then runs of columns, closing gaps much narrower than the widest ---
function runs(count) {
  let list = [];
  for (let i = 0; i < count.length; i++) {
    if (!count[i]) continue;
    if (list.length && list[list.length - 1][1] === i - 1) list[list.length - 1][1] = i;
    else list.push([i, i]);
  }
  // Specks (a few stray pixels) are dropped; marks such as "!!" and sniff lines join their frame.
  if (list.length > 2) {
    const gaps = list.slice(1).map((r, i) => r[0] - list[i][1] - 1);
    const widest = Math.max(...gaps);
    const closed = [list[0]];
    list.slice(1).forEach((r, i) => {
      if (gaps[i] < 0.4 * widest) closed[closed.length - 1] = [closed[closed.length - 1][0], r[1]];
      else closed.push(r);
    });
    list = closed;
  }
  const longest = Math.max(...list.map(([a, b]) => b - a + 1));
  return list.filter(([a, b]) => b - a + 1 >= 0.2 * longest);
}
const rowCount = Array.from({ length: H }, (_, y) => {
  let n = 0;
  for (let x = 0; x < W; x++) if (solid(x, y)) n++;
  return n;
});
const bands = runs(rowCount);
if (bands.length !== STATES.length) throw new Error(`expected ${STATES.length} rows of frames, found ${bands.length}`);

// Within each row, the big connected parts are ferrets; each small part (a "!!", a "??", sniff lines,
// a sparkle) joins the ferret whose box is nearest. Gaps alone are not enough: a sparkle can bridge two
// neighbouring frames.
function partsIn(y0, y1) {
  const seen = new Uint8Array(W * (y1 - y0 + 1));
  const parts = [];
  for (let y = y0; y <= y1; y++) {
    for (let x = 0; x < W; x++) {
      if (!solid(x, y) || seen[(y - y0) * W + x]) continue;
      const part = { x0: x, x1: x, y0: y, y1: y, area: 0 };
      const stack = [[x, y]];
      seen[(y - y0) * W + x] = 1;
      while (stack.length) {
        const [px, py] = stack.pop();
        part.area++;
        part.x0 = Math.min(part.x0, px);
        part.x1 = Math.max(part.x1, px);
        part.y0 = Math.min(part.y0, py);
        part.y1 = Math.max(part.y1, py);
        for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
          const [nx, ny] = [px + dx, py + dy];
          if (nx < 0 || nx >= W || ny < y0 || ny > y1 || seen[(ny - y0) * W + nx] || !solid(nx, ny)) continue;
          seen[(ny - y0) * W + nx] = 1;
          stack.push([nx, ny]);
        }
      }
      if (part.area >= 6) parts.push(part); // single stray specks are dropped
    }
  }
  return parts;
}
const gap = (a, b) => Math.max(0, a.x0 - b.x1, b.x0 - a.x1) + Math.max(0, a.y0 - b.y1, b.y0 - a.y1);
const frames = {};
bands.forEach(([y0, y1], n) => {
  const parts = partsIn(y0, y1);
  const largest = Math.max(...parts.map((p) => p.area));
  const bodies = parts.filter((p) => p.area >= 0.25 * largest).sort((a, b) => a.x0 - b.x0).map((p) => ({ ...p }));
  for (const p of parts) {
    if (p.area >= 0.25 * largest) continue;
    const body = bodies.reduce((best, b) => (gap(p, b) < gap(p, best) ? b : best), bodies[0]);
    if (gap(p, body) > 60) continue; // far from every ferret: noise
    body.x0 = Math.min(body.x0, p.x0);
    body.x1 = Math.max(body.x1, p.x1);
    body.y0 = Math.min(body.y0, p.y0);
    body.y1 = Math.max(body.y1, p.y1);
  }
  frames[STATES[n]] = bodies.map(({ x0, x1, y0: t, y1: b }) => ({ x0, x1, y0: t, y1: b }));
});

// --- Alignment --------------------------------------------------------------------------------
// Vertically, every frame keeps its place above its row's floor (the lowest foot in the row), so hops
// and crouches survive. Horizontally, frames are lined up on the body: the lower half's footprint.
const floorOf = Object.fromEntries(STATES.map((s) => [s, Math.max(...frames[s].map((f) => f.y1))]));
function footprint(f) {
  const pts = [];
  const top = Math.round(f.y0 + (f.y1 - f.y0) * 0.45);
  for (let y = top; y <= f.y1; y += 2) for (let x = f.x0; x <= f.x1; x += 2) if (solid(x, y)) pts.push([x - f.x0, y]);
  return pts;
}
function bestShift(ref, f) {
  const set = new Set(footprint(ref).map(([x, y]) => `${x},${y - ref.y1}`));
  const pts = footprint(f).map(([x, y]) => [x, y - f.y1]);
  let best = { dx: 0, hit: -1 };
  for (let dx = -80; dx <= 80; dx += 1) {
    let hit = 0;
    for (const [x, y] of pts) if (set.has(`${x + dx},${y}`)) hit++;
    if (hit > best.hit || (hit === best.hit && Math.abs(dx) < Math.abs(best.dx))) best = { dx, hit };
  }
  return best.dx;
}
const reference = frames.idle[0];
const placed = {};
for (const s of STATES) {
  const first = frames[s][0];
  const stateShift = s === 'idle' ? 0 : bestShift(reference, first);
  placed[s] = frames[s].map((f) => ({ f, dx: (f === first ? 0 : bestShift(first, f)) + stateShift, lift: floorOf[s] - f.y1 }));
}
let [minX, maxX, maxUp] = [Infinity, -Infinity, 0];
for (const s of STATES) for (const { f, dx, lift } of placed[s]) {
  minX = Math.min(minX, dx);
  maxX = Math.max(maxX, dx + f.x1 - f.x0);
  maxUp = Math.max(maxUp, f.y1 - f.y0 + lift);
}
const FW = maxX - minX + 1 + 2 * PAD;
const FH = maxUp + 1 + 2 * PAD;
const ground = FH - 1 - PAD;

// --- Write frames and strips ------------------------------------------------------------------
fs.mkdirSync(path.join(assets, 'frames'), { recursive: true });
fs.mkdirSync(path.join(assets, 'strips'), { recursive: true });
const framePixels = {};
for (const s of STATES) {
  framePixels[s] = placed[s].map(({ f, dx, lift }) => {
    const out = Buffer.alloc(FW * FH * 4);
    const ox = PAD + dx - minX;
    const oy = ground - lift - (f.y1 - f.y0);
    for (let y = f.y0; y <= f.y1; y++) {
      rgba.copy(out, ((oy + y - f.y0) * FW + ox) * 4, (y * W + f.x0) * 4, (y * W + f.x1 + 1) * 4);
    }
    return out;
  });
  framePixels[s].forEach((px, n) => fs.writeFileSync(path.join(assets, 'frames', `${s}-${n}.png`), encodePng(FW, FH, px)));
  const strip = Buffer.alloc(FW * FH * 4 * framePixels[s].length);
  framePixels[s].forEach((px, n) => {
    for (let y = 0; y < FH; y++) px.copy(strip, (y * FW * framePixels[s].length + n * FW) * 4, y * FW * 4, (y + 1) * FW * 4);
  });
  fs.writeFileSync(path.join(assets, 'strips', `${s}.png`), encodePng(FW * framePixels[s].length, FH, strip));
}

// --- Manifest ---------------------------------------------------------------------------------
// Timings per frame. Success plays once and holds its last frame; exit reuses the walk (searching)
// frames while the ferret moves away, then fades.
const manifest = {
  name: 'Token Ferret',
  tagline: 'No token left unturned.',
  source: 'source/ferret-sheet.png',
  frameWidth: FW,
  frameHeight: FH,
  groundY: ground,
  facing: 'right',
  states: {
    idle: { frames: framePixels.idle.length, ms: 240, loop: true },
    searching: { frames: framePixels.searching.length, ms: 120, loop: true },
    success: { frames: framePixels.success.length, ms: 150, lastMs: 900, loop: false, next: 'idle' },
    error: { frames: framePixels.error.length, ms: 220, loop: false, lastMs: 900, next: 'idle' },
    exit: { reuse: 'searching', ms: 100, motion: 'walk away, then fade' },
  },
};
fs.writeFileSync(path.join(assets, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');

// --- Contact sheet: every frame on light and dark, for checking the cut ------------------------
const cols = 8;
const CW = FW * cols;
const CH = FH * STATES.length * 2;
const cs = Buffer.alloc(CW * CH * 4);
STATES.forEach((s, row) => {
  for (const [half, base] of [[0, [236, 238, 244]], [1, [24, 26, 32]]]) {
    framePixels[s].forEach((px, n) => {
      for (let y = 0; y < FH; y++) for (let x = 0; x < FW; x++) {
        const o = (((row * 2 + half) * FH + y) * CW + n * FW + x) * 4;
        const i = (y * FW + x) * 4;
        const a = px[i + 3] / 255;
        for (let k = 0; k < 3; k++) cs[o + k] = Math.round(px[i + k] * a + base[k] * (1 - a));
        cs[o + 3] = 255;
        if (y === ground && x % 4 === 0) [cs[o], cs[o + 1], cs[o + 2]] = [120, 180, 255]; // ground guide
      }
    });
  }
});
fs.writeFileSync(path.join(assets, 'contact-sheet.png'), encodePng(CW, CH, cs));
console.log(`background rgb(${bg.join(',')}), strength ${bgStrength}`);
console.log(`frames ${FW}×${FH}, ground at y=${ground}; ${STATES.map((s) => `${s} ${framePixels[s].length}`).join(', ')}`);
