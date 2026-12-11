#!/usr/bin/env node
// Development entry point: `npm start` runs the server and opens the browser.
// The desktop app (electron/main.mjs) embeds the same server.
import { spawn } from 'node:child_process';
import { startServer } from './app.mjs';
import { acquireDataLock } from './lib/datalock.mjs';
import { killToolChildren } from './lib/toolchildren.mjs';
import { DATA_DIR } from './lib/paths.mjs';

const port = Number(process.env.PORT || 7373);
let lock = null;
try {
  // one copy per data folder, even on another port (server/lib/datalock.mjs)
  lock = await acquireDataLock(DATA_DIR);
  const { url, goOffline } = await startServer({ port, discord: true }); // (discord: Rich Presence, server/lib/discordactivity.mjs)
  console.log(`\n  Routebound is running at ${url}\n  (Ctrl+C stops the server)\n`);
  // Ctrl+C / kill: the Routebound account says "offline" first (bounded), so friends don't see this computer for 3 minutes
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.once(sig, () => {
      const quit = () => {
        killToolChildren(); // the randomizer / 3DS host we started (server/lib/toolchildren.mjs)
        lock.release();
        process.exit(0);
      };
      const t = setTimeout(quit, 2000);
      goOffline().catch(() => {}).finally(() => {
        clearTimeout(t);
        quit();
      });
    });
  }
  if (!process.env.NO_OPEN) {
    const opener = process.platform === 'darwin' ? ['open', [url]] : process.platform === 'win32' ? ['cmd', ['/c', 'start', '', url]] : ['xdg-open', [url]];
    try {
      spawn(opener[0], opener[1], { detached: true, stdio: 'ignore' }).unref();
    } catch {
      // no browser opener
    }
  }
} catch (e) {
  lock?.release();
  if (e.code === 'ELOCKED') {
    console.log(e.message);
    process.exit(1);
  }
  if (e.code === 'EADDRINUSE') {
    console.log(`Port ${port} is taken – is Routebound already running? Open http://localhost:${port}`);
    process.exit(1);
  }
  throw e;
}
