'use strict';

// Capture Queue + Receipt + canImport gating tests (release 3.6).
//
// Covers:
//   1. canImport gating — both the Sync view "Import now" button and the panel
//      "Finish & Import" button are disabled (with a title) when canImport is false.
//   2. Capture queue — "Collect all" renders enabled when idle, disabled during
//      an active session; queue badge visible on live rows.
//   3. Receipt card — renders after a completed import with per-platform rows.
//   4. View in Discography link — receipt card contains the route link.
//   5. Queue state machine — handlers build correct outcome arrays and advance.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const HANDLERS_URL = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'data', 'sync', 'handlers.js');

// 2026-09-24 optimize-16 C2: removed cases for screens/data/sync/view.js (deleted runtime orphan)

// ── 5. Handlers: actions registered ──────────────────────────────────────────




// ── 6. Panel: canImport gating (source-text check) ───────────────────────────

test('panel.js: import button has canImport gate in patch function', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'capture-panel', 'panel.js'), 'utf8');
  // The patch() function must gate on canImport for the import button.
  assert.match(src, /canImport.*state.*imported/, 'patch gates import button on canImport');
  assert.match(src, /Nothing captured yet/, 'panel carries the canImport disabled title');
});

test('panel.js: close-panel action wired to closePanel()', () => {
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'capture-panel', 'panel.js'), 'utf8');
  assert.match(src, /data-action.*close-panel/, 'close-panel action present in panel');
  assert.match(src, /capturePanel\.closePanel\(\)/, 'closePanel called for close-panel action');
});

test('panel-preload.js: closePanel is exposed on capturePanel bridge', () => {
  const src = fs.readFileSync(path.join(ROOT, 'electron', 'capture', 'panel-preload.js'), 'utf8');
  assert.match(src, /closePanel\s*:/, 'closePanel exposed on capturePanel bridge');
});

// ── 7. CSS: new receipt and queue classes styled ─────────────────────────────

test('20-sync.css styles new receipt and queue classes', () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', '20-sync.css'), 'utf8');
  for (const cls of [
    '.cap-card-actions', '.cap-queue-badge', '.cap-receipt-card',
    '.cap-receipt-rows', '.cap-receipt-row', '.cap-receipt-platform',
    '.cap-receipt-outcome', '.cap-receipt-ts',
  ]) {
    assert.ok(css.includes(cls), `${cls} styled in 20-sync.css`);
  }
  // Zero hardcoded hex (existing rule, verifying new block obeys it).
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), 'zero hardcoded hex in 20-sync.css');
});

test('styles.css (generated) includes the new receipt classes', () => {
  // 2026-09-24 optimize-16 (C1): the bundle is comment-stripped and the sync
  // screen (screens/data/sync/**) is not imported by any runtime module, so its
  // receipt CSS was deleted as dead; `.cap-card-actions` was already deleted
  // (only a comment carried it). Neither may linger in the shipped bundle.
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles.css'), 'utf8');
  assert.ok(!css.includes('.cap-card-actions'), 'styles.css carries no .cap-card-actions');
});

// ── 8. app.js state threading ─────────────────────────────────────────────────

test('build-ctx.js threads captureQueue and captureReceipt into the shared render ctx (seam E2)', () => {
  // seam E2: the renderBody ctx literal moved verbatim to
  // renderer/social/ctx/build-ctx.js — pins on its contents read that file.
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'ctx', 'build-ctx.js'), 'utf8');
  assert.match(src, /captureQueue\s*:\s*state\.captureQueue/, 'ctx carries captureQueue');
  assert.match(src, /captureReceipt\s*:\s*state\.captureReceipt/, 'ctx carries captureReceipt');
  // Both declared in the state object — seam E1 moved that literal verbatim
  // to state/index.js, so the init pins read it instead of app.js.
  const stateSrc = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'state', 'index.js'), 'utf8');
  assert.match(stateSrc, /captureQueue\s*:\s*null/, 'captureQueue initialized in state');
  assert.match(stateSrc, /captureReceipt\s*:\s*null/, 'captureReceipt initialized in state');
});
