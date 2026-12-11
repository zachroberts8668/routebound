// The shell's requests to the sidecar's shell-only routes (server/sidecar.mjs): the data folder in a normal start, the
// maintenance API (server/lib/maintenanceapi.mjs) in a move / missing start – with the shell's token from the ready
// line (header x-routebound-shell), which only the shell has. Plain HTTP/1.0 over the loopback socket: the sidecar
// answers and closes the connection (no chunked bodies), so no HTTP client crate is needed.

use std::io::{BufRead, BufReader, Read, Write};
use std::net::{SocketAddr, TcpStream};
use std::time::Duration;

use serde_json::Value;
use tauri::{AppHandle, Manager};

use crate::sidecar::AppState;

/// How long a quick route may take to answer (the sidecar's shell routes that do no work on the data folder's files): a
/// sidecar that is alive but stuck holds the caller up only this long.
pub const QUICK_TIMEOUT: Duration = Duration::from_secs(10);
/// How long a route may take whose work grows with the data folder: pick's check counts every file in it, remove-old
/// deletes the old folder.
pub const LONG_TIMEOUT: Duration = Duration::from_secs(120);
/// How long a config.json patch may take (windows.rs patch_config): the quit waits for it, so a sidecar that is alive
/// but stuck holds the quit up only this long.
pub const CONFIG_TIMEOUT: Duration = Duration::from_secs(2);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(5);
/// The largest answer read (the shell's routes answer a few KB).
const MAX_BODY: u64 = 4 << 20;

/// The sidecar's address ("127.0.0.1:<port>") and the shell's token, while it runs.
fn target(app: &AppHandle) -> Result<(String, String), String> {
    let state = app.state::<AppState>();
    let url = state.server_url.lock().unwrap().clone().ok_or("Routebound's engine is not running")?;
    let token = state.shell_token.lock().unwrap().clone().ok_or("Routebound's engine is not running")?;
    // (sidecar.rs accepts only http://127.0.0.1:<port>)
    let addr = url.strip_prefix("http://").ok_or("bad engine address")?.to_string();
    Ok((addr, token))
}

/// The request as it goes on the wire.
pub fn request_text(method: &str, path: &str, addr: &str, token: &str, body: &str) -> String {
    format!(
        "{method} {path} HTTP/1.0\r\nHost: {addr}\r\nx-routebound-shell: {token}\r\nx-soullink: 1\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{body}",
        body.len()
    )
}

/// The status code of a status line ("HTTP/1.1 200 OK").
pub fn parse_status(line: &str) -> Option<u16> {
    let mut parts = line.split_whitespace();
    if !parts.next()?.starts_with("HTTP/") {
        return None;
    }
    parts.next()?.parse().ok()
}

/// Sends the request; → the status and the reader at the start of the body. `read_timeout` None: wait for ever (events).
fn open(app: &AppHandle, method: &str, path: &str, body: Option<&Value>, read_timeout: Option<Duration>) -> Result<(u16, BufReader<TcpStream>), String> {
    let (addr, token) = target(app)?;
    open_at(&addr, &token, method, path, body, read_timeout)
}

/// open() to a given address with a given token.
fn open_at(addr: &str, token: &str, method: &str, path: &str, body: Option<&Value>, read_timeout: Option<Duration>) -> Result<(u16, BufReader<TcpStream>), String> {
    let sock: SocketAddr = addr.parse().map_err(|e| format!("bad engine address: {e}"))?;
    let mut stream = TcpStream::connect_timeout(&sock, CONNECT_TIMEOUT).map_err(|e| format!("can't reach Routebound's engine: {e}"))?;
    stream.set_read_timeout(read_timeout).map_err(|e| e.to_string())?;
    stream.set_write_timeout(Some(CONNECT_TIMEOUT)).map_err(|e| e.to_string())?;
    let body = body.map(Value::to_string).unwrap_or_default();
    stream.write_all(request_text(method, path, addr, token, &body).as_bytes()).map_err(|e| e.to_string())?;
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line).map_err(|e| e.to_string())?;
    let status = parse_status(&line).ok_or_else(|| format!("bad answer from Routebound's engine: {}", line.trim_end()))?;
    // the headers, up to the empty line
    loop {
        line.clear();
        if reader.read_line(&mut line).map_err(|e| e.to_string())? == 0 || line.trim_end().is_empty() {
            break;
        }
    }
    Ok((status, reader))
}

