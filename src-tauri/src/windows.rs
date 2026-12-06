// The app window's and the run overview window's behaviours (electron/main.mjs): where they may navigate, the
// overview window and its saved place, the interface size (the webview's zoom) and fullscreen.

use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde_json::{json, Value};
use tauri::webview::{NewWindowResponse, PageLoadEvent, PageLoadPayload};
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl, WebviewWindow, WindowEvent};

use crate::commands;
use crate::lifecycle;
use crate::sidecar::AppState;

/// The one page the run overview window shows (electron/guards.mjs OVERVIEW_PATH).
pub const OVERVIEW_PATH: &str = "/overview.html";
/// The overview window's usual size and the smallest it can be made (electron/guards.mjs OVERVIEW_SIZE).
pub const OVERVIEW_SIZE: Size = Size { width: 400, height: 760, min_width: 320, min_height: 360 };
/// The interface sizes Settings offers (shared/uiscale.mjs UI_SCALES).
pub const UI_SCALES: [f64; 7] = [0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 1.75];
/// The smallest room the interface is laid out for (shared/uiscale.mjs MIN_VIEW).
const MIN_VIEW: (f64, f64) = (980.0, 640.0);

pub struct Size {
    pub width: i64,
    pub height: i64,
    pub min_width: i64,
    pub min_height: i64,
}

/// A rectangle in screen points (logical pixels): a screen's work area or a window's bounds.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Rect {
    pub x: i64,
    pub y: i64,
    pub width: i64,
    pub height: i64,
}

/// Where the overview window opens: a position (None: the system places it) and a size.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Placement {
    pub position: Option<(i64, i64)>,
    pub width: i64,
    pub height: i64,
}

/// A rectangle from JSON ({ x, y, width, height }: finite numbers, rounded; width and height above 0), as guards.mjs rectOf.
pub fn rect_of(v: Option<&Value>) -> Option<Rect> {
    let o = v?.as_object()?;
    // JavaScript's Math.round (halves go up), only for finite numbers
    let int = |k: &str| o.get(k).and_then(Value::as_f64).filter(|f| f.is_finite()).map(|f| (f + 0.5).floor() as i64);
    let (x, y, width, height) = (int("x")?, int("y")?, int("width")?, int("height")?);
    (width > 0 && height > 0).then_some(Rect { x, y, width, height })
}

fn overlap(a0: i64, a1: i64, b0: i64, b1: i64) -> i64 {
    a1.min(b1) - a0.max(b0)
}

/// electron/guards.mjs overviewPlacement: the saved place while its title strip is still on a connected screen
/// (smaller if that screen is smaller now), else beside the app window on its screen, else at that screen's right
/// edge; without any screen information only the size.
pub fn overview_placement(saved: Option<&Value>, displays: &[Rect], main: Option<Rect>) -> Placement {
    let areas: Vec<Rect> = displays.iter().copied().filter(|a| a.width > 0 && a.height > 0).collect();
    let Size { width: w, height: h, min_width, min_height } = OVERVIEW_SIZE;
    if let Some(s) = rect_of(saved).filter(|s| s.width >= min_width && s.height >= min_height && s.width <= 16384 && s.height <= 16384) {
        // enough of its title strip on a screen to grab and drag it
        let on = areas.iter().find(|a| overlap(s.x, s.x + s.width, a.x, a.x + a.width) >= 80 && overlap(s.y, s.y + 32, a.y, a.y + a.height) >= 24);
        if let Some(on) = on {
            return Placement { position: Some((s.x, s.y)), width: s.width.min(on.width), height: s.height.min(on.height) };
        }
    }
    // the screen the app window's centre is on, else the first one
    let a = main
        .and_then(|m| {
            let (cx, cy) = (m.x as f64 + m.width as f64 / 2.0, m.y as f64 + m.height as f64 / 2.0);
            areas.iter().copied().find(|d| cx >= d.x as f64 && cx < (d.x + d.width) as f64 && cy >= d.y as f64 && cy < (d.y + d.height) as f64)
        })
        .or_else(|| areas.first().copied());
    let Some(a) = a else { return Placement { position: None, width: w, height: h } };
    let width = w.min(a.width);
    let height = main.map_or(h, |m| m.height).max(480).min(h).min(a.height);
    let gap = 8;
    let x = match main {
        Some(m) if m.x + m.width + gap + width <= a.x + a.width => m.x + m.width + gap,
        _ => a.x + a.width - width,
    };
    let y = match main {
        Some(m) => m.y.max(a.y).min(a.y + a.height - height),
        None => a.y + ((a.height - height) as f64 / 2.0 + 0.5).floor() as i64,
    };
    Placement { position: Some((x, y)), width, height }
}

