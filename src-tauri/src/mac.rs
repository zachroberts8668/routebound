// macOS: the game keeps running longer while the window is covered (docs/phase1-spike.md item 6). WKWebView
// throttles a page whose window it sees as occluded, and Tauri's backgroundThrottling and NSAppSleepDisabled don't
// change that. Two things did, as measured on the Mac mini:
//   - WKWebView's private `_setWindowOcclusionDetectionEnabled:` NO: the page no longer hears that its window is
//     covered. Asked through respondsToSelector first, so a WebKit without it just keeps its throttling;
//   - one NSProcessInfo activity (user initiated allowing idle system sleep, latency critical) for the app's
//     lifetime; the Mac may still idle-sleep.
// Result: a covered window stays `visible` and runs at 60 fps for about 45 s, then at 30 fps with 1 Hz timers
// (before: 0 fps within 2 s). A minimized or hidden window still stops the page (0 fps;
// docs/phase1-results.md › "Known differences").
//
// Also: the Dock's Quit, logging out and shutting down go through the quit gate (lifecycle.rs) – see
// hook_should_terminate below.

use std::ffi::c_char;
use std::sync::{Mutex, OnceLock};

use objc2::rc::Retained;
use objc2::runtime::{AnyClass, AnyObject, Imp, NSObjectProtocol, ProtocolObject, Sel};
use objc2::{class, ffi, msg_send, sel};
use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};
use tauri::AppHandle;

use crate::{lifecycle, maintenance};

