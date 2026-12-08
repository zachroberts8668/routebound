# Phase 1b – Shell hardening Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Make the Tauri shell safe to use every day before Electron is removed. That means:
- A data-folder lock that both shells share.
- config.json written by one process only.
- The macOS background slowdown and the Dock-quit gap fixed.
- The still-open review findings from Phase 1 closed.

**Architecture:** The lock lives in the Node server code (`server/lib/datalock.mjs`), so the Tauri sidecar, the Electron main process and `npm start` all use the same code. The lock file is `<data folder>/routebound.lock`. Its holder rewrites a heartbeat every 10 s. A lock with an old heartbeat whose holder PID is dead is stale and is taken over at once. If the PID is still alive, the new start waits one heartbeat before deciding. That way PID reuse can only delay a start, never refuse it wrongly. The Tauri shell no longer writes config.json itself: it posts to a new shell-only sidecar route, and that route calls `saveConfig` inside the server process. The macOS fixes are Objective-C calls on the WKWebView and on the NSApplication delegate (`objc2`), built and checked on the Mac mini.

**Tech Stack:** Node 26 (node:test), Tauri 2 / tao 0.37.3, Rust 1.92, objc2 (macOS only).

**Spec:** `docs/superpowers/specs/2026-12-05-routebound-rebrand-and-tauri-design.md` (Phase 1). Also `docs/phase1-results.md`, sections "Known differences" and "Deferred review findings", and the "Known gaps" in `CLAUDE.md`.

## Global Constraints

- No "Poke" in any new name, text or file. `npm run brand:check` must pass.
- Electron stays and keeps working (`npm run app`). Its removal is NOT in this plan.
- Never run CI (`.github/workflows/tauri.yml`) and never push. Ask the owner first.
- Never kill processes by parent PID, and never kill all `node` processes. Stop only the PIDs you started.
- Never run the Electron and Tauri builds on one data folder at the same time (that is what Task 1 enforces).
- The user-facing text for a second copy stays exactly `ALREADY_RUNNING` from `server/lib/portprobe.mjs`.
- Mac work:
  - Use `ssh zach@zachs-mac-mini-1.taild69fbd.ts.net`, build in `/Volumes/Data/dev/routebound`.
  - Send code as a `git bundle` over scp, never by pushing.
- Git: if git reports dubious ownership, run it with `-c safe.directory=C:/Users/Zachr/dev/pokelink`.
- Checks before each commit:
  - `npm run lint`, `npm run brand:check`, and `cargo test` in `src-tauri/` (for Rust changes).
  - The relevant `node --test test/<file>.test.mjs`.
  - T93 in `test/sync.test.mjs` is a known flaky test.

## Review Focus

1. **A crashed copy leaves a lock behind.** The next start must open normally, without delay if the old PID is gone. Task 1 tests `stale lock with dead pid is taken over at once`.
2. **The computer wakes from sleep.** The holder's heartbeat is old, but it is alive. A copy started right then must refuse, not take over. Task 1 tests `stale beat with live pid that beats again → refuses`.
3. **Two copies start in the same instant.** Exactly one wins: the file is created with `wx`, which is atomic. Task 1 tests `two acquires at once → one ELOCKED`.
4. **The overview window moves while the sidecar is saving other settings.** No key may be lost (the race this plan removes). Task 3 tests that `/__shell/config` keeps other keys written just before.
5. **A data move is under way.** Its source folder is locked, so the other build can't open it half-copied. Task 2 tests a move-mode sidecar beside a normal start on the same pointer.

---

### Task 1: The data-folder lock module

**Files:**
- Create: `server/lib/datalock.mjs`
- Test: `test/datalock.test.mjs`

**Interfaces:**
- Produces:
  - `LOCK_FILE = 'routebound.lock'`, `BEAT_MS = 10_000`, `STALE_MS = 30_000`.
  - `acquireDataLock(dir: string, opts?: { pidAlive?: (pid) => boolean, now?: () => number, wait?: (ms) => Promise<void>, beatMs?: number }) -> Promise<DataLock>`.
    - It rejects with `Object.assign(new Error(ALREADY_RUNNING), { code: 'ELOCKED', plain: true })`.
  - `DataLock = { id: string, path: string, release(): void }`. `release` is idempotent, stops the heartbeat, and deletes the file only if it still holds `id`.
