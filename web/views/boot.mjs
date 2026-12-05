import { html, useEffect, useState } from '/vendor/htm-preact.mjs';
import { play, preload } from '../lib/sound.mjs';

/** Power-on sequence (PLACEHOLDER look, design track): the wordmark scrolls down while the boot sound swells, then the rings light up. */
export function BootScreen({ onDone, sound = true }) {
  const [phase, setPhase] = useState('play');
  useEffect(() => {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (sound) preload('boot');
    // The animation follows the sound (styles.css "boot"): it starts with it, the wordmark lands on its peak, the
    // rings' glow fades with its tail (2 s), then about a second of standing still before the fade-out.
    const chime = setTimeout(() => play('boot', sound), 50);
    const out = setTimeout(() => setPhase('out'), reduced ? 900 : 3000);
    const done = setTimeout(onDone, reduced ? 1300 : 3450);
    const skip = (e) => {
      if (e.type === 'keydown' && e.metaKey) return;
      clearTimeout(chime);
      clearTimeout(out);
      clearTimeout(done);
      onDone();
    };
    addEventListener('keydown', skip);
    return () => {
      clearTimeout(chime);
      clearTimeout(out);
      clearTimeout(done);
      removeEventListener('keydown', skip);
    };
  }, []);
  return html`<div class=${`boot ${phase === 'out' ? 'run out' : 'run'}`} onClick=${onDone} role="presentation">
    <div class="boot-screen">
      <div class="boot-logo">
        <span class="word">Routebound</span>
        <!-- PLACEHOLDER (design track): the app icon's two rings -->
        <svg class="boot-rings" viewBox="0 0 32 32" aria-hidden="true">
          <circle cx="12" cy="16" r="9" fill="none" stroke="#ff7058" stroke-width="3" />
          <circle cx="20" cy="16" r="9" fill="none" stroke="#46c48e" stroke-width="3" />
        </svg>
      </div>
    </div>
  </div>`;
}
