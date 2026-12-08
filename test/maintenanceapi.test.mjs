// The data folder's maintenance start, shared by both desktop shells (server/lib/maintenanceapi.mjs): the data move and
// the missing folder over HTTP (the Tauri shell's sidecar), and the Settings › Games › Data folder steps.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, existsSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMaintenanceApi, createMaintenance, createDataFolder, MOVE_ACTIONS } from '../server/lib/maintenanceapi.mjs';
import { writePointer, readPointer, moveEntry } from '../server/lib/datamove.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

function tmp() {
  return mkdtempSync(join(tmpdir(), 'maint-'));
}

/** A small data folder: a config, a save, a run. */
function seed(dir) {
  mkdirSync(join(dir, 'Saves'), { recursive: true });
  mkdirSync(join(dir, 'runs', 'abcd0001'), { recursive: true });
  writeFileSync(join(dir, 'config.json'), JSON.stringify({ lang: 'en' }));
  writeFileSync(join(dir, 'Saves', '0123456789abcdef.sav'), Buffer.alloc(8192, 7));
  writeFileSync(join(dir, 'runs', 'abcd0001', 'run.json'), JSON.stringify({ id: 'abcd0001' }));
}

/** The API on a real HTTP server: { url, close }. */
async function serve(api) {
  const server = createServer(async (req, res) => {
    if (!(await api.handle(req, res))) {
      res.writeHead(404);
      res.end();
    }
  });
  await new Promise((r) => server.listen(0, '127.0.0.1', r));
  return {
    url: `http://127.0.0.1:${server.address().port}`,
    close: () => new Promise((r) => {
      server.closeAllConnections();
      server.close(r);
    }),
  };
}

/** Reads the SSE stream until `until(state)` holds; resolves with every state seen. */
async function follow(url, until, ms = 20000) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), ms);
  const res = await fetch(url, { signal: ctl.signal });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /^text\/event-stream/);
  const states = [];
  const dec = new TextDecoder();
  let buf = '';
  try {
    for await (const chunk of res.body) {
      buf += dec.decode(chunk, { stream: true });
      let i;
      while ((i = buf.indexOf('\n\n')) >= 0) {
        const ev = buf.slice(0, i);
        buf = buf.slice(i + 2);
        const data = ev.split('\n').filter((l) => l.startsWith('data: ')).map((l) => l.slice(6)).join('\n');
        if (!data) continue;
        const s = JSON.parse(data);
        states.push(s);
        if (until(s)) return states;
      }
    }
  } finally {
    clearTimeout(timer);
    ctl.abort();
  }
  return states;
}

const post = (url, body) => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });

