/**
 * Token Ferret — TokenFerret's original pixel-art mascot: a meticulous little ferret in brass explorer
 * goggles and a rust-red neckerchief, carrying a satchel of glowing tokens. No token left unturned.
 *
 * Pure data and composition only (no I/O), so any renderer can use it: see render.ts for the terminal
 * and SVG renderers. A frame is a grid of palette keys; '.' is transparent.
 */

export const MASCOT_WIDTH = 40;
export const MASCOT_HEIGHT = 24;

/** Palette keys → colours. Chosen to read on both light and dark backgrounds. */
export const PALETTE: Readonly<Record<string, string>> = {
  o: '#2e1d12', // outline
  B: '#7b4a2b', // chocolate fur
  b: '#4a2c1a', // dark fur: mask, paws, tail tip
  C: '#f4e4c1', // cream fur
  c: '#dcc59b', // cream shadow
  P: '#f19bb0', // pink nose and inner ears
  K: '#1b1210', // eyes
  W: '#ffffff', // eye highlight
  G: '#d9ad4f', // brass
  g: '#8e6a23', // brass shadow
  L: '#8fd8e8', // goggle lens
  H: '#e8fbff', // lens glint
  R: '#c0472b', // neckerchief
  r: '#85301b', // neckerchief fold
  S: '#9a6532', // satchel leather
  s: '#5f3c18', // satchel leather, dark
  Y: '#ffd54a', // token gold
  y: '#d9a12a', // token gold, dark
  h: '#fff3a6', // token glow
};

export type MascotState = 'idle' | 'searching' | 'processing' | 'discovery' | 'success' | 'error';
export const MASCOT_STATES: readonly MascotState[] = ['idle', 'searching', 'processing', 'discovery', 'success', 'error'];

export interface MascotFrame {
  /** MASCOT_HEIGHT rows of MASCOT_WIDTH palette keys. */
  pixels: readonly string[];
  /** How long to show this frame when animating. */
  ms: number;
}

type Grid = string[];
interface Placed {
  g: Grid;
  x: number;
  y: number;
}

const grid = (s: string): Grid => s.trim().split('\n').map((r) => r.trim());

// ── Layers ────────────────────────────────────────────────────────────────────────────────────

const TAIL = grid(`
..ooooo...
.oBBBBBo..
oBBbooBBo.
obbo..oBBo
obo...oBBo
.o....oBBo
......oBBBo
......oBBBB
......oBBBB`);

const TAIL_FLICK = grid(`
...ooooo..
..oBBBBBo.
.oBBbooBBo
.obbo.oBBo
..obo.oBBo
...o..oBBo
......oBBBo
......oBBBB
......oBBBB`);

const BODY = grid(`
...ooooooooooooooooo......
..oBBBBBBBBBBBBBBBBBBo....
.oBBBBBBBBBBBBBBBBBBBCCo..
.oBBBBBBBBBBBBBBBBBBBCCCo.
.oBBBBBBBBBBBBBBBBBBBCCCo.
.oBBBBBBBBBBBBBBBBBBCCCCo.
.oBBBcccccccccccccBBCCCo..
..ooooooooooooooooooooo...`);

/** Inhale: the back rises by one pixel. */
const BODY_BREATH = grid(`
........oooooooo..........
...oooooBBBBBBBBooooo.....
..oBBBBBBBBBBBBBBBBBBo....
.oBBBBBBBBBBBBBBBBBBBCCo..
.oBBBBBBBBBBBBBBBBBBBCCCo.
.oBBBBBBBBBBBBBBBBBBBCCCo.
.oBBBBBBBBBBBBBBBBBBCCCCo.
.oBBBcccccccccccccBBCCCo..
..ooooooooooooooooooooo...`);

const LEGS = grid(`
.......obbo.obbo.......obbo.obbo
.......obbo.obbo.......obbo.obbo
.......oooo.oooo.......oooo.oooo`);