/// shared/uiscale.mjs validUiScale: one of UI_SCALES (a number or a numeric string), anything else 1.
pub fn valid_ui_scale(v: Option<&Value>) -> f64 {
    // JavaScript's Number(v) for the values that can be a size: numbers and numeric strings
    let n = match v {
        Some(Value::Number(n)) => n.as_f64(),
        Some(Value::String(s)) => s.trim().parse::<f64>().ok(),
        _ => None,
    };
    n.filter(|n| UI_SCALES.contains(n)).unwrap_or(1.0)
}

/// shared/uiscale.mjs fitUiScale: the chosen size, or the biggest smaller one above 100 % that still leaves MIN_VIEW in
/// a window whose content is `win` (logical pixels). Unknown window size: the chosen one.
pub fn fit_ui_scale(chosen: f64, win: Option<(f64, f64)>) -> f64 {
    let c = if UI_SCALES.contains(&chosen) { chosen } else { 1.0 };
    let Some((w, h)) = win.filter(|(w, h)| *w > 0.0 && *h > 0.0) else { return c };
    if c <= 1.0 {
        return c;
    }
    let fits = |s: f64| w / s >= MIN_VIEW.0 - 0.5 && h / s >= MIN_VIEW.1 - 0.5;
    UI_SCALES.iter().copied().rev().filter(|s| *s <= c && *s > 1.0).find(|s| fits(*s)).unwrap_or(1.0)
}

/// The origin of a URL ("http://127.0.0.1:47390"), or None for a URL without a real origin.
fn origin_of(url: &str) -> Option<String> {
    let o = parse(url)?.origin();
    o.is_tuple().then(|| o.ascii_serialization())
}

/// Same scheme, host and port (electron/guards.mjs sameOrigin) – not a prefix test.
pub fn same_origin(url: &str, app_url: &str) -> bool {
    matches!((origin_of(url), origin_of(app_url)), (Some(a), Some(b)) if a == b)
}

/// What to do with a navigation of the app window.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Nav {
    /// Go there.
    Allow,
    /// Stay; an https link opens in the system browser (guards::safe_external_url decides).
    External,
}

/// The app window stays on the sidecar's exact origin (electron/main.mjs will-navigate / will-redirect), or the shell's
/// own engine-stopped page (`own_page`); anything else is refused and handed to the system browser.
pub fn main_navigation(url: &str, server_url: &str, own_page: &str) -> Nav {
    // scheme, host, port and path compared one by one: `tauri://localhost/…` (macOS / Linux) has an opaque origin,
    // which never equals itself
    let own = matches!((parse(url), parse(own_page)), (Some(a), Some(b))
        if a.scheme() == b.scheme() && a.host_str().is_some() && a.host_str() == b.host_str() && a.port() == b.port() && a.path() == b.path());
    if same_origin(url, server_url) || own {
        Nav::Allow
    } else {
        Nav::External
    }
}

/// The overview window only ever shows its one page on the app origin (electron/guards.mjs overviewNavigationAllowed).
pub fn overview_navigation_allowed(url: &str, server_url: &str) -> bool {
    same_origin(url, server_url) && parse(url).is_some_and(|u| u.path() == OVERVIEW_PATH)
}

/// The graphics backends Settings offers on this platform (shared/gpu.mjs GPU_BACKENDS) – `backend` if it is one,
/// else "auto" (shared/gpu.mjs validBackend).
pub fn valid_backend(backend: Option<&Value>, platform: &str) -> &'static str {
    let offered: &[&'static str] = match platform {
        "win32" => &["auto", "d3d11", "vulkan", "gl"],
        "linux" => &["auto", "gl", "vulkan"],
        _ => &["auto"],
    };
    let b = backend.and_then(Value::as_str).unwrap_or("auto");
    offered.iter().copied().find(|o| *o == b).unwrap_or("auto")
}

/// Url::parse for the guards (a URL that doesn't parse is no origin).
fn parse(url: &str) -> Option<Url> {
    Url::parse(url).ok()
}

// ---- the windows ------------------------------------------------------------------------------------------------------

/// The windows' state, managed by Tauri.
pub struct WindowState {
    /// The sidecar's origin window `main` opened on: the only one it may show (with the engine-stopped page).
    server_url: Mutex<Option<String>>,
    ui: Mutex<Ui>,
    /// Bumped by every resize: only the last one's timer tells the page (the size settles first).
    ui_timer: AtomicU64,
    /// The fullscreen state the page was told last.
    fullscreen: Mutex<Option<bool>>,
    /// Bumped by every move / resize of the overview window: only the last one's timer saves its place.
    overview_timer: AtomicU64,
}

/// The interface size (electron/main.mjs `ui`): `chosen` is config.json's uiScale, `applied` what the window shows,
/// `sent` what the page heard last.
struct Ui {
    chosen: f64,
    applied: f64,
    sent: String,
}

