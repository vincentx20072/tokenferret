/**
 * Native indexed art and animation for Token Ferret. All poses use the same
 * ground row and palette. Transparent pixels are represented by dots.
 */
import { KEY_POSES } from './poses.js';
export { PALETTE } from './poses.js';

export const MASCOT_WIDTH = 80;
export const MASCOT_HEIGHT = 64;
const GROUND = 60;

export type MascotState = keyof typeof KEY_POSES;
export const MASCOT_STATES: readonly MascotState[] = ['idle', 'searching', 'processing', 'discovery', 'success', 'error'];

export interface MascotFrame {
  /** MASCOT_HEIGHT rows of MASCOT_WIDTH palette keys. */
  pixels: readonly string[];
  /** How long to show this frame when animating. */
  ms: number;
}

type Canvas = string[][];
type Point = readonly [x: number, y: number, pixel: string];
interface Motion {
  ms: number;
  tail?: number;
  lift?: number;
  lean?: number;
  blink?: boolean;
  effect?: number;
}

const timing: Record<MascotState, readonly Motion[]> = {
  idle: [
    { ms: 780 }, { ms: 320, lift: 1, tail: 1 }, { ms: 330, lift: 2, tail: 2 },
    { ms: 260, lift: 1, tail: 1 }, { ms: 105, blink: true }, { ms: 440, tail: -1 },
  ],
  searching: [
    { ms: 230, lift: 1 }, { ms: 145, lean: 1, tail: 1, effect: 1 },
    { ms: 170, lift: 1, lean: 1, tail: 2, effect: 2 }, { ms: 145, lift: 2, tail: 1, effect: 3 },
    { ms: 280, lift: 1, lean: -1, tail: -1 },
  ],
  processing: [
    { ms: 410 }, { ms: 220, lift: -1, effect: 1 }, { ms: 230, lift: -2, tail: 1, effect: 2 },
    { ms: 260, lift: -1, tail: 1, effect: 3 }, { ms: 340, tail: -1, effect: 4 },
  ],
  discovery: [
    { ms: 210 }, { ms: 145, lift: 1, tail: 1, effect: 1 }, { ms: 165, lift: 2, lean: -1, tail: 2, effect: 2 },
    { ms: 190, lift: 1, tail: 1, effect: 3 }, { ms: 390, effect: 4 },
  ],
  success: [
    { ms: 360 }, { ms: 165, lift: 1, tail: 1, effect: 1 }, { ms: 165, lift: 2, lean: -1, tail: 2, effect: 2 },
    { ms: 210, lift: 1, tail: 1, effect: 3 }, { ms: 400, tail: -1, effect: 4 },
  ],
  error: [
    { ms: 470 }, { ms: 220, lift: 1, lean: -1, tail: 1, effect: 1 },
    { ms: 310, lift: 1, lean: -3, tail: 2, effect: 2 }, { ms: 240, lean: -2, tail: 1, effect: 1 },
    { ms: 410, lean: 1, tail: -1 },
  ],
};

// These anchors follow the anatomy in each key pose.
const head: Record<MascotState, readonly [left: number, crown: number, neck: number]> = {
  idle: [47, 20, 41], searching: [53, 42, 59], processing: [37, 12, 35],
  discovery: [30, 5, 29], success: [27, 3, 30], error: [40, 11, 36],
};

const clamp = (n: number) => Math.max(0, Math.min(1, n));

/** Move pixels with nearest-neighbour sampling. The paws stay fixed as the torso and tail move. */
function deform(base: readonly string[], state: MascotState, motion: Motion): Canvas {
  const [left, crown, neck] = head[state];
  return base.map((row, y) => [...row].map((_, x) => {
    const headWeight = clamp((x - left + 4) / 9) * clamp((neck - y) / (neck - crown));
    const bodyWeight = clamp((x - 23) / 16) * clamp((GROUND - y - 2) / 19);
    const tailWeight = clamp((25 - x) / 16) * clamp((GROUND - y) / 11);
    const sx = x - Math.round((motion.lean ?? 0) * headWeight + (motion.tail ?? 0) * tailWeight);
    const lift = (motion.lift ?? 0) * (state === 'searching' ? clamp((x - 58) / 9) : bodyWeight);
    const sy = y + Math.round(lift + (motion.tail ?? 0) * tailWeight * 0.6);
    return base[sy]?.[sx] ?? '.';
  }));
}

