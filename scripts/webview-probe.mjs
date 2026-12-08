#!/usr/bin/env node
// Asks a running webview over the Chrome DevTools Protocol which browser features the Routebound UI gets
// (cross-origin isolation, WebGL, WebRTC, gamepads, autoplay, visibility). Used for the Tauri spike on Windows:
//
//   add --remote-debugging-port=9222 to BROWSER_ARGS in src-tauri/src/main.rs (temporarily – don't commit
//   it; the WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS environment variable is ignored), then: npm run tauri dev
//   node scripts/webview-probe.mjs [--port 9222] [--match 127.0.0.1:7373] [--expr "<js>"]
//
// Prints one JSON object. --expr evaluates a custom expression instead of the default checks (awaited).
// Needs Node 22+ (global WebSocket, fetch).
/* global WebSocket */

const args = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] !== undefined ? args[i + 1] : dflt;
};
const port = Number(opt('port', 9222));
const match = opt('match', '127.0.0.1:7373');
const custom = opt('expr', null);

const CHECKS = `(async () => {
  const out = {};
  out.url = location.href;
  out.crossOriginIsolated = globalThis.crossOriginIsolated === true;
  out.sharedArrayBuffer = typeof SharedArrayBuffer;
  try {
    const c = document.createElement('canvas');
    const gl = c.getContext('webgl2') || c.getContext('webgl');
    if (gl) {
      gl.clearColor(1, 0, 0, 1);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const px = new Uint8Array(4);
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      out.webgl = { version: gl.getParameter(gl.VERSION), drewRedPixel: px[0] === 255 && px[3] === 255,
        renderer: dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER) };
    } else out.webgl = null;
  } catch (e) { out.webgl = 'error: ' + e.message; }
  out.rtcPeerConnection = typeof RTCPeerConnection;
  try {
    const pc = new RTCPeerConnection({ iceServers: [] });
    pc.createDataChannel('probe');
    await pc.setLocalDescription(await pc.createOffer());
    out.rtcOfferOk = !!pc.localDescription;
    pc.close();
  } catch (e) { out.rtcOfferOk = 'error: ' + e.message; }
  out.getGamepads = typeof navigator.getGamepads;
  try { out.gamepadsConnected = [...navigator.getGamepads()].filter(Boolean).map((g) => g.id); } catch (e) { out.gamepadsConnected = 'error: ' + e.message; }
  try {
    const ac = new AudioContext();
    await new Promise((r) => setTimeout(r, 300));
    out.audioContextState = ac.state;
    await ac.close();
  } catch (e) { out.audioContextState = 'error: ' + e.message; }
  out.userActivation = navigator.userActivation ? navigator.userActivation.hasBeenActive : null;
  out.visibilityState = document.visibilityState;
  out.hidden = document.hidden;
  out.webSocket = typeof WebSocket;
  out.userAgent = navigator.userAgent;
  return out;
})()`;

const list = await (await fetch(`http://127.0.0.1:${port}/json`)).json();
const target = list.find((t) => t.type === 'page' && t.url.includes(match)) || list.find((t) => t.type === 'page');
if (!target) {
  console.error('no page target on port', port, JSON.stringify(list));
  process.exit(1);
}
const ws = new WebSocket(target.webSocketDebuggerUrl);
await new Promise((res, rej) => {
  ws.onopen = res;
  ws.onerror = () => rej(new Error('websocket failed'));
});
const reply = await new Promise((res) => {
  setTimeout(() => {
    console.error('no answer from the page within 20 s');
    process.exit(1);
  }, 20000).unref();
  ws.onmessage = (ev) => {
    const msg = JSON.parse(ev.data);
    if (msg.id === 1) res(msg);
  };
  ws.send(JSON.stringify({ id: 1, method: 'Runtime.evaluate',
    params: { expression: custom || CHECKS, awaitPromise: true, returnByValue: true } }));
});
ws.close();
if (reply.result?.exceptionDetails) {
  console.error(JSON.stringify(reply.result.exceptionDetails, null, 2));
  process.exit(1);
}
console.log(JSON.stringify(reply.result?.result?.value ?? reply, null, 2));
