#!/usr/bin/env node
// Downloads the official Node.js 22 LTS binary that the Tauri build ships as its sidecar (tauri.conf.json ›
// bundle.externalBin "binaries/node") into src-tauri/binaries/node-<target-triple>[.exe], checked against the
// release's SHASUMS256.txt from nodejs.org. Tauri needs that file for every build, `cargo test` included.
//
//   node scripts/fetch-node.mjs                     # for this machine (the host triple of `rustc -vV`)
//   node scripts/fetch-node.mjs --target aarch64-apple-darwin
//
// An existing binary that matches the checksum is kept.
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const VERSION = 'v22.23.5'; // Node 22 LTS ("Jod")
const DIST = `https://nodejs.org/dist/${VERSION}`;
const OUT_DIR = join(dirname(fileURLToPath(import.meta.url)), '..', 'src-tauri', 'binaries');

// Rust target triple → Node's platform name
const PLATFORMS = {
  'x86_64-pc-windows-msvc': 'win-x64',
  'aarch64-pc-windows-msvc': 'win-arm64',
  'x86_64-apple-darwin': 'darwin-x64',
  'aarch64-apple-darwin': 'darwin-arm64',
  'x86_64-unknown-linux-gnu': 'linux-x64',
  'aarch64-unknown-linux-gnu': 'linux-arm64',
};

function hostTriple() {
  const out = execFileSync('rustc', ['-vV'], { encoding: 'utf8' });
  const m = /^host: (\S+)$/m.exec(out);
  if (!m) throw new Error('could not read the host triple from `rustc -vV`');
  return m[1];
}

const sha256 = (buf) => createHash('sha256').update(buf).digest('hex');

async function download(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`${url}: HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

const i = process.argv.indexOf('--target');
const triple = i > 0 ? process.argv[i + 1] : hostTriple();
const platform = PLATFORMS[triple];
if (!platform) {
  console.error(`fetch-node: no Node.js build for target ${triple} (known: ${Object.keys(PLATFORMS).join(', ')})`);
  process.exit(1);
}
const windows = platform.startsWith('win-');
// Windows has a bare node.exe; elsewhere the binary comes out of the release tarball
const asset = windows ? `${platform}/node.exe` : `node-${VERSION}-${platform}.tar.gz`;
const out = join(OUT_DIR, `node-${triple}${windows ? '.exe' : ''}`);

const sums = (await download(`${DIST}/SHASUMS256.txt`)).toString('utf8');
const line = sums.split('\n').find((l) => l.trim().endsWith(`  ${asset}`));
if (!line) throw new Error(`${asset} is not listed in ${DIST}/SHASUMS256.txt`);
const expected = line.trim().split(/\s+/)[0];

// the binary we keep is node.exe itself on Windows, so its hash can be checked again; the tarball's can't
const stamp = `${out}.sha256`;
if (existsSync(out) && existsSync(stamp) && readFileSync(stamp, 'utf8').trim() === `${expected} ${asset}`
  && (!windows || sha256(readFileSync(out)) === expected)) {
  console.log(`fetch-node: ${out} is up to date (Node ${VERSION})`);
  process.exit(0);
}

console.log(`fetch-node: downloading ${DIST}/${asset}`);
const data = await download(`${DIST}/${asset}`);
const actual = sha256(data);
if (actual !== expected) throw new Error(`checksum mismatch for ${asset}: expected ${expected}, got ${actual}`);

mkdirSync(OUT_DIR, { recursive: true });
const tmp = `${out}.download`;
if (windows) {
  writeFileSync(tmp, data);
} else {
  const dir = mkdtempSync(join(tmpdir(), 'fetch-node-'));
  try {
    const tgz = join(dir, 'node.tar.gz');
    writeFileSync(tgz, data);
    const member = `node-${VERSION}-${platform}/bin/node`;
    execFileSync('tar', ['-xzf', tgz, '-C', dir, member]);
    copyFileSync(join(dir, member), tmp); // (not rename: the temp folder may be on another drive)
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  chmodSync(tmp, 0o755);
}
renameSync(tmp, out);
writeFileSync(stamp, `${expected} ${asset}\n`);
console.log(`fetch-node: ${out} (Node ${VERSION}, sha256 ${expected} verified)`);
