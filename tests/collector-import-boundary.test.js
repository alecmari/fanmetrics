'use strict';

// Collector ("trailer") import-boundary scan — U3, internal campaign.
//
// Why this exists: desktop-side collection is a TRAILER. It is bolted on, not
// welded in, and it is removed wholesale when server-side collection lands
// (docs/alpha/INTERNAL-OPERATIONAL-PLAN.md — Trailer Contract, seam markers).
// A boundary that is only written down erodes silently; this static scan turns
// it into a build-time fact, so the day the trailer is unhooked the compiler of
// record is this test rather than a runtime "Cannot find module" in production.
//
// Two ratchets:
//
//   (a) Nothing outside src/scrapers/** may require into src/scrapers/**,
//       except a small hand-maintained allowlist of the desktop runners that
//       legitimately drive collection today.
//
//   (b) The permanent core — electron/v2/read-models/** — may not require into
//       ANY trailer tree. This passes on an unmodified tree (zero violations at
//       the time of writing); it is a ratchet against future erosion, not a fix
//       for an existing break.
//
// Scan scope excludes tests/** and scripts/**. Both legitimately import the
// scrapers directly: 20+ test files pin scraper behavior, and the operator
// scripts (scripts/tiktok-comments-endtoend.js, scripts/tiktok-comments-live.js,
// scripts/tiktok-production-path.js) drive them end to end. Neither ships as
// application code, so neither constrains the boundary.
//
// Adding an allowlist entry is legitimate ONLY when a desktop-side module must
// drive collection today AND the entry is expected to disappear with the
// trailer. It is NOT legitimate as a way to quiet this test for core code —
// core code reaches collection through the versioned client, never by import.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO = path.resolve(__dirname, '..');

// Trees scanned for assertion (a). tests/ and scripts/ are excluded — see above.
//
// Each root carries a floor on how many .js files the walk must find. A static
// scan whose roots are missing, renamed, or mis-resolved walks nothing and then
// reports zero violations — a green that means "I looked nowhere", which is the
// worst possible failure mode for a boundary ratchet. These floors make the scan
// fail closed instead.
//
// The floors are deliberately slack, roughly 60% of the real counts on
// 2026-07-31 (electron 242, src 28, renderer 225 — 495 total). They are sized to
// catch a root that vanished or resolved to the wrong place, NOT to police
// legitimate file deletion; a tree may shrink a long way before it trips. Ratchet
// them upward only if a root's true count grows enough that the floor stops
// distinguishing "scanned the tree" from "scanned a fragment of it".
const SCAN_ROOTS = ['electron', 'src', 'renderer'];
const MIN_FILES_PER_ROOT = { electron: 150, src: 15, renderer: 130 };

// (a) Modules outside src/scrapers/** that may import it. Every entry here is
// expected to be deleted or rewired when server-side collection lands.
const SCRAPER_IMPORT_ALLOWLIST = new Set([
  'electron/scraper-runner.js',
  'electron/comments-runner.js',
  // TEMPORARY EXCEPTION: a single lazy require of src/scrapers/post-refresh
  // inside the POST_DETAIL_REFRESH handler body (electron/ipc-contract.js
  // declares the channel). Retire this entry when collection moves behind the
  // versioned collector client; do not treat it as precedent for new importers.
  'electron/ipc-handlers.js',
]);

// (b) Trees the permanent core must never reach into. Extend this list as more
// core trees are brought under the rule (read models are the first).
const TRAILER_TREES = [
  'src/scrapers/',
  'electron/scraper-runner.js',
  'electron/comments-runner.js',
  'electron/tiktok/',
  'electron/connectors/',
  'electron/connections/',
];

const CORE_TREE = 'electron/v2/read-models';

// Floor for assertion (b), sized the same way as MIN_FILES_PER_ROOT: roughly 65%
// of the real count on 2026-07-31 (44 .js files under electron/v2/read-models).
// Without it, assertion (b) passes on a tree that was renamed away and replaced
// by a single shim — it would have scanned one file and reported zero
// violations. Ratchet upward only when the true count grows enough that this
// number stops distinguishing "scanned the tree" from "scanned a fragment".
const MIN_FILES_CORE_TREE = 28;

