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
export const MASCOT_STATES = ['idle', 'searching', 'success', 'error'];
const cache = new Map();
/** A state's frames in playback order, with how it loops and which frame stands still. */
export function mascotAnimation(state) {
    const cached = cache.get(state);
    if (cached)
        return cached;
    const a = ANIMATIONS[state];
    const frames = a.frames.map(({ ms, art }) => {
        const rows = art.replace(/^\r?\n/, '').split(/\r?\n/);
        return { ms, pixels: Array.from({ length: MASCOT_HEIGHT }, (_, y) => (rows[y] ?? '').padEnd(MASCOT_WIDTH, '.')) };
    });
    const animation = { frames, loop: a.loop, next: 'next' in a ? a.next : undefined, still: a.still };
    cache.set(state, animation);
    return animation;
}
/** All frames of a state in playback order. */
export function mascotFrames(state) {
    return mascotAnimation(state).frames;
}
