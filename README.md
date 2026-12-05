# Routebound

**Routebound** is a free app for macOS, Windows and Linux for Pokémon SoulLinks with 2–4 players and solo Nuzlockes. It bundles your game library, a built-in emulator (Game Boy through 3DS), the Universal Pokémon Randomizer, ROM-hack patching, live tracking straight from the running game, peer-to-peer sync with your friends (no server, no account) and OBS overlays for streaming.

> [!NOTE]
> Routebound contains **no games**. You play your own, legally obtained ROMs – see [Legal](#legal).

## Build and run

Requires **Node.js ≥ 22.15** and git. More in [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

```sh
npm ci                  # install dependencies
npm run app             # Electron app in development mode
npm start               # server only, UI in the browser
npm test                # all tests
npm run lint            # eslint
npm run brand:check     # no leftover names from the forked app
npm run dist            # macOS DMG (arm64); dist:x64, dist:win and dist:linux for the other targets
```

## Legal

Routebound is a fan project. It is **not affiliated with, endorsed or sponsored by Nintendo, Game Freak, Creatures Inc. or The Pokémon Company**. Pokémon and all related names are trademarks of their respective owners. Routebound includes and downloads **no games or ROMs** – you need your own legally obtained copies. Pokémon sprites are loaded at runtime from the [PokeAPI sprites](https://github.com/PokeAPI/sprites) repository and are © Nintendo/Game Freak.

## Credit and license

Routebound is based on souldew (github.com/souldewapp/souldew), GPL-3.0.

Routebound is licensed under the GPL-3.0, see [LICENSE](LICENSE). Third-party components are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
