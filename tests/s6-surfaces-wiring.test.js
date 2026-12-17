'use strict';

// S6 surfaces static wiring assertions.
// Reads source files as text (no DB, no module execution, no jsdom).
// Verifies the final expected wiring state for the playlisting + sync surfaces.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function readText(relPath) {
  return fs.readFileSync(path.join(ROOT, relPath), 'utf8');
}

// ---------------------------------------------------------------------------
// shell.js: NAV_ITEMS contains 'data' (S1-U4: was 'sync') and 'playlisting'
// ---------------------------------------------------------------------------

// U1.1 (audit F-00 / D1) INVERTS this pin. It asserted that Sync's retirement
// had left a `route: 'data'` entry behind to host it. Data is itself retired
// now, so the honest assertion is that NEITHER id appears — the S1-U4 chain
// (sync → data) has no surviving link.
test("shell.js: NAV_ITEMS has NO route:data and NO route:sync entry (U1.1: Data de-routed; was 'contains route:data')", () => {
  const src = readText('renderer/social/layout/shell.js');
  assert.ok(!src.includes("route: 'data'"), "NAV_ITEMS no longer has a route: 'data' entry — the route is retired");
  assert.ok(!src.includes("route: 'sync'"), "NAV_ITEMS no longer has its own route: 'sync' entry");
  assert.ok(!src.includes("route: 'admin'"), "NAV_ITEMS no longer has a route: 'admin' entry — the route is retired");
});

test('shell.js: NAV_ITEMS contains route:music entry (S5-M4: Playlisting retired into Music\'s Pitching pill)', () => {
  const src = readText('renderer/social/layout/shell.js');
  assert.ok(src.includes("route: 'music'"), "NAV_ITEMS has route: 'music'");
  assert.ok(!src.includes("route: 'playlisting'"), "NAV_ITEMS no longer has its own route: 'playlisting' entry");
});

// ---------------------------------------------------------------------------
// screens/index.js: imports ./data/index.js (S1-U4: was ./sync/index.js) and
// ./playlisting/index.js
// ---------------------------------------------------------------------------

// U1.1 (audit F-00): same inversion as the NAV_ITEMS pin above, one layer
// down. The Data barrel entry is REMOVED so getScreen('data') is undefined;
// re-adding it would silently re-register the retired chassis, which is
// exactly the regression this now guards.
test('screens/index.js: does NOT import the data or admin barrels (U1.1: de-routed; was "imports ./data/index.js")', () => {
  const src = readText('renderer/social/screens/index.js');
  for (const spec of ['./data/index.js', './admin/index.js', './sync/index.js']) {
    assert.ok(!src.includes(`'${spec}'`) && !src.includes(`"${spec}"`),
      `screens/index.js must not import ${spec}`);
  }
});

test('screens/index.js: imports ./music/index.js (S5-M4: Playlisting retired as its own barrel entry, relocated under Music\'s Pitching pill)', () => {
  const src = readText('renderer/social/screens/index.js');
  assert.ok(src.includes("'./music/index.js'") || src.includes('"./music/index.js"'),
    "screens/index.js imports './music/index.js'");
  assert.ok(!src.includes("'./playlisting/index.js'") && !src.includes('"./playlisting/index.js"'),
    "screens/index.js no longer imports './playlisting/index.js'");
});

// ---------------------------------------------------------------------------
// renderer/social/ctx/build-ctx.js: the shared ctx references sync and
// playlisting (seam E2 — the renderBody ctx literal moved verbatim there;
// pins on its contents read that file instead of app.js).
// ---------------------------------------------------------------------------

test('build-ctx.js: ctx object references state.sync', () => {
  const src = readText('renderer/social/ctx/build-ctx.js');
  // e.g. sync: state.sync
  assert.ok(/sync\s*:\s*state\.sync/.test(src),
    'build-ctx.js ctx spreads sync: state.sync into render context');
});

