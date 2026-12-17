'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const dir = path.join(__dirname, '..', 'renderer', 'social', 'screens', 'explore', 'audience');
const L = fs.readFileSync(path.join(dir, 'listeners.js'), 'utf8');
const O = fs.readFileSync(path.join(dir, 'over-time.js'), 'utf8');
const css = fs.readFileSync(path.join(__dirname, '..', 'renderer', 'social', 'styles', '24-anat-aud-a.css'), 'utf8');

test('U5 listeners: footnote and one shared disclosure live in the panel foot', () => {
  assert.match(L, /class="aud-pnl"/);
  assert.match(L, /aud-pnl__foot/);
  assert.match(L, /aud-why--shared/);
  assert.ok(!/<details class="aud-why"><summary>Why some/.test(L), 'no per-tile disclosure');
  assert.match(L, /aud-chev/);
  assert.ok(!/class="aud-check"/.test(L), 'Pandora check is behind an info tip');
  assert.match(L, /infoTip\(checkText/);
});

test('U5 over time: key, groups, table disclosure and footer sit in one panel', () => {
  assert.match(O, /class="aud-pnl"/);
  assert.match(O, /aud-pnl__key/);
  assert.match(O, /<summary>\$\{CHEV\}View as table/);
  assert.ok(!/class="aud-foot"/.test(O));
});

test('U5 css: tokens only, no default triangle', () => {
  assert.match(css, /::-webkit-details-marker/);
  assert.ok(!/#[0-9a-f]{3,8}\b/i.test(css), 'no hardcoded colours');
});
