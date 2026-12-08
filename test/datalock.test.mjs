// The data-folder lock: two copies of Routebound must never open the same data folder.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { acquireDataLock, LOCK_FILE, BEAT_MS } from '../server/lib/datalock.mjs';
import { ALREADY_RUNNING } from '../server/lib/portprobe.mjs';

const tmp = () => mkdtempSync(join(tmpdir(), 'rb-lock-'));
const readLock = (dir) => JSON.parse(readFileSync(join(dir, LOCK_FILE), 'utf8'));
const writeLock = (dir, o) => writeFileSync(join(dir, LOCK_FILE), JSON.stringify({ started: 0, ...o }));
const isLocked = (e) => e.code === 'ELOCKED' && e.plain === true && e.message === ALREADY_RUNNING;

test('free folder: lock file written with own pid and id', async () => {
  const dir = tmp();
  const lock = await acquireDataLock(dir);
  try {
    const f = readLock(dir);
    assert.equal(f.pid, process.pid);
    assert.equal(f.id, lock.id);
    assert.equal(lock.path, join(dir, LOCK_FILE));
  } finally { lock.release(); rmSync(dir, { recursive: true, force: true }); }
});

test('fresh beat: refuses with ELOCKED', async () => {
  const dir = tmp();
  const now = () => 1_000_000;
  writeLock(dir, { id: 'other', pid: 1, beat: now() - 5_000 });
  await assert.rejects(acquireDataLock(dir, { now, pidAlive: () => false }), isLocked);
  assert.equal(readLock(dir).id, 'other');
});

test('stale lock with a dead pid is taken over at once', async () => {
  const dir = tmp();
  const now = () => 1_000_000;
  writeLock(dir, { id: 'other', pid: 1, beat: now() - 60_000 });
  let waited = 0;
  const lock = await acquireDataLock(dir, { now, pidAlive: () => false, wait: async () => { waited++; } });
  try {
    assert.equal(waited, 0);
    assert.equal(readLock(dir).id, lock.id);
  } finally { lock.release(); }
});

test('stale beat with a live pid that beats again: refuses', async () => {
  const dir = tmp();
  const now = () => 1_000_000;
  writeLock(dir, { id: 'other', pid: 1, beat: now() - 60_000 });
  const waits = [];
  const wait = async (ms) => { waits.push(ms); writeLock(dir, { id: 'other', pid: 1, beat: now() }); };
  await assert.rejects(acquireDataLock(dir, { now, pidAlive: () => true, wait }), isLocked);
  assert.deepEqual(waits, [BEAT_MS + 2_000]);
  assert.equal(readLock(dir).id, 'other');
});

test('stale beat with a live pid that stays silent: taken over (pid reuse)', async () => {
  const dir = tmp();
  const now = () => 1_000_000;
  writeLock(dir, { id: 'other', pid: 1, beat: now() - 60_000 });
  const lock = await acquireDataLock(dir, { now, pidAlive: () => true, wait: async () => {} });
  try { assert.equal(readLock(dir).id, lock.id); } finally { lock.release(); }
});

for (const [name, text] of [['empty', ''], ['garbage', '{']]) {
  test(`unreadable lock file (${name}): taken over`, async () => {
    const dir = tmp();
    writeFileSync(join(dir, LOCK_FILE), text);
    // the file's mtime stands in for the beat, so move the clock a minute on to make it stale
    const lock = await acquireDataLock(dir, { now: () => Date.now() + 60_000, pidAlive: () => true });
    try { assert.equal(readLock(dir).id, lock.id); } finally { lock.release(); }
  });
}

test('two acquires at once: one wins, one gets ELOCKED', async () => {
  const dir = tmp();
  const r = await Promise.allSettled([acquireDataLock(dir), acquireDataLock(dir)]);
  try {
    assert.deepEqual(r.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
    assert.equal(r.find((x) => x.status === 'rejected').reason.code, 'ELOCKED');
  } finally { r.find((x) => x.status === 'fulfilled')?.value.release(); }
});

test('release deletes its own lock only', async () => {
  const dir = tmp();
  const a = await acquireDataLock(dir);
  writeLock(dir, { id: 'someone-else', pid: 1, beat: Date.now() });
  a.release();
  assert.equal(readLock(dir).id, 'someone-else');
  const b = await acquireDataLock(dir, { pidAlive: () => false, now: () => Date.now() + 60_000 });
  b.release();
  b.release(); // idempotent
  assert.equal(existsSync(join(dir, LOCK_FILE)), false);
});

test('heartbeat rewrites the beat', async () => {
  const dir = tmp();
  const lock = await acquireDataLock(dir, { beatMs: 20 });
  try {
    const first = readLock(dir).beat;
    await new Promise((r) => setTimeout(r, 120));
    assert.ok(readLock(dir).beat > first);
  } finally { lock.release(); }
});
