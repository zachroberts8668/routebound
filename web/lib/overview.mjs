// The run overview in a window of its own (the dock's "Open in a window" – electron/main.mjs openOverview): team,
// place, battle helper, graveyard and rules beside the game, on another screen if you like.
//
// The app window owns everything: its play view (views/play.mjs) sends the run's doc, the run and what live tracking
// reads (team, battle, place) over a BroadcastChannel – a full picture when the window says hello or the run changes,
// then each doc change and each new live reading. The overview page (web/overview.mjs) only mirrors it: its doc
// (MirrorDoc) takes entries from the channel and nothing else – it never writes, never saves, never syncs. Only the
// desktop app has the window (window.sls.overview, electron/preload.cjs); in a browser none of this shows.
import { useState, useEffect, useRef, useCallback } from '/vendor/htm-preact.mjs';
import { RunDoc } from './doc.mjs';
import { currentLang } from './i18n.mjs';
import { romTypesNow } from './data.mjs';

export const OVERVIEW_CHANNEL = 'routebound-overview';

/** The desktop app can open the overview window (not in a browser, not in the overview window itself). */
export const overviewAvailable = () => typeof window !== 'undefined' && !!window.sls?.native && !!window.sls.overview?.open;

/** Message → postMessage; something the structured clone can't take (it shouldn't happen) goes as JSON, without runData. */
function post(ch, msg) {
  if (!ch) return;
  try {
    ch.postMessage(msg);
  } catch {
    try {
      ch.postMessage(JSON.parse(JSON.stringify({ ...msg, runData: null })));
    } catch {
      // the window misses this one – the next change or hello brings it up to date
    }
  }
}

/** The look of this page: colour scheme, Routebound+ skin (with its stylesheet), streamer mode – the window copies it. */
function lookNow() {
  const r = document.documentElement;
  const skin = r.dataset.skin || null;
  return {
    theme: r.dataset.theme || null,
    tone: r.dataset.tone || null,
    skin,
    skinCss: skin ? document.querySelector(`style[data-cos-skin="${CSS.escape(skin)}"]`)?.textContent || null : null,
    streamer: r.classList.contains('streamer'),
  };
}

function snapshot({ doc, manifest, runData, me, live }) {
  const run = !!(doc && manifest && doc.runId === manifest.id);
  return {
    type: 'snap', lang: currentLang(), look: lookNow(), romTypes: romTypesNow(), live,
    runId: run ? doc.runId : null, manifest: run ? manifest : null, entries: run ? doc.entries : null, runData: run ? runData : null, me: run ? me : null,
  };
}

let sessions = 0; // play views mounted right now (a game reopened mounts the new one before the old one is gone)

/**
 * The app window's side, early in the play view: is the overview window open (the main process says so), and open it.
 * When the game closes the window closes too – not when the same game only reopens (a new clock), which mounts a new
 * play view right away.
 */
export function useOverviewWindow() {
  const [open, setOpen] = useState(false);
  const available = overviewAvailable();
  useEffect(() => {
    if (!available) return undefined;
    sessions++;
    let live = true;
    window.sls.overview.state().then((v) => live && setOpen(!!v), () => {});
    const off = window.sls.on('overview', (v) => setOpen(!!v));
    return () => {
      live = false;
      off?.();
      sessions--;
      setTimeout(() => {
        if (sessions === 0) window.sls.overview.close().catch(() => {});
      }, 1500);
    };
  }, [available]);
  const openWindow = useCallback(() => {
    if (available) window.sls.overview.open().catch(() => {});
  }, [available]);
  return { available, open, openWindow };
}

/**
 * [folded, setFolded] for the dock while the overview window may be open: open, the dock folds away (the game gets the
 * room) – without touching the player's own choice (useDockFold), which is back as it was once the window closes.
 * Unfolding it by hand meanwhile shows it again. The setter is stable (hotkey handlers keep it).
 */
export function useOverviewFold([folded, setFolded], open) {
  const [shown, setShown] = useState(false); // the dock brought back by hand while the window is open
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => setShown(false), [open]);
  const set = useCallback((v) => {
    if (!openRef.current) return setFolded(v);
    setShown((was) => !(typeof v === 'function' ? v(!was) : !!v));
  }, [setFolded]);
  return [open ? !shown : folded, set];
}

/**
 * The app window's side, next to the dock: while the overview window is open, send it what it shows. `live`: the play
 * view's reading – { label, isRun, here, liveOn, game, gen, battle, mine, liveGame, noMoves, noItems, status }.
 */
export function useOverviewSync(open, { doc, manifest, runData, me, live }) {
  const chan = useRef(null);
  const latest = useRef(null);
  latest.current = { doc, manifest, runData, me, live };
  useEffect(() => {
    if (!open || typeof BroadcastChannel !== 'function') return undefined;
    const ch = new BroadcastChannel(OVERVIEW_CHANNEL);
    chan.current = ch;
    // (only "hello" is listened to: nothing the channel brings changes anything here)
    ch.onmessage = (e) => {
      if (e.data?.type === 'hello') post(ch, snapshot(latest.current));
    };
    post(ch, snapshot(latest.current));
    // the colour scheme, a skin or streamer mode changed: the window follows
    const mo = new MutationObserver(() => post(ch, { type: 'look', look: lookNow() }));
    mo.observe(document.documentElement, { attributes: true, attributeFilter: ['data-theme', 'data-skin', 'class'] });
    return () => {
      mo.disconnect();
      post(ch, { type: 'bye' });
      ch.close();
      chan.current = null;
    };
  }, [open]);
  // every doc change, as it happens (own and the partners')
  useEffect(() => {
    if (!open || !doc) return undefined;
    return doc.subscribe((keys) => {
      const entries = {};
      for (const k of keys) entries[k] = Object.hasOwn(doc.entries, k) ? doc.entries[k] : null;
      post(chan.current, { type: 'doc', runId: doc.runId, entries });
    });
  }, [open, doc]);
  // another run, its data (the ROM's types arrive later) or who plays here: the whole picture again
  const first = useRef(true);
  useEffect(() => {
    if (first.current) {
      first.current = false;
      return;
    }
    if (open) post(chan.current, snapshot(latest.current));
  }, [doc, manifest, runData, me]);
  // the live reading: only when something in it changed (the play view reads the game's memory every 700 ms)
  const liveKey = open ? JSON.stringify(live) : '';
  const romTypes = open ? romTypesNow() : null;
  useEffect(() => {
    if (open) post(chan.current, { type: 'live', live, romTypes });
  }, [open, liveKey, romTypes]);
}

/**
 * The overview window's copy of the run's doc: the app window's entries, read with RunDoc's own get / scan / subscribe.
 * Read-only – a write (a component that would change something) does nothing, nothing is saved or sent anywhere.
 */
export class MirrorDoc extends RunDoc {
  /** Take the app window's entries (all of them: `replace`; or only the ones that changed) and tell the subscribers. */
  mirror(entries, { replace = false } = {}) {
    if (replace) this.entries = {};
    const keys = [];
    for (const [k, e] of Object.entries(entries || {})) {
      if (k === '__proto__' || k === 'constructor' || k === 'prototype') continue;
      if (e && typeof e === 'object') this.entries[k] = e;
      else delete this.entries[k];
      keys.push(k);
    }
    if (replace || keys.length) for (const fn of this.listeners) fn(keys, true, null);
  }

  set() {}
  batch() {}
  setAt() {
    return false;
  }
  merge() {
    return [];
  }
  _persistSoon() {}
  _persistLocal() {}
  _saveToServer() {
    return Promise.resolve();
  }
  load() {
    return Promise.resolve(this);
  }
}
