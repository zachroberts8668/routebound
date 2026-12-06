// The rebrand codemod: souldew (and its former name SoulLink Studio) → Routebound.
//   node scripts/rebrand.mjs          rewrite every tracked text file and `git mv` brand-named files
//   node scripts/rebrand.mjs --check  list what still carries the old name (exit 1) – `npm run brand:check`
// Run it again after cherry-picking upstream souldew fixes. The name as a word (texts, comments, docs, translations)
// becomes "Routebound"; ids, file names, symbols and env vars become routebound / ROUTEBOUND (native sources and
// patches, translation keys and Markdown code spans only ever get the code form).
// Addresses of souldew's services are never turned into made-up Routebound ones: they are left alone and reported, to
// be removed by hand. The credit line is the one place upstream may be named.
import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

export const CREDIT = 'Routebound is based on souldew (github.com/souldewapp/souldew), GPL-3.0.';
const REPO = 'zachroberts8668/routebound';

// (PRODUCT.md, design/ and .impeccable/ are Routebound's own product and design notes: they name souldew on purpose)
const EXCLUDED_DIRS = ['.git/', 'node_modules/', 'web/vendor/', 'docs/superpowers/', 'design/', '.impeccable/'];
const EXCLUDED_FILES = ['LICENSE', 'THIRD_PARTY_NOTICES.md', 'CHANGELOG.md', 'PRODUCT.md', 'CLAUDE.md', 'scripts/rebrand.mjs', 'test/rebrand.test.mjs'];

/** Paths the codemod never touches and never reports. */
export function isExcluded(path) {
  const p = path.replace(/\\/g, '/');
  return EXCLUDED_FILES.includes(p) || EXCLUDED_DIRS.some((d) => p.startsWith(d)) || p.includes('/node_modules/');
}

