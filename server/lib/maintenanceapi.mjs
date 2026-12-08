// The data folder's maintenance, shared by both desktop shells (ruling P1-3: the data folder is Node's, one
// implementation). server/lib/datamove.mjs has the how; this is the flow around it:
//
// - createMaintenance: the start that moves the data folder (its state – plan, copy, check, switch – and the player's
//   choices: try again, keep the old folder, stop), or the one that finds the data folder missing (try again, use the
//   standard folder, quit). electron/maintenance.mjs shows it in an Electron window and native dialogs.
// - createMaintenanceApi: the same over HTTP for the Tauri shell's sidecar (server/sidecar.mjs): GET /move/state, the
//   states as server-sent events on GET /move/events, POST /move/action {name}, and the page electron/maintenance.html
//   (unchanged). The sidecar puts its gate in front (host, boot cookie or the shell's token).
// - createDataFolder: Settings › Games › Data folder – what the folder is, checking a new place, scheduling the move
//   for the next start (and taking it back when that quit is called off), removing the old copy. electron/main.mjs and
//   the sidecar's shell routes (src-tauri/src/commands.rs data_folder_*) both use it.
import { readFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  performMove, cancelMove, writePointer, readPointer, isDataFolder, movedAway, forgetMovedAway, startMode, targetFor, planCopy,
  freeSpace, oldCopyInfo, removeOldCopy, moveEntry, onFatDrive, largestFile, FAT_MAX, HEADROOM, POINTER_FILE,
} from './datamove.mjs';
import { samePath } from './fsutil.mjs';
import { appLang, textsFor } from '../../electron/texts.mjs';
import { moveWords, stopWords, moveErrorText, missingWords } from '../../shared/movetexts.mjs';
import { sizeText } from '../../shared/sizes.mjs';

const here = dirname(fileURLToPath(import.meta.url));
const I18N = join(here, '..', '..', 'web', 'i18n');
/** The data-move window's page (served unchanged). */
export const MAINTENANCE_HTML = join(here, '..', '..', 'electron', 'maintenance.html');
/** Every choice a shell may send. Which one counts depends on the state (others change nothing). */
export const MOVE_ACTIONS = new Set(['retry', 'keepOld', 'cancel', 'stop', 'useDefault', 'quit']);

/** The system's language as Node sees it (Electron passes app.getLocale() instead). */
function systemLocale() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().locale || '';
  } catch {
    return '';
  }
}

/** The language of the data folder being moved (its config), else the system's. */
function langOf(dir, locale) {
  let cfg = {};
  try {
    cfg = JSON.parse(readFileSync(join(dir, 'config.json'), 'utf8')) || {};
  } catch {
    cfg = {};
  }
  return appLang(cfg.lang, locale);
}

/**
 * The maintenance start of `start` (server/lib/datamove.mjs startMode: { mode: 'move', move } or { mode: 'missing', dir }).
 * → { mode, lang, state(), onState(fn) → off, begin(), action(name) → state, finished(), settled() }.
 *
 * state(): move – { kind: 'work' | 'error' | 'done', phase, done, total, doneText, totalText, error, words, from, to } (words:
 * the window's, and stop / goOn / stopTitle / stopText for the question before a move is stopped);
 * missing – { kind: 'missing', dir (null: the pointer can't be read), choices, words }. Once the start is over it also
 * carries `exit: 'relaunch' | 'quit'` – the shell starts again (`relaunch()` is called) or quits (`quit()`).
 * A move begins with begin() (the window is up); the questions before Cancel and closing the window are the shell's.
 */