impl Default for WindowState {
    fn default() -> Self {
        WindowState {
            server_url: Mutex::new(None),
            ui: Mutex::new(Ui { chosen: 1.0, applied: 1.0, sent: String::new() }),
            ui_timer: AtomicU64::new(0),
            fullscreen: Mutex::new(None),
            overview_timer: AtomicU64::new(0),
        }
    }
}

/// How long the window's size has to settle before the page hears the interface size (electron/main.mjs: 200 ms).
const UI_SETTLE: Duration = Duration::from_millis(200);
/// How long the overview window has to stay put before its place is saved (electron/main.mjs: 800 ms).
const OVERVIEW_SETTLE: Duration = Duration::from_millis(800);

/// Sends a sls.on() event to window `main` only (electron/main.mjs `send`: win.webContents.send).
pub fn send<S: serde::Serialize + Clone>(app: &AppHandle, channel: &str, payload: S) {
    if let Err(e) = app.emit_to("main", channel, payload) {
        eprintln!("could not send {channel}: {e}");
    }
}

/// Opens window `main` on the sidecar's boot url. It stays on `server_url`'s origin: any other address is refused
/// and, if it is an https link, opened in the system browser; it never opens a second window (electron/main.mjs
/// setWindowOpenHandler / will-navigate / will-redirect).
pub fn open_main(app: &AppHandle, server_url: &str, boot: Url, data_dir: PathBuf, sls_script: String) -> tauri::Result<WebviewWindow> {
    let state = app.state::<WindowState>();
    *state.server_url.lock().unwrap() = Some(server_url.to_string());
    state.ui.lock().unwrap().chosen = valid_ui_scale(read_config(app).get("uiScale"));
    let (server, own, nav_app, open_app) = (server_url.to_string(), crate::own_page(), app.clone(), app.clone());
    let main = crate::window_builder(app, "main", WebviewUrl::External(boot), data_dir)
        .inner_size(1280.0, 800.0)
        .min_inner_size(960.0, 600.0)
        .center()
        .initialization_script(sls_script)
        .on_navigation(move |url| match main_navigation(url.as_str(), &server, &own) {
            Nav::Allow => true,
            Nav::External => {
                eprintln!("navigation refused: {}", truncate(url.as_str()));
                commands::open_safe(&nav_app, url.as_str());
                false
            }
        })
        .on_new_window(move |url, _| {
            commands::open_safe(&open_app, url.as_str());
            NewWindowResponse::Deny
        })
        .on_page_load(on_main_page_load)
        .build()?;
    // Windows / Linux: no visible menu bar, as electron/main.mjs (Windows: titleBarOverlay, Linux: autoHideMenuBar) –
    // its keyboard shortcuts still work
    #[cfg(not(target_os = "macos"))]
    if let Err(e) = main.hide_menu() {
        eprintln!("could not hide the menu bar: {e}");
    }
    crate::lock_down_webview(&main);
    #[cfg(windows)]
    crate::menu::hook_webview_keys(&main);
    apply_ui_scale(app);
    Ok(main)
}

/// A URL for the log, cut short.
fn truncate(url: &str) -> String {
    lifecycle::js_slice(url, 200)
}

fn on_main_page_load(main: WebviewWindow, payload: PageLoadPayload<'_>) {
    let app = main.app_handle();
    match payload.event() {
        // a new page (a reload, the engine-stopped page): it reports its game again; the overview it fed is gone
        PageLoadEvent::Started => {
            lifecycle::page_changed(app);
            overview_close(app);
        }
        PageLoadEvent::Finished => {
            // (the zoom again, as electron/main.mjs on did-finish-load; and the page hears the fullscreen state)
            let z = app.state::<WindowState>().ui.lock().unwrap().applied;
            let _ = main.set_zoom(z);
            send_fullscreen(app, true);
        }
    }
}

/// Window events (tauri::Builder::on_window_event).
pub fn on_window_event(window: &tauri::Window, event: &WindowEvent) {
    let app = window.app_handle();
    match (window.label(), event) {
        // closing the app window (the close button, Alt+F4, ⌘W) goes through the quit gate (lifecycle.rs)
        ("main", WindowEvent::CloseRequested { api, .. }) => {
            if !lifecycle::finishing(app) {
                api.prevent_close();
                lifecycle::request_quit(app);
            }
        }
        ("main", WindowEvent::Resized(_) | WindowEvent::Moved(_) | WindowEvent::ScaleFactorChanged { .. }) => {
            apply_ui_scale(app);
            send_fullscreen(app, false);
        }
        // (the overview lives only beside the app window)
        ("main", WindowEvent::Destroyed) => overview_close(app),
        ("overview", WindowEvent::Moved(_) | WindowEvent::Resized(_)) => {
            let gen = app.state::<WindowState>().overview_timer.fetch_add(1, Ordering::SeqCst) + 1;
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(OVERVIEW_SETTLE).await;
                if app.state::<WindowState>().overview_timer.load(Ordering::SeqCst) == gen {
                    save_overview_bounds(&app);
                }
            });
        }
        ("overview", WindowEvent::CloseRequested { .. }) => {
            app.state::<WindowState>().overview_timer.fetch_add(1, Ordering::SeqCst);
            save_overview_bounds(app);
        }
        ("overview", WindowEvent::Destroyed) => send(app, "overview", false),
        // closing the data-move window while it copies asks first (electron/maintenance.mjs win.on('close'))
        (crate::maintenance::LABEL, WindowEvent::CloseRequested { api, .. }) => {
            if !lifecycle::finishing(app) && crate::maintenance::active(app) {
                api.prevent_close();
                crate::maintenance::ask_and_stop(app);
            }
        }
        _ => {}
    }
}