// ---------------------------------------------------------------------------
// Specifier extraction — ONE arm, an espree parse, and no fallback
//
// Scope: static top-level AND lazy in-body require(...), which is what both
// halves of the boundary have to catch. Deliberately require-specific rather
// than a bare substring search: a path mentioned in a comment or a log string
// is not an import and must not fail the build. ESM `import` forms are NOT
// scanned — the trees under scan are CommonJS, and widening the module forms
// covered is a separate decision from the evasions closed here.
//
// The first evasion closed (round 3): extraction used to apply a regex to one
// line at a time, so a call written as
//
//     require(
//       '../src/scrapers/tiktok'
//     )
//
// was never seen by the scanner and imported trailer code under a green build.
// Whitespace inside a call is a formatter's business, not a boundary's, so
// extraction runs against WHOLE file content.
//
// Why a single arm. The first cut of that fix carried a second, regex-based
// arm over comment-blanked source for the case where espree is absent or a
// file does not parse. Two scanners for one boundary is two behaviors, and
// review demonstrated they were not the same behavior: the fallback missed
// `(require)('…')`, a unicode-escaped `require`, and a unicode-escaped
// specifier (which reached the path check still encoded), while ALSO producing
// false positives the AST arm does not — a require named inside a string, and
// a comment left live because a division slash was misread as a regex literal.
// A weaker-but-green fallback is the worst outcome available to a ratchet, so
// the fallback is gone. espree absence and unparseable files now FAIL LOUD.
//
// espree ships as a dependency of the `eslint` devDependency that `npm run
// lint` already requires, so it is present wherever this suite legitimately
// runs. It is a transitive dependency rather than a direct one, which is
// precisely why its absence must be an error and never a silent downgrade.
//
// The scanner takes the first argument of a require() call and folds it to a
// static specifier when it can:
//
//   * a string literal — `require('x')`
//   * a template literal with no substitutions — require(`x`)
//   * a `+` chain of the above, at any depth — `require('../src/' + 'scrapers/x')`
//
// Node resolves all three into the same module, so all three are imports.
//
// DELIBERATE TRIPWIRE LIMITATION: a genuinely dynamic specifier — an
// identifier, a call, or a template with a `${}` substitution — is not folded
// and is not reported. Such a specifier is not statically knowable, and
// guessing at it would trade this scan's zero false-positive property for
// speculation. This is a static ratchet against drift and formatter shapes,
// not a defense against an author deliberately computing a path at runtime to
// evade it; that case is a code-review question, not a scanner question.
//
// Taking the FIRST argument also accepts `require('x', extra)`, which the
// original single-line regex rejected: Node ignores the extra argument and
// loads the module regardless, so treating it as an import is the honest
// reading of the same construct.
// ---------------------------------------------------------------------------

const _espree = (() => {
  try {
    require.resolve('espree');
    return require('espree');
  } catch {
    return null;
  }
})();

const ESPREE_UNAVAILABLE =
  'espree unavailable — the collector import boundary cannot be verified. ' +
  'This test refuses to fall back to a weaker scanner, because a boundary ' +
  'ratchet that quietly checks less is worse than one that fails. espree ' +
  'comes in with the `eslint` devDependency that `npm run lint` requires: ' +
  'run `npm install` (or repair node_modules) and re-run. Do NOT "fix" this ' +
  'by skipping the test.';

// A `require(` callee: the bare identifier, or a member access ending in
// `.require`. The member form is kept because the original `\brequire\(`
// pattern matched it too, and dropping it here would quietly narrow the scan.
function _isRequireCallee(callee) {
  if (!callee) return false;
  if (callee.type === 'Identifier') return callee.name === 'require';
  if (callee.type === 'MemberExpression' && !callee.computed) {
    return callee.property && callee.property.type === 'Identifier' && callee.property.name === 'require';
  }
  return false;
}