/// The activity token: the activity lasts as long as the token is kept.
struct Activity(#[allow(dead_code)] Retained<ProtocolObject<dyn NSObjectProtocol>>);

// SAFETY: the token is only kept, never used or released: no method is ever called on it from any thread.
unsafe impl Send for Activity {}
unsafe impl Sync for Activity {}

static ACTIVITY: OnceLock<Activity> = OnceLock::new();

/// Keeps `window`'s page running while the window is covered, and starts the app's activity (once). Every window
/// that may run or show the game calls this once it is built.
pub fn keep_running(window: &tauri::WebviewWindow) {
    ACTIVITY.get_or_init(|| {
        let reason = NSString::from_str("Playing a game");
        // (allowing idle sleep: the Mac still sleeps when nobody uses it – the activity alone was not measured to change the covered-window slowdown)
        let options = NSActivityOptions::UserInitiatedAllowingIdleSystemSleep | NSActivityOptions::LatencyCritical;
        Activity(NSProcessInfo::processInfo().beginActivityWithOptions_reason(options, &reason))
    });
    let result = window.with_webview(|webview| {
        // SAFETY: on macOS inner() is the window's WKWebView, alive while the closure runs (on the main thread).
        let view = unsafe { &*(webview.inner() as *const AnyObject) };
        let set = sel!(_setWindowOcclusionDetectionEnabled:);
        // SAFETY: respondsToSelector: is NSObject's; the private setter takes one BOOL and is only sent when present.
        unsafe {
            let present: bool = msg_send![view, respondsToSelector: set];
            if present {
                let _: () = msg_send![view, _setWindowOcclusionDetectionEnabled: false];
            } else {
                eprintln!("this WebKit has no _setWindowOcclusionDetectionEnabled: – a covered window may be throttled");
            }
        }
    });
    if let Err(e) = result {
        eprintln!("could not keep the game running in the background: {e}");
    }
}

// ---- quitting from the Dock, logout and shutdown ---------------------------------------------------------------------
//
// These send the app the quit Apple event: AppKit calls `-[NSApplication terminate:]`, which asks the app delegate's
// `applicationShouldTerminate:` first. tao's delegate (0.37.3, 0.38.0) has no such method, so the app quit at once,
// past the unsaved-progress question. hook_should_terminate adds the method to that delegate's class:
//   - it answers NSTerminateLater and starts the same quit as the close button (lifecycle::request_quit);
//   - "keep playing" (lifecycle's Cancelled) replies NO: the app stays, and a logout or shutdown is called off;
//   - once quitting is final, lifecycle's finish stops the sidecar and then replies YES instead of exiting itself:
//     AppKit's terminate goes on and ends the process (applicationWillTerminate → RunEvent::Exit), the one exit.
// While the data-move window copies, quitting is the "stop the move?" question, which has no end that would reply: the
// terminate is cancelled at once and the question is asked (a stopped move restarts the app by itself).
// Seen on the Mac mini: while a native dialog is up, AppKit cancels a quit event itself, without asking the delegate;
// a second quit event while one waits for its reply doesn't ask the delegate either, and gets the same reply.

/// NSApplicationTerminateReply.
const TERMINATE_CANCEL: usize = 0;
const TERMINATE_NOW: usize = 1;
const TERMINATE_LATER: usize = 2;

/// The handle the delegate method works with (set once, by hook_should_terminate).
static APP: OnceLock<AppHandle> = OnceLock::new();

/// Where a terminate stands. `owed`: AppKit waits for replyToApplicationShouldTerminate:. `exiting`: the quit flow
/// exits by itself (no terminate was waiting when it got there): a terminate from now on is cancelled.
struct Terminate {
    owed: bool,
    exiting: bool,
}

static TERMINATE: Mutex<Terminate> = Mutex::new(Terminate { owed: false, exiting: false });

/// Adds `applicationShouldTerminate:` to the app delegate's class (tao's), or replaces it if the class has one. Called
/// once, from setup (on the main thread, after tao has set its delegate).
pub fn hook_should_terminate(app: AppHandle) {
    if APP.set(app).is_err() {
        return;
    }
    // SAFETY: on the main thread (setup); NSApp and its delegate live as long as the app. The method's type encoding
    // ("Q@:@": NSUInteger return, self, _cmd, the sender) matches should_terminate's signature.
    unsafe {
        let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
        let delegate: *mut AnyObject = msg_send![ns_app, delegate];
        let Some(delegate) = delegate.as_ref() else {
            eprintln!("no app delegate: quitting from the Dock won't ask about unsaved progress");
            return;
        };
        let cls = delegate.class() as *const AnyClass as *mut AnyClass;
        let name = sel!(applicationShouldTerminate:);
        let imp: Imp = std::mem::transmute(should_terminate as extern "C" fn(&AnyObject, Sel, *mut AnyObject) -> usize);
        let types = c"Q@:@".as_ptr() as *const c_char;
        if !ffi::class_addMethod(cls, name, imp, types).as_bool() {
            let method = ffi::class_getInstanceMethod(cls, name);
            if method.is_null() {
                eprintln!("could not add applicationShouldTerminate: – quitting from the Dock won't ask");
                return;
            }
            ffi::method_setImplementation(method, imp);
        }
    }
}

/// `-[delegate applicationShouldTerminate:]` (AppKit calls it on the main thread).
extern "C" fn should_terminate(_this: &AnyObject, _cmd: Sel, _sender: *mut AnyObject) -> usize {
    let Some(app) = APP.get() else { return TERMINATE_NOW };
    if maintenance::active(app) {
        lifecycle::request_quit(app);
        return TERMINATE_CANCEL;
    }
    {
        let mut t = TERMINATE.lock().unwrap();
        if t.exiting {
            return TERMINATE_CANCEL;
        }
        t.owed = true;
    }
    eprintln!("[quit] asked to quit by macOS (Dock, logout or shutdown)");
    // (a quit already under way – the game's last moment being saved, say – is joined: its end replies)
    lifecycle::request_quit(app);
    TERMINATE_LATER
}

/// The quit was called off ("keep playing"): a waiting terminate gets NO – the app stays, a logout stops.
pub fn terminate_called_off(app: &AppHandle) {
    let owed = std::mem::replace(&mut TERMINATE.lock().unwrap().owed, false);
    if owed {
        let _ = reply(app, false);
    }
}

/// Quitting is final (the sidecar is stopped). True: a terminate was waiting and now goes on – AppKit ends the
/// process, and the caller must not exit or restart itself. False: none was waiting – the caller exits, and a
/// terminate that comes from now on is cancelled.
pub fn terminate_goes_through(app: &AppHandle) -> bool {
    let mut t = TERMINATE.lock().unwrap();
    if t.owed {
        t.owed = false;
        drop(t);
        // (if the reply can't be sent, the caller exits after all)
        reply(app, true)
    } else {
        t.exiting = true;
        false
    }
}

/// Sends AppKit the answer on the main thread; false if it could not be sent.
fn reply(app: &AppHandle, quit: bool) -> bool {
    let result = app.run_on_main_thread(move || {
        // SAFETY: on the main thread; replyToApplicationShouldTerminate: takes one BOOL.
        unsafe {
            let ns_app: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
            let _: () = msg_send![ns_app, replyToApplicationShouldTerminate: quit];
        }
    });
    if let Err(e) = result {
        eprintln!("[quit] could not answer macOS's quit: {e}");
        return false;
    }
    true
}
