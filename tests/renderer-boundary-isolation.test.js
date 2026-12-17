'use strict';

// Renderer boundary isolation guard.
//
// Statically scans every .js file under renderer/social/** and FAILS if any
// file imports or requires a forbidden module specifier. This is a permanent
// regression guard — it prevents a future session from ever reintroducing
// scraper, Node-builtin, or raw Electron code into the renderer views.
//
// Forbidden specifiers detected:
//   - src/scrapers (any specifier containing "src/scrapers")
//   - electron builtins: specifier equals "electron", contains "electron/",
//     or is a relative path reaching the electron/ tree (../electron or
//     ./electron prefix)
//   - Node builtins (exact names, with or without "node:" prefix, optionally
//     with a submodule): fs, path, child_process, net, http, https, os, crypto
//   - playwright / playwright-core (specifier startsWith "playwright")
//   - puppeteer / puppeteer-core (specifier startsWith "puppeteer")
//
// Plus a raw-token check: FAIL if a file contains "window.require" anywhere
// (a context-isolation bypass technique that does not surface as an import).
//
// COMMENT STRIPPING: Source is stripped of // line comments and /* ... */
// block comments before import/require specifiers are extracted, so that JSDoc
// cross-references like "electron/ipc-contract.js" or "src/scrapers/ig" in
// comment prose are never counted as imports.
//
// NOTE on "method-playwright": this is a CSS class label used by the scrapers
// screen — it is a display-only string, never an import specifier, and is
// therefore not flagged. The import-specifier extraction path cannot match it
// because it never appears as a quoted module path inside import/require().

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const SOCIAL_ROOT = path.resolve(__dirname, '..', 'renderer', 'social');

// ---------------------------------------------------------------------------
// File collection
// ---------------------------------------------------------------------------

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

// ---------------------------------------------------------------------------
// Comment stripping
//
// Removes // line-comments and /* ... */ block comments (including multi-line)
// from source text so that JSDoc cross-references don't trip the import checks.
// The regex is intentionally simple; its only job is to neutralise comment
// tokens so the import-extraction regex below cannot match them. It does NOT
// need to be a full JS parser.
//
// Approach: replace the inside of every /* ... */ block with spaces (preserving
// line count for any potential error messages), then blank // through end-of-line.
// ---------------------------------------------------------------------------

function stripComments(src) {
  // Block comments: /* ... */ — replace content with spaces so line numbers stay.
  let s = src.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
  // Line comments: // through end of line.
  s = s.replace(/\/\/[^\n]*/g, '');
  return s;
}

// ---------------------------------------------------------------------------
// Import/require specifier extraction
//
// Extracts every quoted specifier from the following forms in stripped source:
//   import ... from 'X'
//   import "X"
//   export ... from 'X'
//   import('X')
//   require('X')
//
// Returns an array of specifier strings (without quotes).
//
// Matching is by EXTRACTED SPECIFIER only — a local module './path-utils' or
// '../core/crypto-helpers' can never accidentally match the 'path' or 'crypto'
// builtins because we compare the full extracted string, not substrings of it.
// ---------------------------------------------------------------------------

const IMPORT_SPECIFIER_RE =
  /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|(?:import|require)\s*\(\s*['"]([^'"]+)['"]\s*\)|^\s*import\s*['"]([^'"]+)['"]/gm;

function extractSpecifiers(strippedSrc) {
  const specifiers = [];
  let m;
  // Reset lastIndex before use (RE has the 'g' flag).
  IMPORT_SPECIFIER_RE.lastIndex = 0;
  while ((m = IMPORT_SPECIFIER_RE.exec(strippedSrc)) !== null) {
    const spec = m[1] || m[2] || m[3];
    if (spec) specifiers.push(spec);
  }
  return specifiers;
}

// ---------------------------------------------------------------------------
// Forbidden specifier rules
//
// Each rule is { test(specifier) -> bool, reason }.
// ---------------------------------------------------------------------------

// Node builtins we prohibit. Match the bare name, the node: prefixed name,
// and the <name>/<submodule> form (e.g. fs/promises).
const NODE_BUILTINS = ['fs', 'path', 'child_process', 'net', 'http', 'https', 'os', 'crypto'];

function isNodeBuiltin(spec) {
  // Strip the "node:" prefix if present.
  const bare = spec.startsWith('node:') ? spec.slice(5) : spec;
  // Check exact match (e.g. "fs", "path").
  if (NODE_BUILTINS.includes(bare)) return true;
  // Check "<builtin>/<submodule>" form (e.g. "fs/promises", "path/posix").
  const slash = bare.indexOf('/');
  if (slash !== -1 && NODE_BUILTINS.includes(bare.slice(0, slash))) return true;
  return false;
}

const FORBIDDEN_RULES = [
  {
    test: (s) => s.includes('src/scrapers'),
    reason: 'scraper module (src/scrapers)',
  },
  {
    // Exact "electron" specifier OR any path containing "electron/" OR a
    // relative path that starts with "../electron" or "./electron".
    test: (s) =>
      s === 'electron' ||
      s.includes('electron/') ||
      s.startsWith('../electron') ||
      s.startsWith('./electron'),
    reason: 'electron module or electron/ path',
  },
  {
    test: isNodeBuiltin,
    reason: 'Node.js builtin module',
  },
  {
    // playwright and playwright-core.
    test: (s) => s.startsWith('playwright'),
    reason: 'playwright package (not allowed in renderer)',
  },
  {
    // puppeteer and puppeteer-core.
    test: (s) => s.startsWith('puppeteer'),
    reason: 'puppeteer package (not allowed in renderer)',
  },
];

// ---------------------------------------------------------------------------
// Test 1: scan all files for import/require violations
// ---------------------------------------------------------------------------

