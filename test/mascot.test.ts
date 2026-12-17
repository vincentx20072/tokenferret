/**
 * Token Ferret mascot: sprite data, terminal and SVG renderers, environment detection, the
 * animated player, and the CLI entry points that show it. No real terminal is needed: streams are
 * fakes that record what would have been written.
 */
import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, vi, beforeEach, afterEach, beforeAll, afterAll } from 'vitest';
import { MASCOT_GROUND, MASCOT_HEIGHT, MASCOT_WIDTH, MASCOT_STATES, PALETTE, mascotAnimation, mascotFrames, type MascotState } from '../src/mascot/sprite.js';
import { emptyRows, renderMascotAnsi, renderMascotSvg, type ColorDepth } from '../src/mascot/render.js';
import { MascotPlayer, mascotDuration, mascotEnv, mascotStill, type MascotEnv } from '../src/mascot/player.js';
import { readPng } from '../scripts/lib/png.mjs';
import { writeSession, cleanupSession, type TestSession } from './fixtures.js';
import { isolated, removeIsolated, runCli, scriptedLines, type Isolated, type Step } from './harness.js';

// ── Helpers ──────────────────────────────────────────────────────────────────────────────────

const ESC = '\x1b[';

/** A stream that claims (or not) to be a terminal. */
const fakeStream = (isTTY: boolean): NodeJS.WriteStream => ({ isTTY }) as unknown as NodeJS.WriteStream;

/** A TTY stream that records every write. */
function recordingTty() {
  const chunks: string[] = [];
  const stream = { isTTY: true, write: (s: string) => (chunks.push(s), true) } as unknown as NodeJS.WriteStream;
  return { chunks, stream };
}

const PLAYER_ENV: MascotEnv = { enabled: true, reducedMotion: false, depth: 'truecolor' };

interface Cell {
  /** Colour of the upper and lower pixel of a terminal cell, lowercase hex, or null when transparent. */
  top: string | null;
  bottom: string | null;
}

/**
 * Decode one line from renderMascotAnsi (truecolor only) back into pixel colours. Understands the
 * SGR codes the renderer emits, the half-block glyphs and plain spaces. Throws on anything else, so
 * an unexpected escape sequence fails the test instead of being silently skipped.
 */
