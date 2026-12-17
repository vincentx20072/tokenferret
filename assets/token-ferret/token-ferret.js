/**
 * <token-ferret>: Token Ferret as a dependency-free web component. It plays the sprite strips in
 * this folder (idle.png, searching.png, success.png, error.png) as described by animations.json.
 *
 *   <script type="module" src="token-ferret.js"></script>
 *   <token-ferret state="searching" scale="2"></token-ferret>
 *
 * Attributes
 *   state           idle (default) | searching | success | error. success plays once, then idle.
 *   scale           whole-number zoom from 1 to 8 (default 1). Pixels stay square and sharp.
 *   src             folder holding animations.json and the strips (default: this script's folder).
 *   reduced-motion  show still poses only. Without it, the user's prefers-reduced-motion decides.
 *   paused          hold the current frame (step through frames with step()).
 *   guides          outline the frame and mark the ground row, for checking alignment.
 *
 * Script API
 *   el.state = 'searching'       switch state (same as the attribute)
 *   await el.play('success')     start a state from its first frame; resolves true when a play-once
 *                                state finishes, false if another state replaces it first, and at
 *                                once for looping states
 *   el.step(1) / el.step(-1)     move one frame while paused
 *   el.frame, el.ready           current frame index; a promise that resolves once the art is loaded
 *
 * Events (bubbling): ferret-frame {state, frame, ms}, ferret-state {state}, ferret-finished {state}
 */

const STATES = ['idle', 'searching', 'success', 'error'];
const HERE = new URL('.', import.meta.url).href;
const sheets = new Map(); // folder URL -> Promise<{ anim, base }>

/** Load animations.json and decode every strip once per folder, so state changes never wait on the network. */
function load(folder) {
  const base = new URL(folder.endsWith('/') ? folder : folder + '/', document.baseURI).href;
  if (!sheets.has(base)) {
    sheets.set(
      base,
      (async () => {
        const res = await fetch(new URL('animations.json', base));
        if (!res.ok) throw new Error(`Token Ferret: ${res.status} loading ${res.url}`);
        const anim = await res.json();
        await Promise.all(
          STATES.map(async (s) => {
            const img = new Image();
            img.src = new URL(anim.states[s].image, base).href;
            await img.decode();
          }),
        );
        return { anim, base };
      })(),
    );
  }
  return sheets.get(base);
}

const motionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;

const STYLE = `
:host { display: inline-block; position: relative; line-height: 0; vertical-align: bottom; }
:host([hidden]) { display: none; }
.stage { position: relative; overflow: hidden; }
.layer {
  position: absolute; inset: 0; visibility: hidden;
  background-repeat: no-repeat;
  image-rendering: -webkit-optimize-contrast; image-rendering: crisp-edges; image-rendering: pixelated;
}
.layer.on { visibility: visible; }
.guide { position: absolute; inset: 0; pointer-events: none; display: none; box-shadow: inset 0 0 0 1px rgba(0, 160, 255, 0.8); }
:host([guides]) .guide { display: block; }
.ground { position: absolute; left: 0; right: 0; height: 1px; background: rgba(255, 40, 40, 0.85); }
`;

export class TokenFerret extends HTMLElement {
  static observedAttributes = ['state', 'scale', 'src', 'reduced-motion', 'paused'];

  #root = this.attachShadow({ mode: 'open' });
  #stage;
  #layers = {};
  #ground;
  #anim = null;
  #state = 'idle';
  #frame = 0;
  #timer = 0;
  #finish = null; // resolver for play()
  #reflecting = false;
  #ready;
  #readyResolve;
  #scale = 1;
  #due = 0; // when the current frame should give way to the next (performance.now() time)
  #motionListener = () => this.#onMotionChange();

