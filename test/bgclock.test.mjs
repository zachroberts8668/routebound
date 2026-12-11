import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Pacer } from '../web/lib/pacer.mjs';
import { BgClock, STALL_MS, BG_PERIOD_MS } from '../web/lib/bgclock.mjs';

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