- The file's content is JSON: `{ id, pid, beat, started }`, where `id` is 16 random bytes as base64url and `beat` and `started` are epoch ms.

- [ ] **Step 1: Write the failing tests.** Each test uses its own `mkdtempSync` dir and injects `pidAlive`, `now` and `wait`, so the tests never sleep for real.
  - `free folder → lock file written with own pid and id`. Assert that the file parses and that `pid === process.pid`.
  - `fresh beat → ELOCKED` (another id, `beat = now() - 5_000`).
  - `stale lock with dead pid is taken over at once`. `beat = now() - 60_000`, `pidAlive = () => false`. Assert that `wait` was never called.
  - `stale beat with live pid that beats again → refuses`. `pidAlive = () => true`, and the `wait` stub rewrites the file with a newer `beat` before it resolves. Expect ELOCKED and `wait` called once with `BEAT_MS + 2_000`.
  - `stale beat with live pid that stays silent → taken over`. This covers PID reuse.
  - `unreadable or garbage lock file → taken over` (empty file, `{`).
  - `two acquires at once → one ELOCKED`. Use `Promise.allSettled` on two `acquireDataLock(dir)` calls: one fulfilled, one rejected with code ELOCKED.
  - `release deletes own lock only`. After a takeover by another id, the old holder's `release()` leaves the file.
  - `heartbeat rewrites beat`. With `beatMs: 20`, `beat` grows after 60 ms. Release in `finally`.
- [ ] **Step 2: Run them.** `node --test test/datalock.test.mjs`. Expected: FAIL (module missing).
- [ ] **Step 3: Implement `server/lib/datalock.mjs`.**
  - Create the file with `openSync(path, 'wx')`.
  - On `EEXIST`, read the holder:
    - fresh beat → refuse;
    - stale with a dead PID → take over;
    - stale with a live PID → `await wait(BEAT_MS + 2000)`, then refuse if `beat` changed, else take over.
  - To take over, `unlinkSync`, then retry the `wx` create once. If that fails with `EEXIST`, refuse.
  - The heartbeat is `setInterval(..., beatMs).unref()`. It rewrites the file with `writeFileAtomic` from `server/lib/fsutil.mjs`. If the file now holds another id, it stops and warns.
  - The default `pidAlive` is `process.kill(pid, 0)` in a try/catch. `EPERM` means alive.
  - Import `ALREADY_RUNNING` from `./portprobe.mjs`.
- [ ] **Step 4: Run the tests.** Expected: all PASS. Then run `npm run lint`.
- [ ] **Step 5: Commit.** `git add server/lib/datalock.mjs test/datalock.test.mjs && git commit -m "Data-folder lock shared by every way of starting Routebound"`

### Task 2: Take the lock in the sidecar, Electron and `npm start`

**Files:**
- Modify: `server/sidecar.mjs`:
  - normal branch: lock `start.dir` before `import('./app.mjs')`;
  - move branch: lock `start.move.from`;
  - missing mode: no lock;
  - release in the `exitWhenStdinCloses` callback.
- Modify: `electron/main.mjs`. In the normal start, lock `app.getPath('userData')` before `startServer`; in a move start, lock `start.move.from` before `runMove`. Release on `will-quit` before `app.relaunch`. The refusal uses the same `{ plain: true }` path as today's ALREADY_RUNNING.
- Modify: `server/index.mjs`. Lock `DATA_DIR` (from `server/lib/paths.mjs`). On ELOCKED, print the message and exit 1. Release on SIGINT and SIGTERM.
- Test: `test/sidecar.test.mjs` (new cases).

**Interfaces:**
- Consumes: `acquireDataLock` and `DataLock` from Task 1.

- [ ] **Step 1: Write the failing tests** in `test/sidecar.test.mjs`, using the existing `run(arg)` helper.
  - `second sidecar on the same appData but another port → ROUTEBOUND_FAILED ALREADY_RUNNING`. The first runs with `port: 0`, the second with `port: 0` and the same `appData`. Assert that the second line starts with `ROUTEBOUND_FAILED` and contains `already running`. The first one still answers.
  - `lock released when the shell goes away`. Close the first child's stdin and await exit 0, then assert that `<appData>/Routebound/routebound.lock` no longer exists.
  - `stale lock (dead pid) does not block a start`. Before starting, write a lock with `pid: 2147483646` and `beat: 0`. Expect `ROUTEBOUND_READY`.
  - `move start locks the move's source folder`. Write a pointer with a `move` (shaped like the existing maintenance tests in this file). Start in move mode, then assert `<from>/routebound.lock` exists while it runs.