  constructor() {
    super();
    this.#ready = new Promise((r) => (this.#readyResolve = r));
    this.#root.innerHTML = `<style>${STYLE}</style><div class="stage" role="img" part="stage"></div>`;
    this.#stage = this.#root.querySelector('.stage');
    for (const s of STATES) {
      const layer = document.createElement('div');
      layer.className = 'layer';
      this.#stage.append(layer);
      this.#layers[s] = layer;
    }
    const guide = document.createElement('div');
    guide.className = 'guide';
    this.#ground = document.createElement('div');
    this.#ground.className = 'ground';
    guide.append(this.#ground);
    this.#stage.append(guide);
  }

  get state() {
    return this.#state;
  }
  set state(value) {
    this.setAttribute('state', value);
  }
  get frame() {
    return this.#frame;
  }
  get ready() {
    return this.#ready;
  }
  get reducedMotion() {
    return this.hasAttribute('reduced-motion') ? this.getAttribute('reduced-motion') !== 'false' : !!motionQuery?.matches;
  }

  connectedCallback() {
    motionQuery?.addEventListener('change', this.#motionListener);
    this.#load();
  }

  disconnectedCallback() {
    motionQuery?.removeEventListener('change', this.#motionListener);
    clearTimeout(this.#timer);
  }

  attributeChangedCallback(name, oldValue, value) {
    if (oldValue === value || this.#reflecting) return;
    if (name === 'src') return oldValue !== null && this.isConnected ? this.#load() : undefined; // first load: connectedCallback
    if (!this.#anim) return;
    if (name === 'state') this.#enter(STATES.includes(value) ? value : 'idle');
    else if (name === 'scale') this.#layout();
    else if (name === 'reduced-motion') this.#onMotionChange();
    else this.#schedule(); // paused
  }

  /** Start `state` from its first frame, even if it is already showing. */
  play(state = this.#state) {
    if (!STATES.includes(state)) throw new Error(`Unknown Token Ferret state "${state}"`);
    return this.#ready.then(() => {
      this.#reflect(state);
      this.#enter(state, true); // settles any earlier play() first
      return this.#anim.states[state].loop ? true : new Promise((r) => (this.#finish = r));
    });
  }

  /** Move `delta` frames (wrapping) while paused. */
  step(delta = 1) {
    if (!this.#anim) return;
    const n = this.#anim.states[this.#state].frames;
    this.#show(this.#state, (((this.#frame + delta) % n) + n) % n);
  }

  async #load() {
    try {
      const { anim, base } = await load(this.getAttribute('src') ?? HERE);
      this.#anim = anim;
      for (const s of STATES) this.#layers[s].style.backgroundImage = `url("${new URL(anim.states[s].image, base).href}")`;
      this.#layout();
      const requested = this.getAttribute('state');
      this.#enter(STATES.includes(requested) ? requested : 'idle', true);
      this.#readyResolve();
    } catch (error) {
      console.warn(error);
    }
  }

  #layout() {
    const { frameWidth: w, frameHeight: h, groundRow } = this.#anim;
    const scale = Math.min(8, Math.max(1, Math.round(Number(this.getAttribute('scale')) || 1)));
    this.#stage.style.width = `${w * scale}px`;
    this.#stage.style.height = `${h * scale}px`;
    for (const s of STATES) this.#layers[s].style.backgroundSize = `${w * scale * this.#anim.states[s].frames}px ${h * scale}px`;
    this.#ground.style.top = `${(groundRow + 1) * scale}px`;
    this.#scale = scale;
    this.#show(this.#state, this.#frame);
  }

  #enter(state, restart = false) {
    if (state === this.#state && !restart) return;
    if (this.#finish) {
      // A play-once animation was replaced (or restarted) before it finished.
      const resolve = this.#finish;
      this.#finish = null;
      resolve(false);
    }
    const changed = state !== this.#state;
    this.#state = state;
    this.#show(state, this.reducedMotion ? this.#anim.states[state].still : 0);
    if (changed) this.dispatchEvent(new CustomEvent('ferret-state', { bubbles: true, detail: { state } }));
    this.#schedule();
  }

  /** Show one frame. Only the target layer moves; switching layers happens in the same task, so no blank frame is painted. */
  #show(state, frame) {
    const a = this.#anim.states[state];
    this.#frame = frame;
    const layer = this.#layers[state];
    layer.style.backgroundPosition = `${-frame * this.#anim.frameWidth * this.#scale}px 0`;
    for (const s of STATES) this.#layers[s].classList.toggle('on', s === state);
    this.#stage.setAttribute('aria-label', `Token Ferret: ${state}`);
    this.dispatchEvent(new CustomEvent('ferret-frame', { bubbles: true, detail: { state, frame, ms: a.durations[frame] } }));
  }

  /**
   * (Re)arm the timer for the current frame. When a frame follows the previous one on schedule
   * (`chained`), its deadline counts from the previous deadline rather than from now, so timer
   * lateness never accumulates; after a long stall it starts afresh instead of racing to catch up.
   */
  #schedule(chained = false) {
    clearTimeout(this.#timer);
    if (!this.#anim || !this.isConnected || this.hasAttribute('paused')) return;
    const a = this.#anim.states[this.#state];
    if (this.reducedMotion) {
      if (this.#frame !== a.still) this.#show(this.#state, a.still);
      // A play-once state still hands over after its usual length, so app flows behave the same.
      if (!a.loop) this.#timer = setTimeout(() => this.#done(), a.durations.reduce((t, ms) => t + ms, 0));
      return;
    }
    const now = performance.now();
    const ms = a.durations[this.#frame];
    this.#due = chained && now - this.#due < ms ? this.#due + ms : now + ms;
    this.#timer = setTimeout(() => {
      const next = this.#frame + 1;
      if (next < a.frames) {
        this.#show(this.#state, next);
        this.#schedule(true);
      } else if (a.loop) {
        this.#show(this.#state, 0);
        this.#schedule(true);
      } else {
        this.#done();
      }
    }, this.#due - now);
  }

  /** A play-once state reached its end: hand over to its next state. */
  #done() {
    const finished = this.#state;
    const next = this.#anim.states[finished].next ?? 'idle';
    const resolve = this.#finish;
    this.#finish = null;
    this.#reflect(next);
    this.#enter(next);
    this.dispatchEvent(new CustomEvent('ferret-finished', { bubbles: true, detail: { state: finished } }));
    resolve?.(true);
  }

  #reflect(state) {
    this.#reflecting = true;
    this.setAttribute('state', state);
    this.#reflecting = false;
  }

  #onMotionChange() {
    if (!this.#anim) return;
    const a = this.#anim.states[this.#state];
    this.#show(this.#state, this.reducedMotion ? a.still : 0);
    this.#schedule();
  }
}

if (!customElements.get('token-ferret')) customElements.define('token-ferret', TokenFerret);
