// Routebound ships without souldew's hosted services (server/lib/hosted.mjs): every hosted address is empty, so the
// accounts service, the bot (live runs, ICE, presence, usage), Discord's activity and the coffee pop-up stay off and
// nothing is requested – and no souldew address is left in the server or shared code at all. Env overrides still work
// (tests, and Routebound's own server later).
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { registerHooks } from 'node:module';

// the page's modules import /shared/… as the local server serves it
const ROOT = new URL('../', import.meta.url).href;
registerHooks({
  resolve(spec, ctx, next) {
    return next(spec.startsWith('/shared/') ? ROOT + spec.slice(1) : spec, ctx);
  },
});

const DATA = mkdtempSync(join(tmpdir(), 'routebound-hosted-'));
process.env.SLS_DATA_DIR = DATA;
after(() => rmSync(DATA, { recursive: true, force: true }));

const { HOSTED, hostedUrl } = await import('../server/lib/hosted.mjs');
const { linkIceServers, resetLinkIce } = await import('../server/lib/linkice.mjs');
const { liveBases } = await import('../server/lib/liveruns.mjs');
const { createAccounts } = await import('../server/lib/accounts/index.mjs');
const { createDiscordActivity, activityFromReport } = await import('../server/lib/discordactivity.mjs');
const { packUrlAllowed } = await import('../server/lib/pluspack.mjs');
const { decideCoffee } = await import('../shared/coffee.mjs');
const { isLegendary } = await import('../shared/legendaries.mjs');
const { LINKS } = await import('../shared/links.mjs');
const { openPlus, setPlusHandler } = await import('../web/lib/cosmetics/plus.mjs');

const noFetch = () => {
  throw new Error('no fetch');
};

test('hostedUrl is off by default', () => {
  for (const k of ['accounts', 'live', 'liveFallback', 'discordClientId', 'discordArtBase', 'web']) {
    assert.equal(HOSTED[k], '', k);
    assert.equal(hostedUrl(k, {}), '', k);
  }
  assert.ok(Object.isFrozen(HOSTED));
});

test('hostedUrl takes a valid override', () => {
  assert.equal(hostedUrl('accounts', { SLS_ACCOUNTS_URL: 'http://127.0.0.1:9999' }), 'http://127.0.0.1:9999');
  assert.equal(hostedUrl('accounts', { SLS_ACCOUNTS_URL: 'https://acc.example/x/' }), 'https://acc.example/x');
  assert.equal(hostedUrl('accounts', { SLS_ACCOUNTS_URL: 'http://evil.example' }), '');
  assert.equal(hostedUrl('accounts', { SLS_ACCOUNTS_URL: 'https://u:p@acc.example' }), '');
  assert.equal(hostedUrl('live', { ROUTEBOUND_LIVE_URL: 'http://localhost:5555/' }), 'http://localhost:5555');
  assert.equal(hostedUrl('live', { ROUTEBOUND_LIVE_URL: 'nonsense' }), '');
  assert.equal(hostedUrl('live', { SOULDEW_LIVE_URL: 'http://127.0.0.1:5555' }), '', 'the old name is gone');
});

test('account status without a service', async () => {
  let fetched = 0;
  const acc = createAccounts({ secure: null, port: () => 1, env: {}, packaged: false, hubDir: DATA, fetchImpl: (...a) => (fetched++, noFetch(...a)) });
  try {
    const r = acc.routes.find((x) => x.method === 'GET' && x.pattern.test('/api/account'));
    assert.deepEqual(await r.handler({}, null, new URL('http://localhost/api/account')), { available: false });
    const login = acc.routes.find((x) => x.method === 'POST' && x.pattern.test('/api/account/login'));
    await assert.rejects(async () => login.handler({}, null, new URL('http://localhost/api/account/login')), (e) => e.status === 503);
    await acc.loadSession();
    assert.equal(fetched, 0);
  } finally {
    acc.close();
  }
});

test('ice without a relay address', async () => {
  resetLinkIce();
  assert.deepEqual(liveBases({}), []);
  const t0 = Date.now();
  const r = await linkIceServers({ env: {}, fetchImpl: noFetch });
  assert.equal(r.turn, false);
  assert.deepEqual(r, { iceServers: [], turn: false, ttl: 0 });
  assert.ok(Date.now() - t0 < 100);
});

test('discord activity is off without a client id', () => {
  const s = createDiscordActivity({ env: {} });
  assert.deepEqual(s.report({ details: 'Pokémon Red' }), { shown: false });
  assert.equal(s.client, null, 'no IPC connection opened');
  // and no souldew pictures or button in what it would hand Discord
  const a = activityFromReport({ details: 'Pokémon Red', system: 'gba', button: 'Get it' });
  assert.equal(a.assets, undefined);
  assert.equal(a.buttons, undefined);
});

test('pluspack refuses every URL without an accounts service', () => {
  assert.equal(packUrlAllowed('https://acc.example/v1/packs/x', { env: {} }), false);
  assert.equal(packUrlAllowed('http://127.0.0.1:8788/x', { env: {} }), false);
});

test('coffee never fires without a link', () => {
  assert.equal(LINKS.coffee, '');
  for (let species = 1; species <= 1025; species++) {
    if (!isLegendary(species)) continue;
    assert.equal(decideCoffee({ runId: 'r', species, roll: 0 }).show, false, String(species));
  }
  // with a link it would (the rule itself still works)
  assert.equal(decideCoffee({ runId: 'r', species: 150, roll: 0, link: 'https://coffee.example' }).show, true);
});

test('no souldew+ page without an accounts service: "Get souldew+" does nothing', async () => {
  // the app registers its souldew+ page only with an accounts service (web/lib/socialapp.mjs)
  const social = readFileSync(new URL('../web/lib/socialapp.mjs', import.meta.url), 'utf8');
  assert.ok(social.includes("setPlusHandler(acct.available ? () => navigate('plus') : null);"));
  // and without a handler or a membership page, openPlus opens nothing (it would import the page's ui.mjs to open one)
  setPlusHandler(null);
  assert.equal(await openPlus({ reason: 'skin', id: 'glacier' }), null);
  let called = 0;
  setPlusHandler(() => ++called);
  await openPlus({});
  assert.equal(called, 1, 'with a handler (an accounts service) it still leads there');
  setPlusHandler(null);
});

test('links: Routebound\'s repo, nothing of souldew', () => {
  assert.equal(LINKS.github, 'https://github.com/zachroberts8668/routebound');
  assert.equal(LINKS.issues, 'https://github.com/zachroberts8668/routebound/issues');
  assert.equal(LINKS.discord, '');
  assert.equal(LINKS.membership, '');
  for (const [k, v] of Object.entries(LINKS)) assert.ok(!/souldew/i.test(v), `${k}: ${v}`);
});

test('no souldew URL left in server/shared runtime code', () => {
  const root = new URL('../', import.meta.url);
  // (an optional backslash: also inside a regular expression literal)
  const SOULDEW = /souldew\\?\.app|sweeparena\\?\.workers\\?\.dev|buymeacoffee\\?\.com\\?\/souldew|souldewapp\\?\/souldew/;
  const hits = [];
  const walk = (dir) => {
    for (const name of readdirSync(dir)) {
      const p = join(dir, name);
      if (statSync(p).isDirectory()) walk(p);
      else if (name.endsWith('.mjs') && SOULDEW.test(readFileSync(p, 'utf8'))) hits.push(p);
    }
  };
  for (const d of ['server', 'shared']) walk(fileURLToPath(new URL(d, root)));
  assert.deepEqual(hits, []);
});
