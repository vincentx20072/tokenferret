// Cuts Token Ferret's animation frames out of the approved reference sheet:
//   assets/token-ferret/reference.png   (input: the artwork, on its dark background, with labels)
//   assets/token-ferret/<state>.png     (output: one transparent horizontal strip per state)
//   assets/token-ferret/animations.json (output: frame size, frame counts and timings)
//
// The sheet's pixels are copied 1:1: no scaling, smoothing or recolouring. The background is
// removed by flooding outward-connected pixels that match the sheet's background gradient (the
// ferret has a dark outline, so the flood stops at it). Labels, frame numbers and divider lines lie
// outside the art rows and are never copied. Frames are found as connected pieces of art rather
// than from the sheet's labels, then aligned: feet on one ground row, and bodies lined up across
// frames so the ferret doesn't slide. Deterministic: run it again to get the same bytes.
//
// Usage: node scripts/extract-ferret.mjs
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { encodePng, readPng } from './lib/png.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = path.join(root, 'assets', 'token-ferret');

// Where each state's art row sits on the sheet: below the row's divider, above its frame numbers,
// and clear of the labels on the left (and of the notes box in the last row).
const ROWS = {
  idle: { top: 165, bottom: 306, left: 298, right: 1774 },
  searching: { top: 337, bottom: 476, left: 296, right: 1774 },
  success: { top: 508, bottom: 653, left: 270, right: 1774 },
  error: { top: 691, bottom: 846, left: 250, right: 950 },
};

// Playback. Idle is slow breathing with a blink (frames 3 and 4 have the eyes closed, so they are the
// shortest), searching a brisk sniff-and-walk, success plays once (spot the token, pick it up, stow
// it, celebrate) and holds its last frame before returning to idle, error is a slow puzzled tilt.
// `still` is the pose shown when motion is reduced. The number of durations must match the frames
// found on the sheet. The sheet labels idle as 6 frames, but it shows 5 (numbered 1, 2, 3, 4, 6).
const PLAYBACK = {
  idle: { loop: true, still: 1, ms: [1400, 1200, 900, 900, 1500] },
  searching: { loop: true, still: 3, ms: [150, 130, 150, 180, 150, 180, 140, 170] },
  success: { loop: false, next: 'idle', still: 7, ms: [180, 120, 130, 140, 140, 140, 160, 500] },
  error: { loop: true, still: 1, ms: [500, 600, 550, 450] },
};

const BACKGROUND_TOLERANCE = 20; // RGB distance from the local background that still counts as background
const MIN_BODY = 2500; // pixels: anything this big is a ferret; smaller pieces are props and effects
const MIN_PIECE = 6; // pixels: smaller detached specks are noise
const MAX_REACH = 40; // pixels: pieces farther than this from every ferret are left out (faint ghosts on the sheet)
const PAD = 2; // transparent margin around the union of all frames

const sheet = readPng(path.join(dir, 'reference.png'));
const { width: W, data } = sheet;

