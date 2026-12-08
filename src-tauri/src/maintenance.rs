// The data folder's maintenance start in the Tauri shell (ruling P1-3: the flow is Node's – server/lib/maintenanceapi.mjs
// over the sidecar's maintenance API; the shell only shows it), as electron/maintenance.mjs does in Electron:
// - a move: the data-move window – electron/maintenance.html, unchanged, with window.routeboundMove (bridge/move.js) –
//   the states as the API's server-sent events, and the question before Cancel or closing the window;
// - a missing data folder: the native question (try again, use the standard folder, quit), no window;
// - and at the end the start again (or the quit) the API's state asks for (`exit`).
// The sidecar stopping meanwhile is said in a native dialog – never a blank or frozen window.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;

use serde_json::{json, Value};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Emitter, Manager, Url, WebviewUrl};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};

use crate::{lifecycle, paths, server, windows};

/// The data-move window's label (capabilities/maintenance.json names it).
pub const LABEL: &str = "maintenance";
/// Electron's data-move window size (electron/maintenance.mjs).
const SIZE: (f64, f64) = (560.0, 440.0);

/// The maintenance start's state, managed by Tauri.
#[derive(Default)]
pub struct MaintenanceState {
    /// The API's state as last heard (null before the first).
    last: Mutex<Value>,
    /// The start is over: an `exit` was acted on, or the sidecar stopped.
    over: AtomicBool,
    /// "Stop moving your data?" is up: closing or quitting again opens no second one.
    asking: AtomicBool,
}

/// Holds an in-flight flag while it lives: `begin` takes it unless it is held already, dropping the guard frees it.
struct InFlight<'a>(&'a AtomicBool);

impl<'a> InFlight<'a> {
    fn begin(flag: &'a AtomicBool) -> Option<InFlight<'a>> {
        // (`then`, not `then_some`: an InFlight built and dropped for nothing would free a flag held elsewhere)
        (!flag.swap(true, Ordering::SeqCst)).then(|| InFlight(flag))
    }
}

impl Drop for InFlight<'_> {
    fn drop(&mut self) {
        self.0.store(false, Ordering::SeqCst);
    }
}

/// What the shell does about a state.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Exit {
    Relaunch,
    Quit,
}

/// The `exit` a state asks for, if any.
pub fn exit_of(state: &Value) -> Option<Exit> {
    match state.get("exit").and_then(Value::as_str) {
        Some("relaunch") => Some(Exit::Relaunch),
        Some("quit") => Some(Exit::Quit),
        _ => None,
    }
}

/// A move is under way (copying or failed, not finished): closing or quitting asks first.
pub fn in_progress(state: &Value) -> bool {
    exit_of(state).is_none() && matches!(state.get("kind").and_then(Value::as_str), Some("work") | Some("error"))
}

/// The missing-folder question's answer → the action to send.
pub fn missing_choice(result: &MessageDialogResult, retry: &str, use_default: &str) -> &'static str {
    match result {
        MessageDialogResult::Custom(s) if s == retry => "retry",
        MessageDialogResult::Custom(s) if s == use_default => "useDefault",
        MessageDialogResult::Yes | MessageDialogResult::Ok => "retry",
        MessageDialogResult::No => "useDefault",
        _ => "quit",
    }
}

fn word<'a>(state: &'a Value, key: &str, fallback: &'a str) -> &'a str {
    state.get("words").and_then(|w| w.get(key)).and_then(Value::as_str).filter(|s| !s.is_empty()).unwrap_or(fallback)
}

/// Keeps the state and acts on its `exit` (once).
fn heard(app: &AppHandle, state: &Value) {
    let ms = app.state::<MaintenanceState>();
    *ms.last.lock().unwrap() = state.clone();
    if let Some(exit) = exit_of(state) {
        if ms.over.swap(true, Ordering::SeqCst) {
            return;
        }
        eprintln!("[maintenance] done: {exit:?}");
        match exit {
            Exit::Relaunch => {
                lifecycle::relaunch(app);
            }
            Exit::Quit => lifecycle::request_quit(app),
        }
    }
}

/// The data-move window is up with a move under way: closing it or quitting asks "stop the move?" first.
pub fn active(app: &AppHandle) -> bool {
    let ms = app.state::<MaintenanceState>();
    !ms.over.load(Ordering::SeqCst) && app.get_webview_window(LABEL).is_some() && in_progress(&ms.last.lock().unwrap())
}

// ---- the move ---------------------------------------------------------------------------------------------------------

/// A move start: the state first (it begins the move, and has the window's title), then the window on the sidecar's boot
/// url, then the state's events.
pub fn start_move(app: &AppHandle, url: String, boot: String) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let state = match server::get(&app, "/move/state").await {
            Ok(s) => s,
            Err(e) => return crate::fail(&app, format!("Routebound could not start moving its data: {e}")),
        };
        heard(&app, &state);
        let title = word(&state, "title", "Routebound").to_string();
        if let Err(e) = open_window(&app, &url, &boot, &title) {
            return crate::fail(&app, format!("Routebound could not open its window: {e}"));
        }
        let follower = app.clone();
        std::thread::spawn(move || {
            let result = server::events(&follower, "/move/events", |s| {
                if let Err(e) = follower.emit_to(LABEL, "move-state", &s) {
                    eprintln!("[maintenance] could not pass on the state: {e}");
                }
                heard(&follower, &s);
            });
            if let Err(e) = result {
                eprintln!("[maintenance] the state stream ended: {e}");
            }
        });
    });
}

