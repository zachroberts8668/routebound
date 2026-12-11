# Phase 1 spike – the existing UI in Tauri 2

The question: does the existing web UI (`web/`, served by the Node server) run unchanged in a Tauri 2 window on
all three system webviews – WebView2 (Windows), WKWebView (macOS) and WebKitGTK (Linux / Steam Deck)?

The spike shell is `src-tauri/`: one window (label `main`) that loads `http://127.0.0.1:7373`, no IPC commands, no
permissions, no sidecar. `npm run tauri dev` starts the server first (`scripts/tauri-dev-server.mjs`, the same as
`NO_OPEN=1 node server/index.mjs`). The manual CI build is `.github/workflows/tauri-spike.yml` (unsigned debug
bundles; start the server from a checkout before opening one).

Since Phase 1 Task 3 the shell starts the server itself as a sidecar (`src-tauri/src/sidecar.rs`,
`server/sidecar.mjs`), so `scripts/tauri-dev-server.mjs` and the port-7373 `devUrl` are gone; the notes below
describe the spike as it was.

## Results

Windows: Windows 11 Pro 26320, WebView2 159.0.4402.43, Tauri 2.13.0, NVIDIA RTX 5070 Ti. Checked over the Chrome
DevTools Protocol (`scripts/webview-probe.mjs`) with the browser arguments below, unless a note says otherwise.
The game test used `web/emu-test.html?core=gb&threads=1` with a Game Boy ROM the owner has (Pokémon Yellow, mGBA
core) – no GBA ROM was at hand; the same mGBA core runs GBA.

