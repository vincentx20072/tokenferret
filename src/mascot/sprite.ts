/**
 * Token Ferret's animations for terminals: the frames in ./frames.ts, generated from the artwork in
 * assets/token-ferret by `npm run mascot`. Every frame shares one canvas, ground row and palette.
 * Transparent pixels are represented by dots.
 */
import { ANIMATIONS, PALETTE, SPRITE_GROUND, SPRITE_HEIGHT, SPRITE_WIDTH } from './frames.js';
export { PALETTE };

export const MASCOT_WIDTH = SPRITE_WIDTH;
export const MASCOT_HEIGHT = SPRITE_HEIGHT;
/** The row Token Ferret's paws stand on in every frame. */
export const MASCOT_GROUND = SPRITE_GROUND;

/**
 * - idle: resting, breathing and blinking (the default).
 * - searching: sniffing, walking and investigating, while TokenFerret reads and analyses transcripts.
 * - success: spots a token, picks it up, stows it in the satchel and celebrates; plays once, then idle.
 * - error: a confused head tilt under a floating question mark.
 */
export type MascotState = keyof typeof ANIMATIONS;
export const MASCOT_STATES: readonly MascotState[] = ['idle', 'searching', 'success', 'error'];

export interface MascotFrame {
  /** MASCOT_HEIGHT rows of MASCOT_WIDTH palette keys. */
  pixels: readonly string[];
  /** How long to show this frame when animating. */
  ms: number;
}

export interface MascotAnimation {
  frames: readonly MascotFrame[];
  /** False for a state that plays once and then hands over to `next`. */
  loop: boolean;
  next?: MascotState;
  /** Index of the frame to show when motion is reduced. */
  still: number;
}

const cache = new Map<MascotState, MascotAnimation>();

/** A state's frames in playback order, with how it loops and which frame stands still. */
export function mascotAnimation(state: MascotState): MascotAnimation {
  const cached = cache.get(state);
  if (cached) return cached;
  const a = ANIMATIONS[state];
  const frames = a.frames.map(({ ms, art }) => {
    const rows = art.replace(/^\r?\n/, '').split(/\r?\n/);
    return { ms, pixels: Array.from({ length: MASCOT_HEIGHT }, (_, y) => (rows[y] ?? '').padEnd(MASCOT_WIDTH, '.')) };
  });
  const animation: MascotAnimation = { frames, loop: a.loop, next: 'next' in a ? a.next : undefined, still: a.still };
  cache.set(state, animation);
  return animation;
}

/** All frames of a state in playback order. */
export function mascotFrames(state: MascotState): readonly MascotFrame[] {
  return mascotAnimation(state).frames;
}
