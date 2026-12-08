#!/usr/bin/env node
// The Tauri shell's server process: `node server/sidecar.mjs '<json>'` with { appData, toolsDir, userDirs, port, packaged }.
// Prints exactly one line on stdout – `ROUTEBOUND_READY {url, boot, shell, mode, dataDir}` or, on a fatal error,
// `ROUTEBOUND_FAILED {message}` (exit 1) – and exits 0 shortly after its stdin closes (the shell going away).
// The shell opens `<url>/__boot?t=<boot>` once in its window to get the renderer cookie (server/lib/boot.mjs). `shell`
// is the shell's own secret for the routes only it may call (header x-routebound-shell): the data folder (normal mode)
// and the maintenance API (move / missing mode). Only the shell reads this pipe; nothing ever serves either secret.
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdirSync, existsSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { join } from 'node:path';
import { startMode } from './lib/datamove.mjs';
import { createMaintenanceApi, createDataFolder } from './lib/maintenanceapi.mjs';
import { createBoot } from './lib/boot.mjs';
import { hostAllowed, apiRequestError, hasRendererCookie, sameSecret } from './lib/guard.mjs';
import { routeboundAt, ALREADY_RUNNING } from './lib/portprobe.mjs';
import { acquireDataLock } from './lib/datalock.mjs';

// stdout carries exactly one line (the ready or failed line): anything the server logs through console.log / info /
// debug (e.g. server/lib/upgrade.mjs on a version upgrade) goes to stderr instead
for (const k of ['log', 'info', 'debug']) console[k] = console.error;
const out = (line) => process.stdout.write(`${line}
`);

const FIXED_PORT = 47390; // a stable page origin keeps localStorage / EmulatorJS' IndexedDB across restarts

function fail(e) {
  out(`ROUTEBOUND_FAILED ${JSON.stringify({ message: String(e?.message || e) })}`);
  process.exit(1);
}

/**
 * `listen(port)` on the fixed port; if it is taken, on a random one (the same rule as electron/main.mjs) – unless it is
 * Routebound itself that holds it (the Electron build, sharing this data folder): then the start fails with "already
 * running" (server/lib/portprobe.mjs). For the maintenance server and the app server alike.
 */
async function withPortFallback(port, listen) {
  try {
    return await listen(port);
  } catch (e) {
    if (e.code !== 'EADDRINUSE') throw e;
    if (await routeboundAt(port)) throw new Error(ALREADY_RUNNING);
    return listen(0);
  }
}

/** `server` listening on 127.0.0.1:`port`; resolves with the port. */
function listenOn(server, port) {
  return new Promise((resolve, reject) => {
    const onError = (e) => reject(e);
    server.once('error', onError);
    server.listen(port, '127.0.0.1', () => {
      server.off('error', onError);
      resolve(server.address().port);
    });
  });
}

function send(res, status, body) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(body));
}

/** A request from the shell: its token, and – as every app request – no other site behind it (server/lib/guard.mjs). */
function fromShell(req, shell, port) {
  return sameSecret(req.headers['x-routebound-shell'], shell) && !apiRequestError(req, port);
}

