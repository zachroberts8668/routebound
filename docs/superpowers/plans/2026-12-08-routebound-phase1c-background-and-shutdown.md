# Phase 1c – Background play and clean shutdown Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Fix the leftovers from Phase 1b, so the Tauri shell is ready for Electron to be removed:
- On macOS a game keeps running when its window is covered or hidden.
- On macOS we find out why the game page restarts by itself in the background.
- Quitting stops the engine and all its child processes on every platform, without waiting forever.
- The shell's calls to the engine stop waiting after a sensible time.

**Architecture:**
- **Pacing in the background.** `web/player.html` already catches the emulator core's `requestAnimationFrame` calls. It runs them through `web/lib/pacer.mjs`, which counts real elapsed time, so the pacer can be ticked from any clock without counting time twice.
  - Today the only clock besides display frames is a 25 ms `setInterval`. WebKit cuts timers to 1 Hz in the background, so that clock dies too.
  - This plan first measures, on the Mac, which clock still runs while the window is covered, minimised or hidden: a Worker's timer, an AudioWorklet's render callback, or neither. It then ticks the pacer from that clock whenever display frames stall.
- **Process tree.** The sidecar is spawned with tauri-plugin-shell's `set_process_group(true)`: a job object on Windows, a process group on Unix. That way `CommandChild::kill` stops the sidecar and all its children. The `taskkill /T` path, which finds children by parent PID, is removed. The kill runs on a helper thread with a time limit.
- **Timeouts.** `src-tauri/src/server.rs` gets a 10 s timeout for quick routes and keeps 120 s only for routes that really do long work.

**Tech Stack:** Node 26 (node:test), plain browser JS modules (`web/lib`), Tauri 2.12 / wry 0.57.4 / tauri-plugin-shell 2.6.0, Rust 1.92, macOS WKWebView (Mac mini).

**Spec:** `docs/superpowers/specs/2026-12-05-routebound-rebrand-and-tauri-design.md` (Phase 1). Also `docs/phase1-results.md` › "Deferred review findings" (the Phase 1b list) and `docs/phase1-spike.md` › "Background on macOS".

## Global Constraints

- No "Poke" in any new name, text or file. `npm run brand:check` must pass.
- Electron stays and keeps working (`npm run app`). Removing it is NOT in this plan: it waits until the owner's checks have passed on all three platforms.
- Never run CI (`.github/workflows/tauri.yml`) and never push. Ask the owner first.
- Processes:
  - Never kill processes by parent PID.
  - Never kill all `node` processes.
  - Stop only the PIDs you started.
- Never run the Electron and Tauri builds on one data folder at the same time.
- Mac work:
  - `ssh zach@zachs-mac-mini-1.taild69fbd.ts.net`; build in `/Volumes/Data/dev/routebound`.
  - Send code as a `git bundle` over scp, never by pushing.
  - Run the built `.app` from `~/`, not from `/Volumes/Data` (there it hangs on a permission prompt).
  - **Before any run that opens windows on the Mac, ask the owner whether its desktop is free.** They use it through RustDesk.
