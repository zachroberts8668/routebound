// The run overview in a window of its own (web/overview.html – electron/main.mjs openOverview): the dock's place and
// rules, battle helper and team, plus the graveyard and the rules, beside the game – on another screen if you like.
//
// It mirrors the app window (web/lib/overview.mjs): everything comes over the BroadcastChannel from the play view, the
// same components draw it (views/session-info.mjs, views/location.mjs, views/board.mjs), with a read-only doc. Nothing
// here writes, saves or syncs – the app window is the one that plays. The window closes with the game (the main process).
import { html, render, useState, useEffect, useRef } from '/vendor/htm-preact.mjs';
import { Ctx } from './lib/ui.mjs';
import { t, setLang, guessLang, currentLang } from './lib/i18n.mjs';
import { THEME_IDS } from './lib/theme.mjs';
import { loadData, RunData, setRomTypes } from './lib/data.mjs';
import { loadLocationTables, rules as getRules, slotsOf, isNuzlocke, isTogether, players as getPlayers } from './lib/run.mjs';
import { OVERVIEW_CHANNEL, MirrorDoc } from './lib/overview.mjs';
import { RunStrip, LinkedPairs, BattlePanel, useBattlePanelPrefs } from './views/session-info.mjs';
import { LocationSign } from './views/location.mjs';
import { PartyGrid } from './views/party.mjs';
import { GravesTab } from './views/board.mjs';
import { RulesSummary } from './views/nuzrules.mjs';
import { Icon } from './lib/icons.mjs';

/** html[data-theme] and html[data-tone] as lib/theme.mjs sets them – without saving anything (this window only mirrors the app window). */
function setTheme(id, tone) {
  if (tone === 'light') document.documentElement.dataset.tone = tone;
  else delete document.documentElement.dataset.tone;
  if (THEME_IDS.includes(id) && id !== 'classic') document.documentElement.dataset.theme = id;
  else delete document.documentElement.dataset.theme;
}
try {
  setTheme(localStorage.getItem('sl-theme'), localStorage.getItem('sl-tone')); // before the first picture: the colours this computer used last
} catch {
  // storage blocked – the app window's look comes with its first message
}

/** The app window's run data as a RunData again (the channel's copy has its fields, not its methods). */
function runDataOf(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rd = Object.assign(Object.create(RunData.prototype), raw);
  // (a ROM's own type names and Pokémon: module state of lib/data.mjs, set here as the app window has it)
  rd._applyRom(rd.romTypes || rd.romSpecies ? { types: rd.romTypes, species: rd.romSpecies, vanilla: rd.romVanilla } : null);
  return rd;
}

/** The app window's look: colour scheme, Routebound+ skin (its stylesheet comes along), streamer mode. */
function applyLook(look) {
  if (!look) return;
  setTheme(look.theme, look.tone);
  const root = document.documentElement;
  root.classList.toggle('streamer', !!look.streamer);
  for (const el of document.querySelectorAll('style[data-cos-skin]')) if (el.dataset.cosSkin !== look.skin) el.remove();
  if (look.skin && look.skinCss) {
    if (!document.querySelector(`style[data-cos-skin="${CSS.escape(look.skin)}"]`)) {
      const el = document.createElement('style');
      el.dataset.cosSkin = look.skin;
      el.textContent = look.skinCss;
      document.head.appendChild(el);
    }
    root.dataset.skin = look.skin;
  } else delete root.dataset.skin;
}

const noop = () => {};