/// The data-move window: electron/maintenance.html from the sidecar (the boot route sets its cookie, then leads there),
/// window.routeboundMove, and its navigation pinned to the sidecar's exact origin; never a second window.
fn open_window(app: &AppHandle, url: &str, boot: &str, title: &str) -> Result<(), String> {
    let dir = paths::app_data_dir(app).map_err(|e| e.to_string())?.join("routebound-maintenance");
    let boot_url = Url::parse(&format!("{url}/__boot?t={boot}")).map_err(|e| e.to_string())?;
    let server = url.to_string();
    let win = crate::window_builder(app, LABEL, WebviewUrl::External(boot_url), dir)
        .title(title)
        .inner_size(SIZE.0, SIZE.1)
        .resizable(false)
        .maximizable(false)
        .minimizable(true)
        .center()
        .initialization_script(include_str!("../bridge/move.js"))
        .on_navigation(move |u| {
            let ok = windows::same_origin(u.as_str(), &server);
            if !ok {
                eprintln!("navigation refused in the data-move window: {}", lifecycle::js_slice(u.as_str(), 200));
            }
            ok
        })
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()
        .map_err(|e| e.to_string())?;
    crate::lock_down_webview(&win);
    // (no menu bar, as electron/maintenance.mjs)
    #[cfg(not(target_os = "macos"))]
    if let Err(e) = win.hide_menu() {
        eprintln!("could not hide the menu bar: {e}");
    }
    crate::focus_when_ready(app, &win);
    Ok(())
}

/// routeboundMove.state(): the API's state now.
pub async fn state(app: &AppHandle) -> Result<Value, String> {
    let s = server::get(app, "/move/state").await?;
    heard(app, &s);
    Ok(s)
}

/// routeboundMove.action(name): Cancel asks first (as Electron); the rest goes to the API as it is (it refuses unknown
/// names). → the state after it.
pub async fn action(app: &AppHandle, name: &str) -> Result<Value, String> {
    if name == "cancel" {
        let last = app.state::<MaintenanceState>().last.lock().unwrap().clone();
        if last.get("kind").and_then(Value::as_str) != Some("work") || !ask_stop(app, &last).await {
            return Ok(last);
        }
    }
    let s = server::post(app, "/move/action", json!({ "name": name })).await?;
    heard(app, &s);
    Ok(s)
}

/// Closing the window or quitting while the move is under way: "stop the move?" – and if so, the move stops (the old
/// folder stays in use, the copy goes) and the app starts again.
pub fn ask_and_stop(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let ms = app.state::<MaintenanceState>();
        // (already asking: the dialog that is up answers this close too)
        let Some(_asking) = InFlight::begin(&ms.asking) else { return };
        let last = ms.last.lock().unwrap().clone();
        if !ask_stop(&app, &last).await || !active(&app) {
            return;
        }
        match server::post(&app, "/move/action", json!({ "name": "stop" })).await {
            Ok(s) => heard(&app, &s),
            Err(e) => eprintln!("[maintenance] could not stop the move: {e}"),
        }
    });
}

/// "Stop moving your data?" with the state's words: true when the player stops the move. (The stop button is the
/// dialog's first: Escape and closing the dialog keep copying.)
async fn ask_stop(app: &AppHandle, state: &Value) -> bool {
    let stop = word(state, "stop", "Stop the move").to_string();
    let go_on = word(state, "goOn", "Keep copying").to_string();
    let mut dialog = app
        .dialog()
        .message(word(state, "stopText", "Your data stays in the old folder, and what was copied so far is removed again."))
        .title(word(state, "stopTitle", "Stop moving your data?"))
        .kind(MessageDialogKind::Info)
        .buttons(MessageDialogButtons::OkCancelCustom(stop.clone(), go_on.clone()));
    if let Some(w) = app.get_webview_window(LABEL) {
        dialog = dialog.parent(&w);
    }
    let (tx, rx) = tokio::sync::oneshot::channel();
    dialog.show_with_result(move |r| {
        let _ = tx.send(r);
    });
    let result = rx.await.unwrap_or(MessageDialogResult::Cancel);
    stop != go_on && (result == MessageDialogResult::Custom(stop) || result == MessageDialogResult::Ok)
}

// ---- the missing data folder ------------------------------------------------------------------------------------------

