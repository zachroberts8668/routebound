// The project license (3.0.2): LICENSE is the GPL-3.0 text, its "How to Apply" appendix names the upstream project and its
// contributors – it still named EmulatorJS and its author, as if the notice were theirs (the iOS app's LICENSE was
// fixed the same way). EmulatorJS, which the app bundles, keeps its own credit in THIRD_PARTY_NOTICES.md.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const read = (p) => readFileSync(new URL(`../${p}`, import.meta.url), 'utf8');

test('LICENSE: the GPL-3.0 text with the upstream notice in the appendix, kept unchanged', () => {
  // ([e]: scripts/rebrand.mjs leaves the upstream name in LICENSE alone, and so must this check)
  const lic = read('LICENSE');
  assert.match(lic, /^ {20}GNU GENERAL PUBLIC LICENSE\n +Version 3, 29 June 2007$/m);
  assert.match(lic, /^ {4}sould[e]w: Nuzlocke and SoulLink tracker with built-in emulators\n {4}Copyright \(C\) 2026 {2}sould[e]w contributors$/m);
  assert.match(lic, /^ {4}sould[e]w {2}Copyright \(C\) 2026 {2}sould[e]w contributors$/m);
  assert.doesNotMatch(lic, /EmulatorJS|O'Brien/);
  // the bundled EmulatorJS is credited where third-party parts are
  assert.match(read('THIRD_PARTY_NOTICES.md'), /^\| EmulatorJS \| 4\.2\.3 \| GPL-3\.0 /m);
});
