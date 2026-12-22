// What just happened on the run board, so it can be shown once (views/board.mjs): a partner's catch presses in, a death is
// overprinted, and a pair that has just become complete lands together and turns gold. Pure, no clock of its own.
const SHOWN_MS = { enc: 1500, pair: 1500, link: 2800, gold: 2800 };
/** The team is read a moment after the catch: gold this soon after the link still belongs to it. */
export const GOLD_AFTER_LINK_MS = 120000;

export const newArrivals = () => ({ seen: null, arrived: new Map(), linkedAt: new Map() });

/**
 * One look at the board. `keys`: [key, mine] of the catches ("enc:route-32:p2") and deaths ("pair:route-32"), mine = entered on
 * this computer; `linked` / `gold`: the areas whose group is complete / complete and in the team; `now` in ms.
 * Returns the keys to animate: those above, "link:<area>" and "gold:<area>".
 */
export function trackArrivals(state, { keys = [], linked = [], gold = [] }, now) {
  const { seen, arrived, linkedAt } = state;
  if (seen) {
    for (const [k, mine] of keys) if (!mine && !seen.has(k)) arrived.set(k, now);
    // (a death taken back makes the pair complete again: that isn't a new link)
    const links = linked.filter((a) => !seen.has(`link:${a}`) && !seen.has(`pair:${a}`));
    // several at once: a board catching up after being offline, not a moment
    if (links.length <= 2) for (const a of links) { arrived.set(`link:${a}`, now); linkedAt.set(a, now); }
    for (const a of gold) {
      if (seen.has(`gold:${a}`) || !linkedAt.has(a)) continue;
      if (now - linkedAt.get(a) <= GOLD_AFTER_LINK_MS) arrived.set(`gold:${a}`, now);
      linkedAt.delete(a);
    }
  }
  for (const [k, at] of arrived) if (now - at > SHOWN_MS[k.slice(0, k.indexOf(':'))]) arrived.delete(k);
  state.seen = new Set([...keys.map(([k]) => k), ...linked.map((a) => `link:${a}`), ...gold.map((a) => `gold:${a}`)]);
  return arrived;
}