/** The request's JSON body (small), or {} when there is none or it isn't JSON. */
async function jsonBody(req) {
  const chunks = [];
  let size = 0;
  for await (const c of req) {
    size += c.length;
    if (size > 64 * 1024) return {};
    chunks.push(c);
  }
  try {
    const v = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/**
 * The maintenance server (a pending data move, or a data folder that isn't there – server/lib/maintenanceapi.mjs): no
 * app.mjs, nothing of the data opened. The same gate as the app server: the host must be this computer; the window
 * gets its renderer cookie from /__boot once (a per-launch secret) and needs it for everything, and no other site may
 * be behind its requests; the shell may call the API with its token instead.
 */
function maintenanceServer({ appData, defaultDir, start, boot, shell }) {
  const secret = randomBytes(32).toString('base64url');
  const bootRoute = createBoot({ secret, token: boot });
  const api = createMaintenanceApi({ appData, defaultDir, start });
  const server = createServer(async (req, res) => {
    try {
      if (!hostAllowed(req.headers.host)) return send(res, 403, { error: 'Forbidden host' });
      if (bootRoute.handle(req, res)) return;
      const port = server.address()?.port;
      const window = hasRendererCookie(req, secret) && !apiRequestError(req, port);
      if (!window && !fromShell(req, shell, port)) return send(res, 403, { error: 'App window required' });
      if (await api.handle(req, res)) return;
      send(res, 404, { error: 'Not found' });
    } catch (e) {
      console.warn('[maintenance]', e?.message);
      if (!res.headersSent) send(res, 500, { error: 'maintenance failed' });
    }
  });
  return { server, api };
}

/**
 * The shell's data-folder routes on the app server (Settings › Games › Data folder – src-tauri/src/commands.rs
 * data_folder_*), for the shell's token only: the page never hands in a path, the shell passes the native dialog's.
 * GET /__shell/data-folder, POST …/pick { picked } (a path, or null for the standard folder) or { cancelled: true },
 * POST …/apply { kind, playing }, POST …/unapply (the quit was called off), POST …/remove-old.
 */
function dataFolderRoutes({ appData, defaultDir, dataDir, shell, busy }) {
  const df = createDataFolder({ appData, defaultDir, dataDir });
  return async (req, res) => {
    let path;
    try {
      path = new URL(req.url, 'http://localhost').pathname;
    } catch {
      return false;
    }
    if (path !== '/__shell/data-folder' && !path.startsWith('/__shell/data-folder/')) return false;
    if (!fromShell(req, shell, req.socket.localPort)) {
      send(res, 403, { error: 'Shell only' });
      return true;
    }
    try {
      const want = path === '/__shell/data-folder' ? 'GET' : 'POST';
      if (req.method !== want) {
        send(res, 405, { error: 'Method not allowed' });
        return true;
      }
      const body = want === 'POST' ? await jsonBody(req) : {};
      if (path === '/__shell/data-folder') send(res, 200, df.info());
      else if (path === '/__shell/data-folder/pick') {
        df.forget();
        if (body.cancelled === true) send(res, 200, { ok: false, reason: 'cancelled' });
        else if (body.picked !== null && typeof body.picked !== 'string') send(res, 400, { error: 'picked must be a path or null' });
        else send(res, 200, await df.check(body.picked ?? defaultDir));
      } else if (path === '/__shell/data-folder/apply') send(res, 200, df.apply(body.kind === 'adopt' ? 'adopt' : 'move', () => (body.playing === true ? 'game' : busy())));
      else if (path === '/__shell/data-folder/unapply') {
        df.unapply();
        send(res, 200, { ok: true });
      } else if (path === '/__shell/data-folder/remove-old') send(res, 200, await df.removeOld());
      else send(res, 404, { error: 'Not found' });
    } catch (e) {
      console.warn('[data folder]', e?.message);
      if (!res.headersSent) send(res, 500, { error: String(e?.message || e), code: e?.code });
    }
    return true;
  };
}

/** The config.json keys the shell may set (windows.rs save_overview_bounds): nothing else. */
export const CONFIG_KEYS_FROM_SHELL = ['overviewBounds'];

/**
 * POST /__shell/config { key, value } – the shell's one write to config.json (the overview window's place), made
 * here so that this process stays the file's only writer (a second writer could undo a setting the page just saved).
 * `save` is app.mjs saveConfig, the module instance the server runs. Shell token only.
 */
function configRoute({ shell, save }) {
  return async (req, res) => {
    let path;
    try {
      path = new URL(req.url, 'http://localhost').pathname;
    } catch {
      return false;
    }
    if (path !== '/__shell/config') return false;
    if (!fromShell(req, shell, req.socket.localPort)) {
      send(res, 403, { error: 'Shell only' });
      return true;
    }
    try {
      if (req.method !== 'POST') {
        send(res, 405, { error: 'Method not allowed' });
        return true;
      }
      const { key, value } = await jsonBody(req);
      if (typeof key !== 'string' || !CONFIG_KEYS_FROM_SHELL.includes(key)) send(res, 400, { error: 'key not allowed' });
      else if (value === undefined) send(res, 400, { error: 'value missing' });
      else {
        save({ [key]: value });
        send(res, 200, { ok: true });
      }
    } catch (e) {
      console.warn('[shell config]', e?.message);
      if (!res.headersSent) send(res, 500, { error: String(e?.message || e) });
    }
    return true;
  };
}

/** One shell-route handler from several: the first that answers wins. */
function chainRoutes(...handlers) {
  return async (req, res) => {
    for (const h of handlers) if (await h(req, res)) return true;
    return false;
  };
}

/**
 * Shut down once stdin closes (or ends): the shell is gone – or when the shell writes a `ROUTEBOUND_QUIT` line, which
 * lets it keep the child (and its process handle) until the exit is seen (src-tauri/src/sidecar.rs stop). `goOffline`
 * is bounded so this stays under 3 s.
 */
function exitWhenStdinCloses(goOffline, lock) {
  let done = false;
  const bye = () => {
    if (done) return;
    done = true;
    const quit = () => {
      lock?.release(); // (sync) – the next start must not find our lock
      process.exit(0);
    };
    const t = setTimeout(quit, 2000);
    Promise.resolve().then(goOffline).catch(() => {}).finally(() => {
      clearTimeout(t);
      quit();
    });
  };
  // the quit line, also when it arrives in pieces; of an unfinished line only a short start is kept (a long one, a
  // grant line, is never the quit line)
  let partial = '';
  process.stdin.on('data', (chunk) => {
    const lines = (partial + chunk).split('\n');
    const rest = lines.pop();
    partial = rest.length > 64 ? '\u0000' : rest;
    if (lines.some((l) => l.trim() === 'ROUTEBOUND_QUIT')) bye();
  });
  process.stdin.on('end', bye);
  process.stdin.on('close', bye);
  process.stdin.on('error', bye);
  process.stdin.resume();
}

/**
 * Lines the shell writes to stdin. `ROUTEBOUND_GRANT {paths, folder}`: what the player picked in the native open dialog
 * (src-tauri/src/commands.rs pick_files), registered as electron/main.mjs does (server/lib/grants.mjs) – only the shell
 * holds this pipe, the page never can. Anything else is ignored.
 */
function readShellLines(grantPicked) {
  let buf = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', (chunk) => {
    buf += chunk;
    let i;
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (!line.startsWith('ROUTEBOUND_GRANT ')) continue;
      try {
        const { paths, folder } = JSON.parse(line.slice('ROUTEBOUND_GRANT '.length));
        grantPicked(paths, { folder: folder === true });
      } catch (e) {
        console.warn('bad grant line from the shell:', e.message);
      }
    }
    if (buf.length > 1 << 20) buf = ''; // (no line is ever that long)
  });
}

