'use strict';

// btn-family-css-coverage.test.js — the guard that would have caught `.btn-ghost`.
//
// THE DEFECT (QA-AUDIT-REPORT §6.2, found while verifying EX-4): six shipped
// controls were authored as `class="btn-ghost sm"` and NO rule for `.btn-ghost`
// existed in any partial or in the generated bundle. `.btn-ghost-xs` and
// `.imp-btn-ghost` are different classes, so every grep for "ghost" looked
// satisfied. The only style that applied was the global `button` reset
// (`00-base.css` — border:none; background:none; padding:0), so "Overlay
// anyway", "Use small multiples", "Reset shift", "+ Save current",
// "Open Audience →" and both compare-tray "Clear" controls rendered as plain
// body text — at 3x, pixel-identical to the prose beside them. A control that
// looks like a sentence is not a control.
//
// The class of bug is "a view emits a class nobody ever styled", and it is
// invisible to every other gate we run: the app boots, the suite passes, axe
// finds a real <button> with an accessible name, and the pixel diff has no
// baseline to disagree with. So this file asserts COVERAGE rather than
// appearance: every `btn-*` class token that a renderer view actually emits in
// a static `class="…"` attribute must have at least one rule in the stylesheet.
//
// Scope, stated honestly: only STATIC class attributes are swept. A class
// assembled at runtime (`class="btn ${variant}"`) cannot be resolved from
// source, so this is a floor, not a proof of total coverage. It is the floor
// that the `.btn-ghost` regression sat below.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const RENDERER = path.join(ROOT, 'renderer', 'social');
const STYLES_DIR = path.join(RENDERER, 'styles');
const BUNDLE = path.join(RENDERER, 'styles.css');

// Same comment tokenizer the topbar CSS test uses: open `/*` to the FIRST
// `*/`, so prose that merely NAMES a class can never satisfy an assertion
// about live declarations. This file's own header comment names `.btn-ghost`
// half a dozen times; without this, the test would pass on its own prose.
function stripComments(css) {
  let out = '';
  let i = 0;
  while (i < css.length) {
    if (css[i] === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    out += css[i];
    i += 1;
  }
  return out;
}

function walkJs(dir, acc = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, entry.name);
    if (entry.isDirectory()) walkJs(p, acc);
    else if (entry.name.endsWith('.js')) acc.push(p);
  }
  return acc;
}

// Every `btn-<name>` token appearing in a static class attribute, mapped to the
// files that emit it. Tokens containing `${` are skipped — they are runtime
// concatenations, not resolvable class names.
function collectEmittedBtnClasses() {
  const found = new Map();
  for (const file of walkJs(RENDERER)) {
    const src = fs.readFileSync(file, 'utf8');
    const attr = /class="([^"]*)"|class='([^']*)'/g;
    let m;
    while ((m = attr.exec(src))) {
      const value = m[1] !== undefined ? m[1] : m[2];
      if (value.includes('${')) {
        // Still harvest the literal tokens either side of the interpolation.
        for (const tok of value.split(/\s+/)) {
          if (/^btn-[a-z0-9-]+$/.test(tok)) addTo(found, tok, file);
        }
        continue;
      }
      for (const tok of value.split(/\s+/)) {
        if (/^btn-[a-z0-9-]+$/.test(tok)) addTo(found, tok, file);
      }
    }
  }
  return found;
}

function addTo(map, key, file) {
  if (!map.has(key)) map.set(key, new Set());
  map.get(key).add(path.relative(ROOT, file));
}

// A class has a rule if the stylesheet mentions `.<class>` as a whole selector
// token — i.e. not followed by another name character, so `.btn-ghost` is NOT
// satisfied by `.btn-ghost-xs`. That exact substring trap is what let the
// original defect survive review.
function hasRule(css, className) {
  const escaped = className.replace(/[-]/g, '\\-');
  return new RegExp(`\\.${escaped}(?![a-zA-Z0-9_-])`).test(css);
}

function readAllPartials() {
  return fs
    .readdirSync(STYLES_DIR)
    .filter((n) => n.endsWith('.css'))
    .sort()
    .map((n) => fs.readFileSync(path.join(STYLES_DIR, n), 'utf8'))
    .join('\n');
}

