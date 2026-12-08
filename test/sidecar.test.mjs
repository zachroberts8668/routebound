import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { get as httpGet } from 'node:http';
import { mkdtempSync, rmSync, existsSync, mkdirSync, writeFileSync, readFileSync } from 'node:fs';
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
/** The status of a GET with another Host header (fetch can't set one). */
function statusWithHost(url, host, headers = {}) {
  return new Promise((resolve, reject) => {
    httpGet(url, { headers: { ...headers, host } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    }).on('error', reject);
  });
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
  // (it reads what comes in – and so sees the probe hang up, server/lib/portprobe.mjs – but never answers)
  const blocker = createServer((socket) => socket.resume());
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

test('exits on a quit line with stdin still open, in normal and missing mode', async () => {
  // the Tauri shell asks it to leave this way and keeps the child (and its process handle) until it is gone
  // (src-tauri/src/sidecar.rs stop)
  for (const missing of [false, true]) {
    const dir = tmp();
    if (missing) {
      const { writePointer } = await import('../server/lib/datamove.mjs');
      writePointer(dir, { dir: join(dir, 'gone') });
    }
    const r = run(opts(dir));
    try {
      assert.equal(ready(await r.line).mode, missing ? 'missing' : 'normal');
      r.child.stdin.write('ROUTEBOUND_GRANT {broken\n');
      r.child.stdin.write('ROUTEBOUND_QU');
      r.child.stdin.write('IT\n'); // (a line may come in two pieces)
      const code = await Promise.race([r.exited, new Promise((res) => setTimeout(() => res('timeout'), 3000))]);
      assert.equal(code, 0, missing ? 'missing mode' : 'normal mode');
    } finally {
      r.child.kill();
      rmSync(dir, { recursive: true, force: true });
    }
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

test('move mode: the maintenance page behind the boot cookie, its API for the shell', async () => {
  const dir = tmp();
  const { writePointer, moveEntry } = await import('../server/lib/datamove.mjs');
  // nothing to move (the old folder isn't there): the move stops at its first step, with an error to show
  writePointer(dir, { move: moveEntry(join(dir, 'a'), join(dir, 'b')) });
  const r = run(opts(dir));
  try {
    const j = ready(await r.line);
    assert.equal(j.mode, 'move');
    assert.ok(j.shell && j.shell.length >= 16 && j.shell !== j.boot);
    const shell = { 'x-routebound-shell': j.shell, 'x-soullink': '1' };
    // nothing without the window's cookie or the shell's token
    assert.equal((await fetch(`${j.url}/maintenance.html`)).status, 403);
    assert.equal((await fetch(`${j.url}/move/state`)).status, 403);
    assert.equal((await fetch(`${j.url}/move/state`, { headers: { 'x-routebound-shell': 'wrong' } })).status, 403);
    // the shell's token: the state (and the move starts)
    const st = await fetch(`${j.url}/move/state`, { headers: shell });
    assert.equal(st.status, 200);
    assert.equal((await st.json()).from, join(dir, 'a'));
    // the window: /__boot once, then the page
    const boot = await fetch(`${j.url}/__boot?t=${j.boot}`, { redirect: 'manual' });
    assert.equal(boot.status, 302);
    const cookie = boot.headers.get('set-cookie').split(';')[0];
    assert.match(cookie, /^sls_rt=[\w-]+$/);
    assert.equal((await fetch(`${j.url}/__boot?t=${j.boot}`, { redirect: 'manual' })).status, 403, 'single use');
    const top = await fetch(`${j.url}/`, { headers: { cookie }, redirect: 'manual' });
    assert.equal(top.status, 302);
    assert.match(top.headers.get('location'), /^\/maintenance\.html\?lang=[a-z]{2}$/);
    const page = await fetch(`${j.url}/maintenance.html`, { headers: { cookie } });
    assert.equal(page.status, 200);
    assert.match(await page.text(), /window\.routeboundMove\.onState\(render\)/);
    // the cookie from another site's page is not enough (Sec-Fetch-Site), and another host name never
    assert.equal((await fetch(`${j.url}/move/state`, { headers: { cookie, 'sec-fetch-site': 'same-site' } })).status, 403);
    assert.equal((await fetch(`${j.url}/move/action`, { method: 'POST', headers: { cookie }, body: '{"name":"retry"}' })).status, 403, 'POST needs the app header');
    assert.equal(await statusWithHost(`${j.url}/maintenance.html`, 'evil.example', { cookie }), 403, 'DNS rebinding');
    assert.equal((await fetch(`${j.url}/nothing`, { headers: shell })).status, 404);
    const bad = await fetch(`${j.url}/move/action`, { method: 'POST', headers: { ...shell, 'content-type': 'application/json' }, body: '{"name":"evil"}' });
    assert.equal(bad.status, 400);
  } finally {
    await stop(r);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('missing mode reports no data folder; the shell routes need the shell token', async () => {
  const dir = tmp();
  const { writePointer } = await import('../server/lib/datamove.mjs');
  writePointer(dir, { dir: join(dir, 'gone') });
  const r = run(opts(dir));
  try {
    const j = ready(await r.line);
    assert.equal(j.mode, 'missing');
    assert.equal(j.dataDir, '');
    const st = await (await fetch(`${j.url}/move/state`, { headers: { 'x-routebound-shell': j.shell } })).json();
    assert.equal(st.kind, 'missing');
  } finally {
    await stop(r);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normal mode: the data folder routes answer the shell only', async () => {
  const dir = tmp();
  const r = run(opts(dir));
  try {
    const j = ready(await r.line);
    assert.ok(j.shell && j.shell !== j.boot);
    assert.equal((await fetch(`${j.url}/__shell/data-folder`)).status, 403);
    assert.equal((await fetch(`${j.url}/__shell/data-folder`, { headers: { 'x-routebound-shell': j.boot } })).status, 403);
    const shell = { 'x-routebound-shell': j.shell, 'x-soullink': '1', 'content-type': 'application/json' };
    const info = await (await fetch(`${j.url}/__shell/data-folder`, { headers: shell })).json();
    assert.equal(info.dir, join(dir, 'Routebound'));
    assert.equal(info.isDefault, true);
    const nothing = await (await fetch(`${j.url}/__shell/data-folder/apply`, { method: 'POST', headers: shell, body: '{"kind":"move","playing":false}' })).json();
    assert.deepEqual(nothing, { ok: false, reason: 'nothing' });
    const cancelled = await (await fetch(`${j.url}/__shell/data-folder/pick`, { method: 'POST', headers: shell, body: '{"cancelled":true}' })).json();
    assert.deepEqual(cancelled, { ok: false, reason: 'cancelled' });
  } finally {
    await stop(r);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('normal mode: /__shell/config is for the shell, sets overviewBounds and keeps the other keys', async () => {
  const dir = tmp();
  const r = run(opts(dir));
  try {
    const j = ready(await r.line);
    const post = (headers, body) => fetch(`${j.url}/__shell/config`, { method: 'POST', headers: { 'x-soullink': '1', 'content-type': 'application/json', ...headers }, body: JSON.stringify(body) });
    const bounds = { x: 10, y: 20, width: 800, height: 600 };
    assert.equal((await post({}, { key: 'overviewBounds', value: bounds })).status, 403);
    assert.equal((await post({ 'x-routebound-shell': j.boot }, { key: 'overviewBounds', value: bounds })).status, 403);
    const shell = { 'x-routebound-shell': j.shell };
    const lang = await post(shell, { key: 'lang', value: 'de' });
    assert.equal(lang.status, 400);
    assert.deepEqual(await lang.json(), { error: 'key not allowed' });
    // a setting the page saved just before is still there afterwards
    const boot = await fetch(`${j.url}/__boot?t=${j.boot}`, { redirect: 'manual' });
    const cookie = boot.headers.get('set-cookie').split(';')[0];
    const saved = await fetch(`${j.url}/api/config`, { method: 'POST', headers: { cookie, 'x-soullink': '1', 'content-type': 'application/json' }, body: '{"lang":"de"}' });
    assert.equal(saved.status, 200);
    const ok = await post(shell, { key: 'overviewBounds', value: bounds });
    assert.equal(ok.status, 200);
    assert.deepEqual(await ok.json(), { ok: true });
    const config = JSON.parse(readFileSync(join(dir, 'Routebound', 'config.json'), 'utf8'));
    assert.equal(config.lang, 'de');
    assert.deepEqual(config.overviewBounds, bounds);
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

// ---- Routebound already on the fixed port (the Electron build on the same data folder) ------------------------------

/** An HTTP server on a free port answering every request with `answer(req, res)`; resolves with { port, close }. */
async function httpOn(answer) {
  const { createServer: createHttp } = await import('node:http');
  const server = createHttp(answer);
  await new Promise((res) => server.listen(0, '127.0.0.1', res));
  return { port: server.address().port, close: () => new Promise((res) => { server.closeAllConnections?.(); server.close(res); }) };
}
const optsOn = (appData, port) => JSON.stringify({ appData, toolsDir: join(appData, 'tools'), userDirs: [], port, packaged: false });

test('Routebound already on the port: the start fails with "already running"', async () => {
  const dir = tmp();
  // answers as Routebound's open stream API does (server/lib/streamapi.mjs GET /api/v1/legendaries)
  const fake = await httpOn((req, res) => {
    res.writeHead(req.url === '/api/v1/legendaries' ? 200 : 404, { 'content-type': 'application/json' });
    res.end(req.url === '/api/v1/legendaries' ? '{"legendary":[144,145],"mythical":[151]}' : '{}');
  });
  const r = run(optsOn(dir, fake.port));
  try {
    assert.equal(await r.exited, 1);
    const l = r.stdout().trimEnd();
    assert.match(l, /^ROUTEBOUND_FAILED \{/);
    assert.match(JSON.parse(l.slice('ROUTEBOUND_FAILED '.length)).message, /Routebound is already running/);
    // the lock was taken before the port failed: a failed start must give it back
    assert.equal(existsSync(join(dir, 'Routebound', 'routebound.lock')), false, 'lock released on a failed start');
  } finally {
    r.child.kill();
    await fake.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a foreign program on the port: the random-port fallback, silently', async () => {
  const dir = tmp();
  const foreign = await httpOn((req, res) => {
    res.writeHead(200, { 'content-type': 'text/html' });
    res.end('<h1>someone else</h1>');
  });
  // and one that accepts the connection but never answers (the probe gives up after its timeout)
  const mute = createServer((socket) => socket.resume());
  await new Promise((res) => mute.listen(0, '127.0.0.1', res));
  const runs = [];
  try {
    for (const port of [foreign.port, mute.address().port]) {
      const r = run(optsOn(join(dir, String(port)), port));
      runs.push(r);
      const l = await r.line;
      assert.match(l, /^ROUTEBOUND_READY \{/, `port ${port}: ${l}`);
      assert.notEqual(new URL(ready(l).url).port, String(port));
    }
  } finally {
    for (const r of runs) await stop(r);
    await foreign.close();
    await new Promise((res) => mute.close(res));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the probe recognises a real sidecar, normal and maintenance mode, and nothing else', async () => {
  const { routeboundAt } = await import('../server/lib/portprobe.mjs');
  const { writePointer } = await import('../server/lib/datamove.mjs');
  const dir = tmp();
  const normal = run(optsOn(join(dir, 'a'), 0));
  mkdirSync(join(dir, 'b'));
  writePointer(join(dir, 'b'), { dir: join(dir, 'gone') });
  const missing = run(optsOn(join(dir, 'b'), 0));
  const other = await httpOn((req, res) => {
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{"ok":true}');
  });
  try {
    const n = ready(await normal.line);
    const m = ready(await missing.line);
    assert.equal(m.mode, 'missing');
    assert.equal(await routeboundAt(Number(new URL(n.url).port)), true, 'the app server');
    assert.equal(await routeboundAt(Number(new URL(m.url).port)), true, 'the maintenance server');
    assert.equal(await routeboundAt(other.port), false, 'another JSON server');
    // a second sidecar on the first one's port: already running
    const second = run(optsOn(join(dir, 'a'), Number(new URL(n.url).port)));
    assert.equal(await second.exited, 1);
    assert.match(second.stdout(), /Routebound is already running/);
  } finally {
    await stop(normal);
    await stop(missing);
    await other.close();
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the data folder lock (server/lib/datalock.mjs) ------------------------------------------------------------------

test('second sidecar on the same appData but another port: ALREADY_RUNNING', async () => {
  const dir = tmp();
  const first = run(optsOn(dir, 0));
  try {
    const j = ready(await first.line);
    const second = run(optsOn(dir, 0));
    assert.equal(await second.exited, 1);
    const l = await second.line;
    assert.match(l, /^ROUTEBOUND_FAILED/);
    assert.match(l, /already running/i);
    assert.equal((await fetch(`${j.url}/__boot?t=wrong`, { redirect: 'manual' })).status, 403, 'the first one still answers');
  } finally {
    await stop(first);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the lock is released when the shell goes away', async () => {
  const dir = tmp();
  const first = run(optsOn(dir, 0));
  try {
    ready(await first.line);
    const lock = join(dir, 'Routebound', 'routebound.lock');
    assert.ok(existsSync(lock), 'held while running');
    first.child.stdin.end();
    assert.equal(await first.exited, 0);
    assert.equal(existsSync(lock), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a stale lock (dead pid) does not block a start', async () => {
  const dir = tmp();
  mkdirSync(join(dir, 'Routebound'), { recursive: true });
  writeFileSync(join(dir, 'Routebound', 'routebound.lock'), JSON.stringify({ id: 'x', pid: 2147483646, beat: 0, started: 0 }));
  const r = run(optsOn(dir, 0));
  try {
    assert.match(await r.line, /^ROUTEBOUND_READY/);
  } finally {
    await stop(r);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('a move start locks the folder the move comes from', async () => {
  const dir = tmp();
  const { writePointer, moveEntry } = await import('../server/lib/datamove.mjs');
  const from = join(dir, 'a');
  mkdirSync(from);
  writePointer(dir, { move: moveEntry(from, join(dir, 'b')) });
  const r = run(optsOn(dir, 0));
  try {
    assert.equal(ready(await r.line).mode, 'move');
    assert.ok(existsSync(join(from, 'routebound.lock')));
    r.child.stdin.end();
    assert.equal(await r.exited, 0);
    assert.equal(existsSync(join(from, 'routebound.lock')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('an archive unpacked on the worker thread writes nothing to stdout', async () => {
  const dir = tmp('sidecar-arch-');
  const fixture = join(dirname(SIDECAR), '..', 'test', 'fixtures', '7z', 'lzma1.7z');
  const archive = new URL('../server/lib/archive.mjs', import.meta.url).href;
  const code = `import(${JSON.stringify(archive)}).then((m) => m.extractArchiveAsync(${JSON.stringify(fixture)}, ${JSON.stringify(join(dir, 'out'))})).then((w) => process.stderr.write('written ' + w.length))`;
  const child = spawn(process.execPath, ['-e', code], { stdio: ['ignore', 'pipe', 'pipe'] });
  let out = '';
  let err = '';
  child.stdout.on('data', (d) => (out += d));
  child.stderr.on('data', (d) => (err += d));
  try {
    assert.equal(await new Promise((r) => child.once('exit', r)), 0, err);
    assert.match(err, /written 4/);
    assert.equal(out, '', 'stdout stays empty');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