export function createMaintenance({ appData, defaultDir, start = startMode({ appData, defaultDir }), locale = systemLocale(), relaunch = () => {}, quit = () => {}, relaunchDelay = 900, moveOptions = {} }) {
  const listeners = new Set();
  let state;
  let finished = false;
  const view = () => {
    const v = { ...state };
    if (v.kind === 'work' && v.total) {
      v.doneText = sizeText(v.done, lang);
      v.totalText = sizeText(v.total, lang);
    }
    return v;
  };
  const show = (patch) => {
    state = { ...state, ...patch };
    const v = view();
    for (const fn of listeners) {
      try {
        fn(v);
      } catch (e) {
        console.warn('[move] a state listener failed:', e?.message);
      }
    }
  };
  const end = (exit) => {
    finished = true;
    show({ exit });
    (exit === 'quit' ? quit : relaunch)();
  };

  let lang;
  let t;
  if (start.mode !== 'move' && start.mode !== 'missing') throw new Error(`createMaintenance: unknown start mode ${JSON.stringify(start.mode)}`);
  if (start.mode === 'move') {
    const { move } = start;
    lang = langOf(move.from, locale);
    t = textsFor(lang, I18N);
    // (the words of the question before Cancel or closing the window too: the shell asks it)
    state = { kind: 'work', phase: 'plan', words: { ...moveWords(t), ...stopWords(t) }, from: move.from, to: move.to };
    let controller = null;
    let running = null; // the move under way (a promise)
    let begun = false;
    const run = async () => {
      controller = new AbortController();
      show({ kind: 'work', phase: 'plan', done: 0, total: 0, error: null });
      try {
        await performMove({ ...moveOptions, appData, defaultDir, from: move.from, to: move.to, anchor: move.anchor || null, dev: move.dev || '', signal: controller.signal, onProgress: (p) => show({ kind: 'work', ...p }) });
        finished = true;
        show({ kind: 'done' });
        setTimeout(() => end('relaunch'), relaunchDelay);
      } catch (e) {
        if (e?.code === 'cancelled') return;
        console.warn('[move] failed:', e?.code, e?.sys || '', e?.message);
        show({ kind: 'error', error: moveErrorText(t, e, lang) });
      }
    };
    const keepOld = async () => {
      controller?.abort();
      await running?.catch(() => {}); // (the file being copied right now is finished first – then nothing is left behind)
      await cancelMove({ appData, from: move.from, to: move.to }).catch((e) => console.warn('[move] cleaning up the copy:', e?.message));
      end('relaunch');
    };
    return {
      mode: 'move',
      lang,
      state: view,
      onState: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
      finished: () => finished,
      /** Starts the move (once). Resolves when this first run is over. */
      begin() {
        if (!begun) {
          begun = true;
          running = run();
        }
        return running;
      },
      /** Resolves once the run under way (a retry's too) is over. */
      settled: () => Promise.resolve(running).catch(() => {}),
      async action(name) {
        if (finished) return view();
        if (name === 'retry' && state.kind === 'error') running = run();
        else if (name === 'keepOld' && state.kind === 'error') await keepOld();
        else if (name === 'cancel' && state.kind === 'work') await keepOld();
        else if (name === 'stop') await keepOld(); // (the window closed: in any state)
        return view();
      },
    };
  }

  // the chosen data folder isn't there (an external drive that isn't plugged in, a folder deleted by hand), or the
  // pointer can't be read (`dir` null)
  const dir = start.dir ?? null;
  lang = appLang(null, locale);
  t = textsFor(lang, I18N);
  // (the standard folder may still hold the copy from before the move – out of date: said before it's chosen)
  const stale = !!movedAway(defaultDir);
  state = { kind: 'missing', dir, choices: ['retry', 'useDefault', 'quit'], words: missingWords(t, { dir, pointerFile: join(appData, POINTER_FILE), stale }) };
  return {
    mode: 'missing',
    lang,
    state: view,
    onState: (fn) => (listeners.add(fn), () => listeners.delete(fn)),
    finished: () => finished,
    begin: () => Promise.resolve(),
    settled: () => Promise.resolve(),
    async action(name) {
      if (finished) return view();
      if (name === 'retry') {
        if (dir === null ? !readPointer(appData).broken : isDataFolder(dir)) end('relaunch');
      } else if (name === 'useDefault') {
        const p = readPointer(appData);
        writePointer(appData, { dir: null, previous: p.previous, move: null });
        forgetMovedAway(defaultDir); // (it's the folder in use now)
        end('relaunch');
      } else if (name === 'quit') end('quit');
      return view();
    },
  };
}

// ---- over HTTP (the Tauri shell's sidecar) ------------------------------------------------------------------------------

/** Answers with a JSON body (never cached). Also used by server/sidecar.mjs. */
export function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** The request's JSON body (at most `limit` bytes), or undefined when it isn't JSON. */
export async function jsonBody(req, limit = 64 * 1024) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) return undefined;
    chunks.push(c);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return undefined;
  }
}

/**
 * The maintenance start over HTTP: `handle(req, res)` answers its routes (→ true) and leaves the rest (→ false):
 * GET /move/state, GET /move/events (server-sent events: the state now, then every change), POST /move/action {name}
 * (400 for an unknown name; → the state after it), GET /maintenance.html and GET / (→ the page in the app language).
 * The first state or events request begins the move. Options as createMaintenance; → { handle, lang, maintenance, close }.
 */
