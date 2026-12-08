// The Tauri bundle (src-tauri/tauri.conf.json, scripts/tauri-build.mjs): Routebound's identity, the bundle targets of
// all three platforms, the Node sidecar, the same app files as the electron-builder config (package.json › build), no
// upstream (pre-fork) host, and the web UI's bridge only for the sidecar's loopback origin.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PLATFORM_OF, productionPackages, keepNativeFile, keepPackageFile, bundleOverride, targetArg, makeTreeWritable } from '../scripts/tauri-build.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TAURI = join(ROOT, 'src-tauri');
const RAW = readFileSync(join(TAURI, 'tauri.conf.json'), 'utf8');
const CONF = JSON.parse(RAW);
const PKG = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'));
/** The resource targets inside the bundle, without a trailing slash. */
const TARGETS = Object.values(CONF.bundle.resources).map((t) => t.replace(/\/$/, ''));

test('identity: gg.routebound.app, Routebound', () => {
  assert.equal(CONF.identifier, 'gg.routebound.app');
  assert.equal(CONF.productName, 'Routebound');
  assert.equal(CONF.version, PKG.version);
});

test('bundle targets: Windows NSIS, macOS dmg, Linux AppImage and deb', () => {
  assert.ok(Array.isArray(CONF.bundle.targets), 'targets is a list, not "all"');
  for (const t of ['nsis', 'dmg', 'appimage', 'deb']) assert.ok(CONF.bundle.targets.includes(t), t);
  assert.ok(!CONF.bundle.targets.includes('msi'), 'one Windows installer (NSIS), as electron-builder');
});

test('the Node runtime ships as the sidecar', () => {
  assert.ok(CONF.bundle.externalBin.includes('binaries/node'));
});

test('resources: server, shared, web, the randomizer and its bridge, as electron-builder', () => {
  for (const t of ['server', 'shared', 'web', 'tools/upr-bridge', 'package.json']) assert.ok(TARGETS.includes(t), t);
  assert.ok(TARGETS.some((t) => t.startsWith('tools/upr/')), 'tools/upr');
  // the randomizer files electron-builder picks (build.extraResources' filter) – no more of tools/upr
  assert.deepEqual(TARGETS.filter((t) => t.startsWith('tools/upr/')).sort(), ['tools/upr/PokeRandoZX.jar', 'tools/upr/UPR-README.txt']);
  // never the whole tools/ folder: in a checkout it holds every platform's runtimes and the emulators downloaded in dev
  assert.ok(!TARGETS.includes('tools'));
});

test('icons: RGBA PNGs (a macOS build needs the alpha channel), .ico and .icns', () => {
  const icons = CONF.bundle.icon;
  for (const ext of ['.ico', '.icns', '.png']) assert.ok(icons.some((i) => i.endsWith(ext)), ext);
  for (const icon of icons.filter((i) => i.endsWith('.png'))) {
    const png = readFileSync(join(TAURI, icon));
    assert.equal(png.toString('ascii', 12, 16), 'IHDR', icon);
    assert.equal(png[25], 6, `${icon}: colour type 6 (RGBA)`);
  }
});

/** The upstream project's name (spelled in two parts: `npm run brand:check` refuses the word in this repo). */
const UPSTREAM = new RegExp(['soul', 'dew'].join(''), 'i');

test('no upstream (pre-fork) URL anywhere in the config or the capabilities', () => {
  assert.doesNotMatch(RAW, UPSTREAM);
  for (const f of readdirSync(join(TAURI, 'capabilities'))) assert.doesNotMatch(readFileSync(join(TAURI, 'capabilities', f), 'utf8'), UPSTREAM, f);
});

test('the web UI reaches the shell only from http://127.0.0.1:*', () => {
  const remote = JSON.parse(readFileSync(join(TAURI, 'capabilities', 'remote.json'), 'utf8'));
  assert.deepEqual(remote.remote.urls, ['http://127.0.0.1:*']);
  for (const f of readdirSync(join(TAURI, 'capabilities'))) {
    const cap = JSON.parse(readFileSync(join(TAURI, 'capabilities', f), 'utf8'));
    for (const url of cap.remote?.urls || []) assert.equal(url, 'http://127.0.0.1:*', f);
  }
  // the shell's own page (engine-stopped) talks to nothing but IPC
  const connect = /connect-src ([^;]*)/.exec(CONF.app.security.csp)[1].split(/\s+/);
  for (const src of connect) assert.ok(['ipc:', 'http://ipc.localhost'].includes(src), src);
});

test('NSIS: per user, no admin; the uninstaller deletes the data folder only when asked, never on an update', () => {
  const nsis = CONF.bundle.windows.nsis;
  assert.equal(nsis.installMode, 'currentUser');
  const hooks = readFileSync(join(TAURI, nsis.installerHooks), 'utf8');
  assert.match(hooks, /!macro NSIS_HOOK_POSTUNINSTALL/);
  assert.match(hooks, /\$DeleteAppDataCheckboxState = 1/);
  assert.match(hooks, /\$UpdateMode <> 1/);
  assert.match(hooks, /RMDir \/r "\$APPDATA\\Routebound"/);
});

