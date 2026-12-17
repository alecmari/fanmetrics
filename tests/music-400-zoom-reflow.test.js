'use strict';

const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const assert = require('node:assert/strict');

const ROOT = path.resolve(__dirname, '..');
const PARTIAL = fs.readFileSync(path.join(ROOT, 'renderer/social/styles/20-music.css'), 'utf8');
const BUNDLE = fs.readFileSync(path.join(ROOT, 'renderer/social/styles.css'), 'utf8');

test('Music stacks every workbench pane at the narrow 400% zoom layout width', () => {
  const narrowRule = /@media\s*\(max-width:\s*700px\)[\s\S]*?\.mus-page,\s*\.mus-page--3\s*\{[\s\S]*?grid-template-columns:\s*minmax\(0,\s*1fr\)/;
  assert.match(PARTIAL, narrowRule, 'source partial must stack the Music panes below the 400% zoom width');
  assert.match(BUNDLE, narrowRule, 'generated styles.css must include the narrow Music pane stack');
});
test('Music narrow stack keeps the third pane in normal flow and bounds pane width', () => {
  const narrowBlock = PARTIAL.match(/@media\s*\(max-width:\s*700px\)[\s\S]*?(?=\n\s*}\n\s*\.mus-rail)/)?.[0] || '';
  assert.match(narrowBlock, /\.mus-page--3\s*>\s*:nth-child\(3\)\s*\{\s*grid-column:\s*auto;\s*\}/);
  assert.match(narrowBlock, /\.mus-rail,[\s\S]*?\.mus-detail,[\s\S]*?\.mus-right\s*\{[\s\S]*?width:\s*100%;[\s\S]*?min-width:\s*0;/);
});