const LEGS_STEP = grid(`
.......obbo.obbo.......obbo.obbo
.......oooo.obbo.......obbo.oooo
............oooo.......oooo.....`);

const STRAP = grid(`
...s
..s.
.s..`);

const SATCHEL = grid(`
...ohho.
..oYYYYo
osssssso
oSSSGSSo
oSSSSSSo
osssssso`);

/** After a token goes in: brimming and glowing. */
const SATCHEL_FULL = grid(`
.h...h..
...ohho.
.hoYYYYo
osssssso
oSSSGSSo
oSSSSSSo
osssssso`);

const SCARF = grid(`
oRRRRRRRRRo
.orRRRRRRo.
..oRRrRRo..
...oRRRo...
....oro....`);

const SCARF_FLUTTER = grid(`
oRRRRRRRRRo
.orRRRRRRo.
..oRRrRRo..
...oRRRo...
...oro.....`);

/** Front-facing head; the goggles rest on the forehead. Eyes are 2×2 at (4,7) and (9,7). */
const HEAD = grid(`
....ooooooo....
.oooBBBBBBBooo.
oPCoBBBBBBBoCPo
oCCGGGGGGGGGCCo
oBGgLLgGgLLgGBo
oBGgLHgGgLHgGBo
oBBGggGBGggGBBo
obbbKWbCbKWbbbo
oCbbKKbCbKKbbCo
.oCCCCPPPCCCCo.
..oCCCoPoCCCo..
...ooCCoCCoo...
.....ooooo.....`);

/** Goggles pulled down over the eyes for close inspection. */
const HEAD_GOGGLES_DOWN = grid(`
....ooooooo....
.oooBBBBBBBooo.
oPCoBBBBBBBoCPo
oCCBBBBBBBBBCCo
oBBBBBBBBBBBBBo
oGGgggGGGgggGGo
oGgLLLgGgLLLgGo
obgLHLgCgLHLgbo
oCbgggbCbgggbCo
.oCCCCPPPCCCCo.
..oCCCoPoCCCo..
...ooCCoCCoo...
.....ooooo.....`);

const TOKEN = grid(`
.oo.
oYho
oYyo
.oo.`);

/** A token held up in both paws. */
const TOKEN_HELD = grid(`
..oooo..
.oYYhYo.
obYYYYbo
obyYYybo
..oooo..`);

const RAYS_A = grid(`
h......h
........
........
........
........
h......h`);

const RAYS_B = grid(`
...hh...
........
h......h
h......h
........
...hh...`);

const EXCLAIM = grid(`
ooo
oYo
oYo
oYo
ooo
oYo
ooo`);

const QUESTION = grid(`
.oooo.
oRRRRo
oRooRo
.ooRRo
.oRRo.
.oooo.
.oRRo.
.oooo.`);

const DOT = grid(`
ooo
oGo
ooo`);

const PUFF_A = grid(`
h...
....
..h.`);

const PUFF_B = grid(`
..h.
h...
....`);

// ── Eyes (patches applied to a head, relative to the head's top-left) ──────────────────────────

type Patch = [x: number, y: number, key: string][];

const eyes = (left: [string, string], right: [string, string] = left): Patch => [
  [4, 7, left[0][0]], [5, 7, left[0][1]], [4, 8, left[1][0]], [5, 8, left[1][1]],
  [9, 7, right[0][0]], [10, 7, right[0][1]], [9, 8, right[1][0]], [10, 8, right[1][1]],
];

const EYES = {
  open: eyes(['KW', 'KK']),
  blink: eyes(['bb', 'KK']),
  squint: eyes(['KK', 'bb']),
  lookLeft: eyes(['WK', 'Kb']),
  lookRight: eyes(['KW', 'bK']),
  sparkle: eyes(['KW', 'WK']),
  confused: eyes(['KW', 'KK'], ['bb', 'KK']),
  happy: [
    [3, 8, 'K'], [4, 7, 'K'], [5, 7, 'K'], [6, 8, 'K'], [4, 8, 'b'], [5, 8, 'b'],
    [8, 8, 'K'], [9, 7, 'K'], [10, 7, 'K'], [11, 8, 'K'], [9, 8, 'b'], [10, 8, 'b'],
  ] as Patch,
};