test('every btn-* class a view emits has a rule in the partials AND the built bundle', () => {
  const emitted = collectEmittedBtnClasses();
  assert.ok(emitted.size > 0, 'sweep found no btn-* classes at all — the collector is broken');

  const partials = stripComments(readAllPartials());
  const bundle = stripComments(fs.readFileSync(BUNDLE, 'utf8'));

  const missingInPartials = [];
  const missingInBundle = [];
  for (const [cls, files] of emitted) {
    const where = [...files].sort().join(', ');
    if (!hasRule(partials, cls)) missingInPartials.push(`.${cls} (emitted by ${where})`);
    if (!hasRule(bundle, cls)) missingInBundle.push(`.${cls} (emitted by ${where})`);
  }

  assert.deepEqual(
    missingInPartials,
    [],
    `renderer views emit btn-* classes with no rule in renderer/social/styles/**:\n  ${missingInPartials.join('\n  ')}`
  );
  // The bundle is what the app loads. A rule present only in a partial means
  // `npm run build:css` was not run — the same silent-miss shape.
  assert.deepEqual(
    missingInBundle,
    [],
    `btn-* classes styled in a partial but absent from the built styles.css (run npm run build:css):\n  ${missingInBundle.join('\n  ')}`
  );
});

test('.btn-ghost is the canonical ghost look, aliased not re-invented', () => {
  const partials = stripComments(readAllPartials());

  // It is emitted as `class="btn-ghost sm"` — a bare `sm`, NOT `.btn.sm` — so
  // the size variant has to be reachable through the hyphenated name too.
  assert.match(
    partials,
    /\.btn-ghost\.sm\s*\{/,
    '`.btn-ghost sm` is emitted by Explore/compare-tray; `.btn-ghost.sm` must carry the small size'
  );

  // The ghost paint: transparent ground, quiet ink, a real border so the
  // control reads as a control and not as prose.
  const ghostBlocks = [...partials.matchAll(/([^{}]*\.btn-ghost[^{}]*)\{([^}]*)\}/g)];
  assert.ok(ghostBlocks.length >= 3, 'expected .btn-ghost in the base, size and ghost-paint rules');
  const allDecls = ghostBlocks.map((b) => b[2]).join(';');
  assert.match(allDecls, /background:\s*transparent/, '.btn-ghost must have a transparent ground');
  assert.match(allDecls, /color:\s*var\(--text-2\)/, '.btn-ghost ink must be the quiet --text-2 token');
  assert.match(allDecls, /border-color:\s*var\(--rule\)/, '.btn-ghost must carry a visible border token');

  // Token-only: no literal colour may appear in any .btn-ghost declaration.
  // UNIFORM-DESIGN-GATE — a routine action is painted from tokens or not at all.
  const literalColour = /#[0-9a-fA-F]{3,8}\b|\brgba?\(|\boklch\(/;
  for (const block of ghostBlocks) {
    assert.ok(
      !literalColour.test(block[2]),
      `.btn-ghost rule "${block[1].trim()}" carries a literal colour; use a token:\n${block[2].trim()}`
    );
  }

  // Aliased, not forked: the ghost paint must be declared on the SAME rule as
  // `.btn.ghost` so the two vocabularies cannot drift to different looks.
  assert.match(
    partials,
    /\.btn\.ghost\s*,\s*\.btn-ghost\s*\{/,
    '.btn-ghost must share `.btn.ghost`’s rule, not carry a second ghost look'
  );
});

test('.sr-only exists globally (PD-17: the Pitch Desk header printed "ROW ACTIONS")', () => {
  const partials = stripComments(readAllPartials());
  const bundle = stripComments(fs.readFileSync(BUNDLE, 'utf8'));
  for (const [name, css] of [['partials', partials], ['bundle', bundle]]) {
    const m = css.match(/\.sr-only\s*\{([^}]*)\}/);
    assert.ok(m, `.sr-only has no rule in the ${name}`);
    // The clip pattern, not display:none — the text must stay in the AT tree
    // (axe's empty-table-header rule wants real content on a columnheader).
    assert.match(m[1], /position:\s*absolute/, `.sr-only (${name}) must be taken out of flow`);
    assert.match(m[1], /clip-path:\s*inset\(50%\)/, `.sr-only (${name}) must clip, not hide`);
    assert.ok(
      !/display:\s*none|visibility:\s*hidden/.test(m[1]),
      `.sr-only (${name}) must not remove the text from the accessibility tree`
    );
  }
});
