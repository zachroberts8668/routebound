// Is Routebound already serving on this port? Asked when the fixed port (47390) is taken: the Electron and Tauri builds
// share one data folder, so a second build must not start beside a running one (they have separate single-instance
// locks). Anything else on the port is a foreign program, and the caller falls back to a random port silently.
import { request } from 'node:http';

/** The text both builds show when Routebound already runs (server/sidecar.mjs, electron/main.mjs). */
export const ALREADY_RUNNING = 'Routebound is already running. Close the other Routebound window (the desktop app or the Tauri build) and start it again.';

/**
 * Asks http://127.0.0.1:`port` for a harmless, open stream-API route (server/lib/streamapi.mjs GET /api/v1/legendaries:
 * no token, no data). True only for Routebound's answer: 200 with JSON `{ legendary: [...], mythical: [...] }`; also the
 * Tauri sidecar's maintenance server (a data move under way), which turns every request without its window cookie away
 * with exactly `403 {"error":"App window required"}`. False for anything else, an error, or no answer within `timeout` ms.
 */
export function routeboundAt(port, { timeout = 1000 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (v) => {
      if (done) return;
      done = true;
      clearTimeout(timer);
      req.destroy();
      resolve(v);
    };
    const timer = setTimeout(() => finish(false), timeout);
    const req = request({ host: '127.0.0.1', port, path: '/api/v1/legendaries', method: 'GET', headers: { host: `127.0.0.1:${port}`, accept: 'application/json' } }, (res) => {
      const chunks = [];
      let size = 0;
      res.on('data', (c) => {
        size += c.length;
        if (size > 256 * 1024) return finish(false);
        chunks.push(c);
      });
      res.on('end', () => {
        let body = null;
        try {
          body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        } catch {
          return finish(false);
        }
        if (res.statusCode === 200) return finish(!!body && Array.isArray(body.legendary) && Array.isArray(body.mythical));
        finish(res.statusCode === 403 && body?.error === 'App window required' && Object.keys(body).length === 1);
      });
      res.on('error', () => finish(false));
    });
    req.on('error', () => finish(false));
    req.end();
  });
}
