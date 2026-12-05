# Routebound Phase 1 – Tauri shell with Node sidecar – Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Routebound runs as a Tauri 2 app on the system webview. The existing Node server runs beside it as a sidecar, and `web/` is unchanged. Electron stays the shipped build until the Tauri build passes on all three platforms.

**Architecture:**
- At start the Tauri process launches a bundled Node runtime with a new `server/sidecar.mjs`. That script starts the existing server and prints one ready line with the URL and a one-time boot token.
- Tauri opens the main window on `/__boot?t=<token>`. The server answers by setting the renderer cookie and redirecting to `/`.
- An initialization script defines `window.sls` on top of Tauri `invoke`/`listen`, with the same shape as `electron/preload.cjs`, so the UI sees no difference.
- The sidecar is killed on quit. It also exits by itself if its stdin closes, so a crashed shell never leaves `node` running.

**Tech Stack:** Tauri 2, Rust (stable 1.92 on the dev machine), tauri-plugin-shell (sidecar), tauri-plugin-dialog, tauri-plugin-opener, tauri-plugin-single-instance, `keepawake` crate, and Node 22 LTS official binary as the sidecar. Tests use the Node test runner (`npm test`) for JS and `cargo test` for Rust.

**Spec:** `docs/superpowers/specs/2026-12-05-routebound-rebrand-and-tauri-design.md` (section "Phase 1 – Tauri shell, Node sidecar").

## Global Constraints

- `web/` does not change for the shell swap, except where a task below names a file. The `window.sls` API keeps exactly the members of `electron/preload.cjs`, and `window.routeboundMove` keeps those of `electron/maintenance-preload.cjs`.
- Electron stays: `npm run app` and the electron-builder `dist*` scripts keep working, and every existing test keeps passing. Electron is removed in a later plan, once all three platforms pass.
- Identity: app id `gg.routebound.app`, productName `Routebound`, binary / ids `routebound`, data folder `Routebound` (same location as the Electron build, resolved by the same `startMode` logic in Node).
- Fixed origin `http://127.0.0.1:47390`, falling back to a random port when 47390 is taken (the same rule as `electron/main.mjs:178`).
- The renderer cookie name is `sls_rt` (`server/lib/guard.mjs:71`): HttpOnly, SameSite=Strict, path `/`. The boot token is single-use and expires after 60 s.
- Webview permissions: deny everything except fullscreen and clipboard-write, where the platform lets us choose.
- No network request to any souldew host. The updater bridge answers `{ configured: false }`, as the Electron build does today.
- Hosted features stay off. The OS keychain (`secureStore`) is **not** wired in this plan: the accounts service is off, and the server runs without it as `npm start` does today (Ruling P1-1 below).
- Bundled targets: Windows NSIS x64, macOS dmg arm64 + x64, Linux AppImage + deb. The bundle includes the Node runtime, `server/`, `shared/`, `web/`, `tools/` (UPR + bridge), the native hosts and the JRE, the same resources as the electron-builder config.
- Linux may use the MQTT sync path if WebKitGTK's WebRTC fails (spec).
- `npm test`, `npm run lint`, `npm run brand:check` and `cargo test` (in `src-tauri/`) pass at the end of every task.

## Rulings made while planning (owner may override)

- **P1-1:** The keychain (`safeStorage` → `keyring`) is deferred to the Routebound backend plan, because no feature uses it while accounts are off. If wrong, it costs one small task later.
- **P1-2:** The boot cookie is set by a single-use server route, not by a webview cookie API. That works the same in WebView2, WKWebView and WebKitGTK. If wrong, nothing is lost.
- **P1-3:** Data-folder resolution and moves stay in Node (`server/lib/datamove.mjs` `startMode`). The sidecar reports the mode, and Tauri only shows the maintenance page. One implementation means no drift.
- **P1-4:** Webview storage lives in `<data folder>/webview`. Electron-profile localStorage and IndexedDB are not migrated, because Routebound has no installed users yet.