/** Smooth estimate of the background colour at every pixel, from the dark purple pixels of each 24px cell. */
function backgroundModel() {
  const C = 24;
  const gw = Math.ceil(W / C);
  const gh = Math.ceil(sheet.height / C);
  let grid = new Array(gw * gh).fill(null);
  const median = (a) => a.sort((p, q) => p - q)[a.length >> 1];
  for (let gy = 0; gy < gh; gy++) {
    for (let gx = 0; gx < gw; gx++) {
      const rs = [];
      const gs = [];
      const bs = [];
      for (let y = gy * C; y < Math.min(sheet.height, gy * C + C); y++) {
        for (let x = gx * C; x < Math.min(W, gx * C + C); x++) {
          const i = (y * W + x) * 4;
          const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
          if (lum >= 12 && lum <= 62 && data[i + 2] >= data[i + 1] && data[i + 2] + 10 >= data[i]) {
            rs.push(data[i]);
            gs.push(data[i + 1]);
            bs.push(data[i + 2]);
          }
        }
      }
      if (rs.length > C * C * 0.15) grid[gy * gw + gx] = [median(rs), median(gs), median(bs)];
    }
  }
  // Cells covered by art borrow the average of their neighbours, spreading inward until all are set.
  while (grid.includes(null)) {
    const next = grid.slice();
    for (let gy = 0; gy < gh; gy++) {
      for (let gx = 0; gx < gw; gx++) {
        if (grid[gy * gw + gx]) continue;
        const near = [[1, 0], [-1, 0], [0, 1], [0, -1]]
          .filter(([dx, dy]) => gx + dx >= 0 && gx + dx < gw && gy + dy >= 0 && gy + dy < gh)
          .map(([dx, dy]) => grid[(gy + dy) * gw + gx + dx])
          .filter(Boolean);
        if (near.length) next[gy * gw + gx] = [0, 1, 2].map((k) => near.reduce((s, v) => s + v[k], 0) / near.length);
      }
    }
    grid = next;
  }
  return (x, y) => {
    const fx = Math.max(0, Math.min(gw - 1.001, x / C - 0.5));
    const fy = Math.max(0, Math.min(gh - 1.001, y / C - 0.5));
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const tx = fx - x0;
    const ty = fy - y0;
    const g = (a, b, k) => grid[b * gw + a][k];
    return [0, 1, 2].map(
      (k) => (g(x0, y0, k) * (1 - tx) + g(x0 + 1, y0, k) * tx) * (1 - ty) + (g(x0, y0 + 1, k) * (1 - tx) + g(x0 + 1, y0 + 1, k) * tx) * ty,
    );
  };
}

const background = backgroundModel();
/**
 * Coloured light spilling onto the background (the glow around coins, sparkles and the ferret's rim):
 * the background colour pushed towards orange, with red rising, green following at roughly half the
 * rate and blue not rising. Fur, scarf and satchel are too bright or too blue to match, and the art's
 * dark outlines are too dark, so a flood from the background stops at the ferret.
 */
const isGlow = (x, y) => {
  const i = (y * W + x) * 4;
  const [r, g, b] = background(x, y);
  const dr = data[i] - r;
  const dg = data[i + 1] - g;
  const db = data[i + 2] - b;
  const lum = 0.299 * data[i] + 0.587 * data[i + 1] + 0.114 * data[i + 2];
  return dr >= 4 && db <= 6 && dg >= 0.2 * dr && dg <= 0.8 * dr && lum <= 120;
};
const backgroundDistance = (x, y) => {
  const i = (y * W + x) * 4;
  const [r, g, b] = background(x, y);
  return Math.hypot(data[i] - r, data[i + 1] - g, data[i + 2] - b);
};

const NEIGHBOURS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]];

/** Connected pieces (8-neighbour) of the cells where `on(k)` holds, as arrays of indices into a w×h box. */
function pieces(w, h, on) {
  const seen = new Uint8Array(w * h);
  const out = [];
  for (let k = 0; k < w * h; k++) {
    if (seen[k] || !on(k)) continue;
    const piece = [k];
    seen[k] = 1;
    for (let n = 0; n < piece.length; n++) {
      const x = piece[n] % w;
      const y = Math.floor(piece[n] / w);
      for (const [dx, dy] of NEIGHBOURS) {
        const nx = x + dx;
        const ny = y + dy;
        const nk = ny * w + nx;
        if (nx >= 0 && nx < w && ny >= 0 && ny < h && !seen[nk] && on(nk)) {
          seen[nk] = 1;
          piece.push(nk);
        }
      }
    }
    out.push(piece);
  }
  return out;
}

