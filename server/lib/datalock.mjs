// One copy of Routebound per data folder. The port check only catches a second copy on the same port;
// this lock file catches every way of starting the app (Tauri, Electron, `npm start`) on the same folder.
import { openSync, writeSync, closeSync, readFileSync, statSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { writeFileAtomic } from './fsutil.mjs';
import { ALREADY_RUNNING } from './portprobe.mjs';

export const LOCK_FILE = 'routebound.lock';
export const BEAT_MS = 10_000;
export const STALE_MS = 30_000;

const refuse = () => Object.assign(new Error(ALREADY_RUNNING), { code: 'ELOCKED', plain: true });

// Signal 0 only checks that the process exists. EPERM means it exists but isn't ours.
function defaultPidAlive(pid) {
  try { process.kill(pid, 0); return true; } catch (e) { return e.code === 'EPERM'; }
}

// What the lock file says. A file we can't parse has no pid; its mtime stands in for the beat.
function readHolder(path) {
  try {
    const h = JSON.parse(readFileSync(path, 'utf8'));
    if (h && typeof h === 'object' && typeof h.beat === 'number') return h;
  } catch { /* fall through */ }
  try { return { beat: statSync(path).mtimeMs }; } catch { return null; }
}

// Create the file and write its content in one synchronous step, so nobody reads it half-made.
function tryCreate(path, content) {
  let fd;
  try { fd = openSync(path, 'wx'); } catch (e) { if (e.code === 'EEXIST') return false; throw e; }
  try { writeSync(fd, content); } finally { closeSync(fd); }
  return true;
}

export async function acquireDataLock(dir, opts = {}) {
  const { pidAlive = defaultPidAlive, now = Date.now, wait = (ms) => new Promise((r) => setTimeout(r, ms)), beatMs = BEAT_MS } = opts;
  const path = join(dir, LOCK_FILE);
  const id = randomBytes(16).toString('base64url');
  const started = now();
  const body = () => JSON.stringify({ id, pid: process.pid, beat: now(), started });

  if (!tryCreate(path, body())) {
    const holder = readHolder(path);
    if (holder) {
      if (now() - holder.beat < STALE_MS) throw refuse();
      if (typeof holder.pid === 'number' && pidAlive(holder.pid)) {
        // Old beat but the pid exists: it may be a stuck copy or a reused pid. Give it one more chance to beat.
        await wait(BEAT_MS + 2_000);
        const again = readHolder(path);
        if (again && again.beat !== holder.beat) throw refuse();
      }
    }
    // Take over, once. If someone else got in between, they won.
    try { unlinkSync(path); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    if (!tryCreate(path, body())) throw refuse();
  }

  let timer = setInterval(() => {
    try {
      if (readHolder(path)?.id !== id) {
        console.warn('[datalock] another copy has taken over the data folder lock – no longer holding it');
        clearInterval(timer);
        return;
      }
      writeFileAtomic(path, body());
    } catch (e) { console.warn(`[datalock] couldn’t refresh the lock (${e?.code || 'error'})`); }
  }, beatMs);
  timer.unref();

  return {
    id,
    path,
    release() {
      if (!timer) return;
      clearInterval(timer);
      timer = null;
      try { if (readHolder(path)?.id === id) unlinkSync(path); } catch { /* already gone */ }
    },
  };
}