## Review Focus

1. **Port 47390 is already taken** (the Electron Routebound, or a second launch). A second launch focuses the running window (single-instance). A foreign program on the port leads to a random port with no error.
2. **The Node sidecar dies mid-session** (crash, killed by antivirus). The user sees a clear "Routebound's engine stopped" screen with a Restart button, never a blank or frozen window.
3. **Quitting with unsaved game progress, or the shell crashing.** Quitting asks first (`setUnsaved`). In every case no orphan `node` process is left: the sidecar exits when its stdin closes.
4. **Data folder or user name with spaces or non-ASCII characters** (Windows `C:\Users\Zoë Müller\…`). The sidecar starts and the data is found. Paths travel as an argv array and as UTF-8 JSON, never through a shell string.
5. **The game is in a covered or minimized window, and the first sound plays before any click.** Emulator audio plays at boot, and the game keeps running when the window is covered (Electron turns Chromium backgrounding off). On WebView2 use the matching browser arguments, and record the WKWebView and WebKitGTK behaviour in the spike report.

Each line has a test in the task that owns it (Tasks 2, 3, 5, 6).

---

### Task 1: Spike – the existing UI in Tauri on all three webviews (GATE)

**Files:**
- Create: `src-tauri/` (minimal: `Cargo.toml`, `build.rs`, `tauri.conf.json`, `capabilities/default.json`, `src/main.rs`)
- Create: `.github/workflows/tauri-spike.yml`
- Create: `docs/phase1-spike.md`
- Modify: `package.json` (devDependency `@tauri-apps/cli`, script `"tauri": "tauri"`)

**Interfaces:**
- Produces: a `src-tauri/` skeleton that later tasks extend. Identifier `gg.routebound.app`, productName `Routebound`, window label `main`.

- [ ] **Step 1:** Scaffold `src-tauri/` with Tauri 2.
  - The window loads `http://127.0.0.1:7373`.
  - Dev only: `npm run tauri dev` with `beforeDevCommand` = `NO_OPEN=1 node server/index.mjs`.
  - Capabilities allow nothing yet.
- [ ] **Step 2:** Run it on Windows (WebView2). Load a GBA ROM you own, or the emulator test page `web/emu-test.html`, and check each item:
  1. `crossOriginIsolated === true` and `SharedArrayBuffer` defined. Check in the devtools console.
  2. WebGL draws.
  3. A gamepad is seen (`navigator.getGamepads()`).
  4. Audio plays without a click.
  5. A two-instance sync. Run a second copy with `PORT=7374` in a browser, join by code, and see a catch appear on both.
  6. The game keeps running when the window is covered.
  7. Note whether a WebRTC or MQTT path was used (sync debug panel or console).
- [ ] **Step 3:** Add `.github/workflows/tauri-spike.yml`.
  - Trigger: `workflow_dispatch`.
  - It builds unsigned debug bundles on `macos-14`, `ubuntu-22.04` and `windows-latest`, and uploads them as artifacts.
  - The sidecar is not bundled yet, so the spike build expects a server already running on 7373. Document this in the workflow's header comment.
- [ ] **Step 4:** Write `docs/phase1-spike.md`:
  - a results table (item × platform, ✅ / ❌ / not tested, with notes);
  - WebView2 browser arguments needed for audio and occlusion;
  - the measured idle RAM of the Tauri window plus the Node server, against the Electron build (`npm run app`), from Task Manager after 60 s idle on the library screen.
- [ ] **Step 5:** Run `cargo test` (empty passes), `npm test`, `npm run lint`. Commit `Phase 1 spike: existing UI in Tauri (Windows checked)`.
- [ ] **Step 6: STOP.** The controller reports the table to the owner and asks them to run the macOS and Linux / Steam Deck artifacts if they have those machines. Do not start Task 2 until the owner answers (spec: "Report results before continuing").

