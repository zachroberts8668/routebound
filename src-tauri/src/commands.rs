// The Tauri commands behind window.sls (src-tauri/bridge/sls.js): the same arguments and answers as the IPC handlers
// of the Electron shell (electron/main.mjs, electron/updater.mjs). Allowed for the app's own origin only
// (capabilities/remote.json); `relaunch` also for the engine-stopped page (capabilities/default.json).
//
// The data folder (Settings › Games › Data folder) is Node's (server/lib/maintenanceapi.mjs createDataFolder): its
// commands pass the native dialog's result to the sidecar's shell-only routes (server.rs). The data-move window's two
// commands (bridge/move.js) are allowed for that window only (capabilities/maintenance.json).

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::guards;
use crate::sidecar::{self, AppState};
use crate::{lifecycle, maintenance, menu, server, windows};

/// The longest dialog title the page may set (as electron/main.mjs).
const TITLE_MAX: usize = 200;
/// The file types "Add games" offers (electron/main.mjs › 'pick-files').
const GAME_EXTENSIONS: &[&str] = &[
    "gb", "gbc", "sgb", "gba", "nds", "3ds", "cci", "cxi", "cia", "3dsx", "zcci", "zcxi", "z3dsx", "zip", "xdelta", "vcdiff", "bps", "ups",
    "ips", "json",
];

/// `process.platform` of this build: 'win32' | 'darwin' | 'linux' (the same mapping as sls.js).
pub fn platform() -> &'static str {
    match std::env::consts::OS {
        "windows" => "win32",
        "macos" => "darwin",
        _ => "linux",
    }
}

/// JavaScript truthiness of a JSON value (`opts.folder ? … : …`).
fn truthy(v: Option<&Value>) -> bool {
    match v {
        None | Some(Value::Null) => false,
        Some(Value::Bool(b)) => *b,
        Some(Value::Number(n)) => n.as_f64().is_some_and(|f| f != 0.0 && !f.is_nan()),
        Some(Value::String(s)) => !s.is_empty(),
        Some(_) => true,
    }
}

/// The dialog title from `opts.title` (a non-empty string, at most 200 characters), else the default.
fn dialog_title(opts: Option<&Value>) -> String {
    match opts.and_then(|o| o.get("title")).and_then(Value::as_str) {
        Some(t) if !t.is_empty() => String::from_utf16_lossy(&t.encode_utf16().take(TITLE_MAX).collect::<Vec<u16>>()),
        _ => "Add games to Routebound".into(),
    }
}

/// "Add games" / "Use a folder": the native open dialog. `opts`: `{ title?, folder? }`. Answers the picked paths ([]
/// when cancelled). What was picked is also registered with the server (server/lib/grants.mjs) straight from the
/// dialog's result, as electron/main.mjs does – the page can't add paths of its choosing.
#[tauri::command]
pub async fn pick_files(app: AppHandle, window: WebviewWindow, opts: Option<Value>) -> Vec<String> {
    let opts = opts.filter(Value::is_object);
    let folder = truthy(opts.as_ref().and_then(|o| o.get("folder")));
    let dialog = app.dialog().file().set_title(dialog_title(opts.as_ref())).set_parent(&window);
    let (tx, rx) = tokio::sync::oneshot::channel();
    if folder {
        dialog.pick_folder(move |f| {
            let _ = tx.send(f.into_iter().collect::<Vec<_>>());
        });
    } else {
        dialog
            .add_filter("ROMs, patches & archives", GAME_EXTENSIONS)
            .pick_files(move |f| {
                let _ = tx.send(f.unwrap_or_default());
            });
    }
    let picked: Vec<String> = rx
        .await
        .unwrap_or_default()
        .into_iter()
        .filter_map(|f| f.into_path().ok())
        .map(|p| p.to_string_lossy().into_owned())
        .collect();
    if !picked.is_empty() {
        sidecar::grant(&app, &picked, folder);
    }
    picked
}

/// Shows a file or folder in Finder / Explorer / the file manager – an absolute local path only (guards.rs).
/// Async, as open_external: off the main thread, which a slow file manager or browser start would otherwise hold up.
#[tauri::command]
pub async fn reveal(app: AppHandle, path: Option<Value>) {
    let path = path.as_ref().and_then(Value::as_str);
    if guards::reveal_allowed(path) {
        if let Err(e) = app.opener().reveal_item_in_dir(path.unwrap_or_default()) {
            eprintln!("reveal failed: {e}");
        }
    }
}

/// Opens an https link in the system browser (guards.rs); anything else is ignored.
#[tauri::command]
pub async fn open_external(app: AppHandle, url: Option<Value>) {
    if let Some(url) = url.as_ref().and_then(Value::as_str) {
        open_safe(&app, url);
    }
}

