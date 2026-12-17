'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const cjs = require('../src/shared/analysis-constants');
const esmText = fs.readFileSync(
  path.join(__dirname, '..', 'renderer', 'utils', 'analysis-constants.js'),
  'utf8'
);

function extractEsmConst(src, name) {
  // Match: export const NAME = <value>;
  const re = new RegExp(`export\\s+const\\s+${name}\\s*=\\s*([^;]+);`);
  const m = src.match(re);
  if (!m) throw new Error(`Could not find export ${name} in renderer mirror`);
  return Number(m[1].trim());
}

test('MIN_POSTS_PER_SLOT matches between CJS and ESM mirror', () => {
  const esm = extractEsmConst(esmText, 'MIN_POSTS_PER_SLOT');
  assert.equal(esm, cjs.MIN_POSTS_PER_SLOT);
});

test('MIN_TOTAL_POSTS_FOR_HEATMAP matches between CJS and ESM mirror', () => {
  const esm = extractEsmConst(esmText, 'MIN_TOTAL_POSTS_FOR_HEATMAP');
  assert.equal(esm, cjs.MIN_TOTAL_POSTS_FOR_HEATMAP);
});

test('MIN_TAG_USE_COUNT matches between CJS and ESM mirror', () => {
  const esm = extractEsmConst(esmText, 'MIN_TAG_USE_COUNT');
  assert.equal(esm, cjs.MIN_TAG_USE_COUNT);
});

test('every CJS export appears in the ESM mirror', () => {
  for (const key of Object.keys(cjs)) {
    assert.ok(
      esmText.includes(`export const ${key}`),
      `ESM mirror is missing export for ${key}`
    );
  }
});