### Task 2: Sidecar entry and boot route (Node)

**Files:**
- Create: `server/sidecar.mjs`
- Modify: `server/app.mjs` (`startServer` gets a `bootToken` option; the route lives in a new `server/lib/boot.mjs`)
- Create: `server/lib/boot.mjs`
- Test: `test/sidecar.test.mjs`, `test/boot.test.mjs`

**Interfaces:**
- Produces:
  - `node server/sidecar.mjs <json>`. `<json>` is a single argv string: `{ appData, toolsDir, userDirs, port, packaged }`.
  - The sidecar prints exactly one line to stdout:
    `ROUTEBOUND_READY {"url":"http://127.0.0.1:47390","boot":"<token>","mode":"normal"|"move"|"missing","dataDir":"…"}`
  - On fatal error it prints `ROUTEBOUND_FAILED {"message":"…"}` and exits 1.
  - It exits 0 within 3 s of stdin closing, running `goOffline()` bounded, as in `server/index.mjs`.
- Produces: `createBoot({ secret, ttlMs = 60000, now = Date.now })` → `{ token, handle(req, res) → boolean }`.
  - `handle` answers `GET /__boot?t=<token>` once: 302 to `/` with `Set-Cookie: sls_rt=<secret>; HttpOnly; SameSite=Strict; Path=/`.
  - It returns 403 for a wrong, reused or expired token.
  - It returns false (not handled) for other paths.

- [ ] **Step 1: Write failing tests** in `test/boot.test.mjs`:
  - `boot sets the renderer cookie once`: the first request gives 302 with that exact Set-Cookie; the second with the same token gives 403.
  - `boot token expires`: `now` is advanced 60001 ms, giving 403.
  - `boot ignores other paths`: `handle` returns false for `/api/x`.
- [ ] **Step 2:** Run `node --test test/boot.test.mjs`. It must FAIL (module missing).
- [ ] **Step 3:** Implement `server/lib/boot.mjs`.
  - Compare tokens in constant time, as `rendererSecretError` does.
  - Wire it into `startServer({ bootToken })` ahead of all other routes.
  - Without `bootToken`, the route does not exist (404 as today).
- [ ] **Step 4: Write failing tests** in `test/sidecar.test.mjs`. Spawn `process.execPath server/sidecar.mjs <json>` with a temp `appData`.
  - `prints one ready line`: matches `/^ROUTEBOUND_READY \{/`, and the JSON has url, boot, `mode:"normal"`, and dataDir = `<appData>/Routebound`.
  - `falls back when 47390 is taken`: occupy the port with a `net` server first; url has another port.
  - `exits when stdin closes`: close the child's stdin and expect exit code 0 within 3000 ms.
  - `unicode and spaces in paths`: appData `<tmp>/Zoë Müller dir` → ready, and dataDir exists on disk.
  - `bad json fails clearly`: argv `{` → stdout `ROUTEBOUND_FAILED`, exit code 1.
- [ ] **Step 5:** Run them. They must FAIL.
- [ ] **Step 6:** Implement `server/sidecar.mjs`.
  - Resolve the data dir with `startMode` from `server/lib/datamove.mjs`, exactly as `electron/main.mjs:44-53` does.
  - Set `SLS_DATA_DIR`, `SLS_TOOLS_DIR` and `SLS_USER_DIRS` the same way as `electron/main.mjs:65-75` before importing `server/app.mjs`.
  - Generate `rendererSecret` (32 random bytes, base64url).
  - Start on 47390, falling back to 0 on `EADDRINUSE`, and pass `rendererSecret`, `packaged`, `deferAccount: true`, `discord: true` and `bootToken`.
  - In `move` or `missing` mode, do **not** start the full server. Start only the maintenance API (Task 6), and still print the ready line with that mode.
- [ ] **Step 7:** Run the tests, `npm test`, `npm run lint`, `npm run brand:check`. Commit `Sidecar entry and one-time boot cookie route`.

