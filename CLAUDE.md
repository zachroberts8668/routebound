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
- Phase 1 plan (in progress): `docs/superpowers/plans/2026-12-05-routebound-phase1-tauri.md`
- Spike results (Windows and macOS tables, RAM): `docs/phase1-spike.md`
- Product and design context: `PRODUCT.md`. The approved "Stamp Rally" design prototype is in `design/run-board/`, and its design contract is in `.impeccable/surfaces/web-index-html.md`.

## Where we are (2026-12-05)

**Phase 0 – rebrand: DONE.** It is pushed to `origin/routebound`.
- What's in it: souldew's hosted services are cut (`server/lib/hosted.mjs`, all empty), along with the Routebound identity, the codemod (`scripts/rebrand.mjs`, `npm run brand:check`), version 0.1.0, the credit line and the placeholder icon.
- Re-run `node scripts/rebrand.mjs` after cherry-picking upstream souldew fixes.

**Phase 1 – Tauri shell: Task 1 (spike) DONE, stopped at its gate.** Local commits 8c1791d, 43957a8, 83dcd04 and later are **not pushed yet**.
- Windows (WebView2): emulator engine (SharedArrayBuffer), WebGL, sound with no click and running in the background all ✅. Sound needs `--autoplay-policy=no-user-gesture-required` in `additionalBrowserArgs`. RAM is 632 MB, against Electron's 789 MB.
- macOS (WKWebView, on the Mac mini): emulator engine, WebGL, sound and the MQTT connection ✅. **Background ❌**: covered, the page drops to ~30 fps with 1 Hz timers after ~60 s; hidden, it runs at 0 fps. `backgroundThrottling: "disabled"` and turning off App Nap did not help. Still to check: whether a game playing sound avoids the slowdown. RAM is 495 MB.
- Owner checks on Windows ✅ (2026-12-05): a real Xbox 360 controller works in the emulator, and two-copy SoulLink sync works (catches sync both ways). A second local copy needs its own data folder: `PORT=7374 SLS_DATA_DIR=<empty dir> npm start`.
- Still needs the owner: a ROM on the Mac for the background test with sound.
- Known fix for later: `build/icon.png` has no alpha channel, so the macOS Tauri build fails. Generate RGBA icons with `npx tauri icon` into `src-tauri/icons` (Task 3 or Task 7).

**Next step:** the owner decides whether to continue with Phase 1 Task 2 (`server/sidecar.mjs` plus the one-time boot cookie route) and whether to add a task for the macOS background slowdown. Execution style: subagent-driven, using superpowers:subagent-driven-development. The ledger is in the git-ignored folder `.superpowers/sdd/2026-12-05-routebound-phase1-tauri/progress.md`. It is local only; read it on resume if it still exists.

**Later phases:**
- 0b: Cloudflare TURN relay worker. Needs the owner's Cloudflare login.
- 2+: port the Node server to Rust route by route.
- Move the Stamp Rally design into the app.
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
- Never kill all `node` processes. Stop only the processes you started.
