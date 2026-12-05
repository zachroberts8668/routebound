// The hosted services the app may talk to – one place for every address of a server run for the app (accounts, the
// bot behind live runs / ICE / presence / usage, the Discord application, the website). Routebound ships them EMPTY:
// '' means "off", and every feature behind an empty address hides itself and sends nothing. An environment variable
// can still name an address (tests against a local fake, or Routebound's own server later) – only https, or http on
// this computer, and never with credentials, a query or a fragment, so a typo can't send anything elsewhere.

export const HOSTED = Object.freeze({
  accounts: '', // the accounts service (server/lib/accounts) – SLS_ACCOUNTS_URL
  live: '', // the bot: live runs, ICE servers, "playing now", usage (server/lib/liveruns.mjs) – ROUTEBOUND_LIVE_URL
  liveFallback: '', // the same bot under a second address, tried only when `live` gives no answer at all
  discordClientId: '', // the Discord application for "Show what I'm playing" (server/lib/discordactivity.mjs)
  discordArtBase: '', // where that activity's pictures are served (ends with /)
  web: '', // the app's website (the activity's button)
});

/** Which variable may replace which address. */
const OVERRIDES = { accounts: 'SLS_ACCOUNTS_URL', live: 'ROUTEBOUND_LIVE_URL' };
const LOOPBACK = ['localhost', '127.0.0.1', '[::1]'];

/** A usable override → its address without a trailing slash; anything else → null. */
function validUrl(v) {
  try {
    const u = new URL(v);
    const local = LOOPBACK.includes(u.hostname);
    if (u.username || u.password || u.search || u.hash) return null;
    if (u.protocol !== 'https:' && !(u.protocol === 'http:' && local)) return null;
    return u.origin + u.pathname.replace(/\/+$/, '');
  } catch {
    return null; // not a URL
  }
}

/** The address in use for `name`: its variable when that is valid, else HOSTED[name]. '' = off. */
export function hostedUrl(name, env = process.env) {
  if (!Object.hasOwn(HOSTED, name)) throw new Error(`Unknown hosted service: ${name}`);
  const key = OVERRIDES[name];
  const v = key ? env?.[key] : '';
  return (v && validUrl(v)) || HOSTED[name];
}