### Task 3: Tauri shell starts the sidecar and opens the window

**Files:**
- Modify: `src-tauri/src/main.rs`
- Create: `src-tauri/src/sidecar.rs`
- Create: `src-tauri/src/paths.rs`
- Create: `scripts/fetch-node.mjs`
- Modify: `src-tauri/tauri.conf.json`
- Modify: `.gitignore` (`src-tauri/binaries/`)
- Modify: `web/` none

**Interfaces:**
- Consumes: the Task 2 ready line and `ROUTEBOUND_FAILED`.
- Produces:
  - `sidecar::parse_line(&str) -> Option<SidecarMsg>`, where `enum SidecarMsg { Ready { url: String, boot: String, mode: StartMode, data_dir: PathBuf }, Failed { message: String } }` and `enum StartMode { Normal, Move, Missing }`.
  - `AppState { server_url: Mutex<Option<String>>, data_dir, child }`, managed by Tauri, which later tasks read.

- [ ] **Step 1: Write failing Rust tests** in `sidecar.rs`:
  - `parses_ready` (an exact sample line from Task 2);
  - `parses_failed`;
  - `ignores_other_stdout` (`"  Routebound is running…"` → None);
  - `rejects_non_loopback_url` (url `http://evil.example` → None: only `http://127.0.0.1:<port>` is accepted).
- [ ] **Step 2:** Run `cargo test` in `src-tauri`. It must FAIL.
- [ ] **Step 3:** Implement the shell.
  - `scripts/fetch-node.mjs` downloads the official Node 22 LTS binary for the host target into `src-tauri/binaries/node-<target-triple>[.exe]` and verifies it against `SHASUMS256.txt` from nodejs.org. `tauri.conf.json` `bundle.externalBin: ["binaries/node"]`.
  - `server/`, `shared/`, `web/`, `tools/` and `package.json` go in `bundle.resources`.
  - On setup:
    - Spawn the sidecar with argv `[<resources>/server/sidecar.mjs, <json>]` via tauri-plugin-shell.
    - `appData` is the OS app-data dir (honour `ROUTEBOUND_APPDATA_DIR` in debug builds only).
    - Wait up to 20 s for the ready line.
    - `Normal`: create window `main` at `<url>/__boot?t=<boot>`.
    - `Move` / `Missing`: create the maintenance window (Task 6).
    - `Failed` or timeout: native error dialog with the message, then quit.
  - Single instance (tauri-plugin-single-instance): a second launch focuses `main` and exits.
  - On `RunEvent::Exit`, kill the child.
  - If the child exits while the app runs, navigate `main` to the `web/engine-stopped.html` page bundled as an app asset ("Routebound's engine stopped", Restart button → `relaunch` command). That needs `web/engine-stopped.html` as a new static file; this is the one `web/` file this task adds.
  - Webview data dir is `<data_dir>/webview`.
  - On Windows, `additional_browser_args` = the arguments recorded in `docs/phase1-spike.md`.
- [ ] **Step 4:** Run `cargo test` (PASS). `npm run tauri dev` must reach the library screen. Verify by hand, and note each result in the task report:
  - kill `node` in Task Manager → the engine-stopped page appears;
  - Restart → the app is back;
  - a second launch focuses the first;
  - quit → no `node.exe` left;
  - with Electron Routebound already running on 47390 → the Tauri build still starts.
- [ ] **Step 5:** Run `npm test`, `npm run lint`. Commit `Tauri shell runs the Node server as a sidecar`.

### Task 4: `window.sls` bridge – shape and simple commands

**Files:**
- Create: `src-tauri/bridge/sls.js` (initialization script, plain ES2019, no imports)
- Create: `src-tauri/src/commands.rs`
- Create: `src-tauri/src/guards.rs`
- Test: `test/tauri-bridge.test.mjs`; Rust tests in `guards.rs`