/// A missing start: the native question until the folder is there, the standard folder is chosen, or the player quits
/// (electron/maintenance.mjs askMissing). No window.
pub fn start_missing(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        loop {
            let state = match server::get(&app, "/move/state").await {
                Ok(s) => s,
                Err(e) => return eprintln!("[maintenance] {e}"), // (the sidecar stopped: on_sidecar says so)
            };
            heard(&app, &state);
            if exit_of(&state).is_some() {
                return;
            }
            let retry = word(&state, "retry", "Try again").to_string();
            let use_default = word(&state, "useDefault", "Use the standard folder").to_string();
            let quit = word(&state, "quit", "Quit").to_string();
            let (tx, rx) = tokio::sync::oneshot::channel();
            app.dialog()
                .message(word(&state, "text", ""))
                .title(word(&state, "title", "Routebound can’t find its data folder"))
                .kind(MessageDialogKind::Warning)
                .buttons(MessageDialogButtons::YesNoCancelCustom(retry.clone(), use_default.clone(), quit))
                .show_with_result(move |r| {
                    let _ = tx.send(r);
                });
            let answer = rx.await.unwrap_or(MessageDialogResult::Cancel);
            if app.state::<MaintenanceState>().over.load(Ordering::SeqCst) {
                return; // (the sidecar stopped while the question was up)
            }
            match server::post(&app, "/move/action", json!({ "name": missing_choice(&answer, &retry, &use_default) })).await {
                Ok(s) => {
                    heard(&app, &s);
                    if exit_of(&s).is_some() {
                        return;
                    }
                }
                Err(e) => return eprintln!("[maintenance] {e}"),
            }
        }
    });
}

// ---- the sidecar stopped ----------------------------------------------------------------------------------------------

/// The sidecar stopped during the maintenance start: a native dialog says so (Restart or Quit) – never a blank or
/// frozen window. A move stopped halfway goes on at the next start; the old folder stays in use until then.
pub fn engine_stopped(app: &AppHandle) {
    app.state::<MaintenanceState>().over.store(true, Ordering::SeqCst);
    let mut dialog = app
        .dialog()
        .message(
            "Routebound’s engine stopped unexpectedly.\n\nYour data is safe: Routebound keeps using the old folder until a move has \
finished and every copy has been checked. Restart Routebound to go on.",
        )
        .title("Routebound’s engine stopped")
        .kind(MessageDialogKind::Error)
        .buttons(MessageDialogButtons::OkCancelCustom("Restart".into(), "Quit".into()));
    if let Some(w) = app.get_webview_window(LABEL) {
        dialog = dialog.parent(&w);
    }
    let app = app.clone();
    dialog.show_with_result(move |r| {
        if matches!(r, MessageDialogResult::Custom(ref s) if s == "Restart") || r == MessageDialogResult::Ok {
            lifecycle::relaunch(&app);
        } else {
            lifecycle::request_quit(&app);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn one_stop_question_at_a_time() {
        let flag = AtomicBool::new(false);
        let first = InFlight::begin(&flag).expect("the first one asks");
        assert!(InFlight::begin(&flag).is_none(), "no second dialog while one is up");
        assert!(InFlight::begin(&flag).is_none());
        drop(first);
        assert!(InFlight::begin(&flag).is_some(), "answered: the next close asks again");
        assert!(!flag.load(Ordering::SeqCst), "and that guard freed it again");
    }

    #[test]
    fn exit_and_progress_from_the_state() {
        assert_eq!(exit_of(&json!({ "kind": "done", "exit": "relaunch" })), Some(Exit::Relaunch));
        assert_eq!(exit_of(&json!({ "kind": "missing", "exit": "quit" })), Some(Exit::Quit));
        assert_eq!(exit_of(&json!({ "kind": "work" })), None);
        assert_eq!(exit_of(&json!({ "exit": "elsewhere" })), None);
        assert_eq!(exit_of(&Value::Null), None);
        assert!(in_progress(&json!({ "kind": "work", "phase": "copy" })));
        assert!(in_progress(&json!({ "kind": "error" })));
        assert!(!in_progress(&json!({ "kind": "done" })));
        assert!(!in_progress(&json!({ "kind": "error", "exit": "relaunch" })), "stopping: over");
        assert!(!in_progress(&json!({ "kind": "missing" })));
        assert!(!in_progress(&Value::Null));
    }

    #[test]
    fn missing_question_answers() {
        let c = |r: MessageDialogResult| missing_choice(&r, "Try again", "Use the standard folder");
        assert_eq!(c(MessageDialogResult::Custom("Try again".into())), "retry");
        assert_eq!(c(MessageDialogResult::Custom("Use the standard folder".into())), "useDefault");
        assert_eq!(c(MessageDialogResult::Custom("Quit".into())), "quit");
        assert_eq!(c(MessageDialogResult::Yes), "retry");
        assert_eq!(c(MessageDialogResult::No), "useDefault");
        // Escape / closing the dialog: quit (Electron's cancelId)
        assert_eq!(c(MessageDialogResult::Cancel), "quit");
    }

    #[test]
    fn words_fall_back() {
        let s = json!({ "words": { "stop": "Umzug stoppen", "goOn": "" } });
        assert_eq!(word(&s, "stop", "Stop the move"), "Umzug stoppen");
        assert_eq!(word(&s, "goOn", "Keep copying"), "Keep copying");
        assert_eq!(word(&Value::Null, "title", "Routebound"), "Routebound");
    }
}
