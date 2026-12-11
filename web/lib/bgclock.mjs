// A clock for the emulator's pacer (lib/pacer.mjs) that keeps running when the page gets no display frames.
//
// WKWebView on macOS gives a minimised or hidden window no requestAnimationFrame and 1 Hz timers, so the game would
// stop. An AudioWorklet on its own AudioContext is not throttled (measured in docs/phase1-spike.md: its beats kept their
// rate visible, covered, minimised and hidden), so its beats tick the pacer instead – but only when the display is
// late: pacer.tick adds the time since the last tick, so the two clocks never add up to double speed.
//
// BgClock is plain logic (test/bgclock.test.mjs); createWorkletSource is the one part that touches the browser.

/** The display counts as stalled when its last frame is this old (ms): a 60 Hz display never gets there. */
export const STALL_MS = 20;
/** The beat the source aims for (ms). The worklet's real rate is ~10.7 ms (every 4th render quantum at 48 kHz). */
export const BG_PERIOD_MS = 10;
/** No beat for this long (ms) and the clock counts as dead (a suspended context): the page falls back to its timer. */
export const DEAD_MS = 250;

export class BgClock {
  /**
   * @param {object} o
   * @param {import('./pacer.mjs').Pacer} o.pacer
   * @param {{ start(cb: (t: number) => void): void, stop(): void }} o.source calls cb(performance.now()) on each beat
   * @param {() => void} [o.after] runs after each tick the clock made (player.html: carryOn)
   */
  constructor({ pacer, source, after = () => {} }) {
    this.pacer = pacer;
    this.source = source;
    this.after = after;
    this.running = false;
    this.lastBeat = -Infinity;
    this.ticks = 0; // ticks this clock made (the display was late)
  }

  /** The game runs: start the source. Safe to call again. */
  start() {
    if (this.running) return;
    this.running = true;
    this.lastBeat = -Infinity;
    this.source.start((t) => this.onBeat(t));
  }

  /** The game is paused: nothing keeps ticking. */
  stop() {
    if (!this.running) return;
    this.running = false;
    this.source.stop();
  }

  /** A beat at time `t` (ms). */
  onBeat(t) {
    if (!this.running) return;
    this.lastBeat = t;
    if (t - this.pacer.last < STALL_MS) return;
    this.ticks++;
    this.pacer.tick(t, true);
    this.after();
  }

  /** Beats are arriving (the source really runs: a context that is suspended or never started has none). */
  alive(t) {
    return this.running && t - this.lastBeat < DEAD_MS;
  }
}

/**
 * The AudioWorklet source: its own AudioContext (not the game's), a worklet that posts a beat, through a GainNode at 0.
 * stop() suspends the context (no audio device kept awake, and start() doesn't build it all again).
 * Where this can't run (no AudioWorklet, the context stays suspended before a user gesture) no beat arrives and
 * BgClock.alive() stays false, so the caller's timer fallback carries on.
 */
export function createWorkletSource({ url = '/lib/bgclock-worklet.js' } = {}) {
  let ctx = null;
  let cb = null;
  let want = false;
  let building = false;
  let failed = false; // the worklet could not be set up: the timer fallback stays, no new context per start
  const resume = () => {
    if (want && ctx && ctx.state !== 'running') ctx.resume().catch(() => {});
  };
  const build = async () => {
    building = true;
    let c = null;
    try {
      const C = globalThis.AudioContext || globalThis.webkitAudioContext;
      if (!C || !globalThis.AudioWorkletNode) return;
      c = new C({ latencyHint: 'playback' });
      await c.audioWorklet.addModule(url);
      const node = new AudioWorkletNode(c, 'bgclock', { numberOfInputs: 0, outputChannelCount: [1] });
      const mute = c.createGain();
      mute.gain.value = 0;
      node.connect(mute).connect(c.destination);
      node.port.onmessage = () => cb?.(performance.now());
      // interrupted by the system (macOS sleep, a device change): wake it again while wanted; a resume that only
      // finishes after stop() must not leave it running
      c.onstatechange = () => (want ? resume() : c.state === 'running' && c.suspend().catch(() => {}));
      ctx = c;
      if (want) resume();
      else c.suspend().catch(() => {});
    } catch {
      ctx = null; // no beats: the caller's timer fallback stays on
      failed = true;
      c?.close().catch(() => {}); // not left open, and not built again by the next start
    } finally {
      building = false;
    }
  };
  return {
    start(f) {
      cb = f;
      want = true;
      if (ctx) resume();
      else if (!building && !failed) build();
    },
    stop() {
      want = false;
      cb = null;
      if (ctx && ctx.state === 'running') ctx.suspend().catch(() => {});
    },
  };
}
