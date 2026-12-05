# Routebound Phase 0 – Rebrand Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Turn the souldew fork into Routebound: its own name, ids, sync network and data folder, with every link to souldew's hosted services cut, while the Electron app and its test suite keep working.

**Architecture:** First cut hosted services behind one config module that ships empty (features hide when an address is empty; env overrides still work for tests and for Routebound's future server). Then change the identity values (app id, sync id, data folder, updater). Then a re-runnable codemod renames the brand everywhere else, with a check mode that fails CI on any leftover. Last, repo cleanup, credit, placeholder art.

**Tech Stack:** Node ≥22.15 (ESM), Electron 43, `node --test`, ESLint 9.

**Spec:** `docs/superpowers/specs/2026-12-05-routebound-rebrand-and-tauri-design.md` (Phase 0)

## Global Constraints

- Display name `Routebound`; ids, file names, binary, package name `routebound`; env prefix `ROUTEBOUND_` (replaces `SOULDEW_`).
- App id `gg.routebound.app`; data folder name `Routebound`; sync app id `routebound-v1`.
- No request may go to `souldew.app`, any `*.souldew.app` host, `souldew-discord-bot.sweeparena.workers.dev`, or souldew's GitHub release feed.
- Public non-souldew infrastructure stays: Nostr relays, the MQTT brokers in `web/lib/sync.mjs`, EmulatorJS.
- `SLS_*` env vars and `window.sls` are internal and stay as they are.
- `LICENSE` and `THIRD_PARTY_NOTICES.md` unchanged. Credit text, verbatim: `Routebound is based on souldew (github.com/souldewapp/souldew), GPL-3.0.`
- Routebound repo URL: `https://github.com/zachroberts8668/routebound`.
- `npm test` and `npm run lint` pass at the end of every task.

## Review Focus

1. **Signed-in leftovers:** a dev machine with an old `SLS_ACCOUNTS_URL` unset and no service → the app must not throw on start or on opening Settings; account UI is simply absent. (Task 1 test `account status without a service`.)
2. **Overlay coffee toast with no link:** a legendary encounter during live tracking must not show a toast with an empty link/QR. (Task 1 test `coffee never fires without a link`.)
3. **Sync with no TURN:** `linkIceServers()` with no relay address must return STUN-only quickly, not wait on a timeout to a dead host. (Task 1 test `ice without a relay address`.)
4. **Updater with no feed:** the About page "Check for updates" must report updates as off, never fetch, never error. (Task 2 test `updater off without a feed`.)
5. **Codemod idempotence:** running the rebrand codemod twice (e.g. after cherry-picking an upstream fix) must not produce `routeboundbound` or touch credit lines. (Task 3 test `rebrand is idempotent`.)

---

### Task 1: Cut souldew's hosted services

**Files:**
- Create: `server/lib/hosted.mjs`
- Modify: `server/lib/accounts/contract.mjs` (`ACCOUNTS_URL`, `accountsBase`), `server/lib/accounts/index.mjs` (status route ~line 466), `server/lib/liveruns.mjs` (lines 15–45), `server/lib/linkice.mjs`, `server/lib/discordactivity.mjs` (lines 13–18), `server/lib/pluspack.mjs` (allowed host check ~line 41), `shared/links.mjs`, `shared/coffee.mjs`, `web/lib/account.mjs`, plus the web UI entry points for account, hub, profiles, presence, plus, coffee/Discord/membership links (find with `grep -rn "useAccount\|LINKS\.\(coffee\|discord\|membership\)\|plus" web --include=*.mjs --include=*.js --include=*.html`, excluding `web/vendor`).
- Test: `test/hosted-off.test.mjs`; update existing tests that assert the old URLs (`test/accounts.test.mjs`, and any found by `grep -rln "souldew.app\|sweeparena" test`).

**Interfaces:**
- Produces: `server/lib/hosted.mjs` exporting
  `HOSTED = Object.freeze({ accounts: '', live: '', liveFallback: '', discordClientId: '', discordArtBase: '', web: '' })` and
  `hostedUrl(name: keyof HOSTED, env = process.env): string` – the env override if set and valid (same rules `accountsBase` uses today: https, or http on loopback), else `HOSTED[name]`; `''` means "off".
  Env overrides: `accounts` ← `SLS_ACCOUNTS_URL`; `live` ← `ROUTEBOUND_LIVE_URL`.
- Produces: `GET /api/account` returns `{ available: false }` (and nothing else is called) when `hostedUrl('accounts')` is `''`; otherwise its current shape plus `available: true`.
- Produces: `web/lib/account.mjs` `accountAvailable(): boolean` (false until status says `available: true`).
- Produces: `LINKS` in `shared/links.mjs`: `coffee: ''`, `discord: ''`, `membership: ''`, `github: 'https://github.com/zachroberts8668/routebound'`, `issues: 'https://github.com/zachroberts8668/routebound/issues'`; any other souldew URL in it → `''`.

- [ ] **Step 1: Write failing tests in `test/hosted-off.test.mjs`**

```js
test('hostedUrl is off by default', () => {
  for (const k of ['accounts', 'live', 'liveFallback', 'discordClientId', 'web']) assert.equal(hostedUrl(k, {}), '');
});
test('hostedUrl takes a valid override', () => {
  assert.equal(hostedUrl('accounts', { SLS_ACCOUNTS_URL: 'http://127.0.0.1:9999' }), 'http://127.0.0.1:9999');
  assert.equal(hostedUrl('accounts', { SLS_ACCOUNTS_URL: 'http://evil.example' }), '');
});
test('account status without a service', async () => { /* start the account module with env {} and a fetchImpl that throws */
  // GET /api/account → { available: false }; fetchImpl never called
});
test('ice without a relay address', async () => {
  const t0 = Date.now();
  const r = await linkIceServers({ env: {}, fetchImpl: () => { throw new Error('no fetch'); } });
  assert.equal(r.turn, false); assert.ok(Date.now() - t0 < 100);
});
test('discord activity is off without a client id', () => { /* the module's start/report entry returns without opening IPC */ });
test('coffee never fires without a link', () => { /* coffee rule with LINKS.coffee === '' → never shows, for any legendary */ });
test('no souldew URL left in server/shared runtime code', () => {
  // read every .mjs under server/ and shared/ ; assert none matches /souldew\.app|sweeparena\.workers\.dev|buymeacoffee\.com\/souldew|souldewapp\/souldew/
});
```

- [ ] **Step 2: Run** `node --test test/hosted-off.test.mjs` — Expected: FAIL (`hosted.mjs` missing).

- [ ] **Step 3: Implement `server/lib/hosted.mjs`, then point every module listed above at `hostedUrl(...)`** instead of its hard-coded souldew constant. `liveBases()` returns `[]` when `live` is off; `linkIceServers` returns `{ iceServers: [], turn: false, ttl: 0 }` without fetching when `liveBases()` is empty; Discord activity does nothing when `discordClientId` is `''`; pluspack accepts only `hostedUrl('accounts')` (refuse all when `''`); coffee rule returns "never" when `LINKS.coffee` is `''`. Rename `SOULDEW_LIVE_URL` → `ROUTEBOUND_LIVE_URL` and `SOULDEW_LINK_ICE` → `ROUTEBOUND_LINK_ICE` in these modules and their tests.

- [ ] **Step 4: Hide the UI.** Every account / hub / profile / presence / plus entry point renders nothing when `accountAvailable()` is false; every coffee / Discord / membership link or button renders nothing when its `LINKS` value is `''`. Remote images from `souldew.app/assets` are removed (local fallback or nothing).

- [ ] **Step 5: Run** `node --test test/hosted-off.test.mjs` then `npm test` and `npm run lint` — Expected: all PASS (fix old tests that asserted souldew URLs to use env overrides).

- [ ] **Step 6: Manual check** `npm run app`: Settings has no account/hub section, no coffee/Discord links; app console shows no request to a souldew host.

- [ ] **Step 7: Commit** `git commit -m "Cut souldew hosted services behind empty hosted config"`

---

### Task 2: Routebound identity (app id, sync network, data folder, updater)

**Files:**
- Modify: `package.json` (`name`, `description`, `homepage`, `repository`, `bugs`, `funding` removed, `author`, `desktopName` → `routebound.desktop`, `build.appId`, `build.productName`, `build.copyright`, the three `NS*UsageDescription` strings, `updates` → `{}`; remove `node scripts/check-pinned-keys.mjs && ` from every `dist*` script), `web/lib/sync.mjs:12`, `electron/main.mjs:30-53`, `server/lib/paths.mjs:1-4` (comment), `electron/updater.mjs`, `scripts/release.mjs` and `scripts/dist-mac-signed.mjs` (drop the pinned-keys call), the Linux `.desktop` file wherever the build defines it.
- Test: `test/identity.test.mjs`; update `test/update.test.mjs` if it reads `package.json` updates.

**Interfaces:**
- Produces: `APP_ID = 'routebound-v1'` in `web/lib/sync.mjs`.
- Produces: `app.setName('routebound')`; `DEFAULT_DATA = join(APP_DATA, 'Routebound')`; maintenance folder `routebound-maintenance`; `SOULDEW_APPDATA_DIR` → `ROUTEBOUND_APPDATA_DIR`. No migration from `SoulLink Studio`.
- Produces: updater state `{ status: 'off' }` with no network call when `updates.feed`/`updates.repo` is missing.

- [ ] **Step 1: Write failing tests in `test/identity.test.mjs`**

```js
test('package identity', () => {
  const p = JSON.parse(readFileSync('package.json', 'utf8'));
  assert.equal(p.name, 'routebound'); assert.equal(p.build.appId, 'gg.routebound.app');
  assert.equal(p.build.productName, 'Routebound'); assert.deepEqual(p.updates, {});
  assert.ok(!JSON.stringify(p).toLowerCase().includes('souldew'));
});
test('sync network id', async () => { assert.match(readFileSync('web/lib/sync.mjs', 'utf8'), /const APP_ID = 'routebound-v1';/); });
test('data folder name', () => {
  const m = readFileSync('electron/main.mjs', 'utf8');
  assert.match(m, /join\(APP_DATA, 'Routebound'\)/); assert.ok(!m.includes('SoulLink Studio'));
});
test('updater off without a feed', async () => { /* updater core with config {} and a fetch that throws → state.status === 'off', fetch never called */ });
```

- [ ] **Step 2: Run** `node --test test/identity.test.mjs` — Expected: FAIL.
- [ ] **Step 3: Make the changes listed under Files.** The updater keeps its code; with no feed it sets `status: 'off'` and the About page shows updates as off (i18n key text: "Updates are off in this build").
- [ ] **Step 4: Run** `node --test test/identity.test.mjs`, `npm test`, `npm run lint` — Expected: PASS.
- [ ] **Step 5: Commit** `git commit -m "Routebound identity: app id, sync network, data folder, updater off"`

---

### Task 3: Rebrand codemod with check mode

**Files:**
- Create: `scripts/rebrand.mjs`
- Test: `test/rebrand.test.mjs`
- Modify (by running the codemod): every text file in the repo except the exclusions below; rename brand-named files with `git mv` (the 11 `native/*-patch/souldew-*.patch` files → `routebound-*.patch`, `souldew starten.bat`/`.command` → `routebound starten.*`), and update every reference to the renamed files (`scripts/build-native.mjs`, `scripts/build-ctr.mjs` and any other place found by grep).

**Interfaces:**
- Produces: `rebrandText(text: string, path: string): string` and `brandLeftovers(text: string, path: string): Array<{ line: number, text: string }>`.
- CLI: `node scripts/rebrand.mjs` (apply), `node scripts/rebrand.mjs --check` (exit 1 and list leftovers). Add `"brand:check": "node scripts/rebrand.mjs --check"` to `package.json` scripts and run it in `npm test` via a test (below).
- Rules, in order (case-sensitive):
  1. Skip any line containing the credit text or `souldewapp/souldew` (upstream references are allowed only on credit lines).
  2. In display contexts – `web/i18n/*.json` values, `electron/texts.mjs`, visible text in `web/**/*.html`, `docs/**/*.md`, `README.md` – `souldew+` → `Routebound+`, `souldew` / `Souldew` → `Routebound`, `souldews` → `Routebound's` (en) / `Routebounds` (de, fr, es, it: leave as `Routebounds`).
  3. Everywhere else: `SOULDEW` → `ROUTEBOUND`, `Souldew` → `Routebound`, `souldew` → `routebound`.
  4. A word already reading `routebound`/`Routebound`/`ROUTEBOUND` is never matched again (rule matches `souldew` only).
- Exclusions (never touched, never reported): `.git/`, `node_modules/`, `web/vendor/`, `LICENSE`, `THIRD_PARTY_NOTICES.md`, `CHANGELOG.md`, `docs/superpowers/`, `scripts/rebrand.mjs`, `test/rebrand.test.mjs`, binary files (detect NUL byte in the first 8 KB).

- [ ] **Step 1: Write failing tests in `test/rebrand.test.mjs`**

```js
test('code identifiers', () => {
  assert.equal(rebrandText('souldew_read_memory(SOULDEW_LIVE_URL)', 'native/x.c'), 'routebound_read_memory(ROUTEBOUND_LIVE_URL)');
});
test('display strings', () => {
  assert.equal(rebrandText('"title": "Welcome to souldew"', 'web/i18n/en.json'), '"title": "Welcome to Routebound"');
  assert.equal(rebrandText('"x": "souldew+ pack"', 'web/i18n/de.json'), '"x": "Routebound+ pack"');
});
test('credit line untouched', () => {
  const c = 'Routebound is based on souldew (github.com/souldewapp/souldew), GPL-3.0.';
  assert.equal(rebrandText(c, 'README.md'), c);
});
test('rebrand is idempotent', () => {
  const once = rebrandText('souldew SOULDEW Souldew souldew+', 'web/app.mjs');
  assert.equal(rebrandText(once, 'web/app.mjs'), once); assert.ok(!once.includes('routeboundbound'));
});
test('repo has no brand leftovers', () => { /* run the --check walk in-process → [] */ });
```

- [ ] **Step 2: Run** `node --test test/rebrand.test.mjs` — Expected: FAIL (module missing).
- [ ] **Step 3: Implement `scripts/rebrand.mjs`** with the rules and exclusions above; the walk uses `git ls-files` so untracked files are ignored.
- [ ] **Step 4: Run** `node --test test/rebrand.test.mjs` — Expected: the four unit tests PASS, `repo has no brand leftovers` FAILS (codemod not applied yet).
- [ ] **Step 5: Apply** `node scripts/rebrand.mjs`, do the `git mv` renames, fix references to renamed files, then review the diff of `web/i18n/de.json` and `fr.json` for grammar where the brand took an article; fix by hand.
- [ ] **Step 6: Run** `npm run brand:check`, `npm test`, `npm run lint` — Expected: no leftovers, all PASS. Native builds are not rebuilt here; run `node scripts/build-native.mjs --check` to confirm the renamed patch files are found.
- [ ] **Step 7: Commit** the codemod and test first, then the applied rename as a separate commit: `git commit -m "Add rebrand codemod"` / `git commit -m "Rebrand souldew to Routebound"`.

---

### Task 4: Repo cleanup, credit, placeholder art

**Files:**
- Delete: `site/`, `docs/media/banner.webp`, `docs/media/how-it-works.webp` (and any other souldew-branded image in `docs/media` that is referenced only by the old README).
- Modify: `README.md` (rewrite), `CHANGELOG.md` (reset), the About section of the web UI (where `LINKS.github` is shown), `build/icon.svg`, `build/icon.png`, `build/icon.ico`, `build/icon.icns`, `build/background.png`, `build/background@2x.png`, `build/dmg-background.html`, the boot animation logo (locate with `grep -rln "boot" web --include=*.mjs --include=*.html --include=*.css`, excluding `web/vendor`).
- Test: extend `test/identity.test.mjs`.

**Interfaces:** none new.

- [ ] **Step 1: Add failing tests to `test/identity.test.mjs`**

```js
test('credit in README and About', () => {
  const credit = 'Routebound is based on souldew (github.com/souldewapp/souldew), GPL-3.0.';
  assert.ok(readFileSync('README.md', 'utf8').includes(credit));
  assert.ok(readFileSync('web/i18n/en.json', 'utf8').includes(credit));
});
test('website removed', () => { assert.equal(existsSync('site'), false); });
```

- [ ] **Step 2: Run** — Expected: FAIL.
- [ ] **Step 3: Rewrite `README.md`**: one-paragraph description of Routebound (SoulLink for 2–4 players and solo Nuzlockes, emulator GB→3DS, live tracking, randomizer, P2P sync, OBS overlays), "contains no games" legal note kept from the old README, build/run commands from `package.json`, the credit line, license GPL-3.0. No screenshots, no social links.
- [ ] **Step 4: Reset `CHANGELOG.md`** to a single entry `## 0.1.0 – forked from souldew 3.2.1` listing: rebrand, own sync network, hosted services off, updater off. Set `package.json` `version` to `0.1.0`.
- [ ] **Step 5: Add the credit** as an i18n string shown in About (all 5 language files carry the same English credit text verbatim).
- [ ] **Step 6: Placeholder art**: a flat icon – solid `#2f5d50` rounded square with a white bold "R" – as `build/icon.svg`, exported to `icon.png` (1024×1024), `icon.ico` (16–256), `icon.icns`; DMG background and boot logo become the plain wordmark "Routebound" in the same colours. Mark each with a `PLACEHOLDER` comment or file note for the design track.
- [ ] **Step 7: Run** `npm test`, `npm run lint`, `npm run brand:check` — Expected: PASS.
- [ ] **Step 8: Commit** `git commit -m "Routebound README, changelog, credit and placeholder art; remove souldew site"`

---

### Task 5: Final verification and repo rename

**Files:** none (verification and GitHub settings).

- [ ] **Step 1: Run** `npm test`, `npm run lint`, `npm run brand:check` — Expected: all PASS.
- [ ] **Step 2: Grep** `git grep -n -i "souldew" -- . ':!LICENSE' ':!THIRD_PARTY_NOTICES.md' ':!CHANGELOG.md' ':!docs/superpowers'` — Expected: only lines containing the credit text.
- [ ] **Step 3: Manual** `npm run app`: title, menu and About say Routebound; a ROM from the library plays; two instances (second with `SLS_DATA_DIR` pointing elsewhere) host/join a SoulLink by code and see each other's teams.
- [ ] **Step 4: Ask the owner** before renaming the GitHub repo `zachroberts8668/souldew` → `zachroberts8668/routebound` and pushing the `routebound` branch; then `gh repo rename routebound -R zachroberts8668/souldew` and `git remote set-url origin https://github.com/zachroberts8668/routebound.git`.
