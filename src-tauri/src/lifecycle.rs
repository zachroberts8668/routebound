// Closing and quitting (electron/main.mjs › win.on('close'), lastMomentFirst, 'unsaved', 'playing', 'quit-ready'):
// while the running game has progress since its last in-game save, closing asks first; while a game runs, the page
// hears `quitting` and uploads the game's last moment, and the app quits once it answers `quit_ready` (or after a
// timeout). While a game runs the display stays awake.
//
// `QuitGate` and `KeepAwake` are pure state machines (no window, no clock of their own) – tested below.

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::Mutex;
use std::time::{Duration, Instant};

use serde_json::Value;
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind, MessageDialogResult};

use crate::{maintenance, server, sidecar, windows};

/// How long a quitting app waits for the page's `quit_ready` after it sent `quitting` (electron/main.mjs
/// LAST_MOMENT_MS: the page itself takes up to 3 s for the state and 5 s for its uploads).
pub const QUIT_READY_TIMEOUT: Duration = Duration::from_secs(9);

/// The texts of the "unsaved progress" question, in the UI language (sls.setUnsaved).
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Unsaved {
    pub title: String,
    pub text: String,
    pub keep: String,
    pub quit: String,
}

impl Unsaved {
    /// What the page sent, checked as electron/main.mjs's 'unsaved' handler does: non-empty strings, cut to 200 / 1000 /
    /// 60 / 60 characters; without a title, keep or quit text it is no question (None).
    pub fn from_json(info: Option<&Value>) -> Option<Unsaved> {
        let info = info?.as_object()?;
        let str = |k: &str, max: usize| info.get(k).and_then(Value::as_str).filter(|s| !s.is_empty()).map(|s| js_slice(s, max));
        Some(Unsaved { title: str("title", 200)?, text: str("text", 1000).unwrap_or_default(), keep: str("keep", 60)?, quit: str("quit", 60)? })
    }
}

/// `s` cut to at most `max` UTF-16 units, as JavaScript's `s.slice(0, max)`.
pub fn js_slice(s: &str, max: usize) -> String {
    String::from_utf16_lossy(&s.encode_utf16().take(max).collect::<Vec<u16>>())
}

/// What the shell does next in the close / quit flow.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Step {
    /// Close (quit) now.
    Close,
    /// Ask the player first (a native dialog: `keep` and `quit` buttons) and hand the answer to `answer()`.
    Ask(Unsaved),
    /// Send `quitting` to the page, then wait for `quit_ready()` or the timeout (`poll()`).
    SendQuitting,
    /// Already asking or waiting: nothing to do now.
    Wait,
    /// The player chose to keep playing: the quit is off.
    Cancelled,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Phase {
    Idle,
    Asking,
    Waiting(Instant),
    Done,
}

/// The close / quit flow of the app window.
#[derive(Debug)]
pub struct QuitGate {
    unsaved: Option<Unsaved>,
    playing: bool,
    /// The player answered "quit" (electron/main.mjs `closeOk`).
    close_ok: bool,
    /// The quit going on is a relaunch (sls.relaunch): start again once it is final.
    relaunching: bool,
    phase: Phase,
}

impl Default for QuitGate {
    fn default() -> Self {
        QuitGate { unsaved: None, playing: false, close_ok: false, relaunching: false, phase: Phase::Idle }
    }
}

impl QuitGate {
    /// sls.setUnsaved: the question to ask, or None.
    pub fn set_unsaved(&mut self, unsaved: Option<Unsaved>) {
        self.unsaved = unsaved;
    }

    /// sls.setPlaying: a game runs (its last moment is taken before quitting).
    pub fn playing(&self) -> bool {
        self.playing
    }

    pub fn set_playing(&mut self, on: bool) {
        self.playing = on;
    }

    /// A new page loaded in the app window (a reload, the engine-stopped page): what the old one reported is gone.
    pub fn page_changed(&mut self) {
        self.unsaved = None;
        self.playing = false;
    }

    /// The window is being closed or the app quit or relaunched.
    pub fn request(&mut self, now: Instant) -> Step {
        match self.phase {
            Phase::Asking | Phase::Waiting(_) => Step::Wait,
            Phase::Done => Step::Close,
            Phase::Idle => match (&self.unsaved, self.close_ok) {
                (Some(u), false) => {
                    self.phase = Phase::Asking;
                    Step::Ask(u.clone())
                }
                _ => self.last_moment(now),
            },
        }
    }

