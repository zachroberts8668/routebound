// The native menu (electron/main.mjs buildMenu): the same items and shortcuts, in the UI language once the page sends
// its labels (sls.setMenuLabels). macOS gets the usual app menu; Windows and Linux carry the same menu without a
// visible menu bar (windows.rs hides it), so there it only carries the keyboard shortcuts – Settings and Quit move
// into File. Clicks reach the page as sls.on('menu' | 'navigate' | 'emu') events.
//
// Electron also shows the emulator's and the interface size's keys next to their items without taking those keys
// from the page (registerAccelerator: false). A Tauri menu item's accelerator always takes its key, so those items
// have none here: the page keeps handling the keys itself.

use std::sync::Mutex;

use serde_json::Value;
use tauri::menu::{IsMenuItem, Menu, MenuEvent, MenuItem, MenuItemBuilder, PredefinedMenuItem, Submenu, HELP_SUBMENU_ID, WINDOW_SUBMENU_ID};
use tauri::{AppHandle, Manager, Wry};

use crate::{lifecycle, windows};

/// The longest label the page may set (electron/main.mjs: 80).
const LABEL_MAX: usize = 80;

/// The menu's items whose label the page sets: (label key, English fallback, item).
#[derive(Default)]
pub struct MenuState {
    labeled: Mutex<Vec<(&'static str, &'static str, Labeled)>>,
}

#[derive(Clone)]
enum Labeled {
    Item(MenuItem<Wry>),
    Sub(Submenu<Wry>),
}

/// Builds the menu items and remembers which label each takes.
struct Builder<'a> {
    app: &'a AppHandle,
    labeled: Vec<(&'static str, &'static str, Labeled)>,
}

impl Builder<'_> {
    fn item(&mut self, id: &str, label_key: &'static str, fallback: &'static str) -> tauri::Result<MenuItem<Wry>> {
        let mut b = MenuItemBuilder::with_id(id, fallback);
        if let Some(a) = key(id) {
            b = b.accelerator(a);
        }
        let item = b.build(self.app)?;
        self.labeled.push((label_key, fallback, Labeled::Item(item.clone())));
        Ok(item)
    }

    fn sub(&mut self, key: &'static str, fallback: &'static str, items: &[&dyn IsMenuItem<Wry>]) -> tauri::Result<Submenu<Wry>> {
        let sub = Submenu::with_items(self.app, fallback, true, items)?;
        self.labeled.push((key, fallback, Labeled::Sub(sub.clone())));
        Ok(sub)
    }

    fn sep(&self) -> tauri::Result<PredefinedMenuItem<Wry>> {
        PredefinedMenuItem::separator(self.app)
    }
}

const MAC: bool = cfg!(target_os = "macos");
const WIN: bool = cfg!(windows);

/// The menu items that take a key: (item id, accelerator) – electron/main.mjs's registered accelerators. Also the keys
/// Windows' webview hands to the menu (`hook_webview_keys`).
const KEYS: &[(&str, &str)] = &[
    ("nav:settings", "CmdOrCtrl+,"),
    ("menu:add-games", "CmdOrCtrl+O"),
    ("nav:library", "CmdOrCtrl+1"),
    ("nav:soullink", "CmdOrCtrl+2"),
    ("nav:nuzlocke", "CmdOrCtrl+3"),
    ("nav:link", "CmdOrCtrl+4"),
    ("nav:stream", "CmdOrCtrl+5"),
    ("menu:shortcuts", "CmdOrCtrl+/"),
    ("app:fullscreen", if MAC { "Ctrl+Cmd+F" } else { "F11" }),
    // Windows: no Ctrl+Q (as Electron's Quit there)
    ("app:quit", if WIN { "" } else if MAC { "Cmd+Q" } else { "Ctrl+Q" }),
    ("dev:tools", if MAC { "Alt+Cmd+I" } else { "Ctrl+Shift+I" }),
    ("dev:reload", "CmdOrCtrl+R"),
];