// Folds a require() first argument to the specifier Node would resolve, or
// null when it is genuinely dynamic (see the tripwire limitation above).
// Recursive so that `'a' + 'b' + 'c'` — which parses as a left-nested `+`
// chain — folds as readily as the two-part case.
function _staticSpecifier(node) {
  if (!node || typeof node.type !== 'string') return null;
  if (node.type === 'Literal') {
    return typeof node.value === 'string' ? node.value : null;
  }
  if (node.type === 'TemplateLiteral') {
    // Any substitution makes the specifier dynamic; with none, there is
    // exactly one quasi and its cooked value IS the specifier.
    if (node.expressions.length > 0 || node.quasis.length !== 1) return null;
    const cooked = node.quasis[0].value.cooked;
    return typeof cooked === 'string' ? cooked : null;
  }
  if (node.type === 'BinaryExpression' && node.operator === '+') {
    const left = _staticSpecifier(node.left);
    if (left === null) return null;
    const right = _staticSpecifier(node.right);
    if (right === null) return null;
    return left + right;
  }
  return null;
}

// The only extraction arm. Throws (via assert) when espree is missing or the
// source does not parse under either goal — a file the scanner cannot read is
// a file the boundary cannot cover, and that must be red, not skipped.
function _extractRequires(text, label = 'source') {
  assert.ok(_espree, ESPREE_UNAVAILABLE);

  let ast = null;
  let lastError = null;
  for (const sourceType of ['module', 'script']) {
    try {
      ast = _espree.parse(text, { ecmaVersion: 'latest', sourceType, loc: true });
      break;
    } catch (err) {
      lastError = err;
    }
  }
  assert.ok(
    ast,
    `${label} did not parse as either an ES module or a script, so its ` +
      'imports could not be scanned and the boundary cannot be verified for ' +
      `it. Last parse error: ${lastError && lastError.message}`,
  );

  const out = [];
  const visit = (node) => {
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node)) {
      for (const child of node) visit(child);
      return;
    }
    if (typeof node.type !== 'string') return;
    if (node.type === 'CallExpression' && _isRequireCallee(node.callee) && node.arguments.length > 0) {
      const spec = _staticSpecifier(node.arguments[0]);
      if (spec !== null) {
        // Attribute to the line the `require` token starts on, which is what a
        // reader looking for the offender scrolls to.
        out.push({ line: node.callee.loc.start.line, spec });
      }
    }
    for (const key of Object.keys(node)) {
      if (key === 'loc' || key === 'range' || key === 'parent') continue;
      visit(node[key]);
    }
  };
  visit(ast);
  out.sort((a, b) => a.line - b.line);
  return out;
}

// Walks a tree for .js files, FOLLOWING symlinks.
//
// Dirent.isDirectory() is false for a symlink that points at a directory, and a
// symlinked directory's name rarely ends in .js — so a link-based subtree inside
// a scan root used to be skipped entirely while the per-root floor stayed green.
// That is a hole a boundary scan cannot have: what matters is whether a file is
// reachable at the scanned path, not where its realpath happens to live. So this
// stats through links (fs.statSync follows; fs.lstatSync would not) and walks
// linked directories like any other.
//
// `ancestors` holds the realpaths on the current descent and guards against
// symlink cycles (a → b → a would otherwise recurse forever). It is deliberately
// ancestor-scoped rather than a global visited-set: a subtree reachable at two
// different scanned paths is legitimately scanned at both.
function _walkJs(dir, out = [], ancestors = new Set()) {
  if (!fs.existsSync(dir)) return out;
  let real;
  try {
    real = fs.realpathSync(dir);
  } catch {
    return out;
  }
  if (ancestors.has(real)) return out;
  ancestors.add(real);
  for (const name of fs.readdirSync(dir)) {
    if (name === 'node_modules') continue;
    const p = path.join(dir, name);
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      continue; // broken symlink or unreadable entry — nothing to scan
    }
    if (st.isDirectory()) _walkJs(p, out, ancestors);
    else if (st.isFile() && name.endsWith('.js')) out.push(p);
  }
  ancestors.delete(real);
  return out;
}

// Resolve an existing relative require target the same way Node does, then
// canonicalize it through symlinks. `require.resolve()` supplies Node's normal
// extension and directory-index lookup; `realpathSync()` is the security
// boundary that turns an alias such as electron/zz-alias -> src/scrapers into
// the actual trailer path. Missing targets return null so the lexical target can
// still be checked conservatively below.
function _realTargetOf(abs) {
  try {
    const resolved = require.resolve(abs);
    const real = fs.realpathSync(resolved);
    return path.relative(REPO, real).split(path.sep).join('/');
  } catch {
    return null;
  }
}

