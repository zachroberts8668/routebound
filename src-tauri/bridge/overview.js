// window.sls in the run overview window (web/overview.html) of the Tauri shell: the same as the Electron shell's
// electron/overview-preload.cjs – only what the page needs to look like the app on this computer, no commands at all
// (no capability names this window). Its live data comes from the app window over a BroadcastChannel.
//
// An initialization script of window `overview` only (src-tauri/src/windows.rs), plain ES2019, no imports. The shell
// replaces __ROUTEBOUND_OS__ with Rust's std::env::consts::OS.
(function () {
  'use strict';
  // the main frame only, as Electron's preload: WebView2 also runs initialization scripts in iframes
  if (window.top !== window) return;
  var OS = '__ROUTEBOUND_OS__';
  var PLATFORM = OS === 'windows' ? 'win32' : OS === 'macos' ? 'darwin' : 'linux';
  var sls = { native: true, platform: PLATFORM, overviewWindow: true };
  Object.defineProperty(window, 'sls', { value: Object.freeze(sls), writable: false, configurable: false, enumerable: true });
})();
