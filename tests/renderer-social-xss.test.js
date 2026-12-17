'use strict';

// Static XSS / browser-hygiene sweep over renderer/social/** (Area e).
//
// The renderer modules are vanilla-JS ESM that load in the Electron renderer
// process — they have NO Node access and must escape all user data before it
// reaches an HTML string. We can't (and don't want to) execute them here, so
// this is a pure file-read + regex/string audit, matching the test-only
// file-read pattern used by scroll-preserve.test.js (no DOM, no jsdom, no new deps).
//
// What it pins, across every .js under renderer/social/ (recursing views/,
// layout/, adapters/):
//   1. ZERO inline DOM event-handler ATTRIBUTES (onclick=, onerror=, …).
//   2. ZERO direct Node access (require(, process.x, module.exports,
//      __dirname/__filename, window.require) — these are browser modules.
//   3. Every views/ and layout/ file that interpolates into an HTML template
//      literal imports escapeHtml from ../lib.js (or ../../lib.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SOCIAL_ROOT = path.join(__dirname, '..', 'renderer', 'social');

// Recursively collect every .js file under renderer/social/. Done at runtime so
// the sweep stays honest as files are added/removed rather than hard-coding a
// list that silently goes stale.
function collectJsFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...collectJsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      out.push(full);
    }
  }
  return out.sort();
}

const ALL_FILES = collectJsFiles(SOCIAL_ROOT);
const rel = (p) => path.relative(SOCIAL_ROOT, p);
const read = (p) => fs.readFileSync(p, 'utf8');

// --- Sanity: the sweep actually has files and lib.js exports escapeHtml -------

