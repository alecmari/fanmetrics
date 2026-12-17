'use strict';

// Design 1.7 U14 — Connections + Status anatomy: legend printed once in one
// vocabulary, tiles without a dot, no second Connections link on Status,
// "Stays" said once in the Storage sheet, Status has no floating kicker.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('Connections: one meter legend, in the Platforms panel, saying "needs sign-in"', () => {
  const src = read('renderer/social/screens/connections/cx-view.js');
  assert.match(src, /signin: 'needs sign-in'/);
  assert.doesNotMatch(src, /cx-sh__m/, 'the second dot legend in the Platforms header is gone');
  // 1.9 Plan B, Task 21 (F7, ruling R97): the header also prints the workspace's captures to do.
  assert.match(src, /_head\(_capturesLine\(vm\), segCtl\)/, 'the page header carries the title, the captures to do and the artist control');
  assert.match(src, /cx-hplate/);
});

test('Connections: tile has no status dot; the This week callout is behind the info mark', () => {
  const src = read('renderer/social/screens/connections/cx-view.js');
  assert.doesNotMatch(src, /cx-tile__n">' \+ e\(t\.label\) \+ '<\/span>' \+ _dot/);
  assert.doesNotMatch(src, /class="cx-status"/);
  assert.match(src, /cx-pfoot/, 'Run history sits in a panel foot');
});

test('Connections CSS: tile text wraps instead of truncating; tokens only in the new block', () => {
  const css = read('renderer/social/styles/20-connections.css');
  assert.doesNotMatch(css, /\.cx-tile__age \{[^}]*text-overflow/);
  const block = css.slice(css.indexOf('anatomy 1.7 (U14)'));
  assert.doesNotMatch(block, /#[0-9a-fA-F]{3,6}\b|rgb\(/);
});

test('Status: no floating kicker and no second Connections card; Storage sheet states Stays once', () => {
  const view = read('renderer/social/screens/status/view.js');
  assert.doesNotMatch(view, /sta-kicker/);
  assert.doesNotMatch(view, /sideConnections/);
  const tools = read('renderer/social/screens/status/tools-view.js');
  assert.match(tools, /sta-stays/);
  assert.doesNotMatch(tools, /sta-cat-line sta-quiet/);
  const css = read('renderer/social/styles/20-status.css');
  assert.doesNotMatch(css, /\.sta-line \{[^}]*text-overflow/, 'status lines wrap, never cut mid-word');
});
