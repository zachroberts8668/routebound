// The run board's one-time moments (web/lib/arrivals.mjs): what presses in, when a pair lands together, and what must stay still.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { newArrivals, trackArrivals, GOLD_AFTER_LINK_MS } from '../web/lib/arrivals.mjs';

const P1 = ['enc:route-32:p1', true];
const P2 = ['enc:route-32:p2', false];
const shown = (s, look, at) => [...trackArrivals(s, look, at).keys()].sort();

test('opening a board shows nothing as new', () => {
  assert.deepEqual(shown(newArrivals(), { keys: [P1, P2], linked: ['route-32'], gold: ['route-32'] }, 0), []);
});

test('the partner’s catch completes the pair: it lands and turns gold, once', () => {
  const s = newArrivals();
  shown(s, { keys: [P1] }, 0);
  const full = { keys: [P1, P2], linked: ['route-32'], gold: ['route-32'] };
  assert.deepEqual(shown(s, full, 1000), ['enc:route-32:p2', 'gold:route-32', 'link:route-32']);
  assert.deepEqual(shown(s, full, 5000), [], 'not again on a later look');
});

test('my own catch isn’t pressed in alone, but a pair it completes is a moment too', () => {
  const s = newArrivals();
  shown(s, { keys: [] }, 0);
  assert.deepEqual(shown(s, { keys: [P1] }, 10), []);
  const s2 = newArrivals();
  shown(s2, { keys: [P2] }, 0);
  assert.deepEqual(shown(s2, { keys: [P1, P2], linked: ['route-32'] }, 10), ['link:route-32']);
});

test('the team is read later: gold follows the link, but a swap from the box much later doesn’t play', () => {
  const linked = { keys: [P1, P2], linked: ['route-32'] };
  const gold = { ...linked, gold: ['route-32'] };
  const s = newArrivals();
  shown(s, { keys: [P1] }, 0);
  shown(s, linked, 1000);
  assert.deepEqual(shown(s, gold, 9000), ['gold:route-32']);
  shown(s, linked, 20000); // into the box …
  assert.deepEqual(shown(s, gold, 21000), [], '… and back into the team');
  const late = newArrivals();
  shown(late, { keys: [P1] }, 0);
  shown(late, linked, 1000);
  assert.deepEqual(shown(late, gold, 1001 + GOLD_AFTER_LINK_MS), []);
});

test('a death taken back is no new link, and a board catching up stays still', () => {
  const s = newArrivals();
  shown(s, { keys: [P1, P2, ['pair:route-32', false]] }, 0);
  assert.deepEqual(shown(s, { keys: [P1, P2], linked: ['route-32'] }, 10), []);
  const c = newArrivals();
  shown(c, { keys: [] }, 0);
  assert.deepEqual(shown(c, { keys: [], linked: ['a', 'b', 'c'] }, 10), []);
});