export function createMaintenanceApi(opts) {
  const m = createMaintenance(opts);
  const streams = new Set();
  m.onState((s) => {
    const msg = `data: ${JSON.stringify(s)}\n\n`;
    for (const res of streams) res.write(msg);
  });

  async function handle(req, res) {
    let path;
    try {
      path = new URL(req.url, 'http://localhost').pathname;
    } catch {
      return false;
    }
    const routes = ['/move/state', '/move/events', '/move/action', '/maintenance.html', '/'];
    if (!routes.includes(path)) return false;
    const want = path === '/move/action' ? 'POST' : 'GET';
    if (req.method !== want && !(want === 'GET' && req.method === 'HEAD')) {
      res.writeHead(405, { Allow: want, 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Method Not Allowed');
      return true;
    }
    if (path === '/') {
      res.writeHead(302, { Location: `/maintenance.html?lang=${m.lang}`, 'Cache-Control': 'no-store' });
      res.end();
      return true;
    }
    if (path === '/maintenance.html') {
      let html;
      try {
        html = readFileSync(MAINTENANCE_HTML);
      } catch (e) {
        send(res, 500, { error: `maintenance page missing: ${e.message}` });
        return true;
      }
      res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
      res.end(req.method === 'HEAD' ? undefined : html);
      return true;
    }
    if (path === '/move/state') {
      m.begin();
      send(res, 200, m.state());
      return true;
    }
    if (path === '/move/events') {
      m.begin();
      res.writeHead(200, { 'Content-Type': 'text/event-stream; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'keep-alive', 'X-Accel-Buffering': 'no' });
      res.write(`data: ${JSON.stringify(m.state())}\n\n`);
      streams.add(res);
      res.on('close', () => streams.delete(res));
      return true;
    }
    // POST /move/action
    const body = await jsonBody(req);
    const name = body && typeof body === 'object' ? body.name : undefined;
    if (typeof name !== 'string' || !MOVE_ACTIONS.has(name)) {
      send(res, 400, { error: 'unknown action', code: 'badRequest' });
      return true;
    }
    send(res, 200, await m.action(name));
    return true;
  }

  return {
    handle,
    lang: m.lang,
    maintenance: m,
    close() {
      for (const res of streams) res.end();
      streams.clear();
    },
  };
}

// ---- Settings › Games › Data folder --------------------------------------------------------------------------------------

/**
 * The steps behind Settings › Games › Data folder: the page asks what the folder is, a new place is picked in the native
 * dialog (the page never hands in a path – the shell passes the dialog's result to check()), and apply() acts only on
 * the place checked last; the move itself happens on the next start. `ownDir`: a data folder given on the command line
 * (Electron's --user-data-dir) – nothing to move then.
 */
export function createDataFolder({ appData, defaultDir, dataDir, ownDir = false }) {
  let target = null; // { kind: 'move' | 'adopt', to } – the last checked place, the only one apply() acts on
  let scheduled = null; // the pointer as it was before apply() changed it (a quit that's called off puts it back)
  return {
    info: () => ({
      available: !ownDir,
      dir: dataDir,
      defaultDir,
      isDefault: samePath(dataDir, defaultDir),
      oldCopy: ownDir ? null : oldCopyInfo(dataDir),
    }),
    /** A new pick begins (or was cancelled): the place checked before no longer counts. */
    forget() {
      target = null;
    },
    /** Checks `picked` (a folder from the native dialog, or the standard folder): → { ok, reason, to, need, free, files }. */
    async check(picked) {
      target = null;
      if (ownDir) return { ok: false, reason: 'ownDir' };
      const t = targetFor({ from: dataDir, picked });
      if (t.reason === 'hasData') {
        target = { kind: 'adopt', to: t.to };
        return { ok: false, reason: 'hasData', to: t.to };
      }
      if (!t.ok) return { ok: false, reason: t.reason, to: t.to };
      const plan = await planCopy(dataDir);
      // a FAT32 drive takes no file over 4 GB – a 3DS game often is
      if (largestFile(plan) > FAT_MAX && onFatDrive(t.to) === true) return { ok: false, reason: 'tooBig', to: t.to };
      const free = freeSpace(t.to);
      const fits = free == null || free >= plan.bytes + HEADROOM;
      if (fits) target = { kind: 'move', to: t.to };
      return { ok: fits, reason: fits ? null : 'space', to: t.to, need: plan.bytes, free, files: plan.files.length };
    },
    /**
     * Puts the checked place in the pointer – the move (or the switch to a folder that has Routebound data) happens on the
     * next start, which the shell begins when this answers ok. `busy()` → null, or why not now ('game', 'emulator', …).
     */
    apply(kind, busy) {
      const t = target;
      if (!t || t.kind !== kind) return { ok: false, reason: 'nothing' };
      const why = busy();
      if (why) return { ok: false, reason: why };
      const p = readPointer(appData);
      scheduled = p;
      if (t.kind === 'move') writePointer(appData, { dir: p.dir, previous: p.previous, move: moveEntry(dataDir, t.to) });
      else {
        writePointer(appData, { dir: samePath(t.to, defaultDir) ? null : t.to, previous: null, move: null });
        forgetMovedAway(t.to);
      }
      target = null;
      return { ok: true };
    },
    /** The quit that apply() began was called off: the pointer as it was (the folder stays as it is). */
    unapply() {
      if (!scheduled) return;
      writePointer(appData, scheduled);
      scheduled = null;
    },
    /** Removes what moves left behind (server/lib/datamove.mjs removeOldCopy). */
    async removeOld() {
      if (ownDir || !oldCopyInfo(dataDir)) return { ok: false, reason: 'noOldCopy' };
      const r = await removeOldCopy({ dataDir, appData });
      return { ok: true, ...r };
    },
  };
}