// Old-name spots that must not be rewritten mechanically: souldew's own addresses (any host with souldew in it,
// souldew.app – also the macOS bundle name, which is decided by hand – and pages on other sites named after it).
const PROTECTED = /https?:\/\/[^/\s"'`<>)]*souldew[^\s"'`<>)]*|[\w.-]*souldew[\w.\\-]*?\\?\.(?:app|dev)\b|[\w-]+\.(?:com|org|net|io)\/[\w./-]*souldew[\w-]*|souldewapp/g;
const LEFTOVER = /souldew|soullink[ -]studio|studio\.soullink/i;

const FORMER = [['studio.soullink.app', 'gg.routebound.app'], ['SoulLink Studio', 'Routebound'], ['soullink-studio', 'routebound']];

/** Code form: ids, file names, env vars. */
const codeWords = (s) => s.replace(/SOULDEW/g, 'ROUTEBOUND').replace(/Souldew/g, 'Routebound').replace(/souldew/g, 'routebound');

/**
 * Display form – "Routebound" – except where the word is part of an id or a file name (`souldew.exe`, `/opt/souldew`,
 * `souldew-plus`, `souldewMove`, `souldew:nag`): those get the code form. (souldew is never a bare JS identifier.)
 * With `quotedIds` (code and data files) a word that is a whole quoted string – 'souldew', "souldew" – is an id or a
 * name (a package name, a folder, a keychain profile) and gets the code form too; a visible one is fixed by hand.
 */
function displayWords(s, lang, quotedIds) {
  return s.replace(/(SOULDEW|[Ss]ouldew)(s\b|\+)?/g, (m, word, tail, at, all) => {
    if (word === 'SOULDEW') return `ROUTEBOUND${tail || ''}`;
    // (a string escape like the installer's $\r$\n before the word is a line break, not part of an id)
    const before = /\\[nrt]$/.test(all.slice(0, at)) ? ' ' : all[at - 1] || '';
    const after = all.slice(at + m.length);
    const idLike = /[\w/\\.:@-]/.test(before) || (!tail && /^(?:[\w/\\]|:[\w/]|\.[a-zA-Z]|-[a-z0-9<$])/.test(after))
      || (quotedIds && !tail && /['"`]/.test(before) && after[0] === before);
    if (idLike) return codeWords(m);
    if (tail === '+') return 'Routebound+';
    if (tail === 's') return lang === 'en' ? 'Routebound\'s' : 'Routebounds';
    return 'Routebound';
  });
}

/** Applies `fn` to the parts of a line outside protected addresses. */
function outsideProtected(line, fn) {
  let out = '';
  let last = 0;
  for (const m of line.matchAll(PROTECTED)) {
    out += fn(line.slice(last, m.index)) + m[0];
    last = m.index + m[0].length;
  }
  return out + fn(line.slice(last));
}

const former = (s) => FORMER.reduce((acc, [from, to]) => acc.split(from).join(to), s);

/** Rewrites one segment of a line (no credit text in it) in display or code form. */
function segment(s, display, lang, quotedIds) {
  return outsideProtected(former(s.split('souldewapp/souldew').join(REPO)), display ? (x) => displayWords(x, lang, quotedIds) : codeWords);
}

const langOf = (path) => (path.match(/(?:^|\/)i18n\/([a-z]{2})\.json$/) || [])[1] || (/\.(md|html)$/.test(path) ? 'en' : '');

/**
 * How a file is split into display and code: [{ text, display }] pieces covering the whole text. Display pieces still
 * keep ids and file names in code form (displayWords decides per word); code pieces never get "Routebound".
 */
function pieces(text, path) {
  const p = path.replace(/\\/g, '/');
  // native sources and patches (C identifiers, symbols, build flags) and the CI workflows (binary, package and process
  // names in shell commands): code form only
  if (p.startsWith('native/') || p.startsWith('.github/workflows/') || /\.(?:c|h|cc|cpp|hpp|patch|diff|cmake)$/.test(p)) return [{ text, display: false }];
  if (/(?:^|\/)i18n\/[a-z]{2}\.json$/.test(p)) {
    // keys are ids, values are display texts
    return text.split(/(?<=\n)/).flatMap((line) => {
      const m = line.match(/^(\s*"(?:[^"\\]|\\.)*"\s*:\s*)([\s\S]*)$/);
      return m ? [{ text: m[1], display: false }, { text: m[2], display: true }] : [{ text: line, display: false }];
    });
  }
  // Markdown: inline code and fenced blocks are code (`routebound starten.bat`)
  if (p.endsWith('.md')) return splitBy(text, /```[\s\S]*?```|`[^`\n]*`/g, false, true);
  return [{ text, display: true }];
}

/** Splits text at the matches of `re`: matches get display = `inMatch`, the rest display = `outside`. */
function splitBy(text, re, inMatch, outside) {
  const out = [];
  let last = 0;
  for (const m of text.matchAll(re)) {
    out.push({ text: text.slice(last, m.index), display: outside }, { text: m[0], display: inMatch });
    last = m.index + m[0].length;
  }
  out.push({ text: text.slice(last), display: outside });
  return out;
}

/** The rebranded text of a file at `path` (repo-relative). Lines with the credit text are left as they are. */
export function rebrandText(text, path) {
  const p = path.replace(/\\/g, '/');
  const lang = langOf(p);
  // text files (translations, docs, pages, the installer's strings, issue forms): a quoted word there is a text
  const quotedIds = !/(?:^|\/)i18n\/[a-z]{2}\.json$|\.(?:md|html|nsh|ya?ml)$/.test(p);
  return pieces(text, path).map(({ text: t, display }) => t.split(/(?<=\n)/)
    .map((line) => (line.includes(CREDIT) ? line : segment(line, display, lang, quotedIds))).join('')).join('');
}

/** Lines that still carry the old name (souldew, SoulLink Studio, soullink-studio), except credit lines. */
export function brandLeftovers(text, path) {
  const out = [];
  text.split(/\r?\n/).forEach((line, i) => {
    if (LEFTOVER.test(line) && !line.includes(CREDIT)) out.push({ line: i + 1, text: line });
  });
  return out;
}

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/** Tracked files (git ls-files: untracked ones are ignored), minus the exclusions. */
function trackedFiles(cwd) {
  return execFileSync('git', ['ls-files', '-z'], { cwd, encoding: 'utf8', maxBuffer: 64 << 20 }).split('\0').filter((f) => f && !isExcluded(f));
}

const isBinary = (buf) => buf.subarray(0, 8192).includes(0);

function readText(cwd, f) {
  let buf;
  try {
    buf = readFileSync(join(cwd, f));
  } catch {
    return null; // deleted in the work tree
  }
  return isBinary(buf) ? null : buf.toString('utf8');
}

/** Every leftover in the repo: `{ file, line, text }`; a brand-named path is reported with line 0. */
export function repoLeftovers(cwd = root) {
  const out = [];
  for (const f of trackedFiles(cwd)) {
    if (LEFTOVER.test(f)) out.push({ file: f, line: 0, text: '(file name)' });
    const text = readText(cwd, f);
    if (text != null) for (const l of brandLeftovers(text, f)) out.push({ file: f, ...l });
  }
  return out;
}

/** Rewrites every tracked text file, then renames brand-named files with git mv. Returns the changed paths. */
export function applyRebrand(cwd = root) {
  const changed = [];
  for (const f of trackedFiles(cwd)) {
    const text = readText(cwd, f);
    if (text == null) continue;
    const next = rebrandText(text, f);
    if (next !== text) {
      writeFileSync(join(cwd, f), next);
      changed.push(f);
    }
  }
  for (const f of trackedFiles(cwd)) {
    const to = codeWords(former(f));
    if (to !== f) {
      execFileSync('git', ['mv', f, to], { cwd });
      changed.push(`${f} → ${to}`);
    }
  }
  return changed;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  if (process.argv.includes('--check')) {
    const left = repoLeftovers();
    for (const l of left) console.log(`${l.file}:${l.line}: ${l.text.trim().slice(0, 200)}`);
    if (left.length) {
      console.error(`\n${left.length} brand leftover(s). Run node scripts/rebrand.mjs, then fix addresses by hand.`);
      process.exit(1);
    }
    console.log('no brand leftovers');
  } else {
    const changed = applyRebrand();
    console.log(`${changed.length} file(s) changed`);
  }
}