macOS: macOS 26.3.1, Apple M4 (Mac mini), WebKit 21623.2.7, Tauri 2.13.0, Rust 1.100, unsigned debug `.app`
(`npx tauri build --debug --bundles app`). WKWebView has no CDP, so a throwaway probe page (not committed) was
served on 127.0.0.1:7373 with the server's COOP/COEP headers; it ran the checks on load and posted the results and a
2-second heartbeat (rAF frames, timer ticks, visibility, audio clock) back to its server. Then the real server ran on
7373 and the app loaded the real UI (WebKit's network process connected, `/api/plus/dev/access` was requested); no
screenshot (`screencapture` over SSH lacks the Screen Recording permission) and no ROM on the Mac, so nothing
in the emulator was checked there.

| # | Check | Windows (WebView2) | macOS (WKWebView) | Linux / Steam Deck (WebKitGTK) |
|---|---|---|---|---|
| 1 | `crossOriginIsolated`, `SharedArrayBuffer` | ✅ `true`, `function` (server's COOP/COEP headers work unchanged) | ✅ `true`, `function`, `new SharedArrayBuffer()` works | not tested |
| 2 | WebGL draws | ✅ WebGL 2 via ANGLE/D3D11; the emulator draws into a WebGL canvas (screenshot over CDP shows the title screen) | ✅ WebGL 2 ("Apple GPU"), red clear + `readPixels` = `[255,0,0,255]`; emulator canvas **not tested** (no ROM on the Mac) | not tested |
| 3 | Gamepad seen | ✅ real pad (2026-12-05): an Xbox 360 controller shows up after the first button press as `Xbox 360 Controller for Windows (STANDARD GAMEPAD)`, `mapping: "standard"`, 17 buttons, 4 axes; pressing A shows up as button 0 and clears when released (read over CDP from the Tauri window). Owner check: a ROM loads and the pad plays it. Other apps (e.g. Steam, Game Bar) also react to the pad while it plays: that is Windows/XInput sharing the pad between apps, the same as in Electron, not something the app can block | ⚠️ API present (`getGamepads` is a function, no pads); real pad **not tested** | not tested |
| 4 | Audio without a click | ✅ with `--autoplay-policy=no-user-gesture-required`: `AudioContext` and the emulator's OpenAL context are `running`, `userActivation.hasBeenActive === false`. ❌ without it: `suspended`, and the emulator does not advance a single frame | ✅ (probe) no browser switch needed: a new `AudioContext` starts `suspended`, but `resume()` without any click resolves and it runs (`currentTime` advances, 48 kHz), `userActivation.hasBeenActive === false`. Emulator frames **not tested** (no ROM) | not tested |
| 5 | Two-instance sync (Tauri + browser on `PORT=7374`, catch on both) | ✅ owner test (2026-12-05): a SoulLink created in the Tauri window and joined by code from a browser copy; a catch on each side showed up on the other. The second copy needs its own data folder (`SLS_DATA_DIR=<dir>`), otherwise it shares the first copy's runs and refuses the invite ("You created this run on this computer"). Building blocks ✅: in-page WebRTC loopback data channel delivers a message; the MQTT relay WebSocket opens from the webview under the app's CSP (`test.mosquitto.org` open; `broker.emqx.io` and `broker.hivemq.com` failed from this network in Node too, so not a webview issue) | **not tested** (needs a person). Building blocks: ⚠️ in-page WebRTC loopback **fails** – WKWebView gathers **no host candidates** (none at all without STUN; with `stun:stun.l.google.com` only `srflx`, and the same-machine pair then fails, no NAT hairpin). The app's sync uses STUN (Cloudflare/Google), so peers on different networks should still connect; peers behind the same NAT may fall back to MQTT. ✅ MQTT WebSocket to `test.mosquitto.org` opens; emqx/hivemq fail from this network in Node too | not tested |
| 6 | Keeps running when covered / minimized | ✅ 57 emulator frames/s visible, fully covered by a topmost window, minimized for 4 s and minimized for 6 min (20 535 frames in 360 s); `setInterval` unthrottled; `visibilityState` stays `visible` | ❌ **Covered**: `visibilityState` stays `visible`, full speed for ≈ 45–60 s, then `requestAnimationFrame` drops to 30 fps and timers to 1 Hz. **Hidden** (app hidden, ⌘H equivalent): `visibilityState` `hidden`, rAF **0**, timers 1 Hz. `AudioContext` keeps running in both. Neither `backgroundThrottling: "disabled"` nor `NSAppSleepDisabled` changed this. Minimized **not tested** (needs Accessibility permission; expected like hidden). Phase 1b Task 6: see "Background on macOS" below | not tested |
| 7 | WebRTC or MQTT path used | **not tested** (needs the sync of item 5) | **not tested** (needs the sync of item 5) | not tested |

Owner steps for items 3, 5, 7 on Windows (and all items on macOS / Linux with the CI artifacts):

1. `npm run tauri dev` (Windows) – or `NO_OPEN=1 npm start` and then the downloaded bundle (macOS / Linux).
2. Gamepad: connect a controller, press a button, then in devtools (right-click › Inspect)
   `navigator.getGamepads().filter(Boolean).map(g => g.id)` shows it.
3. Sync: in a second terminal `PORT=7374 SLS_DATA_DIR=<empty dir> npm start` (PowerShell: `$env:PORT=7374; $env:SLS_DATA_DIR="<empty dir>"; npm start`), it opens a browser
   tab. Create a SoulLink in the Tauri window, join it from the browser tab by code, start the game on both and
   catch something (or log a catch by hand). It must appear on both sides.
4. Path: the sync debug panel or the console shows whether the partner is connected over WebRTC (direct) or the
   MQTT relay. Write it in the table.
5. Covered: start a game, cover the window with another app for a minute – the game and music go on.

## Background on macOS (Phase 1b Task 6)

Mac mini (M4, macOS 26.3.1, WebKit 21623.2.7.11.7), release `.app` (`SLS_NO_NATIVE=1 SLS_NO_3DS=1 npm run
tauri:build -- --bundles app`), 1920×1080 display kept awake, nobody at the desktop. A copy of the app (not
committed) opened `emu-test.html?core=gba&threads=1` with a GBA game whose title music plays (a Pokémon Emerald
hack, EmulatorJS mGBA core); a probe in the page reported every 2 s the emulator's frames/s (`__emu.frame()`),
`requestAnimationFrame`/s, 100 ms timer ticks/s, `visibilityState` and the OpenAL `AudioContext` clock to a route
added to that copy's server. Covered: a borderless opaque window at floating level over the whole screen. Minimized:
the window API (`plugin:window|minimize`, a capability added to the measurement build only). Hidden:
`NSRunningApplication.hide`. Each state 100 s. Single runs.

| State (after 90 s) | Before (7924e3b) | After (`mac.rs`, 7216c06) |
|---|---|---|
| Visible | 60 fps, rAF 60, timers 10/s | 60 fps, rAF 60, timers 10/s |
| Covered | **0 fps** – `hidden` within 2 s, rAF 0, timers 1 Hz | `visible`; 60 fps for ≈ 45 s, then **30 fps**, rAF 30, timers 1 Hz (at 90 s: 60 fps, only because the page restarted by itself at 77 s – see below) |
| Minimized | 0 fps, `hidden`, timers 1 Hz | 0 fps, `hidden`, timers 1 Hz |
| Hidden (⌘H) | 0 fps, `hidden`, timers 1 Hz | 0 fps, `hidden`, timers 1 Hz |

- **Does a game playing sound avoid the slowdown? No.** The `AudioContext` stays `running` and its clock advances
  in every state, but the emulator's frames are driven by `requestAnimationFrame`, which WebKit throttles anyway.
- Without the change, a window fully covered by an opaque window becomes `hidden` at once (0 fps); the spike's
  covered run stayed `visible` and dropped to 30 fps. With `_setWindowOcclusionDetectionEnabled: NO` the page stays
  `visible`, and after about 45 s WebKit's remaining throttle (30 fps rAF, 1 Hz timers) applies – the NSProcessInfo
  activity (no App Nap) doesn't lift it.
- The done criterion (covered ≥ 55 fps) is **not** met; minimized/hidden stopping is the accepted limit
  (`docs/phase1-results.md` › "Known differences"). Going further would mean more private WebKit API.
- Seen once in each run: the page restarted on its own (frame counter back to 0, no crash report) – in the baseline
  as the window was minimized (≈ 3 min after start), after the change 77 s into the covered phase (≈ 2 min after
  start). After that restart the covered page ran rAF at 60 fps again with timers still at 1 Hz until it was
  uncovered at 107 s. Not looked into; a running game reloaded in the background would lose unsaved progress, so it
  needs checking.

### Phase 1c: player.html, and a clock for the background (Phase 1c Task 3)

Same Mac, release `.app` built from 462232f plus an uncommitted probe, run from `~/`. This time the page is
**`web/player.html`** (the page players use, with the pacer, `?system=gba`, mGBA, threads on), opened as the
window's top page (in the app it is an iframe of the Play view), with the same kind of game (Pokémon Emerald hack,
title screen with music). Every 2 s the probe reported the emulator's frames/s (`__emu.frames()`), rAF/s, 100 ms
timer ticks/s, the messages/s from a dedicated Worker posting from a 10 ms `setInterval`, the messages/s from an
AudioWorklet (own `AudioContext`, 48 kHz, through a zero-gain GainNode, `process()` posts every 4th render
quantum: 93.75/s nominal), `visibilityState`, the navigation type and a load counter. States as in Phase 1b, 100 s
each. Two runs with the Worker and the worklet, one control run without them (single runs, not repeated beyond
that). Figures: mean over each phase from 4 s after the state change, the range of the 2 s samples in brackets;
frames, rAF and timers alike in all three runs, Worker and worklet from runs 1 and 2.

| State | frames/s | rAF/s | timers/s | Worker msgs/s | Worklet msgs/s |
|---|---|---|---|---|---|
| Visible | 60.0 | 60.0 | 10 | 73.5 (71–76) | 93.6 (89–94) |
| Covered | **60.0** (59.4–60.8, all 100 s) | 60.0 | 10 | 73.4 (71–76) | 93.7 (89–94) |
| Minimized | 0 | 0 | 1 | 71.0 (68–73) | 93.7 (89–94) |
| Hidden (⌘H) | 0 | 0 | 1 | 71.3 (68–73) | 93.7 (92–94) |

- **The AudioWorklet keeps its rate in every state**: 93.7/s on average, ≥ 89/s in every 2 s sample except the
  first one after a page load (≥ 87.5/s). The Worker gives only ≈ 73/s even when visible (its 10 ms interval fires
  about every 13.6 ms) and ≈ 71/s in the background: it is not throttled further, but it never reaches 80/s.
- **Covered: player.html kept 60 frames/s for the whole 100 s** in all three runs, also in the control run without
  the Worker and the worklet (no 2 s sample under 59, apart from the page restarts below), where Phase 1b's
  `emu-test.html` dropped to 30 fps after ≈ 45 s. So player.html already meets "≥ 55 frames/s covered" here.
  Caveat: the Mac's session was **locked** during all runs (nobody at the desk; the lock screen lay in front of
  every window, and in runs 2 and 3 another app's window also lay over the app's whole window), so "visible" was not
  really on screen. The floating cover window was confirmed on screen above the app. Worth checking once with the
  screen unlocked.
