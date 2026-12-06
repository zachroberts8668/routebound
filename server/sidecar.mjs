#!/usr/bin/env node
// The Tauri shell's server process: `node server/sidecar.mjs '<json>'` with { appData, toolsDir, userDirs, port, packaged }.
// Prints exactly one line on stdout – `ROUTEBOUND_READY {url, boot, mode, dataDir}` or, on a fatal error,
// `ROUTEBOUND_FAILED {message}` (exit 1) – and exits 0 shortly after its stdin closes (the shell going away).
// The shell opens `<url>/__boot?t=<boot>` once to get the renderer cookie (server/lib/boot.mjs).
import { createServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { startMode } from './lib/datamove.mjs';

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

/** Listens on `port`; if it is taken, on a random one (the same rule as electron/main.mjs). Resolves with the port. */
function listenWithFallback(server, port) {
  const attempt = (p) => new Promise((resolve, reject) => {
    const onError = (e) => reject(e);
    server.once('error', onError);
    server.listen(p, '127.0.0.1', () => {
      server.off('error', onError);
      resolve(server.address().port);
    });
  });
  return attempt(port).catch((e) => {
    if (e.code !== 'EADDRINUSE') throw e;
    return attempt(0);
  });
}

/** Shut down once stdin closes (or ends): the shell is gone. `goOffline` is bounded so this stays under 3 s. */
function exitWhenStdinCloses(goOffline) {
  let done = false;
  const bye = () => {
    if (done) return;
    done = true;
    const t = setTimeout(() => process.exit(0), 2000);
    Promise.resolve().then(goOffline).catch(() => {}).finally(() => {
      clearTimeout(t);
      process.exit(0);
    });
  };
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
  const ready = (url, mode, dataDir) => out(`ROUTEBOUND_READY ${JSON.stringify({ url, boot, mode, dataDir })}`);

  if (start.mode !== 'normal') {
    // Maintenance (a pending data move, or a data folder that isn't there): the real maintenance API is Task 6.
    // Until then a placeholder answers 503 to everything; it doesn't honor the boot token. No app.mjs here.
    const placeholder = createServer((req, res) => {
      res.writeHead(503, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ error: 'maintenance not available yet' }));
    });
    const actual = await listenWithFallback(placeholder, port);
    ready(`http://127.0.0.1:${actual}`, start.mode, start.dir || '');
    exitWhenStdinCloses(() => new Promise((r) => placeholder.close(r)));
  } else {
    // writable data in the data folder, bundled tools beside the app – set before app.mjs is imported (as electron/main.mjs)
    mkdirSync(start.dir, { recursive: true });
    process.env.SLS_DATA_DIR = start.dir;
    if (toolsDir) process.env.SLS_TOOLS_DIR = toolsDir;
    process.env.SLS_USER_DIRS = JSON.stringify(Array.isArray(userDirs) ? userDirs.filter((d) => typeof d === 'string') : []);
    const { startServer } = await import('./app.mjs');
    // the per-launch secret for the account routes; the shell gets it as a cookie from /__boot, never as text
    const rendererSecret = randomBytes(32).toString('base64url');
    // no secureStore: the OS keychain is not wired in the sidecar (as `npm start`)
    const helpers = { packaged, rendererSecret, deferAccount: true, discord: true, bootToken: boot };
    const started = await startServer({ port, ...helpers }).catch((e) => {
      if (e.code !== 'EADDRINUSE') throw e;
      return startServer({ port: 0, ...helpers });
    });
    ready(`http://127.0.0.1:${started.port}`, 'normal', start.dir);
    started.loadAccount(); // in the background, as in the desktop app
    // the same module instance the server's library checks (server/lib/library.mjs approvedImportPath / approvedFolder)
    const { grantPicked } = await import('./lib/grants.mjs');
    readShellLines(grantPicked);
    exitWhenStdinCloses(started.goOffline);
  }
} catch (e) {
  fail(e);
}
