import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { mkdtempSync, rmSync, existsSync, mkdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

const SIDECAR = join(dirname(fileURLToPath(import.meta.url)), '..', 'server', 'sidecar.mjs');

/** Starts the sidecar; resolves with the first stdout line and the child. */
function run(arg) {
  const child = spawn(process.execPath, [SIDECAR, arg], { stdio: ['pipe', 'pipe', 'pipe'] });
  const exited = new Promise((r) => child.once('exit', (code) => r(code)));
  let buf = '';
  const line = new Promise((resolve) => {
    child.stdout.on('data', (d) => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i >= 0) resolve(buf.slice(0, i));
    });
    child.once('exit', () => resolve(buf.split('\n')[0]));
  });
  return { child, line, exited, stdout: () => buf };
}
const opts = (appData) => JSON.stringify({ appData, toolsDir: join(appData, 'tools'), userDirs: [], port: 47390, packaged: false });
const ready = (l) => JSON.parse(l.slice('ROUTEBOUND_READY '.length));
async function stop(r) {
  r.child.stdin.end();
  const t = setTimeout(() => r.child.kill(), 5000);
  await r.exited;
  clearTimeout(t);
}
function tmp(name = 'sidecar-') {
  return mkdtempSync(join(tmpdir(), name));
}

test('prints one ready line', async () => {
  const dir = tmp();
  const r = run(opts(dir));
  try {
    const l = await r.line;
    assert.match(l, /^ROUTEBOUND_READY \{/);
    const j = ready(l);
    assert.match(j.url, /^http:\/\/127\.0\.0\.1:\d+$/);
    assert.ok(j.boot && j.boot.length >= 16);
    assert.equal(j.mode, 'normal');
    assert.equal(j.dataDir, join(dir, 'Routebound'));
    await new Promise((res) => setTimeout(res, 500)); // anything else the server prints would show up by now
    assert.equal(r.stdout().trimEnd().split('\n').length, 1, `stdout: ${r.stdout()}`);
  } finally {
    await stop(r);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('boot route sets the cookie once through the real server', async () => {
  const dir = tmp();
  const r = run(opts(dir));
  try {
    const j = ready(await r.line);
    const first = await fetch(`${j.url}/__boot?t=${j.boot}`, { redirect: 'manual' });
    assert.equal(first.status, 302);
    assert.match(first.headers.get('set-cookie'), /^sls_rt=[\w-]+; HttpOnly; SameSite=Strict; Path=\/$/);
    const second = await fetch(`${j.url}/__boot?t=${j.boot}`, { redirect: 'manual' });
    assert.equal(second.status, 403);
  } finally {
    await stop(r);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('falls back when 47390 is taken', async () => {
  const dir = tmp();
  const blocker = createServer();
  const free = await new Promise((res) => blocker.listen(47390, '127.0.0.1', () => res(true))).catch(() => false);
  // if something else already holds 47390 that is just as good for this test
  const r = run(opts(dir));
  try {
    const j = ready(await r.line);
    assert.notEqual(new URL(j.url).port, '47390');
  } finally {
    await stop(r);
    if (free) await new Promise((res) => blocker.close(res));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('exits when stdin closes', async () => {
  const dir = tmp();
  const r = run(opts(dir));
  try {
    await r.line;
    const t0 = Date.now();
    r.child.stdin.end();
    const code = await Promise.race([r.exited, new Promise((res) => setTimeout(() => res('timeout'), 3000))]);
    assert.equal(code, 0);
    assert.ok(Date.now() - t0 < 3000);
  } finally {
    r.child.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('unicode and spaces in paths', async () => {
  const dir = tmp();
  const appData = join(dir, 'Zoë Müller dir');
  const r = run(opts(appData));
  try {
    const j = ready(await r.line);
    assert.equal(j.dataDir, join(appData, 'Routebound'));
    assert.ok(existsSync(j.dataDir));
  } finally {
    await stop(r);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('bad json fails clearly', async () => {
  const r = run('{');
  const code = await r.exited;
  assert.equal(code, 1);
  assert.match(r.stdout(), /^ROUTEBOUND_FAILED \{"message":"/);
});

test('move mode answers 503 from the placeholder', async () => {
  const dir = tmp();
  const { writePointer } = await import('../server/lib/datamove.mjs');
  writePointer(dir, { move: { from: join(dir, 'a'), to: join(dir, 'b') } });
  const r = run(opts(dir));
  try {
    const j = ready(await r.line);
    assert.equal(j.mode, 'move');
    const res = await fetch(`${j.url}/anything`);
    assert.equal(res.status, 503);
    assert.deepEqual(await res.json(), { error: 'maintenance not available yet' });
  } finally {
    await stop(r);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a grant line on stdin approves what was picked in the native dialog', async () => {
  // the Tauri shell passes on the dialog's result (src-tauri/src/sidecar.rs grant): ROUTEBOUND_GRANT {paths, folder}
  const dir = tmp();
  const picked = join(dir, 'Picked ROMs');
  const other = join(dir, 'Not picked');
  mkdirSync(picked);
  mkdirSync(other);
  const r = run(opts(join(dir, 'appdata')));
  const add = (url, folder) => fetch(`${url}/api/library/folders`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-soullink': '1' }, body: JSON.stringify({ add: folder }),
  });
  try {
    const j = ready(await r.line);
    assert.equal((await add(j.url, picked)).status, 403, 'not picked yet');
    r.child.stdin.write('not a grant line\n');
    r.child.stdin.write('ROUTEBOUND_GRANT {broken\n');
    r.child.stdin.write(`ROUTEBOUND_GRANT ${JSON.stringify({ paths: [picked], folder: true })}\n`);
    let res;
    for (let i = 0; i < 50; i++) { // (stdin and HTTP are separate channels)
      res = await add(j.url, picked);
      if (res.status !== 403) break;
      await new Promise((ok) => setTimeout(ok, 20));
    }
    assert.equal(res.status, 200);
    assert.ok((await res.json()).libraryFolders.some((f) => f.endsWith('Picked ROMs')));
    assert.equal((await add(j.url, other)).status, 403, 'only what was picked');
  } finally {
    await stop(r);
    rmSync(dir, { recursive: true, force: true });
  }
});
