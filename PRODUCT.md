# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

(Desktop app: the web UI in `web/` runs inside Electron today and a Tauri system webview later, on Windows, macOS and Linux/Steam Deck. Desktop windows, mouse and keyboard, controllers.)

## Users

Primary: **friend groups of 2–4 doing Pokémon SoulLinks together**, usually on a voice call, each playing their own game in the built-in emulator and glancing at the shared board between encounters. Secondary: solo Nuzlocke players. Streamers are a later audience (owner: "we can look into streaming later"), not the design driver now.

## Product Purpose

Routebound does the bookkeeping of a SoulLink so the group can just play: a game library, a built-in emulator (Game Boy to 3DS), live tracking read from game memory (team, catches by route, deaths), the run's rules, and real-time peer-to-peer sync between the players' apps. Success: a group starts a run in minutes and never touches a spreadsheet; everyone can see at a glance whose Pokémon are linked, who is alive, and what the rules allow.

## Positioning

Routebound is a fork of souldew (GPL-3.0) with its own identity. What should feel different to users, per the owner:
- **Faster and lighter** (Electron replaced by Tauri/Rust).
- **Easier to use**: clearer screens, less clutter than souldew, which shows a lot at once.
- **More social**: Routebound's own server later (friends, profiles, community hub).

## Operating Context

- Played next to the emulator, often in a mini window while the board is open; checked in short glances mid-play.
- Players talk over voice; the board is the shared truth of the run (links by route, alive/dead, lives, level caps).
- Runs last weeks; sessions are evenings.
- Sync is serverless (Nostr/WebRTC, MQTT fallback); joining is by 6-digit code plus a 4-digit confirmation.

## Capabilities and Constraints

- Inherited from souldew 3.2.1: library with ROM detection and patching (31 known hacks), emulator with save states and controllers, live memory tracking, battle panel (types, weaknesses, catch legality), rules engine (Classic/Hardcore/custom, lives), randomizer (Java UPR), turbo music, OBS overlays, solo Nuzlocke mode with graveyard.
- Hosted features (accounts, hub, profiles, presence, Discord, paid "plus") are off until Routebound's own server exists.
- The UI is plain HTML/JS (`htm`), ~82k lines in `web/`; it must keep working in system webviews (WebView2, WKWebView, WebKitGTK).
- Contains no games; users bring their own ROMs.
- Must not use Pokémon/Nintendo branding in its own identity (no "Poké" in name or logo). Pokémon sprites and data appear as game content only.

## Brand Commitments

- Name: **Routebound**. Credit line: "Routebound is based on souldew (github.com/souldewapp/souldew), GPL-3.0."
- The new look must not be souldew's Game Boy / PS1 retro look (owner: not a reskin).
- No look-and-feel rules set yet (owner); the theme (light, dark or both) is decided by the chosen direction.
- Owner: "we are building it around gaming so should cater to clean looking designs gaming communities like." Chosen direction: Stamp Rally (stamp/passport book), approved by the owner on the run board prototype (`design/run-board/`).

## Evidence on Hand

- souldew's feature set and copy in `README.md` history and `web/i18n/*.json`. No Routebound screenshots, users, testimonials or press yet; do not invent any.

## Product Principles

1. The board answers "who is linked, who is alive, what may I catch" in one glance.
2. Shared state over personal state: every player sees the same run.
3. Less on screen than souldew; depth one step away, not all at once.
4. Light on the machine: nothing in the UI that costs frames next to a running emulator.

## Accessibility & Inclusion

Carried over from souldew and kept: 5 languages (en, de, fr, es, it), colour-blind-safe schemes, full keyboard control, reduced motion.
