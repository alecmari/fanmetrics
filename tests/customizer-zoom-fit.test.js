'use strict';

// Customizer polish: the sheet stacks (container query) and keeps a sticky
// footer at high zoom; the preview fixture is weekly with unprefixed labels;
// the Help search shows a single focus ring.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const R = (...p) => fs.readFileSync(path.join(__dirname, '..', 'renderer', 'social', ...p), 'utf8');

test('customizer stacks under a container query and keeps the footer visible', () => {
  const css = R('styles', '30-customizer.css');
  assert.match(css, /\.cz-modal\s*\{[^}]*container-type:\s*inline-size/);
  assert.match(css, /@container czsheet \(max-width:\s*1100px\)\s*\{[^}]*\.cz-body\s*\{[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\)/);
  assert.match(css, /\.cz-modal\s*\{[^}]*max-height:\s*100%/);
  assert.match(css, /\.cz-foot\s*\{[^}]*position:\s*sticky/);
  const js = R('overlays', 'customizer.js');
  assert.match(js, /class="cz-body"/);
  assert.match(js, /<footer class="cz-foot">/);
});

test('preview chart fixture: weekly points, no platform-prefixed labels', () => {
  const js = R('overlays', 'customizer.js');
  assert.doesNotMatch(js, /fixtureSeries\('(spotify|youtube)', '/);
  assert.match(js, /label: ''/);
  assert.match(js, /length: 13/);
  assert.match(js, /7 \* 86400000/);
});

test('help search keeps only the container focus ring', () => {
  const css = R('styles', '30-help.css');
  assert.match(css, /\.hlp-search:focus-within\s*\{[^}]*box-shadow/);
  assert.match(css, /\.hlp-search input:focus-visible\s*\{\s*outline:\s*0/);
  assert.match(css, /forced-colors:\s*active\)[^}]*\.hlp-search:focus-within/);
});
