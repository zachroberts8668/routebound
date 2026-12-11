// The Node server as a sidecar (server/sidecar.mjs): starting it, reading its one stdout line, noticing when it
// stops, and stopping it with the app.
//
// The sidecar runs while its stdin is open and exits on its own within 3 s after it closes or after a `ROUTEBOUND_QUIT`
// line on it, so the child is spawned with a stdin pipe (tauri-plugin-shell's CommandChild holds the writing end) and
// kept in AppState for the app's life. If the shell dies, its end of the pipe closes and the sidecar follows.

use std::collections::VecDeque;
use std::path::PathBuf;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Condvar, Mutex};
use std::time::{Duration, Instant};

use serde::Deserialize;
use tauri::async_runtime::Receiver;
use tauri::{AppHandle, Manager};
use tauri_plugin_shell::process::{CommandChild, CommandEvent};
use tauri_plugin_shell::ShellExt;

use crate::paths;

/// The page origin the sidecar tries first (it falls back to a random port when this one is taken).
const PORT: u16 = 47390;
/// How long the sidecar gets to print its ready line.
const READY_TIMEOUT: Duration = Duration::from_secs(20);
/// How long a quitting app waits for the sidecar to exit by itself after its quit line (it tells sync peers it is
/// leaving, bounded at about 2 s) before it is killed.
const EXIT_GRACE: Duration = Duration::from_secs(3);
/// How long a kill of the sidecar's process tree may take before the app quits without waiting for it.
const KILL_WAIT: Duration = Duration::from_secs(5);
/// How many stderr lines a "did not start" message quotes.
const STDERR_TAIL: usize = 12;

/// The shell's state, managed by Tauri (later tasks read it).
#[derive(Default)]
pub struct AppState {
    /// `http://127.0.0.1:<port>` while the sidecar runs.
    pub server_url: Mutex<Option<String>>,
    /// The data folder the sidecar reported (None in `move` / `missing` mode: none is in use).
    pub data_dir: Mutex<Option<PathBuf>>,
    /// The shell's secret for the sidecar's shell-only routes (server.rs), from the ready line.
    pub shell_token: Mutex<Option<String>>,
    /// The running sidecar; dropping it closes its stdin.
    pub child: Mutex<Option<CommandChild>>,
    /// A second launch came while no window was up yet (the sidecar still starting): the first window to open is
    /// brought to the front (main.rs focus_when_ready).
    pub focus_when_ready: AtomicBool,
    /// Set once the app is quitting or relaunching: the sidecar stopping then is expected.
    stopping: AtomicBool,
    /// Set (and signalled) once the sidecar process has exited.
    exited: (Mutex<bool>, Condvar),
}

impl AppState {
    fn mark_exited(&self) {
        *self.exited.0.lock().unwrap() = true;
        self.exited.1.notify_all();
    }

    /// Waits up to `timeout` for the sidecar to exit; true if it did.
    fn wait_exited(&self, timeout: Duration) -> bool {
        let guard = self.exited.0.lock().unwrap();
        let (guard, _) = self.exited.1.wait_timeout_while(guard, timeout, |exited| !*exited).unwrap();
        *guard
    }
}


/// What the shell hears from the sidecar.
pub enum Lifecycle {
    /// It printed its ready line (`SidecarMsg::Ready`).
    Ready { url: String, boot: String, mode: StartMode, data_dir: Option<PathBuf> },
    /// It could not start: its failed line, an early exit or no ready line in time. It is no longer running.
    Failed(String),
    /// It exited after it was ready, while the app runs.
    Stopped,
}

/// Starts the sidecar and reports its lifecycle to `on_event` (from a background task).
pub fn start<F>(app: &AppHandle, on_event: F)
where
    F: Fn(&AppHandle, Lifecycle) + Send + 'static,
{
    match spawn(app) {
        Ok((rx, child)) => {
            *app.state::<AppState>().child.lock().unwrap() = Some(child);
            tauri::async_runtime::spawn(watch(app.clone(), rx, on_event));
        }
        Err(e) => on_event(app, Lifecycle::Failed(format!("Routebound's engine could not be started: {e}"))),
    }
}

