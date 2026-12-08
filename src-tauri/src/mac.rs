// macOS: the game keeps running while the window is covered (docs/phase1-spike.md item 6). WKWebView throttles a
// page whose window it sees as occluded – after about a minute covered, requestAnimationFrame drops to 30 fps and
// timers to 1 Hz – and Tauri's backgroundThrottling and NSAppSleepDisabled don't change that. Two things do:
//   - WKWebView's private `_setWindowOcclusionDetectionEnabled:` NO: the page no longer hears that its window is
//     covered. Asked through respondsToSelector first, so a WebKit without it just keeps its throttling;
//   - one NSProcessInfo activity (user initiated allowing idle system sleep, latency critical) for the app's
//     lifetime: no App Nap, no timer coalescing for the app; the Mac may still idle-sleep.
// A minimized or hidden window still stops the page (docs/phase1-results.md › "Known differences").

use std::sync::OnceLock;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObjectProtocol, ProtocolObject};
use objc2::{msg_send, sel};
use objc2_foundation::{NSActivityOptions, NSProcessInfo, NSString};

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
        // (allowing idle sleep: the Mac still sleeps when nobody uses it – the activity only stops App Nap and throttling)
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
