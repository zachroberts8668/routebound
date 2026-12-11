import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { trackChild, killToolChildren, liveToolChildren } from '../server/lib/toolchildren.mjs';

const forever = () => spawn(process.execPath, ['-e', 'setInterval(()=>{},1e3)'], { stdio: 'pipe' });
const exited = (c) => new Promise((res) => (c.exitCode !== null || c.signalCode ? res() : c.once('exit', res)));

test('killToolChildren ends every tracked child', async () => {
  const a = trackChild(forever());
  const b = trackChild(forever());
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(liveToolChildren(), 2);
  killToolChildren();
  await Promise.all([exited(a), exited(b)]);
  assert.equal(liveToolChildren(), 0);
});

test('a child that finished is dropped from the set', async () => {
  const c = trackChild(spawn(process.execPath, ['-e', '0'], { stdio: 'pipe' }));
  await exited(c);
  assert.equal(liveToolChildren(), 0);
  killToolChildren(); // nothing left, no throw
});

test('a child that cannot be spawned is dropped on error', async () => {
  const c = trackChild(spawn('definitely-not-a-program-routebound', [], { stdio: 'pipe' }));
  await new Promise((r) => c.once('error', r));
  assert.equal(liveToolChildren(), 0);
});
