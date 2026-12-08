#!/usr/bin/env node
// `npm run tauri:build`: the Tauri bundles with everything electron-builder puts into the Electron app (package.json ›
// build). src-tauri/tauri.conf.json lists the app's own files (server/, shared/, web/, the randomizer and its bridge);
// this script adds what only a build may carry and `cargo test` / `tauri dev` must not need:
//   - the server's packages: the production dependencies of package-lock.json, as electron-builder takes them (no
//     Electron, builder, ESLint or Tauri CLI), without source maps, type declarations and package docs;
//   - this platform's Java runtime, 3DS part and fast player (tools/jre|ctr|native/<platform>-<arch>; the fast player
//     with electron-builder's filter).
// They are copied into src-tauri/target/bundle-stage/<platform>-<arch>/ and handed to `tauri build --config` as extra
// bundle.resources. Before that it runs the same steps as `npm run dist*`: the Node sidecar (scripts/fetch-node.mjs),
// the Java runtime (scripts/fetch-jre.mjs) and the checks of the 3DS part and the fast player (SLS_NO_3DS=1 /
// SLS_NO_NATIVE=1 build without them).
//
//   node scripts/tauri-build.mjs [--target aarch64-apple-darwin | --target=…] [other `tauri build` arguments, e.g. --bundles nsis]
import { spawnSync, execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const TAURI_DIR = join(ROOT, 'src-tauri');

/** Rust target triple → the tools/<platform>-<arch> folder name (Node's process.platform-process.arch). */
export const PLATFORM_OF = {
  'x86_64-pc-windows-msvc': 'win32-x64',
  'aarch64-pc-windows-msvc': 'win32-arm64',
  'x86_64-apple-darwin': 'darwin-x64',
  'aarch64-apple-darwin': 'darwin-arm64',
  'x86_64-unknown-linux-gnu': 'linux-x64',
  'aarch64-unknown-linux-gnu': 'linux-arm64',
};

/** The installed packages (`node_modules/…` paths) a production install has: package-lock.json without dev-only ones. */
export function productionPackages(lock) {
  return Object.entries(lock.packages || {})
    .filter(([path, p]) => path.startsWith('node_modules/') && !p.dev && !p.link)
    .map(([path]) => path);
}

/** A file of an installed package (path inside the package, `/`-separated) the bundle needs. Nested packages are
 *  staged on their own (productionPackages lists them). */
export function keepPackageFile(path) {
  const parts = path.split('/');
  if (parts.includes('node_modules') || parts.includes('.github')) return false;
  const name = parts.at(-1);
  return !/\.map$|\.d\.[cm]?ts$|\.md$/i.test(name);
}

/** electron-builder's filter for the fast player folder (build.win|mac|linux.extraResources). */
export function keepNativeFile(name) {
  return /^(retrohost|linkhost)/.test(name) || /_libretro\./.test(name) || name === 'SOURCES.txt' || name.startsWith('LICENSE-');
}

/** The `tauri build --config` override: each staged folder (relative to `stage`) as a resource at the same place. */
export function bundleOverride({ stage, present }) {
  const resources = {};
  for (const p of present) resources[`${stage}/${p}/`] = `${p}/`;
  return { bundle: { resources } };
}

/** The `--target` of the arguments, as `--target X` or `--target=X` (undefined when there is none). */
export function targetArg(args) {
  for (let i = 0; i < args.length; i++) {
    if (args[i] === '--target') return args[i + 1];
    if (args[i].startsWith('--target=')) return args[i].slice('--target='.length);
  }
  return undefined;
}

/** Gives every file under `dir` the owner's write bit (files only, symlinks skipped; a missing `dir` is fine). The Java
 *  runtime has read-only files, and copies keep that mode: without this the next build can't delete the stage or
 *  overwrite the copy `tauri build` made in target/…/release/tools. (On Windows this clears the read-only attribute.) */
export function makeTreeWritable(dir) {
  if (!existsSync(dir)) return;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name);
    if (e.isSymbolicLink()) continue;
    if (e.isDirectory()) makeTreeWritable(p);
    else if (e.isFile()) {
      const { mode } = lstatSync(p);
      if (!(mode & 0o200)) chmodSync(p, mode | 0o200);
    }
  }
}

