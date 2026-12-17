'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const rd = (p) => fs.readFileSync(path.join(__dirname, '..', p), 'utf8');

test('U8: widget body is neutralised inside a card (calendar .wk collision)', () => {
  const css = rd('renderer/social/styles/22-today-w1.css');
  assert.match(css, /\.wcard \.wk \{[^}]*border: 0[^}]*overflow: visible/);
});
test('U8: Edit widgets is sentence case', () => {
  assert.match(rd('renderer/social/screens/today/brief-view.js'), />Edit widgets<\/button>/);
});
test('U8: roster column basis sits behind an info tip, head is opaque', () => {
  assert.match(rd('renderer/social/screens/roster/view.js'), /infoTip\(h\.basis/);
  assert.match(rd('renderer/social/styles/20-roster.css'), /background-color: var\(--sf-raised\)/);
});
