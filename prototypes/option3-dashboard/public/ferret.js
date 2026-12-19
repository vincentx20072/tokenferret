// Token Ferret for the dashboard: the original full-resolution frames, drawn crisp on a canvas.
// play('searching') loops; play('success') / play('error') run once, hold, then settle to idle.
// Honours prefers-reduced-motion: still poses, no looping.

const FRAME_W = 248;
const FRAME_H = 160;

export class Ferret {
  constructor(canvas, manifest) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.manifest = manifest;
    this.strips = {};
    this.state = 'idle';
    this.frame = 0;
    this.timer = 0;
    this.reduced = matchMedia('(prefers-reduced-motion: reduce)');
    canvas.width = FRAME_W;
    canvas.height = FRAME_H;
  }

  async load() {
    await Promise.all(
      ['idle', 'searching', 'success', 'error'].map(
        (s) =>
          new Promise((resolve, reject) => {
            const img = new Image();
            img.onload = () => resolve((this.strips[s] = img));
            img.onerror = reject;
            img.src = `/assets/strips/${s}.png`;
          }),
      ),
    );
    this.play('idle');
  }

  draw(state, n) {
    const ctx = this.ctx;
    ctx.imageSmoothingEnabled = false;
    ctx.clearRect(0, 0, FRAME_W, FRAME_H);
    ctx.drawImage(this.strips[state], n * FRAME_W, 0, FRAME_W, FRAME_H, 0, 0, FRAME_W, FRAME_H);
    this.canvas.dataset.state = state;
  }

  /** The frame a one-shot state stops on: the "??" for an error, the last frame otherwise. */
  holdFrame(state) {
    return state === 'error' ? 3 : this.manifest.states[state].frames - 1;
  }

  play(state) {
    if (!this.strips[state]) return;
    clearTimeout(this.timer);
    this.state = state;
    const st = this.manifest.states[state];
    const once = st.loop === false;
    if (this.reduced.matches) {
      this.draw(state, once ? this.holdFrame(state) : 0);
      if (once) this.timer = setTimeout(() => this.play('idle'), 2400);
      return;
    }
    let n = 0;
    const last = once ? this.holdFrame(state) : st.frames - 1;
    const step = () => {
      this.draw(state, n);
      if (once && n === last) {
        // Hold the result a moment, then go back to idling.
        this.timer = setTimeout(() => this.play('idle'), (st.lastMs ?? 900) + 1600);
        return;
      }
      const wait = n === st.frames - 1 && st.lastMs ? st.lastMs : st.ms;
      n = n === st.frames - 1 ? 0 : n + 1;
      this.timer = setTimeout(step, wait);
    };
    step();
  }
}