    /// sls.relaunch: a quit (as `request`) that starts the app again once it is final. Only a quit this call really
    /// starts or carries on counts: while another quit is already asking or waiting (`Wait`) it changes nothing – that
    /// quit stays what it was – and "keep playing" (`answer(false)`) calls the relaunch off with the quit.
    pub fn request_relaunch(&mut self, now: Instant) -> Step {
        let step = self.request(now);
        if step != Step::Wait {
            self.relaunching = true;
        }
        step
    }

    /// Is the quit going on a relaunch?
    pub fn relaunching(&self) -> bool {
        self.relaunching
    }

    /// electron/main.mjs lastMomentFirst: with a game running, `quitting` first; else close.
    fn last_moment(&mut self, now: Instant) -> Step {
        if self.playing {
            self.phase = Phase::Waiting(now);
            Step::SendQuitting
        } else {
            self.phase = Phase::Done;
            Step::Close
        }
    }

    /// The player answered the question: `quit` true for the quit button, false for keep (or the dialog dismissed).
    pub fn answer(&mut self, quit: bool, now: Instant) -> Step {
        if self.phase != Phase::Asking {
            return Step::Wait;
        }
        self.phase = Phase::Idle;
        if !quit {
            self.relaunching = false;
            return Step::Cancelled;
        }
        self.close_ok = true;
        self.last_moment(now)
    }

    /// The page says the game's last moment is saved.
    pub fn quit_ready(&mut self) -> Step {
        if !matches!(self.phase, Phase::Waiting(_)) {
            return Step::Wait;
        }
        self.phase = Phase::Done;
        Step::Close
    }

    /// The timer: quits once `QUIT_READY_TIMEOUT` has passed since `quitting` was sent.
    pub fn poll(&mut self, now: Instant) -> Step {
        match self.phase {
            Phase::Waiting(since) if now.saturating_duration_since(since) >= QUIT_READY_TIMEOUT => {
                self.phase = Phase::Done;
                Step::Close
            }
            _ => Step::Wait,
        }
    }
}

/// Holds one keep-awake guard while a game runs (electron/main.mjs `powerSaveBlocker` 'prevent-display-sleep').
#[derive(Debug)]
pub struct KeepAwake<G> {
    guard: Option<G>,
}

impl<G> Default for KeepAwake<G> {
    fn default() -> Self {
        KeepAwake { guard: None }
    }
}

impl<G> KeepAwake<G> {
    /// `on`: take a guard from `make` unless one is held already; off: drop the held one.
    pub fn set(&mut self, on: bool, make: impl FnOnce() -> Option<G>) {
        if !on {
            self.guard = None;
        } else if self.guard.is_none() {
            self.guard = make();
        }
    }

    /// Is a guard held (a game runs)? (Task 6's data-folder move refuses while one does, as electron's busyNow.)
    #[cfg_attr(not(test), allow(dead_code))]
    pub fn held(&self) -> bool {
        self.guard.is_some()
    }
}

// ---- the shell's side ------------------------------------------------------------------------------------------------

/// The close / quit flow's state, managed by Tauri.
#[derive(Default)]
pub struct LifeState {
    gate: Mutex<QuitGate>,
    /// The keep-awake guard. Created and dropped on the main thread only: on Windows it is the thread's execution
    /// state (SetThreadExecutionState), which belongs to the thread that set it.
    awake: Mutex<KeepAwake<keepawake::KeepAwake>>,
    /// Quitting is final: the windows may close.
    finishing: AtomicBool,
    /// The relaunch is for a new data folder (data_folder_apply): a quit called off puts the pointer back.
    pointer_scheduled: AtomicBool,
}

/// sls.setUnsaved(info).
pub fn set_unsaved(app: &AppHandle, info: Option<&Value>) {
    app.state::<LifeState>().gate.lock().unwrap().set_unsaved(Unsaved::from_json(info));
}

