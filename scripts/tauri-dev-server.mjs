#!/usr/bin/env node
// `npm run tauri dev` starts the server through this file (tauri.conf.json › build.beforeDevCommand): the same
// as `NO_OPEN=1 node server/index.mjs`, which Windows' cmd (Tauri's shell there) cannot run. NO_OPEN keeps the
// server from opening a browser tab – the Tauri window shows the UI.
process.env.NO_OPEN = '1';
await import('../server/index.mjs');
