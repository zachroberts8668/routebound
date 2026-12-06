// Routebound's Tauri shell. It starts the Node server as a sidecar (sidecar.rs), opens the window on the url the
// server reports, and keeps one copy of the app running. The web UI is the server's (web/), unchanged.

// No extra console window behind the app in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod guards;
mod paths;
mod sidecar;

use sidecar::{AppState, Lifecycle, StartMode};
use tauri::webview::Color;
use tauri::{AppHandle, Manager, RunEvent, Url, WebviewUrl, WebviewWindow, WebviewWindowBuilder};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

/// WebView2 browser arguments (docs/phase1-spike.md › "WebView2 browser arguments"): wry's default features again
/// (setting this replaces them) plus occlusion detection in the one --disable-features, sound without a click, and
/// no backgrounding of a covered or minimized window – the game keeps running.
#[cfg(windows)]
const BROWSER_ARGS: &str = "--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection,CalculateNativeWinOcclusion \
--autoplay-policy=no-user-gesture-required --disable-renderer-backgrounding --disable-background-timer-throttling \
--disable-backgrounding-occluded-windows";

/// The page shown when the sidecar stops while the app runs: web/engine-stopped.html, embedded as an app asset
/// (tauri.conf.json › build.frontendDist).
const ENGINE_STOPPED: &str = "engine-stopped.html";

fn main() {
    let app = tauri::Builder::default()
        // first: a second launch only brings the running window forward, then exits (before it starts a sidecar)
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| focus(app)))
        .plugin(tauri_plugin_shell::init())
        .plugin(tauri_plugin_dialog::init())
        // only its Rust API (commands.rs): no link-click script in the page, and the page gets none of its commands
        .plugin(tauri_plugin_opener::Builder::new().open_js_links_on_click(false).build())
        .manage(AppState::default())
        .invoke_handler(tauri::generate_handler![
            commands::pick_files,
            commands::reveal,
            commands::open_external,
            commands::app_info,
            commands::gpu_info,
            commands::relaunch,
            commands::update_state,
            commands::update_check,
            commands::update_install,
            commands::update_cancel,
            commands::update_restart,
            commands::update_show,
            commands::set_menu_labels,
            commands::set_titlebar_colors,
        ])
        .setup(|app| {
            sidecar::start(app.handle(), on_sidecar);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Routebound");
    app.run(|app, event| {
        if let RunEvent::Exit = event {
            sidecar::stop(app);
        }
    });
}

fn on_sidecar(app: &AppHandle, event: Lifecycle) {
    match event {
        Lifecycle::Ready { url, boot, mode: StartMode::Normal, data_dir } => {
            // the boot route sets the renderer cookie once, then redirects to /
            let result = Url::parse(&format!("{url}/__boot?t={boot}"))
                .map_err(|e| e.to_string())
                .and_then(|u| window(app, "main", WebviewUrl::External(u), data_dir.join("webview"), Some(sls_script())).map_err(|e| e.to_string()));
            if let Err(e) = result {
                fail(app, format!("Routebound could not open its window: {e}"));
            }
        }
        Lifecycle::Ready { url, mode: StartMode::Move | StartMode::Missing, .. } => {
            // TODO(Task 6): the maintenance page (electron/maintenance.html over the sidecar's maintenance API) and its
            // `routeboundMove` bridge. Until then the sidecar answers 503 here; no boot cookie.
            let dir = paths::app_data_dir(app).map(|d| d.join("routebound-maintenance"));
            let result = Url::parse(&url)
                .map_err(|e| e.to_string())
                .and_then(|u| dir.map_err(|e| e.to_string()).map(|d| (u, d)))
                .and_then(|(u, d)| window(app, "maintenance", WebviewUrl::External(u), d, None).map_err(|e| e.to_string()));
            if let Err(e) = result {
                fail(app, format!("Routebound could not open its window: {e}"));
            }
        }
        Lifecycle::Failed(message) => fail(app, message),
        Lifecycle::Stopped => {
            if let Some(main) = app.get_webview_window("main") {
                let page = format!("{}{ENGINE_STOPPED}", app_asset_origin());
                if let Err(e) = Url::parse(&page).map_err(|e| e.to_string()).and_then(|u| main.navigate(u).map_err(|e| e.to_string())) {
                    eprintln!("could not show {ENGINE_STOPPED}: {e}");
                }
            } else {
                // (the maintenance window has no page for this yet – TODO(Task 6))
                app.exit(1);
            }
        }
    }
}

/// window.sls for window `main` (bridge/sls.js), with this build's OS filled in.
fn sls_script() -> String {
    include_str!("../bridge/sls.js").replace("__ROUTEBOUND_OS__", std::env::consts::OS)
}

/// A Routebound window. Webview storage lives in `data_directory` (ruling P1-4: `<data folder>/webview`).
/// `init_script` runs in the main frame of every page it loads, before the page's own scripts.
fn window(
    app: &AppHandle,
    label: &str,
    url: WebviewUrl,
    data_directory: std::path::PathBuf,
    init_script: Option<String>,
) -> tauri::Result<WebviewWindow> {
    let mut builder = WebviewWindowBuilder::new(app, label, url)
        .title("Routebound")
        .inner_size(1280.0, 800.0)
        .min_inner_size(960.0, 600.0)
        .center()
        .background_color(Color(0x1b, 0x1a, 0x1f, 0xff))
        .data_directory(data_directory);
    if let Some(script) = init_script {
        builder = builder.initialization_script(script);
    }
    #[cfg(windows)]
    let builder = builder.additional_browser_args(BROWSER_ARGS);
    builder.build()
}

/// Where Tauri serves the embedded app assets.
fn app_asset_origin() -> &'static str {
    if cfg!(windows) {
        "http://tauri.localhost/"
    } else {
        "tauri://localhost/"
    }
}

/// A native error dialog with `message`, then quit.
fn fail(app: &AppHandle, message: String) {
    eprintln!("Routebound could not start: {message}");
    let handle = app.clone();
    app.dialog()
        .message(message)
        .title("Routebound could not start")
        .kind(MessageDialogKind::Error)
        .show(move |_| handle.exit(1));
}

/// Brings the running window to the front (a second launch).
fn focus(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main").or_else(|| app.get_webview_window("maintenance")) {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
    }
}
