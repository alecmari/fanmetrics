'use strict';

// Team & Devices nav retirement pins. The old screens/data/team adapter +
// handlers (and the tests that drove them) were deleted in the 1.6 W3
// reachability cleanup — nothing reached them. screens/data/team/cloud-adapter.js
// is live (Settings + Welcome) and has its own coverage.

const { test } = require('node:test');
const assert = require('node:assert/strict');

let NAV_ITEMS;
async function _loadShell() {
  if (!NAV_ITEMS) {
    const mod = await import('../renderer/social/layout/shell.js');
    NAV_ITEMS = mod.NAV_ITEMS;
  }
}

test('nav: NAV_ITEMS no longer has its own team route', async () => {
  await _loadShell();
  assert.equal(NAV_ITEMS.find((i) => i.route === 'team'), undefined, 'team is no longer a standalone nav item');
});

test('nav: NAV_ITEMS has NO data route either (Data de-routed)', async () => {
  await _loadShell();
  assert.equal(NAV_ITEMS.find((i) => i.route === 'data'), undefined, 'data is retired — no nav entry');
  assert.equal(NAV_ITEMS.find((i) => i.route === 'team'), undefined, 'team was already retired — still no nav entry');
});
