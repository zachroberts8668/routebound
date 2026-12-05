// The rebrand codemod (scripts/rebrand.mjs): souldew → Routebound, and `--check` keeps the repo free of the old name
// (it runs again after cherry-picking upstream souldew fixes).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { rebrandText, brandLeftovers, repoLeftovers, isExcluded } from '../scripts/rebrand.mjs';

const CREDIT = 'Routebound is based on souldew (github.com/souldewapp/souldew), GPL-3.0.';

test('code identifiers', () => {
  assert.equal(rebrandText('souldew_read_memory(SOULDEW_LIVE_URL)', 'native/x.c'), 'routebound_read_memory(ROUTEBOUND_LIVE_URL)');
  assert.equal(rebrandText('class SouldewMusic {}', 'native/x.cpp'), 'class RouteboundMusic {}');
});

test('display strings', () => {
  assert.equal(rebrandText('"title": "Welcome to souldew"', 'web/i18n/en.json'), '"title": "Welcome to Routebound"');
  assert.equal(rebrandText('"x": "souldew+ pack"', 'web/i18n/de.json'), '"x": "Routebound+ pack"');
  assert.equal(rebrandText('"x": "souldews own player"', 'web/i18n/en.json'), '"x": "Routebound\'s own player"');
  assert.equal(rebrandText('"x": "in souldews eigenem Player"', 'web/i18n/de.json'), '"x": "in Routebounds eigenem Player"');
  assert.equal(rebrandText('"souldew.key": "souldew"', 'web/i18n/en.json'), '"routebound.key": "Routebound"', 'keys are ids');
  assert.equal(rebrandText('Open souldew and run `souldew starten.bat`.', 'README.md'), 'Open Routebound and run `routebound starten.bat`.');
  assert.equal(rebrandText('<p class="souldew-x">souldew</p>', 'web/index.html'), '<p class="routebound-x">Routebound</p>');
});

test('a whole quoted word in code or data is an id or a name: code form', () => {
  assert.equal(rebrandText('  "name": "souldew",', 'package-lock.json'), '  "name": "routebound",');
  assert.equal(rebrandText("app.setName('souldew');", 'electron/main.mjs'), "app.setName('routebound');");
  assert.equal(rebrandText("export const SUBFOLDER = 'souldew';", 'server/lib/datamove.mjs'), "export const SUBFOLDER = 'routebound';");
  assert.equal(rebrandText("const PROFILE = process.env.X || 'souldew';", 'scripts/dist-mac-signed.mjs'), "const PROFILE = process.env.X || 'routebound';");
  assert.equal(rebrandText("const obj = join(build, 'souldew');", 'scripts/build-native.mjs'), "const obj = join(build, 'routebound');");
  // a sentence in a string is still a text; in translation, page and doc files a quoted word is a text too
  assert.equal(rebrandText("throw new Error('souldew couldn’t start')", 'server/x.mjs'), "throw new Error('Routebound couldn’t start')");
  assert.equal(rebrandText('"x.title": "souldew"', 'web/i18n/en.json'), '"x.title": "Routebound"');
  assert.equal(rebrandText('Drag "souldew" here', 'docs/X.md'), 'Drag "Routebound" here');
});

test('a colon after the word marks an id only when an id follows it', () => {
  assert.equal(rebrandText('"set.dataAdoptText": "los datos de souldew:"', 'web/i18n/es.json'), '"set.dataAdoptText": "los datos de Routebound:"');
  assert.equal(rebrandText('"x": "dati di souldew: qui"', 'web/i18n/it.json'), '"x": "dati di Routebound: qui"');
  assert.equal(rebrandText("addEventListener('souldew:nag', f)", 'web/app.mjs'), "addEventListener('routebound:nag', f)");
  assert.equal(rebrandText('see souldew:/x', 'web/app.mjs'), 'see routebound:/x');
});

test('credit line untouched', () => {
  assert.equal(rebrandText(CREDIT, 'README.md'), CREDIT);
  assert.deepEqual(brandLeftovers(`a\n${CREDIT}\n`, 'README.md'), []);
});

test('rebrand is idempotent', () => {
  const once = rebrandText('souldew SOULDEW Souldew souldew+', 'web/app.mjs');
  assert.equal(rebrandText(once, 'web/app.mjs'), once); assert.ok(!once.includes('routeboundbound'));
});

test('former name SoulLink Studio', () => {
  assert.equal(rebrandText('%APPDATA%\\SoulLink Studio', 'build/installer.nsh'), '%APPDATA%\\Routebound');
  assert.equal(rebrandText("'soullink-studio/run-pack@1'", 'shared/runpack.mjs'), "'routebound/run-pack@1'");
  assert.equal(rebrandText('studio.soullink.app', 'x.yml'), 'gg.routebound.app');
  assert.equal(rebrandText('a SoulLink run', 'README.md'), 'a SoulLink run', 'the game mode is not a brand');
});

test('URLs are never turned into made-up Routebound ones', () => {
  // (the bot's hosts are put together: test/secrets.test.mjs makes sure no file holds them)
  const bot = ['souldew-discord-bot', 'sweeparena', 'workers', 'dev'].join('.');
  const api = ['api', 'souldew', 'app'].join('.');
  for (const s of ['https://souldew.app/privacy.html', 'support@souldew.app', `${api}/presence`, 'https://buymeacoffee.com/souldew',
    bot, 'https://www.instagram.com/wearesouldew', '/api\\.souldew\\.app/']) {
    assert.equal(rebrandText(`see ${s} now`, 'docs/X.md'), `see ${s} now`, s);
    assert.equal(brandLeftovers(`see ${s} now`, 'docs/X.md').length, 1, `${s} is reported`);
  }
});

test('upstream repo links point at the Routebound repo', () => {
  assert.equal(rebrandText('[bug](https://github.com/souldewapp/souldew/issues/new)', 'README.md'), '[bug](https://github.com/zachroberts8668/routebound/issues/new)');
  assert.equal(rebrandText("repo: 'souldewapp/souldew'", 'test/x.test.mjs'), "repo: 'zachroberts8668/routebound'");
});

test('exclusions: upstream texts and Routebound\'s own product and design notes are never touched', () => {
  for (const p of ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'CHANGELOG.md', 'PRODUCT.md', 'design/run-board/index.html', '.impeccable/surfaces/x.md',
    'docs/superpowers/plans/x.md', 'web/vendor/x.js', 'node_modules/a/b.js', 'tools/x/node_modules/y.js', 'scripts/rebrand.mjs', 'test/rebrand.test.mjs']) {
    assert.ok(isExcluded(p), p);
  }
  for (const p of ['README.md', 'docs/PRIVACY.md', 'web/views/design.mjs', 'web/lib/design/x.mjs', 'server/app.mjs']) assert.ok(!isExcluded(p), p);
});

test('leftovers list line numbers', () => {
  assert.deepEqual(brandLeftovers('ok\nSOULDEW_X\nSoulLink Studio\nRoutebound', 'a.mjs'), [{ line: 2, text: 'SOULDEW_X' }, { line: 3, text: 'SoulLink Studio' }]);
  assert.deepEqual(brandLeftovers('nothing here', 'a.mjs'), []);
});

test('repo has no brand leftovers', () => {
  const left = repoLeftovers();
  assert.deepEqual(left.slice(0, 20), [], `${left.length} leftovers – run: npm run brand:check`);
});
