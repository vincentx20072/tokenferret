/**
 * Plays Token Ferret on an interactive terminal (stderr) while the CLI works, then erases it, so
 * reports and piped output are never affected. Off for non-TTY streams, `--plain`, NO_COLOR, CI,
 * TERM=dumb and TOKENFERRET_MASCOT=off. With TOKENFERRET_REDUCED_MOTION=1 it shows still poses only.
 */
import { MASCOT_HEIGHT, MASCOT_STATES, MASCOT_WIDTH, mascotAnimation, mascotFrames } from './sprite.js';
import { emptyRows, renderMascotAnsi } from './render.js';
const truthy = (v) => !!v && !/^(0|false|no|off)$/i.test(v);
/** Decide whether and how to draw the mascot on `stream`. `colour` is false under --plain/--no-color. */
export function mascotEnv(stream, colour, env = process.env) {
    const setting = env.TOKENFERRET_MASCOT;
    const enabled = colour && !!stream.isTTY && (stream.columns ?? 80) >= 22 && (stream.rows ?? 24) >= 10 &&
        !env.NO_COLOR && !truthy(env.CI) && env.TERM !== 'dumb' && !(setting !== undefined && !truthy(setting));
    const truecolor = /truecolor|24bit/i.test(env.COLORTERM ?? '') || !!env.WT_SESSION || /^(iTerm\.app|vscode|WezTerm|ghostty)$/.test(env.TERM_PROGRAM ?? '');
    return { enabled, reducedMotion: truthy(env.TOKENFERRET_REDUCED_MOTION) || truthy(env.REDUCED_MOTION), depth: truecolor ? 'truecolor' : '256' };
}
// Compute a shared trim only when drawing for a terminal. Piped commands skip the artwork.
let trim;
function terminalOptions(stream, depth, indent) {
    trim ??= emptyRows(MASCOT_STATES.flatMap((s) => mascotFrames(s)));
    const columns = stream?.columns ?? 80;
    const rows = stream?.rows ?? 24;
    for (const step of [1, 2]) {
        const lineHeight = step * 2;
        const height = MASCOT_HEIGHT / lineHeight - Math.floor(trim.top / lineHeight) - Math.floor(trim.bottom / lineHeight);
        // Leave room for the caption and input line, and one column to avoid wrapping.
        if (MASCOT_WIDTH / step + indent < columns && height + 2 < rows)
            return { depth, indent, trim, pixelStep: step };
    }
    return { depth, indent, trim, pixelStep: 4 };
}
/** The lines of one pose, for printing once (help, errors, `tokenferret mascot`). Defaults to the state's still pose. */
export function mascotStill(state, depth, frame, indent = 1, stream) {
    const { frames, still } = mascotAnimation(state);
    return renderMascotAnsi(frames[Math.min(frame ?? still, frames.length - 1)], terminalOptions(stream, depth, indent));
}
/** Total playing time of one pass through a state's frames. */
export function mascotDuration(state) {
    return mascotFrames(state).reduce((ms, f) => ms + f.ms, 0);
}
/** Readable when block glyphs or terminal colours are unavailable. */
export const mascotText = {
    idle: '~-(____)o.o    Resting',
    searching: '~-(____)._o ,, Sniffing out tokens',
    success: '~-(____)^.^ *  Found a token, into the satchel',
    error: '~-(____)o.O ?  Puzzled',
};
let cursorHidden = false;
function restoreCursorOnExit(stream) {
    if (cursorHidden)
        return;
    cursorHidden = true;
    process.once('exit', () => stream.write('\x1b[?25h'));
}
export class MascotPlayer {
    stream;
    env;
    showAfterMs;
    state = 'idle';
    frame = 0;
    timer;
    delay;
    drawnLines = 0;
    caption = '';
    running = false;
    /** Set by finish(): a play-once state then holds its last frame instead of handing over. */
    closing = false;
    constructor(stream, env, 
    /** Only appear if the work is still going after this long, so fast commands never flicker. */
    showAfterMs = 350) {
        this.stream = stream;
        this.env = env;
        this.showAfterMs = showAfterMs;
    }
    /** False when the environment rules the mascot out (not a TTY, --plain, CI, …). */
    get enabled() {
        return this.env.enabled;
    }
    get visible() {
        return this.drawnLines > 0;
    }
    start(state) {
        if (!this.env.enabled || this.running)
            return this;
        this.running = true;
        this.state = state;
        this.frame = 0;
        this.delay = setTimeout(() => this.tick(), this.showAfterMs);
        this.delay.unref();
        return this;
    }
    /** Switch state; drawn immediately (useful before synchronous work, which blocks the timer). */
    set(state) {
        if (!this.running || state === this.state)
            return;
        this.state = state;
        this.frame = 0;
        if (this.visible)
            this.tick();
    }
    /** A line of text under the mascot, such as progress. */
    setCaption(text) {
        this.caption = text;
        if (this.visible && this.env.reducedMotion)
            this.draw();
    }
    /**
     * Optionally show a closing state (only if already visible), then erase everything. A state that
     * plays once, such as success, is shown to its end; a looping one for `holdMs`.
     */
    async finish(closing, holdMs = 700) {
        if (closing && this.visible && !this.env.reducedMotion) {
            this.closing = true;
            this.set(closing);
            const ms = mascotAnimation(closing).loop ? holdMs : mascotDuration(closing);
            await new Promise((r) => setTimeout(r, ms));
        }
        this.stop();
    }
    stop() {
        clearTimeout(this.delay);
        clearTimeout(this.timer);
        this.running = false;
        this.closing = false;
        if (!this.visible)
            return;
        const n = this.drawnLines;
        let out = `\x1b[${n}A`;
        for (let i = 0; i < n; i++)
            out += '\r\x1b[2K\n';
        out += `\x1b[${n}A\x1b[?25h`;
        this.stream.write(out);
        this.drawnLines = 0;
    }
    tick() {
        if (!this.running)
            return;
        clearTimeout(this.timer);
        this.draw();
        if (this.env.reducedMotion)
            return; // a still pose per state; set() redraws
        const { frames, loop, next } = mascotAnimation(this.state);
        const ms = frames[this.frame % frames.length].ms;
        this.frame++;
        this.timer = setTimeout(() => {
            // A state that plays once hands over to its next state (success → idle) after its last frame,
            // or holds that frame while the player is closing.
            if (!loop && this.frame >= frames.length) {
                if (!next || this.closing)
                    return;
                this.state = next;
                this.frame = 0;
            }
            this.tick();
        }, ms);
        this.timer.unref();
    }
    draw() {
        const { frames, still } = mascotAnimation(this.state);
        const i = this.env.reducedMotion ? still : this.frame % frames.length;
        const lines = [
            ...renderMascotAnsi(frames[i], terminalOptions(this.stream, this.env.depth, 1)),
            ' ' + this.caption,
        ];
        // One write per frame, inside a synchronized update (terminals without it ignore the markers).
        // Each line is overwritten in place and only its leftover tail cleared, so no line is ever
        // blank between frames.
        let out = '\x1b[?2026h';
        if (this.drawnLines === 0) {
            restoreCursorOnExit(this.stream);
            out += '\x1b[?25l';
        }
        else {
            out += `\x1b[${this.drawnLines}A`;
        }
        for (const l of lines)
            out += `\r${l}\x1b[K\n`;
        out += '\x1b[?2026l';
        this.stream.write(out);
        this.drawnLines = lines.length;
    }
}
