// The helper processes this server starts and owns (the randomizer's Java, the 3DS host): kept so a clean exit can end
// them. Without this they outlive the server, keep writing into the data folder after its lock is released, and the
// shell's force-kill never runs on a clean exit. Only the ChildProcess objects held here are ever killed – never a PID
// looked up, never the process group (external emulators the player started live there too).

const live = new Set();

/** Keep `child` until it exits (or fails to start). Returns it. */
export function trackChild(child) {
  if (!child || typeof child.once !== 'function') return child; // (a test's stand-in may be bare)
  live.add(child);
  const drop = () => live.delete(child);
  child.once('exit', drop);
  child.once('close', drop);
  child.once('error', drop);
  return child;
}

/** SIGKILL every helper still running. Synchronous; for the exit path. */
export function killToolChildren() {
  for (const c of [...live]) {
    live.delete(c);
    try {
      c.kill('SIGKILL');
    } catch {
      // already gone
    }
  }
}

/** How many are tracked (tests). */
export function liveToolChildren() {
  return live.size;
}
