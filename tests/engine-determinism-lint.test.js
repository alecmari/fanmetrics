'use strict';

/**
 * Determinism linter for the packaged engine.
 *
 * The engine's hard requirement is bit-identical output across machines. Most
 * of the ways to break that are a single innocuous-looking token, and every one
 * of them passes code review easily because none of them look like bugs. This
 * file is the mechanical backstop: a plain text scan of electron/v2/engine/**
 * for the tokens that are banned by contract.
 *
 * It scans TEXT, not an AST, and it does not exempt comments or strings. That
 * is intentional. An AST scan would be more precise and would also be
 * defeatable by indirection (`const m = Math; m.pow(...)`), and the cost of the
 * blunt version is only that the source files have to describe the banned
 * constructs without spelling them out -- a cost paid once, in prose, while the
 * guarantee holds for everything written later.
 *
 * The RULES table below is the same table as
 * `ops/explore-engine-lab/scripts/lint-determinism.mjs:33-81`, which governs
 * the lab tree. Keeping the two identical is what makes "the packaged tree is
 * held to the lab's standard" a checked statement rather than an intention:
 * under R16, a determinism defect that reaches only the packaged tree presents
 * in the field as a PEER INTEGRITY INCIDENT, not as a bug report.
 *
 * Findings are reported as file:line:column with the reason the token is
 * banned, sorted so the report is stable across filesystems.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const REPO_ROOT = path.join(__dirname, '..');
const ENGINE_ROOT = path.join(REPO_ROOT, 'electron', 'v2', 'engine');

const VENDOR_CANONICALIZE = path.join('electron', 'v2', 'engine', 'vendor', 'canonicalize.js');
const ENGINE_CANONICAL = path.join('electron', 'v2', 'engine', 'canonical.js');

/**
 * The two exemptions, both for the vendored RFC 8785 serializer, and both
 * because the banned token is LOAD-BEARING there rather than incidental:
 *
 *   - comparatorless-sort: RFC 8785 section 3.2.3 defines object property
 *     ordering as ascending sort of the properties' UTF-16 code units, which is
 *     exactly what the default Array.prototype.sort comparator produces on
 *     strings. Passing an explicit comparator here would be passing a SECOND
 *     definition of the canonical order, and the two would drift.
 *   - raw-serializer: JCS defines number and string serialization as ES6
 *     JSON.stringify. The serializer is the thing being implemented, so it
 *     cannot be implemented through itself.
 *
 * The exemptions are per-rule and per-file. Silencing either rule globally
 * would take the guarantee off every file in the tree to buy 74 lines of
 * vendored source, which is the wrong trade.
 */
function exempt(rel, ruleId) {
  if (rel !== VENDOR_CANONICALIZE) return false;
  return ruleId === 'comparatorless-sort' || ruleId === 'raw-serializer';
}

/**
 * @typedef {{id: string, pattern: RegExp, why: string, files?: (rel: string) => boolean}} Rule
 */

/** @type {Rule[]} */
const RULES = [
  {
    id: 'float-transcendental',
    pattern: /\bMath\.(pow|exp|log|sin|cos)\b/g,
    why:
      'transcendental and power results are not bit-identical across V8 builds and CPU targets; use exact integer arithmetic',
  },
  {
    id: 'nondeterministic-source',
    pattern: /\bMath\.random\b/g,
    why: 'randomness makes output a function of the run, not of the input',
  },
  {
    id: 'wall-clock-read',
    pattern: /\bDate\.now\b/g,
    why:
      'reading the current instant makes output depend on when it ran; the caller must pass the timestamp in',
  },
  {
    id: 'implicit-now',
    pattern: /new Date\(\s*\)/g,
    why:
      'argument-less Date construction is a wall-clock read wearing a constructor',
  },
  {
    id: 'locale-collation',
    pattern: /\blocaleCompare\b/g,
    why:
      'collation order comes from the ICU build, which differs between Node distributions; use an explicit comparator',
  },
  {
    id: 'locale-formatting',
    pattern: /\btoLocale/g,
    why:
      'locale formatting comes from the ICU build and from host settings; assemble output strings by hand',
  },
  {
    id: 'comparatorless-sort',
    pattern: /\.sort\(\s*\)/g,
    why:
      'the default sort coerces elements to strings and orders them lexicographically; pass an explicit total comparator',
  },
  {
    id: 'raw-serializer',
    pattern: /\bJSON\.stringify\b/g,
    why:
      'canonical.js must serialize only through the RFC 8785 canonicalize package; the standard serializer is insertion-order dependent',
    files: (rel) => rel === ENGINE_CANONICAL,
  },
];

