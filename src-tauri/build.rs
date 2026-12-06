// The app's own commands (src/commands.rs) get generated allow-<command> permissions, which the capabilities grant:
// capabilities/remote.json to the app's origin (http://127.0.0.1:*), capabilities/maintenance.json move_* to the
// data-move window on that origin, capabilities/default.json `relaunch` to the engine-stopped page. With this manifest every app command needs a permission, also from the app's own assets.
const COMMANDS: &[&str] = &[
    "pick_files",
    "reveal",
    "open_external",
    "app_info",
    "gpu_info",
    "relaunch",
    "update_state",
    "update_check",
    "update_install",
    "update_cancel",
    "update_restart",
    "update_show",
    "set_menu_labels",
    "set_titlebar_colors",
    "overview_open",
    "overview_close",
    "overview_state",
    "ui_scale",
    "set_unsaved",
    "set_playing",
    "quit_ready",
    "data_folder",
    "data_folder_pick",
    "data_folder_apply",
    "data_folder_remove_old",
    "move_state",
    "move_action",
];

fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)))
        .expect("failed to run tauri-build");
}
