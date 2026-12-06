// Routebound's Tauri shell. It starts the Node server as a sidecar (sidecar.rs), opens the window on the url the
// server reports, and keeps one copy of the app running. The web UI is the server's (web/), unchanged.

// No extra console window behind the app in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod guards;
mod lifecycle;
mod menu;
mod paths;
mod sidecar;
mod windows;

use sidecar::{AppState, Lifecycle, StartMode};
use tauri::webview::{Color, PermissionResponse};
use tauri::{AppHandle, Manager, RunEvent, Theme, Url, WebviewUrl, WebviewWindowBuilder, Wry};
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
        .manage(lifecycle::LifeState::default())
        .manage(windows::WindowState::default())
        .manage(menu::MenuState::default())
        // Webview permissions: every request is denied (camera, microphone, notifications, geolocation, MIDI, …). The
        // two the app uses (electron/guards.mjs APP_PERMISSIONS) are no permission requests in the system webviews:
        // fullscreen and writing to the clipboard work without one.
        .on_permission_request(|_, kind| {
            eprintln!("webview permission denied: {kind}");
            PermissionResponse::Deny
        })
        .on_window_event(windows::on_window_event)
        .on_menu_event(menu::on_event)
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
            commands::overview_open,
            commands::overview_close,
            commands::overview_state,
            commands::ui_scale,
            commands::set_unsaved,
            commands::set_playing,
            commands::quit_ready,
        ])
        .setup(|app| {
            menu::install(app.handle())?;
            sidecar::start(app.handle(), on_sidecar);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Routebound");
    app.run(|app, event| {
        if let RunEvent::Exit = event {
            lifecycle::release(app);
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
                .and_then(|u| windows::open_main(app, &url, u, data_dir.join("webview"), sls_script()).map_err(|e| e.to_string()));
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
                .and_then(|(u, d)| {
                    window_builder(app, "maintenance", WebviewUrl::External(u), d)
                        .inner_size(1280.0, 800.0)
                        .min_inner_size(960.0, 600.0)
                        .center()
                        .build()
                        .map_err(|e| e.to_string())
                });
            if let Err(e) = result {
                fail(app, format!("Routebound could not open its window: {e}"));
            }
        }
        Lifecycle::Failed(message) => fail(app, message),
        Lifecycle::Stopped => {
            if let Some(main) = app.get_webview_window("main") {
                let page = own_page();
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

/// A Routebound window, not built yet: the title, the dark theme and background, and its webview storage in
/// `data_directory` (ruling P1-4: `<data folder>/webview`). Windows that share one storage folder must also share
/// the browser arguments (WebView2 runs them in one browser process): every window gets the same.
pub fn window_builder<'a>(app: &'a AppHandle, label: &str, url: WebviewUrl, data_directory: std::path::PathBuf) -> WebviewWindowBuilder<'a, Wry, AppHandle> {
    let builder = WebviewWindowBuilder::new(app, label, url)
        .title("Routebound")
        // nativeTheme.themeSource = 'dark' in electron/main.mjs: a dark title bar and dark native controls
        .theme(Some(Theme::Dark))
        .background_color(Color(0x1b, 0x1a, 0x1f, 0xff))
        .data_directory(data_directory);
    #[cfg(windows)]
    let builder = builder.additional_browser_args(BROWSER_ARGS);
    builder
}

/// The shell's own engine-stopped page (an app asset): the one place window `main` may show besides the app.
pub fn own_page() -> String {
    format!("{}{ENGINE_STOPPED}", app_asset_origin())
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