test('build-ctx.js: ctx object references playlisting', () => {
  const src = readText('renderer/social/ctx/build-ctx.js');
  assert.ok(/playlisting/.test(src),
    'build-ctx.js references playlisting in the render context');
});

// ---------------------------------------------------------------------------
// electron/preload.js: exposes v2.playlisting.load and v2.sync.load
// ---------------------------------------------------------------------------

test('preload.js: exposes v2.playlisting.load', () => {
  const src = readText('electron/preload.js');
  // The playlisting object with a load function
  assert.ok(/playlisting\s*:\s*\{/.test(src), 'preload.js has playlisting: { block');
  // load: is present inside the v2 block
  assert.ok(/playlisting[\s\S]{0,200}load\s*:/.test(src),
    'preload.js exposes v2.playlisting.load');
});

test('preload.js: exposes v2.sync.load', () => {
  const src = readText('electron/preload.js');
  assert.ok(/sync\s*:\s*\{[\s\S]{0,200}load\s*:/.test(src),
    'preload.js exposes v2.sync.load');
});

// ---------------------------------------------------------------------------
// electron/ipc-contract.js: declares 'v2:playlisting:load' and 'v2:sync:load'
// ---------------------------------------------------------------------------

test('ipc-contract.js: declares v2:playlisting:load channel', () => {
  const src = readText('electron/ipc-contract.js');
  assert.ok(src.includes("'v2:playlisting:load'") || src.includes('"v2:playlisting:load"'),
    "ipc-contract.js declares 'v2:playlisting:load'");
});

test('ipc-contract.js: declares v2:sync:load channel', () => {
  const src = readText('electron/ipc-contract.js');
  assert.ok(src.includes("'v2:sync:load'") || src.includes('"v2:sync:load"'),
    "ipc-contract.js declares 'v2:sync:load'");
});

// ---------------------------------------------------------------------------
// S1-U4: Sync retired as its own top-level route — screens/sync/ (with its
// own index.js registration) is DELETED; its reused handlers/adapter/view
// moved under screens/data/sync/** (no index.js of its own there either —
// screens/data/index.js registers its actions directly).
// ---------------------------------------------------------------------------

test('screens/sync/ no longer exists (S1-U4: retired as its own route)', () => {
  const dirPath = path.join(ROOT, 'renderer/social/screens/sync');
  assert.ok(!fs.existsSync(dirPath), 'renderer/social/screens/sync/ directory no longer exists');
});



// 2026-09-24 optimize-16 C2: removed cases for screens/data/sync/view.js (deleted runtime orphan)

// ---------------------------------------------------------------------------
// S5-M4: Playlisting's screen files RELOCATED under screens/music/pitching/**
// (no index.js of its own — screens/music/index.js registers its actions
// directly, mirroring how screens/data/sync/** has no index.js either).
// ---------------------------------------------------------------------------

test('screens/playlisting/ no longer exists (S5-M4: retired as its own route)', () => {
  const dirPath = path.join(ROOT, 'renderer/social/screens/playlisting');
  assert.ok(!fs.existsSync(dirPath), 'renderer/social/screens/playlisting/ directory no longer exists');
});

test('screens/music/pitching/handlers.js exists', () => {
  const filePath = path.join(ROOT, 'renderer/social/screens/music/pitching/handlers.js');
  assert.ok(fs.existsSync(filePath), 'renderer/social/screens/music/pitching/handlers.js exists');
});

test('screens/music/pitching/adapter.js exists', () => {
  const filePath = path.join(ROOT, 'renderer/social/screens/music/pitching/adapter.js');
  assert.ok(fs.existsSync(filePath), 'renderer/social/screens/music/pitching/adapter.js exists');
});

test('screens/music/pitching/view.js exists', () => {
  const filePath = path.join(ROOT, 'renderer/social/screens/music/pitching/view.js');
  assert.ok(fs.existsSync(filePath), 'renderer/social/screens/music/pitching/view.js exists');
});
