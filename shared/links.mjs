// The project's public addresses – shown in the sidebar, in Settings › About and on the stream overlays' coffee
// pop-up (shared/coffee.mjs). web/lib/links.mjs re-exports them for the app. '' = there is none: whatever would show
// that link (a button, a pop-up, a menu entry) is left out.
export const LINKS = {
  coffee: '',
  // the community Discord server (invite) – where "Find a SoulLink partner" posts go
  discord: '',
  // the memberships (supporter tiers) – joining, switching and cancelling all happen there
  membership: '',
  github: 'https://github.com/zachroberts8668/routebound',
  issues: 'https://github.com/zachroberts8668/routebound/issues',
  releases: '',
  streamApiDocs: '',
  // what the anonymous "playing now" count sends (Settings › Online): the privacy page and the exact request
  privacy: '',
  privacyDocs: '',
  // the app's privacy policy – what the app sends by itself and how to switch it off; the Windows installer's privacy
  // page (build/installer.nsh) and the welcome tour link to it
  privacyPolicy: '',
};
