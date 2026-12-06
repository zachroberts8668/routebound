// The Tauri shell's window.sls (src-tauri/bridge/sls.js) keeps exactly the API of the Electron preload
// (electron/preload.cjs): the same members, each calling the matching snake_case Tauri command.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const PRELOAD = readFileSync(join(ROOT, 'electron', 'preload.cjs'), 'utf8');
const SLS = readFileSync(join(ROOT, 'src-tauri', 'bridge', 'sls.js'), 'utf8');
/** The placeholder the shell replaces with Rust's std::env::consts::OS (src-tauri/src/main.rs). */
const OS_PLACEHOLDER = '__ROUTEBOUND_OS__';
/** The event id the fake answers plugin:event|listen with. */
const LISTENER_ID = 77;

/** window.sls of the Electron preload, with a fake 'electron' that records exposeInMainWorld and the IPC calls. */
function electronSls() {
  const exposed = {};
  const calls = [];
  const ipcRenderer = {
    invoke: (...a) => {
      calls.push(['invoke', ...a]);
      return Promise.resolve();
    },
    send: (...a) => calls.push(['send', ...a]),
    on: (...a) => calls.push(['on', ...a]),
    removeListener: () => {},
  };
  const electron = { contextBridge: { exposeInMainWorld: (k, v) => { exposed[k] = v; } }, ipcRenderer };
  vm.runInNewContext(PRELOAD, { require: (m) => (m === 'electron' ? electron : null), process: { platform: 'win32' } });
  return { sls: exposed.sls, calls };
}

/** window.sls of the Tauri bridge, with a fake __TAURI_INTERNALS__ that records invoke (listen is plugin:event|listen). */
function tauriSls(os = 'windows', { reject = false, iframe = false } = {}) {
  const calls = [];
  const callbacks = new Map();
  let nextId = 1;
  const window = {
    __TAURI_INTERNALS__: {
      invoke: (cmd, args) => {
        calls.push([cmd, args === undefined ? undefined : structuredClone(args)]); // (a copy in this realm: deepEqual compares prototypes)
        if (reject) return Promise.reject(new Error(`Command ${cmd} not found`));
        if (cmd === 'plugin:event|listen') return Promise.resolve(LISTENER_ID);
        return Promise.resolve(`result of ${cmd}`);
      },
      transformCallback: (fn) => {
        const id = nextId++;
        callbacks.set(id, fn);
        return id;
      },
      unregisterCallback: (id) => callbacks.delete(id),
    },
    __TAURI_EVENT_PLUGIN_INTERNALS__: { unregisterListener: (event, id) => calls.push(['unregisterListener', event, id]) },
  };
  window.top = iframe ? {} : window;
  vm.runInNewContext(SLS.split(OS_PLACEHOLDER).join(os), { window });
  return { sls: window.sls, calls, callbacks };
}

/** The members of an object: functions by name, nested objects by their own members, other values by type. */
function shape(o) {
  const out = {};
  for (const k of Object.keys(o).sort()) {
    const v = o[k];
    out[k] = typeof v === 'function' ? 'function' : v && typeof v === 'object' ? shape(v) : typeof v;
  }
  return out;
}

test('same API as the Electron preload', () => {
  const e = electronSls().sls;
  const t = tauriSls().sls;
  assert.ok(e && t, 'both define window.sls');
  assert.deepEqual(shape(t), shape(e));
  assert.equal(t.native, true);
  for (const k of ['dataFolder', 'overview', 'update']) assert.ok(Object.keys(t[k]).length > 0, k);
});

