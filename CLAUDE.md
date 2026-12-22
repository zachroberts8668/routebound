# Routebound – notes for Claude

Routebound is the owner's fork of souldew (github.com/souldewapp/souldew, GPL-3.0): a Pokémon SoulLink / Nuzlocke desktop app with a library, emulator, live tracking, P2P sync, randomizer and OBS overlays.

- Repo: github.com/zachroberts8668/routebound. Default branch: `routebound`. `main` is souldew's untouched code. The `upstream` remote is souldew.
- The owner's preferences:
  - No "Poke" in names.
  - The app should be smaller and faster (Electron → Tauri → Rust), easier to use and more social, for friend groups.
  - Ask before pushing, renaming or anything else outward-facing.

## Key documents

- Spec (all phases): `docs/superpowers/specs/2026-12-05-routebound-rebrand-and-tauri-design.md`
- Phase 0 plan (done): `docs/superpowers/plans/2026-12-05-routebound-phase0-rebrand.md`
- Phase 1 plan (all tasks done, waiting at the Task 7 gate): `docs/superpowers/plans/2026-12-05-routebound-phase1-tauri.md`
- Spike results (Windows and macOS tables, RAM): `docs/phase1-spike.md`
- Phase 1 results (measurements, owner checklist, known differences from Electron): `docs/phase1-results.md`. How to build the Tauri version: `docs/DEVELOPMENT.md`, "Tauri build".
- Product and design context: `PRODUCT.md`. The approved "Stamp Rally" design prototype is in `design/run-board/`, and its design contract is in `.impeccable/surfaces/web-index-html.md`.

## Where we are (2026-12-10)

**Phase 0 – rebrand: DONE.** It is pushed to `origin/routebound`.
- What's in it: souldew's hosted services are cut (`server/lib/hosted.mjs`, all empty), along with the Routebound identity, the codemod (`scripts/rebrand.mjs`, `npm run brand:check`), version 0.1.0, the credit line and the placeholder icon.
- Re-run `node scripts/rebrand.mjs` after cherry-picking upstream souldew fixes.

**Stamp Rally design: built in the real app on branch `stamp-rally` (on top of `phase1c`, not pushed; 2026-12-21).** Rules: `DESIGN.md`.
- A top bar replaces the sidebar (`web/bar.css`), the run board is stations with stamps (`web/stations.css`, `web/views/board.mjs`), and there is a dark/light setting (`tone`) next to the colour schemes.
- `html.os-frame` (`web/lib/platform.mjs`) = the window has the system's title bar (Tauri, Linux); only Electron on Windows/macOS leaves room for window buttons.
- Checked in Edge only. Owner checks: the bar in the Tauri and Electron windows (dragging, window buttons), a real game with the bar folded, a real partner's catch.

**Phase 1c – background and shutdown: DONE and reviewed on branch `phase1c` (not pushed; whole-branch review and its fix wave done 2026-12-10).** Plan: `docs/superpowers/plans/2026-12-08-routebound-phase1c-background-and-shutdown.md`. Owner decision (2026-12-10): Windows first, Mac builds and checks later.
- Shell calls to the sidecar time out after 10 s (only `remove-old` and `pick` keep 120 s).
- The sidecar runs in its own job object (Windows) / process group (Unix); force-kill ends the whole tree within 5 s. The `tauri:dev` smoke run is still an owner check.
- Background clock: `web/lib/bgclock.mjs` ticks the emulator's pacer from an AudioWorklet when display frames stall. `player.html` also keeps RetroArch's own visibilitychange listener from pausing a hidden page: minimised on Windows = 60 fps, no burst; the game is silent while hidden.
- Restart cause: on macOS WebKit kills the game page's process about every 120 s (8 GB memory limit) and reloads it, so progress is lost. Windows is flat over 11 min (Edge), so it is WebKit-only; the cause is open (Mac pass).
- `tauri:build` can be repeated (read-only JRE files fixed).
- On quit the server kills the randomizer's Java and the 3DS host it started (`server/lib/toolchildren.mjs`), in the sidecar, Electron and `npm start`. Never kill the sidecar's Windows job on a clean quit: it also holds external emulators the player started.
- Mac pass (later, list in `docs/phase1-results.md`): measure the background clock, find the memory runaway, logout/shutdown check.

**Phase 1b – shell hardening: DONE, pushed to `origin/routebound` (2026-12-08). Owner hand checks pending.** Plan: `docs/superpowers/plans/2026-12-07-routebound-phase1b-shell-hardening.md`.
- Data-folder lock in the sidecar, Electron and `npm start`; `config.json` is written only by the sidecar.
- Rust shell fixes (force-kill, own-page check, async reveal/open, one overview build at a time, quit and second-launch fixes) and Node/tooling fixes.
- macOS: the covered window keeps running longer; Dock Quit now asks about unsaved progress. Logout/shutdown is an owner hand check.
- Leftovers are in `docs/phase1-results.md`, "Deferred review findings".

