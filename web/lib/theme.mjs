// Colour scheme of the whole app: html[data-theme] (styles.css). Remembered in localStorage as well, so the
// page starts in the right colours before the server's config has loaded.
const KEY = 'sl-theme';
const TONE_KEY = 'sl-tone';
export const THEME_IDS = ['classic', 'contrast', 'deutan', 'tritan'];
export const TONE_IDS = ['dark', 'light'];

/** Windows: the title bar buttons (drawn by Windows over the page) take the colours of the page's top edge (also after a
 * Routebound+ skin changed them – web/lib/cosmetics/skins.mjs). */
export function syncTitleBar() {
  if (globalThis.window?.sls?.platform !== 'win32' || !window.sls.setTitleBarColors) return;
  const css = getComputedStyle(document.documentElement);
  const pick = (name, fallback) => (/^#[0-9a-f]{6}$/i.test(css.getPropertyValue(name).trim()) ? css.getPropertyValue(name).trim() : fallback);
  window.sls.setTitleBarColors({ color: pick('--bar', '#1d2648'), symbolColor: pick('--bar-ink', '#eef1fb') });
}

export function applyTheme(id) {
  const theme = THEME_IDS.includes(id) ? id : 'classic';
  if (theme === 'classic') delete document.documentElement.dataset.theme;
  else document.documentElement.dataset.theme = theme;
  syncTitleBar();
  try {
    localStorage.setItem(KEY, theme);
  } catch {
    // storage blocked – the config still has it
  }
}

/** Dark (the default) or light: html[data-tone]. Its own choice next to the colour scheme – each scheme has both. */
export function applyTone(id) {
  const tone = TONE_IDS.includes(id) ? id : 'dark';
  if (tone === 'dark') delete document.documentElement.dataset.tone;
  else document.documentElement.dataset.tone = tone;
  syncTitleBar();
  try {
    localStorage.setItem(TONE_KEY, tone);
  } catch {
    // storage blocked – the config still has it
  }
}

/** Before the first render: the last scheme and tone used on this computer. */
export function applyStoredTheme() {
  try {
    applyTone(localStorage.getItem(TONE_KEY) || 'dark');
    applyTheme(localStorage.getItem(KEY) || 'classic');
  } catch {
    applyTheme('classic');
  }
}
