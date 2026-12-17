'use strict';

// tests/content-900-stack.test.js — F4 (PORT POLISH, port-20260818).
//
// CONTRACT: CONTENT-CALENDAR.html:232-236 — below 900px the Posts/Table/
// Calendar views of the Content screen collapse to a single grid column (the
// rail becomes a full-width band above the middle pane instead of a side
// column), and the rail/side rule moves from a vertical edge to a horizontal
// one.
//
// A148 (renderer/social/styles/20-content.css, just above the block this
// file pins) explicitly ported only the contract's 1080px SHRINK tier and
// named the 900px single-column collapse out of scope because it "crosses
// into this chassis's `data-panes="1"` independent-scroll architecture,
// which is a bigger and more central decision than this fix". This file pins
// that decision now that it has been made — a pure source-text check (no
// Electron launch; the interactive rig proof is the live half of this unit's
// evidence, not something a fast unit test can replace).
//
// Deliberately scoped to source text so this file shares zero surface with
// renderer/social/screens/content/posts.js or the capture-panel/capture
// zones another workflow may be editing concurrently in this worktree.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');

function readRenderer(relative) {
  return fs.readFileSync(path.join(ROOT, 'renderer', 'social', relative), 'utf8');
}

function extractMediaBlock(css, maxWidthPx) {
  // Grabs one `@media (max-width: <px>px) { ... }` block by brace counting,
  // so the assertion survives reordering/reformatting of sibling blocks.
  const marker = `@media (max-width: ${maxWidthPx}px)`;
  const start = css.indexOf(marker);
  if (start === -1) return null;
  const braceStart = css.indexOf('{', start);
  if (braceStart === -1) return null;
  let depth = 0;
  for (let i = braceStart; i < css.length; i++) {
    if (css[i] === '{') depth++;
    else if (css[i] === '}') {
      depth--;
      if (depth === 0) return css.slice(braceStart + 1, i);
    }
  }
  return null;
}

test('20-content.css declares the contract\'s 900px single-column breakpoint', () => {
  const css = readRenderer('styles/20-content.css');
  assert.match(
    css,
    /@media \(max-width: 900px\)/,
    'CONTENT-CALENDAR.html:232-236\'s single-column stack must exist as its own 900px tier — '
    + 'the A148 comment above it explicitly deferred this rather than silently omitting it',
  );
});

test('the 900px block collapses all three Content views (posts, table, cal) to one grid column', () => {
  const css = readRenderer('styles/20-content.css');
  const block = extractMediaBlock(css, 900);
  assert.ok(block, 'could not isolate the @media (max-width: 900px) block in 20-content.css');

  for (const view of ['view-posts', 'view-table', 'view-cal']) {
    const re = new RegExp(
      `\\.ctnt-page\\.${view}[\\s\\S]{0,120}?grid-template-columns:\\s*minmax\\(0,\\s*1fr\\)`,
    );
    assert.match(
      block,
      re,
      `.ctnt-page.${view} must collapse to a single \`minmax(0, 1fr)\` column inside the 900px `
      + 'block — the contract (:233) applies the collapse to all three view classes, not just Posts',
    );
  }
});

test('the 900px block moves the rail/side rule from a vertical edge to a horizontal one', () => {
  const css = readRenderer('styles/20-content.css');
  const block = extractMediaBlock(css, 900);
  assert.ok(block, 'could not isolate the @media (max-width: 900px) block in 20-content.css');

  assert.match(
    block,
    /#content-side\s*\{[^}]*border-left:\s*none;[^}]*border-top:\s*1px solid var\(--rule\);/,
    'CONTENT-CALENDAR.html:234 — #side drops its left border and grows a top border once it '
    + 'stacks under the middle pane instead of sitting beside it',
  );
  assert.match(
    block,
    /#content-thumbrail\s*\{[^}]*border-right:\s*none;[^}]*border-bottom:\s*1px solid var\(--rule\);/,
    'CONTENT-CALENDAR.html:235 — #thumbrail drops its right border and grows a bottom border once '
    + 'it becomes the full-width band above the middle pane',
  );
});

test('the 900px block disarms the data-panes="1" independent-scroll chassis, mirroring the Music screen\'s own fix', () => {
  const css = readRenderer('styles/20-content.css');
  const block = extractMediaBlock(css, 900);
  assert.ok(block, 'could not isolate the @media (max-width: 900px) block in 20-content.css');

  // Without releasing the fixed-height frame, a single grid column of three
  // `overflow-y:auto;min-height:0` panes inside a `height:100%` ancestor
  // just clips to whatever sliver of viewport height is left — the exact
  // "affordance frozen behind a clipped pane" regression A148 warned about.
  assert.match(
    block,
    /\.view-wrap:has\(>\s*\.route-workbench__content\s*>\s*\.page\.ctnt-chassis\)\s*\{[^}]*height:\s*auto;/,
    'the chassis\'s forced `.view-wrap { height: 100% }` (20-content.css:348-351) must release '
    + 'back to `auto` at 900px so the document — not a clipped pane — is the scroller',
  );
  assert.match(
    block,
    /\.page\.ctnt-chassis\s*\{[^}]*display:\s*block;[^}]*height:\s*auto;/,
    'the chassis itself must drop out of its fixed-height 3-row grid at 900px (mirrors '
    + '20-music.css\'s `.page.mus-chassis { display: block; height: auto; }` at its own 1100px tier)',
  );
  assert.match(
    block,
    /\.ctnt-chassis\[data-panes="1"\]\s+\.ctnt-pane\s*\{[^}]*overflow-y:\s*visible;/,
    'each `.ctnt-pane` must release its own `overflow-y: auto` (20-content.css:364-368) back to '
    + '`visible` at 900px, or a stacked pane silently clips instead of flowing into the document',
  );
});

test('the 900px block is declared AFTER the 1080px shrink tier, so it wins the cascade at narrower widths', () => {
  const css = readRenderer('styles/20-content.css');
  const idx1080 = css.indexOf('@media (max-width: 1080px)');
  const idx900 = css.indexOf('@media (max-width: 900px)');
  assert.ok(idx1080 !== -1 && idx900 !== -1, 'both breakpoints must be present');
  assert.ok(
    idx900 > idx1080,
    'the 900px block must come after the 1080px block in source order — both media queries are '
    + 'live at an 880px viewport (max-width is inclusive of both), and with equal-specificity '
    + 'selectors CSS resolves the conflict by source order, not by which query is "narrower"',
  );
});

test('Content view.js DOM-orders the Table and Calendar panes before the side rail, so the single '
  + 'column stacks the view above its rail with no explicit stacking/order rule', () => {
  // 2026-09-25 optimize-16 w2a1: the Posts view is no longer the three-pane
  // chassis (it is the grid | post page split, posts.js + pane-split); the
  // DOM-order rule still holds for the two views that keep the side rail.
  const view = readRenderer('screens/content/view.js');
  const tableIdx = view.indexOf('id="content-tablepane"');
  const calIdx = view.indexOf('id="content-calpane"');
  const sideIdx = view.indexOf('id="content-side"');
  assert.ok(tableIdx !== -1 && calIdx !== -1 && sideIdx !== -1,
    'expected #content-tablepane, #content-calpane and #content-side in view.js');
  assert.ok(tableIdx < sideIdx && calIdx < view.lastIndexOf('id="content-side"'),
    'each view pane precedes the side rail it stacks above');
  const css = readRenderer('styles/20-content.css');
  assert.doesNotMatch(
    css,
    /\.ctnt-pane\s*\{[^}]*\border:\s*(?!none)/,
    'the per-pane edge rules stay on #content-side specifically',
  );
});