test('sweep discovers renderer/social .js files and lib.js exports escapeHtml', () => {
  assert.ok(ALL_FILES.length > 0, 'expected at least one .js file under renderer/social');
  const lib = read(path.join(SOCIAL_ROOT, 'lib.js'));
  // The whole contract below leans on escapeHtml being a real named export.
  assert.match(lib, /export\s+function\s+escapeHtml\s*\(/);
});

// --- (1) No inline DOM event-handler attributes ------------------------------

// Chosen regex, documented per the task brief:
//
//   /[`"'\s]on(click|input|change|submit|mouseover|mousedown|mouseup|keydown|
//     keyup|keypress|load|error|focus|blur|wheel|scroll|drag|drop)=/
//
// We anchor on a quote, backtick, or whitespace immediately before `on` and
// require a literal `=` immediately after the event name. Inside the backtick
// HTML these modules emit, an inline handler looks like `<b onclick="...">` or
// `<b onclick=...>` — always preceded by whitespace (the attribute separator)
// and always followed by `=`. That anchoring is what keeps this from
// false-matching prose or JS that merely contains the substring:
//   - addEventListener('error', …)  → `error` is followed by `'`, not `=`.
//   - el.onerror = fn              → preceded by `.`, not quote/space (and the
//                                     codebase has none of these anyway).
//   - "Comparison" / "monitor"     → `on` not at a word start after a separator.
// data-action="…" (the codebase's delegated-event convention) is untouched
// because `action` is not in the event list.
const INLINE_HANDLER_RE = /[`"'\s]on(?:click|input|change|submit|mouseover|mousedown|mouseup|keydown|keyup|keypress|load|error|focus|blur|wheel|scroll|drag|drop)=/;

for (const file of ALL_FILES) {
  test(`no inline DOM event-handler attribute in ${rel(file)}`, () => {
    const src = read(file);
    const m = src.match(INLINE_HANDLER_RE);
    assert.equal(
      m,
      null,
      m ? `found inline handler attribute near: ${JSON.stringify(m[0])}` : '',
    );
  });
}

// Guard the regex itself so a future weakening of the pattern can't silently
// turn this whole section into a no-op. These strings represent the real
// shapes we must catch and the real shapes we must allow.
test('inline-handler regex catches attribute usage but allows addEventListener/data-action', () => {
  assert.match('<button onclick="x()">', INLINE_HANDLER_RE);
  assert.match('<img src=x onerror=alert(1)>', INLINE_HANDLER_RE);
  assert.match('<input oninput="f()">', INLINE_HANDLER_RE);
  assert.doesNotMatch("el.addEventListener('error', fn)", INLINE_HANDLER_RE);
  assert.doesNotMatch('<button data-action="route">', INLINE_HANDLER_RE);
  assert.doesNotMatch('// streamed from the main process. We mirror', INLINE_HANDLER_RE);
});

// --- (2) No direct Node access (these are browser ESM modules) ---------------

// Each probe is anchored to the real syntax, not loose substrings:
//   - require(      : \brequire\(  → a require call, not "requirement(".
//   - process.<id>  : process\.[A-Za-z_$] → property access, not prose like
//                     "the main process. We mirror …" (space, not identifier).
//   - module.exports: CommonJS export marker.
//   - __dirname / __filename : Node-only globals.
//   - window.require: Electron nodeIntegration escape hatch.
const NODE_ACCESS_PROBES = [
  { name: 'require( call', re: /\brequire\(/ },
  { name: 'process.<member> access', re: /process\.[A-Za-z_$]/ },
  { name: 'module.exports', re: /module\.exports/ },
  { name: '__dirname / __filename', re: /__dirname|__filename/ },
  { name: 'window.require', re: /window\.require/ },
];

for (const file of ALL_FILES) {
  test(`no direct Node access in ${rel(file)}`, () => {
    const src = read(file);
    for (const probe of NODE_ACCESS_PROBES) {
      const m = src.match(probe.re);
      assert.equal(
        m,
        null,
        m ? `${rel(file)} uses ${probe.name} (matched ${JSON.stringify(m[0])})` : '',
      );
    }
  });
}

// Guard the Node-access probes: confirm they fire on real Node syntax and stay
// quiet on the prose-with-"process." that legitimately lives in app.js comments.
test('Node-access probes catch real syntax but not prose containing "process."', () => {
  const procRe = NODE_ACCESS_PROBES.find((p) => p.name === 'process.<member> access').re;
  const reqRe = NODE_ACCESS_PROBES.find((p) => p.name === 'require( call').re;
  assert.match("const fs = require('fs')", reqRe);
  assert.match('process.env.NODE_ENV', procRe);
  assert.doesNotMatch('events stream from the main process. We mirror', procRe);
  assert.doesNotMatch('this is a requirement for the build', reqRe);
});

// --- (3) Interpolating views/ & layout/ files import escapeHtml --------------

// A file "interpolates into HTML" if it contains a template literal with a
// `${…}` substitution. We detect that with the literal two-char sequence "${"
// (every interpolation, HTML or not, contains it). Files that interpolate are
// emitting dynamic strings and MUST route user data through escapeHtml; we
// assert the import exists. A file with no `${` at all is exempt.
const HTML_DIRS = [
  path.join(SOCIAL_ROOT, 'views'),
  path.join(SOCIAL_ROOT, 'layout'),
];

const ESCAPE_IMPORT_RE = /import\s*{[^}]*\bescapeHtml\b[^}]*}\s*from\s*['"]\.\.?(?:\/\.\.)?\/lib\.js['"]/s;

const htmlDirFiles = ALL_FILES.filter((f) =>
  HTML_DIRS.some((d) => f.startsWith(d + path.sep)),
);

test('found view/layout files to audit for escapeHtml imports', () => {
  assert.ok(htmlDirFiles.length > 0, 'expected files under views/ and layout/');
});

for (const file of htmlDirFiles) {
  const src = read(file);
  const interpolates = src.includes('${');
  if (!interpolates) {
    // Exempt: nothing dynamic is interpolated, so no escaping obligation.
    test(`${rel(file)} has no template interpolation (exempt from escapeHtml import)`, () => {
      assert.ok(!src.includes('${'));
    });
    continue;
  }
  test(`${rel(file)} interpolates and imports escapeHtml from lib.js`, () => {
    assert.match(
      src,
      ESCAPE_IMPORT_RE,
      `${rel(file)} interpolates into a template literal but does not import escapeHtml from ../lib.js`,
    );
  });
}

// Guard the import regex: it must accept both ../lib.js and ../../lib.js forms
// (single- and multi-line) and reject an import that omits escapeHtml.
test('escapeHtml-import regex accepts ../lib.js and ../../lib.js, rejects missing escapeHtml', () => {
  assert.match("import { escapeHtml } from '../lib.js';", ESCAPE_IMPORT_RE);
  assert.match("import { escapeHtml, formatCompactNumber } from '../lib.js';", ESCAPE_IMPORT_RE);
  assert.match("import {\n  escapeHtml,\n  formatRelativeTime,\n} from '../lib.js';", ESCAPE_IMPORT_RE);
  assert.match("import { escapeHtml } from '../../lib.js';", ESCAPE_IMPORT_RE);
  assert.doesNotMatch("import { formatCompactNumber } from '../lib.js';", ESCAPE_IMPORT_RE);
});

// --- (4) screens/** — the REAL HTML surface (Wave 2 security audit, Medium) --
//
// THE BLIND SPOT this closes: section (3) audits `views/` and `layout/` only —
// 27 files. Every screen this product actually renders lives under `screens/`
// (190 .js files), and none of them was covered, so the escapeHtml-import gate
// was auditing the smaller half of the renderer.
//
// THE JUDGMENT PROBLEM: `screens/` is not all views. It holds handlers,
// adapters, compute modules and registries that emit no markup at all, and
// section (3)'s "does the source contain `${`" test is far too blunt for it —
// nearly every module interpolates SOMETHING (a log line, a URL, a key). Worse,
// this codebase's comments are unusually rich in markup: handlers routinely
// document the DOM they listen to ("Native <select> → only act on 'change'"),
// so a naive source-wide tag regex flags 17 files that emit nothing.
//
// THE HEURISTIC, stated so it can be argued with:
//
//   A file EMITS HTML when at least one of its STRING OR TEMPLATE LITERALS
//   contains an HTML opening tag AND that same literal is DYNAMIC — it either
//   carries a `${…}` substitution, or is concatenated with a non-literal
//   operand (`'<div class="x">' + name`).
//
// Three deliberate properties:
//   • COMMENT-BLIND. Literals are extracted by a scanner that skips `//` and
//     `/* */`, so prose about `<select>` is invisible to it. This is what makes
//     the gate usable on handlers at all.
//   • STATIC MARKUP IS EXEMPT. A constant like data/health/handlers.js's
//     RECEIPT_CHECK ('<svg …>' + '<path …/></svg>') is two literals joined to
//     each other with no value flowing in — nothing to escape, so no import is
//     owed. Hence the "non-literal operand" clause.
//   • MARKER STRINGS ARE EXEMPT. meeting/adapter.js's
//     SECTION_MARK = '<section class="rep-section' is markup used to COUNT
//     sections in an already-built document, never to build one.
//
// AND WHAT COUNTS AS ESCAPING: `escapeHtml` from lib.js, or `pr`/`nw`/`dsp`
// from adapters/_shared/format.js — each of those wraps escapeHtml itself
// (format.js:245-247, :275-280) and is this codebase's declared way to print
// prose and values on a face. settings/sections/team.js is the live example:
// it interpolates IPC values through `pr()`/`nw()` and says so in its own
// header note. Demanding escapeHtml there would be demanding a redundant
// import, not more safety.
//
// The scanner and both regexes are guarded by their own rows at the end, so a
// future weakening cannot silently turn this section into a no-op.

const SCREENS_ROOT = path.join(SOCIAL_ROOT, 'screens');
// Wave 3 security-audit A1: components/ and core/ also carry HTML-emitting
// modules (e.g. components/chart-table.js); gate them with the same scanner.
const EMIT_ROOTS = [
  SCREENS_ROOT,
  path.join(SOCIAL_ROOT, 'components'),
  path.join(SOCIAL_ROOT, 'core'),
];

// Extract every string/template literal, skipping comments. Returns
// { text, dynamic } per literal — `dynamic` meaning a value can flow into it.
function extractLiterals(src) {
  const out = [];
  const n = src.length;
  let i = 0;
  function push(text, interp, start, end) {
    let a = start - 1;
    while (a >= 0 && /\s/.test(src[a])) a--;
    let b = end;
    while (b < n && /\s/.test(src[b])) b++;
    let concat = false;
    // Concatenated with something that is NOT another literal — i.e. a value.
    if (src[b] === '+') {
      let k = b + 1;
      while (k < n && /\s/.test(src[k])) k++;
      if (!/['"`]/.test(src[k] || '')) concat = true;
    }
    if (src[a] === '+') {
      let k = a - 1;
      while (k >= 0 && /\s/.test(src[k])) k--;
      if (!/['"`]/.test(src[k] || '')) concat = true;
    }
    out.push({ text, dynamic: interp || concat });
  }
  while (i < n) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; continue; }
    if (c === '/' && src[i + 1] === '*') { i += 2; while (i < n && !(src[i] === '*' && src[i + 1] === '/')) i++; i += 2; continue; }
    if (c === "'" || c === '"') {
      const q = c; const start = i; i++; let buf = '';
      while (i < n && src[i] !== q) {
        if (src[i] === '\\') { i += 2; buf += ' '; continue; }
        if (src[i] === '\n') break;
        buf += src[i]; i++;
      }
      i++; push(buf, false, start, i); continue;
    }
    if (c === '`') {
      const start = i; i++; let buf = ''; let interp = false;
      while (i < n) {
        if (src[i] === '\\') { i += 2; buf += ' '; continue; }
        if (src[i] === '`') { i++; break; }
        if (src[i] === '$' && src[i + 1] === '{') {
          interp = true; i += 2; let d = 1;
          while (i < n && d > 0) {
            const ch = src[i];
            if (ch === '{') d++;
            else if (ch === '}') d--;
            else if (ch === '`') { // nested template inside the substitution
              i++; let dd = 0;
              while (i < n) {
                if (src[i] === '\\') { i += 2; continue; }
                if (src[i] === '`' && dd === 0) break;
                if (src[i] === '$' && src[i + 1] === '{') { dd++; i += 2; continue; }
                if (src[i] === '}' && dd > 0) dd--;
                i++;
              }
            } else if (ch === "'" || ch === '"') {
              const q2 = ch; i++;
              while (i < n && src[i] !== q2) { if (src[i] === '\\') i++; i++; }
            }
            i++;
          }
          buf += ' '; continue;
        }
        buf += src[i]; i++;
      }
      push(buf, interp, start, i); continue;
    }
    i++;
  }
  return out;
}

const HTML_TAG_RE = /<(?:div|span|button|a|p|ul|ol|li|table|tbody|thead|tr|td|th|section|aside|header|footer|nav|h[1-6]|svg|g|path|circle|rect|line|text|label|form|input|details|summary|img|figure|strong|em|small|br|hr|canvas|select|option|textarea|main|article|pre|code|tspan|polyline|polygon|use|defs|template)(?=[\s>/])/;

const ESCAPE_HELPER_RE = /import\s*{[^}]*\b(?:escapeHtml|pr|nw|dsp)\b[^}]*}\s*from\s*['"`][^'"`]*(?:lib\.js|_shared\/format\.js)['"`]/s;

// 1.9 Plan B, Task 8a fix round 1: kit files (components/kit/**) may import
// only from components/kit/ (the purity rule: the capture window loads them
// too), so they take escapeHtml from the kit's own helper, components/kit/
// _html.js, written as `./_html.js`. That import counts ONLY for a file under
// components/kit/; anywhere else an `_html.js` import is not an escaping
// helper. The kit helper is pinned to lib.js's rule below (same body, same
// output).
const KIT_DIR = path.join(SOCIAL_ROOT, 'components', 'kit');
const KIT_ESCAPE_RE = /import\s*{[^}]*\bescapeHtml\b[^}]*}\s*from\s*['"`]\.\/_html\.js['"`]/s;

function importsEscapeHelper(file, src) {
  if (ESCAPE_HELPER_RE.test(src)) return true;
  return path.dirname(file) === KIT_DIR && KIT_ESCAPE_RE.test(src);
}

function emitsDynamicHtml(src) {
  return extractLiterals(src).some((l) => l.dynamic && HTML_TAG_RE.test(l.text));
}

// TRUSTED-MARKUP EXEMPTIONS (each reviewed by the Wave 3 security audit):
// these files interpolate only internally generated markup (icon()/glyph SVG
// strings, self-built skeleton rows), never VM or user data. Re-review before
// extending this list — a new interpolation of VM data revokes the exemption.
//
// 2026-09-27 optimize-16 widgets: screens/today/widgets/posts.js's one raw
// tag literal (`'<span class="wk-thumbs">' + posts.map(postThumbHTML) + …`)
// wraps ONLY `postThumbHTML`'s own return value (latest-posts.js:691-713),
// which escapes every value it interpolates (tint, art.url, fallback text)
// before this file ever sees it — posts.js concatenates already-escaped
// markup, not a raw value of its own. Every string posts.js DOES own (win,
// hero, sup, label, value…) goes through `bodyHTML`/`emptyHTML`
// (wk-anatomy.js), which escapes them itself ("Every string passes through
// escapeHtml here, once" — wk-anatomy.js's own header). Reviewed here rather
// than importing an unused escapeHtml into posts.js for the sake of this regex.
//
// 2026-09-27 optimize-16 widgets: screens/today/widgets/release.js's one raw
// tag literal (`'<span class="wk-cover">' + gridCoverHTML(pick.rel, {}) + …`)
// wraps ONLY `gridCoverHTML`'s own return value (screens/music/catalog/
// view.js's exported cover helper), which escapes the artwork URL and the
// monogram text itself before release.js ever sees them — same shape as the
// posts.js exemption above, one already-escaped fragment concatenated, not a
// raw value of release.js's own. Every string release.js DOES own (win,
// hero, sup, title, dateLine, list rows…) goes through `bodyHTML`/`emptyHTML`
// (wk-anatomy.js), which escapes them itself.
const TRUSTED_MARKUP_FILES = new Set([
  path.join(SOCIAL_ROOT, 'components', 'run-row.js'),
  path.join(SOCIAL_ROOT, 'components', 'skeleton.js'),
  path.join(SOCIAL_ROOT, 'screens', 'today', 'widgets', 'posts.js'),
  path.join(SOCIAL_ROOT, 'screens', 'today', 'widgets', 'release.js'),
]);

const screenFiles = ALL_FILES.filter((f) =>
  EMIT_ROOTS.some((r) => f.startsWith(r + path.sep)) && !TRUSTED_MARKUP_FILES.has(f));
const emittingScreens = screenFiles.filter((f) => emitsDynamicHtml(read(f)));

test('the screens/** sweep sees the real surface and classifies a meaningful slice of it as HTML-emitting', () => {
  assert.ok(screenFiles.length >= 150, `expected the full screens tree, saw ${screenFiles.length}`);
  assert.ok(emittingScreens.length >= 60,
    `the heuristic must not collapse to near-zero — saw ${emittingScreens.length} emitting files`);
  assert.ok(emittingScreens.length < screenFiles.length,
    'nor may it flag every file — handlers and adapters emit no markup');
});

for (const file of emittingScreens) {
  test(`${rel(file)} emits dynamic HTML and imports an escaping helper`, () => {
    assert.ok(
      importsEscapeHelper(file, read(file)),
      `${rel(file)} builds HTML from values but imports neither escapeHtml (lib.js, or ./_html.js in components/kit/) nor pr/nw/dsp (_shared/format.js)`,
    );
  });
}

// --- Guards on section (4)'s own machinery ----------------------------------

test('the literal scanner is comment-blind: markup discussed in prose is not markup emitted', () => {
  const src = [
    '// Native <select> → only act on \'change\'.',
    '/* the `<a href="#/x">` anchor — no hashchange navigation */',
    'export const NAME = `plain ${value}`;',
  ].join('\n');
  assert.equal(emitsDynamicHtml(src), false);
});

test('the heuristic exempts STATIC markup constants and marker strings, and catches real emission', () => {
  // data/health/handlers.js's RECEIPT_CHECK shape: two literals, no value.
  assert.equal(emitsDynamicHtml(
    "const C = '<svg class=\"c\" viewBox=\"0 0 16 16\">' + '<path d=\"M3 8\"></path></svg>';",
  ), false, 'static markup joined to static markup has nothing to escape');
  // meeting/adapter.js's SECTION_MARK shape: markup used to COUNT, not build.
  assert.equal(emitsDynamicHtml("const SECTION_MARK = '<section class=\"rep-section';"), false);
  // The real shapes, both grammars this codebase uses.
  assert.equal(emitsDynamicHtml('const h = `<div class="x">${name}</div>`;'), true);
  assert.equal(emitsDynamicHtml("const h = '<div class=\"x\">' + name + '</div>';"), true);
});

test('the escaping-helper regex accepts lib.js and _shared/format.js, and rejects an import of neither', () => {
  assert.match("import { escapeHtml } from '../../lib.js';", ESCAPE_HELPER_RE);
  assert.match("import { escapeHtml } from '../../../lib.js';", ESCAPE_HELPER_RE);
  assert.match("import { pr, nw } from '../../../adapters/_shared/format.js';", ESCAPE_HELPER_RE);
  assert.match("import {\n  pr,\n  dsp,\n} from '../../adapters/_shared/format.js';", ESCAPE_HELPER_RE);
  assert.doesNotMatch("import { formatCompactNumber } from '../../lib.js';", ESCAPE_HELPER_RE);
  assert.doesNotMatch("import { escapeHtml } from './somewhere-else.js';", ESCAPE_HELPER_RE);
});

test('the HTML-tag regex catches markup and stays quiet on comparisons and arrow prose', () => {
  assert.match('<div class="x">', HTML_TAG_RE);
  assert.match('<svg viewBox="0 0 1 1">', HTML_TAG_RE);
  assert.match('<br/>', HTML_TAG_RE);
  assert.doesNotMatch('a < b && c > d', HTML_TAG_RE);
  assert.doesNotMatch('rows.filter((r) => r.value < params.max)', HTML_TAG_RE);
  assert.doesNotMatch('<Unknown>', HTML_TAG_RE);
});

// --- 1.9 Plan B, Task 8a fix round 1: the kit's escape helper ---------------

test('the kit helper import counts only for a file in components/kit/', () => {
  const src = "import { escapeHtml } from './_html.js';\nexport const x = (v) => `<span>${escapeHtml(v)}</span>`;";
  assert.equal(importsEscapeHelper(path.join(KIT_DIR, 'segmented.js'), src), true);
  assert.equal(importsEscapeHelper(path.join(SOCIAL_ROOT, 'components', 'controls.js'), src), false,
    'a file outside components/kit/ importing an _html.js is not escaping');
  assert.equal(importsEscapeHelper(path.join(SOCIAL_ROOT, 'screens', 'music', 'view.js'),
    "import { escapeHtml } from '../../components/kit/_html.js';"), false, 'nor by reaching into the kit');
  assert.equal(importsEscapeHelper(path.join(KIT_DIR, 'x.js'), "import { escapeHtml } from './_other.js';"), false);
  assert.equal(importsEscapeHelper(path.join(KIT_DIR, 'sub', 'x.js'), "import { escapeHtml } from './_html.js';"), false,
    'only the kit folder itself, where _html.js lives');
});

function fnBody(src, name) {
  const at = src.indexOf(`export function ${name}(`);
  assert.ok(at !== -1, `${name} is exported`);
  const open = src.indexOf('{', at);
  let depth = 0;
  for (let i = open; i < src.length; i += 1) {
    if (src[i] === '{') depth += 1;
    else if (src[i] === '}') { depth -= 1; if (depth === 0) return src.slice(at, i + 1).replace(/\s+/g, ' ').trim(); }
  }
  throw new Error(`${name}: no closing brace`);
}

test('the kit escapeHtml is the same function body as lib.js escapeHtml', () => {
  const kit = fnBody(read(path.join(KIT_DIR, '_html.js')), 'escapeHtml');
  const lib = fnBody(read(path.join(SOCIAL_ROOT, 'lib.js')), 'escapeHtml');
  assert.equal(kit, lib);
  assert.doesNotMatch(read(path.join(KIT_DIR, '_html.js')), /[\u202a-\u202e\u2066-\u2069]/,
    'no invisible bidi character sits in the kit helper source');
});

test('the kit escapeHtml gives the same output as lib.js on hostile inputs', async () => {
  const { pathToFileURL } = require('node:url');
  const kit = (await import(pathToFileURL(path.join(KIT_DIR, '_html.js')).href)).escapeHtml;
  const lib = (await import(pathToFileURL(path.join(SOCIAL_ROOT, 'lib.js')).href)).escapeHtml;
  const inputs = ['<', '>', '&', '"', "'", null, undefined, 42, '<b x="1">\'a\' & b</b>', 'ab\u202Ecd\u2066ef'];
  for (const v of inputs) assert.equal(kit(v), lib(v), `same output for ${JSON.stringify(String(v))}`);
  assert.equal(kit('ab\u202Ecd\u2066ef'), 'abcdef', 'the bidi controls are dropped');
});
