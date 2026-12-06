// window.routeboundMove in the Tauri shell's data-move window: the same API as the Electron preload
// (electron/maintenance-preload.cjs), so electron/maintenance.html runs unchanged – its state in, the player's choice out,
// nothing else. state() and action(name) call the shell's commands move_state / move_action (src-tauri/src/commands.rs),
// which ask the sidecar's maintenance API (server/lib/maintenanceapi.mjs); onState(fn) hears the shell's move-state
// events (the API's server-sent events, passed on). The page can't fetch the API itself: its Content-Security-Policy
// (default-src 'none') allows no request.
//
// An initialization script of window `maintenance` only (src-tauri/src/maintenance.rs), plain ES2019, no imports. The
// commands are allowed for the sidecar's origin in that window only (src-tauri/capabilities/maintenance.json).
(function () {
  'use strict';
  // the main frame only, as Electron's preload: WebView2 also runs initialization scripts in iframes
  if (window.top !== window) return;

  function internals() {
    var t = window.__TAURI_INTERNALS__;
    if (!t || typeof t.invoke !== 'function') throw new Error('Routebound: the Tauri bridge is not available');
    return t;
  }

  function invoke(cmd, args) {
    try {
      return args === undefined ? internals().invoke(cmd) : internals().invoke(cmd, args);
    } catch (e) {
      return Promise.reject(e);
    }
  }

  var move = {
    state: function () {
      return invoke('move_state');
    },
    onState: function (fn) {
      if (typeof fn !== 'function') return;
      var t;
      try {
        t = internals();
      } catch {
        return;
      }
      var handler = t.transformCallback(function (event) {
        fn(event ? event.payload : undefined);
      });
      invoke('plugin:event|listen', { event: 'move-state', target: { kind: 'Any' }, handler: handler }).catch(function () {});
    },
    action: function (name) {
      return invoke('move_action', { name: String(name) });
    },
  };

  Object.defineProperty(window, 'routeboundMove', { value: Object.freeze(move), writable: false, configurable: false, enumerable: true });
})();