// ---- the build ----------------------------------------------------------------------------------------------------

function run(cmd, args, opts = {}) {
  console.log(`> ${[cmd, ...args].join(' ')}`);
  const r = spawnSync(cmd, args, { stdio: 'inherit', cwd: ROOT, ...opts });
  if (r.error) {
    console.error(`tauri-build: could not run ${cmd}: ${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) process.exit(r.status ?? 1);
}

/** Copies `from` into `to`, recursively, the files `keep(relative path)` accepts. */
function copyTree(from, to, keep, base = from) {
  for (const e of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, e.name);
    const rel = relative(base, src).split(sep).join('/');
    if (e.isDirectory()) copyTree(src, join(to, e.name), keep, base);
    else if (e.isSymbolicLink()) console.warn(`tauri-build: skipped the symlink ${src} (symlinks are not copied)`);
    else if (e.isFile() && keep(rel)) {
      mkdirSync(to, { recursive: true });
      copyFileSync(src, join(to, e.name));
    }
  }
}

function hostTriple() {
  const m = /^host: (\S+)$/m.exec(execFileSync('rustc', ['-vV'], { encoding: 'utf8' }));
  if (!m) throw new Error('could not read the host triple from `rustc -vV`');
  return m[1];
}

function main() {
  const args = process.argv.slice(2);
  const triple = targetArg(args) ?? hostTriple();
  const plat = PLATFORM_OF[triple];
  if (!plat) throw new Error(`tauri-build: unknown target ${triple}`);
  const [os, arch] = plat.split('-');
  const node = process.execPath;

  // the same steps as `npm run dist*` (the Java runtime is built for this OS; on a Mac both architectures)
  run(node, ['scripts/fetch-node.mjs', '--target', triple]);
  if (os === process.platform) run(node, ['scripts/fetch-jre.mjs', arch]);
  else console.warn(`tauri-build: no Java runtime for ${plat} on ${process.platform} – the randomizer needs one`);
  run(node, ['scripts/build-ctr.mjs', '--check', '--platform', plat]);
  run(node, ['scripts/build-native.mjs', '--check', '--platform', plat]);

  // the stage: production packages and this platform's runtimes
  const stageRel = `target/bundle-stage/${plat}`;
  const stage = join(TAURI_DIR, ...stageRel.split('/'));
  // the last build's copies of the Java runtime are read-only: make them writable before they are deleted or replaced
  for (const dir of [stage, ...['release', 'debug'].flatMap((p) => [join(TAURI_DIR, 'target', p, 'tools'), join(TAURI_DIR, 'target', triple, p, 'tools')])]) {
    makeTreeWritable(dir);
  }
  rmSync(stage, { recursive: true, force: true });
  const lock = JSON.parse(readFileSync(join(ROOT, 'package-lock.json'), 'utf8'));
  for (const pkg of productionPackages(lock)) {
    const src = join(ROOT, ...pkg.split('/'));
    if (existsSync(src)) copyTree(src, join(stage, ...pkg.split('/')), keepPackageFile); // (an optional package of another platform isn't installed)
  }
  const present = ['node_modules'];
  for (const [dir, keep] of [['jre', () => true], ['ctr', () => true], ['native', (rel) => !rel.includes('/') && keepNativeFile(rel)]]) {
    const src = join(ROOT, 'tools', dir, plat);
    if (!existsSync(src)) continue;
    copyTree(src, join(stage, 'tools', dir, plat), keep);
    if (existsSync(join(stage, 'tools', dir, plat))) present.push(`tools/${dir}/${plat}`);
  }
  const override = join(stage, 'tauri.bundle.json');
  writeFileSync(override, JSON.stringify(bundleOverride({ stage: stageRel, present }), null, 2));
  console.log(`tauri-build: staged ${present.join(', ')} in ${stage}`);

  run(node, [join(ROOT, 'node_modules', '@tauri-apps', 'cli', 'tauri.js'), 'build', '--config', override, ...args]);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