// ---- fullscreen -------------------------------------------------------------------------------------------------------

/// Tells the page whether window `main` is fullscreen – when that changed, or always with `force` (a new page).
fn send_fullscreen(app: &AppHandle, force: bool) {
    let Some(fs) = app.get_webview_window("main").and_then(|m| m.is_fullscreen().ok()) else { return };
    let state = app.state::<WindowState>();
    let mut last = state.fullscreen.lock().unwrap();
    if force || *last != Some(fs) {
        *last = Some(fs);
        drop(last);
        send(app, "fullscreen", fs);
    }
}

/// The menu's Fullscreen item (F11, ⌃⌘F).
pub fn toggle_fullscreen(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        let on = main.is_fullscreen().unwrap_or(false);
        if let Err(e) = main.set_fullscreen(!on) {
            eprintln!("fullscreen failed: {e}");
        }
        send_fullscreen(app, false);
    }
}

// ---- the interface size -----------------------------------------------------------------------------------------------

/// A window's content size in screen points.
fn content_size(w: &WebviewWindow) -> Option<(f64, f64)> {
    let size = w.inner_size().ok()?;
    let f = w.scale_factor().ok()?;
    Some((size.width as f64 / f, size.height as f64 / f))
}

/// sls.uiScale(v?): `v` the size to show from now on (the page saved it in config.json), none: just ask. Answers what
/// the window shows and the screen it is on (electron/main.mjs handle('ui-scale')).
pub fn ui_scale(app: &AppHandle, v: Option<Value>) -> Value {
    if let Some(v) = v {
        app.state::<WindowState>().ui.lock().unwrap().chosen = valid_ui_scale(Some(&v));
    }
    apply_ui_scale(app);
    ui_state(app)
}

/// electron/main.mjs applyUiScale: the zoom that fits (fitUiScale) on both windows; the page hears it once the size settles.
fn apply_ui_scale(app: &AppHandle) {
    let Some(main) = app.get_webview_window("main") else { return };
    let state = app.state::<WindowState>();
    // (no lock across a window call: from a command's thread that call waits for the main thread, which may be
    // waiting for this lock in a resize event)
    let win = content_size(&main);
    let changed = {
        let mut ui = state.ui.lock().unwrap();
        let z = fit_ui_scale(ui.chosen, win);
        let changed = z != ui.applied;
        ui.applied = z;
        changed.then_some(z)
    };
    if let Some(z) = changed {
        for w in [Some(main), app.get_webview_window("overview")].into_iter().flatten() {
            if let Err(e) = w.set_zoom(z) {
                eprintln!("zoom failed: {e}");
            }
        }
    }
    let gen = state.ui_timer.fetch_add(1, Ordering::SeqCst) + 1;
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(UI_SETTLE).await;
        let state = app.state::<WindowState>();
        if state.ui_timer.load(Ordering::SeqCst) != gen {
            return;
        }
        let st = ui_state(&app);
        let key = st.to_string();
        {
            let mut ui = state.ui.lock().unwrap();
            if ui.sent == key {
                return;
            }
            ui.sent = key;
        }
        send(&app, "ui-scale", st);
    });
}

/// { chosen, applied, fit, display: { w, h, scale } | null, win: { w, h } } (electron/main.mjs uiState).
fn ui_state(app: &AppHandle) -> Value {
    let main = app.get_webview_window("main");
    let (w, h) = main.as_ref().and_then(content_size).map_or((0.0, 0.0), |(w, h)| (w.round(), h.round()));
    let display = main.as_ref().and_then(|m| m.current_monitor().ok().flatten()).map(|d| {
        let f = d.scale_factor();
        json!({ "w": (d.size().width as f64 / f).round(), "h": (d.size().height as f64 / f).round(), "scale": f })
    });
    let ui = app.state::<WindowState>();
    let ui = ui.ui.lock().unwrap();
    json!({ "chosen": ui.chosen, "applied": ui.applied, "fit": fit_ui_scale(1.75, Some((w, h))), "display": display, "win": { "w": w, "h": h } })
}