/// Stops the sidecar, if it runs. Called when the app exits or relaunches. A `ROUTEBOUND_QUIT` line on its stdin lets
/// it go offline (sync peers hear that we left) and exit by itself; only if it is still there after `EXIT_GRACE` is it
/// killed.
pub fn stop(app: &AppHandle) {
    let state = app.state::<AppState>();
    state.stopping.store(true, Ordering::SeqCst);
    *state.server_url.lock().unwrap() = None;
    let child = state.child.lock().unwrap().take();
    let Some(mut child) = child else { return };
    // The quit line, not closing stdin: closing it means dropping the CommandChild, and with it the shell's hold on
    // the process. Kept, the child can still be killed through its own process handle below. (If the write fails the
    // pipe is gone: the sidecar has exited or no longer reads, and is killed below if it is still there.)
    if let Err(e) = child.write(b"ROUTEBOUND_QUIT\n") {
        eprintln!("[sidecar] could not send the quit line: {e}");
    }
    let started = Instant::now();
    if state.wait_exited(EXIT_GRACE) {
        eprintln!("[sidecar] exited by itself {} ms after the quit line", started.elapsed().as_millis());
    } else {
        eprintln!("[sidecar] still running {} s after the quit line: killing it", EXIT_GRACE.as_secs());
        force_kill(child);
    }
}

/// Tells the sidecar what the player picked in the native open dialog (server/lib/grants.mjs grantPicked): one
/// `ROUTEBOUND_GRANT {paths, folder}` line on its stdin, which only the shell can write to – never the page.
pub fn grant(app: &AppHandle, paths: &[String], folder: bool) {
    let line = format!("ROUTEBOUND_GRANT {}\n", serde_json::json!({ "paths": paths, "folder": folder }));
    if let Some(child) = app.state::<AppState>().child.lock().unwrap().as_mut() {
        if let Err(e) = child.write(line.as_bytes()) {
            eprintln!("[sidecar] could not pass on the picked paths: {e}");
        }
    }
}

/// Runs `f` on a new thread; true if it finished within `limit`. If not, false: the thread is left to finish on its own.
fn run_bounded(f: impl FnOnce() + Send + 'static, limit: Duration) -> bool {
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || {
        f();
        let _ = tx.send(());
    });
    rx.recv_timeout(limit).is_ok()
}

/// Kills the sidecar's whole process tree, waiting at most `KILL_WAIT` for it.
///
/// The sidecar is spawned with `set_process_group(true)` (a job object on Windows, a new process group on Unix), and
/// `CommandChild::kill` terminates that job or group, not just the node process. Guaranteed:
/// - Everything the sidecar started and that stayed in the job or group (the JRE, a native host) is killed with it.
/// - Nothing is found by pid number, so no unrelated process can be hit (the child is ended through its own handle,
///   the job through its job handle, the group by a pgid that can't be reused while the group has members).
/// Not guaranteed: a child that moved itself into another process group or job on purpose escapes.
/// External emulators: on Windows the job also holds the emulators the player started from Routebound (mGBA, melonDS,
/// Azahar; `server/lib/emulator.mjs`), so a force-kill (the sidecar still running after the grace period) closes them
/// too, as `taskkill /T` did before. On macOS and Linux they survive (setsid / `open -a`). A clean quit never gets here
/// (the sidecar exits by itself and ends only its own randomizer and 3DS helpers), so the player keeps the emulator.
///
/// `kill` waits for the exit with no limit of its own, so it runs under `run_bounded`; if it hangs the app quits anyway.
fn force_kill(child: CommandChild) {
    let pid = child.pid();
    let done = run_bounded(
        move || {
            if let Err(e) = child.kill() {
                eprintln!("[sidecar] could not kill pid {pid}: {e}");
            }
        },
        KILL_WAIT,
    );
    if !done {
        eprintln!("[sidecar] killing pid {pid} did not finish within {} s: quitting anyway", KILL_WAIT.as_secs());
    }
}

/// `node <app root>/server/sidecar.mjs '<json>'`, with the bundled Node (bundle.externalBin "binaries/node").
fn spawn(app: &AppHandle) -> Result<(Receiver<CommandEvent>, CommandChild), String> {
    let root = paths::app_root(app).map_err(|e| e.to_string())?;
    let app_data = paths::app_data_dir(app).map_err(|e| e.to_string())?;
    let opts = serde_json::json!({
        "appData": app_data,
        "toolsDir": root.join("tools"),
        "userDirs": paths::user_dirs(app),
        "port": PORT,
        "packaged": !tauri::is_dev(),
    });
    app.shell()
        .sidecar("node")
        .map_err(|e| e.to_string())?
        .args([root.join("server").join("sidecar.mjs").into_os_string(), opts.to_string().into()])
        .current_dir(&root)
        .set_process_group(true)
        .spawn()
        .map_err(|e| e.to_string())
}