// Parsing ~500 files three times over (assertion (a), the allowlist check, and
// assertion (b)) is wasted work; nothing under scan changes mid-run.
const _REQUIRES_CACHE = new Map();

// Every require() in a file, as { line, spec, target, realTarget }. `target` is
// the repo-relative lexical path for relative specifiers; `realTarget` is its
// canonical path when Node can resolve it. Both are null for bare package
// specifiers, which can never point inside this repo through a relative alias.
function _requiresOf(absFile) {
  const cached = _REQUIRES_CACHE.get(absFile);
  if (cached) return cached;
  const text = fs.readFileSync(absFile, 'utf8');
  const out = _extractRequires(text, _rel(absFile)).map(({ line, spec }) => {
    let target = null;
    let realTarget = null;
    if (spec.startsWith('.')) {
      const abs = path.resolve(path.dirname(absFile), spec);
      target = path.relative(REPO, abs).split(path.sep).join('/');
      realTarget = _realTargetOf(abs);
    }
    return { line, spec, target, realTarget };
  });
  _REQUIRES_CACHE.set(absFile, out);
  return out;
}

function _rel(absFile) {
  return path.relative(REPO, absFile).split(path.sep).join('/');
}

// Does this require() point at `tree` (a directory root, with or without a
// trailing slash, or a single file)?
//
// The rule is equality-OR-prefix, and the equality half is the part that is easy
// to miss: require('../src/scrapers') resolves to exactly 'src/scrapers', which
// never starts with 'src/scrapers/'. Node happily resolves that to the tree's
// directory index, so a trailing-slash-only prefix match let a real import of
// the trailer escape the scan. Both halves are applied to every tree — the
// directory trees in (a) and (b) and the runner files alike.
function _pointsInto(req, tree) {
  const base = tree.replace(/\/$/, '').replace(/\.js$/, '');
  const under = (p) => p === base || p.startsWith(`${base}/`);
  // Lexically resolved relative import landing on the root itself or inside it.
  if (req.target && under(req.target)) return true;
  // Canonically resolved relative import reaching the root through a symlink
  // alias. This is checked independently: lexical membership alone is not a
  // security boundary when a path component can be a symlink.
  if (req.realTarget && under(req.realTarget)) return true;
  // Or an explicit repo-rooted path written literally in the specifier
  // (e.g. a require of 'src/scrapers/x'), which no relative resolution catches.
  const spec = req.spec.replace(/\.js$/, '');
  return spec === base || spec.endsWith(`/${base}`) || spec.includes(`${base}/`);
}

// Walks the scan roots, failing closed if the walk did not actually cover them:
// each root must exist, be a directory, and yield at least MIN_FILES_PER_ROOT
// .js files. Without this, a moved or renamed root turns assertion (a) into a
// vacuous pass — _walkJs returns [] for a path that is not there, and an empty
// file list produces an empty violation list.
function _scanTree(root, min) {
  const abs = path.join(REPO, root);
  assert.ok(
    fs.existsSync(abs) && fs.statSync(abs).isDirectory(),
    `scan root is missing or is not a directory: ${root} (resolved: ${abs}). ` +
      'This scan cannot pass by looking at nothing — fix the root.',
  );
  const found = _walkJs(abs);
  assert.ok(
    found.length >= min,
    `scan root ${root} yielded only ${found.length} .js files, below the ` +
      `floor of ${min}. The walk almost certainly did not cover the tree, so a ` +
      'green result here would be meaningless.',
  );
  return found;
}

function _allScannedFiles() {
  const out = [];
  for (const root of SCAN_ROOTS) {
    out.push(..._scanTree(root, MIN_FILES_PER_ROOT[root]));
  }
  return out;
}