// ---- the run overview window ------------------------------------------------------------------------------------------
// The dock's "Open in a window" (electron/main.mjs openOverview): web/overview.html in a window of its own, opened on
// the app window's request. It gets no commands (no capability names it) and stays on its one page; its live data comes
// from the app window over a BroadcastChannel – same origin, same webview storage. Its place is kept in config.json
// (overviewBounds) and used again only while it is still on a connected screen.

/// window.sls of the overview window (bridge/overview.js), with this build's OS filled in.
fn overview_script() -> String {
    include_str!("../bridge/overview.js").replace("__ROUTEBOUND_OS__", std::env::consts::OS)
}

/// A window's bounds in screen points (outer position, content size – what the builder takes back).
fn bounds(w: &WebviewWindow) -> Option<Rect> {
    let f = w.scale_factor().ok()?;
    let p = w.outer_position().ok()?.to_logical::<f64>(f);
    let s = w.inner_size().ok()?.to_logical::<f64>(f);
    Some(Rect { x: p.x.round() as i64, y: p.y.round() as i64, width: s.width.round() as i64, height: s.height.round() as i64 })
}

/// sls.overview.open(): opens the overview window, or brings it forward. False while there is no app.
pub fn overview_open(app: &AppHandle) -> bool {
    let server = app.state::<WindowState>().server_url.lock().unwrap().clone();
    let data_dir = app.state::<AppState>().data_dir.lock().unwrap().clone();
    let running = app.state::<AppState>().server_url.lock().unwrap().is_some();
    let (Some(main), Some(server), Some(data_dir), true) = (app.get_webview_window("main"), server, data_dir, running) else { return false };
    if let Some(o) = app.get_webview_window("overview") {
        // to the front without taking the keyboard from the game (electron: showInactive + moveTop)
        let _ = o.unminimize();
        let _ = o.show();
        let _ = o.set_always_on_top(true);
        let _ = o.set_always_on_top(false);
        return true;
    }
    let displays: Vec<Rect> = main
        .available_monitors()
        .unwrap_or_default()
        .iter()
        .map(|m| {
            let (f, a) = (m.scale_factor(), m.work_area());
            let p = a.position.to_logical::<f64>(f);
            let s = a.size.to_logical::<f64>(f);
            Rect { x: p.x.round() as i64, y: p.y.round() as i64, width: s.width.round() as i64, height: s.height.round() as i64 }
        })
        .collect();
    let place = overview_placement(read_config(app).get("overviewBounds"), &displays, bounds(&main));
    let Ok(url) = Url::parse(&format!("{server}{OVERVIEW_PATH}")) else { return false };
    let shown = app.clone();
    let mut builder = crate::window_builder(app, "overview", WebviewUrl::External(url), data_dir.join("webview"))
        .inner_size(place.width as f64, place.height as f64)
        .min_inner_size(OVERVIEW_SIZE.min_width as f64, OVERVIEW_SIZE.min_height as f64)
        // next to the game without taking the keyboard from it
        .focused(false)
        .initialization_script(overview_script())
        .on_navigation(move |url| overview_navigation_allowed(url.as_str(), &server))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_page_load(move |_, payload| {
            if payload.event() == PageLoadEvent::Finished {
                send(&shown, "overview", true);
            }
        });
    if let Some((x, y)) = place.position {
        builder = builder.position(x as f64, y as f64);
    }
    match builder.build() {
        Ok(o) => {
            crate::lock_down_webview(&o);
            // (Windows / Linux: the app menu's shortcuts belong to the app window)
            #[cfg(not(target_os = "macos"))]
            let _ = o.remove_menu();
            let z = app.state::<WindowState>().ui.lock().unwrap().applied;
            let _ = o.set_zoom(z);
            true
        }
        Err(e) => {
            eprintln!("could not open the overview window: {e}");
            false
        }
    }
}

/// sls.overview.close().
pub fn overview_close(app: &AppHandle) {
    if let Some(o) = app.get_webview_window("overview") {
        let _ = o.close();
    }
}

/// sls.overview.state(): is it open?
pub fn overview_state(app: &AppHandle) -> bool {
    app.get_webview_window("overview").is_some()
}

/// Keeps the overview window's place in config.json (not while it is maximized, minimized or fullscreen – electron
/// saves the normal bounds).
pub fn save_overview_bounds(app: &AppHandle) {
    let Some(o) = app.get_webview_window("overview") else { return };
    if o.is_maximized().unwrap_or(false) || o.is_minimized().unwrap_or(false) || o.is_fullscreen().unwrap_or(false) {
        return;
    }
    if let Some(b) = bounds(&o) {
        patch_config(app, "overviewBounds", json!({ "x": b.x, "y": b.y, "width": b.width, "height": b.height }));
    }
}

