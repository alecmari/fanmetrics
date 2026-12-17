'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', 'renderer', 'social');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

test('Audience header: chips + attached info tip, no loose scope sentence', () => {
  const src = read('screens/explore/audience.js');
  assert.ok(!/class="aud-scope"/.test(src));
  assert.ok(/aud-hchip/.test(src) && /infoTip\(scopeCaption/.test(src));
});

test('Growing: calm list, not-read list and Every account live in one panel with a real control', () => {
  const src = read('screens/explore/audience/growing.js');
  assert.ok(/aud-calm aud-card/.test(src));
  assert.ok(/aud-all__chev/.test(src));
  assert.ok(!/class="aud-foot aud-leftout"/.test(src));
  assert.ok(!/plural\(m\.rows\.length/.test(src));
});

test('CSS: rows capped, sticky band masks the chrome gap', () => {
  const css = read('styles/22-explore-aud.css');
  assert.ok(/\.aud-grow2 \{ max-width: var\(--aud-table-cap\)/.test(css));
  assert.ok(!/\.aud-bar::before/.test(css), 'no block painted over the header');
  assert.ok(/\.aud-bar \{[^}]*top: calc\(var\(--aud-top\) - max\(/.test(css));
  assert.equal((css.match(/^\.aud-calm \{/gm) || []).length, 1, 'calm rules defined once');
  assert.equal((css.match(/^\.aud-srow \{/gm) || []).length, 1, 'strip rows defined once');
});

test('Header has no artist chip; Growing prints the window once and folds the not-read list behind an info tip', () => {
  const head = read('screens/explore/audience.js');
  assert.ok(!/artistSwitcher/.test(head));
  const g = read('screens/explore/audience/growing.js');
  assert.ok(!/aud-inset__asof/.test(g));
  assert.ok(/sharedInterval/.test(g) && /freshnessStamp/.test(g));
  assert.ok(!/aud-leftout__t/.test(g) && /Accounts not read/.test(g));
  assert.ok(!/calmRows\.length\} \$\{calmRows/.test(g), 'no second account-count chip');
});
