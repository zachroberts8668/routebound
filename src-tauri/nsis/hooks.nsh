; Routebound's additions to Tauri's NSIS installer (tauri.conf.json › bundle.windows.nsis.installerHooks) – the part
; of build/installer.nsh (the Electron installer) that Tauri's template has a place for.
;
; The uninstaller's "Delete the application data" box (Tauri's confirm page, unticked by default) also deletes the
; player's data folder %APPDATA%\Routebound – runs, saves, save states, settings, trophies and the library's games –
; as the Electron uninstaller's question does ("No" is its default). Tauri itself deletes only the folders named after
; the bundle id (%APPDATA% and %LOCALAPPDATA%\gg.routebound.app), which Routebound doesn't use. Never on an update
; (Tauri runs the old uninstaller with /UPDATE), and never with the box left unticked: then the data stays, and
; installing Routebound again (Tauri or Electron build – they share the folder) picks it up.
;
; Not carried over (no place for them in Tauri's template): the privacy page with its two boxes (nothing is sent by
; this build anyway, see installer.nsh) and the "Routebound (safe graphics)" Start menu entry (the Tauri shell has no
; --safe-graphics switch: WebView2 picks its own graphics path).

!macro NSIS_HOOK_POSTUNINSTALL
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    SetShellVarContext current
    RMDir /r "$APPDATA\Routebound"
  ${EndIf}
!macroend