// ---- config.json ------------------------------------------------------------------------------------------------------
// The file the sidecar reads and writes (server/app.mjs loadConfig / saveConfig, which read it afresh every time):
// read here for the interface size, the graphics backend and the overview's place, and patched for that place, as
// electron/main.mjs readConfig / patchConfig do.

fn config_path(app: &AppHandle) -> Option<PathBuf> {
    let dir = app.state::<AppState>().data_dir.lock().unwrap().clone()?;
    (!dir.as_os_str().is_empty()).then(|| dir.join("config.json"))
}

/// config.json as an object ({} when missing or unreadable).
pub fn read_config(app: &AppHandle) -> serde_json::Map<String, Value> {
    config_path(app)
        .and_then(|p| std::fs::read_to_string(p).ok())
        .and_then(|s| serde_json::from_str::<Value>(&s).ok())
        .and_then(|v| match v {
            Value::Object(m) => Some(m),
            _ => None,
        })
        .unwrap_or_default()
}

/// Sets one key of config.json (written to a temporary file first, then renamed over it).
fn patch_config(app: &AppHandle, key: &str, value: Value) {
    let Some(path) = config_path(app) else { return };
    if let Err(e) = patch_config_file(&path, key, value) {
        eprintln!("config.json not patched: {e}");
    }
}