test('move mode reports state then completes', async () => {
  const root = tmp();
  const appData = join(root, 'appdata');
  const defaultDir = join(appData, 'Routebound');
  const to = join(root, 'new place', 'Routebound');
  seed(defaultDir);
  writePointer(appData, { move: moveEntry(defaultDir, to) });
  let relaunched = 0;
  const api = createMaintenanceApi({ appData, defaultDir, relaunch: () => relaunched++, relaunchDelay: 10 });
  const s = await serve(api);
  try {
    const states = await follow(`${s.url}/move/events`, (st) => !!st.exit);
    assert.equal(states[0].kind, 'work');
    assert.equal(states[0].from, defaultDir);
    assert.equal(states[0].to, to);
    assert.equal(states[0].words.title, 'Moving your Routebound data');
    assert.ok(states.some((st) => st.kind === 'work' && st.phase === 'copy'), JSON.stringify(states.map((st) => st.phase || st.kind)));
    assert.ok(states.some((st) => st.kind === 'done'));
    assert.equal(states.at(-1).exit, 'relaunch');
    assert.equal(relaunched, 1);
    // the files are at the new place, the pointer names it, the old folder is untouched
    assert.equal(readFileSync(join(to, 'Saves', '0123456789abcdef.sav')).length, 8192);
    assert.ok(existsSync(join(to, 'runs', 'abcd0001', 'run.json')));
    assert.ok(existsSync(join(defaultDir, 'Saves', '0123456789abcdef.sav')));
    const p = readPointer(appData);
    assert.equal(p.dir, to);
    assert.equal(p.move, null);
    // the state as it is now, and no second move on another request
    const now = await (await fetch(`${s.url}/move/state`)).json();
    assert.equal(now.kind, 'done');
    assert.equal(now.exit, 'relaunch');
  } finally {
    await s.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing mode offers choices', async () => {
  const root = tmp();
  const appData = join(root, 'appdata');
  const defaultDir = join(appData, 'Routebound');
  const gone = join(root, 'a drive that is not plugged in', 'Routebound');
  writePointer(appData, { dir: gone });
  let relaunched = 0;
  let quit = 0;
  const api = createMaintenanceApi({ appData, defaultDir, relaunch: () => relaunched++, quit: () => quit++ });
  const s = await serve(api);
  try {
    const st = await (await fetch(`${s.url}/move/state`)).json();
    assert.equal(st.kind, 'missing');
    assert.equal(st.dir, gone);
    assert.deepEqual(st.choices, ['retry', 'useDefault', 'quit']);
    for (const k of ['title', 'text', 'retry', 'useDefault', 'quit']) assert.equal(typeof st.words[k], 'string', k);
    assert.ok(st.words.text.startsWith(gone));
    // still not there: the same question again
    const again = await (await post(`${s.url}/move/action`, { name: 'retry' })).json();
    assert.equal(again.kind, 'missing');
    assert.equal(again.exit, undefined);
    assert.equal(relaunched, 0);
    // the standard folder: the pointer forgets the other one, and a fresh start
    const res = await post(`${s.url}/move/action`, { name: 'useDefault' });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).exit, 'relaunch');
    assert.equal(relaunched, 1);
    assert.equal(readPointer(appData).dir, null);
    assert.equal(quit, 0);
  } finally {
    await s.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('missing mode: the folder came back – "Try again" starts again; a broken pointer is asked about too', async () => {
  const root = tmp();
  const appData = join(root, 'appdata');
  const defaultDir = join(appData, 'Routebound');
  const other = join(root, 'external', 'Routebound');
  writePointer(appData, { dir: other });
  const m = createMaintenance({ appData, defaultDir });
  assert.equal(m.state().kind, 'missing');
  seed(other); // (the drive is plugged in)
  assert.equal((await m.action('retry')).exit, 'relaunch');
  // a pointer that can't be read: no folder named, other words
  writeFileSync(join(appData, 'routebound-data-folder.json'), '{"v":1,"dir":');
  const b = createMaintenance({ appData, defaultDir });
  assert.equal(b.state().kind, 'missing');
  assert.equal(b.state().dir, null);
  assert.match(b.state().words.text, /routebound-data-folder\.json/);
  let quit = 0;
  const q = createMaintenance({ appData, defaultDir, quit: () => quit++ });
  assert.equal((await q.action('quit')).exit, 'quit');
  assert.equal(quit, 1);
  rmSync(root, { recursive: true, force: true });
});

test('unknown action is refused', async () => {
  const root = tmp();
  const appData = join(root, 'appdata');
  const defaultDir = join(appData, 'Routebound');
  writePointer(appData, { dir: join(root, 'gone') });
  const api = createMaintenanceApi({ appData, defaultDir });
  const s = await serve(api);
  try {
    for (const body of [{ name: 'evil' }, { name: '' }, {}, { name: ['retry'] }, '{broken', 'null']) {
      const res = await post(`${s.url}/move/action`, body);
      assert.equal(res.status, 400, JSON.stringify(body));
    }
    assert.equal((await fetch(`${s.url}/move/action`)).status, 405, 'only POST');
    assert.equal((await post(`${s.url}/move/state`, {})).status, 405);
    assert.deepEqual([...MOVE_ACTIONS].sort(), ['cancel', 'keepOld', 'quit', 'retry', 'stop', 'useDefault']);
  } finally {
    await s.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('the maintenance page is electron/maintenance.html, unchanged; / leads to it in the app language', async () => {
  const root = tmp();
  const appData = join(root, 'appdata');
  const defaultDir = join(appData, 'Routebound');
  seed(defaultDir);
  writeFileSync(join(defaultDir, 'config.json'), JSON.stringify({ lang: 'de' }));
  writePointer(appData, { move: moveEntry(defaultDir, join(root, 'b')) });
  const api = createMaintenanceApi({ appData, defaultDir });
  const s = await serve(api);
  try {
    const page = await fetch(`${s.url}/maintenance.html?lang=de`);
    assert.equal(page.status, 200);
    assert.match(page.headers.get('content-type'), /^text\/html/);
    assert.equal(await page.text(), readFileSync(join(ROOT, 'electron', 'maintenance.html'), 'utf8'));
    const top = await fetch(`${s.url}/`, { redirect: 'manual' });
    assert.equal(top.status, 302);
    assert.equal(top.headers.get('location'), '/maintenance.html?lang=de');
    assert.equal(api.lang, 'de');
  } finally {
    await s.close();
    rmSync(root, { recursive: true, force: true });
  }
});

test('a move that fails can be retried or called off; calling it off keeps the old folder', async () => {
  const root = tmp();
  const appData = join(root, 'appdata');
  const defaultDir = join(appData, 'Routebound');
  const to = join(root, 'new', 'Routebound');
  seed(defaultDir);
  writePointer(appData, { move: moveEntry(defaultDir, to) });
  let relaunched = 0;
  // no free space reported: the move fails before anything is copied
  const m = createMaintenance({ appData, defaultDir, relaunch: () => relaunched++, moveOptions: { free: () => 1 } });
  const seen = [];
  m.onState((st) => seen.push(st));
  await m.begin();
  assert.equal(m.state().kind, 'error');
  assert.match(m.state().error, /free space/);
  assert.equal((await m.action('cancel')).kind, 'error', 'cancel only while copying');
  await m.action('retry');
  await m.settled();
  assert.equal(m.state().kind, 'error');
  const end = await m.action('keepOld');
  assert.equal(end.exit, 'relaunch');
  assert.equal(relaunched, 1);
  assert.equal(m.finished(), true);
  assert.equal(readPointer(appData).move, null);
  assert.equal(readPointer(appData).dir, null);
  assert.ok(seen.length >= 3);
  assert.equal((await m.action('retry')).exit, 'relaunch', 'nothing more once finished');
  rmSync(root, { recursive: true, force: true });
});

// ---- Settings › Games › Data folder (the steps both shells' handlers take) ------------------------------------------

test('data folder: check a place, apply schedules the move, a quit called off puts the pointer back', async () => {
  const root = tmp();
  const appData = join(root, 'appdata');
  const defaultDir = join(appData, 'Routebound');
  seed(defaultDir);
  const df = createDataFolder({ appData, defaultDir, dataDir: defaultDir });
  const info = df.info();
  assert.deepEqual({ ...info, oldCopy: null }, { available: true, dir: defaultDir, defaultDir, isDefault: true, oldCopy: null });
  assert.deepEqual(df.apply('move', () => null), { ok: false, reason: 'nothing' }, 'nothing checked yet');
  const picked = join(root, 'empty');
  mkdirSync(picked);
  const r = await df.check(picked);
  assert.equal(r.ok, true);
  assert.equal(r.to, picked);
  assert.ok(r.need > 0 && r.files === 3);
  assert.deepEqual(df.apply('adopt', () => null), { ok: false, reason: 'nothing' }, 'only the kind that was checked');
  assert.deepEqual(df.apply('move', () => 'game'), { ok: false, reason: 'game' }, 'never while a game runs');
  assert.deepEqual(df.apply('move', () => null), { ok: true });
  const p = readPointer(appData);
  assert.equal(p.move.from, defaultDir);
  assert.equal(p.move.to, picked);
  assert.deepEqual(df.apply('move', () => null), { ok: false, reason: 'nothing' }, 'applied once');
  df.unapply();
  assert.equal(readPointer(appData).move, null);
  // a folder with Routebound data in it: offered to use as it is
  const other = join(root, 'other');
  seed(other);
  assert.deepEqual(await df.check(other), { ok: false, reason: 'hasData', to: other });
  assert.deepEqual(df.apply('adopt', () => null), { ok: true });
  assert.equal(readPointer(appData).dir, other);
  // a fresh pick forgets the last checked place
  await df.check(picked);
  df.forget();
  assert.deepEqual(df.apply('move', () => null), { ok: false, reason: 'nothing' });
  assert.deepEqual(await df.removeOld(), { ok: false, reason: 'noOldCopy' });
  const own = createDataFolder({ appData, defaultDir, dataDir: defaultDir, ownDir: true });
  assert.equal(own.info().available, false);
  assert.deepEqual(await own.check(picked), { ok: false, reason: 'ownDir' });
  rmSync(root, { recursive: true, force: true });
});

test('the move state carries the words of "stop the move?" – the shell asks it before Cancel', () => {
  const root = tmp();
  const appData = join(root, 'appdata');
  const defaultDir = join(appData, 'Routebound');
  seed(defaultDir);
  const m = createMaintenance({ appData, defaultDir, start: { mode: 'move', move: { from: defaultDir, to: join(root, 'b') } } });
  const w = m.state().words;
  assert.deepEqual([w.stop, w.goOn, w.stopTitle], ['Stop the move', 'Keep copying', 'Stop moving your data?']);
  assert.equal(m.lang, 'en');
  rmSync(root, { recursive: true, force: true });
});

test('createMaintenance throws on a start mode that is neither move nor missing', () => {
  assert.throws(() => createMaintenance({ appData: '.', defaultDir: '.', start: { mode: 'normal' } }), /unknown start mode/);
});