// A boundary scan is only as good as its extractor, and the extractor's own
// failure mode is silent: it returns fewer specifiers and every assertion goes
// green. These fixtures are strings, not repo files, so they pin the extractor
// itself rather than the current state of the tree.
//
// Three groups: shapes that MUST be extracted (evasions), shapes that MUST NOT
// be (comments and strings — a false positive costs the ratchet its
// credibility), and the documented dynamic-specifier limitation, pinned so that
// it stays a known limitation rather than becoming a surprise.
const _SCANNER_FIXTURES = [
  {
    name: 'single-line require (the shape that always worked)',
    source: ["const a = require('../src/scrapers/tiktok');", ''].join('\n'),
    expect: [{ line: 1, spec: '../src/scrapers/tiktok' }],
  },
  {
    name: 'require split across lines — the round-3 evasion',
    source: ['const a = require(', "  '../src/scrapers/tiktok'", ');', ''].join('\n'),
    expect: [{ line: 1, spec: '../src/scrapers/tiktok' }],
  },
  {
    name: 'space before the paren, double quotes, trailing newline inside the call',
    source: ['const b = require (', '  "../src/scrapers/instagram"', '', ');', ''].join('\n'),
    expect: [{ line: 1, spec: '../src/scrapers/instagram' }],
  },
  {
    name: 'block comments interleaved inside the call',
    source: ["const c = require(/* why */ '../src/scrapers/x' /* ok */);", ''].join('\n'),
    expect: [{ line: 1, spec: '../src/scrapers/x' }],
  },
  {
    name: 'line comment between the paren and the specifier',
    source: ['const d = require(', '  // a note', "  '../src/scrapers/y',", ');', ''].join('\n'),
    expect: [{ line: 1, spec: '../src/scrapers/y' }],
  },
  {
    name: 'a require named only in a comment is not an import',
    source: ["// require('../src/scrapers/nope')", '/* require("../src/scrapers/nope2") */', ''].join('\n'),
    expect: [],
  },
  {
    name: 'several calls keep their own line numbers',
    source: [
      "const e = require('node:fs');",
      'const f = require(',
      "  './local'",
      ');',
      '',
      "const g = require('../src/scrapers/tiktok');",
      '',
    ].join('\n'),
    expect: [
      { line: 1, spec: 'node:fs' },
      { line: 2, spec: './local' },
      { line: 6, spec: '../src/scrapers/tiktok' },
    ],
  },
  {
    name: 'division and regex literals do not derail the scan',
    source: [
      'const ratio = total / count;',
      "const re = /require\\('nope'\\)/g;",
      'const h = require(',
      "  '../src/scrapers/tiktok'",
      ');',
      '',
    ].join('\n'),
    expect: [{ line: 3, spec: '../src/scrapers/tiktok' }],
  },

  // --- round-1 review shapes: static folding (F1) -------------------------
  {
    name: 'template literal with no substitutions — Node resolves it identically',
    source: ['const i = require(`../src/scrapers/tiktok`);', ''].join('\n'),
    expect: [{ line: 1, spec: '../src/scrapers/tiktok' }],
  },
  {
    name: 'two-part literal concatenation',
    source: ["const j = require('../src/' + 'scrapers/tiktok');", ''].join('\n'),
    expect: [{ line: 1, spec: '../src/scrapers/tiktok' }],
  },
  {
    name: 'three-part concatenation, including a template piece',
    source: ["const k = require('../' + `src/scrapers` + '/tiktok');", ''].join('\n'),
    expect: [{ line: 1, spec: '../src/scrapers/tiktok' }],
  },
  {
    name: 'concatenation split across lines',
    source: ['const l = require(', "  '../src/'", "  + 'scrapers/tiktok'", ');', ''].join('\n'),
    expect: [{ line: 1, spec: '../src/scrapers/tiktok' }],
  },

  // --- round-1 review shapes: the arms that only a parse can see (F2) -----
  {
    name: 'parenthesized callee — (require)(...)',
    source: ["const m = (require)('../src/scrapers/tiktok');", ''].join('\n'),
    expect: [{ line: 1, spec: '../src/scrapers/tiktok' }],
  },
  {
    name: 'unicode-escaped require identifier',
    source: ["const n = requ\\u0069re('../src/scrapers/tiktok');", ''].join('\n'),
    expect: [{ line: 1, spec: '../src/scrapers/tiktok' }],
  },
  {
    name: 'unicode-escaped specifier is reported DECODED, so the path check sees it',
    source: ["const o = require('../src/scr\\u0061pers/tiktok');", ''].join('\n'),
    expect: [{ line: 1, spec: '../src/scrapers/tiktok' }],
  },

  // --- round-1 review shapes: things that must NOT be flagged (F3) --------
  {
    name: 'a require-shaped STRING is data, not an import',
    source: ['const s = "require(\'../src/scrapers/tiktok\')";', ''].join('\n'),
    expect: [],
  },
  {
    name: 'a division slash followed by a require-shaped comment stays unflagged',
    source: ['let x = a++ / b; // require("../src/scrapers/tiktok")', ''].join('\n'),
    expect: [],
  },
  {
    name: 'require-shaped text in a template literal is not an import',
    source: ['const t = `see require(\'../src/scrapers/tiktok\') in the docs`;', ''].join('\n'),
    expect: [],
  },

  // --- the documented limitation, pinned so it cannot drift silently ------
  {
    name: 'LIMITATION: a truly dynamic specifier is out of scope (identifier)',
    source: ['const p = require(dir);', ''].join('\n'),
    expect: [],
  },
  {
    name: 'LIMITATION: a template with a substitution is out of scope',
    source: ['const q = require(`../src/${dir}/tiktok`);', ''].join('\n'),
    expect: [],
  },
];