try {
  let opts;
  try {
    opts = JSON.parse(process.argv[2]);
    if (!opts || typeof opts !== 'object' || typeof opts.appData !== 'string') throw new Error('appData missing');
  } catch (e) {
    throw new Error(`bad argument (expected a JSON object with appData): ${e.message}`);
  }
  const { appData, toolsDir, userDirs = [], port = FIXED_PORT, packaged = false } = opts;

  // the same resolution as electron/main.mjs: Routebound in the app-data folder, or where the pointer file says
  const defaultDir = join(appData, 'Routebound');
  let start = { mode: 'normal', dir: defaultDir };
  try {
    start = startMode({ appData, defaultDir });
  } catch (e) {
    console.warn('data folder pointer unreadable:', e.message);
  }
  const boot = randomBytes(24).toString('base64url');
  const shell = randomBytes(24).toString('base64url');
  const ready = (port, mode, dataDir) => out(`ROUTEBOUND_READY ${JSON.stringify({ url: `http://127.0.0.1:${port}`, boot, shell, mode, dataDir })}`);

  if (start.mode !== 'normal') {
    // maintenance (a pending data move, or a data folder that isn't there): the maintenance API only, no app.mjs
    // a move works on the old folder, so that is the one to hold; a missing folder has nothing to lock
    const lock = start.mode === 'move' && existsSync(start.move.from) ? await acquireDataLock(start.move.from) : null;
    const { server, api } = maintenanceServer({ appData, defaultDir, start, boot, shell });
    const actual = await withPortFallback(port, (p) => listenOn(server, p));
    ready(actual, start.mode, ''); // (no data folder in use: it is being moved, or isn't there)
    exitWhenStdinCloses(() => new Promise((r) => {
      api.close();
      server.closeAllConnections?.();
      server.close(r);
    }), lock);
  } else {
    // writable data in the data folder, bundled tools beside the app – set before app.mjs is imported (as electron/main.mjs)
    mkdirSync(start.dir, { recursive: true });
    // one copy per data folder, whatever port or shell it was started from – before anything opens the data
    const lock = await acquireDataLock(start.dir);
    process.env.SLS_DATA_DIR = start.dir;
    if (toolsDir) process.env.SLS_TOOLS_DIR = toolsDir;
    process.env.SLS_USER_DIRS = JSON.stringify(Array.isArray(userDirs) ? userDirs.filter((d) => typeof d === 'string') : []);
    // the data-move start's own webview storage is no longer needed once a normal start is under way (as electron/main.mjs)
    rm(join(appData, 'routebound-maintenance'), { recursive: true, force: true }).catch(() => {});
    // the per-launch secret for the account routes; the shell gets it as a cookie from /__boot, never as text
    const rendererSecret = randomBytes(32).toString('base64url');
    let busy = () => null;
    const { startServer, saveConfig } = await import('./app.mjs');
    const shellRoutes = chainRoutes(
      dataFolderRoutes({ appData, defaultDir, dataDir: start.dir, shell, busy: () => busy() }),
      configRoute({ shell, save: saveConfig }),
    );
    // no secureStore: the OS keychain is not wired in the sidecar (as `npm start`)
    const helpers = { packaged, rendererSecret, deferAccount: true, discord: true, bootToken: boot, shellRoutes };
    const started = await withPortFallback(port, (p) => startServer({ port: p, ...helpers }));
    busy = started.busy;
    ready(started.port, 'normal', start.dir);
    started.loadAccount(); // in the background, as in the desktop app
    // the same module instance the server's library checks (server/lib/library.mjs approvedImportPath / approvedFolder)
    const { grantPicked } = await import('./lib/grants.mjs');
    readShellLines(grantPicked);
    exitWhenStdinCloses(started.goOffline, lock);
  }
} catch (e) {
  fail(e);
}