/** The frames of one art row: each a ferret body plus the props and effects nearest to it. */
function framesInRow({ top, bottom, left, right }) {
  const w = right - left;
  const h = bottom - top;
  const isBackground = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) isBackground[y * w + x] = backgroundDistance(left + x, top + y) < BACKGROUND_TOLERANCE ? 1 : 0;

  // Background is whatever background-coloured region touches the edge of the row.
  const art = new Uint8Array(w * h).fill(1);
  const queue = [];
  let passable = (k) => isBackground[k] === 1;
  const open = (x, y) => {
    const k = y * w + x;
    if (art[k] && passable(k)) {
      art[k] = 0;
      queue.push(k);
    }
  };
  const flood = () => {
    while (queue.length) {
      const k = queue.pop();
      const x = k % w;
      const y = Math.floor(k / w);
      if (x > 0) open(x - 1, y);
      if (x < w - 1) open(x + 1, y);
      if (y > 0) open(x, y - 1);
      if (y < h - 1) open(x, y + 1);
    }
  };
  for (let x = 0; x < w; x++) (open(x, 0), open(x, h - 1));
  for (let y = 0; y < h; y++) (open(0, y), open(w - 1, y));
  flood();

  // Then peel off glow that touches the background, working inward until the outlines stop it.
  passable = (k) => isGlow(left + (k % w), top + Math.floor(k / w));
  for (let k = 0; k < w * h; k++) if (!art[k]) queue.push(k);
  flood();

  // Enclosed pockets of plain background (such as inside a curled tail) are see-through too.
  for (const pocket of pieces(w, h, (k) => art[k] && isBackground[k])) {
    let sum = 0;
    for (const k of pocket) sum += backgroundDistance(left + (k % w), top + Math.floor(k / w));
    if (pocket.length >= 12 && sum / pocket.length < 12) for (const k of pocket) art[k] = 0;
  }

  const all = pieces(w, h, (k) => art[k]).filter((p) => p.length >= MIN_PIECE);
  const centreX = (p) => p.reduce((s, k) => s + (k % w), 0) / p.length;
  const bodies = all.filter((p) => p.length >= MIN_BODY).sort((a, b) => centreX(a) - centreX(b));

  // Breadth-first Voronoi split of the row: for every pixel, the nearest seed's body and the distance to it.
  const nearest = (seeds) => {
    const owner = new Int16Array(w * h).fill(-1);
    const reach = new Uint16Array(w * h);
    const frontier = [];
    seeds.forEach((p, i) => p.forEach((k) => ((owner[k] = i), frontier.push(k))));
    for (let n = 0; n < frontier.length; n++) {
      const k = frontier[n];
      const x = k % w;
      const y = Math.floor(k / w);
      for (const [dx, dy] of NEIGHBOURS.slice(0, 4)) {
        const nx = x + dx;
        const ny = y + dy;
        const nk = ny * w + nx;
        if (nx >= 0 && nx < w && ny >= 0 && ny < h && owner[nk] < 0) {
          owner[nk] = owner[k];
          reach[nk] = reach[k] + 1;
          frontier.push(nk);
        }
      }
    }
    return { owner, reach };
  };
  const vote = (piece, owner) => {
    const votes = new Map();
    for (const k of piece) votes.set(owner[k], (votes.get(owner[k]) ?? 0) + 1);
    return [...votes].sort((a, b) => b[1] - a[1])[0][0];
  };
  // Effects (sniff marks, sparkles, question marks, coins) come off the front of a ferret, and every
  // ferret faces right, so a piece goes to the ferret whose front half is nearest, not to the next
  // ferret's tail. Pieces much closer to another body than to any front (fur specks) stay with it.
  const whole = nearest(bodies);
  const fronts = nearest(bodies.map((p) => {
    const mid = centreX(p);
    return p.filter((k) => k % w >= mid);
  }));
  const frames = bodies.map((body) => ({ body, pieces: [body] }));
  for (const p of all) {
    if (p.length >= MIN_BODY) continue;
    const gap = p.reduce((m, k) => Math.min(m, whole.reach[k]), Infinity);
    const frontGap = p.reduce((m, k) => Math.min(m, fronts.reach[k]), Infinity);
    if (gap > MAX_REACH) continue;
    frames[gap <= 2 || frontGap > gap + 20 ? vote(p, whole.owner) : vote(p, fronts.owner)].pieces.push(p);
  }

  return frames.map(({ body, pieces: parts }) => {
    // Sheet coordinates, plus a local x origin at the body's centre so frames can be compared.
    const points = parts.flat().map((k) => [left + (k % w), top + Math.floor(k / w)]);
    const origin = Math.round(left + centreX(body));
    const bodyPoints = body.map((k) => [left + (k % w) - origin, top + Math.floor(k / w)]);
    return { points, origin, bodyPoints, ground: bodyPoints.reduce((m, [, y]) => Math.max(m, y), 0) };
  });
}