- Measurement code (probe routes, probe pages) goes into an uncommitted copy only, as in Phase 1b. What gets committed is the results table in `docs/phase1-spike.md`.
- Git: if git reports dubious ownership, use `-c safe.directory=C:/Users/Zachr/dev/pokelink`, or the env vars `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=C:/Users/Zachr/dev/pokelink`.
- Checks before each commit:
  - `npm run lint` and `npm run brand:check`.
  - `cargo test` in `src-tauri/` and a warning-free `cargo build` (Rust changes; clippy isn't installed).
  - The relevant `node --test test/<file>.test.mjs`.
  - T93 in `test/sync.test.mjs` is known to be flaky.

## Review Focus

1. **A game stays in the background for a long time** (10 min in another app). It must keep 1× speed, with no burst of catch-up frames when the window comes back. Task 4 tests `long stall then display frames again → at most 2 frames per tick`.
2. **Display frames and the background clock both fire** (rAF throttled to 30 fps, background clock at 100 Hz). The game must still run at 60 frames per second of game time, not faster. Task 4 tests `two clocks interleaved for 1 s → 60 ± 1 frames`.
3. **No game is running, or the game is paused.** The background clock must not run, so it costs no CPU and keeps no audio device awake. Task 4 tests that the clock is started only by `start()` and stopped by `stop()`, and player.html calls them on pause and resume.
4. **The engine hangs on quit while a child is running** (the randomizer's JRE, the fast player's native host). The app must still exit within `EXIT_GRACE` + `KILL_WAIT`, and no child may survive. Task 2 tests `run_bounded` with a closure that never returns; the owner check covers the process tree.
5. **The engine stops answering during a data-folder action.** The shell must show an error within 10 s, not after 2 minutes. A slow but working `remove-old` on a big folder must not be cut off. Task 1 tests a silent engine on a quick route and checks the route-to-timeout table.

---

### Task 1: Shell call timeouts

**Files:**
- Modify: `src-tauri/src/server.rs`

**Interfaces:**
- Produces:
  - `pub const QUICK_TIMEOUT: Duration = Duration::from_secs(10)` and `pub const LONG_TIMEOUT: Duration = Duration::from_secs(120)` (replaces `READ_TIMEOUT`). `CONFIG_TIMEOUT` (2 s) stays.
  - `fn timeout_for(path: &str) -> Duration`: the one route table. `get(app, path)` and `post(app, path, body)` keep their signatures and pass `timeout_for(path)` to `call_with_timeout`. `events` keeps no read timeout. No call site changes except where a comment names the old 120 s.
  - Long routes: `/__shell/data-folder/remove-old` (deletes a whole folder). `/__shell/data-folder/pick` is long only if its handler in `server/sidecar.mjs` (lines ~130–135, and the `df` method it calls) does file-system work that grows with the folder's size; read it and write the answer in the report. Everything else is quick.

- [ ] **Step 1: Write the failing tests** in `server.rs`'s test module, using the existing silent-listener pattern of `a_silent_engine_runs_into_the_read_timeout`:
  - `quick_timeout_is_ten_seconds`: `assert_eq!(QUICK_TIMEOUT, Duration::from_secs(10))` and `assert_eq!(LONG_TIMEOUT, Duration::from_secs(120))`.
  - `long_routes_are_only_the_slow_ones`: `timeout_for("/__shell/data-folder/remove-old") == LONG_TIMEOUT`; `QUICK_TIMEOUT` for `/__shell/data-folder`, `/__shell/data-folder/apply`, `/__shell/data-folder/unapply`, `/move/state`, `/move/action`; `pick` per the answer above.
- [ ] **Step 2: Run them.** `cargo test --manifest-path src-tauri/Cargo.toml server::` → FAIL (`QUICK_TIMEOUT` and `timeout_for` missing).
- [ ] **Step 3: Implement the constants and `timeout_for`, and use it in `get` / `post`.** Update the doc comment on the old `READ_TIMEOUT` line to explain the two classes.
- [ ] **Step 4: Run.** Full `cargo test` → PASS; `cargo build` → no warnings.
- [ ] **Step 5: Update `docs/phase1-results.md`.** In "Deferred review findings", mark the 120 s item as fixed (Phase 1c Task 1).
- [ ] **Step 6: Commit.** `Shell calls: 10 s timeout for quick sidecar routes, 120 s only for remove-old`.

---

### Task 2: The sidecar's process tree and a bounded kill

**Files:**
- Modify: `src-tauri/src/sidecar.rs`
- Modify: `docs/phase1-results.md` (deferred findings, owner checklist)

**Interfaces:**
- Consumes: `tauri_plugin_shell::process::Command::set_process_group(bool)` (2.6.0). On Windows it puts the child in a job object; on Unix it starts a new process group. `CommandChild::kill(self)` then kills the whole job or group, and afterwards calls `wait()` with no time limit.
- Produces:
  - `const KILL_WAIT: Duration = Duration::from_secs(5)`.
  - `fn run_bounded(f: impl FnOnce() + Send + 'static, limit: Duration) -> bool`. It runs `f` on a new thread and returns `true` if `f` finished within `limit`. Otherwise it returns `false` and leaves the thread to finish on its own.

- [ ] **Step 1: Write the failing tests** in `sidecar.rs`'s test module:
  - `run_bounded_returns_true_when_done`: a closure that returns at once, limit 1 s → `true`.
  - `run_bounded_gives_up_on_a_hang`: a closure that sleeps 10 s, limit 100 ms → `false`. Also assert the call returned in under 1 s (`Instant`).
- [ ] **Step 2: Run them.** `cargo test --manifest-path src-tauri/Cargo.toml sidecar::` → FAIL.
- [ ] **Step 3: Implement.**
  - In `spawn`, add `.set_process_group(true)` to the sidecar command.
  - In `force_kill`, remove the `taskkill /T` block and the `has_exited` check that guarded it, and run `child.kill()` through `run_bounded(…, KILL_WAIT)`. If it times out, `eprintln!` a line naming the pid and carry on quitting.
  - Do the same in `watch`'s start-failure path (`let _ = child.kill();`).
  - Rewrite the doc comment over `force_kill`: what is now guaranteed (the job or group holds every child the sidecar started; nothing is found by PID) and what is not (a child that put itself in another group or job on purpose).
  - Keep `has_exited` / `mark_exited` if other code uses them; delete them if nothing does.
- [ ] **Step 4: Run.** Full `cargo test` → PASS; `cargo build` → no warnings.
- [ ] **Step 5: Smoke-run on Windows.**
  - Run `npm run tauri:dev` and quit it normally with the window's close button.
  - The sidecar must still exit by itself through `ROUTEBOUND_QUIT`: the dev console shows no `still running … killing it` line.
  - Stop only the `tauri dev` process you started, by its PID.
- [ ] **Step 6: Update the docs.**
  - In `docs/phase1-results.md`, mark the `taskkill /T` and `CommandChild::kill` items in "Deferred review findings" as fixed.
  - In the owner checklist, the existing "quit during a data move leaves no node sidecar" check now also covers the JRE and the native host.
- [ ] **Step 7: Commit.** `Sidecar in its own job object / process group; force-kill stops the whole tree with a 5 s limit`.

---

### Task 3: macOS – measure the real player in the background, choose a clock, fix the repeat build

**Files:**
- Modify: `scripts/tauri-build.mjs` (the read-only JRE files)
- Modify: `docs/phase1-spike.md` (new table under "Background on macOS")
- Uncommitted on the Mac: a probe copy of `web/player.html` plus a probe route, as in Phase 1b (`docs/phase1-spike.md` describes that setup)

**Interfaces:**
- Produces: a decision recorded in `docs/phase1-spike.md`, as the line `Background clock: worklet` | `worker` | `none`. Task 4 reads it.

- [ ] **Step 1: Fix the repeat build.**
  - `npm run tauri:build` fails the second time on read-only JRE files under `src-tauri/target/release/tools`.
  - Before `scripts/tauri-build.mjs` deletes or overwrites that folder, make its files writable: walk it with `fs.chmodSync(p, stat.mode | 0o200)`, files only, and skip symlinks.
  - Add a test in the existing tauri-build test file if there is one (`test/tauri-config.test.mjs` or similar). The test makes a read-only file in a temp folder and checks that the helper makes it writable. Otherwise put the helper in a small exported function and test that.
  - Commit: `tauri-build: make the copied JRE writable before a rebuild replaces it`.
- [ ] **Step 2: Ask the owner whether the Mac desktop is free.** Wait for a yes before Step 4.
- [ ] **Step 3: Build on the Mac.**
  - Bundle and scp `HEAD`, then build the app with `SLS_NO_NATIVE=1 SLS_NO_3DS=1 npm run tauri:build -- --bundles app`. Running it twice also checks Step 1.
  - Copy the `.app` to `~/`.
- [ ] **Step 4: Measure.**
  - Use the uncommitted probe copy, with the same GBA game and the same states as Phase 1b: visible, covered, minimised, hidden (⌘H), each 100 s.
  - This time open **`player.html`**, the page players use, with the pacer. Phase 1b measured `emu-test.html`, which has no pacer.
  - Every 2 s, the probe reports:
    - the emulator's frames/s (`__emu.frame()`), rAF/s, and 100 ms timer ticks/s;
    - **a dedicated Worker's 10 ms `setInterval` messages received per second** on the main thread;
    - **an AudioWorklet's messages per second.** Its `process()` posts every 4th render quantum (≈ 10.7 ms at 48 kHz) on a context of its own, so the result doesn't depend on whether the game plays sound;
    - `visibilityState` and `performance.getEntriesByType('navigation')[0].type`, plus a load counter, so a restart shows up.
- [ ] **Step 5: Record the results.**
  - Add the table to `docs/phase1-spike.md` (Phase 1c, player.html).
  - Choose the clock:
    - `worklet` if its messages stay ≥ 80/s in covered, minimised and hidden;
    - else `worker` if that holds for the Worker;
    - else `none`, and note the best rate seen.
  - If player.html already keeps ≥ 55 frames/s while covered (the pacer runs 2 frames per 30 fps rAF tick), write that down as well.
  - Write the decision line.
- [ ] **Step 6: Commit.** `macOS background: player.html measured; background clock chosen`.

---

### Task 4: Tick the pacer from the background clock

Skip this task if Task 3 chose `none`. Record that in the ledger and in `docs/phase1-results.md` › "Known differences".

**Files:**
- Create: `web/lib/bgclock.mjs` (the switching logic, no DOM)
- Create: `web/lib/bgclock-worklet.js` if Task 3 chose `worklet`, or `web/lib/bgclock-worker.js` if it chose `worker`
- Modify: `web/player.html` (the `pacerReady` block, lines ~86–128)
- Test: `test/bgclock.test.mjs`

**Interfaces:**
- Consumes: `Pacer` from `web/lib/pacer.mjs`. `pacer.tick(t)` adds `t - pacer.last` (at most 250 ms) to the game time owed, so ticks from two clocks don't add up to double speed.
- Produces:
  - `STALL_MS = 20` and `BG_PERIOD_MS = 10`.
  - `export class BgClock { constructor({ pacer, now, after }) ; start() ; stop() ; onBeat(t) }`.
  - `start()` and `stop()` start and stop the underlying source through an injected `source = { start(cb), stop() }`. `onBeat(t)` ticks the pacer only when `t - pacer.last >= STALL_MS`, then calls `after()` (player.html passes `carryOn`). Re-check exact names against Task 3's choice; the shape stays.

- [ ] **Step 1: Write the failing tests.** Use a fake clock, a `Pacer` with a fake `now`, and a step that counts frames.
  - `display frames at 60 Hz → background beats tick nothing`: rAF ticks every 16.7 ms, beats every 10 ms, for 1 s. `bg.ticks === 0`, frames 60 ± 1.
  - `two clocks interleaved for 1 s → 60 ± 1 frames`: rAF at 33.3 ms (30 fps) plus beats every 10 ms.
  - `no display frames → beats keep 1× (60 ± 1 frames in 1 s)`.
  - `long stall then display frames again → at most 2 frames per tick`: no ticks for 600 s, then rAF at 60 Hz. No tick runs more than 2 frames.
  - `stop() stops the source; start() is idempotent` (the source's start is called once).
- [ ] **Step 2: Run them.** `node --test test/bgclock.test.mjs` → FAIL (module missing).
- [ ] **Step 3: Implement `bgclock.mjs` and the source file for the chosen clock.**
  - The worklet source runs its own `AudioContext({ latencyHint: 'playback' })`, plus an `AudioWorkletNode` connected to a `GainNode` with gain 0. Its port messages are the beats.
  - The worker source is a 10 ms `setInterval` that posts to the page.
- [ ] **Step 4: Wire it into `player.html`.**
  - Replace the 25 ms `setInterval` / 120 ms fallback with `BgClock`.
  - Start it when the game starts running and stop it when it pauses: hook the same place that calls `gm.toggleMainLoop` / `emu.pause` / `emu.play`. Find it with grep; `research/emulatorjs_api.md` lists the API.
  - On platforms where the chosen source fails to start (no AudioWorklet), fall back to the old `setInterval` behaviour.
- [ ] **Step 5: Run.** `node --test test/bgclock.test.mjs test/pacer.test.mjs` → PASS; `npm run lint`.
- [ ] **Step 6: Check on Windows that nothing got worse.**
  - Run `npm start`, open a GBA game in the browser for 30 s, then minimise it for 60 s.
  - The game keeps running (title music goes on), and the speed check doesn't warn.
  - Stop only the `npm start` PID you started.
- [ ] **Step 7: Check on the Mac** (ask the owner first, as in Task 3 Step 2).
  - Rebuild, rerun Task 3's probe with the new player.html, and add an "after" column.
  - Done when covered ≥ 55 fps. Write minimised and hidden down as they are; if they reach ≥ 55 fps as well, note it.
- [ ] **Step 8: Update the docs and commit.**
  - Update `docs/phase1-spike.md` and `docs/phase1-results.md` (the "Known differences" macOS line and the deferred item).
  - Commit: `Player: tick the pacer from a background clock when display frames stall (macOS covered/hidden)`.

---

### Task 5: macOS – why the game page restarts in the background

**Files:**
- Modify: `src-tauri/src/main.rs` (Builder: `on_web_content_process_terminate`, macOS only)
- Modify: `docs/phase1-spike.md` (findings), `docs/phase1-results.md` (deferred item)

**Interfaces:**
- Consumes: `tauri::Builder::on_web_content_process_terminate(|webview| …)` (tauri 2.12.5, macOS/iOS only). Without it, wry's navigation delegate implements `webViewWebContentProcessDidTerminate:` and does nothing.

- [ ] **Step 1: Add the hook** (cfg macOS). It does two things:
  - It logs `[webview] content process ended: <label>` to stderr.
  - It reloads that webview with `webview.reload()`, because otherwise it stays blank.

  No new tests (an OS callback); `cargo build` must stay warning-free on Windows.
- [ ] **Step 2: Reproduce on the Mac** (ask the owner first).
  - Use the Task 4 build plus the uncommitted probe (it reports load count and navigation type).
  - Do 3 runs of 10 min each, with the game in player.html and the window covered, then hidden.
  - Launch the app from Terminal (`~/Routebound.app/Contents/MacOS/<binary> 2> ~/rb-stderr.log`), so the hook's line is captured.
  - After each restart, save `log show --last 15m --predicate 'process == "<binary>" OR process BEGINSWITH "com.apple.WebKit"'`, filtered for `terminat|crash|jetsam|memory|exceed|reload`, to a scratch file.
- [ ] **Step 3: Record the cause** in `docs/phase1-spike.md`. Name exactly one of:
  - the WebContent process was killed (and why, from the log: memory, CPU limit, jetsam);
  - a page-level reload (navigation type `reload` with no termination);
  - the emulator restarted itself (load count unchanged, frame counter reset);
  - not reproduced in 3 runs.

  Quote the log lines.
- [ ] **Step 4: Act on the cause.**
  - **A navigation or emulator restart our code starts:** fix it here, with a test where the code allows one.
  - **WebKit killed the process:** keep the hook and record the reason. The fix (less memory, less background CPU, or saving before it happens) goes to the owner as a decision in the final report, not into this task.
  - **Not reproduced:** keep the hook so the next occurrence is logged, and say so.
- [ ] **Step 5: Run and commit.** `cargo test`, `cargo build` warning-free; update the deferred item in `docs/phase1-results.md`. Commit: `macOS: log and reload when the page's content process ends; background restart findings`.

---

### Task 6: Status docs

**Files:**
- Modify: `CLAUDE.md` ("Where we are", next step), `docs/phase1-results.md` (owner checklist)

- [ ] **Step 1: Update CLAUDE.md.**
  - Add a "Phase 1c" status line with the plan path.
  - Summarise what changed in one or two lines each: background clock, process tree, timeouts, restart cause.
  - Update the "Next step" to say what is left before Electron can be removed.
- [ ] **Step 2: Update the owner checklist in `docs/phase1-results.md`** with whatever Tasks 2–5 left for a person: the process-tree check with the randomizer running, and the Mac background check by hand.
- [ ] **Step 3: Run checks and commit.** Run `npm run lint`, `npm run brand:check` and the full `npm test` (only T93 may fail). Commit: `Docs: Phase 1c status and owner checks`.
