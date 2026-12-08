// One copy of Routebound per data folder. The port check only catches a second copy on the same port;
// this lock file catches every way of starting the app (Tauri, Electron, `npm start`) on the same folder.
import { openSync, writeSync, closeSync, readFileSync, statSync, unlinkSync, existsSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { randomBytes } from 'node:crypto';
import { writeFileAtomic } from './fsutil.mjs';
import { ALREADY_RUNNING } from './portprobe.mjs';

export const LOCK_FILE = 'routebound.lock';
export const LOCK_TAKEOVER_FILE = `${LOCK_FILE}.takeover`;
export const BEAT_MS = 10_000;
export const STALE_MS = 30_000;
const TAKEOVER_STALE_MS = 5_000;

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
  const host = hostname();
  const body = () => JSON.stringify({ id, pid: process.pid, host, beat: now(), started });
  const takeoverPath = join(dir, LOCK_TAKEOVER_FILE);

  // Two copies may both have read the same stale holder. A short-lived takeover file makes only one of them
  // delete and re-create the lock; the other sees the lock changed under it and refuses.
  function takeOver(holder) {
    if (!tryCreate(takeoverPath, '')) {
      // A takeover file left behind by a crash must not block us forever.
      let old = false;
      try { old = Date.now() - statSync(takeoverPath).mtimeMs > TAKEOVER_STALE_MS; } catch { /* gone */ }
      if (!old) throw refuse();
      try { unlinkSync(takeoverPath); } catch { /* someone else removed it */ }
      if (!tryCreate(takeoverPath, '')) throw refuse();
    }
    try {
      const again = readHolder(path);
      if (again && (again.id !== holder.id || again.beat !== holder.beat)) throw refuse();
      try { unlinkSync(path); } catch (e) { if (e.code !== 'ENOENT') throw e; }
      if (!tryCreate(path, body())) throw refuse();
    } finally {
      try { unlinkSync(takeoverPath); } catch { /* already gone */ }
    }
  }

  if (!tryCreate(path, body())) {
    const holder = readHolder(path);
    if (holder) {
      const hasPid = typeof holder.pid === 'number';
      // Same machine and the process is gone: a crash, so no need to wait for the beat to go stale.
      const crashed = hasPid && holder.host === host && !pidAlive(holder.pid);
      if (!crashed) {
        if (now() - holder.beat < STALE_MS) throw refuse();
        if (hasPid && pidAlive(holder.pid)) {
          // Old beat but the pid exists: it may be a stuck copy or a reused pid. Give it one more chance to beat.
          await wait(BEAT_MS + 2_000);
          const again = readHolder(path);
          if (again && again.beat !== holder.beat) throw refuse();
        }
      }
      takeOver(holder);
    } else if (!tryCreate(path, body())) {
      throw refuse(); // the file vanished and someone else got in first
    }
  }

  let timer = setInterval(() => {
    try {
      if (existsSync(takeoverPath)) return; // a takeover is in progress; the next beat will sort it out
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