/** Lower body (legs, satchel, tail base) relative to the ground, for lining frames up. */
function footprint(frame, depth = 48) {
  const set = new Set();
  for (const [x, y] of frame.bodyPoints) if (frame.ground - y < depth) set.add(`${x},${frame.ground - y}`);
  return set;
}

/** The horizontal shift (in local coordinates) that best overlaps `frame`'s lower body with `ref`'s. */
function alignX(ref, frame) {
  const a = footprint(ref);
  const b = [...footprint(frame)].map((s) => s.split(',').map(Number));
  let best = { dx: 0, score: -1 };
  for (let dx = -60; dx <= 60; dx++) {
    let hit = 0;
    for (const [x, y] of b) if (a.has(`${x + dx},${y}`)) hit++;
    const score = hit / (a.size + b.length - hit);
    if (score > best.score) best = { dx, score };
  }
  return best.dx;
}

// Find the frames, then express every pixel in one shared coordinate system.
const states = Object.keys(ROWS);
const found = Object.fromEntries(states.map((s) => [s, framesInRow(ROWS[s])]));
for (const s of states) {
  if (found[s].length !== PLAYBACK[s].ms.length) {
    throw new Error(`${s}: found ${found[s].length} frames on the sheet but ${PLAYBACK[s].ms.length} durations are configured`);
  }
}
const reference = found.idle[0];
for (const s of states) {
  const first = found[s][0];
  const stateShift = first === reference ? 0 : alignX(reference, first);
  for (const f of found[s]) {
    f.dx = (f === first ? 0 : alignX(first, f)) + stateShift;
    f.place = f.points.map(([x, y]) => [x - f.origin + f.dx, y - f.ground]); // y: 0 at the ground, negative upwards
  }
}
let [minX, maxX, minY, maxY] = [Infinity, -Infinity, Infinity, -Infinity];
for (const s of states) {
  for (const f of found[s]) {
    for (const [x, y] of f.place) {
      minX = Math.min(minX, x);
      maxX = Math.max(maxX, x);
      minY = Math.min(minY, y);
      maxY = Math.max(maxY, y);
    }
  }
}
const frameWidth = maxX - minX + 1 + 2 * PAD;
const frameHeight = maxY - minY + 1 + 2 * PAD;
const groundRow = PAD - minY; // canvas row of the lowest body pixel, the same in every frame

const animations = {
  name: 'Token Ferret',
  tagline: 'No token left unturned.',
  source: 'reference.png',
  frameWidth,
  frameHeight,
  groundRow,
  states: {},
};

for (const s of states) {
  const frames = found[s];
  const stripWidth = frameWidth * frames.length;
  const strip = Buffer.alloc(stripWidth * frameHeight * 4); // transparent
  frames.forEach((f, i) => {
    for (let n = 0; n < f.points.length; n++) {
      const [sx, sy] = f.points[n];
      const [px, py] = f.place[n];
      const x = i * frameWidth + px - minX + PAD;
      const y = py - minY + PAD;
      const from = (sy * W + sx) * 4;
      const to = (y * stripWidth + x) * 4;
      strip[to] = data[from];
      strip[to + 1] = data[from + 1];
      strip[to + 2] = data[from + 2];
      strip[to + 3] = 255;
    }
  });
  fs.writeFileSync(path.join(dir, `${s}.png`), encodePng(stripWidth, frameHeight, strip));
  const { loop, next, still, ms } = PLAYBACK[s];
  animations.states[s] = { image: `${s}.png`, frames: frames.length, loop, ...(next ? { next } : {}), still, durations: ms };
  console.error(`wrote assets/token-ferret/${s}.png  ${frames.length} frames of ${frameWidth}×${frameHeight}`);
}
fs.writeFileSync(path.join(dir, 'animations.json'), JSON.stringify(animations, null, 2) + '\n');
console.error('wrote assets/token-ferret/animations.json');