- Minimized and hidden: `visibilityState` `hidden`, rAF 0, timers 1 Hz, 0 frames/s, as in Phase 1b. The pacer's
  25 ms fallback timer (also 1 Hz then) didn't move the game either, except once right after a page restart
  (2–8 frames/s).
- **The page restarts about every 120 s, in every state, also in the control run.** The unified log shows why
  each time: `WebProcessProxy::didExceedActiveMemoryLimit` – the page's WebContent process is killed for passing
  WebKit's 8192 MB footprint limit (`reason=ExceededMemoryLimit`), and WebKit reloads the page (navigation type
  `navigate`, `sessionStorage` kept). Its footprint (`footprint -p`) stays at ≈ 600 MB for 30–50 s, then jumps to
  4–5 GB within ≈ 15 s and climbs past 8 GB. This is the "page restarted on its own" of Phase 1b. In the app this
  kills the whole app page with the game in its iframe; it needs its own fix (not looked into further here).

Background clock: worklet

### Background clock in player.html (Phase 1c Task 4)

`web/lib/bgclock.mjs` + `web/lib/bgclock-worklet.js` (no worker file): the worklet's beat (every 4th render quantum, on
its own muted AudioContext) ticks the pacer when the display's last frame is 20 ms old or more. The pacer adds only
the time since its last tick, so display frames and beats never add up to double speed. The clock runs only while the
game runs (started and stopped from `syncAudio`'s 250 ms poll of `emu.paused`); on stop the context is suspended, which
releases the audio device and keeps the loaded worklet. While no beat arrives (no AudioWorklet, a context that waits
for a user gesture, a suspended one) the old 25 ms timer (120 ms threshold) stays on.

| State | Before (frames/s) | After (frames/s) |
|---|---|---|
| Covered | 60 (Task 3 control run) | pending Task 4 Step 7 (Mac check) |
| Minimized | 0 | pending Task 4 Step 7 |
| Hidden (⌘H) | 0 | pending Task 4 Step 7 |

Windows: checked in Edge in Task 5 (next section). Minimised, the game first stood still although the clock ticked
(RetroArch paused it); with the fix there, 60 frames/s.

### Phase 1c: memory on Windows (Task 5)

**Question:** does the macOS runaway (Task 3: WebContent killed at 8 GB about every 120 s) happen on Windows too?
**Answer: no.** Over 11 minutes the game's renderer stayed at ≈ 320–390 MB private bytes, the JS heap at
≈ 20 MB, the Wasm heap at 128 MB, and the page never reloaded, visible and minimised. The macOS cause stays open
for the Mac pass.

Setup: Windows 11 PC, Microsoft Edge 160 (Chromium, the engine of WebView2), its own empty profile
(`--user-data-dir`, `--remote-debugging-port`, `--autoplay-policy=no-user-gesture-required`, `--no-first-run`, none
of the app's background switches). The server ran from the repo (`PORT=7374 SLS_DATA_DIR=<empty temp folder>`), with
one Game Boy game copied into that folder's library (Pokémon Blue; no GBA game was at hand, `.gb` runs on the same
mGBA core). `player.html?system=gb&rom=/api/library/rom?id=…` was the top page, threads on (cross-origin isolated,
128 MB shared Wasm memory), the title music playing. A CDP probe (not committed) sampled every 2 s:
`__emu.frames()`, `requestAnimationFrame`/s, `visibilityState`, the navigation type and a load counter, the JS heap
(`Performance.getMetrics`), the size of the core's Wasm memory, and the private bytes / working set of every Edge
process (`SystemInfo.getProcessInfo` for the PIDs and types, Windows' counters for the memory). The game's renderer is
the one renderer that used CPU (66 s CPU over the run, the others < 1 s). Minimised: `Browser.setWindowBounds`
`minimized`. Phases: visible 3 min, minimised 3 min, visible 2 min, visible 3 min. Means from 4 s after a change,
range of the 2 s samples in brackets; memory in MB (MiB).

Run 1, `player.html` as of abb9fe9 (Task 4):

| Phase | frames/s | rAF/s | visibility | renderer private | renderer working set | JS heap | Wasm |
|---|---|---|---|---|---|---|---|
| Visible 3 min | 60.0 (59–61) | 60.0 | visible | 333 (310–349) | 224 | 8 | 128 |
| Minimised 3 min | **0** (one sample 20) | 0 | hidden | 321 (316–343) | 217 | 7 | 128 |
| Visible 2 min | 60.0 (59–61) | 60.0 | visible | 334 (317–346) | 231 | 8 | 128 |
| Visible 3 min | 60.0 (59–61) | 60.0 | visible | 340 (328–351) | 237 | 8 | 128 |

Run 5, with the fix below:

| Phase | frames/s | rAF/s | visibility | renderer private | renderer working set | JS heap | Wasm |
|---|---|---|---|---|---|---|---|
| Visible 3 min | 60.0 (59.5–60.6) | 60.0 | visible | 382 (352–547) | 280 | 22 | 128 |
| Minimised 3 min | **60.0 (59.1–61.3)** | 0 | hidden | 352 (340–362) | 263 | 20 | 128 |
| Visible 2 min | 60.0 (59.6–61.0) | 60.0 | visible | 362 (345–377) | 275 | 19 | 128 |
| Visible 3 min | 60.0 (59.5–60.6) | 60.0 | visible | 366 (353–380) | 279 | 19 | 128 |

- No growth: the renderer's private bytes at 1 min and at 11 min differ by < 20 MB in both runs (run 5: 361 → 380);
  all Edge processes together stayed at ≈ 1.5–1.8 GB (the GPU process ≈ 200–240 MB, the browser ≈ 155 MB) after a
  ≈ 2–3 GB start-up peak in the first 20 s. Load counter 1 throughout each run, no reload.
- The 547 MB is the first seconds after the page load.
- **Task 4 check (minimised 60 s keeps running): failed at first, passes with the fix.** In run 1 the background
  clock did tick (read from the page: its beats arrived, the pacer ran the core's main-loop steps), but the game's
  frame counter stood still. The cause is in RetroArch's Emscripten platform: the core's glue code adds a
  `visibilitychange` listener (`_platform_emscripten_update_window_hidden_cb`) that sets its "window hidden" flag, and
  RetroArch then runs no frames. `pause_nonactive = "false"` in `retroarch.cfg` did not change that (2-minute run,
  still 0). With that one listener kept out (first injected through CDP, then in `player.html`): 62.4 frames/s
  minimised – 4 % fast, because the sound steering read a buffer that only drains while the page is hidden
  (Emscripten's OpenAL schedules no sound for a hidden page) – and 60.0 after the steering was turned off while
  hidden (run 4, 3 min minimised, and run 5). No burst on restore: the first 2 s samples after it were 60.4, 61.2,
  60.0.
- In the Tauri app on Windows the page doesn't go hidden when minimised (WebView2 in a Tauri window, above), so
  there the game already ran; the fix matters for a browser and for macOS (minimised and ⌘H go `hidden` there).
- Hypothesis for the Mac (not checked): what Chromium keeps flat – the JS heap, the 128 MB Wasm heap – is the same
  code on WebKit, so the growth on the Mac is likely in what WebKit allocates for the page outside both (the Task 3
  jump of ≈ 4 GB in ≈ 15 s is ≈ 250 MB/s, far more than this page allocates in JavaScript). For the Mac pass:
  the same probe's JS heap and Wasm numbers next to `footprint`/`vmmap --summary` of the WebContent process by
  category, around the jump.

## WebView2 browser arguments

Set in `tauri.conf.json` › `app.windows[0].additionalBrowserArgs`. Setting this field **replaces** wry's default
(`--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection`), so the default features are repeated, and
Chromium honours only one `--disable-features`, so all features go into that one switch:

```
--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion
--autoplay-policy=no-user-gesture-required
--disable-renderer-backgrounding
--disable-background-timer-throttling
--disable-backgrounding-occluded-windows
```

- **Audio:** `--autoplay-policy=no-user-gesture-required` is required (see item 4).
- **Occlusion:** in a baseline run with only wry's defaults, `requestAnimationFrame` and timers also kept full
  speed while minimized or covered for a few seconds – WebView2 inside a Tauri window does not report the page as
  hidden. The switches are still set, the same ones Electron uses (`electron/main.mjs`), against Chromium's
  longer-term backgrounding (Tauri's docs warn of suspension after about 5 minutes hidden; the 6-minute minimized
  run above passed with the switches on).
- The arguments also mean `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS` from the environment is **ignored** (observed:
  `--remote-debugging-port` from the environment never reached the browser process). For CDP checks, add
  `--remote-debugging-port=9222` to `additionalBrowserArgs` temporarily – never commit it.

macOS and Linux have no such arguments (item 4 needs none on macOS: `AudioContext.resume()` works without a
click). Tauri's `backgroundThrottling` window option works on macOS 14+ only;
record the WKWebView and WebKitGTK behaviour (autoplay, covered window) in the table when the owner runs them.

## Idle RAM (Windows)

60 s after start, on the start screen (`/`), no game running, sum over the whole process tree, measured with
`Get-Process` (Working Set; Private bytes ≈ Task Manager's "Memory" column).

| Build | Processes | Working Set | Private |
|---|---|---|---|
| Tauri (debug exe) + WebView2 + Node server (`node server/index.mjs`) | 11 (1 exe, 7 msedgewebview2, 1 node, 2 conhost) | 632 MB (606 MB without the 2 console hosts) | 389 MB |
| Electron 43 (`npm run app`, server embedded in the main process) | 6 | 789 MB | 511 MB |

Tauri + Node uses about 20 % less working set and 24 % less private memory. The Tauri figure is a debug build with
a console; a release build mostly saves the console hosts (≈ 27 MB working set). Single runs, not averaged.

## Idle RAM (macOS)

60 s after start, on the start screen (`/`), real server, no game. The WebKit helpers are the XPC processes that
appeared when the app started (WebKit processes of other apps excluded).

| Build | Processes | RSS (`ps`) | Footprint (`footprint`, ≈ Activity Monitor "Memory") |
|---|---|---|---|
| Tauri (debug) + WebKit WebContent, GPU, Networking + Node server | 5 | 495 MB (app 105, WebContent 136, GPU 61, Networking 43, node 151) | 364 MB (app 29, WebContent 91, GPU 107, Networking 21, node 116) |

Single run; Electron was not measured on the Mac (not installed there).

## Notes for later tasks

- `beforeDevCommand` runs through `cmd /S /C` on Windows: `NO_OPEN=1 node …` fails there, and so does
  `node -e "…"` (the quotes arrive escaped). Hence the small `scripts/tauri-dev-server.mjs` (removed in Task 3).
- Stopping `npm run tauri dev` from outside (killing the npm process) left both the Tauri window and the
  `node` server running – a first look at Review Focus 3 (no orphan `node`); the sidecar must exit when its stdin
  closes.
- **macOS build fails with the committed icons**: `generate_context!()` panics with `icon …/build/icon.png is not
  RGBA` – `build/icon.png` is 8-bit RGB (Windows only reads the `.ico`, so it passed there). The spike build on the
  Mac used RGBA icons from `npx tauri icon build/icon.png` via `--config`; the CI macOS job will fail the same way
  until `build/icon.png` gets an alpha channel (or the bundle uses generated icons).
- Tauri warns that the identifier `gg.routebound.app` ends in `.app`, which clashes with the macOS bundle
  extension; consider changing it before release.
- **Covered / hidden throttling on macOS (item 6)** – partly done in Phase 1b Task 6 (above). Original note: it needs work before the emulator can be trusted to run in the
  background there: WebKit throttles the page (rAF 30 fps after ≈ 1 min covered, 0 fps hidden; timers 1 Hz).
  Tauri's `backgroundThrottling: "disabled"` and `NSAppSleepDisabled` did not help. Candidates: WKWebView's private
  preferences (hidden-page DOM timer throttling, page-visibility-based process suppression) via the webview handle,
  or an emulator loop that is not driven by `requestAnimationFrame` (the `AudioContext` keeps running).
- WKWebView exposes no host ICE candidates (item 5): WebRTC between two instances on one machine or behind the
  same NAT without hairpinning will not connect directly; the MQTT relay covers it.
- macOS debug build: ≈ 32 s cold for 216 crates on the M4 (`--bundles app`, 29 MB `.app`), 4 s rebuild.
- `tauri build --debug --bundles nsis` works locally: `src-tauri/target/debug/bundle/nsis/Routebound_0.1.0_x64-setup.exe`
  (2.45 MB, without Node or server). The macOS and Linux jobs of the workflow have not run yet; CI notes that macOS
  runners never started for this repository before (`.github/workflows/ci.yml`).