/// sls.setPlaying(on): a game runs – its last moment is taken before quitting, and the display stays awake (a
/// controller is no input the OS notices).
pub fn set_playing(app: &AppHandle, on: bool) {
    app.state::<LifeState>().gate.lock().unwrap().set_playing(on);
    keep_awake(app, on);
}

/// A new page in window `main`: what the old one reported (unsaved progress, a running game) is gone.
pub fn page_changed(app: &AppHandle) {
    app.state::<LifeState>().gate.lock().unwrap().page_changed();
    keep_awake(app, false);
}

/// Lets the display sleep again (the app exits; on the main thread).
pub fn release(app: &AppHandle) {
    app.state::<LifeState>().awake.lock().unwrap().set(false, || None);
}

fn keep_awake(app: &AppHandle, on: bool) {
    let handle = app.clone();
    let result = app.run_on_main_thread(move || {
        handle.state::<LifeState>().awake.lock().unwrap().set(on, || {
            match keepawake::Builder::default()
                .display(true)
                .idle(true)
                .reason("A game is running in Routebound")
                .app_name("Routebound")
                .app_reverse_domain("gg.routebound.app")
                .create()
            {
                Ok(guard) => Some(guard),
                Err(e) => {
                    eprintln!("could not keep the display awake: {e}");
                    None
                }
            }
        });
    });
    if let Err(e) = result {
        eprintln!("keep awake: {e}");
    }
}

/// A game runs (sls.setPlaying): the data folder isn't moved then (electron/main.mjs busyNow).
pub fn playing(app: &AppHandle) -> bool {
    app.state::<LifeState>().gate.lock().unwrap().playing()
}

/// The app window is being closed, or Quit was chosen: through the gate. While the data-move window copies, quitting
/// is "stop the move?" instead (maintenance.rs).
pub fn request_quit(app: &AppHandle) {
    if maintenance::active(app) {
        maintenance::ask_and_stop(app);
        return;
    }
    let step = app.state::<LifeState>().gate.lock().unwrap().request(Instant::now());
    run(app, step);
}

/// sls.relaunch(): quit as usual – the unsaved-progress question may still keep the game open – and start again once
/// quitting is final (electron/main.mjs handle('relaunch')). The engine-stopped page's Restart goes the same way: its
/// page reported nothing, so it quits at once.
///
/// Returns false when it changed nothing: another quit was already asking or waiting, and goes on as it was.
pub fn relaunch(app: &AppHandle) -> bool {
    if maintenance::active(app) {
        // "stop the move?" – a stopped move ends in a relaunch of its own (maintenance.rs heard → Exit::Relaunch)
        maintenance::ask_and_stop(app);
        return true;
    }
    let step = app.state::<LifeState>().gate.lock().unwrap().request_relaunch(Instant::now());
    let took = step != Step::Wait;
    run(app, step);
    took
}

/// data_folder_apply: the pointer names the new data folder – start again (as relaunch). If that quit is called off,
/// the sidecar puts the pointer back (electron/main.mjs 'sls-quit-cancelled').
pub fn relaunch_for_data_folder(app: &AppHandle) {
    let state = app.state::<LifeState>();
    let scheduled_before = state.pointer_scheduled.swap(true, Ordering::SeqCst);
    // another quit was under way (it isn't a relaunch for this pointer): the pointer goes back now
    if !relaunch(app) && !scheduled_before && state.pointer_scheduled.swap(false, Ordering::SeqCst) {
        unapply_pointer(app);
    }
}

/// The data folder pointer back to what it was (the relaunch for the new folder is off).
fn unapply_pointer(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        if let Err(e) = server::post(&app, "/__shell/data-folder/unapply", serde_json::json!({})).await {
            eprintln!("[quit] could not put the data folder pointer back: {e}");
        }
    });
}

/// What `RunEvent::ExitRequested` does: an exit the quit flow didn't decide (the last window gone, an exit from outside
/// the gate) is stopped and goes through the gate (`request_quit`) instead; once quitting is final (`finish`, which
/// then calls exit / restart itself) it goes through. True: prevent it and ask the gate.
pub fn exit_needs_gate(finishing: bool) -> bool {
    !finishing
}