test('scanner prerequisite: espree is available, so the boundary can actually be checked', () => {
  // Deliberately its own subtest. If espree ever goes missing, this names the
  // reason in one line instead of leaving a reader to decode four failures —
  // and it can never be satisfied by a weaker scanner, because there isn't one.
  assert.ok(_espree, ESPREE_UNAVAILABLE);
});

test('scanner self-check: evasion shapes are extracted, comments and strings are not', () => {
  for (const fixture of _SCANNER_FIXTURES) {
    const got = _extractRequires(fixture.source, `fixture: ${fixture.name}`);
    assert.deepEqual(
      got.map(({ line, spec }) => ({ line, spec })),
      fixture.expect,
      `mis-extracted fixture: ${fixture.name}`,
    );
  }
});

test('boundary (a): nothing outside src/scrapers/** imports the scrapers', () => {
  const violations = [];
  for (const abs of _allScannedFiles()) {
    const rel = _rel(abs);
    if (rel.startsWith('src/scrapers/')) continue;
    if (SCRAPER_IMPORT_ALLOWLIST.has(rel)) continue;
    for (const req of _requiresOf(abs)) {
      if (_pointsInto(req, 'src/scrapers/')) {
        violations.push(`${rel}:${req.line} requires '${req.spec}'`);
      }
    }
  }
  assert.deepEqual(
    violations,
    [],
    'src/scrapers/** is trailer code: only src/scrapers/** itself and the ' +
      'SCRAPER_IMPORT_ALLOWLIST entries in this test may import it. ' +
      `Offenders:\n  ${violations.join('\n  ')}`,
  );
});

test('boundary (a): the allowlist stays honest — no stale entries', () => {
  for (const rel of SCRAPER_IMPORT_ALLOWLIST) {
    const abs = path.join(REPO, rel);
    assert.ok(fs.existsSync(abs), `allowlisted file no longer exists: ${rel}`);
    const importsScrapers = _requiresOf(abs).some((req) => _pointsInto(req, 'src/scrapers/'));
    assert.ok(
      importsScrapers,
      `${rel} is allowlisted to import src/scrapers/** but no longer does — ` +
        'remove it from SCRAPER_IMPORT_ALLOWLIST so the boundary keeps tightening.',
    );
  }
});

test('boundary (b): electron/v2/read-models/** never reaches into the trailer', () => {
  // Same fail-closed guards as (a): the core tree must exist, be a directory,
  // and yield a real number of files. "files.length > 0" was not a floor — one
  // leftover shim under a renamed tree satisfied it and the assertion passed
  // having scanned almost nothing.
  const files = _scanTree(CORE_TREE, MIN_FILES_CORE_TREE);
  const violations = [];
  for (const abs of files) {
    const rel = _rel(abs);
    for (const req of _requiresOf(abs)) {
      for (const tree of TRAILER_TREES) {
        if (_pointsInto(req, tree)) {
          violations.push(`${rel}:${req.line} requires '${req.spec}' (trailer tree: ${tree})`);
        }
      }
    }
  }
  assert.deepEqual(
    violations,
    [],
    'The permanent core must reach collection only through the versioned ' +
      `collector client, never by importing trailer code. Offenders:\n  ${violations.join('\n  ')}`,
  );
});