/// Waits for the ready line, then for the sidecar to stop. Keeps draining its output all along: the channel is
/// small, and a sidecar whose stderr nobody reads would block on its next log line.
async fn watch<F>(app: AppHandle, mut rx: Receiver<CommandEvent>, on_event: F)
where
    F: Fn(&AppHandle, Lifecycle),
{
    let mut tail: VecDeque<String> = VecDeque::new();
    let deadline = tokio::time::Instant::now() + READY_TIMEOUT;
    let first = loop {
        let event = match tokio::time::timeout_at(deadline, rx.recv()).await {
            Err(_) => break Err("Routebound's engine did not start within 20 seconds.".to_string()),
            Ok(None) => break Err("Routebound's engine stopped before it was ready.".to_string()),
            Ok(Some(event)) => event,
        };
        match event {
            CommandEvent::Stdout(line) => {
                let line = String::from_utf8_lossy(&line);
                match parse_line(&line) {
                    Some(SidecarMsg::Ready { url, boot, shell, mode, data_dir }) => {
                        *app.state::<AppState>().shell_token.lock().unwrap() = Some(shell);
                        break Ok(Lifecycle::Ready { url, boot, mode, data_dir });
                    }
                    Some(SidecarMsg::Failed { message }) => break Err(message),
                    None => eprintln!("[sidecar] {}", line.trim_end()),
                }
            }
            CommandEvent::Stderr(line) => {
                let line = String::from_utf8_lossy(&line).trim_end().to_string();
                eprintln!("[sidecar] {line}");
                if tail.len() == STDERR_TAIL {
                    tail.pop_front();
                }
                tail.push_back(line);
            }
            CommandEvent::Terminated(p) => {
                app.state::<AppState>().mark_exited();
                let tail = Vec::from(tail.clone()).join("\n");
                break Err(format!("Routebound's engine stopped before it was ready (exit code {}).\n\n{tail}", p.code.map_or("none".into(), |c| c.to_string())).trim_end().to_string());
            }
            CommandEvent::Error(e) => eprintln!("[sidecar] {e}"),
            _ => {}
        }
    };

    let state = app.state::<AppState>();
    match first {
        Err(message) => {
            // a sidecar that printed its failed line exits by itself; one that hangs is stopped here
            let child = state.child.lock().unwrap().take();
            if let Some(child) = child {
                force_kill(child);
            }
            if !state.stopping.load(Ordering::SeqCst) {
                on_event(&app, Lifecycle::Failed(message));
            }
            return;
        }
        Ok(ready) => {
            if let Lifecycle::Ready { url, data_dir, .. } = &ready {
                *state.server_url.lock().unwrap() = Some(url.clone());
                *state.data_dir.lock().unwrap() = data_dir.clone();
            }
            on_event(&app, ready);
        }
    }

    while let Some(event) = rx.recv().await {
        match event {
            CommandEvent::Stdout(line) | CommandEvent::Stderr(line) => {
                eprintln!("[sidecar] {}", String::from_utf8_lossy(&line).trim_end())
            }
            CommandEvent::Error(e) => eprintln!("[sidecar] {e}"),
            CommandEvent::Terminated(p) => {
                eprintln!("[sidecar] exited (code {:?})", p.code);
                state.mark_exited();
                break;
            }
            _ => {}
        }
    }
    state.mark_exited(); // (also when the channel closed without a Terminated event)
    if !state.stopping.load(Ordering::SeqCst) {
        state.child.lock().unwrap().take(); // (already gone; this closes our end of its stdin)
        *state.server_url.lock().unwrap() = None;
        on_event(&app, Lifecycle::Stopped);
    }
}

/// How the sidecar started (server/lib/datamove.mjs `startMode`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StartMode {
    Normal,
    Move,
    Missing,
}

/// The one stdout line the sidecar prints: `ROUTEBOUND_READY {…}` or `ROUTEBOUND_FAILED {…}`.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SidecarMsg {
    Ready { url: String, boot: String, shell: String, mode: StartMode, data_dir: Option<PathBuf> },
    Failed { message: String },
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct ReadyJson {
    url: String,
    boot: String,
    shell: String,
    mode: String,
    data_dir: String,
}

#[derive(Deserialize)]
struct FailedJson {
    message: String,
}

/// Reads one stdout line. Anything that isn't a well-formed ready or failed line is `None`.
pub fn parse_line(line: &str) -> Option<SidecarMsg> {
    let line = line.trim_end_matches(['\r', '\n']);
    if let Some(json) = line.strip_prefix("ROUTEBOUND_READY ") {
        let r: ReadyJson = serde_json::from_str(json).ok()?;
        let mode = match r.mode.as_str() {
            "normal" => StartMode::Normal,
            "move" => StartMode::Move,
            "missing" => StartMode::Missing,
            _ => return None,
        };
        if !is_loopback_url(&r.url) || r.boot.is_empty() || r.shell.is_empty() {
            return None;
        }
        // (move / missing mode: no data folder in use – None, never an empty path)
        let data_dir = (!r.data_dir.is_empty()).then(|| PathBuf::from(r.data_dir));
        return Some(SidecarMsg::Ready { url: r.url, boot: r.boot, shell: r.shell, mode, data_dir });
    }
    if let Some(json) = line.strip_prefix("ROUTEBOUND_FAILED ") {
        let f: FailedJson = serde_json::from_str(json).ok()?;
        return Some(SidecarMsg::Failed { message: f.message });
    }
    None
}