// [method, call, command, args] – args undefined: the command takes none
const TABLE = [
  ['pickFiles', (s) => s.pickFiles({ folder: true }), 'pick_files', { opts: { folder: true } }],
  ['pickFiles', (s) => s.pickFiles(), 'pick_files', { opts: null }],
  ['reveal', (s) => s.reveal('C:\\Users\\Ana\\Routebound'), 'reveal', { path: 'C:\\Users\\Ana\\Routebound' }],
  ['openExternal', (s) => s.openExternal('https://github.com/'), 'open_external', { url: 'https://github.com/' }],
  ['appInfo', (s) => s.appInfo(), 'app_info', undefined],
  ['gpuInfo', (s) => s.gpuInfo(), 'gpu_info', undefined],
  ['relaunch', (s) => s.relaunch(), 'relaunch', undefined],
  ['setUnsaved', (s) => s.setUnsaved({ title: 'T', text: 'x', keep: 'K', quit: 'Q' }), 'set_unsaved', { info: { title: 'T', text: 'x', keep: 'K', quit: 'Q' } }],
  ['setUnsaved', (s) => s.setUnsaved(), 'set_unsaved', { info: null }],
  ['setPlaying', (s) => s.setPlaying(1), 'set_playing', { on: true }],
  ['setPlaying', (s) => s.setPlaying(), 'set_playing', { on: false }],
  ['quitReady', (s) => s.quitReady(), 'quit_ready', undefined],
  ['setMenuLabels', (s) => s.setMenuLabels({ file: 'Datei' }), 'set_menu_labels', { labels: { file: 'Datei' } }],
  ['setMenuLabels', (s) => s.setMenuLabels(), 'set_menu_labels', { labels: null }],
  ['setTitleBarColors', (s) => s.setTitleBarColors({ color: '#000000', symbolColor: '#ffffff' }), 'set_titlebar_colors', { colors: { color: '#000000', symbolColor: '#ffffff' } }],
  ['setTitleBarColors', (s) => s.setTitleBarColors(), 'set_titlebar_colors', { colors: null }],
  ['uiScale', (s) => s.uiScale(), 'ui_scale', {}],
  ['uiScale', (s) => s.uiScale(1.25), 'ui_scale', { v: 1.25 }],
  ['dataFolder.info', (s) => s.dataFolder.info(), 'data_folder', undefined],
  ['dataFolder.pick', (s) => s.dataFolder.pick('default'), 'data_folder_pick', { which: 'default' }],
  ['dataFolder.pick', (s) => s.dataFolder.pick('/somewhere'), 'data_folder_pick', { which: 'pick' }],
  ['dataFolder.apply', (s) => s.dataFolder.apply('adopt'), 'data_folder_apply', { kind: 'adopt' }],
  ['dataFolder.apply', (s) => s.dataFolder.apply('anything'), 'data_folder_apply', { kind: 'move' }],
  ['dataFolder.removeOld', (s) => s.dataFolder.removeOld(), 'data_folder_remove_old', undefined],
  ['overview.open', (s) => s.overview.open(), 'overview_open', undefined],
  ['overview.close', (s) => s.overview.close(), 'overview_close', undefined],
  ['overview.state', (s) => s.overview.state(), 'overview_state', undefined],
  ['update.state', (s) => s.update.state(), 'update_state', undefined],
  ['update.check', (s) => s.update.check(), 'update_check', undefined],
  ['update.install', (s) => s.update.install(), 'update_install', undefined],
  ['update.cancel', (s) => s.update.cancel(), 'update_cancel', undefined],
  ['update.restart', (s) => s.update.restart(), 'update_restart', undefined],
  ['update.showDownload', (s) => s.update.showDownload(), 'update_show', undefined],
];

test('methods invoke the right command', async () => {
  for (const [, call, cmd, args] of TABLE) {
    const { sls, calls } = tauriSls();
    await call(sls);
    assert.equal(calls.length, 1, `${cmd}: ${JSON.stringify(calls)}`);
    assert.equal(calls[0][0], cmd);
    assert.deepEqual(calls[0][1], args, cmd);
  }
  // every method of the preload is in the table
  const methods = [];
  const walk = (o, path) => {
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === 'function' && k !== 'on') methods.push(path + k);
      else if (v && typeof v === 'object') walk(v, `${path}${k}.`);
    }
  };
  walk(electronSls().sls, '');
  const tested = new Set(TABLE.map(([m]) => m));
  for (const m of methods) assert.ok(tested.has(m), `untested method ${m}`);
});