- [ ] **Step 2: Run them.** `node --test test/sidecar.test.mjs`. Expected: the new cases FAIL.
- [ ] **Step 3: Wire the lock** into the three entry points as listed under Files.
- [ ] **Step 4: Run** `node --test test/sidecar.test.mjs`, then the full `npm test`.
  - Expected: all pass except T93, if it flakes.
  - If an existing test starts two servers on one data folder, give the second its own `SLS_DATA_DIR`. Do not weaken the lock.
- [ ] **Step 5: Owner-free manual check.**
  - `npm start` in one terminal.
  - `PORT=7399 npm start` in a second terminal on the same data folder: it prints ALREADY_RUNNING and exits 1.
  - Stop the first one with Ctrl+C. Do not kill it by PID scan.
- [ ] **Step 6: Commit.** `git commit -m "Lock the data folder in the sidecar, the Electron app and npm start"`

### Task 3: config.json written only by the sidecar

**Files:**
- Modify: `server/sidecar.mjs`. Add a shell route `POST /__shell/config` with body `{ key, value }`, built like `dataFolderRoutes`: token via `fromShell`, and 403 otherwise. Mount it next to the data-folder routes through `shellRoutes`. If `shellRoutes` takes one handler, chain the two.
- Modify: `src-tauri/src/windows.rs`.
  - `patch_config(app, key, value)` now calls `crate::server` (POST `/__shell/config`) on a background thread (`tauri::async_runtime::spawn_blocking`).
  - Delete `patch_config_file` and its two tests.
  - Keep `read_config`: reading is safe.
- Test: `test/sidecar.test.mjs`, and a Rust unit test in `server.rs` for the request text (the pattern already exists at line ~142).

**Interfaces:**
- Produces: `CONFIG_KEYS_FROM_SHELL = ['overviewBounds']` in `server/sidecar.mjs`.
  - A key that is not allowed gets `400 {"error":"key not allowed"}`.
  - A good request gets `200 {"ok":true}` and calls `saveConfig({ [key]: value })` from `./app.mjs`, the same module instance.
- Consumes: `server::post`, or whatever `server.rs` already calls its request function. Use the existing one; don't add a second HTTP helper.

- [ ] **Step 1: Write the failing tests.**
  - `/__shell/config without the shell token → 403`.
  - `/__shell/config sets overviewBounds and keeps a key saved just before`. Use the page API to save another setting first (any existing settings PUT this file already uses), then post `overviewBounds`. Read `config.json` and check both keys are there.
  - `/__shell/config with key "lang" → 400`.
  - Rust: `config_patch_request_names_the_route`. `request_text("POST","/__shell/config",…)` contains `x-routebound-shell` and the JSON body.
- [ ] **Step 2: Run them.** Expected: FAIL (404 on the route).
- [ ] **Step 3: Implement** the route and the new `patch_config`. In a maintenance start (no server URL) `patch_config` does nothing and writes one `eprintln!`. The overview window can't be open then.
- [ ] **Step 4: Run** `node --test test/sidecar.test.mjs`, then `cargo test` and `cargo clippy -- -D warnings` in `src-tauri/`. Expected: PASS and clean.
- [ ] **Step 5: Commit.** `git commit -m "Tauri: config.json patches go through the sidecar"`
- [ ] **Step 6:** In `docs/phase1-results.md`:
  - Strike the findings "Task 5: patch_config read-modify-write races…" and "A data-folder lock … is deferred".
  - Change the "Electron and Tauri side by side" paragraph so it describes the lock.
  - Commit with the docs.

### Task 4: Still-open shell findings (Rust)

Each item below was checked against the code on 2026-12-07 and is still open. Fix them one commit at a time and add a unit test where the logic is pure.

**Files:** `src-tauri/src/{sidecar.rs,windows.rs,commands.rs,paths.rs,main.rs,lifecycle.rs}`

- [ ] **Step 1: Own-page userinfo** (`windows.rs` `main_navigation`). Only allow the own page when `username()` is empty and `password()` is `None`.
  - Test: `main_navigation("tauri://user@localhost/engine-stopped.html", APP, own)` returns `Nav::External`, or whatever the refused variant is called in the enum.
