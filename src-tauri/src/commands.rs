// The Tauri commands behind window.sls (src-tauri/bridge/sls.js): the same arguments and answers as the IPC handlers
// of the Electron shell (electron/main.mjs, electron/updater.mjs). Allowed for the app's own origin only
// (capabilities/remote.json); `relaunch` also for the engine-stopped page (capabilities/default.json).
//
// Window behaviours (overview window, UI scale, keep awake, unsaved quit, the menu) come with Task 5, the data folder
// with Task 6: sls.js already calls those commands, which answer "not found" until then.

use serde::Serialize;
use serde_json::{json, Value};
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_opener::OpenerExt;

use crate::guards;
use crate::sidecar::{self, AppState};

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
#[tauri::command]
pub fn reveal(app: AppHandle, path: Option<Value>) {
    let path = path.as_ref().and_then(Value::as_str);
    if guards::reveal_allowed(path) {
        if let Err(e) = app.opener().reveal_item_in_dir(path.unwrap_or_default()) {
            eprintln!("reveal failed: {e}");
        }
    }
}

/// Opens an https link in the system browser (guards.rs); anything else is ignored.
#[tauri::command]
pub fn open_external(app: AppHandle, url: Option<Value>) {
    if let Some(safe) = guards::safe_external_url(url.as_ref().and_then(Value::as_str)) {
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

/// The graphics backend: the system webview decides; `webview` names it with its version.
#[tauri::command]
pub fn gpu_info() -> Value {
    let webview = match tauri::webview_version() {
        Ok(v) => format!("{} {v}", webview_name()),
        Err(_) => webview_name().to_string(),
    };
    json!({ "backend": "webview", "webview": webview })
}

/// Restarts the whole app, sidecar included (Settings' "Restart now", the engine-stopped page's Restart button).
/// Async: off the main thread, so the up to 3 s a running sidecar gets to exit don't freeze the window.
#[tauri::command]
pub async fn relaunch(app: AppHandle) {
    sidecar::stop(&app);
    app.request_restart();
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

/// The menu bar's labels in the UI language. TODO(Task 5): the native menu uses them.
#[tauri::command]
pub fn set_menu_labels(labels: Option<Value>) {
    let _ = labels;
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
