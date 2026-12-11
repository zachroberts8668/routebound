# Phase 1 results – the Tauri build next to the Electron build

Phase 1 (`docs/superpowers/plans/2026-12-05-routebound-phase1-tauri.md`) put the existing app into a Tauri 2 shell
that runs the Node server as a sidecar. This page holds the Windows measurements against the Electron build, the
hand checks the owner still has to run, and the notes for the macOS and Linux tests. The spike's numbers are in
`docs/phase1-spike.md`; how to build is in `docs/DEVELOPMENT.md` › "Tauri build".

## Windows measurements (2026-12-06)

Windows 11 Pro 26320, NVIDIA RTX 5070 Ti, WebView2 159.0.4402.43; Tauri 2.12.7 (CLI 2.13.0), Rust 1.92, Node.js
22.23.5 sidecar; Electron 43.7.0. Both builds from the same tree, both **without the fast player and the 3DS part**
(`SLS_NO_NATIVE=1 SLS_NO_3DS=1` – neither is built on this PC), both with the Windows Java runtime.

| | Tauri (`npm run tauri:build`) | Electron (`npm run dist:win`) | Tauri vs Electron |
|---|---|---|---|
| Installer (NSIS) | **88.6 MB** (84.5 MiB) `Routebound_0.1.0_x64-setup.exe` (Phase 1b: 88.6 MB, 84.5 MiB, unchanged) | 169.8 MB (161.9 MiB) `routebound-0.1.0-win-x64-setup.exe` | −48 % |
| Installed size | **197.2 MB** (188.1 MiB), 1 739 files | 474.7 MB (452.7 MiB), 1 775 files | −58 % |
| Idle RAM, Working Set (60 s, library screen, all processes) | **570 MB** (567 / 572 / 570); 553 MB without the debug build's 2 console hosts | 738 MB (699 / 790 / 682 / 782) | −23 % (−25 %) |
| Idle RAM, Private bytes (≈ Task Manager "Memory") | **336 MB** (340 / 333 / 336); 333 MB without the console hosts | 409 MB (408 / 406 / 415 / 408) | −18 % |
| Cold start to the library screen, first start (new profile) | **1.9 s** median (1.89 / 1.84 / 2.68) | 2.8 s median (2.91 / 1.69 / 2.62 / 2.89) | ≈ −1 s |
| Start again (same profile) | 1.2 s | 1.7 s | |

Processes at idle: Tauri 11 – `routebound.exe` 39 MB WS, 7 × `msedgewebview2` 445–452 MB, `node` (the server)
60–67 MB, 2 × `conhost` 17 MB (debug build only); Electron 6 × `Routebound.exe`. The WebView2 runtime itself is part of
Windows and not counted in the installed size; the bundled Node binary (84 MB) is the largest part of the Tauri app.

### How it was measured

- **Installer:** the file size of each NSIS installer.
- **Installed size:** neither installer was installed (that would touch the real data folder, which both builds
  share). Tauri: the NSIS installer unpacked with 7-Zip (`7z x`), summed without `$PLUGINSDIR` (the installer's own
  plugins) – these are exactly the files the installer writes, without the uninstaller it generates. Electron:
  `dist/win-unpacked/`, which electron-builder's one-click installer copies as it is (plus its uninstaller).
- **Idle RAM and cold start:** a PowerShell script (kept out of the repo) started each app, found its window, and
  sampled a 40 × 23 grid of the window's pixels every ≈ 80 ms for 15 s. Cold start = the time from `Start-Process`
  until the first sample from which on the window stays the final picture (at most 2 % of the grid differs); every
  final picture was checked by screenshot to be the library screen with its one game. At 60 s it summed Working Set
  and Private bytes over the app's whole process tree (children by parent PID, started after their parent), then
  stopped that tree – nothing else.
- **Scratch data only:** each run had a new scratch data folder with `config.json` (onboarded, no boot animation, no
  sounds) and a library folder holding one Game Boy ROM; "start again" reused the first run's folder. Electron:
  the unpacked app with `--user-data-dir=<scratch>` (the data folder follows it). Tauri: a release build always uses
  the real `%APPDATA%\Routebound` (`ROUTEBOUND_APPDATA_DIR` is honoured by debug builds only, `src-tauri/src/paths.rs`),
  so the Tauri runs used **`npm run tauri:build -- --debug --no-bundle`**: the same bundle layout (resources and
  sidecar next to `target/debug/routebound.exe`, code from the resources, not the checkout), but an unoptimized Rust
  shell with a console window. Its `routebound.exe` (39 MB WS, 9 MB private) is the only part a release build changes;
  the release numbers should be the same or a little lower. The newest file in the real `%APPDATA%\Routebound` was
  unchanged before and after all runs.
