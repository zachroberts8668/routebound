// Routebound's Tauri shell. It starts the Node server as a sidecar (sidecar.rs), opens the window on the url the
// server reports, and keeps one copy of the app running. The web UI is the server's (web/), unchanged.

// No extra console window behind the app in release builds on Windows.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]

mod commands;
mod guards;
mod lifecycle;
#[cfg(target_os = "macos")]
mod mac;
mod maintenance;
mod menu;
mod paths;
mod server;
mod sidecar;
mod windows;

use std::sync::atomic::Ordering;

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
        .manage(maintenance::MaintenanceState::default())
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
            commands::data_folder,
            commands::data_folder_pick,
            commands::data_folder_apply,
            commands::data_folder_remove_old,
            commands::move_state,
            commands::move_action,
        ])
        .setup(|app| {
            menu::install(app.handle())?;
            // macOS: the Dock's Quit, logout and shutdown go through the quit gate too
            #[cfg(target_os = "macos")]
            mac::hook_should_terminate(app.handle().clone());
            sidecar::start(app.handle(), on_sidecar);
            Ok(())
        })
        .build(tauri::generate_context!())
        .expect("error while building Routebound");
    app.run(|app, event| match event {
        // an exit the quit flow didn't decide (the last window gone, an exit from elsewhere): through the gate instead,
        // as the window's close button and Quit – the unsaved-progress question and the game's last moment. Once
        // quitting is final, finish() exits or restarts and that goes through. (macOS: the Dock's Quit, logging out and
        // shutting down don't come here with tao 0.37 – they reach the gate through mac::hook_should_terminate.)
        RunEvent::ExitRequested { api, .. } => {
            if lifecycle::exit_needs_gate(lifecycle::finishing(app)) {
                api.prevent_exit();
                lifecycle::request_quit(app);
            }
        }
        RunEvent::Exit => {
            lifecycle::release(app);
            sidecar::stop(app);
        }
        _ => {}
    });
}

fn on_sidecar(app: &AppHandle, event: Lifecycle) {
    match event {
        Lifecycle::Ready { url, boot, mode: StartMode::Normal, data_dir } => {
            // the boot route sets the renderer cookie once, then redirects to /
            let result = data_dir
                .ok_or_else(|| "the engine reported no data folder".to_string())
                .and_then(|d| Url::parse(&format!("{url}/__boot?t={boot}")).map_err(|e| e.to_string()).map(|u| (u, d)))
                .and_then(|(u, d)| windows::open_main(app, &url, u, d.join("webview"), sls_script()).map_err(|e| e.to_string()));
            if let Err(e) = result {
                fail(app, format!("Routebound could not open its window: {e}"));
            }
        }
        // a data move is due: the data-move window (electron/maintenance.html over the sidecar's maintenance API)
        Lifecycle::Ready { url, boot, mode: StartMode::Move, .. } => maintenance::start_move(app, url, boot),
        // the data folder isn't there: the native question, as electron/maintenance.mjs
        Lifecycle::Ready { mode: StartMode::Missing, .. } => maintenance::start_missing(app),
        Lifecycle::Failed(message) => fail(app, message),
        Lifecycle::Stopped => {
            if let Some(main) = app.get_webview_window("main") {
                let page = own_page();
                if let Err(e) = Url::parse(&page).map_err(|e| e.to_string()).and_then(|u| main.navigate(u).map_err(|e| e.to_string())) {
                    eprintln!("could not show {ENGINE_STOPPED}: {e}");
                }
            } else {
                // the maintenance start (the data-move window, or the missing-folder question): said in a dialog
                maintenance::engine_stopped(app);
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

/// Release builds on Windows: WebView2's own browser keys (Ctrl+R / F5 reload, Alt+Left back, Ctrl+P print, Ctrl+F
/// find, …) and its default context menu (Refresh, Save as, Print, Inspect) are off, as in the packaged Electron app –
/// a reload or a step back would throw away the running game past the unsaved-progress question. The app's own
/// shortcuts still work: WebView2 raises AcceleratorKeyPressed for every accelerator key whether its browser keys are
/// on or not (menu.rs hook_webview_keys), and the page still gets its keys. Development builds keep both (devtools,
/// reload). Every Routebound window calls this once it is built.
pub fn lock_down_webview(window: &tauri::WebviewWindow) {
    #[cfg(windows)]
    {
        if tauri::is_dev() {
            return;
        }
        let result = window.with_webview(|webview| {
            use ::windows::core::Interface;
            use webview2_com::Microsoft::Web::WebView2::Win32::ICoreWebView2Settings3;
            let set = || -> ::windows::core::Result<()> {
                unsafe {
                    let settings: ICoreWebView2Settings3 = webview.controller().CoreWebView2()?.Settings()?.cast()?;
                    settings.SetAreBrowserAcceleratorKeysEnabled(false)?;
                    settings.SetAreDefaultContextMenusEnabled(false)?;
                }
                Ok(())
            };
            if let Err(e) = set() {
                eprintln!("could not turn off the webview's browser keys and context menu: {e}");
            }
        });
        if let Err(e) = result {
            eprintln!("could not turn off the webview's browser keys and context menu: {e}");
        }
    }
    #[cfg(not(windows))]
    let _ = window;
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
        .show(move |_| lifecycle::exit_now(&handle, 1));
}

/// Brings the running window to the front (a second launch). While Routebound is still starting there is none yet:
/// the request is kept, and the first window brings itself forward once it is built (focus_when_ready).
fn focus(app: &AppHandle) {
    let window = || app.get_webview_window("main").or_else(|| app.get_webview_window(maintenance::LABEL));
    if let Some(w) = window() {
        bring_forward(&w);
        return;
    }
    let state = app.state::<AppState>();
    state.focus_when_ready.store(true, Ordering::SeqCst);
    // (a window built between the look above and the flag would not see it: look once more)
    if let Some(w) = window() {
        if state.focus_when_ready.swap(false, Ordering::SeqCst) {
            bring_forward(&w);
        }
    }
}

/// A window just built: to the front if a second launch asked for that while there was no window (focus).
pub fn focus_when_ready(app: &AppHandle, window: &tauri::WebviewWindow) {
    if app.state::<AppState>().focus_when_ready.swap(false, Ordering::SeqCst) {
        bring_forward(window);
    }
}

fn bring_forward(w: &tauri::WebviewWindow) {
    let _ = w.unminimize();
    let _ = w.show();
    let _ = w.set_focus();
}