/// electron/main.mjs openExternalSafe: `url` in the system browser if it is an https link (guards.rs).
pub fn open_safe(app: &AppHandle, url: &str) {
    if let Some(safe) = guards::safe_external_url(Some(url)) {
        if let Err(e) = app.opener().open_url(safe, None::<&str>) {
            eprintln!("open_external failed: {e}");
        }
    }
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct AppInfo {
    version: String,
    packaged: bool,
    data_dir: String,
    platform: &'static str,
    shell: &'static str,
}

/// The Electron handler's fields ({ version, packaged, dataDir, platform }) plus `shell: "tauri"`.
#[tauri::command]
pub fn app_info(app: AppHandle) -> AppInfo {
    let data_dir = app.state::<AppState>().data_dir.lock().unwrap().clone();
    AppInfo {
        version: app.package_info().version.to_string(),
        packaged: !tauri::is_dev(),
        data_dir: data_dir.map(|d| d.to_string_lossy().into_owned()).unwrap_or_default(),
        platform: platform(),
        shell: "tauri",
    }
}

/// The system webview's name.
fn webview_name() -> &'static str {
    if cfg!(windows) {
        "WebView2"
    } else if cfg!(target_os = "macos") {
        "WKWebView"
    } else {
        "WebKitGTK"
    }
}

/// The graphics backend. The system webview draws the app, so the Chromium backend switch of the Electron shell
/// (shared/gpu.mjs) changes nothing here. `backend` is therefore the one saved in config.json – what Settings
/// (web/views/settings/about.mjs) compares with the saved choice, so it shows no "restart needed" note that a restart
/// would not resolve; `webview` names the webview with its version.
#[tauri::command]
pub fn gpu_info(app: AppHandle) -> Value {
    let webview = match tauri::webview_version() {
        Ok(v) => format!("{} {v}", webview_name()),
        Err(_) => webview_name().to_string(),
    };
    let backend = windows::valid_backend(windows::read_config(&app).get("gpuBackend"), platform());
    json!({ "backend": backend, "safe": false, "webview": webview })
}

/// Quits and starts again, sidecar included (Settings' "Restart now", the engine-stopped page's Restart button) – as a
/// quit: unsaved progress asks first, a running game's last moment is saved (lifecycle.rs).
#[tauri::command]
pub fn relaunch(app: AppHandle) {
    lifecycle::relaunch(&app);
}

/// The updater's state when no update feed is configured – what electron/updater.mjs answers then: updates are off.
fn update_off(app: &AppHandle) -> Value {
    json!({
        "phase": "idle",
        "current": app.package_info().version.to_string(),
        "platform": platform(),
        "configured": false,
        "canInstall": false,
        "update": null,
        "progress": null,
        "step": null,
        "error": null,
        "errorCode": null,
        "checkError": null,
        "checkedAt": null,
        "reason": null,
        "updatedFrom": null,
    })
}

#[tauri::command]
pub fn update_state(app: AppHandle) -> Value {
    update_off(&app)
}

#[tauri::command]
pub fn update_check(app: AppHandle) -> Value {
    update_off(&app)
}

#[tauri::command]
pub fn update_install(app: AppHandle) -> Value {
    update_off(&app)
}

#[tauri::command]
pub fn update_cancel() {}

#[tauri::command]
pub fn update_restart(app: AppHandle) -> Value {
    update_off(&app)
}

/// No download to show (null, as Electron without one).
#[tauri::command]
pub fn update_show() -> Option<()> {
    None
}

/// The menu bar's labels in the UI language: { settings, file, addGames, … } (menu.rs).
#[tauri::command]
pub fn set_menu_labels(app: AppHandle, labels: Option<Value>) {
    menu::set_labels(&app, labels.as_ref());
}

/// The run overview window (windows.rs): open it or bring it forward – false while there is no app to show.
/// Async: a window built in a synchronous command deadlocks on Windows (WebView2 waits for the main thread).
#[tauri::command]
pub async fn overview_open(app: AppHandle) -> bool {
    windows::overview_open(&app)
}

#[tauri::command]
pub fn overview_close(app: AppHandle) {
    windows::overview_close(&app);
}

#[tauri::command]
pub fn overview_state(app: AppHandle) -> bool {
    windows::overview_state(&app)
}

/// The interface size: `v` to show from now on, none to just ask. Answers { chosen, applied, fit, display, win }.
#[tauri::command]
pub fn ui_scale(app: AppHandle, v: Option<Value>) -> Value {
    windows::ui_scale(&app, v)
}

