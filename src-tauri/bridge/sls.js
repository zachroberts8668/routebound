// window.sls in the Tauri shell: the same API as the Electron preload (electron/preload.cjs), so web/ doesn't know
// which shell it runs in. Every method calls the Tauri command of the same name in snake_case
// (src-tauri/src/commands.rs); sls.on() listens to the events the shell emits to this window.
//
// An initialization script of window `main` only (src-tauri/src/main.rs), plain ES2019, no imports. The shell
// replaces __ROUTEBOUND_OS__ with Rust's std::env::consts::OS. The commands are allowed for the app's own origin
// (http://127.0.0.1:<port>) only: src-tauri/capabilities/remote.json.
(function () {
  'use strict';
  // the main frame only, as Electron's preload: WebView2 also runs initialization scripts in iframes (the emulator's)
  if (window.top !== window) return;
  var OS = '__ROUTEBOUND_OS__';
  var PLATFORM = OS === 'windows' ? 'win32' : OS === 'macos' ? 'darwin' : 'linux';
  // the same allowlist as electron/preload.cjs
  var CHANNELS = ['navigate', 'emu', 'menu', 'update', 'overview', 'fullscreen', 'ui-scale', 'quitting'];

  function internals() {
    var t = window.__TAURI_INTERNALS__;
    if (!t || typeof t.invoke !== 'function') throw new Error('Routebound: the Tauri bridge is not available');
    return t;
  }

  /** ipcRenderer.invoke: a promise of the command's answer. */
  function invoke(cmd, args) {
    try {
      return args === undefined ? internals().invoke(cmd) : internals().invoke(cmd, args);
    } catch (e) {
      return Promise.reject(e);
    }
  }

  /** ipcRenderer.send: fire and forget – answers nothing and never leaves a rejected promise behind. */
  function send(cmd, args) {
    invoke(cmd, args).catch(function () {});
  }

  function noop() {}

  var sls = {
    native: true,
    platform: PLATFORM,
    pickFiles: function (opts) {
      return invoke('pick_files', { opts: opts === undefined ? null : opts });
    },
    reveal: function (path) {
      return invoke('reveal', { path: path });
    },
    openExternal: function (url) {
      return invoke('open_external', { url: url });
    },
    appInfo: function () {
      return invoke('app_info');
    },
    gpuInfo: function () {
      return invoke('gpu_info');
    },
    relaunch: function () {
      return invoke('relaunch');
    },
    setUnsaved: function (info) {
      send('set_unsaved', { info: info || null });
    },
    setPlaying: function (on) {
      send('set_playing', { on: !!on });
    },
    quitReady: function () {
      send('quit_ready');
    },
    setMenuLabels: function (labels) {
      send('set_menu_labels', { labels: labels || null });
    },
    setTitleBarColors: function (colors) {
      send('set_titlebar_colors', { colors: colors || null });
    },
    uiScale: function (v) {
      return invoke('ui_scale', v === undefined ? {} : { v: v });
    },
    dataFolder: Object.freeze({
      info: function () {
        return invoke('data_folder');
      },
      pick: function (which) {
        return invoke('data_folder_pick', { which: which === 'default' ? 'default' : 'pick' });
      },
      apply: function (kind) {
        return invoke('data_folder_apply', { kind: kind === 'adopt' ? 'adopt' : 'move' });
      },
      removeOld: function () {
        return invoke('data_folder_remove_old');
      },
    }),
    overview: Object.freeze({
      open: function () {
        return invoke('overview_open');
      },
      close: function () {
        return invoke('overview_close');
      },
      state: function () {
        return invoke('overview_state');
      },
    }),
    update: Object.freeze({
      state: function () {
        return invoke('update_state');
      },
      check: function () {
        return invoke('update_check');
      },
      install: function () {
        return invoke('update_install');
      },
      cancel: function () {
        return invoke('update_cancel');
      },
      restart: function () {
        return invoke('update_restart');
      },
      showDownload: function () {
        return invoke('update_show');
      },
    }),
    // fn gets the event's payload, as ipcRenderer.on gets the arguments of webContents.send (none: no payload).
    // Answers a function that stops listening.
    on: function (channel, fn) {
      if (CHANNELS.indexOf(channel) < 0 || typeof fn !== 'function') return noop;
      var stopped = false;
      var t;
      try {
        t = internals();
      } catch {
        return noop;
      }
      var handler = t.transformCallback(function (event) {
        if (stopped) return;
        var payload = event ? event.payload : undefined;
        if (payload === null || payload === undefined) fn();
        else fn(payload);
      });
      var listening = invoke('plugin:event|listen', { event: channel, target: { kind: 'Any' }, handler: handler });
      listening.catch(function () {});
      return function () {
        if (stopped) return;
        stopped = true;
        listening.then(function (eventId) {
          var events = window.__TAURI_EVENT_PLUGIN_INTERNALS__;
          if (events && typeof events.unregisterListener === 'function') events.unregisterListener(channel, eventId);
          return invoke('plugin:event|unlisten', { event: channel, eventId: eventId });
        }).catch(function () {});
      };
    },
  };

  Object.defineProperty(window, 'sls', { value: Object.freeze(sls), writable: false, configurable: false, enumerable: true });
})();