- Single machine, few runs, not averaged beyond the medians above. One Electron run (window not found within 15 s by
  the script) was discarded and repeated.

### Found on the way: the bundled sidecar did not start on Windows

The first packaged run stopped at "Routebound could not start": Tauri's resource folder on Windows is a verbatim path
(`\\?\C:\…`) and Node cannot start a script below one (`EISDIR: lstat 'C:'`). `tauri dev` never showed it (the code
comes from the checkout there). Fixed in `src-tauri/src/paths.rs` (`without_verbatim_prefix`, with tests); after that
the bundle layout started its own server and showed the library (the runs above).

## Phase 0 checks on the installed Tauri build (Step 6) – owner

Install `src-tauri/target/release/bundle/nsis/Routebound_0.1.0_x64-setup.exe` (or the Windows artifact of
`tauri.yml`) and tick each. The installed app uses the real data folder `%APPDATA%\Routebound`, the same as the
Electron build.

- [ ] (owner) Library and ROM import
- [ ] (owner) Emulator with sound and controller
- [ ] (owner) Live tracking on a GBA game
- [ ] (owner) Sync with a second copy (`PORT=7374 SLS_DATA_DIR=<empty dir> npm start` as the other side)
- [ ] (owner) Randomizer (needs the bundled Java runtime)
- [ ] (owner) OBS overlay URL
- [ ] (owner) Settings
- [ ] (owner) Add games › "Add files" and "Use a folder" import without a 403 (the shell passes the native dialog's
      picks to the sidecar, `ROUTEBOUND_GRANT` in `src-tauri/src/sidecar.rs`; never run by hand yet)
- [ ] (owner) The emulator's fullscreen button fills the screen (the page asks for element fullscreen; the Electron
      build turned that into window fullscreen – check what WebView2 does, and that Esc and F11 leave it)
- [ ] (owner) In the installed build: Ctrl+R, F5, Alt+Left, Ctrl+P and Ctrl+F do nothing, and right-click in the app
      shows no Refresh / Save as / Print menu (WebView2's browser keys and context menu are off in release builds,
      `src-tauri/src/main.rs` lock_down_webview); the app's own keys (Ctrl+1–5, Ctrl+O, Ctrl+, , F11) still work, and
      copy / paste in text fields too
- [ ] (owner) Never run the Electron and Tauri builds at the same time (they share the data folder). Check: with the
      Electron build open, start the Tauri build – it says "Routebound is already running" and quits; and the other
      way round (the Electron build says the same). Another program on port 47390 instead still starts on a random
      port without a message
- [ ] (owner) The lock (Phase 1b): with the Electron build open, start the Tauri build – it says "Routebound is
      already running" (ALREADY_RUNNING) and quits; this also holds when the Electron copy is on a random port
- [ ] (owner) The overview window's place and size are kept after a restart
- [ ] (owner) `npm run tauri:dev` smoke test: the app opens, the overview window opens, a game imports.
- [ ] (owner) Quit during a long data move: afterwards no Routebound sidecar process tree is left in Task Manager: no node,
      no JRE (java) and no native host (the force-kill fallback, `src-tauri/src/sidecar.rs` `force_kill`)
- [ ] (owner) Process tree with the randomizer running (Phase 1c Task 2: the sidecar has its own job object, force-kill
      has a 5 s limit): start a randomizer run in the installed build, then quit from the window while it runs.
      Afterwards no node, java or native host process of Routebound is left in Task Manager
- [ ] (owner) A minimised game keeps playing (Phase 1c Task 5: `player.html` keeps RetroArch's visibility listener
      out, the background clock ticks the pacer): start a game, minimise the app for a few minutes, restore it. The
      game has moved on without a burst of catch-up. In the Tauri app on Windows the page does not go `hidden` when
      minimised, so it keeps playing with sound as before (not checked by ear). The hidden-page path (the game pauses
      silently) applies to a browser tab and to macOS
