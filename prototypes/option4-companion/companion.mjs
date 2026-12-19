// Controller for the Token Ferret desktop companion (Windows prototype).
//
//   const ferret = await Companion.start({ position: 'corner' });  // walks on, searching
//   ... generate the report ...
//   ferret.success('$4.20 · 1.2M tokens · 97% cache hits');        // "!!", bubble, then walks away
//   ferret.success({ title, bars: [{ pct, label, right }], lines, link, action, hold });  // a summary card
//   // or ferret.error('Could not read the session')                // "??", then walks away
//
// A card with a link (http on 127.0.0.1 or localhost only) is clickable: a click opens it in the
// browser and the ferret leaves. Any card can be clicked away.
//
// The window is a small native program (a per-pixel-alpha layered window) compiled on first use with the C# compiler that ships with
// Windows (no download, no Electron), cached under %LOCALAPPDATA%\TokenFerret\companion\<hash>\.
// One ferret at a time: a second start() reuses the one on screen. Nothing keeps running afterwards.
// Turn it off with TOKENFERRET_COMPANION=off. Other platforms: start() returns a no-op companion.
import { spawn, execFileSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const SOURCE = path.join(here, 'windows', 'FerretCompanion.cs');
const FRAMES = path.join(here, '..', 'assets', 'frames');
const MANIFEST = path.join(here, '..', 'assets', 'manifest.json');
const STATE_DIR = path.join(os.tmpdir(), 'token-ferret-companion');
const CONTROL = path.join(STATE_DIR, 'control.txt');
const ACK = path.join(STATE_DIR, 'ack.txt');

const env = process.env;
const DEFAULTS = {
  position: env.TOKENFERRET_COMPANION_POSITION ?? 'corner', // corner | beside-terminal
  scale: Number(env.TOKENFERRET_COMPANION_SCALE ?? 1),
  holdMs: Number(env.TOKENFERRET_COMPANION_HOLD_MS ?? 3000),
  speed: Number(env.TOKENFERRET_COMPANION_SPEED ?? 150),
  motion: env.TOKENFERRET_REDUCED_MOTION === '1' ? 'reduced' : 'auto', // auto follows Windows' animation setting
  debug: env.TOKENFERRET_COMPANION_DEBUG === '1',
};

export function companionEnabled() {
  return process.platform === 'win32' && !/^(0|off|false|no)$/i.test(env.TOKENFERRET_COMPANION ?? '');
}

/** Compile the companion if this version of its source has not been built yet; returns the exe path. */
export function buildCompanion() {
  const source = fs.readFileSync(SOURCE);
  const hash = crypto.createHash('sha256').update(source).digest('hex').slice(0, 12);
  const dir = path.join(env.LOCALAPPDATA ?? os.tmpdir(), 'TokenFerret', 'companion', hash);
  const exe = path.join(dir, 'FerretCompanion.exe');
  if (fs.existsSync(exe)) return exe;
  const fw = path.join(env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319');
  const csc = path.join(fw, 'csc.exe');
  if (!fs.existsSync(csc)) throw new Error(`The C# compiler that ships with Windows was not found at ${csc}.`);
  fs.mkdirSync(dir, { recursive: true });
  const refs = ['System.Windows.Forms.dll', 'System.Drawing.dll'].map((r) => `-r:${path.join(fw, r)}`);
  execFileSync(csc, ['-nologo', '-target:winexe', '-optimize+', `-out:${exe}`, ...refs, SOURCE], { stdio: 'pipe', windowsHide: true });
  return exe;
}

function timingArg() {
  const m = JSON.parse(fs.readFileSync(MANIFEST, 'utf8')).states;
  return ['idle', 'searching', 'success', 'error'].map((s) => `${s}:${m[s].ms}${m[s].lastMs ? `:${m[s].lastMs}` : ''}`).join(',');
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function readSeq(file) {
  try {
    return Number(/(?:^|\n)seq=(\d+)/.exec(fs.readFileSync(file, 'utf8'))?.[1] ?? fs.readFileSync(file, 'utf8')) || 0;
  } catch {
    return 0;
  }
}

const one = (v, max) => String(v ?? '').replace(/[\r\n]+/g, ' ').trim().slice(0, max);

/** The control file's lines for a request: a one-line summary, or a card (see FerretCompanion.cs). */
export function controlLines(state, content = '') {
  const c = typeof content === 'string' ? { summary: content } : content ?? {};
  const out = [`state=${state}`, `summary=${one(c.summary, 160)}`];
  if (c.title) out.push(`title=${one(c.title, 70)}`);
  (c.bars ?? []).slice(0, 2).forEach((b, i) => {
    const pct = Math.max(0, Math.min(100, Number(b.pct) || 0));
    out.push(`bar${i + 1}=${pct.toFixed(1)}|${one(b.label, 40).replace(/\|/g, '/')}|${one(b.right, 48).replace(/\|/g, '/')}`);
  });
  (c.lines ?? []).filter(Boolean).slice(0, 4).forEach((l, i) => out.push(`line${i + 1}=${one(l, 110)}`));
  if (c.link && /^http:\/\/(127\.0\.0\.1|localhost)(:\d+)?\//.test(c.link)) out.push(`link=${one(c.link, 300)}`);
  if (c.action) out.push(`action=${one(c.action, 40)}`);
  if (Number.isFinite(c.hold)) out.push(`hold=${Math.round(c.hold)}`);
  return out;
}

/** Replace the control file atomically, so the companion never reads half a request. */
function writeControl(state, content = '') {
  fs.mkdirSync(STATE_DIR, { recursive: true });
  const seq = Math.max(readSeq(CONTROL) + 1, Date.now());
  const tmp = `${CONTROL}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, [`seq=${seq}`, `pid=${process.pid}`, ...controlLines(state, content)].join('\n') + '\n');
  for (let i = 0; ; i++) {
    try {
      fs.renameSync(tmp, CONTROL);
      return seq;
    } catch (e) {
      if (i >= 8) {
        fs.rmSync(tmp, { force: true });
        throw e;
      }
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 25); // the companion is reading it; retry
    }
  }
}

export class Companion {
  /** Send the ferret out (or keep the one on screen) in the searching state. */
  static async start(options = {}) {
    if (!companionEnabled()) return new Companion(false);
    const o = { ...DEFAULTS, ...options };
    const exe = buildCompanion();
    const seq = writeControl('searching');
    const args = [
      '--assets', FRAMES, '--control', CONTROL, '--scale', String(o.scale), '--position', o.position,
      '--hold-ms', String(o.holdMs), '--speed', String(o.speed), '--motion', o.motion, '--timing', timingArg(),
      '--parent-pid', String(process.pid),
    ];
    if (o.debug) args.push('--log', path.join(STATE_DIR, 'companion.log'));
    const launch = () => spawn(exe, args, { detached: true, stdio: 'ignore', windowsHide: false }).unref();
    launch();
    // Wait for the ferret (new or already on screen) to take the request; relaunch once if nobody did,
    // which covers a ferret that closed just as this request was written.
    for (let waited = 0, relaunched = false; readSeq(ACK) < seq; waited += 50) {
      if (waited >= 1500 && !relaunched) {
        launch();
        relaunched = true;
      }
      if (waited >= 4000) break;
      await sleep(50);
    }
    return new Companion(true);
  }

  constructor(enabled) {
    this.enabled = enabled;
  }

  /** Report ready: "!!" and the summary (a line, or a card object) above it, then the ferret walks away. */
  success(summary = '') {
    this.#send('success', summary);
  }

  /** Something went wrong: "??" and the message, then the ferret walks away. */
  error(message = 'Something went wrong') {
    this.#send('error', message);
  }

  /** Cancelled: the ferret just leaves. */
  cancel() {
    this.#send('cancel');
  }

  // The companion is a nicety: if its file cannot be written, the report carries on without it
  // (the ferret then leaves on its own when this process ends).
  #send(state, text = '') {
    if (!this.enabled) return;
    try {
      writeControl(state, text);
    } catch {
      this.enabled = false;
    }
  }
}

/**
 * Draw a result (a line or a card) into a PNG without opening a window: for checking the card's
 * layout and for tests. Windows only; returns the PNG's path.
 */
export function snapshot(content, out, { state = 'success', scale = 1 } = {}) {
  const exe = buildCompanion();
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'token-ferret-snapshot-'));
  try {
    const control = path.join(dir, 'control.txt');
    fs.writeFileSync(control, ['seq=1', `pid=${process.pid}`, ...controlLines(state, content)].join('\n') + '\n');
    execFileSync(exe, ['--assets', FRAMES, '--control', control, '--scale', String(scale), '--timing', timingArg(), '--motion', 'full', '--snapshot', out], { stdio: 'pipe', windowsHide: true, timeout: 20000 });
    return out;
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
}