/// The one route table: how long the sidecar may take to answer `path`. Only the routes that work on the data folder's
/// files are long.
///
/// `/move/action` stays QUICK on purpose, although stop/cancel/keepOld can take longer on a huge folder: the sidecar
/// finishes the stop whether or not this call waits, the relaunch arrives over the SSE stream, and a timeout here is
/// only logged by the shell – nothing depends on the answer.
fn timeout_for(path: &str) -> Duration {
    match path {
        "/__shell/data-folder/pick" | "/__shell/data-folder/remove-old" => LONG_TIMEOUT,
        _ => QUICK_TIMEOUT,
    }
}

/// One request, its JSON answer (blocking), with its own limit on how long the answer may take. A status other than 2xx
/// is an error with the answer's text.
pub(crate) fn call_with_timeout(app: &AppHandle, method: &str, path: &str, body: Option<&Value>, read_timeout: Duration) -> Result<Value, String> {
    let (addr, token) = target(app)?;
    call_at(&addr, &token, method, path, body, read_timeout)
}

/// call() to a given address with a given token.
fn call_at(addr: &str, token: &str, method: &str, path: &str, body: Option<&Value>, read_timeout: Duration) -> Result<Value, String> {
    let (status, reader) = open_at(addr, token, method, path, body, Some(read_timeout))?;
    let mut text = String::new();
    reader.take(MAX_BODY).read_to_string(&mut text).map_err(|e| e.to_string())?;
    if !(200..300).contains(&status) {
        let detail = serde_json::from_str::<Value>(&text).ok().and_then(|v| v.get("error").and_then(Value::as_str).map(str::to_string)).unwrap_or(text);
        return Err(format!("{method} {path}: {status} {detail}"));
    }
    serde_json::from_str(&text).map_err(|e| format!("{method} {path}: bad JSON ({e})"))
}

/// GET `path` → its JSON answer (off the async runtime's threads).
pub async fn get(app: &AppHandle, path: &str) -> Result<Value, String> {
    let (app, path) = (app.clone(), path.to_string());
    tauri::async_runtime::spawn_blocking(move || call_with_timeout(&app, "GET", &path, None, timeout_for(&path))).await.map_err(|e| e.to_string())?
}

/// POST `body` to `path` → its JSON answer.
pub async fn post(app: &AppHandle, path: &str, body: Value) -> Result<Value, String> {
    let (app, path) = (app.clone(), path.to_string());
    tauri::async_runtime::spawn_blocking(move || call_with_timeout(&app, "POST", &path, Some(&body), timeout_for(&path))).await.map_err(|e| e.to_string())?
}

/// Server-sent events of `path`: `on` gets each event's data (JSON) until the stream ends (blocking – its own thread).
pub fn events(app: &AppHandle, path: &str, mut on: impl FnMut(Value)) -> Result<(), String> {
    let (status, mut reader) = open(app, "GET", path, None, None)?;
    if status != 200 {
        return Err(format!("GET {path}: {status}"));
    }
    let mut sse = Sse::default();
    let mut line = String::new();
    loop {
        line.clear();
        if reader.read_line(&mut line).map_err(|e| e.to_string())? == 0 {
            return Ok(());
        }
        if let Some(data) = sse.feed(&line) {
            match serde_json::from_str(&data) {
                Ok(v) => on(v),
                Err(e) => eprintln!("[server] bad event from {path}: {e}"),
            }
        }
    }
}

/// Reads server-sent events line by line: an event's data comes out at the empty line that ends it.
#[derive(Default)]
pub struct Sse {
    data: Vec<String>,
}