**Interfaces:**
- Consumes: `electron/preload.cjs` (the API to match), and `electron/guards.mjs` (the rules to port: which URLs `openExternal` may open, and which paths `reveal` may show).
- Produces Tauri commands, in snake_case, with the same arguments and results as the IPC handlers in `electron/main.mjs`:
  - `pick_files(opts)`, `reveal(path)`, `open_external(url)`, `app_info()`, `gpu_info()`, `relaunch()`;
  - `update_state | update_check | update_install | update_cancel | update_restart | update_show`, each answering `{ configured: false }` or a no-op;
  - `set_menu_labels(labels)`, `set_titlebar_colors(colors)` (a no-op on Tauri while native decorations are used).
- Produces events the shell emits to `main`: `navigate`, `menu`, `overview`, `fullscreen`, `ui-scale`, `quitting`. Each is forwarded by `sls.on(channel, fn)` with the same channel allowlist as `preload.cjs:52`.

- [ ] **Step 1: Write the failing test** in `test/tauri-bridge.test.mjs`:
  - `same API as the Electron preload`: evaluate `preload.cjs` with a fake `require('electron')` that records `exposeInMainWorld`. Evaluate `sls.js` with a fake `window.__TAURI_INTERNALS__` / `__TAURI__` that records `invoke` and `listen`. Assert that the deep key sets of both `window.sls` objects are equal (functions compared by name, nested `dataFolder`, `overview`, `update`).
  - `methods invoke the right command`: for every method, calling it invokes the snake_case command with the same argument (table-driven), e.g. `sls.dataFolder.pick('default')` → `invoke('data_folder_pick', { which: 'default' })`.
  - `on() refuses unknown channels`: `sls.on('evil', fn)` returns a no-op and calls no `listen`.
  - `platform`: `sls.platform` is one of `win32|darwin|linux`, taken from the Tauri OS value.
- [ ] **Step 2:** Run `node --test test/tauri-bridge.test.mjs`. It must FAIL.
- [ ] **Step 3:** Implement `sls.js`.
  - Inject it with `initialization_script` into window `main` only.
  - The capability grants the custom commands to the remote origin `http://127.0.0.1:*` only.
- [ ] **Step 4: Write failing Rust tests** in `guards.rs`. Port every case from the existing `test/guards.test.mjs` (or the test file that covers `electron/guards.mjs`) for the open-external and reveal rules: same inputs, same allow/deny.
- [ ] **Step 5:** Implement `guards.rs` and `commands.rs`.
  - Use tauri-plugin-dialog for `pick_files` and tauri-plugin-opener for `open_external` and `reveal`.
  - `app_info` returns the same fields as the Electron handler, with `shell: "tauri"` added.
  - `gpu_info` returns `{ backend: "webview", webview: <name+version> }`.
- [ ] **Step 6:** Run `cargo test`, `node --test test/tauri-bridge.test.mjs`, `npm test`, `npm run lint`. Commit `window.sls bridge on Tauri: same API, simple commands`.

### Task 5: Window behaviours – overview window, UI scale, keep awake, unsaved quit, menu, permissions

**Files:**
- Create: `src-tauri/src/windows.rs`
- Create: `src-tauri/src/lifecycle.rs`
- Modify: `src-tauri/src/commands.rs`
- Create: `src-tauri/bridge/overview.js`
- Test: Rust tests in `lifecycle.rs` and `windows.rs`

**Interfaces:**
- Consumes: `AppState` (Task 3), `sls.js` (Task 4).
- Produces commands:
  - `overview_open | overview_close | overview_state`. The overview window loads `<server_url>/overview.html` (the same `OVERVIEW_PATH` as `electron/main.mjs`) with `overview.js` defining `window.sls = { native: true, platform, overviewWindow: true }`. Bounds are saved and restored as in `main.mjs:388-470`.
  - `ui_scale(v?)`: webview zoom, with `fitUiScale` from `shared/uiscale.mjs` ported or called with the same results. It emits `ui-scale`.
  - `set_unsaved(info)`, `set_playing(on)`, `quit_ready()`.