test('invoke-style methods answer what the command answers; send-style ones never reject', async () => {
  const { sls } = tauriSls();
  assert.equal(await sls.appInfo(), 'result of app_info');
  assert.equal(await sls.update.state(), 'result of update_state');
  const failing = tauriSls('windows', { reject: true }).sls;
  await assert.rejects(failing.appInfo());
  // Electron's ipcRenderer.send answers nothing: these must not leave an unhandled rejection behind
  for (const fn of [() => failing.setUnsaved(null), () => failing.setPlaying(true), () => failing.quitReady(), () => failing.setMenuLabels({}), () => failing.setTitleBarColors({})]) {
    assert.equal(fn(), undefined);
  }
  await new Promise((r) => setTimeout(r, 10));
});

test('on() refuses unknown channels', () => {
  const { sls, calls } = tauriSls();
  for (const bad of ['evil', 'tauri://close-requested', '', undefined, 'NAVIGATE']) {
    const off = sls.on(bad, () => {});
    assert.equal(typeof off, 'function');
    off();
  }
  assert.deepEqual(calls, []);
});

test('on() forwards an allowed channel and stops again', async () => {
  for (const ch of ['navigate', 'emu', 'menu', 'update', 'overview', 'fullscreen', 'ui-scale', 'quitting']) {
    const { sls, calls, callbacks } = tauriSls();
    const got = [];
    const off = sls.on(ch, (...a) => got.push(a));
    assert.equal(calls.length, 1, ch);
    const [cmd, args] = calls[0];
    assert.equal(cmd, 'plugin:event|listen');
    assert.equal(args.event, ch);
    assert.deepEqual(args.target, { kind: 'Any' });
    const handler = callbacks.get(args.handler);
    handler({ event: ch, id: 1, payload: 'library' });
    handler({ event: ch, id: 1, payload: null }); // emitted without a payload ('quitting')
    assert.deepEqual(got, [['library'], []]);
    await Promise.resolve();
    off();
    await new Promise((r) => setTimeout(r, 0));
    handler({ event: ch, id: 1, payload: 'late' });
    assert.deepEqual(got, [['library'], []], 'nothing after off()');
    assert.ok(calls.some(([c, a]) => c === 'plugin:event|unlisten' && a.event === ch && a.eventId === LISTENER_ID), JSON.stringify(calls));
    assert.ok(calls.some(([c, e, id]) => c === 'unregisterListener' && e === ch && id === LISTENER_ID), JSON.stringify(calls));
  }
});

test('platform', () => {
  for (const [os, platform] of [['windows', 'win32'], ['macos', 'darwin'], ['linux', 'linux']]) {
    assert.equal(tauriSls(os).sls.platform, platform, os);
  }
  assert.ok(['win32', 'darwin', 'linux'].includes(tauriSls('freebsd').sls.platform));
});

test('iframes get no window.sls (main frame only, as the preload)', () => {
  assert.equal(tauriSls('windows', { iframe: true }).sls, undefined);
});

test('window.sls cannot be replaced or changed by the page', () => {
  const { sls } = tauriSls();
  assert.ok(Object.isFrozen(sls) && Object.isFrozen(sls.update) && Object.isFrozen(sls.dataFolder) && Object.isFrozen(sls.overview));
});

// ---- the run overview window: src-tauri/bridge/overview.js as electron/overview-preload.cjs ----------------------------

const OVERVIEW_PRELOAD = readFileSync(join(ROOT, 'electron', 'overview-preload.cjs'), 'utf8');
const OVERVIEW = readFileSync(join(ROOT, 'src-tauri', 'bridge', 'overview.js'), 'utf8');

function electronOverviewSls(platform) {
  const exposed = {};
  const electron = { contextBridge: { exposeInMainWorld: (k, v) => { exposed[k] = v; } } };
  vm.runInNewContext(OVERVIEW_PRELOAD, { require: (m) => (m === 'electron' ? electron : null), process: { platform } });
  return exposed.sls;
}