- [ ] (owner) An external emulator keeps running on a normal quit: start one (mGBA, melonDS or Azahar) from the app,
      quit normally: the emulator stays open (only a force-kill after the grace period closes it on Windows)
- [ ] (owner) The uninstaller leaves the data folder (box "Delete the application data" left unticked); ticked, it
      removes `%APPDATA%\Routebound`

Note: clippy is not installed on the Windows PC (`rustup component add clippy` would add it), so Phase 1b's Rust gate
was `cargo test` plus a warning-free build.

Not in this build: the fast player and the 3DS part (see above) – games play in the built-in browser emulator.

## macOS and Linux

Not built on this PC. `.github/workflows/tauri.yml` (run by hand, after a push) builds the macOS arm64 and x64 dmg
and the Linux AppImage and deb, runs `npm test` and `cargo test` first and keeps the bundles as artifacts. The macOS
runners never started for this repository before (`ci.yml`); the Mac mini can build instead
(`npm run tauri:build` there, see CLAUDE.md for the bundle transfer).

Mac pass (later; the owner decided on 2026-12-10 to do Windows first):

- Phase 1c Task 4 Step 7: measure the AudioWorklet background clock on the Mac (minimised and hidden windows: does the
  game keep its 60 fps; no burst on restore).
- Find the cause of the WebContent process being killed about every 120 s (WebKit's 8 GB footprint limit, game
  progress lost), then decide on a fix; the macOS hook from the original Phase 1c Task 5 belongs here.