/// Progress since the last in-game save: { title, text, keep, quit } or null – closing asks first.
#[tauri::command]
pub fn set_unsaved(app: AppHandle, info: Option<Value>) {
    lifecycle::set_unsaved(&app, info.as_ref());
}

/// A game runs: the display stays awake, and quitting saves its last moment first.
#[tauri::command]
pub fn set_playing(app: AppHandle, on: Option<bool>) {
    lifecycle::set_playing(&app, on.unwrap_or(false));
}

/// The running game's last moment is saved: the quit goes on.
#[tauri::command]
pub fn quit_ready(app: AppHandle) {
    lifecycle::quit_ready(&app);
}

// ---- Settings › Games › Data folder (electron/main.mjs data-folder-*) ----------------------------------------------------

/// What the data folder is: { available, dir, defaultDir, isDefault, oldCopy }.
#[tauri::command]
pub async fn data_folder(app: AppHandle) -> Result<Value, String> {
    server::get(&app, "/__shell/data-folder").await
}

/// A new place for the data folder: the native folder dialog (`which` "pick"), or the standard folder ("default").
/// The sidecar checks it (space, a FAT32 drive, Routebound data already there) and keeps it for `data_folder_apply`.
#[tauri::command]
pub async fn data_folder_pick(app: AppHandle, window: WebviewWindow, which: Option<String>) -> Result<Value, String> {
    let body = if which.as_deref() == Some("default") {
        json!({ "picked": null })
    } else {
        let (tx, rx) = tokio::sync::oneshot::channel();
        app.dialog().file().set_title("Choose where Routebound keeps its data").set_parent(&window).pick_folder(move |f| {
            let _ = tx.send(f);
        });
        match rx.await.ok().flatten().and_then(|f| f.into_path().ok()) {
            Some(p) => json!({ "picked": p.to_string_lossy() }),
            None => json!({ "cancelled": true }),
        }
    };
    server::post(&app, "/__shell/data-folder/pick", body).await
}

/// Puts the checked place in the pointer (never while a game runs or the server is busy) and starts again – as a quit:
/// unsaved progress asks first; a quit called off puts the pointer back (lifecycle.rs).
#[tauri::command]
pub async fn data_folder_apply(app: AppHandle, kind: Option<String>) -> Result<Value, String> {
    let kind = if kind.as_deref() == Some("adopt") { "adopt" } else { "move" };
    let r = server::post(&app, "/__shell/data-folder/apply", json!({ "kind": kind, "playing": lifecycle::playing(&app) })).await?;
    if r.get("ok") == Some(&Value::Bool(true)) {
        lifecycle::relaunch_for_data_folder(&app);
    }
    Ok(r)
}

/// Removes the old copies moves left behind.
#[tauri::command]
pub async fn data_folder_remove_old(app: AppHandle) -> Result<Value, String> {
    server::post(&app, "/__shell/data-folder/remove-old", json!({})).await
}

// ---- the data-move window (bridge/move.js, maintenance.rs) --------------------------------------------------------------

/// routeboundMove.state().
#[tauri::command]
pub async fn move_state(app: AppHandle) -> Result<Value, String> {
    maintenance::state(&app).await
}

/// routeboundMove.action(name): Cancel asks first.
#[tauri::command]
pub async fn move_action(app: AppHandle, name: Option<String>) -> Result<Value, String> {
    maintenance::action(&app, name.as_deref().unwrap_or_default()).await
}

/// Windows' title bar button colours: nothing to do while the window has native decorations.
#[tauri::command]
pub fn set_titlebar_colors(colors: Option<Value>) {
    let _ = colors;
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn platform_is_a_node_platform() {
        assert!(["win32", "darwin", "linux"].contains(&platform()));
        #[cfg(windows)]
        assert_eq!(platform(), "win32");
    }

    #[test]
    fn folder_is_javascript_truthy() {
        for (v, t) in [(json!(true), true), (json!(1), true), (json!("x"), true), (json!({}), true), (json!(false), false), (json!(0), false), (json!(""), false), (Value::Null, false)] {
            assert_eq!(truthy(Some(&v)), t, "{v}");
        }
        assert!(!truthy(None));
    }

    #[test]
    fn dialog_title_defaults_and_is_capped() {
        assert_eq!(dialog_title(None), "Add games to Routebound");
        assert_eq!(dialog_title(Some(&json!({ "title": "" }))), "Add games to Routebound");
        assert_eq!(dialog_title(Some(&json!({ "title": 42 }))), "Add games to Routebound");
        assert_eq!(dialog_title(Some(&json!({ "title": "Use a folder" }))), "Use a folder");
        assert_eq!(dialog_title(Some(&json!({ "title": "a".repeat(500) }))).len(), TITLE_MAX);
    }
}
