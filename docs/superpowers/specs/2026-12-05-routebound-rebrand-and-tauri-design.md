# Routebound: rebrand and move from Electron to Tauri/Rust

Date: 2026-12-05 · Branch: `routebound` · Fork of souldewapp/souldew (GPL-3.0) at v3.2.1

## Intent

Routebound is a fork of souldew (Pokémon SoulLink / Nuzlocke app: library, emulator, live memory tracking,
P2P sync, randomizer, OBS overlays). The owner wants it to be **their own product** and **smaller and faster**:
Electron is slow and resource-hungry. The path is to get off Electron first (biggest win), then rebuild the
backend in Rust step by step, keeping the app working at every step. A feature review follows once the
rebranded Tauri app runs.

## Goals

1. Rebrand to **Routebound** everywhere a user, a stream viewer or another app can see it.
2. Routebound runs on its **own sync network** – it never meets souldew players (owner decision).
3. Replace Electron with **Tauri 2** (system webview), Node server kept as a sidecar at first.
4. Port the Node server to **Rust** module by module until Node is gone.
5. Measurably smaller and lighter than the Electron build (see Success).

## Non-goals

- Rewriting the web UI (`web/`, ~82k lines) – it stays HTML/JS in the webview.
- Rewriting the emulator cores or native hosts (`native/`, C/C++) or the Java randomizer – they stay and are
  launched as today.
- Staying merge-compatible with upstream. Cherry-picking upstream fixes is fine; tracking upstream is not a goal.
- New features. Those come from the feature review, a separate step.

## Anti-goals (failure even if it "works")

- Anything that still talks to souldew's infrastructure (accounts, hub, API, Discord bot, update feed).
- An auto-updater that could install souldew over Routebound.
- Weeks of a broken app during the migration.
- Removing the GPL license or the credit to souldew.

## Constraints and facts from the code

- Electron shell is small (~2.3k lines, `electron/`). It starts the Node server (`server/index.mjs`) and loads
  the window from `http://127.0.0.1:<port>`. The renderer authenticates to the server with an httpOnly cookie
  set by the shell (`electron/main.mjs:187`).
- Preload exposes `window.sls` with 14 IPC channels: `app-info, data-folder, data-folder-apply,
  data-folder-pick, data-folder-remove-old, gpu-info, open-external, overview-close, overview-open,
  overview-state, pick-files, relaunch, reveal, ui-scale`. Maintenance window exposes `window.souldewMove`.
- Other Electron APIs used: `dialog`, `shell`, `screen`, `powerSaveBlocker` (keep display awake),
  `safeStorage` (OS keychain), `nativeTheme`, `Menu`, session permission handlers (deny all but fullscreen
  and clipboard-write).
- The server sets COOP/COEP headers (`server/lib/csp.mjs`), needed for SharedArrayBuffer in the WASM
  emulators. These come from the server, so they keep working in any webview.
- Sync: Trystero over Nostr (WebRTC) with MQTT broker fallback; room app ID `soullink-studio-v1`
  (`web/lib/sync.mjs:12`). Sync already falls back to MQTT when `RTCPeerConnection` is missing
  (`web/lib/sync.mjs:552`).
- Hosted souldew services in the code: `accounts.souldew.app`, `api.souldew.app`, `souldew.app` (links,
  assets, `/u` profiles), `souldew-discord-bot.sweeparena.workers.dev`, GitHub release feed with
  souldew's signing key (`package.json` → `updates`).
- "souldew" appears ~7.8k times in 570 files. Most are i18n strings (~440 per language × 5), CHANGELOG,
  website, docs, native patches, test fixtures, and identifiers (`souldew_read_memory`, `SOULDEW_LIVE_URL`, …).
- 235 test files (`npm test`, Node test runner).

## Approaches considered

- **A. Tauri shell + Node sidecar, then port the server to Rust module by module. (Chosen.)** Drops Chromium
  (the bulk of size and RAM) within days; every step ships a working app; Rust grows behind the same
  HTTP API the UI already uses.
- B. Tauri + full Rust server rewrite in one go. Same end state, but a long broken period and ~48k lines
  ported without tests in between. Rejected.