test('npm scripts: tauri:dev and tauri:build', () => {
  assert.match(PKG.scripts['tauri:dev'], /fetch-node\.mjs/);
  assert.match(PKG.scripts['tauri:dev'], /tauri dev/);
  assert.match(PKG.scripts['tauri:build'], /scripts\/tauri-build\.mjs/);
});

test('tauri-build: target triples → the tools/<platform>-<arch> folders', () => {
  assert.equal(PLATFORM_OF['x86_64-pc-windows-msvc'], 'win32-x64');
  assert.equal(PLATFORM_OF['aarch64-apple-darwin'], 'darwin-arm64');
  assert.equal(PLATFORM_OF['x86_64-apple-darwin'], 'darwin-x64');
  assert.equal(PLATFORM_OF['x86_64-unknown-linux-gnu'], 'linux-x64');
});

test('tauri-build: only the production packages of package-lock.json, as electron-builder', () => {
  const lock = {
    packages: {
      '': { dependencies: { mqtt: '1' } },
      'node_modules/mqtt': { version: '1' },
      'node_modules/mqtt/node_modules/ws': { version: '8' },
      'node_modules/electron': { version: '43', dev: true },
      'node_modules/fsevents': { version: '2', optional: true, dev: true },
      'node_modules/@socket.io/component-emitter': { version: '3' },
      'node_modules/linked': { link: true, resolved: 'x' },
    },
  };
  assert.deepEqual(productionPackages(lock), ['node_modules/mqtt', 'node_modules/mqtt/node_modules/ws', 'node_modules/@socket.io/component-emitter']);
  // the real lock: the server's packages in, Electron, its builder, ESLint and the Tauri CLI out
  const real = productionPackages(JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8')));
  for (const p of Object.keys(PKG.dependencies)) assert.ok(real.includes(`node_modules/${p}`), p);
  for (const p of ['electron', 'electron-builder', 'eslint', '@tauri-apps/cli']) assert.ok(!real.includes(`node_modules/${p}`), p);
});

test('tauri-build: package files – no source maps, type declarations or package docs', () => {
  for (const f of ['index.js', 'dist/mqtt.esm.js', 'LICENSE', 'package.json', 'build/lib.mjs']) assert.ok(keepPackageFile(f), f);
  for (const f of ['dist/mqtt.esm.js.map', 'index.d.ts', 'types/x.d.mts', 'README.md', 'CHANGELOG.md', '.github/workflows/ci.yml', 'node_modules/x/index.js']) assert.ok(!keepPackageFile(f), f);
});

test('tauri-build: the fast player files electron-builder picks (build.win.extraResources filter)', () => {
  for (const f of ['retrohost.exe', 'linkhost', 'mgba_libretro.dll', 'sameboy_libretro.dylib', 'SOURCES.txt', 'LICENSE-mgba-MPL-2.0.txt']) assert.ok(keepNativeFile(f), f);
  for (const f of ['mgba.o', 'build.log', 'Makefile']) assert.ok(!keepNativeFile(f), f);
});

test('tauri-build: the --config override adds node_modules and this platform\'s runtimes, nothing else', () => {
  const o = bundleOverride({ stage: 'target/bundle-stage/win32-x64', present: ['node_modules', 'tools/jre/win32-x64', 'tools/native/win32-x64'] });
  assert.deepEqual(o, {
    bundle: {
      resources: {
        'target/bundle-stage/win32-x64/node_modules/': 'node_modules/',
        'target/bundle-stage/win32-x64/tools/jre/win32-x64/': 'tools/jre/win32-x64/',
        'target/bundle-stage/win32-x64/tools/native/win32-x64/': 'tools/native/win32-x64/',
      },
    },
  });
});

test('tauri-build: --target is read as `--target X` and as `--target=X`', () => {
  assert.equal(targetArg(['--target', 'aarch64-apple-darwin', '--bundles', 'dmg']), 'aarch64-apple-darwin');
  assert.equal(targetArg(['--bundles', 'nsis', '--target=x86_64-pc-windows-msvc']), 'x86_64-pc-windows-msvc');
  assert.equal(targetArg(['--bundles', 'nsis']), undefined);
});

test('tauri-build: a read-only copied file (the JRE) is made writable, so a rebuild can replace it', () => {
  const dir = mkdtempSync(join(tmpdir(), 'rb-writable-'));
  try {
    const file = join(dir, 'jre', 'lib', 'modules');
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, 'x');
    chmodSync(file, 0o444);
    assert.equal(statSync(file).mode & 0o200, 0, 'the file starts read-only');
    makeTreeWritable(dir);
    assert.notEqual(statSync(file).mode & 0o200, 0, 'the file is writable');
    makeTreeWritable(join(dir, 'missing')); // a folder that isn't there is fine
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