- [ ] **Step 2: Data dir in missing mode** is `None`, not `Some("")`. Find where `AppState.data_dir` is set from the ready line (`main.rs` ~113).
  - Test it through the ready-line parser in `sidecar.rs`: a line with `"dataDir":""` parses to `data_dir: None`.
- [ ] **Step 3: `force_kill` PID reuse.**
  - Kill through the `CommandChild` the shell holds (`CommandChild::kill`) when it is still held.
  - Use `taskkill /T` only for the child tree, and only after checking that the `Terminated` event has not arrived. Keep a `exited: AtomicBool` that the event loop sets.
  - Make the comment say exactly what is guaranteed.
  - No unit test (it is process-bound). Check by hand: quit during a long data move, and the sidecar's tree is gone in Task Manager.
- [ ] **Step 4: `reveal` and `open_external` run off the main thread.** Make them `async` commands (`#[tauri::command] pub async fn`). Behaviour stays the same.
- [ ] **Step 5: Two `overview_open` calls at once.** Guard them with an `AtomicBool` in `WindowState`: a second call while one is building returns `true` without building.
- [ ] **Step 6: `paths.rs` `without_verbatim_prefix`.** Strip the prefix on the `OsStr` (`as_encoded_bytes` and `strip_prefix(br"\\?\")`) instead of `to_string_lossy`.
  - Test: a path containing a non-UTF-8 char survives. This test is Windows-only (`#[cfg(windows)]`), built with `OsString::from_wide`.
- [ ] **Step 7: Second launch while starting.** If the single-instance callback fires before the main window exists, remember it in `AppState` (`focus_when_ready: AtomicBool`) and focus the window once it is created.
- [ ] **Step 8: Sidecar dies while the maintenance window is open.** Show the same engine-stopped dialog as in normal mode instead of exiting silently. Find the `Terminated` handling in `lifecycle.rs` and send the maintenance case down the existing engine-stopped path.
- [ ] **Step 9: Run** `cargo test` and `cargo clippy -- -D warnings`. Then `npm run tauri:dev` with a quick smoke test: the app opens, the overview opens, a game imports.
- [ ] **Step 10: Commit** each step separately, and strike the fixed lines in `docs/phase1-results.md`.

### Task 5: Still-open findings (Node and tooling)

**Files:** `server/lib/archive.mjs`, `server/sidecar.mjs`, `server/lib/maintenanceapi.mjs`, `scripts/tauri-build.mjs`, `docs/DEVELOPMENT.md`, `scripts/webview-probe.mjs`

- [ ] **Step 1:** Give the `archive.mjs` Worker `stdout: true`, so a stray log can never land on the sidecar's stdout protocol. Then check that the worker never writes to stdout.
  - Test in `test/sidecar.test.mjs`: after an archive import (reuse the import test that exists), stdout still has exactly one line.
- [ ] **Step 2:** Remove the duplicated `send` and `jsonBody` between `sidecar.mjs` and `maintenanceapi.mjs`: export them from `maintenanceapi.mjs` and import them in `sidecar.mjs`.
- [ ] **Step 3:** `createMaintenance` has an explicit `mode === 'missing'` branch and throws on anything that is neither `move` nor `missing`.
  - Test: `createMaintenance({ start: { mode: 'normal' } })` throws.
- [ ] **Step 4:** In `tauri-build.mjs`:
  - Parse `--target=X` as well as `--target X`.
  - `run()` fails on a spawn error (`r.error`).
  - `copyTree` warns once per skipped symlink.
  - Test in the existing script test, if there is one. Otherwise add `test/tauri-build-args.test.mjs` for the exported argument parser.
- [ ] **Step 5:** Fix the wording:
  - `DEVELOPMENT.md:281`: the test hard-codes the list.
  - The `webview-probe.mjs` header: add the flag to the config temporarily; the env var is ignored.
- [ ] **Step 6:** Run `npm test`, `npm run lint` and `npm run brand:check`. Commit, then strike the fixed lines in `docs/phase1-results.md`.

### Task 6: macOS – the game keeps running when the window is covered or hidden

Done on the Mac mini. The spike page from Phase 1 (`docs/phase1-spike.md` item 6) measures fps and timer rate.