function Overview() {
  const [ready, setReady] = useState(false); // dictionaries and Pokémon data loaded
  const [run, setRun] = useState(null); // { doc, manifest, runData, me } – null outside a run (free play)
  const [live, setLive] = useState(null);
  const [ended, setEnded] = useState(false);
  const [docVersion, setDocVersion] = useState(0);
  const [panelPrefs, setPanelPrefs] = useBattlePanelPrefs();
  const docRef = useRef(null);
  useEffect(() => {
    let alive = true;
    let booted = null;
    const boot = (lang) => {
      booted ||= (async () => {
        await setLang(lang || guessLang());
        await Promise.all([loadData(), loadLocationTables()]);
        if (alive) setReady(true);
      })();
      return booted;
    };
    const ch = new BroadcastChannel(OVERVIEW_CHANNEL);
    ch.onmessage = async (e) => {
      const m = e.data;
      if (!m || typeof m !== 'object') return;
      if (m.type === 'snap') {
        await boot(m.lang);
        if (m.lang && m.lang !== currentLang()) await setLang(m.lang);
        if (!alive) return;
        applyLook(m.look);
        setRomTypes(m.romTypes || null);
        setEnded(false);
        setLive(m.live || null);
        if (m.runId && m.manifest && m.entries) {
          const doc = docRef.current?.runId === m.runId ? docRef.current : new MirrorDoc(m.runId);
          doc.mirror(m.entries, { replace: true });
          docRef.current = doc;
          setRun({ doc, manifest: m.manifest, runData: runDataOf(m.runData), me: m.me });
        } else {
          docRef.current = null;
          setRun(null);
        }
        setDocVersion((v) => v + 1);
      } else if (m.type === 'doc') {
        const doc = docRef.current;
        if (!doc || doc.runId !== m.runId) return;
        doc.mirror(m.entries);
        setDocVersion((v) => v + 1);
      } else if (m.type === 'live') {
        if (m.romTypes !== undefined) setRomTypes(m.romTypes || null);
        setLive(m.live || null);
      } else if (m.type === 'look') {
        applyLook(m.look);
      } else if (m.type === 'bye') {
        setEnded(true);
      }
    };
    ch.postMessage({ type: 'hello' }); // the app window answers with the whole picture
    return () => {
      alive = false;
      ch.close();
    };
  }, []);

  const label = live?.label || '';
  useEffect(() => {
    document.title = label ? `${label} – ${t('overview.title', 'Run overview')}` : 'Routebound';
  }, [label, ready]);

  if (!ready || !live || ended) {
    return html`<div class="ov-wait"><p class="small muted">${ended ? t('overview.ended', 'The game was closed.') : t('overview.waiting', 'Waiting for the game …')}</p></div>`;
  }
  const { doc = null, manifest = null, runData = null, me = null } = run || {};
  const isRun = !!(live.isRun && doc && manifest);
  const names = isRun ? getPlayers(doc, manifest) : null;
  const ctx = { doc, manifest, runData, me, docVersion, readOnly: true, toast: noop, navigate: noop, onlineSlots: new Set(), status: null };
  const mine = live.mine || [];
  const battle = live.battle?.enemy ? live.battle : null;
  const shownStatus = !['unsupported', 'hack', 'romdata'].includes(live.status);
  const together = isRun && isTogether(manifest);
  const place = html`<section class="ov-sec place" aria-label=${t('dock.place', 'Place and rules')}>
    <${LocationSign} here=${live.here} live=${live.liveOn} isRun=${isRun} game=${live.game} />
    ${isRun && names && html`<${RunStrip} mine=${mine} />`}
  </section>`;
  const battleSec = battle && html`<section class="ov-sec battle" aria-label=${t('battle.title', 'Battle')}>
    <${BattlePanel} battle=${battle} mine=${mine} gen=${live.gen} game=${live.liveGame} isRun=${isRun}
      collapsed=${panelPrefs.collapsed} onPrefs=${setPanelPrefs} hitsOpen=${panelPrefs.hits} noMoves=${!!live.noMoves} />
  </section>`;
  const groups = isRun && !isNuzlocke(manifest) && !together && slotsOf(manifest).length > 1;
  const team = html`<section class="ov-sec team" aria-label=${groups ? t('pairs.titleGroup', 'Linked groups') : t('play.yourTeam', 'Your team')}>
    <div class="screen dock-screen">
      ${isRun && names ? html`<${LinkedPairs} mine=${mine} gen=${live.gen} compact=${!!battle} />`
        : shownStatus && html`<${PartyGrid} party=${mine} gen=${live.gen} compact accent="var(--p1)" label=${t('play.yourTeam', 'Your team')} noItems=${!!live.noItems} />`}
    </div>
  </section>`;
  const graves = isRun && !together && html`<section class="ov-sec graves-sec">
    <h3><${Icon} name="grave" size=${12} /> ${t('board.graves', 'Graveyard')}</h3>
    <${GravesTab} readOnly />
  </section>`;
  // (the summary is a SoulLink's – a solo Nuzlocke's rules that matter while playing are in the strip above)
  const rules = isRun && groups && html`<details class="ov-sec ov-rules">
    <summary>${t('session.rules', 'Rules')}</summary>
    <${RulesSummary} rules=${getRules(doc, manifest)} players=${slotsOf(manifest).length} />
  </details>`;
  return html`<${Ctx.Provider} value=${ctx}>
    <main class="ov" data-v=${docVersion}>
      <header class="dock-head ov-head"><div class="dock-title"><b class="ellipsis" title=${label}>${label}</b>
        <span class="tiny faint">${t('overview.title', 'Run overview')}</span></div></header>
      <div class="ov-body">
        <div class="ov-col">${place}${battleSec}</div>
        <div class="ov-col">${team}${graves}${rules}</div>
      </div>
    </main>
  <//>`;
}

render(html`<${Overview} />`, document.getElementById('app'));
