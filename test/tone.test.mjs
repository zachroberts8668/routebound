// Dark or light (Settings › General › Appearance): its own setting next to the colour scheme – the server keeps only the two
// known values, every scheme has both (high contrast is always dark), and the title bar gets full hex colours.
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const DATA = mkdtempSync(join(tmpdir(), 'routebound-tone-'));
process.env.SLS_DATA_DIR = DATA;
let app;
before(async () => {
  const { startServer } = await import('../server/app.mjs');
  app = await startServer({ port: 0, background: false });
});
after(() => {
  app?.server?.closeAllConnections?.();
  app?.server?.close();
  rmSync(DATA, { recursive: true, force: true });
});
const call = async (method, path, body) => (await fetch(`${app.url}${path}`, { method, headers: { 'x-soullink': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined })).json();
const tone = async () => (await call('GET', '/api/status')).config.tone;

test('dark by default; light is kept; anything else changes nothing', async () => {
  assert.equal(await tone(), 'dark');
  await call('POST', '/api/config', { tone: 'light' });
  assert.equal(await tone(), 'light');
  await call('POST', '/api/config', { tone: 'pink' });
  assert.equal(await tone(), 'light');
});

test('light is a second set of the same tokens, for the colour-blind schemes too', () => {
  const css = readFileSync(new URL('../web/styles.css', import.meta.url), 'utf8');
  assert.match(css, /html\[data-tone='light'\]:where\(:not\(\[data-theme='contrast'\]\)\) \{/);
  for (const id of ['deutan', 'tritan']) assert.match(css, new RegExp(`html\\[data-tone='light'\\]\\[data-theme='${id}'\\]|html\\[data-theme='${id}'\\]\\[data-tone='light'\\]`), id);
  // lib/theme.mjs syncTitleBar hands these to the desktop shell, which takes six-digit hex only
  for (const [, v] of css.matchAll(/--bar(?:-ink)?: ([^;]+);/g)) assert.match(v, /^#[0-9a-f]{6}$/i, v);
});