/** Lens glint moves across the lowered goggles while inspecting. */
const GLINT: Patch[] = [
  [[3, 7, 'H'], [4, 7, 'L'], [5, 7, 'L'], [9, 7, 'H'], [10, 7, 'L'], [11, 7, 'L']],
  [[3, 7, 'L'], [4, 7, 'H'], [5, 7, 'L'], [9, 7, 'L'], [10, 7, 'H'], [11, 7, 'L']],
  [[3, 7, 'L'], [4, 7, 'L'], [5, 7, 'H'], [9, 7, 'L'], [10, 7, 'L'], [11, 7, 'H']],
];

function patch(g: Grid, p: Patch): Grid {
  const rows = g.map((r) => [...r]);
  for (const [x, y, k] of p) if (rows[y]?.[x] !== undefined) rows[y][x] = k;
  return rows.map((r) => r.join(''));
}

/** Rotate a sprite by `rad` around its centre, nearest-neighbour (used for the confused head tilt). */
function rotate(g: Grid, rad: number): Grid {
  const h = g.length;
  const w = g[0].length;
  const cx = (w - 1) / 2;
  const cy = (h - 1) / 2;
  const cos = Math.cos(rad);
  const sin = Math.sin(rad);
  const out: string[] = [];
  for (let y = 0; y < h; y++) {
    let row = '';
    for (let x = 0; x < w; x++) {
      const sx = Math.round(cos * (x - cx) + sin * (y - cy) + cx);
      const sy = Math.round(-sin * (x - cx) + cos * (y - cy) + cy);
      row += g[sy]?.[sx] ?? '.';
    }
    out.push(row);
  }
  return out;
}

// ── Composition ──────────────────────────────────────────────────────────────────────────────

const at = (g: Grid, x: number, y: number): Placed => ({ g, x, y });

function compose(parts: (Placed | false | undefined)[]): string[] {
  const out = Array.from({ length: MASCOT_HEIGHT }, () => Array<string>(MASCOT_WIDTH).fill('.'));
  for (const p of parts) {
    if (!p) continue;
    p.g.forEach((row, dy) => {
      for (let dx = 0; dx < row.length; dx++) {
        const k = row[dx];
        const X = p.x + dx;
        const Y = p.y + dy;
        if (k !== '.' && Y >= 0 && Y < MASCOT_HEIGHT && X >= 0 && X < MASCOT_WIDTH) out[Y][X] = k;
      }
    });
  }
  return out.map((r) => r.join(''));
}

interface Pose {
  head?: Grid;
  headDx?: number;
  headDy?: number;
  eyes?: Patch;
  body?: 'rest' | 'breath';
  tail?: 'rest' | 'flick';
  legs?: 'rest' | 'step';
  scarf?: 'rest' | 'flutter';
  satchel?: 'rest' | 'full';
  extras?: Placed[];
}

/** Base positions: the ferret faces the viewer, body to the left, with room on the right for props. */
function pose(p: Pose = {}): string[] {
  const head = patch(p.head ?? HEAD, p.eyes ?? EYES.open);
  return compose([
    at(p.tail === 'flick' ? TAIL_FLICK : TAIL, 0, 4),
    p.body === 'breath' ? at(BODY_BREATH, 5, 10) : at(BODY, 5, 11),
    at(p.legs === 'step' ? LEGS_STEP : LEGS, 0, 19),
    at(STRAP, 17, 11),
    p.satchel === 'full' ? at(SATCHEL_FULL, 10, 11) : at(SATCHEL, 10, 12),
    at(p.scarf === 'flutter' ? SCARF_FLUTTER : SCARF, 21, 14),
    at(head, 20 + (p.headDx ?? 0), 2 + (p.headDy ?? 0)),
    ...(p.extras ?? []),
  ]);
}