/// Sets `key` in the config file at `path`, keeping every other key. Writes only when the file is missing (a new
/// file with just that key) or holds a JSON object: any other read error (a sharing violation while the sidecar
/// renames its own write over it, an antivirus lock, …), unparsable text or a non-object leaves the file alone – a
/// failed read must never wipe the owner's config.
fn patch_config_file(path: &std::path::Path, key: &str, value: Value) -> Result<(), String> {
    let mut config = match std::fs::read_to_string(path) {
        Ok(text) => match serde_json::from_str::<Value>(&text) {
            Ok(Value::Object(m)) => m,
            Ok(_) => return Err("it holds no JSON object; left as it is".into()),
            Err(e) => return Err(format!("it could not be parsed ({e}); left as it is")),
        },
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => serde_json::Map::new(),
        Err(e) => return Err(format!("it could not be read ({e}); left as it is")),
    };
    config.insert(key.to_string(), value);
    let tmp = path.with_extension(format!("json.{}.tmp", std::process::id()));
    let result = serde_json::to_string_pretty(&Value::Object(config))
        .map_err(std::io::Error::other)
        .and_then(|text| std::fs::write(&tmp, text))
        .and_then(|_| std::fs::rename(&tmp, path));
    if let Err(e) = result {
        let _ = std::fs::remove_file(&tmp);
        return Err(format!("writing it failed: {e}"));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    const APP: &str = "http://127.0.0.1:47390";

    fn r(x: i64, y: i64, width: i64, height: i64) -> Rect {
        Rect { x, y, width, height }
    }
    fn at(x: i64, y: i64, width: i64, height: i64) -> Placement {
        Placement { position: Some((x, y)), width, height }
    }

    // test/guards.test.mjs › 'the overview window opens where it was – while that is still on a screen'
    #[test]
    fn overview_bounds_restored_only_on_connected_screen() {
        let left = r(0, 25, 1512, 920);
        let right = r(1512, 0, 1920, 1080);
        let main = Some(r(100, 60, 1360, 880));
        let saved = json!({ "x": 1600, "y": 40, "width": 420, "height": 900 });
        // on the second screen, as saved
        assert_eq!(overview_placement(Some(&saved), &[left, right], main), at(1600, 40, 420, 900));
        // that screen unplugged: back to the default next to the app window, on the screen that is left
        let d = overview_placement(Some(&saved), &[left], main);
        let (x, y) = d.position.expect("a position");
        assert!(x >= left.x && x + d.width <= left.x + left.width && y >= left.y && y + d.height <= left.y + left.height, "{d:?}");
        // only a sliver left on a screen (its title strip can't be grabbed): default
        assert_ne!(overview_placement(Some(&json!({ "x": 1480, "y": 40, "width": 420, "height": 900 })), &[left], main), at(1480, 40, 420, 900));
        assert_ne!(overview_placement(Some(&json!({ "x": 200, "y": 930, "width": 420, "height": 600 })), &[left], main), at(200, 930, 420, 600));
        // a screen smaller now: the saved place, no bigger than the screen
        assert_eq!(overview_placement(Some(&json!({ "x": 10, "y": 30, "width": 900, "height": 2000 })), &[left], main), at(10, 30, 900, 920));
        // nonsense in the config: default
        for bad in [
            json!(null),
            json!("x"),
            json!({ "x": "a", "y": 0, "width": 400, "height": 700 }),
            json!({ "x": 0, "y": 0, "width": 10, "height": 10 }),
            json!({ "x": 0, "y": 0, "width": 1e9, "height": 700 }),
        ] {
            let p = overview_placement(Some(&bad), &[right], Some(r(1600, 100, 1000, 800)));
            let (x, _) = p.position.expect("a position");
            assert!(x >= right.x && x + p.width <= right.x + right.width, "{bad} → {p:?}");
        }
    }

    // test/guards.test.mjs › 'the overview window's default place: beside the app window, else at its screen's right edge'
    #[test]
    fn overview_default_place() {
        let screen = r(0, 0, 2560, 1440);
        assert_eq!(overview_placement(None, &[screen], Some(r(100, 80, 1360, 880))), at(1468, 80, 400, 760));
        // no room beside it: over the app window, at the right edge
        let small = r(0, 25, 1440, 875);
        let over = overview_placement(None, &[small], Some(r(40, 25, 1360, 850)));
        let (x, y) = over.position.unwrap();
        assert_eq!(x + over.width, small.x + small.width);
        assert!(y >= small.y && y + over.height <= small.y + small.height);
        // the screen the app window is on (a second one to the left, negative coordinates)
        let other = r(-1920, 0, 1920, 1080);
        let p = overview_placement(None, &[screen, other], Some(r(-1800, 100, 1000, 700)));
        let (x, _) = p.position.unwrap();
        assert!(x >= other.x && x + p.width <= other.x + other.width, "{p:?}");
        // a tiny screen (Steam Deck): never larger than it
        let deck = overview_placement(None, &[r(0, 0, 1280, 800)], Some(r(0, 0, 1280, 800)));
        assert!(deck.height <= 800 && deck.position.unwrap().0 + deck.width <= 1280);
        // no display information: only the size
        assert_eq!(overview_placement(None, &[], None), Placement { position: None, width: 400, height: 760 });
    }

    // test/uiscale.test.mjs › fitUiScale
    #[test]
    fn ui_scale_fits_like_shared_uiscale() {
        for v in UI_SCALES {
            assert_eq!(fit_ui_scale(v, Some((3840.0, 2160.0))), v);
            assert_eq!(fit_ui_scale(v, Some((2560.0, 1440.0))), v);
        }
        assert_eq!(fit_ui_scale(1.75, Some((1920.0, 1050.0))), 1.5, "a 1080p screen");
        assert_eq!(fit_ui_scale(1.75, Some((1280.0, 800.0))), 1.25, "Steam Deck");
        assert_eq!(fit_ui_scale(1.5, Some((1000.0, 700.0))), 1.0, "the smallest window");
        assert_eq!(fit_ui_scale(1.1, Some((1078.0, 704.0))), 1.1, "exactly the room it needs");
        assert_eq!(fit_ui_scale(0.8, Some((500.0, 400.0))), 0.8);
        assert_eq!(fit_ui_scale(1.75, None), 1.75);
        assert_eq!(fit_ui_scale(1.75, Some((0.0, 0.0))), 1.75);
        for w in [980.0, 1100.0, 1280.0, 1440.0, 1600.0, 1920.0, 2560.0] {
            for h in [640.0, 800.0, 900.0, 1080.0, 1440.0] {
                for v in UI_SCALES {
                    let f = fit_ui_scale(v, Some((w, h)));
                    assert!(f <= v);
                    if f > 1.0 {
                        assert!(w / f >= MIN_VIEW.0 - 0.5 && h / f >= MIN_VIEW.1 - 0.5, "{w}×{h} {v} → {f}");
                    }
                }
            }
        }
        assert_eq!(valid_ui_scale(Some(&json!(1.25))), 1.25);
        assert_eq!(valid_ui_scale(Some(&json!("1.5"))), 1.5);
        for bad in [json!(1.3), json!("x"), json!(null), json!(true), json!(0)] {
            assert_eq!(valid_ui_scale(Some(&bad)), 1.0, "{bad}");
        }
        assert_eq!(valid_ui_scale(None), 1.0);
    }

    // test/guards.test.mjs › 'sameOrigin compares origins, not prefixes' (with the sidecar's 127.0.0.1 origin)
    #[test]
    fn same_origin_compares_origins_not_prefixes() {
        assert!(same_origin("http://127.0.0.1:47390/", APP));
        assert!(same_origin("http://127.0.0.1:47390/player.html?x=1#y", APP));
        for bad in [
            "http://127.0.0.1:47390@evil.com/",
            "http://127.0.0.1:473901/",
            "http://127.0.0.1:47390.evil.com/",
            "https://127.0.0.1:47390/",
            "http://localhost:47390/",
            "http://127.0.0.1:47391/",
            "file:///etc/passwd",
            "javascript:alert(1)",
            "data:text/html,hi",
            "about:blank",
            "",
            "not a url",
        ] {
            assert!(!same_origin(bad, APP), "{bad}");
        }
        assert!(!same_origin(APP, ""));
    }

    #[test]
    fn main_window_is_pinned_to_the_sidecar_origin() {
        let own = "http://tauri.localhost/engine-stopped.html";
        assert_eq!(main_navigation("http://127.0.0.1:47390/__boot?t=abc", APP, own), Nav::Allow);
        assert_eq!(main_navigation("http://127.0.0.1:47390/#/settings", APP, own), Nav::Allow);
        assert_eq!(main_navigation(own, APP, own), Nav::Allow);
        // macOS / Linux: the app assets' own scheme (an opaque origin for the url crate)
        let mac = "tauri://localhost/engine-stopped.html";
        assert_eq!(main_navigation(mac, APP, mac), Nav::Allow);
        for other in ["tauri://localhost/other.html", "tauri://evil/engine-stopped.html", "http://tauri.localhost/engine-stopped.html"] {
            assert_eq!(main_navigation(other, APP, mac), Nav::External, "{other}");
        }
        for other in [
            "http://127.0.0.1:47391/",
            "http://127.0.0.1:8080/evil",
            "http://localhost:47390/",
            "https://github.com/x",
            "http://tauri.localhost/other.html",
            "file:///C:/x.html",
            "about:blank",
        ] {
            assert_eq!(main_navigation(other, APP, own), Nav::External, "{other}");
        }
    }

    // test/guards.test.mjs › overviewNavigationAllowed
    #[test]
    fn overview_stays_on_its_page() {
        assert!(overview_navigation_allowed("http://127.0.0.1:47390/overview.html", APP));
        assert!(overview_navigation_allowed("http://127.0.0.1:47390/overview.html?x=1#y", APP));
        for bad in [
            "http://127.0.0.1:47390/",
            "http://127.0.0.1:47390/player.html",
            "http://127.0.0.1:47391/overview.html",
            "https://example.com/overview.html",
            "about:blank",
            "",
        ] {
            assert!(!overview_navigation_allowed(bad, APP), "{bad}");
        }
        assert!(!overview_navigation_allowed("http://127.0.0.1:47390/overview.html", ""));
    }

    #[test]
    fn gpu_backend_is_one_this_platform_offers() {
        assert_eq!(valid_backend(Some(&json!("vulkan")), "win32"), "vulkan");
        assert_eq!(valid_backend(Some(&json!("d3d11")), "win32"), "d3d11");
        assert_eq!(valid_backend(Some(&json!("d3d11")), "linux"), "auto");
        assert_eq!(valid_backend(Some(&json!("gl")), "linux"), "gl");
        assert_eq!(valid_backend(Some(&json!("vulkan")), "darwin"), "auto");
        assert_eq!(valid_backend(Some(&json!(3)), "win32"), "auto");
        assert_eq!(valid_backend(None, "win32"), "auto");
    }

    /// A fresh scratch folder for one config test.
    fn scratch(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("routebound-config-test-{name}-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    #[test]
    fn patch_config_keeps_the_other_keys_or_starts_a_missing_file() {
        let dir = scratch("ok");
        let path = dir.join("config.json");
        // missing: a new file with just that key
        patch_config_file(&path, "overviewBounds", json!({ "x": 1 })).unwrap();
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v, json!({ "overviewBounds": { "x": 1 } }));
        // an object: the key set, everything else kept
        std::fs::write(&path, r#"{"lang":"de","uiScale":1.25,"overviewBounds":{"x":0}}"#).unwrap();
        patch_config_file(&path, "overviewBounds", json!({ "x": 2 })).unwrap();
        let v: Value = serde_json::from_str(&std::fs::read_to_string(&path).unwrap()).unwrap();
        assert_eq!(v, json!({ "lang": "de", "uiScale": 1.25, "overviewBounds": { "x": 2 } }));
        // no temporary file left behind
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 1);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn patch_config_never_overwrites_what_it_could_not_read() {
        let dir = scratch("bad");
        let path = dir.join("config.json");
        // unparsable (e.g. caught half-written) or not an object: left exactly as it is
        for text in [r#"{"lang":"de","#, "[1,2]", "null", ""] {
            std::fs::write(&path, text).unwrap();
            assert!(patch_config_file(&path, "overviewBounds", json!({ "x": 1 })).is_err(), "{text:?}");
            assert_eq!(std::fs::read_to_string(&path).unwrap(), text);
        }
        // a read error other than "not found" (here: the path is a folder): nothing written
        let folder = dir.join("folder.json");
        std::fs::create_dir(&folder).unwrap();
        assert!(patch_config_file(&folder, "overviewBounds", json!({ "x": 1 })).is_err());
        assert!(folder.is_dir());
        assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 2, "no temporary file left behind");
        let _ = std::fs::remove_dir_all(&dir);
    }
}