/** Every .js file under the engine tree, in a stable order. */
function collectJsFiles(dir) {
  /** @type {string[]} */
  const found = [];
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    if (err && err.code === 'ENOENT') return found;
    throw err;
  }
  // Sort with an explicit comparator so the report order is stable across
  // filesystems -- the linter is subject to its own rules.
  entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      found.push(...collectJsFiles(full));
    } else if (entry.isFile() && entry.name.endsWith('.js')) {
      found.push(full);
    }
  }
  return found;
}

function scan() {
  const files = collectJsFiles(ENGINE_ROOT);
  /** @type {{file: string, line: number, column: number, id: string, token: string, why: string}[]} */
  const hits = [];

  for (const file of files) {
    const rel = path.relative(REPO_ROOT, file);
    const text = fs.readFileSync(file, 'utf8');
    const lines = text.split('\n');
    for (const rule of RULES) {
      if (rule.files && !rule.files(rel)) continue;
      if (exempt(rel, rule.id)) continue;
      for (let i = 0; i < lines.length; i += 1) {
        rule.pattern.lastIndex = 0;
        let m;
        while ((m = rule.pattern.exec(lines[i])) !== null) {
          hits.push({
            file: rel,
            line: i + 1,
            column: m.index + 1,
            id: rule.id,
            token: m[0],
            why: rule.why,
          });
          if (m[0].length === 0) rule.pattern.lastIndex += 1;
        }
      }
    }
  }

  hits.sort((a, b) =>
    a.file !== b.file
      ? a.file < b.file
        ? -1
        : 1
      : a.line !== b.line
        ? a.line - b.line
        : a.column - b.column
  );

  return { files, hits };
}

test('electron/v2/engine carries no banned nondeterministic token', (t) => {
  const { files, hits } = scan();

  assert.ok(files.length > 0, 'the engine tree must exist and hold .js files to scan');
  t.diagnostic(`scanned ${files.length} files under electron/v2/engine`);

  if (hits.length > 0) {
    const report = hits
      .map((h) => `${h.file}:${h.line}:${h.column}  [${h.id}]  ${h.token}\n    ${h.why}`)
      .join('\n');
    assert.fail(
      `lint:determinism  FAIL  (${files.length} files, ${hits.length} finding${
        hits.length === 1 ? '' : 's'
      })\n\n${report}\n`
    );
  }
});

test('the linter has teeth: a planted token is caught with file:line:column', () => {
  // A rule table that never fires is indistinguishable from one that cannot.
  // This drives the same matching loop over synthetic text.
  const lines = ['const a = 1;', 'const b = Math.pow(2, 3);', 'items.sort();'];
  /** @type {{line: number, column: number, id: string}[]} */
  const hits = [];
  for (const rule of RULES) {
    for (let i = 0; i < lines.length; i += 1) {
      rule.pattern.lastIndex = 0;
      let m;
      while ((m = rule.pattern.exec(lines[i])) !== null) {
        hits.push({ line: i + 1, column: m.index + 1, id: rule.id });
        if (m[0].length === 0) rule.pattern.lastIndex += 1;
      }
    }
  }
  assert.deepEqual(hits, [
    { line: 2, column: 11, id: 'float-transcendental' },
    { line: 3, column: 6, id: 'comparatorless-sort' },
  ]);
});

test('the two vendored exemptions are scoped to the vendored serializer alone', () => {
  // Exempting the rules globally would take the guarantee off the whole tree,
  // so the exemption predicate is asserted directly.
  assert.equal(exempt(VENDOR_CANONICALIZE, 'comparatorless-sort'), true);
  assert.equal(exempt(VENDOR_CANONICALIZE, 'raw-serializer'), true);
  assert.equal(exempt(VENDOR_CANONICALIZE, 'wall-clock-read'), false);
  assert.equal(exempt(VENDOR_CANONICALIZE, 'locale-collation'), false);
  assert.equal(exempt(ENGINE_CANONICAL, 'raw-serializer'), false);
  assert.equal(exempt(path.join('electron', 'v2', 'engine', 'findings.js'), 'comparatorless-sort'), false);

  // And the vendored file must still actually be there and still carry both
  // tokens, or the exemptions have quietly become dead weight that would let a
  // future edit through.
  const vendored = fs.readFileSync(path.join(REPO_ROOT, VENDOR_CANONICALIZE), 'utf8');
  assert.match(vendored, /\.sort\(\)/, 'the vendored serializer still relies on the default sort order');
  assert.match(vendored, /JSON\.stringify/, 'the vendored serializer still relies on ES6 JSON.stringify');
});