function mark(canvas: Canvas, points: readonly Point[]): void {
  for (const [x, y, pixel] of points) canvas[y][x] = pixel;
}

function sparkle(canvas: Canvas, x: number, y: number, full: boolean): void {
  mark(canvas, [[x, y, 'H'], [x, y - 1, 'h'], [x, y + 1, 'h'], [x - 1, y, 'Y'], [x + 1, y, 'Y']]);
  if (full) mark(canvas, [[x, y - 2, 'Y'], [x, y + 2, 'y'], [x - 2, y, 'y'], [x + 2, y, 'Y']]);
}

function animateDetails(canvas: Canvas, state: MascotState, motion: Motion): void {
  const phase = motion.effect ?? 0;
  switch (state) {
    case 'idle':
      if (motion.blink) {
        mark(canvas, [
          [60, 28, 's'], [61, 28, 's'], [62, 28, 'd'], [63, 28, 'd'], [64, 28, 's'],
          [61, 29, 'd'], [62, 29, 'o'], [63, 29, 'k'], [64, 29, 'k'], [65, 29, 'd'],
          [62, 30, 'b'], [63, 30, 's'], [64, 30, 's'],
        ]);
      }
      break;
    case 'searching':
      if (phase) {
        const x = 73 + phase;
        mark(canvas, [[x, 55 - phase, 'C'], [x + 1, 54 - phase, 'c'], [x + 1, 58 - phase, 'c']]);
      }
      break;
    case 'processing':
      mark(canvas, [[67, 29 - phase, 'h'], [71 - phase, 24 - phase, 'Y']]);
      if (phase === 2 || phase === 3) mark(canvas, [[72, 30 - phase, 'y'], [62, 33, 'H']]);
      break;
    case 'discovery':
      sparkle(canvas, 68, 6 - (phase % 3), phase === 2);
      mark(canvas, [[56, 10 + phase, 'h'], [61, 14 - (phase % 2), 'y']]);
      break;
    case 'success':
      sparkle(canvas, 65 + (phase % 2), 5 - (phase % 3), phase === 0 || phase === 2);
      if (phase === 2 || phase === 3) mark(canvas, [[68, 9, 'h'], [60, 2, 'Y']]);
      break;
    case 'error': {
      const x = 64 - phase;
      const y = 5 - phase;
      mark(canvas, [
        [x, y, 'F'], [x + 1, y, 'F'], [x + 2, y, 'R'], [x - 1, y + 1, 'R'],
        [x + 2, y + 1, 'F'], [x + 2, y + 2, 'F'], [x + 1, y + 3, 'R'],
        [x, y + 4, 'F'], [x, y + 6, 'R'],
      ]);
      break;
    }
  }
}

const cache = new Map<MascotState, readonly MascotFrame[]>();

/** All frames in playback order. The first frame is also the reduced-motion pose. */
export function mascotFrames(state: MascotState): readonly MascotFrame[] {
  const cached = cache.get(state);
  if (cached) return cached;

  const art = KEY_POSES[state].trim().split(/\r?\n/);
  const base = Array.from({ length: MASCOT_HEIGHT }, (_, y) => (art[y] ?? '').padEnd(MASCOT_WIDTH, '.'));
  const frames = timing[state].map((motion) => {
    const canvas = deform(base, state, motion);
    animateDetails(canvas, state, motion);
    return { pixels: canvas.map((row) => row.join('')), ms: motion.ms };
  });
  cache.set(state, frames);
  return frames;
}
