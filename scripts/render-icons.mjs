// PLACEHOLDER art pipeline (design track): renders build/icon.svg into build/icon.png (1024), build/icon.ico (16–256)
// and build/icon.icns, and build/dmg-background.html into build/background.png + background@2x.png.
// Drawn by Electron's Chromium (offscreen), the containers are written here (PNG payloads, no external tools):
//
//   node_modules/.bin/electron scripts/render-icons.mjs
import { app, BrowserWindow } from 'electron';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { join } from 'node:path';

const build = fileURLToPath(new URL('../build/', import.meta.url));
const svg = readFileSync(join(build, 'icon.svg'), 'utf8');
app.commandLine.appendSwitch('mute-audio');
app.commandLine.appendSwitch('force-device-scale-factor', '1');
app.dock?.hide?.();
app.on('window-all-closed', () => {}); // the offscreen windows come and go; we exit ourselves

async function shot(url, w, h, zoom = 1) {
  const win = new BrowserWindow({ show: false, width: w, height: h, useContentSize: true, webPreferences: { offscreen: true } });
  await win.loadURL(url);
  win.webContents.setZoomFactor(zoom);
  await new Promise((r) => setTimeout(r, 300));
  const img = await win.webContents.capturePage({ x: 0, y: 0, width: w, height: h });
  win.destroy();
  return img;
}
const dataUrl = (s) => `data:image/svg+xml;base64,${Buffer.from(s).toString('base64')}`;
/** The svg at `size` px; `crop` shows only the 824 px body (Windows icons fill their square). */
const render = async (size, crop) => {
  const s = crop ? svg.replace('viewBox="0 0 1024 1024"', 'viewBox="100 100 824 824"') : svg;
  const page = `<html><body style="margin:0;background:transparent"><img style="display:block;width:${size}px;height:${size}px" src="${dataUrl(s)}"></body></html>`;
  return (await shot(`data:text/html;base64,${Buffer.from(page).toString('base64')}`, size, size)).toPNG();
};

function ico(entries) {
  const head = Buffer.alloc(6 + 16 * entries.length);
  head.writeUInt16LE(1, 2);
  head.writeUInt16LE(entries.length, 4);
  let off = head.length;
  entries.forEach(([size, png], i) => {
    const o = 6 + 16 * i;
    head[o] = size >= 256 ? 0 : size;
    head[o + 1] = size >= 256 ? 0 : size;
    head.writeUInt16LE(1, o + 4);
    head.writeUInt16LE(32, o + 6);
    head.writeUInt32LE(png.length, o + 8);
    head.writeUInt32LE(off, o + 12);
    off += png.length;
  });
  return Buffer.concat([head, ...entries.map(([, p]) => p)]);
}

function icns(entries) {
  const chunks = entries.map(([type, png]) => {
    const h = Buffer.alloc(8);
    h.write(type, 0, 'latin1');
    h.writeUInt32BE(png.length + 8, 4);
    return Buffer.concat([h, png]);
  });
  const total = 8 + chunks.reduce((n, c) => n + c.length, 0);
  const h = Buffer.alloc(8);
  h.write('icns', 0, 'latin1');
  h.writeUInt32BE(total, 4);
  return Buffer.concat([h, ...chunks]);
}

app.whenReady().then(async () => {
  try {
    const png1024 = await render(1024, false);
    writeFileSync(join(build, 'icon.png'), png1024);
    const icoSizes = [16, 20, 24, 32, 40, 48, 64, 128, 256];
    writeFileSync(join(build, 'icon.ico'), ico(await Promise.all(icoSizes.map(async (s) => [s, await render(s, true)]))));
    // ic07 128, ic08 256, ic09 512, ic10 1024 (PNG payloads)
    writeFileSync(join(build, 'icon.icns'), icns([['ic07', await render(128, false)], ['ic08', await render(256, false)], ['ic09', await render(512, false)], ['ic10', png1024]]));
    const dmg = pathToFileURL(join(build, 'dmg-background.html')).href;
    writeFileSync(join(build, 'background.png'), (await shot(dmg, 660, 420)).toPNG());
    writeFileSync(join(build, 'background@2x.png'), (await shot(dmg, 1320, 840, 2)).toPNG());
    console.log('wrote icon.png, icon.ico, icon.icns, background.png, background@2x.png');
    app.exit(0);
  } catch (e) {
    console.error(e);
    app.exit(1);
  }
});