/// Exits at once with `code`, past the gate (a start that failed: nothing to save yet).
pub fn exit_now(app: &AppHandle, code: i32) {
    app.state::<LifeState>().finishing.store(true, Ordering::SeqCst);
    #[cfg(target_os = "macos")]
    if crate::mac::terminate_goes_through(app) {
        return;
    }
    app.exit(code);
}

/// sls.quitReady(): the game's last moment is saved.
pub fn quit_ready(app: &AppHandle) {
    let step = app.state::<LifeState>().gate.lock().unwrap().quit_ready();
    run(app, step);
}

/// Quitting is final: the windows may close.
pub fn finishing(app: &AppHandle) -> bool {
    app.state::<LifeState>().finishing.load(Ordering::SeqCst)
}

fn run(app: &AppHandle, step: Step) {
    if step != Step::Wait {
        eprintln!("[quit] {}", match &step {
            Step::Close => "closing",
            Step::Ask(_) => "asking about unsaved progress",
            Step::SendQuitting => "saving the game's last moment",
            Step::Cancelled => "called off",
            Step::Wait => "",
        });
    }
    match step {
        Step::Wait => {}
        Step::Close => finish(app),
        Step::Cancelled => {
            // macOS: a quit from the Dock, logout or shutdown is called off too (mac.rs)
            #[cfg(target_os = "macos")]
            crate::mac::terminate_called_off(app);
            // (the gate called the relaunch off with the quit)
            if app.state::<LifeState>().pointer_scheduled.swap(false, Ordering::SeqCst) {
                unapply_pointer(app);
            }
        }
        Step::Ask(u) => ask(app, u),
        Step::SendQuitting => {
            windows::send(app, "quitting", ());
            let app = app.clone();
            tauri::async_runtime::spawn(async move {
                tokio::time::sleep(QUIT_READY_TIMEOUT).await;
                let step = app.state::<LifeState>().gate.lock().unwrap().poll(Instant::now());
                run(&app, step);
            });
        }
    }
}

/// The native question (electron/main.mjs: a warning with [keep, quit], keep the default and the answer to Escape).
fn ask(app: &AppHandle, u: Unsaved) {
    let quit_label = u.quit.clone();
    let distinct = u.quit != u.keep;
    let message = if u.text.is_empty() { u.title.clone() } else { u.text.clone() };
    let mut dialog = app
        .dialog()
        .message(message)
        .title(u.title)
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom(u.keep, u.quit));
    if let Some(main) = app.get_webview_window("main") {
        dialog = dialog.parent(&main);
    }
    let app = app.clone();
    dialog.show_with_result(move |result| {
        let quit = distinct && result == MessageDialogResult::Custom(quit_label);
        let step = app.state::<LifeState>().gate.lock().unwrap().answer(quit, Instant::now());
        run(&app, step);
    });
}

