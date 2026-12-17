// css-bundle-integrity.test.js — guards against comment-poisoned CSS.
//
// A comment whose PROSE contains the two characters `*/` (e.g. glob-speak like
// "--radius*/--space*") terminates early per the CSS tokenizer; the leaked
// remainder (apostrophes, quotes, stray braces) can poison parsing so badly
// that Chromium silently drops every rule that follows — which once killed all
// styling after 00-base.css in the generated bundle. This test strips comments
// with the spec tokenizer (comment = from `/*` to the FIRST `*/`) and asserts
// the residue carries no comment shrapnel, plus that late-bundle sentinel
// selectors survive outside comments.

const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const STYLES_DIR = path.join(__dirname, '..', 'renderer', 'social', 'styles');
const BUNDLE = path.join(STYLES_DIR, '..', 'styles.css');

function stripComments(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    if (css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) return { out, unterminated: true };
      i = end + 2;
      continue;
    }
    out += css[i];
    i++;
  }
  return { out, unterminated: false };
}

function assertNoShrapnel(name, css) {
  const { out, unterminated } = stripComments(css);
  assert.strictEqual(unterminated, false, `${name}: unterminated comment`);
  const orphanClose = out.indexOf('*/');
  assert.strictEqual(
    orphanClose,
    -1,
    `${name}: orphan */ outside any comment at char ${orphanClose} — a comment above it closed early ` +
      `(likely */ embedded in comment prose): ...${JSON.stringify(out.slice(Math.max(0, orphanClose - 120), orphanClose + 20))}`
  );
  const leaked = out.split('\n').find((l) => /^\s*\*\s+[A-Za-z]/.test(l));
  assert.strictEqual(
    leaked,
    undefined,
    `${name}: comment prose leaked into CSS content (a comment closed early): ${JSON.stringify(leaked)}`
  );
}

test('every style partial strips comments cleanly', () => {
  const files = fs.readdirSync(STYLES_DIR).filter((f) => f.endsWith('.css'));
  assert.ok(files.length > 10, 'expected the partials directory');
  for (const f of files) {
    assertNoShrapnel(f, fs.readFileSync(path.join(STYLES_DIR, f), 'utf8'));
  }
});

test('generated bundle strips comments cleanly and keeps late sentinels outside comments', () => {
  const css = fs.readFileSync(BUNDLE, 'utf8');
  assertNoShrapnel('styles.css', css);
  const { out } = stripComments(css);
  for (const sentinel of ['@font-face', '.sa-dd-menu', '.toast', 'data-skin="studio-dark"']) {
    assert.ok(out.includes(sentinel), `bundle lost sentinel outside comments: ${sentinel}`);
  }
});