**Phase 1 – Tauri shell: Tasks 1–7 DONE and reviewed, pushed to `origin/routebound`; waiting at the Task 7 gate (owner checks).**
- What's built:
  - The Tauri shell (`src-tauri/`) runs the Node server as a sidecar (`server/sidecar.mjs`), with a one-time boot cookie and a per-launch shell token.
  - The `window.sls` bridge, window behaviours, the engine-stopped page and the data-folder move. The data-folder code is shared with Electron.
  - NSIS/dmg/AppImage/deb packaging (`npm run tauri:build`, via `scripts/tauri-build.mjs`) and the e2e scripts on plain Node.
  - The CI workflow `.github/workflows/tauri.yml` (manual `workflow_dispatch`, never run yet).
- Electron still works (`npm run app`, the `dist*` scripts). It is removed in a later plan, once all three platforms pass.
- Windows measurements, Tauri vs Electron:
  - Installer 88.6 vs 169.8 MB; installed 197 vs 475 MB.
  - Idle RAM 570 vs 738 MB working set.
  - Cold start 1.9 vs 2.8 s.
  - The Tauri RAM and start numbers come from a debug build. Re-measure on the installed release build.
- Every start (Tauri, Electron, `npm start`) takes a lock on the data folder (`server/lib/datalock.mjs`) and refuses to start while another copy holds it ("already running"), also on a random port. Still never run two on one data folder on purpose.
- Still needs the owner (the Step 6 checklist is in `docs/phase1-results.md`):
  - Install the Tauri NSIS build and run the hand checks. Among them: WebView2 browser keys and the context menu are off, importing games works with no 403, and the uninstaller leaves the data folder. New: the lock (Electron open, then Tauri gives "already running") and the overview window keeps its place after a restart. Also: a `npm run tauri:dev` smoke test, and quitting during a long data move must leave no node sidecar in Task Manager (`force_kill`).
  - Clippy isn't installed on the Windows PC (`rustup component add clippy`); Phase 1b's Rust gate was `cargo test` plus a warning-free build.
  - Phase 1 is pushed (2026-12-06). The owner doesn't want CI run for now; don't start the Tauri workflow unless asked. For macOS, build on the Mac mini.
  - The macOS logout/shutdown check (steps in `docs/phase1-results.md`, including the quitting/last-moment and data-move cases).
- Known gaps:
  - The CI macOS and Linux bundles are built without the native hosts or the 3DS part (`SLS_NO_NATIVE`, `SLS_NO_3DS`).
  - The "Stop moving?" dialog defaults to Stop, because rfd always makes the first button the default.
- Incident (2026-12-06): a measurement script that walked processes by parent PID killed an unrelated Taskmgr process through PID reuse. Never pick processes by parent PID alone.
- Spike findings:
  - Windows (WebView2): emulator engine (SharedArrayBuffer), WebGL, sound with no click and running in the background all ✅. Sound needs `--autoplay-policy=no-user-gesture-required` in `additionalBrowserArgs`.
  - macOS (WKWebView, on the Mac mini): emulator engine, WebGL, sound and the MQTT connection ✅. **Background ❌**: covered, the page drops to ~30 fps with 1 Hz timers after ~60 s; hidden, it runs at 0 fps. `backgroundThrottling: "disabled"` and turning off App Nap did not help. Phase 1b: a covered window now runs 60 fps for ~45 s, then 30 fps (was 0); minimised/hidden still 0 fps. A game playing sound doesn't help.
  - Owner checks on Windows ✅ (2026-12-05): a real Xbox 360 controller works in the emulator, and two-copy SoulLink sync works (catches sync both ways). A second local copy needs its own data folder: `PORT=7374 SLS_DATA_DIR=<empty dir> npm start`.

**Next step (Windows):**
1. The owner runs the checks in `docs/phase1-results.md` (the Phase 1/1b list plus the new ones: the process tree with the randomizer running, a minimised game keeps playing in the app).
2. Push `phase1c` (ask the owner first).
3. The Electron-removal plan, Windows first. Mac pass later.
Phase 1 used subagent-driven development; its ledger was deleted after the final review, and the git history is the record.

**Later phases:**
- 0b: Cloudflare TURN relay worker. Needs the owner's Cloudflare login.
- 2+: port the Node server to Rust route by route.
- Feature review.
- The Routebound Rust backend for accounts and social features.
- Discord Rich Presence stays off until the owner gives a Discord app ID.

## Machines

- Windows dev PC (this repo): Rust 1.92, VS 2019 build tools, WebView2, Node 26.
- Mac mini: `ssh zach@zachs-mac-mini-1.taild69fbd.ts.net` over Tailscale, key auth. macOS 26.3.1 arm64; Rust comes from Homebrew.
  - Use the second drive `/Volumes/Data` for builds, because the system disk is nearly full.
  - The repo copy is at `/Volumes/Data/dev/routebound`. Send code with `git bundle` over scp, not by pushing.

## Checks

- `npm test`: the T93 test in `test/sync.test.mjs` is flaky and also fails on souldew's own code.
- `npm run lint`, `npm run brand:check`, and `cargo test` in `src-tauri/`.
- Never kill all `node` processes. Stop only the processes you started, by their own PID.
- If git says "dubious ownership" (the repo folder belongs to Administrators), run `git -c safe.directory=C:/Users/Zachr/dev/pokelink …`, or set `GIT_CONFIG_COUNT=1 GIT_CONFIG_KEY_0=safe.directory GIT_CONFIG_VALUE_0=C:/Users/Zachr/dev/pokelink` for scripts. Don't change the global config without asking.
