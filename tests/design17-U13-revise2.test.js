// design17 U13 round 2 — scopes inside the band, one ⓘ per row, no scope panel.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const read = (...p) => fs.readFileSync(path.resolve(__dirname, '..', 'renderer', 'social', ...p), 'utf8');

test('the scope chips become the answer band head when the canvas has a band', () => {
  const src = read('screens', 'explore', 'ask-view.js');
  assert.match(src, /xf-band-scopes/);
  assert.match(src, /\(banded \? '' : scopes\)/);
});

test('growth: band meta no longer repeats the figure line; kicker is short', () => {
  const src = read('screens', 'explore', 'families', 'growth.js');
  assert.doesNotMatch(src, /const subline = escapeHtml\(top\.title\)/);
  assert.match(src, /xf-kicker">Ranked by /);
  assert.doesNotMatch(src, /each service over its own dates<\/span>/);
});

test('timing: no standalone scope panel, evidence sits behind the relation line ⓘ', () => {
  const src = read('screens', 'explore', 'families', 'timing.js');
  assert.doesNotMatch(src, /function scopePanel/);
  assert.match(src, /xf-subrow/);
});

test('crossplat: one ⓘ per row and no placeholder thumbnail', () => {
  const src = read('screens', 'explore', 'families', 'crossplat.js');
  assert.doesNotMatch(src, /xf-thumb--none/);
  assert.match(src, /infoTip\(parts\.join/);
});

test('library: All questions is a two-column panel, question over figure', () => {
  const css = read('styles', '24-anat-ask.css');
  assert.match(css, /\.qlib-panel \.qlib-grid \{ grid-template-columns: repeat\(2/);
  assert.match(css, /\.qlib-panel \.qlib-row \{ flex-direction: column/);
});