/// Quits (or relaunches) for real: the overview's place is saved, the windows go, the sidecar gets its quit line
/// and up to 3 s to go offline – off the main thread – then the app exits.
fn finish(app: &AppHandle) {
    let state = app.state::<LifeState>();
    if state.finishing.swap(true, Ordering::SeqCst) {
        return;
    }
    let saved = windows::save_overview_bounds(app);
    for w in app.webview_windows().values() {
        let _ = w.hide();
    }
    let relaunching = state.gate.lock().unwrap().relaunching();
    let app = app.clone();
    std::thread::spawn(move || {
        // the overview's place reaches the sidecar before it is told to quit
        if let Some(h) = saved {
            let _ = tauri::async_runtime::block_on(h);
        }
        sidecar::stop(&app);
        // macOS: a quit from the Dock, logout or shutdown is waiting for this answer – AppKit then ends the app itself
        // (a relaunch under way becomes a plain quit: the Mac asked the app to go)
        #[cfg(target_os = "macos")]
        if crate::mac::terminate_goes_through(&app) {
            return;
        }
        if relaunching {
            app.request_restart();
        } else {
            app.exit(0);
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;
    use std::cell::Cell;
    use std::rc::Rc;

    fn question() -> Unsaved {
        Unsaved { title: "Unsaved progress".into(), text: "Save in the game first.".into(), keep: "Keep playing".into(), quit: "Quit anyway".into() }
    }

    #[test]
    fn close_without_unsaved_quits_after_ready() {
        let t0 = Instant::now();
        // no game: closes at once
        let mut idle = QuitGate::default();
        assert_eq!(idle.request(t0), Step::Close);
        // a game without unsaved progress: its last moment first, then close on quit_ready
        let mut g = QuitGate::default();
        g.set_playing(true);
        assert_eq!(g.request(t0), Step::SendQuitting);
        assert_eq!(g.request(t0), Step::Wait, "a second close while waiting does nothing");
        assert_eq!(g.poll(t0 + Duration::from_secs(1)), Step::Wait);
        assert_eq!(g.quit_ready(), Step::Close);
        // a stray quit_ready (no quit going on) does nothing
        let mut stray = QuitGate::default();
        stray.set_playing(true);
        assert_eq!(stray.quit_ready(), Step::Wait);
    }

    #[test]
    fn close_with_unsaved_asks_first() {
        let t0 = Instant::now();
        let mut g = QuitGate::default();
        g.set_playing(true);
        g.set_unsaved(Some(question()));
        assert_eq!(g.request(t0), Step::Ask(question()));
        assert_eq!(g.request(t0), Step::Wait, "only one question at a time");
        // quit: the last moment, then close
        assert_eq!(g.answer(true, t0), Step::SendQuitting);
        assert_eq!(g.quit_ready(), Step::Close);
        // no game running, unsaved reported: asks, then closes right away
        let mut h = QuitGate::default();
        h.set_unsaved(Some(question()));
        assert!(matches!(h.request(t0), Step::Ask(_)));
        assert_eq!(h.answer(true, t0), Step::Close);
        // the progress was saved meanwhile: no question
        let mut s = QuitGate::default();
        s.set_unsaved(Some(question()));
        s.set_unsaved(None);
        assert_eq!(s.request(t0), Step::Close);
        // a reloaded page reports again: what the old one said is gone
        let mut r = QuitGate::default();
        r.set_playing(true);
        r.set_unsaved(Some(question()));
        r.page_changed();
        assert_eq!(r.request(t0), Step::Close);
    }

    #[test]
    fn keep_cancels_quit() {
        let t0 = Instant::now();
        let mut g = QuitGate::default();
        g.set_playing(true);
        g.set_unsaved(Some(question()));
        assert!(matches!(g.request(t0), Step::Ask(_)));
        assert_eq!(g.answer(false, t0), Step::Cancelled);
        // nothing pending: the timer and a late quit_ready do nothing
        assert_eq!(g.poll(t0 + Duration::from_secs(60)), Step::Wait);
        assert_eq!(g.quit_ready(), Step::Wait);
        // the next close asks again
        assert!(matches!(g.request(t0), Step::Ask(_)));
        // an answer nobody asked for does nothing
        let mut n = QuitGate::default();
        assert_eq!(n.answer(true, t0), Step::Wait);
    }

    #[test]
    fn quit_ready_timeout_still_quits() {
        let t0 = Instant::now();
        let mut g = QuitGate::default();
        g.set_playing(true);
        assert_eq!(g.request(t0), Step::SendQuitting);
        assert_eq!(QUIT_READY_TIMEOUT, Duration::from_secs(9));
        assert_eq!(g.poll(t0 + Duration::from_secs(5)), Step::Wait);
        assert_eq!(g.poll(t0 + Duration::from_millis(8999)), Step::Wait);
        assert_eq!(g.poll(t0 + QUIT_READY_TIMEOUT), Step::Close);
        // once quitting is final, another close goes straight through
        assert_eq!(g.request(t0), Step::Close);
    }

    #[test]
    fn relaunch_only_when_its_quit_goes_through() {
        let t0 = Instant::now();
        // nothing to ask: a relaunch at once
        let mut g = QuitGate::default();
        assert_eq!(g.request_relaunch(t0), Step::Close);
        assert!(g.relaunching());
        // unsaved progress, "keep playing": the relaunch is off, and a later plain quit only quits
        let mut k = QuitGate::default();
        k.set_unsaved(Some(question()));
        assert!(matches!(k.request_relaunch(t0), Step::Ask(_)));
        assert!(k.relaunching(), "still a relaunch while the question is up");
        assert_eq!(k.answer(false, t0), Step::Cancelled);
        assert!(!k.relaunching());
        k.set_unsaved(None);
        assert_eq!(k.request(t0), Step::Close);
        assert!(!k.relaunching(), "a normal quit later doesn't relaunch");
        // "quit anyway": relaunched
        let mut q = QuitGate::default();
        q.set_unsaved(Some(question()));
        assert!(matches!(q.request_relaunch(t0), Step::Ask(_)));
        assert_eq!(q.answer(true, t0), Step::Close);
        assert!(q.relaunching());
        // a relaunch while a plain quit is already asking (Wait) changes nothing: that quit stays a plain quit …
        let mut w = QuitGate::default();
        w.set_unsaved(Some(question()));
        assert!(matches!(w.request(t0), Step::Ask(_)));
        assert_eq!(w.request_relaunch(t0), Step::Wait);
        assert!(!w.relaunching());
        assert_eq!(w.answer(true, t0), Step::Close);
        assert!(!w.relaunching());
        // … and the same while the last moment is being saved
        let mut s = QuitGate::default();
        s.set_playing(true);
        assert_eq!(s.request(t0), Step::SendQuitting);
        assert_eq!(s.request_relaunch(t0), Step::Wait);
        assert_eq!(s.quit_ready(), Step::Close);
        assert!(!s.relaunching());
    }

    #[test]
    fn exit_requested_goes_through_the_gate_until_quitting_is_final() {
        // the last window gone, an exit from outside the gate: stopped, and the gate asked
        assert!(exit_needs_gate(false));
        // finish() itself exits / restarts once quitting is final: never stopped again (no loop)
        assert!(!exit_needs_gate(true));
    }

    #[test]
    fn keep_awake_toggles_once() {
        let made = Rc::new(Cell::new(0));
        let dropped = Rc::new(Cell::new(0));
        struct Guard(Rc<Cell<u32>>);
        impl Drop for Guard {
            fn drop(&mut self) {
                self.0.set(self.0.get() + 1);
            }
        }
        let make = || {
            made.set(made.get() + 1);
            Some(Guard(dropped.clone()))
        };
        let mut k = KeepAwake::default();
        k.set(true, make);
        k.set(true, make);
        k.set(true, make);
        assert_eq!(made.get(), 1, "one guard for repeated set_playing(true)");
        assert!(k.held());
        k.set(false, make);
        assert_eq!(dropped.get(), 1, "false releases it");
        assert!(!k.held());
        k.set(false, make);
        assert_eq!((made.get(), dropped.get()), (1, 1));
        // a guard that could not be taken is tried again next time
        let mut failing: KeepAwake<Guard> = KeepAwake::default();
        failing.set(true, || None);
        assert!(!failing.held());
        failing.set(true, make);
        assert!(failing.held());
    }

    #[test]
    fn unsaved_is_checked_like_electron() {
        let ok = json!({ "title": "T", "text": "x", "keep": "K", "quit": "Q" });
        assert_eq!(Unsaved::from_json(Some(&ok)), Some(Unsaved { title: "T".into(), text: "x".into(), keep: "K".into(), quit: "Q".into() }));
        // the text may be missing
        let no_text = json!({ "title": "T", "keep": "K", "quit": "Q" });
        assert_eq!(Unsaved::from_json(Some(&no_text)).map(|u| u.text), Some(String::new()));
        for bad in [json!(null), json!("x"), json!({ "title": "", "keep": "K", "quit": "Q" }), json!({ "title": "T", "keep": 1, "quit": "Q" }), json!({ "title": "T", "keep": "K" })] {
            assert_eq!(Unsaved::from_json(Some(&bad)), None, "{bad}");
        }
        assert_eq!(Unsaved::from_json(None), None);
        let long = json!({ "title": "t".repeat(300), "text": "x".repeat(2000), "keep": "k".repeat(100), "quit": "q".repeat(100) });
        let u = Unsaved::from_json(Some(&long)).unwrap();
        assert_eq!((u.title.len(), u.text.len(), u.keep.len(), u.quit.len()), (200, 1000, 60, 60));
        assert_eq!(js_slice("a😀b", 2), "a\u{FFFD}");
        assert_eq!(js_slice("a😀b", 3), "a😀");
    }
}
