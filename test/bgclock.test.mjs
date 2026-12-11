import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Pacer } from '../web/lib/pacer.mjs';
import { BgClock, STALL_MS, BG_PERIOD_MS, createWorkletSource } from '../web/lib/bgclock.mjs';

/** A pacer on a fake clock, a core step that costs nothing and asks for the next one, and a background clock on top. */
function rig() {
  let clock = 0;
  const pacer = new Pacer({ fps: 60, now: () => clock });
  const stats = { frames: 0, perTick: [] };
  const step = () => {
    stats.frames++;
    pacer.request(step);
  };
  pacer.request(step);
  const source = { starts: 0, stops: 0, start() { this.starts++; }, stop() { this.stops++; } };
  const bg = new BgClock({ pacer, source, after: () => {} });
  bg.start();
  const tickDisplay = (t) => {
    clock = t;
    const before = stats.frames;
    pacer.tick(t);
    stats.perTick.push(stats.frames - before);
  };
  const beat = (t) => {
    clock = t;
    const before = stats.frames;
    bg.onBeat(t);
    stats.perTick.push(stats.frames - before);
  };
  return { pacer, bg, source, stats, tickDisplay, beat };
}

/** Plays `seconds` of fake time: display frames every `displayMs` (0 = none) and beats every BG_PERIOD_MS, in time order. */
function play(r, { seconds, displayMs, from = 0 }) {
  const end = from + seconds * 1000;
  let nd = displayMs ? from + displayMs : Infinity;
  let nb = from + BG_PERIOD_MS;
  while (Math.min(nd, nb) <= end) {
    if (nd <= nb) {
      r.tickDisplay(nd);
      nd += displayMs;
    } else {
      r.beat(nb);
      nb += BG_PERIOD_MS;
    }
  }
}

test('constants', () => {
  assert.equal(STALL_MS, 20);
  assert.equal(BG_PERIOD_MS, 10);
});

test('display frames at 60 Hz: background beats tick nothing', () => {
  const r = rig();
  r.tickDisplay(0.001); // the first frame sets pacer.last
  r.stats.frames = 0;
  play(r, { seconds: 1, displayMs: 1000 / 60 });
  assert.equal(r.bg.ticks, 0);
  assert.ok(Math.abs(r.stats.frames - 60) <= 1, `frames ${r.stats.frames}`);
});

test('two clocks interleaved (30 fps display plus beats): 60 +- 1 frames in 1 s', () => {
  const r = rig();
  r.tickDisplay(0.001);
  r.stats.frames = 0;
  play(r, { seconds: 1, displayMs: 1000 / 30 });
  assert.ok(r.bg.ticks > 0);
  assert.ok(Math.abs(r.stats.frames - 60) <= 1, `frames ${r.stats.frames}`);
});

test('no display frames: beats keep 1x (60 +- 1 frames in 1 s)', () => {
  const r = rig();
  r.tickDisplay(0.001);
  r.stats.frames = 0;
  play(r, { seconds: 1, displayMs: 0 });
  assert.ok(Math.abs(r.stats.frames - 60) <= 1, `frames ${r.stats.frames}`);
});

test('long stall of display frames, then display frames again: at most 2 frames per tick', () => {
  const r = rig();
  r.tickDisplay(0.001);
  play(r, { seconds: 600, displayMs: 0 });
  r.stats.perTick.length = 0;
  play(r, { seconds: 2, displayMs: 1000 / 60, from: 600000 });
  assert.ok(r.stats.perTick.length > 100);
  assert.ok(Math.max(...r.stats.perTick) <= 2, `max ${Math.max(...r.stats.perTick)}`);
});

test('beats do not feed the display interval the pacer smooths', () => {
  const r = rig();
  r.tickDisplay(0.001);
  play(r, { seconds: 2, displayMs: 0 });
  assert.equal(r.pacer.disp, 0);
});

test('a beat while stopped does nothing; stop() stops the source; start() is idempotent', () => {
  const r = rig();
  r.bg.start();
  r.bg.start();
  assert.equal(r.source.starts, 1);
  r.bg.stop();
  r.bg.stop();
  assert.equal(r.source.stops, 1);
  const t = r.pacer.ticks;
  r.bg.onBeat(5000);
  assert.equal(r.pacer.ticks, t);
  r.bg.start();
  assert.equal(r.source.starts, 2);
});

test('alive(): true only while beats keep arriving', () => {
  const r = rig();
  assert.equal(r.bg.alive(100), false); // no beat yet
  r.bg.onBeat(100);
  assert.equal(r.bg.alive(150), true);
  assert.equal(r.bg.alive(400), false); // the context was suspended: the page's own fallback takes over
  r.bg.stop();
  assert.equal(r.bg.alive(100), false);
});

