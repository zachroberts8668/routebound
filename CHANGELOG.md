# Changelog

`npm run release` takes the release notes from the section of the version being released.

## 0.1.0 – forked from souldew 3.2.1

- Rebrand: the app, its ids, file names and data folder are now Routebound.
- Own sync network: Routebound players find each other on their own sync id, separate from the forked app's.
- Hosted services off: nothing talks to the forked app's accounts, bot or website; those features hide themselves.
- Updater off: no update feed is configured, so the app makes no update requests.