- C. Pure Rust including a native UI (egui/iced). Rewrites 82k lines of UI for little extra speed. Rejected.

## Design

### Phase 0 – Rebrand (in the current Electron app)

Done first so the Electron test suite still verifies it before the shell changes.

**User-visible brand**
- Name `souldew` → `Routebound` (display), `routebound` (ids, file names, package name, binary,
  `desktopName`, app id e.g. `gg.routebound.app`). Window titles, menus, installer names, About.
- All 5 i18n files: replace the brand. Keep translations otherwise untouched. Grammar fixes where the brand
  was used as a German/French noun with articles are allowed.
- Stream overlays and OBS-facing text, Discord activity name.
- Art: banner, app icons, boot animation logo – replace with simple neutral placeholders (text wordmark,
  plain icon) clearly marked for later replacement. No souldew art left in the shipped app.

**Identifiers and protocol**
- Sync app ID → `routebound-v1`. Invite file extension / mime / deep-link scheme, if any, → routebound.
  Result: Routebound and souldew cannot see each other's rooms.
- Internal identifiers (`souldew_read_memory`, env vars like `SOULDEW_LIVE_URL`, native patch names,
  `souldew-sfx.patch`): rename to `routebound_*` / `ROUTEBOUND_*`. Where a native patch is applied
  to an upstream core by file name, rename consistently across `native/` and `scripts/`.
- Data folder: new name (`Routebound`). No migration from a souldew data folder (fresh product).

**Cut off souldew's infrastructure**
- Auto-updater: disabled (no feed, no key) until Routebound publishes its own releases. Keep the code path
  so it can be re-enabled with Routebound's repo and a new key; `scripts/check-pinned-keys.mjs` must not
  fail the build because of this.
- Accounts, community hub, `/u` profiles, "playing now" presence, Discord bot worker, remote assets from
  `souldew.app/assets`, "plus" packs if they fetch from souldew servers: **disabled and hidden in the UI**.
  They come back when Routebound's own backend exists (see "Routebound backend" below). The client code
  stays; its service address (`server/lib/accounts/contract.mjs`, `ACCOUNTS_URL` / `SLS_ACCOUNTS_URL`) is
  emptied so nothing calls souldew, and the features hide while no address is set.
- Discord Rich Presence: souldew's Discord app ID (`server/lib/discordactivity.mjs`) removed; Rich Presence
  off and hidden until the owner creates a Routebound Discord application and supplies its client ID.
- Sync relay (TURN): `server/lib/linkice.mjs` fetches short-lived Cloudflare TURN credentials from souldew's
  bot (`/link/ice`). That address is emptied in Phase 0 (sync uses STUN + MQTT fallback meanwhile), then
  pointed at **Routebound's own Cloudflare Worker** (Phase 0b).
- Links: remove Discord, Instagram, Buy-me-a-coffee, website, terms/privacy/impressum links pointing at
  souldew.app. Legal pages for hosted features are moot once those features are off.
- Public infrastructure that is not souldew's (Nostr relays, public MQTT brokers, EmulatorJS) stays.