- The logout/shutdown check below.
- A >= 10-min minimised run (Chromium's intensive timer throttling starts after 5 min hidden; Task 5 measured 3 min).

Things to check by hand on macOS:

- **Background:** measured in Phase 1b Task 6 (`docs/phase1-spike.md` › "Background on macOS"): a covered window
  now keeps 60 fps for about 45 s and then runs at 30 fps (was 0 fps); minimized or hidden the game stops. See
  "Known differences" below. A game playing sound does not avoid it.
- **Quit from the Dock, logout or system shutdown** ask about unsaved progress like the window close and ⌘Q
  (Phase 1b Task 7). tao 0.37.3 (and 0.38.0) have no `applicationShouldTerminate:` in their app delegate, so the
  shell adds it (`src-tauri/src/mac.rs` › `hook_should_terminate`): it answers "later", runs the quit gate
  (`src-tauri/src/lifecycle.rs`), and replies NO on "keep playing" or YES once quitting is final. Checked on the Mac
  mini with the quit Apple event (`osascript -e 'tell application id "gg.routebound.app" to quit'`, the event the
  Dock's Quit sends): with unsaved progress it asks; "keep playing" keeps the app running and the quit is cancelled;
  "quit anyway" quits; with nothing unsaved it quits at once. Logout and shutdown send the same event but were not
  tried – **owner check**: with a run open and unsaved progress, Apple menu › Log Out → the question appears;
  "keep playing" → macOS reports that Routebound cancelled the logout and stays logged in; Log Out again → "quit
  anyway" → the logout goes on. With nothing unsaved, Log Out goes through without a question. (Shutdown the same
  way, from Apple menu › Shut Down.) Also try it while Routebound is already quitting (press Log Out at the last
  moment of a quit) and during a data-folder move: a logout or shutdown is then cancelled and "Stop moving?" is
  asked instead.
- **Context menu and browser keys:** WebView2's are off in release builds; WKWebView's are not touched. Expected
  (unverified): right-click offers Reload and, with text selected, Look Up / Copy / Share / Speech; ⌘R is not
  bound by WKWebView itself (Routebound's own menu handles its keys). Check whether Reload in the context menu
  discards a running game; if so it needs a native hook (`WKUIDelegate` menu items) in a later task. Linux
  (WebKitGTK) likewise shows Back / Forward / Reload in its default context menu – check there too.
- **Webview data folder:** `data_directory` is ignored by WKWebView, so the page's storage (localStorage,
  IndexedDB) is in WebKit's own place for the app, not in `<data folder>/webview` – moving the data folder doesn't
  carry it.
- The bundle id `gg.routebound.app` ends in `.app` (Tauri warns on every build); consider changing it before a release.
- Unsigned: right-click › Open, or `xattr -dr com.apple.quarantine Routebound.app`.
- Gatekeeper/folder access: the Downloads / Desktop / Documents texts come from `src-tauri/Info.plist`.

Linux: nothing checked yet (WebKitGTK – autoplay, covered window, WebRTC host candidates, gamepad).

## Known differences from the Electron build

- Electron and Tauri side by side: every start (Tauri, Electron, `npm start`) takes a data-folder lock
  (`server/lib/datalock.mjs`: `<data folder>/routebound.lock`, refreshed by a heartbeat every 10 s) and refuses to
  start with "Routebound is already running" while another copy holds it, also when that copy is on a random port.
  A crashed copy's lock is taken over at once on the same computer. Each build still asks port 47390 first
  (`server/lib/portprobe.mjs`).

- **macOS: the game slows down or stops in the background** (Phase 1b Task 6, `src-tauri/src/mac.rs`; numbers in
  `docs/phase1-spike.md` › "Background on macOS"). Electron (`backgroundThrottling: false`) is expected to keep it at full speed; not measured on the Mac. With WKWebView's occlusion
  detection off and an App Nap activity held, a window fully covered by another window stays `visible` and runs the
  emulator at 60 fps for about 45 s, then WebKit drops it to **30 fps with 1 Hz timers** (before: `hidden` and
  **0 fps** within 2 s; the original spike had measured about 30 fps covered, while this baseline went hidden at 0 fps within 2 s – see `docs/phase1-spike.md` › "Background on macOS"). Minimized or hidden (⌘H) the page is `hidden` and the emulator stops (**0 fps**, timers
  1 Hz) – an accepted limit; the sound clock keeps running in every case. Getting past the 30 fps cap would need
  more of WebKit's private API (asked of the owner first). Phase 1c Task 4 adds a background clock (an AudioWorklet
  that ticks the emulator's pacer when display frames stall) meant to keep minimized and hidden windows running;
  its Mac result is pending. Task 4's Windows check (Step 6) was done in Phase 1c Task 5 in Edge: at first a
  minimised game still stood at 0 frames/s although the clock ticked, because RetroArch's own visibility listener
  paused the core for a hidden page. `player.html` now keeps that listener out; minimised the game then ran
  60 frames/s for 3 minutes, with no burst on restore. From the code, the game is silent while hidden (Emscripten's
  OpenAL schedules no sound for a hidden page, and `player.html` pauses its mixer then); not checked by ear. On the Mac this also applies to minimised and ⌘H windows; it needs the Mac check.

- "Stop moving your data?" (data folder move): Enter chooses **Stop the move**; in Electron the default is
  **Keep copying**. The dialog plugin (rfd 0.16) always makes the first button the default (`nDefaultButton: 0`),
  and swapping the buttons would make Escape stop the move. Left as it is.
- The NSIS installer has no privacy page and no "Routebound (safe graphics)" shortcut (no place in Tauri's
  template; see `src-tauri/nsis/hooks.nsh`).
- The bundle carries `web/emu-test.html`, which electron-builder leaves out (Tauri's resource list has no excludes;
  a few KB).

## Deferred review findings (for the next plan)

Findings from Phase 1b (carried to the next plan):

- macOS: the game page restarted itself once per background run (could lose unsaved progress). Known now (Phase 1c
  Tasks 3 and 5, `docs/phase1-spike.md`): on the Mac WebKit kills the page's WebContent process for passing its 8 GB
  footprint limit, about every 120 s in every window state, and reloads it. **Windows does not have it**: the same
  page in Edge (Chromium, as WebView2) stayed flat for 11 minutes (game renderer ≈ 320–390 MB private, JS heap
  ≈ 20 MB, Wasm heap 128 MB, no reload), visible and minimised. So it is WebKit-specific; the cause is still open and
  belongs to the Mac pass.
- macOS: a repeat `npm run tauri:build` fails on read-only JRE files under `src-tauri/target/release/tools`
  (workaround: `chmod -R u+w src-tauri/target/release/tools`).
- ~~Windows: `taskkill /T` still finds the sidecar's children by parent pid; the proper fix is a Job Object / process
  group at spawn.~~ Fixed (Phase 1c Task 2): the sidecar is spawned with `set_process_group(true)` and force-kill ends
  the whole job / group, with no pid lookup.
- ~~`CommandChild::kill` waits unbounded on quit.~~ Fixed (Phase 1c Task 2): the kill runs under a 5 s limit
  (`run_bounded`, `KILL_WAIT`).
- ~~Only the quit-time config POST has a short (2 s) timeout; the data-folder shell calls in `src-tauri/src/server.rs`
  still use a fixed 120 s read timeout.~~ Fixed (Phase 1c Task 1): 10 s for quick routes, 120 s only for `pick` and
  `remove-old`.
- macOS: drive the emulator off `requestAnimationFrame` so a covered or hidden window keeps ≥ 55 fps (the criterion
  is not met today).

Minor findings from the Phase 1 task reviews that were deferred. Some were fixed later in Phase 1: the final review's triage marked those as fixed (CSP, icon alpha, port fallback, placeholder maintenance server, `force_kill /T`, the stacked "Stop?" dialogs, mojibake).

- **Task 1:** tauri.conf.json csp null — set in Task 3.
- **Task 1:** build/icon.png has no alpha → macOS tauri build fails; generate RGBA icons (npx tauri icon) into src-tauri/icons.
- **Task 2:** falls-back-when-47390-taken test passes vacuously if 47390 already held elsewhere.
- **Task 2:** port-fallback logic twice in sidecar (listenWithFallback + startServer retry) — unify when Task 6 replaces placeholder.
- **Task 2:** move/missing ready-line boot token is ignored by placeholder; placeholder skips hostAllowed — Task 6 must wire both.
- **Task 3:** force_kill on macOS / Linux kills only the sidecar (through its CommandChild), not its own children; Windows uses `taskkill /T` for them, which finds children by parent pid (sidecar.rs force_kill says exactly what is guaranteed). The plugin's `set_process_group` (job object / process group) would make it exact.
- **Task 3:** mojibake en dash in sidecar.rs:94 comment.
- **Task 3:** DRY — hard-coded "20 seconds"; repeated parse→window→fail chain in main.rs.
- **Task 3:** engine-stopped.html uses private __TAURI_INTERNALS__.invoke.
- **Task 3:** fetch-node mac/linux up-to-date check trusts .sha256 stamp only.
- **Task 3:** no automated tests for watch/stop lifecycle state machine.
- **Task 4:** dialog titles/filter names English only (Electron uses app language).
- **Task 4:** core:event:allow-listen lets page listen to any event; sls.on allowlist cosmetic vs direct internals — keep shell emits scoped.
- **Task 4:** sidecar grant buffer 1 MiB cap silently drops huge grants.
- **Task 4:** no ordering guarantee between stdin grant and page's next HTTP request.
- **Task 4:** dialog_title surrogate split → U+FFFD (cosmetic).
- **Task 5:** menu differences — no shortcut text on emulator/interface-size items; English labels until page sends; no Edit menu on win/linux; Linux menubar hidden (no show-on-Alt).
- **Task 5:** overview bounds saved as outer pos + inner size (Electron saved outer bounds) — drift if config shared.
- **Task 5:** element requestFullscreen doesn't fullscreen the window as Electron does.
- **Task 5:** no tests for run/ask/finish glue and fullscreen/ui-scale debouncing.
- **Task 5:** windows.rs 732 lines mixes nav guards, overview, ui scale, fullscreen, config IO — split.
- **Task 5:** full npm test not rerun clean after port-held failure; clippy not run.
- **Task 6:** "Stop moving your data?" — Enter = Stop (default), Escape = keep copying; compare with Electron.
- **Task 6:** some new dialog texts English only.
- **Task 6:** "Stop moving?" default is Stop (Electron: Keep copying, defaultId 1) — rfd limit; check TaskDialog default.
- **Task 6:** English-only folder-picker title and engine-stopped dialog — sidecar could send words.
- **Task 6:** no in-flight guard on ask_and_stop → stacked "Stop?" dialogs (maybe related to the one unexplained close-without-dialog).
- **Task 6:** move starts before maintenance window opens (Electron starts after show).
- **Task 7:** CI bundles set SLS_NO_NATIVE/SLS_NO_3DS → mac/linux test artifacts lack fast player + 3DS part.