/// The accelerator of menu item `id`, if it has one.
fn key(id: &str) -> Option<&'static str> {
    KEYS.iter().find(|(i, a)| *i == id && !a.is_empty()).map(|(_, a)| *a)
}

/// Sets the app menu (at start, in English until the page sends its labels).
pub fn install(app: &AppHandle) -> tauri::Result<()> {
    let mut b = Builder { app, labeled: Vec::new() };
    let settings = b.item("nav:settings", "settings", "Settings …")?;
    let mut top: Vec<Box<dyn IsMenuItem<Wry>>> = Vec::new();

    if MAC {
        let s1 = b.sep()?;
        let s2 = b.sep()?;
        let s3 = b.sep()?;
        let about = PredefinedMenuItem::about(app, None, None)?;
        let hide = PredefinedMenuItem::hide(app, None)?;
        let hide_others = PredefinedMenuItem::hide_others(app, None)?;
        let show_all = PredefinedMenuItem::show_all(app, None)?;
        // (its own item, not the predefined one: Quit goes through the unsaved-progress question)
        let quit = MenuItemBuilder::with_id("app:quit", "Quit Routebound").accelerator(key("app:quit").unwrap_or_default()).build(app)?;
        let items: [&dyn IsMenuItem<Wry>; 9] = [&about, &s1, &settings, &s2, &hide, &hide_others, &show_all, &s3, &quit];
        top.push(Box::new(Submenu::with_items(app, "Routebound", true, &items)?));
    }

    let add_games = b.item("menu:add-games", "addGames", "Add games …")?;
    let reveal_label = if MAC {
        "Show library folder in Finder"
    } else if WIN {
        "Show library folder in Explorer"
    } else {
        "Show library folder in the file manager"
    };
    let reveal = b.item("menu:reveal-library", "revealLibrary", reveal_label)?;
    let f1 = b.sep()?;
    let file = if MAC {
        // ⌘W closes the window – through the same question as its close button
        let close = PredefinedMenuItem::close_window(app, None)?;
        b.sub("file", "File", &[&add_games, &reveal, &f1, &close])?
    } else {
        // Windows: no Ctrl+W (it would close the window and with it the app; Alt+F4 does that the Windows way), no
        // Ctrl+Q (as Electron's Quit there); Linux: Ctrl+Q
        let quit = b.item("app:quit", "quit", "Quit")?;
        let f2 = b.sep()?;
        b.sub("file", "File", &[&add_games, &reveal, &f1, &settings, &f2, &quit])?
    };
    top.push(Box::new(file));

    if MAC {
        // the system webview's copy and paste need the Edit menu's items on macOS (elsewhere the webview handles the keys)
        let (s1, s2) = (b.sep()?, b.sep()?);
        let items: [&dyn IsMenuItem<Wry>; 8] = [
            &PredefinedMenuItem::undo(app, None)?,
            &PredefinedMenuItem::redo(app, None)?,
            &s1,
            &PredefinedMenuItem::cut(app, None)?,
            &PredefinedMenuItem::copy(app, None)?,
            &PredefinedMenuItem::paste(app, None)?,
            &s2,
            &PredefinedMenuItem::select_all(app, None)?,
        ];
        top.push(Box::new(Submenu::with_items(app, "Edit", true, &items)?));
    }

    // the interface size: the page handles ⌘+ / ⌘− / ⌘0 itself (a game's own shortcut on the same key goes first)
    let ui_in = b.item("menu:ui-in", "uiBigger", "Bigger interface")?;
    let ui_out = b.item("menu:ui-out", "uiSmaller", "Smaller interface")?;
    let ui_reset = b.item("menu:ui-reset", "uiReset", "Interface at 100 %")?;
    top.push(Box::new(b.sub("view", "View", &[&ui_in, &ui_out, &ui_reset])?));

    let library = b.item("nav:library", "library", "Library")?;
    let soullink = b.item("nav:soullink", "soullink", "SoulLink")?;
    let nuzlocke = b.item("nav:nuzlocke", "nuzlocke", "Nuzlocke")?;
    let link = b.item("nav:link", "link", "Connection")?;
    let stream = b.item("nav:stream", "stream", "Stream")?;
    top.push(Box::new(b.sub("go", "Go", &[&library, &soullink, &nuzlocke, &link, &stream])?));

    // the emulator's keys are the player's (Settings › Controls) and the page's: no accelerators here
    let pause = b.item("emu:pause", "pause", "Pause / resume")?;
    let turbo = b.item("emu:turbo", "turbo", "Toggle turbo")?;
    let faster = b.item("emu:faster", "faster", "Faster")?;
    let slower = b.item("emu:slower", "slower", "Slower")?;
    let e1 = b.sep()?;
    let quicksave = b.item("emu:quicksave", "quicksave", "Quick save")?;
    let quickload = b.item("emu:quickload", "quickload", "Quick load")?;
    let screenshot = b.item("emu:screenshot", "screenshot", "Screenshot")?;
    let mute = b.item("emu:mute", "mute", "Sound on/off")?;
    let e2 = b.sep()?;
    let fullscreen = b.item("app:fullscreen", "fullscreen", "Fullscreen")?;
    top.push(Box::new(b.sub(
        "emulator",
        "Emulator",
        &[&pause, &turbo, &faster, &slower, &e1, &quicksave, &quickload, &screenshot, &mute, &e2, &fullscreen],
    )?));

    if MAC {
        let s = b.sep()?;
        let items: [&dyn IsMenuItem<Wry>; 4] = [
            &PredefinedMenuItem::minimize(app, None)?,
            &PredefinedMenuItem::maximize(app, None)?,
            &s,
            &PredefinedMenuItem::bring_all_to_front(app, None)?,
        ];
        top.push(Box::new(Submenu::with_id_and_items(app, WINDOW_SUBMENU_ID, "Window", true, &items)?));
    }

    let shortcuts = b.item("menu:shortcuts", "shortcuts", "Keyboard shortcuts")?;
    let guide = b.item("nav:guide", "guide", "Guide")?;
    let mut help: Vec<Box<dyn IsMenuItem<Wry>>> = vec![Box::new(shortcuts), Box::new(guide)];
    if tauri::is_dev() {
        help.push(Box::new(b.sep()?));
        help.push(Box::new(MenuItemBuilder::with_id("dev:tools", "Toggle Developer Tools").accelerator(key("dev:tools").unwrap_or_default()).build(app)?));
        help.push(Box::new(MenuItemBuilder::with_id("dev:reload", "Reload").accelerator(key("dev:reload").unwrap_or_default()).build(app)?));
    }
    let help_refs: Vec<&dyn IsMenuItem<Wry>> = help.iter().map(|i| i.as_ref()).collect();
    top.push(Box::new(Submenu::with_id_and_items(app, HELP_SUBMENU_ID, "Help", true, &help_refs)?));

    let top_refs: Vec<&dyn IsMenuItem<Wry>> = top.iter().map(|i| i.as_ref()).collect();
    app.set_menu(Menu::with_items(app, &top_refs)?)?;
    *app.state::<MenuState>().labeled.lock().unwrap() = b.labeled;
    Ok(())
}

