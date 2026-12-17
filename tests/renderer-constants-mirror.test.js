'use strict';

// HARD-019 — renderer/social/constants.js must not diverge from the main process.
//
// It used to be hand-maintained ("Keep this set in sync with those backend
// constants if they change"), and it drifted: it still listed `facebook` as a
// no-views platform long after the read models removed it, which disabled the
// Facebook chip on Compare and suppressed 554 rows of real Facebook views.
//
// The file is now GENERATED from electron/v2/read-models/_metric-capability.js by
// scripts/gen-renderer-constants.mjs. This test regenerates it in memory and
// byte-compares, so divergence is a red test with a one-command fix rather than a
// silent lie on screen.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const GENERATOR = 'scripts/gen-renderer-constants.mjs';
const TARGET = path.join(ROOT, 'renderer', 'social', 'constants.js');

const cap = require('../electron/v2/read-models/_metric-capability');

test('renderer constants are byte-identical to the generator output', async () => {
  const gen = await import(path.join(ROOT, GENERATOR));
  const expected = gen.renderRendererConstants();
  const actual = fs.readFileSync(TARGET, 'utf8');
  assert.equal(
    actual,
    expected,
    `renderer/social/constants.js is out of date with _metric-capability.js.\n`
    + `Do NOT hand-edit it — run:  node ${GENERATOR}`
  );
});

test('the generated file is marked generated so nobody hand-edits it back', () => {
  const src = fs.readFileSync(TARGET, 'utf8');
  assert.ok(src.includes('GENERATED FILE — DO NOT EDIT BY HAND'));
  assert.ok(src.includes(GENERATOR), 'the file must name the command that rebuilds it');
});

test('the mirror carries the same members as the main-process sets', () => {
  const src = fs.readFileSync(TARGET, 'utf8');
  for (const name of ['PLATFORMS_NO_VIEWS', 'PLATFORMS_NO_SHARES', 'PLATFORMS_NO_SAVES']) {
    const m = src.match(new RegExp(`export const ${name} = new Set\\(\\[([^\\]]*)\\]\\);`));
    assert.ok(m, `mirror is missing ${name}`);
    const members = m[1]
      .split(',')
      .map((s) => s.trim().replace(/^'|'$/g, ''))
      .filter(Boolean);
    assert.deepEqual(new Set(members), cap[name], `${name} diverges from the main process`);
  }
});

test('the specific drift that caused the bug cannot come back', () => {
  const src = fs.readFileSync(TARGET, 'utf8');
  const m = src.match(/export const PLATFORMS_NO_VIEWS = new Set\(\[([^\]]*)\]\);/);
  assert.ok(m);
  assert.ok(
    !m[1].includes('facebook'),
    'facebook must not be a no-views platform in the renderer: the DOM scraper '
    + 'measures real FB views (554 positive rows, max 13,687) and listing it here '
    + 'disabled the Facebook chip and discarded them on Compare'
  );
});