impl Sse {
    pub fn feed(&mut self, line: &str) -> Option<String> {
        let line = line.trim_end_matches(['\r', '\n']);
        if line.is_empty() {
            return (!self.data.is_empty()).then(|| std::mem::take(&mut self.data).join("\n"));
        }
        if let Some(d) = line.strip_prefix("data:") {
            self.data.push(d.strip_prefix(' ').unwrap_or(d).to_string());
        }
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn request_carries_the_token_and_the_body() {
        let r = request_text("POST", "/move/action", "127.0.0.1:47390", "tok", r#"{"name":"retry"}"#);
        assert!(r.starts_with("POST /move/action HTTP/1.0\r\nHost: 127.0.0.1:47390\r\n"));
        assert!(r.contains("\r\nx-routebound-shell: tok\r\n"));
        assert!(r.contains("\r\nx-soullink: 1\r\n"));
        assert!(r.ends_with("Content-Length: 16\r\n\r\n{\"name\":\"retry\"}"));
    }

    #[test]
    fn config_patch_request_names_the_route() {
        let body = r#"{"key":"overviewBounds","value":{"x":1}}"#;
        let r = request_text("POST", "/__shell/config", "127.0.0.1:47390", "tok", body);
        assert!(r.starts_with("POST /__shell/config HTTP/1.0\r\n"));
        assert!(r.contains("\r\nx-routebound-shell: tok\r\n"));
        assert!(r.ends_with(&format!("\r\n\r\n{body}")));
    }

    // a sidecar that is alive but doesn't answer holds a short-timeout call only that long
    #[test]
    fn a_silent_engine_runs_into_the_read_timeout() {
        let listener = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
        let addr = listener.local_addr().unwrap().to_string();
        let held = std::thread::spawn(move || listener.accept().map(|(conn, _)| conn)); // accepted, never answered
        let started = std::time::Instant::now();
        let r = call_at(&addr, "tok", "POST", "/__shell/config", Some(&serde_json::json!({ "key": "x" })), Duration::from_millis(300));
        assert!(r.is_err(), "{r:?}");
        assert!(started.elapsed() < Duration::from_secs(5), "{:?}", started.elapsed());
        drop(held.join());
    }

    #[test]
    fn quick_timeout_is_ten_seconds() {
        assert_eq!(QUICK_TIMEOUT, Duration::from_secs(10));
        assert_eq!(LONG_TIMEOUT, Duration::from_secs(120));
    }

    #[test]
    fn long_routes_are_only_the_slow_ones() {
        // remove-old deletes a whole folder; pick's check walks the data folder (planCopy)
        assert_eq!(timeout_for("/__shell/data-folder/remove-old"), LONG_TIMEOUT);
        assert_eq!(timeout_for("/__shell/data-folder/pick"), LONG_TIMEOUT);
        for p in ["/__shell/data-folder", "/__shell/data-folder/apply", "/__shell/data-folder/unapply", "/move/state", "/move/action"] {
            assert_eq!(timeout_for(p), QUICK_TIMEOUT, "{p}");
        }
    }

    #[test]
    fn status_lines() {
        assert_eq!(parse_status("HTTP/1.1 200 OK\r\n"), Some(200));
        assert_eq!(parse_status("HTTP/1.0 403 Forbidden"), Some(403));
        assert_eq!(parse_status("hello 200"), None);
        assert_eq!(parse_status(""), None);
    }

    #[test]
    fn sse_events() {
        let mut s = Sse::default();
        assert_eq!(s.feed("data: {\"kind\":\"work\"}\n"), None);
        assert_eq!(s.feed("\n").as_deref(), Some("{\"kind\":\"work\"}"));
        assert_eq!(s.feed("\r\n"), None, "no data, no event");
        assert_eq!(s.feed(": a comment\n"), None);
        assert_eq!(s.feed("retry: 2000\n"), None);
        s.feed("data:a\r\n");
        s.feed("data: b\r\n");
        assert_eq!(s.feed("\r\n").as_deref(), Some("a\nb"));
    }
}