- Produces: `lifecycle::QuitGate`, a pure state machine for the close/quit flow (`unsaved` info, `quitting` sent, `quit-ready` received, timeout 5 s), so it can be unit-tested without a window.

- [ ] **Step 1: Write failing Rust tests:**
  - `close_without_unsaved_quits_after_ready`;
  - `close_with_unsaved_asks_first` (the gate returns `Ask { title, text, keep, quit }`);
  - `keep_cancels_quit`;
  - `quit_ready_timeout_still_quits` (5 s);
  - `keep_awake_toggles_once` (repeated `set_playing(true)` holds one keep-awake guard; `false` releases it);
  - `overview_bounds_restored_only_on_connected_screen` (a port of the Electron rule, using monitor rectangles).
- [ ] **Step 2:** Run `cargo test`. It must FAIL.
- [ ] **Step 3:** Implement.
  - `keepawake` crate with display on.
  - Native menu: the same items and shortcuts as `electron/main.mjs:560-650`, labels from `set_menu_labels`. Menu clicks emit `menu`.
  - Fullscreen changes emit `fullscreen`.
  - Webview permissions: deny all but fullscreen and clipboard-write where the API allows. Note per platform in the report what can't be set.
  - Window theme dark, matching `nativeTheme.themeSource = 'dark'`.
- [ ] **Step 4:** Run `cargo test`, `npm test`, `npm run lint`. By hand in `npm run tauri dev`:
  - open and close the run overview window;
  - change Settings › General › Interface size;
  - start a game, try to close with unsaved progress (it asks), choose Keep, then quit;
  - check the display does not sleep while a game runs (a short screen timeout set for the test).

  Record the results in the report. Commit `Tauri window behaviours: overview, zoom, keep awake, quit gate, menu, permissions`.

### Task 6: Data folder and data move on Tauri

**Files:**
- Modify: `server/sidecar.mjs` (maintenance API in `move` / `missing` mode)
- Create: `server/lib/maintenanceapi.mjs`
- Create: `src-tauri/bridge/move.js` (`window.routeboundMove`)
- Modify: `src-tauri/src/commands.rs` (`data_folder | data_folder_pick | data_folder_apply | data_folder_remove_old`)
- Test: `test/maintenanceapi.test.mjs`, plus `test/tauri-bridge.test.mjs` extended for `routeboundMove`

**Interfaces:**
- Consumes:
  - `server/lib/datamove.mjs` (`startMode`, the move logic);
  - `electron/maintenance.mjs` (the flow to reproduce: state in, action out);
  - `electron/maintenance.html` (the page to serve; unchanged).
- Produces:
  - `createMaintenanceApi({ appData, defaultDir })` → an HTTP handler serving `GET /move/state`, `POST /move/action {name}`, and `/maintenance.html` with its assets. State events go over SSE `GET /move/events`.
  - `routeboundMove.state() / onState(fn) / action(name)` call those routes. They keep the same shape as `maintenance-preload.cjs`, so `maintenance.html` is unchanged.
  - The data-folder commands forward to the server's existing data-folder routes when they exist. Otherwise they reproduce the `electron/main.mjs` handlers. "Apply" writes the pointer and relaunches.

- [ ] **Step 1: Write failing tests** in `test/maintenanceapi.test.mjs`, using temp dirs:
  - `move mode reports state then completes`: a pointer to a new dir plus data in the old dir → state `moving` … `done`; files are at the new place.
  - `missing mode offers choices`: a pointer to a non-existent drive → state lists `retry`, `useDefault`.
  - `unknown action is refused`: 400.

  Extend `tauri-bridge.test.mjs`: `routeboundMove has the same API as maintenance-preload.cjs`.