/// The label for `key` from the page's labels (a non-empty string, at most 80 characters), else the fallback.
fn label(labels: Option<&Value>, key: &str, fallback: &str) -> String {
    match labels.and_then(|l| l.get(key)).and_then(Value::as_str) {
        Some(s) if !s.is_empty() => lifecycle::js_slice(s, LABEL_MAX),
        _ => fallback.to_string(),
    }
}

/// sls.setMenuLabels(labels): the menu in the UI language.
pub fn set_labels(app: &AppHandle, labels: Option<&Value>) {
    let labels = labels.filter(|l| l.is_object());
    let Some(labels) = labels else { return };
    // (the items cloned out: no lock while set_text waits for the main thread)
    let items: Vec<(&'static str, String, Labeled)> = app
        .state::<MenuState>()
        .labeled
        .lock()
        .unwrap()
        .iter()
        .map(|(key, fallback, item)| (*key, label(Some(labels), key, fallback), item.clone()))
        .collect();
    for (key, text, item) in items {
        let result = match item {
            Labeled::Item(i) => i.set_text(text),
            Labeled::Sub(s) => s.set_text(text),
        };
        if let Err(e) = result {
            eprintln!("menu label {key}: {e}");
        }
    }
}

/// A menu click (tauri::Builder::on_menu_event).
pub fn on_event(app: &AppHandle, event: MenuEvent) {
    dispatch(app, event.id().as_ref());
}

fn dispatch(app: &AppHandle, id: &str) {
    if let Some(route) = id.strip_prefix("nav:") {
        windows::send(app, "navigate", route);
    } else if let Some(what) = id.strip_prefix("menu:") {
        windows::send(app, "menu", what);
    } else if let Some(action) = id.strip_prefix("emu:") {
        windows::send(app, "emu", action);
    } else {
        match id {
            "app:quit" => lifecycle::request_quit(app),
            "app:fullscreen" => windows::toggle_fullscreen(app),
            "dev:tools" => dev_tools(app),
            "dev:reload" => {
                if let Some(main) = app.get_webview_window("main") {
                    let _ = main.reload();
                }
            }
            _ => {}
        }
    }
}

#[cfg(debug_assertions)]
fn dev_tools(app: &AppHandle) {
    if let Some(main) = app.get_webview_window("main") {
        if main.is_devtools_open() {
            main.close_devtools();
        } else {
            main.open_devtools();
        }
    }
}

#[cfg(not(debug_assertions))]
fn dev_tools(_app: &AppHandle) {}

/// Windows: the menu's shortcuts while the webview has the keyboard. WebView2 keeps the keys it gets (the menu's
/// accelerator table never sees them) and offers them to the app first as AcceleratorKeyPressed: a key of the menu
/// (KEYS, only those the menu shows for the app window) acts as the menu item, as in Electron, and the page doesn't
/// get it. Dev items only in development builds.
#[cfg(windows)]
pub fn hook_webview_keys(main: &tauri::WebviewWindow) {
    use webview2_com::AcceleratorKeyPressedEventHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::{COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN, COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN};
    use ::windows::Win32::UI::Input::KeyboardAndMouse::{GetKeyState, VK_CONTROL, VK_LWIN, VK_MENU, VK_RWIN, VK_SHIFT};

    let app = main.app_handle().clone();
    let result = main.with_webview(move |webview| {
        let handler = AcceleratorKeyPressedEventHandler::create(Box::new(move |_, args| {
            let Some(args) = args else { return Ok(()) };
            let (mut kind, mut vk) = (Default::default(), 0u32);
            let mut status = Default::default();
            unsafe {
                args.KeyEventKind(&mut kind)?;
                args.VirtualKey(&mut vk)?;
                args.PhysicalKeyStatus(&mut status)?;
            }
            if kind != COREWEBVIEW2_KEY_EVENT_KIND_KEY_DOWN && kind != COREWEBVIEW2_KEY_EVENT_KIND_SYSTEM_KEY_DOWN {
                return Ok(());
            }
            let down = |k: ::windows::Win32::UI::Input::KeyboardAndMouse::VIRTUAL_KEY| unsafe { GetKeyState(k.0 as i32) } < 0;
            let mods = Mods { ctrl: down(VK_CONTROL), shift: down(VK_SHIFT), alt: down(VK_MENU), win: down(VK_LWIN) || down(VK_RWIN) };
            let Some(id) = key_item(vk, mods) else { return Ok(()) };
            // (release: no dev items – and WebView2's own browser keys are off there (main.rs lock_down_webview), so
            // Ctrl+R / Ctrl+Shift+I reach the page as plain keys and reload nothing)
            if id.starts_with("dev:") && !tauri::is_dev() {
                return Ok(());
            }
            unsafe { args.SetHandled(true)? };
            // (held down: once, as a menu accelerator)
            if !status.WasKeyDown.as_bool() {
                dispatch(&app, id);
            }
            Ok(())
        }));
        let mut token = 0i64;
        if let Err(e) = unsafe { webview.controller().add_AcceleratorKeyPressed(&handler, &mut token) } {
            eprintln!("menu keys: {e}");
        }
    });
    if let Err(e) = result {
        eprintln!("menu keys: {e}");
    }
}

/// The modifier keys held with a key.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
#[cfg_attr(not(windows), allow(dead_code))]
struct Mods {
    ctrl: bool,
    shift: bool,
    alt: bool,
    win: bool,
}

/// The menu item (KEYS, Windows / Linux spelling: CmdOrCtrl is Ctrl) whose accelerator is virtual key `vk` with `mods`.
#[cfg_attr(not(windows), allow(dead_code))]
fn key_item(vk: u32, mods: Mods) -> Option<&'static str> {
    let name = match vk {
        0x30..=0x39 | 0x41..=0x5A => char::from_u32(vk)?.to_string(),
        0xBC => ",".into(), // VK_OEM_COMMA
        0xBF => "/".into(), // VK_OEM_2
        0x70..=0x7B => format!("F{}", vk - 0x6F),
        _ => return None,
    };
    KEYS.iter().find_map(|(id, accel)| {
        if accel.is_empty() {
            return None;
        }
        let mut want = Mods::default();
        let mut key = "";
        for part in accel.split('+') {
            match part {
                "CmdOrCtrl" | "Ctrl" => want.ctrl = true,
                "Shift" => want.shift = true,
                "Alt" => want.alt = true,
                "Cmd" => want.win = true,
                k => key = k,
            }
        }
        (want == mods && key.eq_ignore_ascii_case(&name)).then_some(*id)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn labels_come_from_the_page_with_english_fallbacks() {
        let l = json!({ "file": "Datei", "go": "", "view": 3, "quit": "q".repeat(100) });
        assert_eq!(label(Some(&l), "file", "File"), "Datei");
        assert_eq!(label(Some(&l), "go", "Go"), "Go");
        assert_eq!(label(Some(&l), "view", "View"), "View");
        assert_eq!(label(Some(&l), "emulator", "Emulator"), "Emulator");
        assert_eq!(label(Some(&l), "quit", "Quit").len(), LABEL_MAX);
        assert_eq!(label(None, "file", "File"), "File");
    }

    #[cfg(not(target_os = "macos"))]
    #[test]
    fn webview_keys_map_to_menu_items() {
        let ctrl = Mods { ctrl: true, ..Mods::default() };
        assert_eq!(key_item(0x32, ctrl), Some("nav:soullink")); // Ctrl+2
        assert_eq!(key_item(0x4F, ctrl), Some("menu:add-games")); // Ctrl+O
        assert_eq!(key_item(0xBC, ctrl), Some("nav:settings")); // Ctrl+,
        assert_eq!(key_item(0xBF, ctrl), Some("menu:shortcuts")); // Ctrl+/
        assert_eq!(key_item(0x7A, Mods::default()), Some("app:fullscreen")); // F11
        assert_eq!(key_item(0x49, Mods { shift: true, ..ctrl }), Some("dev:tools")); // Ctrl+Shift+I
        // not the menu's: plain keys, other modifiers, the page's own Ctrl+B / Ctrl+Plus
        assert_eq!(key_item(0x32, Mods::default()), None);
        assert_eq!(key_item(0x32, Mods { alt: true, ..ctrl }), None);
        assert_eq!(key_item(0x42, ctrl), None);
        assert_eq!(key_item(0xBB, ctrl), None);
        assert_eq!(key_item(0x7A, ctrl), None);
        #[cfg(windows)]
        assert_eq!(key_item(0x51, ctrl), None, "no Ctrl+Q on Windows");
    }
}