const TILTED_HEAD = rotate(patch(HEAD, EYES.confused), 0.26);

const f = (pixels: string[], ms: number): MascotFrame => ({ pixels, ms });

function build(): Record<MascotState, MascotFrame[]> {
  return {
    // Gentle breathing, an occasional blink and tail flick.
    idle: [
      f(pose(), 600),
      f(pose({ body: 'breath', headDy: -1 }), 600),
      f(pose(), 600),
      f(pose({ body: 'breath', headDy: -1 }), 600),
      f(pose({ eyes: EYES.blink }), 140),
      f(pose(), 500),
      f(pose({ body: 'breath', headDy: -1, tail: 'flick' }), 450),
      f(pose({ tail: 'flick', scarf: 'flutter' }), 350),
    ],
    // Nose to the ground, sniffing; then a careful look around.
    searching: [
      f(pose({ headDx: 1, headDy: 5, legs: 'step', extras: [at(PUFF_A, 35, 19)] }), 220),
      f(pose({ headDx: 1, headDy: 5, extras: [at(PUFF_B, 35, 19)] }), 220),
      f(pose({ headDx: 1, headDy: 5, legs: 'step', extras: [at(PUFF_A, 35, 19)] }), 220),
      f(pose({ headDx: 1, headDy: 5, extras: [at(PUFF_B, 35, 19)] }), 220),
      f(pose({ eyes: EYES.lookLeft, scarf: 'flutter' }), 450),
      f(pose({ eyes: EYES.lookRight }), 450),
    ],
    // Goggles down, token held close, glint sweeping across the lenses.
    processing: GLINT.map((glint, i) =>
      f(
        pose({
          head: patch(HEAD_GOGGLES_DOWN, glint),
          eyes: [],
          extras: [at(TOKEN_HELD, 24, 13), ...[0, 1, 2].slice(0, i + 1).map((d) => at(DOT, 35 + d, 11 - d * 4))],
        }),
        320,
      ),
    ),
    // A glowing token on the ground: wide eyes and an exclamation mark.
    discovery: [
      f(pose({ eyes: EYES.sparkle, headDy: -1, body: 'breath', extras: [at(EXCLAIM, 36, 2), at(TOKEN, 35, 18), at(RAYS_A, 33, 17)] }), 260),
      f(pose({ eyes: EYES.sparkle, extras: [at(EXCLAIM, 36, 3), at(TOKEN, 35, 18), at(RAYS_B, 33, 17)] }), 260),
    ],
    // The token arcs into the satchel, which glows; a happy wag.
    success: [
      f(pose({ eyes: EYES.happy, extras: [at(TOKEN, 31, 6)] }), 180),
      f(pose({ eyes: EYES.happy, extras: [at(TOKEN, 22, 0)] }), 180),
      f(pose({ eyes: EYES.happy, extras: [at(TOKEN, 14, 3)] }), 180),
      f(pose({ eyes: EYES.happy, extras: [at(TOKEN, 12, 8)] }), 160),
      f(pose({ eyes: EYES.happy, satchel: 'full', tail: 'flick' }), 450),
      f(pose({ eyes: EYES.happy, satchel: 'full', body: 'breath', headDy: -1 }), 450),
    ],
    // A cute, confused head tilt.
    error: [
      f(pose({ eyes: EYES.confused }), 450),
      f(pose({ head: TILTED_HEAD, eyes: [], extras: [at(QUESTION, 34, 0)] }), 900),
      f(pose({ head: rotate(patch(HEAD, EYES.blink), 0.26), eyes: [], extras: [at(QUESTION, 34, 0)] }), 160),
      f(pose({ head: TILTED_HEAD, eyes: [], extras: [at(QUESTION, 34, 1)] }), 900),
    ],
  };
}

let cache: Record<MascotState, MascotFrame[]> | undefined;

/** All frames of a state, in order. The first frame is the still pose used when motion is reduced. */
export function mascotFrames(state: MascotState): readonly MascotFrame[] {
  cache ??= build();
  return cache[state];
}
