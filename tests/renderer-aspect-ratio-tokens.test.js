'use strict';

// 154-3 (A5) pinning test: the seven previously hard-coded aspect-ratio
// values across cover/thumbnail surfaces (9/16, 4/5 x6, 9/15.5, 1/1, 3/2,
// plus a fixed 52x52px box) were collapsed onto a small named token set
// defined once in 01-tokens.css (--ratio-feed / --ratio-compact /
// --ratio-vertical / --ratio-cal-cell). This test scans the exact partials
// that carried those literals and fails if a fresh `aspect-ratio: <number>`
// literal reappears in them — the token set must stay the ONLY source of
// aspect-ratio in these files, so a future edit can't quietly reintroduce a
// one-off number next to the token.

const fs = require('fs');
const path = require('path');
const test = require('node:test');
const assert = require('node:assert/strict');

const STYLES_DIR = path.join(__dirname, '..', 'renderer', 'social', 'styles');

// Every partial 154-3 (A5) touched for aspect-ratio normalization.
const SCANNED_PARTIALS = [
  '22-content-posts.css',
  '20-post-detail.css',
  '20-posts.css',
  '22-content-cal.css',
  '22-today-w5.css',
  '20-export.css',
];

// Matches `aspect-ratio: <a value starting with a digit>` — every real CSS
// ratio/number literal starts with a digit (`3 / 2`, `1 / 1`, `9/16`), while
// every token reference starts with `var(`, so anchoring on the leading
// digit avoids relying on a backtracking negative lookahead. Comments are
// stripped before this runs (see stripCssComments below), so this can't
// false-positive on a literal mentioned only in prose.
const LITERAL_ASPECT_RATIO = /aspect-ratio\s*:\s*[0-9][^;]*;/gi;

function stripCssComments(css) {
  return css.replace(/\/\*[\s\S]*?\*\//g, '');
}

test('the six 154-3 aspect-ratio partials contain no literal aspect-ratio value', () => {
  for (const file of SCANNED_PARTIALS) {
    const fullPath = path.join(STYLES_DIR, file);
    const raw = fs.readFileSync(fullPath, 'utf-8');
    const css = stripCssComments(raw);
    const literalMatches = css.match(LITERAL_ASPECT_RATIO) || [];
    assert.deepEqual(literalMatches, [], `${file} has literal aspect-ratio value(s): ${literalMatches.join(', ')}`);
  }
});


test('01-tokens.css defines the ratio token set every scanned partial consumes', () => {
  const css = fs.readFileSync(path.join(STYLES_DIR, '01-tokens.css'), 'utf-8');
  for (const token of ['--ratio-feed', '--ratio-compact', '--ratio-vertical', '--ratio-cal-cell']) {
    assert.match(css, new RegExp(`${token}\\s*:\\s*[\\d.]+\\s*/\\s*[\\d.]+`), `01-tokens.css must define ${token}`);
  }
});

test('every var(--ratio-*) reference used by the scanned partials resolves to a token defined in 01-tokens.css', () => {
  const tokensCss = fs.readFileSync(path.join(STYLES_DIR, '01-tokens.css'), 'utf-8');
  const definedTokens = new Set(
    [...tokensCss.matchAll(/(--ratio-[a-z-]+)\s*:/g)].map((m) => m[1])
  );
  assert.ok(definedTokens.size > 0, 'expected at least one --ratio-* token to be defined');

  const filesToCheck = [...SCANNED_PARTIALS, '20-export.css', '22-content-cal.css'];
  for (const file of filesToCheck) {
    const css = stripCssComments(fs.readFileSync(path.join(STYLES_DIR, file), 'utf-8'));
    const used = [...css.matchAll(/aspect-ratio:\s*var\((--ratio-[a-z-]+)\)/g)].map((m) => m[1]);
    for (const token of used) {
      assert.ok(definedTokens.has(token), `${file} references undefined token ${token}`);
    }
  }
});
