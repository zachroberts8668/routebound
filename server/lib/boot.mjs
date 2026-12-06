import { randomBytes, timingSafeEqual } from 'node:crypto';
import { RENDERER_COOKIE } from './guard.mjs';

/**
 * The one-time boot route for the Tauri shell: the shell opens `/__boot?t=<token>` in its window once, and the answer
 * sets the renderer secret as an HttpOnly, SameSite=Strict cookie (server/lib/guard.mjs rendererSecretError) and
 * redirects to `/`. The token is single use and expires after `ttlMs`; a wrong, reused or expired token gets 403.
 * Only the first correct request burns the token – a wrong guess does not.
 * `handle(req, res)` returns true when it answered, false for every other path.
 */
export function createBoot({ secret, ttlMs = 60000, now = Date.now, token = randomBytes(24).toString('base64url') }) {
  const expires = now() + ttlMs;
  let used = false;
  const want = Buffer.from(token);

  function deny(res) {
    res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8', 'Cache-Control': 'no-store' });
    res.end('Forbidden');
  }

  function handle(req, res) {
    if (req.method !== 'GET') return false;
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      return false;
    }
    if (url.pathname !== '/__boot') return false;
    const got = Buffer.from(url.searchParams.get('t') || '');
    const ok = got.length === want.length && timingSafeEqual(got, want);
    if (!ok || used || now() > expires) {
      deny(res);
      return true;
    }
    used = true;
    res.writeHead(302, {
      Location: '/',
      'Set-Cookie': `${RENDERER_COOKIE}=${secret}; HttpOnly; SameSite=Strict; Path=/`,
      'Cache-Control': 'no-store',
    });
    res.end();
    return true;
  }

  return { token, handle };
}