- [ ] **Step 2:** Run them. They must FAIL.
- [ ] **Step 3:** Implement. Reuse `datamove.mjs` and do not duplicate move logic. Move whatever `electron/maintenance.mjs` does that isn't Electron-specific into `maintenanceapi.mjs`, and make `electron/maintenance.mjs` call it, so both shells share it.
- [ ] **Step 4:** Run the tests, `npm test` (including the existing datamove and datafolder tests), `npm run lint`, `cargo test`. By hand, in `npm run tauri dev`: Settings › Games › Data folder → move to a temp folder → the app restarts, the move screen shows progress, and the library is intact. Commit `Data folder and data move on Tauri, shared with Electron`.

### Task 7: Packaging, e2e on plain Node, CI for three platforms, measurements

**Files:**
- Modify: `src-tauri/tauri.conf.json` (bundle targets, icons from `build/icon.*`, resources incl. native hosts and JRE, NSIS options mirroring `build/installer.nsh` texts where Tauri's NSIS template allows)
- Create: `.github/workflows/tauri.yml` (replaces `tauri-spike.yml`)
- Modify: `scripts/link-e2e.mjs` and the other e2e scripts that use `ELECTRON_RUN_AS_NODE` (list from `grep -l ELECTRON_RUN_AS_NODE scripts`)
- Modify: `package.json` scripts `tauri:dev`, `tauri:build`
- Modify: `docs/DEVELOPMENT.md` (a "Tauri build" section)
- Create: `docs/phase1-results.md`
- Test: `test/tauri-config.test.mjs`

**Interfaces:**
- Consumes everything above.

- [ ] **Step 1: Write the failing test** in `test/tauri-config.test.mjs`. It reads `src-tauri/tauri.conf.json` and checks:
  - identifier `gg.routebound.app`, productName `Routebound`;
  - the targets include `nsis`, `dmg`, `appimage`, `deb`;
  - `externalBin` includes `binaries/node`;
  - resources include `server`, `shared`, `web`, `tools/upr`, `tools/upr-bridge`;
  - no URL in the config contains `souldew`;
  - the CSP or remote capability allows only `http://127.0.0.1:*`.
- [ ] **Step 2:** Run it. It must FAIL. Implement the config. Run it again: PASS.
- [ ] **Step 3:** Switch the e2e scripts to spawn `process.execPath` (plain Node) instead of Electron with `ELECTRON_RUN_AS_NODE`. Run `node scripts/link-e2e.mjs`, which must report its usual pass line.
- [ ] **Step 4:** `.github/workflows/tauri.yml`:
  - matrix `windows-latest`, `macos-14` (arm64 and x64 targets), `ubuntu-22.04`;
  - each job runs `node scripts/fetch-node.mjs`, `npm ci`, `npm test`, `cargo test`, then `npm run tauri:build`;
  - it uploads the bundles as artifacts;
  - no signing, no release upload.
- [ ] **Step 5:** Build locally on Windows: `npm run tauri:build`. Record in `docs/phase1-results.md`, against the Electron NSIS build from `npm run dist:win`:
  - installer size;
  - installed size;
  - idle RAM after 60 s on the library screen (all Routebound processes summed);
  - cold start time to the library screen.
- [ ] **Step 6:** Install the Tauri NSIS build. Run the Phase 0 checks by hand and tick each in `docs/phase1-results.md`:
  - library and ROM import;
  - emulator with sound and controller;
  - live tracking on a GBA game;
  - sync with a second copy;
  - randomizer (needs the JRE);
  - OBS overlay URL;
  - settings;
  - the uninstaller leaves the data folder.
- [ ] **Step 7:** Run `npm test`, `npm run lint`, `npm run brand:check`, `cargo test`. Commit `Tauri packaging, CI for three platforms, Phase 1 measurements`.
- [ ] **Step 8: STOP.** The controller reports the measurements to the owner and asks them to test the macOS and Linux artifacts. Electron is removed in a later plan only after all three platforms pass.