test('renderer/social has no forbidden import/require specifiers', () => {
  const violations = [];

  for (const filePath of ALL_FILES) {
    const src = fs.readFileSync(filePath, 'utf8');
    const stripped = stripComments(src);
    const specifiers = extractSpecifiers(stripped);

    for (const spec of specifiers) {
      for (const rule of FORBIDDEN_RULES) {
        if (rule.test(spec)) {
          violations.push({ file: rel(filePath), specifier: spec, reason: rule.reason });
        }
      }
    }

    // Raw token check: window.require bypasses context isolation without
    // appearing as a standard import/require() call pattern.
    if (/window\.require\b/.test(stripped)) {
      violations.push({
        file: rel(filePath),
        specifier: 'window.require',
        reason: 'context-isolation bypass (window.require)',
      });
    }
  }

  const message = violations
    .map((v) => `  ${v.file}: "${v.specifier}" (${v.reason})`)
    .join('\n');

  assert.equal(
    violations.length,
    0,
    violations.length > 0
      ? `Found ${violations.length} renderer boundary violation(s):\n${message}`
      : '',
  );
});

// ---------------------------------------------------------------------------
// Test 2: the scan is not vacuous — it must have read a non-trivial number of
// files so a misconfigured scan root can't silently "pass" by finding nothing.
// ---------------------------------------------------------------------------

test('renderer boundary scan read a meaningful number of .js files (> 30)', () => {
  assert.ok(
    ALL_FILES.length > 30,
    `Expected > 30 .js files under renderer/social, found ${ALL_FILES.length}`,
  );
});

// ---------------------------------------------------------------------------
// Test 3: self-checks — verify the comment stripper and specifier extractor
// work correctly on known inputs so a regression in those helpers is caught
// immediately rather than silently turning the whole guard into a no-op.
// ---------------------------------------------------------------------------

test('comment stripper removes // line comments and /* */ block comments', () => {
  // Line comment containing a forbidden token must not surface as a specifier.
  const lineComment = "// see electron/ipc-contract.js for details\nimport { x } from './x.js';";
  const stripped = stripComments(lineComment);
  const specs = extractSpecifiers(stripped);
  assert.ok(!specs.includes('electron/ipc-contract.js'), '// comment must not yield a specifier');
  assert.ok(specs.includes('./x.js'), 'real import must survive stripping');

  // Block comment containing a forbidden token.
  const blockComment = "/* src/scrapers reference here */\nimport { y } from './y.js';";
  const specs2 = extractSpecifiers(stripComments(blockComment));
  assert.ok(!specs2.some((s) => s.includes('src/scrapers')), '/* */ comment must not yield a specifier');
  assert.ok(specs2.includes('./y.js'), 'real import after block comment must survive');
});

test('specifier extractor handles all import/require forms', () => {
  const src = `
    import defaultExport from 'module-a';
    import { named } from "module-b";
    export { foo } from 'module-c';
    const d = await import('module-d');
    const e = require('module-e');
    import 'module-f';
  `;
  const specs = extractSpecifiers(src);
  assert.ok(specs.includes('module-a'), 'default import');
  assert.ok(specs.includes('module-b'), 'named import');
  assert.ok(specs.includes('module-c'), 're-export from');
  assert.ok(specs.includes('module-d'), 'dynamic import');
  assert.ok(specs.includes('module-e'), 'require()');
  assert.ok(specs.includes('module-f'), 'side-effect import');
});

test('forbidden rules correctly classify specifiers', () => {
  // True positives — these must be flagged.
  assert.ok(isNodeBuiltin('fs'));
  assert.ok(isNodeBuiltin('node:fs'));
  assert.ok(isNodeBuiltin('fs/promises'));
  assert.ok(isNodeBuiltin('path'));
  assert.ok(isNodeBuiltin('node:path'));
  assert.ok(isNodeBuiltin('crypto'));
  assert.ok(isNodeBuiltin('https'));
  assert.ok(isNodeBuiltin('child_process'));

  // False-positive guard — local modules with similar names must NOT be flagged.
  assert.ok(!isNodeBuiltin('./path-utils'));
  assert.ok(!isNodeBuiltin('../core/crypto-helpers'));
  assert.ok(!isNodeBuiltin('./fs-store'));

  // Electron rules.
  const electronRule = FORBIDDEN_RULES.find((r) => r.reason === 'electron module or electron/ path');
  assert.ok(electronRule.test('electron'));
  assert.ok(electronRule.test('electron/ipc'));
  assert.ok(electronRule.test('../electron/store'));
  assert.ok(electronRule.test('./electron/main'));
  assert.ok(!electronRule.test('./electrify'), 'should not match unrelated module starting with "electron" substring in a different word');
  // NOTE: './electrify' does not start with './electron' — correct non-match.

  // Scraper rule.
  const scraperRule = FORBIDDEN_RULES.find((r) => r.reason === 'scraper module (src/scrapers)');
  assert.ok(scraperRule.test('../../src/scrapers/ig'));
  assert.ok(!scraperRule.test('./scrapers-helper'), 'local scrapers-helper is not the forbidden src/scrapers path');

  // Playwright/puppeteer.
  const playwrightRule = FORBIDDEN_RULES.find((r) => r.reason.includes('playwright'));
  assert.ok(playwrightRule.test('playwright'));
  assert.ok(playwrightRule.test('playwright-core'));
  assert.ok(!playwrightRule.test('method-playwright'), 'CSS class string is not an import specifier and must not match');

  const puppeteerRule = FORBIDDEN_RULES.find((r) => r.reason.includes('puppeteer'));
  assert.ok(puppeteerRule.test('puppeteer'));
  assert.ok(puppeteerRule.test('puppeteer-core'));
});
