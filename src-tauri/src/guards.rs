// What window.sls may ask the shell to open or show – the rules of the Electron shell, ported:
// openExternal as electron/guards.mjs safeExternalUrl, reveal as electron/main.mjs's 'reveal' handler.
// Pure functions, tested below with the cases of test/guards.test.mjs.

use tauri::Url;

/// The longest URL or path the page may hand in (in UTF-16 units, as JavaScript's `length`).
const MAX_LEN: usize = 4096;

/// The URL to hand to the system browser, or None: only https:, never with a user name or password.
pub fn safe_external_url(url: Option<&str>) -> Option<String> {
    let url = url?;
    if js_len(url) > MAX_LEN {
        return None;
    }
    // the WHATWG URL parser, as `new URL()` in the page ('https://' with no host fails here too)
    let u = Url::parse(url).ok()?;
    if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() || u.host_str().map_or(true, str::is_empty) {
        return None;
    }
    Some(u.into())
}

/// May `path` be shown in the file manager? An absolute local path of this platform – no network or device paths
/// (`\\server\…`, `\\?\…`, `\\.\…`): showing one would make Windows contact that server or open a device.
pub fn reveal_allowed(path: Option<&str>) -> bool {
    reveal_allowed_on(path, cfg!(windows))
}

fn reveal_allowed_on(path: Option<&str>, windows: bool) -> bool {
    let Some(path) = path else { return false };
    let sep = |c: u8| c == b'/' || (windows && c == b'\\');
    let b = path.as_bytes();
    // Node's path.isAbsolute: '/…' on POSIX; on Windows '\…', '/…' or a drive letter and a separator ('C:\…')
    let absolute = match b {
        [c, ..] if sep(*c) => true,
        [d, b':', c, ..] if windows && d.is_ascii_alphabetic() && sep(*c) => true,
        _ => false,
    };
    let network_or_device = b.len() >= 2 && (b[0] == b'/' || b[0] == b'\\') && (b[1] == b'/' || b[1] == b'\\');
    js_len(path) < MAX_LEN && absolute && !network_or_device && !path.contains('\0')
}

/// A string's length as JavaScript counts it (UTF-16 code units).
fn js_len(s: &str) -> usize {
    s.encode_utf16().count()
}

#[cfg(test)]
mod tests {
    use super::*;

    // test/guards.test.mjs › 'safeExternalUrl only passes https without credentials'
    #[test]
    fn safe_external_url_only_passes_https_without_credentials() {
        assert_eq!(safe_external_url(Some("https://github.com/x/y")).as_deref(), Some("https://github.com/x/y"));
        let long = format!("https://example.com/{}", "a".repeat(5000));
        for bad in [
            "http://example.com/",
            "file:///Applications/Calculator.app",
            "smb://evil/share",
            "javascript:alert(1)",
            "https://user:pw@example.com/",
            "https://user@example.com/",
            "ftp://x/",
            "x-apple.systempreferences:",
            "https://",
            long.as_str(),
        ] {
            assert_eq!(safe_external_url(Some(bad)), None, "{}", &bad[..bad.len().min(60)]);
        }
        // 42 and null in the JavaScript test: not a string
        assert_eq!(safe_external_url(None), None);
    }

    #[test]
    fn safe_external_url_answers_the_normalized_href() {
        // as `new URL(url).href`: the host lower-cased, an empty path becomes '/'
        assert_eq!(safe_external_url(Some("https://GitHub.com")).as_deref(), Some("https://github.com/"));
        // exactly 4096 is still fine, 4097 is not
        let at = format!("https://e.com/{}", "a".repeat(4096 - "https://e.com/".len()));
        assert!(safe_external_url(Some(&at)).is_some());
        assert!(safe_external_url(Some(&format!("{at}a"))).is_none());
    }

    // electron/main.mjs › handle('reveal'): typeof string, length < 4096, isAbsolute, not // or \\ first, no NUL
    #[test]
    fn reveal_windows_paths() {
        for ok in [
            r"C:\Users\Ana\AppData\Roaming\Routebound\Library",
            r"C:\Users\Ana\Library\Emerald.gba",
            "C:/Users/Ana/Library",
            r"D:\Games\ROMs",
            r"\Users\Ana\Library", // rooted on the current drive: Node's win32 isAbsolute says yes
        ] {
            assert!(reveal_allowed_on(Some(ok), true), "{ok}");
        }
        for bad in [
            r"\\server\share\x.gba",
            r"\\?\C:\Users\Ana",
            r"\\.\PhysicalDrive0",
            "//server/share",
            r"/\server\share",
            r"Library\Emerald.gba",
            "C:Library",
            "Emerald.gba",
            "",
            "C:\\Users\0\\x",
        ] {
            assert!(!reveal_allowed_on(Some(bad), true), "{bad:?}");
        }
        assert!(!reveal_allowed_on(None, true));
    }

    #[test]
    fn reveal_posix_paths() {
        for ok in ["/Users/ana/Library", "/home/deck/.config/Routebound/Library/Emerald.gba", "/"] {
            assert!(reveal_allowed_on(Some(ok), false), "{ok}");
        }
        for bad in [
            "//server/share",
            r"C:\Users\Ana",
            "Library/Emerald.gba",
            "./x",
            "~/Library",
            "",
            "/Users/ana\0/x",
        ] {
            assert!(!reveal_allowed_on(Some(bad), false), "{bad:?}");
        }
        assert!(!reveal_allowed_on(None, false));
    }

    #[test]
    fn reveal_length_limit() {
        let at = format!("/{}", "a".repeat(4094)); // 4095 < 4096
        assert!(reveal_allowed_on(Some(&at), false));
        assert!(!reveal_allowed_on(Some(&format!("{at}a")), false)); // 4096
    }
}
