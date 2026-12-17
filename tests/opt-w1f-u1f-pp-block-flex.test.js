'use strict';

// opt-w1f-u1f-pp-block-flex.test.js — optimize-16 w1f (2026-09-25).
// [data-pp-block] carries inline-size containment, so as a flex item with the
// default `flex: 0 1 auto` it collapses to 0 px wide in a flex ROW.
//
// 2026-09-25 optimize-16 w1f integration round: the first fix sniffed
// `.row` / `.row-flex` parents and excluded any whose inline `style`
// mentioned "column" — a class or media query that turned the row into a
// column still matched, and the tile-sized basis became a HEIGHT. It is
// replaced by ONE documented opt-in utility, `.pp-flexrow`, whose blocks grow
// from a 0% basis (in an auto-height column that is the content height) with
// `inline-size: 100%` (ignored by a row, full width in a column) and a
// minimum inline size of one tile. Measured headless (scratchpad
// builds/u1f-integrate/flex-probe.cjs): row at 1728 → blocks side by side,
// each ≥ 260 px; the same markup under a media query that sets
// `flex-direction: column` → full width, content height.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const CSS = fs.readFileSync(path.resolve(__dirname, '..', 'renderer/social/styles/05-passport.css'), 'utf8');
const NO_COMMENTS = CSS.replace(/\/\*[\s\S]*?\*\//g, '');
const rule = (sel) => {
  const i = NO_COMMENTS.indexOf(sel + ' {');
  return i < 0 ? null : NO_COMMENTS.slice(i, NO_COMMENTS.indexOf('}', i) + 1);
};




test('the header documents the utility for Wave 2 screens', () => {
  const head = CSS.slice(0, CSS.indexOf('*/'));
  assert.match(head, /FOR WAVE 2 SCREENS/);
  assert.match(head, /\.pp-flexrow/);
});