// player.html: RetroArch (its Emscripten platform) stops the game while the page is hidden – the core's glue adds a
// visibilitychange listener that sets its "window hidden" flag. Measured in Edge (docs/phase1-spike.md, Task 5): with it,
// a minimised window ran 0 frames/s although the background clock ticked; without it, 60.
const playerHtml = async () => (await import('node:fs')).readFileSync(new URL('../web/player.html', import.meta.url), 'utf8');

test('player.html never lets the core add its window-hidden listener; every other listener goes through', async () => {
  const html = await playerHtml();
  const block = html.match(/\/\/ ---- a hidden page keeps playing[\s\S]*?\n {2}\}\n/);
  assert.ok(block, 'the hidden-page block is in player.html');
  const added = [];
  class FakeDocument {}
  FakeDocument.prototype.addEventListener = function (type, fn) { added.push([type, fn]); };
  new Function('Document', block[0])(FakeDocument);
  const doc = new FakeDocument();
  // the core's listener (as in mgba_libretro.js), minified or not
  const core = function () { _platform_emscripten_update_window_hidden_cb(document.visibilityState === 'hidden'); }; // eslint-disable-line no-undef
  const page = () => {};
  doc.addEventListener('visibilitychange', core, false);
  doc.addEventListener('visibilitychange', page);
  doc.addEventListener('fullscreenchange', core);
  assert.deepEqual(added.map(([t, f]) => [t, f === core ? 'core' : 'page']), [['visibilitychange', 'page'], ['fullscreenchange', 'core']]);
});

test('player.html: no sound steering while the page is hidden (the core’s sound isn’t scheduled then)', async () => {
  const html = await playerHtml();
  assert.match(html, /if \(lead == null \|\| speed > 1 \|\| E\(\)\?\.paused \|\| document\.visibilityState === 'hidden'\) \{/);
});

// ---- createWorkletSource, on a fake AudioContext ----

/** A browser's audio API, reduced to what the source touches. resume() stays pending until `settle()`. */
function fakeAudio({ failModule = false } = {}) {
  const made = [];
  class Ctx {
    constructor() {
      this.state = 'suspended';
      this.closed = false;
      this.pending = [];
      this.destination = {};
      this.audioWorklet = {
        addModule: async () => {
          if (failModule) throw new Error('no module');
        },
      };
      made.push(this);
    }
    createGain() {
      return { gain: { value: 1 }, connect: (d) => d };
    }
    resume() {
      return new Promise((res) => this.pending.push(res));
    }
    /** the browser finishes the pending resume */
    settle() {
      this.state = 'running';
      for (const r of this.pending.splice(0)) r();
      this.onstatechange?.();
    }
    async suspend() {
      this.state = 'suspended';
    }
    async close() {
      this.closed = true;
      this.state = 'closed';
    }
  }
  class Node {
    constructor() {
      this.port = {};
    }
    connect(d) {
      return { connect: () => d };
    }
  }
  const saved = { AudioContext: globalThis.AudioContext, AudioWorkletNode: globalThis.AudioWorkletNode };
  globalThis.AudioContext = Ctx;
  globalThis.AudioWorkletNode = Node;
  const restore = () => {
    for (const k of Object.keys(saved)) saved[k] === undefined ? delete globalThis[k] : (globalThis[k] = saved[k]);
  };
  return { made, restore };
}
const flush = () => new Promise((r) => setTimeout(r, 0));

test('stop() while a resume is pending leaves the context suspended once it settles', async () => {
  const audio = fakeAudio();
  try {
    const src = createWorkletSource();
    src.start(() => {});
    await flush();
    const [c] = audio.made;
    assert.equal(c.pending.length, 1, 'the build asked for a resume');
    src.stop(); // the context is not running yet, so stop() has nothing to suspend
    c.settle(); // ... and now the browser starts it
    await flush();
    assert.equal(c.state, 'suspended');
  } finally {
    audio.restore();
  }
});

test('a worklet that fails to load closes its context, and later starts do not build another', async () => {
  const audio = fakeAudio({ failModule: true });
  try {
    const src = createWorkletSource();
    src.start(() => {});
    await flush();
    assert.equal(audio.made.length, 1);
    assert.equal(audio.made[0].closed, true);
    src.stop();
    src.start(() => {});
    await flush();
    assert.equal(audio.made.length, 1, 'no second context after a failure');
  } finally {
    audio.restore();
  }
});
