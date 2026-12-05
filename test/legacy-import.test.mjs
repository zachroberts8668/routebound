// Routebound reads the run packs of the app it was forked from (read-only), exports only its own ids, and does not tell
// the host that "everyone needs 3.1.0" – every Routebound build reads all six formats.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { PACK_FORMATS, LEGACY_FORMATS, PACK_FORMAT, packFormatOf, packFormatState, needsUpdateNote, FIRST_VERSION, SHINY_MIN_VERSION, SHINY_ANY_MIN_VERSION, TOGETHER_MIN_VERSION, TMS_MIN_VERSION } from '../shared/runpack.mjs';
import { MODES_MIN_VERSION } from '../shared/modes.mjs';
import { PACK_FORMATS as CODE_FORMATS } from '../web/lib/invitecode.mjs';
import { dmgAssetName, autoCheckShown } from '../shared/update.mjs';

const OLD = 'soullink' + '-studio';

test('a pack of the app Routebound was forked from imports: all six old ids are ok, a later one is "newer"', () => {
  for (let n = 1; n <= 6; n++) assert.equal(packFormatState({ format: `${OLD}/run-pack@${n}` }), 'ok', `@${n}`);
  assert.equal(packFormatState({ format: `${OLD}/run-pack@7` }), 'newer');
  assert.equal(packFormatState({ format: 'routebound/run-pack@7' }), 'newer');
  assert.equal(packFormatState({ format: 'other/run-pack@1' }), 'invalid');
  assert.deepEqual(CODE_FORMATS, PACK_FORMATS, 'the code invite reads the same formats');
});

test('export writes only routebound ids', () => {
  assert.equal(LEGACY_FORMATS.length, 6);
  for (const m of [{}, { mode: 'together' }, { mode: 'soullink', rules: { roulette: true } }, { shiny: { rate: 100, trainers: false } }]) {
    assert.match(packFormatOf(m).format, /^routebound\/run-pack@\d$/);
  }
  assert.equal(PACK_FORMAT, 'routebound/run-pack@1');
});

test('no "everyone needs 3.1.0" note: the min-version constants predate Routebound', () => {
  for (const v of [SHINY_MIN_VERSION, SHINY_ANY_MIN_VERSION, TOGETHER_MIN_VERSION, TMS_MIN_VERSION, MODES_MIN_VERSION]) {
    assert.equal(v, FIRST_VERSION);
    assert.equal(needsUpdateNote(v), false);
  }
  assert.equal(needsUpdateNote('0.2.0'), true, 'a later Routebound version still gets the note');
});

test('the dmg artifact name matches the name the updater and the release script look for', () => {
  const p = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'));
  const name = p.build.dmg.artifactName.replace('${version}', '1.2.3').replace('${arch}', 'arm64').replace('${ext}', 'dmg');
  assert.equal(name, dmgAssetName('1.2.3', 'arm64'));
});

test('"Check for updates automatically" is hidden when the build has no update feed', () => {
  assert.equal(autoCheckShown({ configured: false }), false);
  assert.equal(autoCheckShown(null), false);
  assert.equal(autoCheckShown({ configured: true }), true);
});
