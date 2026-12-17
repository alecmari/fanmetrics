'use strict';

// tests/content-side-plate-continuity.test.js — Wave-4 live-qa, D2.
//
// D2 measured `#content-side` in Content's Table view: stretched to the whole
// `minmax(0, 1fr)` pane row and painted for all of it, against a ~445px rail
// summary — 457px of painted remainder at a 1200px viewport.
//
// THE RULING (recorded in full at 20-content.css's `#content-side` rule) is
// that the pane KEEPS its stretch, its fill and its own scroll semantics: the
// remainder is not dead paint but `--sf-raised` continuing under a short rail,
// exactly as B151 designed when it plated `.ctnt-page` as well as every
// `.ctnt-pane`. Shrink-wrapping would remove nothing visible and would truncate
// the pane's `border-left` — the workbench's column boundary — at 445px.
//
// THAT RULING HAS A LOAD-BEARING PREMISE, and this file is here to pin it: the
// page and the pane must carry the SAME plate token. The day someone un-plates
// `.ctnt-page`, or gives the two different fills, the stretch stops being
// invisible and becomes the dead band the finding described — and this test is
// what says so, instead of a second live pass re-discovering it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const stripCss = (css) => css.replace(/\/\*[\s\S]*?\*\//g, ' ');

const CSS = stripCss(read('renderer/social/styles/20-content.css'));

test('the page and the panes share ONE plate token — the premise D2 was ruled on', () => {
  const rule = /\.ctnt-chassis\s+\.ctnt-page,\s*\.ctnt-chassis\s+\.ctnt-pane\s*\{([^}]*)\}/.exec(CSS);
  assert.ok(rule, 'B151\'s shared plate rule is gone — D2\'s ruling has lost its premise');
  assert.match(rule[1], /background:\s*var\(--sf-raised\)/,
    'the page and pane must be plated on the same token, from the token');
});

test('#content-side keeps its own fill, so it is never transparent by omission (B151)', () => {
  const rule = /\.ctnt-chassis\s+#content-side\s*\{([^}]*)\}/.exec(CSS);
  assert.ok(rule, 'no `#content-side` rule');
  assert.match(rule[1], /background:\s*var\(--sf-raised\)/);
  assert.match(rule[1], /border-left:\s*1px solid var\(--rule\)/,
    'the column boundary is the reason the pane is not shrink-wrapped — it must still be drawn');
});

test('#content-side is NOT shrink-wrapped — the D2 ruling, stated as code', () => {
  const rule = /\.ctnt-chassis\s+#content-side\s*\{([^}]*)\}/.exec(CSS);
  assert.doesNotMatch(rule[1], /align-self\s*:\s*(start|flex-start)/,
    'shrink-wrapping this pane truncates its border-left at the end of the rail content — '
    + 'see the ruling above the rule in 20-content.css');
});

// 2026-09-24 optimize-16 Scroll K: the independent-scroll contract is
// SUPERSEDED by one scroll plane — every pane flows, and the detail + this rail
// scroll together as the one sticky `.ctnt-detail` (tests/opt-scrollK-one-plane.test.js).
test('the [data-panes] contract: panes flow; the detail wrapper is the one scroller', () => {
  const rule = /\.ctnt-chassis\[data-panes="1"\]\s+\.ctnt-pane\s*\{([^}]*)\}/.exec(CSS);
  assert.ok(rule, 'the pane contract is gone');
  assert.match(rule[1], /overflow-y:\s*visible/);
  const detail = /\.ctnt-chassis\[data-panes="1"\]\s+\.ctnt-detail\s*\{([^}]*)\}/.exec(CSS);
  assert.ok(detail, 'no .ctnt-detail rule');
  assert.match(detail[1], /position:\s*sticky/);
  assert.match(detail[1], /overflow-y:\s*auto/);
});
