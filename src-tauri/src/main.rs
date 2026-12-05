// Phase 1 spike: a bare Tauri 2 shell around the existing web UI. The window (label `main`, see tauri.conf.json)
// loads the Node server at http://127.0.0.1:7373; in dev `npm run tauri dev` starts that server first. No sidecar,
// no IPC commands and no permissions yet – later tasks add them.

// No extra console window behind the app in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

fn main() {
    tauri::Builder::default()
        .run(tauri::generate_context!())
        .expect("error while running Routebound");
}
