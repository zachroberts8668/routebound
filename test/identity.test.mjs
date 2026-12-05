// Routebound identity: package ids, the sync network id, the data folder and an updater that stays off without a feed.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { resolveFeedUrl, checkFeed } from '../electron/update-core.mjs';

test('package identity', () => {
  const p = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.equal(p.name, 'routebound');
  assert.equal(p.build.appId, 'gg.routebound.app');
  assert.equal(p.build.productName, 'Routebound');
  assert.equal(p.desktopName, 'routebound.desktop');
  assert.deepEqual(p.updates, {});
  assert.ok(!/sould[e]w/i.test(JSON.stringify(p)));
  assert.ok(!('funding' in p));
  for (const [name, cmd] of Object.entries(p.scripts)) assert.ok(!cmd.includes('check-pinned-keys'), name);
});

test('sync network id', () => {
  assert.match(readFileSync('web/lib/sync.mjs', 'utf8'), /const APP_ID = 'routebound-v1';/);
});

test('data folder name', () => {
  const m = readFileSync('electron/main.mjs', 'utf8');
  assert.match(m, /join\(APP_DATA, 'Routebound'\)/);
  assert.match(m, /app\.setName\('routebound'\)/);
  assert.match(m, /ROUTEBOUND_APPDATA_DIR/);
  assert.match(m, /routebound-maintenance/);
  assert.ok(!/sould[e]w/i.test(m.split('\n').slice(28, 55).join('\n')));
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

const CREDIT = 'Routebound is based on souldew (github.com/souldewapp/souldew), GPL-3.0.';
test('credit in README and About', () => {
  assert.ok(readFileSync('README.md', 'utf8').includes(CREDIT));
  for (const l of ['en', 'de', 'es', 'fr', 'it']) assert.ok(readFileSync(`web/i18n/${l}.json`, 'utf8').includes(CREDIT), l);
  assert.match(readFileSync('web/views/settings/about.mjs', 'utf8'), /set\.credit/);
});

test('website and old-brand art removed', () => {
  assert.equal(existsSync('site'), false);
  for (const f of ['docs/media/banner.webp', 'docs/media/how-it-works.webp', 'docs/media/social-preview.png']) assert.equal(existsSync(f), false, f);
});

test('version and changelog', () => {
  assert.equal(JSON.parse(readFileSync('package.json', 'utf8')).version, '0.1.0');
  assert.match(readFileSync('CHANGELOG.md', 'utf8'), /^## 0\.1\.0 – forked from sould[e]w 3\.2\.1/m);
});

test('placeholder art', () => {
  const svg = readFileSync('build/icon.svg', 'utf8');
  assert.match(svg, /PLACEHOLDER/);
  assert.match(svg, /#2b3a67/);
  assert.match(readFileSync('build/dmg-background.html', 'utf8'), /PLACEHOLDER/);
  const png = readFileSync('build/icon.png');
  assert.equal(png.readUInt32BE(16), 1024);
  assert.equal(png.readUInt32BE(20), 1024);
  assert.ok(readFileSync('build/icon.ico').readUInt16LE(4) >= 6);
  assert.equal(readFileSync('build/icon.icns').toString('latin1', 0, 4), 'icns');
});