**Repo**
- README rewritten for Routebound (short; screenshots later). `site/` (souldew's website, 12 MB) removed.
  CHANGELOG reset with a "forked from souldew 3.2.1" entry. docs/ rebranded where kept.
- GitHub repo renamed `zachroberts8668/souldew` → `zachroberts8668/routebound`; `upstream` remote kept.
- `LICENSE` unchanged (GPL-3.0). README and About get: "Routebound is based on souldew
  (github.com/souldewapp/souldew), GPL-3.0." `THIRD_PARTY_NOTICES.md` kept.

**Done when:** `npm test` and `npm run lint` pass; a grep for `souldew` returns only the credit lines,
the license/notices, the `upstream` remote, and CHANGELOG history; the app starts, plays a ROM, and two
local instances can sync with each other.

### Phase 0b – Routebound relay worker (owner decision: own Cloudflare)

- A small Cloudflare Worker in this repo (`infra/relay-worker/`) that answers the same `/link/ice` request
  `linkice.mjs` makes today and returns short-lived credentials from Cloudflare's TURN service (free tier).
  Same request/response shape as souldew's, so the app side only changes its address.
- Needs from the owner: a Cloudflare account, a TURN key (Cloudflare dashboard → Realtime → TURN), and
  deploying with `wrangler` (or giving the assistant a scoped API token to deploy). Key stays a Worker
  secret, never in the repo or the app.
- Abuse limits as souldew's has them, if visible from the client side (rate limit per IP, short TTL).
- Done when: two instances with direct connections blocked (`iceTransportPolicy: 'relay'`, which sync
  already supports) sync and do a link trade over the relay.

### Phase 1 – Tauri shell, Node sidecar

- New `src-tauri/` (Tauri 2, Rust). Electron stays as the shipped build on any platform where Tauri has
  not passed the checks below yet; it is removed only when Windows, macOS and Linux/Steam Deck all pass.
- Electron stays as a **dev-only dependency** for the ~21 tests that use it as a headless renderer or import
  `electron/guards.mjs` / `update-core.mjs` (logic moves to plain modules where trivial). The multi-instance
  e2e scripts (`scripts/link-e2e.mjs` etc.) are changed to run the server under plain Node instead of
  `ELECTRON_RUN_AS_NODE`, so sync stays checked automatically.
- Updater: the Electron updater is dropped with Electron. When Routebound publishes releases,
  `tauri-plugin-updater` with a new Routebound key replaces it (separate task). `check-pinned-keys.mjs`
  is adjusted to match.
- Startup: Tauri spawns the bundled Node runtime with `server/index.mjs` as a sidecar, reads the port it
  picked, sets the renderer cookie for that origin, then opens the main window on `http://127.0.0.1:<port>`.
  Sidecar is killed when the app quits.
- `window.sls` stays the same API for the UI: an initialization script defines `window.sls` on top of
  Tauri `invoke`, so `web/` does not change. Each of the 14 channels becomes a Tauri command
  (dialog/opener/shell/window plugins). `window.souldewMove` → `window.routeboundMove`, same way.
- Electron-only features mapped: `powerSaveBlocker` → keep-awake (plugin or small OS-specific Rust),
  `safeStorage` → `keyring` crate, `screen` → Tauri monitor API, `nativeTheme` → window theme, permissions →
  webview permission handling denying everything but fullscreen and clipboard-write where the platform allows.
- Overview (second) window → second Tauri webview window on the overview URL.
- Packaging: Tauri bundler for Windows (NSIS, x64), macOS (dmg, arm64 + x64), Linux (AppImage + deb).
  Native hosts, the JRE and the Node runtime are bundled as resources/sidecars.

**Early spike (first thing in Phase 1):** run the existing UI in Tauri on Windows (WebView2), macOS
(WKWebView) and Linux/Steam Deck (WebKitGTK) and check: WASM emulators with SharedArrayBuffer, WebGL,
Gamepad API, audio, and WebRTC sync. Expected risk: WebKitGTK's WebRTC. Fallback: sync already drops to
MQTT when `RTCPeerConnection` is missing; if WebRTC is present but broken there, force the MQTT path on
Linux. Report results before continuing.

**Done when:** all Phase 0 checks pass in the Tauri build on Windows, macOS and Linux/Steam Deck
(Linux may use the MQTT sync path); installer size and idle RAM recorded against Electron v3.2.1.

### Phase 2+ – Server to Rust, module by module

- Rust server inside the Tauri process (axum on 127.0.0.1, same routes, same JSON, same cookie auth).
  During the transition, requests the Rust server does not handle yet are proxied to the Node sidecar.
- **Ported route by route (vertical slices), not library by library.** Node never calls Rust. A slice takes
  a group of routes and ports everything under them; internal helpers (`zip`, `fsutil`, `paths`, `storage`)
  are ported as part of the first slice that needs them, and stay in Node too while other Node routes use them.
- Tests: for each slice, HTTP-level tests run against the Rust routes; tests that import the JS module
  directly (most of them) are ported to Rust unit tests using the same inputs and expected outputs, then the
  JS test is deleted together with the JS module.
- Slice order (builder may adjust after measuring), following the leaf-first grouping: file and archive handling (`zip, sevenzip, archive, fsutil,
  paths, storage`) → library and ROM detection (`library, roms, romloc, covers`) → patching
  (`shared/patchers`, `vcdiff`, `xz`) → saves and states (`savewatch, statefiles, saveimport`) → process
  launching of native hosts and the JRE (`native, emulator, azahar, ctr*`) → live memory bridge and stream
  API (`livebridge, liveruns, streamapi, wsstream`) → the rest.
- Code in `shared/` is used by both the UI and the server. It stays JS for the UI; the server-side uses
  get Rust ports with the existing JS tests turned into shared fixtures (same inputs → same outputs) so
  both sides stay in agreement.
- Each module moves with its tests: the existing `test/*.test.mjs` for that module must pass against the
  Rust route (HTTP-level) before the Node version is deleted.
- Node and the sidecar are removed when no route proxies to Node any more.

## Success

- Installer size and idle RAM of the Tauri build clearly below the Electron v3.2.1 build (record both;
  target: installer under half, idle RAM noticeably lower).
- No feature in scope lost along the way; the test suite passes at the end of every phase.

## Design track – Routebound's own look (owner request, runs alongside Phase 1)

Routebound gets its own visual identity and an improved UI, made with the **impeccable** design skill,
not a reskin of souldew's Game Boy / PS1 look. Its own process (direction, DESIGN.md, comps, critique)
decides the look; this doc only fixes the scope:
- Starts after Phase 0, so it works on rebranded code; Phase 0's placeholder art is temporary.
- Covers logo/icon, boot animation, design tokens (colour, type, spacing, motion) and the main screens
  (library, play, board/tracker, battle panel, SoulLink host/join, settings, overlays).
- The pre-existing impeccable findings in `web/` (side-tab borders, pulsing dots, glows) are triaged
  as part of this track.
- Keeps what souldew already does well: 5 languages, colour-blind-safe schemes, full keyboard control,
  reduced motion.
- Works only in `web/` (and overlay/icon assets), so it does not collide with the Tauri work in
  `src-tauri/` and `electron/`.

## Routebound backend (later, its own project)

The owner wants Routebound to run its own server for the hosted features, written in Rust and built out
from the client side we have. souldew's service
(`souldew-accounts`) is not in this repo; only the app's side is: `server/lib/accounts/` (~4.2k lines) and
the HTTP contract it calls (`contract.mjs`, ~29 endpoints, "souldew-accounts docs/API.md v1"), plus tests
with a fake service (`test/accounts.test.mjs`). Routebound's backend will be written from that contract
(Rust is a natural fit), then the app is pointed at it. It gets its own design after the feature review,
which decides which hosted features (accounts, friends, hub, profiles, presence, Discord, paid "plus"
tier) are worth rebuilding.

## Feature review (after Phase 1)

A separate write-up: what Routebound could add or improve, including the hosted features switched off in
Phase 0 (accounts, hub, presence, Discord) – rebuild on own backend or drop.

## Calls made by the assistant (owner may override)

- Rebrand happens before the shell swap, in Electron.
- Auto-updater disabled rather than pointed at a new feed.
- Hosted souldew features disabled and hidden, not removed from the code, until the feature review.
- `site/` removed; art replaced by neutral placeholders.
- App id `gg.routebound.app`, data folder `Routebound`, sync ID `routebound-v1`.
- Rust server runs inside the Tauri process, proxying unported routes to Node.
- Phase 2 ported route by route; JS tests that import modules directly become Rust unit tests.
- Electron kept as the shipped build per platform until Tauri passes there, and as a dev-only test dependency.
- Electron updater dropped; `tauri-plugin-updater` with a new key comes when releases start.
- Discord Rich Presence off until the owner supplies a Routebound Discord app ID.

## Left to the builder

- Exact Node runtime packaging for the sidecar (official Node binary vs. a single-file build).
- Tauri plugin choices per channel.
- Placeholder art.
- Port order within Phase 2 after measuring.
