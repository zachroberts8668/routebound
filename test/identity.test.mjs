// Routebound identity: package ids, the sync network id, the data folder and an updater that stays off without a feed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { resolveFeedUrl, checkFeed } from '../electron/update-core.mjs';

test('package identity', () => {
  const p = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.equal(p.name, 'routebound');
  assert.equal(p.build.appId, 'gg.routebound.app');
  assert.equal(p.build.productName, 'Routebound');
  assert.equal(p.desktopName, 'routebound.desktop');
  assert.deepEqual(p.updates, {});
  assert.ok(!JSON.stringify(p).toLowerCase().includes('souldew'));
  assert.ok(!('funding' in p));
  for (const [name, cmd] of Object.entries(p.scripts)) assert.ok(!cmd.includes('check-pinned-keys'), name);
});

test('sync network id', () => {
  assert.match(readFileSync('web/lib/sync.mjs', 'utf8'), /const APP_ID = 'routebound-v1';/);
});

test('data folder name', () => {
  const m = readFileSync('electron/main.mjs', 'utf8');
  assert.match(m, /join\(APP_DATA, 'Routebound'\)/);
  assert.ok(!m.includes('SoulLink Studio'));
  assert.match(m, /app\.setName\('routebound'\)/);
  assert.match(m, /ROUTEBOUND_APPDATA_DIR/);
  assert.match(m, /routebound-maintenance/);
  assert.ok(!/souldew/i.test(m.split('\n').slice(28, 55).join('\n')));
});

test('updater is off without a feed: no feed URL, so no request can be made', () => {
  const pkg = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.equal(resolveFeedUrl(pkg.updates, { packaged: true }), null);
  assert.equal(resolveFeedUrl({}, { packaged: true, env: { SLS_UPDATE_FEED: 'http://localhost:1/x' } }), null, 'an installed app never takes a feed from the environment');
  assert.equal(resolveFeedUrl({ repo: 'o/r' }, { packaged: true }), 'https://github.com/o/r/releases/latest/download/latest.json');
  assert.equal(resolveFeedUrl({}, { packaged: false, env: { SLS_UPDATE_FEED: 'http://localhost:1/x' } }), 'http://localhost:1/x');
});

test('the updater never fetches when there is no feed', async () => {
  let called = 0;
  const fetchFeed = async () => { called++; throw new Error('network'); };
  assert.deepEqual(await checkFeed({ feedUrl: null, fetchFeed }), { status: 'off' });
  assert.equal(called, 0);
  assert.deepEqual(await checkFeed({ feedUrl: 'https://x.test/latest.json', fetchFeed: async (u) => ({ u }) }), { status: 'checked', feed: { u: 'https://x.test/latest.json' } });
});
