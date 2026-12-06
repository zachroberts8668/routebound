// Where the shell finds things: the OS app-data folder it hands to the sidecar, and the app's code (server/, web/, …).

use std::path::PathBuf;

use tauri::{AppHandle, Manager};

/// The OS app-data folder (the sidecar appends `Routebound`): %APPDATA% on Windows, ~/Library/Application Support on
/// macOS, ~/.config on Linux – the same folder as Electron's `app.getPath('appData')`, so both builds share one data
/// folder and one data-folder pointer. Debug builds honour `ROUTEBOUND_APPDATA_DIR` (a throwaway folder for testing).
pub fn app_data_dir(app: &AppHandle) -> tauri::Result<PathBuf> {
    #[cfg(debug_assertions)]
    if let Some(dir) = std::env::var_os("ROUTEBOUND_APPDATA_DIR").filter(|d| !d.is_empty()) {
        return Ok(PathBuf::from(dir));
    }
    app.path().config_dir()
}

/// The folder holding server/, shared/, web/, tools/ and package.json. In a bundle that is Tauri's resource folder
/// (tauri.conf.json › bundle.resources). Under `tauri dev` it is the repository itself, as for Electron's `npm run app`:
/// the server also needs node_modules/ (its packages and the /vendor files), which only the checkout has.
pub fn app_root(app: &AppHandle) -> tauri::Result<PathBuf> {
    if tauri::is_dev() {
        // the folder above src-tauri/, fixed at build time
        let manifest = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        return Ok(manifest.parent().unwrap_or(manifest).to_path_buf());
    }
    app.path().resource_dir()
}

/// Where "Search my PC" looks first: the real Downloads / Desktop / Documents folders (as electron/main.mjs).
pub fn user_dirs(app: &AppHandle) -> Vec<String> {
    let p = app.path();
    [p.download_dir(), p.desktop_dir(), p.document_dir()]
        .into_iter()
        .filter_map(|d| d.ok())
        .map(|d| d.to_string_lossy().into_owned())
        .collect()
}
