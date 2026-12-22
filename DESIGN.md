# Routebound – Stamp Rally

Each run is a stamp-rally book. Every route is a station, every player stamps it in their own ink, and a SoulLink is two stamps overlapping. The rest of the app is a calm sheet under one indigo bar.

The approved prototype is in `design/run-board/`; its contract is `.impeccable/surfaces/web-index-html.md`.

## Where it lives

| File | What |
|---|---|
| `web/styles.css` | Tokens (`:root`, `html[data-tone='light']`, `html[data-theme]`) and shared components |
| `web/bar.css` | Top bar, folded state, room for the window buttons |
| `web/stations.css` | The run board (`rb-` classes), used by `web/views/board.mjs` |
| `web/lib/icons.mjs` | 24 px line icons and the two-ring mark |

## Colour

- **Tone** (`data-tone`, setting `tone`): dark is the default, light is the same book by day.
- **Scheme** (`data-theme`, setting `theme`): standard, high contrast (always dark), red-green safe, blue-yellow safe. Each has its own four inks.
- `--p1` … `--p4` are the players' inks. A colour on the board means a player.
- **Ink means live:** a stamp whose Pokémon is in the team is pressed in full ink; in the box it is an outline, lost it is grey. Nothing else is filled with a player's ink.
- `--gold` marks a linked group that is in the team, and nothing else on the board.
- Surfaces use `--shell` … `--shell-4`, `--sk-well`, `--edge`, `--sk-line`. Don't write hex colours for surfaces. Game screens, cartridges and the Pokédex LCD are the exceptions and stay dark.

## Type

- **Dela Gothic One** (`--font-display`): page and section titles, stamp names, the void band. Nothing smaller than 13 px.
- **Zen Kaku Gothic New** (`--font-body`): everything else, 400 and 700, tabular figures.

## Covers

- Every page starts with a cover: the bar's indigo (`--bar`) runs on behind the page title, edge to edge (`.topbar`, and `.rb-cover` on a run). Text on it uses `--bar-ink` / `--bar-mute` in both tones.
- A run's cover also has the players' rings printed large and its lives as stamps. The rings go below 1320 px, and only a run has them.

## Books, Team and Graveyard

- A run in a list is a stamp book (`.book`): its game's colour mixed into the indigo, the players' rings, the title. A finished run has a band with how it ended, gold when won. Cartridges are for games, books for runs.
- Team: everybody's Pokémon as a stamp in full ink; a linked pair is one gold card, the stamps overlapping in the middle.
- Graveyard: the lost stations, as on the board.

## Stations

- A stamp shows the Pokémon, its nickname, species and level.
- A route nobody has visited is a low, empty card, so the stamped stations carry the page.

- Stamped areas come first, newest on top. Below them, "Still open" follows the game's order with the bosses in between.
- Footer tag: Linked (gold), In box, Waiting on …, Missed, In graveyard. A death lays a band across the stamps.
- In a narrow window (1100 px or less) what needs an answer (next step, new catch, inbox, warnings) comes before the stations.
- State is never colour alone: there is always a word or a shape.

## Motion

The biggest moment is a new link: when the last player's catch completes a group, the stamps land one after the other, the card jolts and gold spreads from their overlap (`web/lib/arrivals.mjs` decides when; never on opening a board, never for a death taken back).

A partner's new stamp presses in and a death is overprinted, once, when it arrives while the board is open. Nothing plays on opening the page. `prefers-reduced-motion` turns both off.

## Avoid

Side stripes on cards, glows, gradients on surfaces, bevels and press shadows on buttons.
