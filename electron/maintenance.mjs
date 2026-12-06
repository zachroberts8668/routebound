// The start that moves the data folder (Settings › Games › Data folder – server/lib/datamove.mjs has the how): no
// server, no game, no data opened – one small window that shows the copy and the check, and switches over at the end.
// Also the start that finds the chosen data folder missing (an external drive not plugged in): it asks what to do
// instead of starting empty somewhere else.
//
// The flow itself – the states, the choices, the words – is server/lib/maintenanceapi.mjs createMaintenance, shared with
// the Tauri shell; this is the Electron window and dialogs around it.
//
// The app runs with a separate, empty browser profile here (electron/main.mjs sets userData to it before this), so
// the data folder's own browser storage is closed while it is copied.
import { app, BrowserWindow, dialog, ipcMain } from 'electron';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createMaintenance } from '../server/lib/maintenanceapi.mjs';

const here = dirname(fileURLToPath(import.meta.url));

/** "Stop moving your data?" – true when the player stops the move. */
async function askStop(win, w) {
  const { response } = await dialog.showMessageBox(win, {
    type: 'question', buttons: [w.stop, w.goOn], defaultId: 1, cancelId: 1, message: w.stopTitle, detail: w.stopText,
  });
  return response === 0;
}

/**
 * The move start: the progress window, the copy, and at the end a fresh start from the new folder (`relaunch`). Called off
 * or failed and kept old: the pointer forgets the move and the app starts from the old folder.
 */
export async function runMove({ appData, defaultDir, move, relaunch }) {
  const m = createMaintenance({ appData, defaultDir, start: { mode: 'move', move }, locale: app.getLocale(), relaunch });
  const win = new BrowserWindow({
    width: 560,
    height: 440,
    resizable: false,
    minimizable: true,
    maximizable: false,
    fullscreenable: false,
    title: m.state().words.title,
    backgroundColor: '#1b1a1f',
    show: false,
    webPreferences: { preload: join(here, 'maintenance-preload.cjs'), contextIsolation: true, sandbox: true },
  });
  win.setMenuBarVisibility?.(false);
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  m.onState((view) => {
    if (!win.isDestroyed()) win.webContents.send('move-state', view);
  });
  const fromSender = (e) => !win.isDestroyed() && e.sender === win.webContents;
  ipcMain.handle('move-state', (e) => (fromSender(e) ? m.state() : null));
  ipcMain.handle('move-action', async (e, action) => {
    if (!fromSender(e) || m.finished()) return;
    if (action === 'retry' || action === 'keepOld') await m.action(action);
    else if (action === 'cancel' && m.state().kind === 'work') {
      if (await askStop(win, m.state().words)) await m.action('cancel');
    }
  });
  // closing the window is "Cancel" (it asks first) – never a half-done move left without a word
  win.on('close', (e) => {
    if (m.finished()) return;
    e.preventDefault();
    askStop(win, m.state().words).then((stop) => {
      if (stop) m.action('stop');
    });
  });
  await win.loadFile(join(here, 'maintenance.html'), { query: { lang: m.lang } });
  win.show();
  m.begin();
}

/**
 * The chosen data folder isn't there (an external drive that isn't plugged in, a folder deleted by hand): try again,
 * start from the standard folder (the data stays where it is – Settings can switch back to it), or quit. `dir` null: the
 * pointer itself can't be read (server/lib/datamove.mjs readPointer `broken`) – same choices, other words.
 */
export async function askMissing({ appData, defaultDir, dir, relaunch }) {
  const m = createMaintenance({ appData, defaultDir, start: { mode: 'missing', dir }, locale: app.getLocale(), relaunch, quit: () => app.exit(0) });
  const w = m.state().words;
  for (;;) {
    const { response } = await dialog.showMessageBox({
      type: 'warning', buttons: [w.retry, w.useDefault, w.quit], defaultId: 0, cancelId: 2, message: w.title, detail: w.text,
    });
    if ((await m.action(['retry', 'useDefault', 'quit'][response] || 'quit')).exit) return;
  }
}
