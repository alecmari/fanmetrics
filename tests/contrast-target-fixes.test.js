'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const ROOT = path.resolve(__dirname, '..');
const todayView = fs.readFileSync(path.join(ROOT, 'renderer/social/screens/today/view.js'), 'utf8');
const todayCss = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/20-today.css'), 'utf8');
const glassCss = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/96-glass.css'), 'utf8');

test('light liquid nav highlight leaves AA headroom on the authored selected pair', () => {
  assert.match(
    glassCss,
    /html:not\(\[data-mode="dark"\]\) #tabs \.tab-liquid::before[\s\S]*?--sel-spec-top:\s*\.08;[\s\S]*?--sel-spec-a:\s*\.06;/,
    'the light-only indicator highlight reduction must remain scoped to the nav liquid pseudo-element',
  );
  assert.doesNotMatch(
    glassCss,
    /html\[data-mode="dark"\]\s+#tabs \.tab-liquid::before[\s\S]*?--sel-spec-top:\s*\.08;/,
    'dark selected material must keep its existing treatment',
  );
});

test('Today advisory glyphs stay measurable in the compact status pill', () => {
  assert.match(todayView, /if \(gap\)[\s\S]*?glyph = '!';/, 'a known gap keeps a warning mark');
  assert.match(todayView, /capture history on this Mac unknown[\s\S]*?glyph = '\?';/,
    'unknown history keeps a neutral question mark');
  assert.doesNotMatch(todayCss, /\.spill\.adv \.gl\s*\{[\s\S]*?-webkit-text-stroke:/,
    'the compact glyph uses ordinary text paint that the live gate can resolve');
});
