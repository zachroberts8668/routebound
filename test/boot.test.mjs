import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createBoot } from '../server/lib/boot.mjs';
import { RENDERER_COOKIE } from '../server/lib/guard.mjs';

function fakeRes() {
  return { status: 0, headers: {}, ended: false, writeHead(s, h) { this.status = s; Object.assign(this.headers, h); }, end() { this.ended = true; } };
}
const get = (url) => ({ method: 'GET', url, headers: { host: '127.0.0.1:47390' } });

test('boot sets the renderer cookie once', () => {
  const boot = createBoot({ secret: 'sekret' });
  const a = fakeRes();
  assert.equal(boot.handle(get(`/__boot?t=${boot.token}`), a), true);
  assert.equal(a.status, 302);
  assert.equal(a.headers.Location, '/');
  assert.equal(a.headers['Set-Cookie'], `${RENDERER_COOKIE}=sekret; HttpOnly; SameSite=Strict; Path=/`);
  const b = fakeRes();
  assert.equal(boot.handle(get(`/__boot?t=${boot.token}`), b), true);
  assert.equal(b.status, 403);
  assert.equal(b.headers['Set-Cookie'], undefined);
});

test('boot rejects a wrong token without burning the real one', () => {
  const boot = createBoot({ secret: 's' });
  const a = fakeRes();
  boot.handle(get('/__boot?t=nope'), a);
  assert.equal(a.status, 403);
  const b = fakeRes();
  boot.handle(get(`/__boot?t=${boot.token}`), b);
  assert.equal(b.status, 302);
});

test('boot token expires', () => {
  let t = 1000;
  const boot = createBoot({ secret: 's', now: () => t });
  t += 60001;
  const res = fakeRes();
  assert.equal(boot.handle(get(`/__boot?t=${boot.token}`), res), true);
  assert.equal(res.status, 403);
});

test('boot ignores other paths', () => {
  const boot = createBoot({ secret: 's' });
  assert.equal(boot.handle(get('/api/x'), fakeRes()), false);
});