function tauriOverviewSls(os, { iframe = false } = {}) {
  const window = {};
  window.top = iframe ? {} : window;
  vm.runInNewContext(OVERVIEW.split(OS_PLACEHOLDER).join(os), { window });
  return window.sls;
}

test('the overview window gets the same window.sls as the Electron overview preload – and no commands', () => {
  for (const [os, platform] of [['windows', 'win32'], ['macos', 'darwin'], ['linux', 'linux']]) {
    const t = tauriOverviewSls(os);
    assert.deepEqual({ ...t }, { ...electronOverviewSls(platform) }, os);
    assert.ok(Object.isFrozen(t));
    assert.ok(Object.values(t).every((v) => typeof v !== 'function'), 'no methods');
  }
  assert.equal(tauriOverviewSls('windows', { iframe: true }), undefined, 'not in iframes');
});

// ---- the data-move window: src-tauri/bridge/move.js as electron/maintenance-preload.cjs ---------------------------------

const MOVE_PRELOAD = readFileSync(join(ROOT, 'electron', 'maintenance-preload.cjs'), 'utf8');
const MOVE = readFileSync(join(ROOT, 'src-tauri', 'bridge', 'move.js'), 'utf8');

function electronMove() {
  const exposed = {};
  const ipcRenderer = { invoke: () => Promise.resolve(), on: () => {} };
  const electron = { contextBridge: { exposeInMainWorld: (k, v) => { exposed[k] = v; } }, ipcRenderer };
  vm.runInNewContext(MOVE_PRELOAD, { require: (m) => (m === 'electron' ? electron : null) });
  return exposed.routeboundMove;
}

/** window.routeboundMove of the Tauri bridge, with the same fake __TAURI_INTERNALS__ as tauriSls. */
function tauriMove({ iframe = false } = {}) {
  const calls = [];
  const callbacks = new Map();
  let nextId = 1;
  const window = {
    __TAURI_INTERNALS__: {
      invoke: (cmd, args) => {
        calls.push([cmd, args === undefined ? undefined : structuredClone(args)]);
        if (cmd === 'plugin:event|listen') return Promise.resolve(LISTENER_ID);
        return Promise.resolve(`result of ${cmd}`);
      },
      transformCallback: (fn) => {
        const id = nextId++;
        callbacks.set(id, fn);
        return id;
      },
    },
  };
  window.top = iframe ? {} : window;
  vm.runInNewContext(MOVE, { window });
  return { move: window.routeboundMove, calls, callbacks };
}

test('routeboundMove has the same API as maintenance-preload.cjs', async () => {
  const e = electronMove();
  const { move, calls, callbacks } = tauriMove();
  assert.ok(e && move, 'both define window.routeboundMove');
  assert.deepEqual(shape(move), shape(e));
  assert.ok(Object.isFrozen(move));
  // state() and action(name) ask the shell (src-tauri/src/commands.rs move_state / move_action), which asks the sidecar
  assert.equal(await move.state(), 'result of move_state');
  assert.equal(await move.action('keepOld'), 'result of move_action');
  await move.action(42);
  assert.deepEqual(calls, [['move_state', undefined], ['move_action', { name: 'keepOld' }], ['move_action', { name: '42' }]]);
  // onState(fn): the shell's move-state events, the state as the payload
  const got = [];
  move.onState((s) => got.push(s));
  const [cmd, args] = calls.at(-1);
  assert.equal(cmd, 'plugin:event|listen');
  assert.equal(args.event, 'move-state');
  callbacks.get(args.handler)({ event: 'move-state', id: 1, payload: { kind: 'work', phase: 'copy' } });
  assert.deepEqual(got, [{ kind: 'work', phase: 'copy' }]);
  assert.equal(tauriMove({ iframe: true }).move, undefined, 'not in iframes');
});