function decodeAnsiLine(line: string): Cell[] {
  const cells: Cell[] = [];
  let fg: string | null = null;
  let bg: string | null = null;
  const sgr = /\x1b\[([0-9;]*)m/y;
  let i = 0;
  while (i < line.length) {
    if (line[i] === '\x1b') {
      sgr.lastIndex = i;
      const m = sgr.exec(line);
      if (!m) throw new Error(`unsupported escape sequence at column ${cells.length}: ${JSON.stringify(line.slice(i, i + 12))}`);
      const p = m[1] === '' ? ['0'] : m[1].split(';');
      if (p[0] === '0' && p.length === 1) {
        fg = null;
        bg = null;
      } else if (p[0] === '39' && p.length === 1) {
        fg = null;
      } else if (p[0] === '49' && p.length === 1) {
        bg = null;
      } else if ((p[0] === '38' || p[0] === '48') && p[1] === '2' && p.length === 5) {
        const hex = '#' + p.slice(2).map((n) => Number(n).toString(16).padStart(2, '0')).join('');
        if (p[0] === '38') fg = hex;
        else bg = hex;
      } else {
        throw new Error(`unsupported SGR parameters: ${m[1]}`);
      }
      i += m[0].length;
      continue;
    }
    const ch = line[i++];
    if (ch === '▀') cells.push({ top: fg, bottom: bg });
    else if (ch === '▄') cells.push({ top: bg, bottom: fg });
    else if (ch === ' ') cells.push({ top: null, bottom: null });
    else throw new Error(`unexpected character ${JSON.stringify(ch)} in rendered line`);
  }
  return cells;
}

const hexOf = (key: string): string | null => (key === '.' ? null : PALETTE[key].toLowerCase());

// ── 1. Sprite data ───────────────────────────────────────────────────────────────────────────

describe('mascot sprite data', () => {
  it('uses four to eight frames per state on a native canvas of at least 64×48', () => {
    expect(MASCOT_WIDTH).toBeGreaterThanOrEqual(64);
    expect(MASCOT_HEIGHT).toBeGreaterThanOrEqual(48);
    for (const s of MASCOT_STATES) {
      expect(mascotFrames(s).length, s).toBeGreaterThanOrEqual(4);
      expect(mascotFrames(s).length, s).toBeLessThanOrEqual(8);
    }
  });

  it('every frame is exactly MASCOT_HEIGHT rows of MASCOT_WIDTH characters', () => {
    for (const s of MASCOT_STATES) {
      mascotFrames(s).forEach((f, i) => {
        expect(f.pixels, `${s}[${i}] rows`).toHaveLength(MASCOT_HEIGHT);
        f.pixels.forEach((row, y) => expect(row.length, `${s}[${i}] row ${y}`).toBe(MASCOT_WIDTH));
      });
    }
  });

  it('keeps every pose planted on the same ground row', () => {
    const opaque = (row: string) => row.replace(/\./g, '').length;
    for (const s of MASCOT_STATES) {
      mascotFrames(s).forEach((frame, i) => {
        expect(opaque(frame.pixels[MASCOT_GROUND]), `${s}[${i}] paws on the ground row`).toBeGreaterThan(0);
        // Only props (a coin, sniff marks) may sit below the paws, and only a little.
        const below = frame.pixels.slice(MASCOT_GROUND + 1).reduce((n, row) => n + opaque(row), 0);
        const all = frame.pixels.reduce((n, row) => n + opaque(row), 0);
        expect(below / all, `${s}[${i}] below ground`).toBeLessThan(0.03);
      });
    }
  });

  it('has the four states, with success playing once and handing over to idle', () => {
    expect([...MASCOT_STATES]).toEqual(['idle', 'searching', 'success', 'error']);
    for (const s of MASCOT_STATES) {
      const a = mascotAnimation(s);
      expect(a.still, s).toBeGreaterThanOrEqual(0);
      expect(a.still, s).toBeLessThan(a.frames.length);
      expect(a.loop, s).toBe(s !== 'success');
    }
    expect(mascotAnimation('success').next).toBe('idle');
  });

  it('times each state within its brief', () => {
    for (const f of mascotFrames('idle')) expect(f.ms).toBeGreaterThanOrEqual(900), expect(f.ms).toBeLessThanOrEqual(1500);
    for (const f of mascotFrames('searching')) expect(f.ms).toBeGreaterThanOrEqual(120), expect(f.ms).toBeLessThanOrEqual(180);
    for (const f of mascotFrames('error')) expect(f.ms).toBeGreaterThanOrEqual(400), expect(f.ms).toBeLessThanOrEqual(600);
    // Success is shown to its end when a command finishes, so it must stay short.
    expect(mascotDuration('success')).toBeLessThanOrEqual(2000);
  });

  it('every non-transparent character is a PALETTE key', () => {
    const unknown: string[] = [];
    for (const s of MASCOT_STATES) {
      mascotFrames(s).forEach((f, i) => {
        for (const [y, row] of f.pixels.entries()) {
          for (const [x, ch] of [...row].entries()) {
            if (ch !== '.' && !Object.hasOwn(PALETTE, ch)) unknown.push(`${s}[${i}] (${x},${y}) key ${JSON.stringify(ch)}`);
          }
        }
      });
    }
    expect(unknown).toEqual([]);
  });

  it('every frame has a positive duration', () => {
    for (const s of MASCOT_STATES) {
      mascotFrames(s).forEach((f, i) => expect(f.ms, `${s}[${i}]`).toBeGreaterThan(0));
    }
  });

  it('every PALETTE value is a 6-digit hex colour', () => {
    for (const [k, v] of Object.entries(PALETTE)) expect(v, k).toMatch(/^#[0-9a-f]{6}$/i);
  });

  it('every multi-frame state actually animates (frames are not all identical)', () => {
    for (const s of MASCOT_STATES) {
      const frames = mascotFrames(s);
      if (frames.length < 2) continue;
      const distinct = new Set(frames.map((f) => f.pixels.join('\n')));
      expect(distinct.size, s).toBeGreaterThan(1);
    }
  });
});

// ── 1b. Artwork in assets/token-ferret ────────────────────────────────────────────────────────

describe('Token Ferret artwork', () => {
  const dir = path.join(import.meta.dirname, '..', 'assets', 'token-ferret');
  const anim = JSON.parse(fs.readFileSync(path.join(dir, 'animations.json'), 'utf8'));

  it('describes the same frames, timings and loops as the terminal sprite', () => {
    expect(Object.keys(anim.states)).toEqual([...MASCOT_STATES]);
    for (const s of MASCOT_STATES) {
      const a = mascotAnimation(s);
      const meta = anim.states[s];
      expect(meta.frames, s).toBe(a.frames.length);
      expect(meta.durations, s).toEqual(a.frames.map((f) => f.ms));
      expect(meta.loop, s).toBe(a.loop);
      expect(meta.still, s).toBe(a.still);
      expect(meta.next, s).toBe(a.next);
    }
  });

  it('keeps every strip on one transparent canvas, with no half-transparent fringe', () => {
    for (const s of MASCOT_STATES) {
      const meta = anim.states[s];
      const png = readPng(path.join(dir, meta.image));
      expect(png.width, s).toBe(anim.frameWidth * meta.frames);
      expect(png.height, s).toBe(anim.frameHeight);
      const alpha = new Set<number>();
      for (let i = 3; i < png.data.length; i += 4) alpha.add(png.data[i]);
      expect([...alpha].sort(), s).toEqual([0, 255]);
      // Each frame has a clear border, and paws on the shared ground row.
      for (let frame = 0; frame < meta.frames; frame++) {
        const at = (x: number, y: number) => png.data[(y * png.width + frame * anim.frameWidth + x) * 4 + 3];
        for (let x = 0; x < anim.frameWidth; x++) expect(at(x, 0) + at(x, anim.frameHeight - 1), `${s}[${frame}] x=${x}`).toBe(0);
        for (let y = 0; y < anim.frameHeight; y++) expect(at(0, y) + at(anim.frameWidth - 1, y), `${s}[${frame}] y=${y}`).toBe(0);
        let ground = 0;
        for (let x = 0; x < anim.frameWidth; x++) if (at(x, anim.groundRow)) ground++;
        expect(ground, `${s}[${frame}] ground`).toBeGreaterThan(0);
      }
    }
  });

  it('has self-contained README SVGs that render pixelated and honour reduced motion', () => {
    for (const s of MASCOT_STATES) {
      const svg = fs.readFileSync(path.join(dir, `${s}.svg`), 'utf8');
      expect(svg).toContain('image-rendering:pixelated');
      expect(svg).toContain('prefers-reduced-motion');
      const refs = svg.match(/href="[^"]{0,30}/g) ?? [];
      expect(refs.length, s).toBe(1);
      expect(refs[0]).toMatch(/^href="data:image\/png;base64,/);
    }
  });
});

// ── 2. Terminal (ANSI) renderer ──────────────────────────────────────────────────────────────

describe('renderMascotAnsi', () => {
  const idle0 = mascotFrames('idle')[0];

  it('is lossless in truecolor: every cell decodes back to its source pixels', () => {
    const lines = renderMascotAnsi(idle0, { depth: 'truecolor' });
    expect(lines).toHaveLength(MASCOT_HEIGHT / 2);
    const mismatches: string[] = [];
    lines.forEach((line, row) => {
      const cells = decodeAnsiLine(line);
      expect(cells, `line ${row} width`).toHaveLength(MASCOT_WIDTH);
      cells.forEach((cell, x) => {
        const wantTop = hexOf(idle0.pixels[row * 2][x]);
        const wantBottom = hexOf(idle0.pixels[row * 2 + 1][x]);
        if (cell.top !== wantTop || cell.bottom !== wantBottom) {
          mismatches.push(`(${x},${row * 2}) got ${cell.top}/${cell.bottom} want ${wantTop}/${wantBottom}`);
        }
      });
    });
    expect(mismatches).toEqual([]);
  });

  it('returns one terminal line per pair of native rows when not trimmed', () => {
    expect(renderMascotAnsi(idle0)).toHaveLength(MASCOT_HEIGHT / 2);
  });

  it('uses nearest-neighbour samples in compact terminal modes', () => {
    for (const step of [2, 4] as const) {
      const lines = renderMascotAnsi(idle0, { pixelStep: step });
      expect(lines).toHaveLength(MASCOT_HEIGHT / (2 * step));
      for (const [y, line] of lines.entries()) {
        const cells = decodeAnsiLine(line);
        expect(cells).toHaveLength(MASCOT_WIDTH / step);
        for (const [x, cell] of cells.entries()) {
          expect(cell.top).toBe(hexOf(idle0.pixels[y * 2 * step][x * step]));
          expect(cell.bottom).toBe(hexOf(idle0.pixels[(y * 2 + 1) * step][x * step]));
        }
      }
    }
  });

  it('ends every line with a reset', () => {
    for (const line of renderMascotAnsi(idle0, { depth: 'truecolor' })) expect(line.endsWith(`${ESC}0m`)).toBe(true);
    for (const line of renderMascotAnsi(idle0, { depth: '256' })) expect(line.endsWith(`${ESC}0m`)).toBe(true);
  });

  it('uses 256-colour codes and no truecolor codes at depth 256', () => {
    const out = renderMascotAnsi(idle0, { depth: '256' }).join('\n');
    expect(out).toContain(`${ESC}38;5;`);
    expect(out).not.toContain(`38;2;`);
  });

  it('prefixes every line with the indent', () => {
    const lines = renderMascotAnsi(idle0, { indent: 3 });
    for (const line of lines) expect(line.startsWith('   ')).toBe(true);
  });

  it('drops whole terminal lines when trimmed, so fewer lines come back', () => {
    const trim = emptyRows(MASCOT_STATES.flatMap((s) => [...mascotFrames(s)]));
    const lines = renderMascotAnsi(idle0, { trim });
    // Rows are rounded down to whole terminal lines (two pixel rows each).
    expect(lines.length).toBe(MASCOT_HEIGHT / 2 - Math.floor(trim.top / 2) - Math.floor(trim.bottom / 2));
    expect(renderMascotAnsi(idle0, { trim: { top: 2, bottom: 2 } })).toHaveLength(MASCOT_HEIGHT / 2 - 2);
    expect(renderMascotAnsi(idle0, { trim: { top: 4, bottom: 6 } })).toHaveLength(MASCOT_HEIGHT / 2 - 5);
  });
});

// ── 3. SVG renderer ──────────────────────────────────────────────────────────────────────────

describe('renderMascotSvg', () => {
  const svg = renderMascotSvg('idle');

  it('is a crisp, accessible image', () => {
    expect(svg).toContain('shape-rendering="crispEdges"');
    expect(svg).toContain('role="img"');
    expect(svg).toMatch(/<title>[^<]+<\/title>/);
  });

  it('respects reduced motion', () => {
    expect(svg).toContain('prefers-reduced-motion');
  });

  it('has one frame group per frame', () => {
    const groups = svg.match(/<g class="f f\d+"/g) ?? [];
    expect(groups).toHaveLength(mascotFrames('idle').length);
    mascotFrames('idle').forEach((_, i) => expect(svg).toContain(`<g class="f f${i}"`));
  });

  it('has no external references', () => {
    expect(svg).not.toContain('href');
    expect(svg).not.toContain('<image');
    expect(svg).not.toContain('url(');
    const urls = svg.match(/https?:[^"\s<)]*/g) ?? [];
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(u).toBe('http://www.w3.org/2000/svg');
  });

  it('is transparent: no background rectangle', () => {
    expect(svg).not.toContain('<rect');
  });

  it('without animation has exactly one frame group and no keyframes', () => {
    const still = renderMascotSvg('idle', { animate: false });
    expect(still.match(/<g class="f f\d+"/g)).toHaveLength(1);
    expect(still).not.toContain('@keyframes');
  });

  it('sizes itself in native sprite pixels at the chosen scale', () => {
    for (const scale of [8, 3]) {
      const tag = renderMascotSvg('idle', { scale }).match(/<svg[^>]*>/)?.[0] ?? '';
      expect(tag).toContain(`width="${MASCOT_WIDTH * scale}"`);
      expect(tag).toContain(`height="${MASCOT_HEIGHT * scale}"`);
    }
  });
});

// ── 4. Environment detection ─────────────────────────────────────────────────────────────────

describe('mascotEnv', () => {
  const tty = fakeStream(true);

  it('is enabled on a colour TTY with a clean environment', () => {
    const env = mascotEnv(tty, true, {});
    expect(env.enabled).toBe(true);
  });

  it('is disabled when the stream is not a TTY', () => {
    expect(mascotEnv(fakeStream(false), true, {}).enabled).toBe(false);
  });

  it('is disabled when colour is off (--plain / --no-color)', () => {
    expect(mascotEnv(tty, false, {}).enabled).toBe(false);
  });

  it('is disabled by NO_COLOR, CI, TERM=dumb and TOKENFERRET_MASCOT=off or 0', () => {
    expect(mascotEnv(tty, true, { NO_COLOR: '1' }).enabled).toBe(false);
    expect(mascotEnv(tty, true, { CI: 'true' }).enabled).toBe(false);
    expect(mascotEnv(tty, true, { TERM: 'dumb' }).enabled).toBe(false);
    expect(mascotEnv(tty, true, { TOKENFERRET_MASCOT: 'off' }).enabled).toBe(false);
    expect(mascotEnv(tty, true, { TOKENFERRET_MASCOT: '0' }).enabled).toBe(false);
  });

  it('reads reduced motion from TOKENFERRET_REDUCED_MOTION or REDUCED_MOTION', () => {
    expect(mascotEnv(tty, true, { TOKENFERRET_REDUCED_MOTION: '1' }).reducedMotion).toBe(true);
    expect(mascotEnv(tty, true, { REDUCED_MOTION: 'true' }).reducedMotion).toBe(true);
    expect(mascotEnv(tty, true, { TOKENFERRET_REDUCED_MOTION: '0' }).reducedMotion).toBe(false);
    expect(mascotEnv(tty, true, {}).reducedMotion).toBe(false);
  });

  it('chooses truecolor for COLORTERM=truecolor or Windows Terminal, otherwise 256 colours', () => {
    const depthOf = (env: NodeJS.ProcessEnv): ColorDepth => mascotEnv(tty, true, env).depth;
    expect(depthOf({ COLORTERM: 'truecolor' })).toBe('truecolor');
    expect(depthOf({ WT_SESSION: 'abc' })).toBe('truecolor');
    expect(depthOf({})).toBe('256');
  });
});

// ── 5. MascotPlayer ──────────────────────────────────────────────────────────────────────────

describe('MascotPlayer', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('writes nothing when disabled', () => {
    const { chunks, stream } = recordingTty();
    const p = new MascotPlayer(stream, { ...PLAYER_ENV, enabled: false });
    expect(p.enabled).toBe(false);
    p.start('searching');
    p.set('success');
    p.stop();
    vi.advanceTimersByTime(2000);
    expect(chunks).toEqual([]);
  });

  it('stays silent when stopped before showAfterMs, so fast work never flickers', () => {
    const { chunks, stream } = recordingTty();
    const p = new MascotPlayer(stream, PLAYER_ENV, 350);
    p.start('searching');
    vi.advanceTimersByTime(200);
    p.stop();
    vi.advanceTimersByTime(2000);
    expect(chunks).toEqual([]);
    expect(p.visible).toBe(false);
  });

  it('appears after showAfterMs, hides the cursor and draws half-block pixels', () => {
    const { chunks, stream } = recordingTty();
    const p = new MascotPlayer(stream, PLAYER_ENV, 350);
    p.start('idle');
    vi.advanceTimersByTime(400);
    const out = chunks.join('');
    expect(out).toContain(`${ESC}?25l`);
    expect(out.includes('▀') || out.includes('▄')).toBe(true);
    expect(p.visible).toBe(true);
  });

  it('stop() erases the drawn lines, shows the cursor again and clears visibility', () => {
    const { chunks, stream } = recordingTty();
    const p = new MascotPlayer(stream, PLAYER_ENV, 350);
    p.start('idle');
    vi.advanceTimersByTime(400);
    chunks.length = 0;
    p.stop();
    const out = chunks.join('');
    expect(out).toContain(`${ESC}?25h`);
    expect(out).toContain(`${ESC}2K`);
    expect(p.visible).toBe(false);
  });

  it('with reduced motion draws a single still pose and never animates', () => {
    const { chunks, stream } = recordingTty();
    const p = new MascotPlayer(stream, { ...PLAYER_ENV, reducedMotion: true }, 350);
    p.start('idle');
    vi.advanceTimersByTime(400);
    expect(chunks).toHaveLength(1);
    vi.advanceTimersByTime(10_000);
    expect(chunks).toHaveLength(1);
    p.stop();
  });

  it('draws each frame in one synchronized write that never blanks a line', () => {
    const { chunks, stream } = recordingTty();
    const p = new MascotPlayer(stream, PLAYER_ENV, 0);
    p.start('searching');
    vi.advanceTimersByTime(1);
    vi.advanceTimersByTime(mascotFrames('searching')[0].ms);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (const chunk of chunks) {
      expect(chunk.startsWith(`${ESC}?2026h`)).toBe(true);
      expect(chunk.endsWith(`${ESC}?2026l`)).toBe(true);
      expect(chunk).not.toContain(`${ESC}2K`);
    }
    p.stop();
  });

  it('plays success once, then returns to idle', () => {
    const { chunks, stream } = recordingTty();
    const p = new MascotPlayer(stream, PLAYER_ENV, 0);
    p.start('success');
    vi.advanceTimersByTime(1);
    const success = mascotFrames('success');
    for (const f of success) vi.advanceTimersByTime(f.ms);
    // One draw per success frame, then idle's first frame.
    expect(chunks).toHaveLength(success.length + 1);
    const lastFrame = chunks.at(-1) ?? '';
    const idle = mascotStill('idle', 'truecolor', 0, 1); // same terminal size as the fake stream
    expect(lastFrame).toContain(idle[Math.floor(idle.length / 2)]);
    p.stop();
  });

  it('finish("success") shows the whole success animation, holding its last frame, then erases', async () => {
    const { chunks, stream } = recordingTty();
    const p = new MascotPlayer(stream, PLAYER_ENV, 0);
    p.start('searching');
    vi.advanceTimersByTime(1);
    let done = false;
    const finished = p.finish('success').then(() => (done = true));
    await vi.advanceTimersByTimeAsync(mascotDuration('success') - 50);
    expect(done).toBe(false);
    expect(p.visible).toBe(true);
    const drawn = chunks.length;
    await vi.advanceTimersByTimeAsync(100);
    await finished;
    expect(p.visible).toBe(false);
    // Nothing but the erase was written after the last success frame: no idle frame flashes first.
    expect(chunks.length).toBe(drawn + 1);
    expect(chunks.at(-1)).toContain(`${ESC}?25h`);
  });

  it('with reduced motion shows the state\'s still pose', () => {
    const { chunks, stream } = recordingTty();
    const p = new MascotPlayer(stream, { ...PLAYER_ENV, reducedMotion: true }, 0);
    p.start('error');
    vi.advanceTimersByTime(1);
    const still = mascotStill('error', 'truecolor', undefined, 1);
    expect(chunks.join('')).toContain(still[Math.floor(still.length / 2)]);
    p.stop();
  });

  it('finish() without a visible mascot resolves at once and writes nothing', async () => {
    vi.useRealTimers();
    const { chunks, stream } = recordingTty();
    const p = new MascotPlayer(stream, PLAYER_ENV, 350);
    p.start('searching');
    const t0 = Date.now();
    await p.finish('success');
    expect(Date.now() - t0).toBeLessThan(300);
    expect(chunks).toEqual([]);
    expect(p.visible).toBe(false);
  });
});

// ── 6. Still poses ───────────────────────────────────────────────────────────────────────────

describe('mascotStill', () => {
  it('returns coloured lines for a single pose', () => {
    const lines = mascotStill('error', 'truecolor', 1);
    expect(lines.length).toBeGreaterThan(0);
    for (const line of lines) expect(line).toContain(ESC);
  });
});

// ── 7. CLI ───────────────────────────────────────────────────────────────────────────────────

describe('cli: mascot', () => {
  let iso: Isolated;
  let fixture: TestSession;

  beforeAll(() => {
    iso = isolated();
    const steps: Step[] = [{ kind: 'bash', target: 'npm test', output: 'PASS all good' }];
    fixture = writeSession({ mainLines: scriptedLines('mascot', steps, 'check the build'), sessionId: 'mascot-fixture' });
  });

  afterAll(() => {
    cleanupSession(fixture);
    removeIsolated(iso);
  });

  it('`mascot` on a non-terminal prints a text preview without escape sequences', () => {
    const r = runCli(['mascot'], iso);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('needs an interactive colour terminal');
    expect(r.stdout).toContain('Sniffing');
    expect(r.stdout).toContain('into the satchel');
    expect(r.stdout).toContain('Puzzled');
    expect(r.stdout).not.toContain(ESC);
  });

  it('`mascot nope` exits non-zero and names the problem', () => {
    const r = runCli(['mascot', 'nope'], iso);
    expect(r.status).not.toBe(0);
    expect(r.stderr).toContain('Unknown mascot state');
  });

  it('--help mentions the mascot and --no-mascot, with no escape codes', () => {
    const r = runCli(['--help'], iso);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('mascot');
    expect(r.stdout).toContain('--no-mascot');
    expect(r.stdout).not.toContain(ESC);
  });

  it('analytics on a non-TTY never writes the mascot to stderr, and prints the tagline on stdout', () => {
    const r = runCli(['analytics', '--transcript', fixture.main], iso);
    expect(r.status).toBe(0);
    expect(r.stderr).not.toContain(ESC);
    expect(r.stdout).toContain('No token left unturned.');
  });
});