/// Only `http://127.0.0.1:<port>` (port 1–65535, digits only, nothing after it): the window opens this url.
fn is_loopback_url(url: &str) -> bool {
    let Some(port) = url.strip_prefix("http://127.0.0.1:") else { return false };
    !port.is_empty() && port.len() <= 5 && port.bytes().all(|b| b.is_ascii_digit()) && matches!(port.parse::<u32>(), Ok(1..=65535))
}

#[cfg(test)]
mod tests {
    use super::*;

    // a real ready line from server/sidecar.mjs (Tasks 2 and 6), with a Windows data folder
    const READY: &str = r#"ROUTEBOUND_READY {"url":"http://127.0.0.1:47390","boot":"wwBmYNjRSvlAHRpYmUm02Yveuzthog3L","shell":"q3Kx9Vd0mNcY2bA7tRzE1uLpWf8hGsJi","mode":"normal","dataDir":"C:\\Users\\Zach\\AppData\\Roaming\\Routebound"}"#;

    #[test]
    fn parses_ready() {
        assert_eq!(
            parse_line(READY),
            Some(SidecarMsg::Ready {
                url: "http://127.0.0.1:47390".into(),
                boot: "wwBmYNjRSvlAHRpYmUm02Yveuzthog3L".into(),
                shell: "q3Kx9Vd0mNcY2bA7tRzE1uLpWf8hGsJi".into(),
                mode: StartMode::Normal,
                data_dir: Some(PathBuf::from(r"C:\Users\Zach\AppData\Roaming\Routebound")),
            })
        );
        // the line as it comes off the pipe, with its line ending
        assert!(matches!(parse_line(&format!("{READY}\r\n")), Some(SidecarMsg::Ready { .. })));
        // the other modes
        let mv = READY.replace(r#""mode":"normal""#, r#""mode":"move""#);
        assert!(matches!(parse_line(&mv), Some(SidecarMsg::Ready { mode: StartMode::Move, .. })));
        let missing = READY.replace(r#""mode":"normal""#, r#""mode":"missing""#).replace(r#"C:\\Users\\Zach\\AppData\\Roaming\\Routebound"#, "");
        // no data folder in use (move / missing mode): None, not an empty path
        assert!(matches!(parse_line(&missing), Some(SidecarMsg::Ready { mode: StartMode::Missing, data_dir: None, .. })));
    }

    #[test]
    fn parses_failed() {
        assert_eq!(
            parse_line(r#"ROUTEBOUND_FAILED {"message":"bad argument (expected a JSON object with appData): appData missing"}"#),
            Some(SidecarMsg::Failed { message: "bad argument (expected a JSON object with appData): appData missing".into() })
        );
    }

    #[test]
    fn ignores_other_stdout() {
        assert_eq!(parse_line("  Routebound is running…"), None);
        assert_eq!(parse_line(""), None);
        assert_eq!(parse_line("ROUTEBOUND_READY not json"), None);
        assert_eq!(parse_line(&READY.replace(r#""mode":"normal""#, r#""mode":"other""#)), None);
        assert_eq!(parse_line(&READY.replace(r#""boot":"wwBmYNjRSvlAHRpYmUm02Yveuzthog3L""#, r#""boot":"""#)), None);
        // the shell's token is required
        assert_eq!(parse_line(&READY.replace(r#""shell":"q3Kx9Vd0mNcY2bA7tRzE1uLpWf8hGsJi""#, r#""shell":"""#)), None);
        assert_eq!(parse_line(&READY.replace(r#""shell":"q3Kx9Vd0mNcY2bA7tRzE1uLpWf8hGsJi","#, "")), None);
    }

    #[test]
    fn rejects_non_loopback_url() {
        for url in [
            "http://evil.example",
            "http://127.0.0.1",
            "http://127.0.0.1:",
            "http://127.0.0.1:0",
            "http://127.0.0.1:65536",
            "http://127.0.0.1:47390/",
            "http://127.0.0.1:47390@evil.example",
            "https://127.0.0.1:47390",
            "http://localhost:47390",
            "http://127.0.0.1:+80",
        ] {
            let line = READY.replace("http://127.0.0.1:47390", url);
            assert_eq!(parse_line(&line), None, "{url}");
        }
    }

    #[test]
    fn run_bounded_returns_true_when_done() {
        assert!(run_bounded(|| {}, Duration::from_secs(1)));
    }

    #[test]
    fn run_bounded_gives_up_on_a_hang() {
        let started = Instant::now();
        assert!(!run_bounded(|| std::thread::sleep(Duration::from_secs(10)), Duration::from_millis(100)));
        assert!(started.elapsed() < Duration::from_secs(1));
    }
}