**Files:**
- Modify: `src-tauri/Cargo.toml`. Add `[target.'cfg(target_os = "macos")'.dependencies]` with `objc2` and `objc2-foundation`, at the versions `tauri`/`wry` already pull in (check `Cargo.lock`).
- Create: `src-tauri/src/mac.rs` (`#[cfg(target_os = "macos")]`).

**Interfaces:**
- Produces: `mac::keep_running(window: &tauri::WebviewWindow)`. It is called on the main window right after it is built, in `main.rs`, and on the overview window.

- [ ] **Step 1: Baseline.** On the Mac mini, run the release build with a GBA game playing sound and record the fps for:
  - covered, after 90 s;
  - minimized, after 90 s.
  - This also answers the open question "does a game playing sound avoid the slowdown". Write it in `docs/phase1-spike.md`.
- [ ] **Step 2: Implement `keep_running`.**
  - Use `window.with_webview(|w| …)` to get the `WKWebView`.
  - If it responds to `_setWindowOcclusionDetectionEnabled:`, call it with `NO`. Check with `respondsToSelector`, so a WebKit without the method does nothing.
  - Keep one `NSProcessInfo.beginActivityWithOptions(NSActivityUserInitiated | NSActivityLatencyCritical, reason: "Playing a game")` for the app's lifetime. Store the token in a `OnceLock`.
- [ ] **Step 3: Measure again** for both cases. Done when covered holds ≥ 55 fps.
  - If minimized still drops to 0 fps, that is an accepted limit: write it in `docs/phase1-results.md` "Known differences" with the measured numbers. Do not go further into private APIs without asking the owner.
- [ ] **Step 4:** Run `cargo test` on Windows (the module must compile out) and `cargo build --release` on the Mac.
- [ ] **Step 5: Commit** on Windows: `git commit -m "macOS: keep the game running when the window is covered"`. Then update the Mac copy with a bundle.

### Task 7: macOS – Dock Quit, logout and shutdown ask about unsaved progress

**Files:** `src-tauri/src/mac.rs`, `src-tauri/src/lifecycle.rs`. Possibly `Cargo.toml`, if a tao update solves it.

**Interfaces:**
- Consumes: the existing ask-and-exit flow in `lifecycle.rs`, the one that `RunEvent::ExitRequested` and the window close button use today. Call that function; don't copy it.
- Produces: `mac::hook_should_terminate(app: AppHandle)`, called once after setup.

- [ ] **Step 1: Check the cheap fix first.**
  - Run `cargo update -p tao --dry-run` and read tao's CHANGELOG from 0.37.3 up to the newest version `tauri 2` accepts, looking for `applicationShouldTerminate` or ExitRequested on Dock quit.
  - If a compatible version fixes it, update, rebuild on the Mac, test Dock › Quit, then go to Step 4.
- [ ] **Step 2: Otherwise, add the method to tao's app delegate class.**
  - Use `objc2::runtime::AnyClass` on `NSApp().delegate().class()`, then `class_addMethod`. If the method already exists, use `method_setImplementation`.
  - The method is `applicationShouldTerminate:`.
  - If the flow says there is nothing to ask, return `NSTerminateNow`.
  - Otherwise return `NSTerminateLater`, run the ask flow on the main thread, and answer with `NSApp.replyToApplicationShouldTerminate(bool)`.
- [ ] **Step 3: Check by hand on the Mac** with a run open and unsaved progress:
  - Dock › Quit asks; Cancel keeps the app open.
  - Logout asks; Cancel stops the logout.
  - With nothing unsaved, both quit at once.
- [ ] **Step 4: Commit.** Remove the gap from `CLAUDE.md` "Known gaps" and from `docs/phase1-results.md`.

### Task 8: Wrap-up

- [ ] **Step 1:** On Windows, run the full `npm test`, `npm run lint`, `npm run brand:check`, and `cargo test` plus clippy. Run `npm run tauri:build` and confirm the NSIS installer still builds. Record the size in `docs/phase1-results.md`.
- [ ] **Step 2:** Add these owner checks to the Step 6 list in `docs/phase1-results.md`:
  - The lock: the Electron build open, then the Tauri build started gives ALREADY_RUNNING. This also works when the Electron copy is on a random port.
  - The overview window's place is kept after a restart.
- [ ] **Step 3:** Update `CLAUDE.md` "Where we are" (Phase 1b done, what is left for the Electron removal) and the memory file. Commit.
- [ ] **Step 4:** Ask the owner about pushing. Do not push without a yes.
