'use strict';

// Capture Window (3.6) — Sync screen evolution tests.
// Mirrors the conventions of tests/sync-screen-pairing.test.js: ESM dynamic
// import via file:// URL, pure HTML-string assertions, window.api stubbed at
// the global level before the adapter functions run (they read window at
// call time).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');

const ROOT = path.resolve(__dirname, '..');
const ADAPTER_PATH = 'file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'data', 'sync', 'adapter.js');

// ── Adapter ───────────────────────────────────────────────────────────────────




// 2026-09-24 optimize-16 C2: removed cases for screens/data/sync/view.js (deleted runtime orphan)

// ── Handlers ──────────────────────────────────────────────────────────────────


// ── Wiring pins ───────────────────────────────────────────────────────────────

test('build-ctx.js threads captureStatus into the shared render ctx (dead-control rule; seam E2)', () => {
  // seam E2: the renderBody ctx literal moved verbatim to
  // renderer/social/ctx/build-ctx.js — pins on its contents read that file.
  const src = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'ctx', 'build-ctx.js'), 'utf8');
  assert.ok(/captureStatus\s*:\s*state\.captureStatus/.test(src),
    'ctx carries captureStatus: state.captureStatus');
});

// V5 TASK 7-SYNC (OVERNIGHT-SHELL-REDESIGN unit 7): `.sync-section` (the
// `.card`-shell rhythm marker) is retired — both table cards are now flat
// `section()`s from the shared components/section-grammar.js (styled once in
// 07-section-grammar.css, not per-screen); `.cap-table-secondary` (the
// accent-stripe distinction) and `.cap-card-head` (title now lives in
// section()'s own h2) are retired along with the accent-stripe signature
// (20-compare.css precedent: "no other V5 screen carries that treatment").
test('20-sync.css styles the table-card classes the view emits', () => {
  const css = fs.readFileSync(path.join(ROOT, 'renderer', 'social', 'styles', '20-sync.css'), 'utf8');
  // Comments-stripped view for the "gone" (retired classes) check below — the
  // file's own header prose NAMES several retired classes to explain why
  // they're gone (e.g. "`.cap-card-head` / `.cap-card-actions` ... are
  // DELETED"), which would otherwise false-positive a plain css.includes().
  const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
  for (const cls of [
    '.sync-scard-row',
    '.cap-table-card',
    '.cap-head', '.cap-row', '.cap-band', '.cap-band-name', '.cap-band-count',
    '.cap-platform', '.cap-platform-name', '.cap-glyph', '.cap-status',
    '.cap-live-t', '.cap-spinner',
    '.cap-run', '.cap-run-pct', '.cap-run-bar', '.cap-run-fill',
    '.cap-run-instruction', '.cap-run-actions', '.cap-empty-row',
  ]) {
    assert.ok(css.includes(cls), `${cls} styled`);
  }
  // The old tile/card-grid classes are gone with the table redesign; V5 (TASK
  // 7-SYNC) additionally retires the .card-shell rhythm marker + the
  // accent-stripe distinction modifier + its dead title/actions wrapper.
  for (const gone of ['.capture-grid', '.capture-card', '.capture-card-kind',
    '.sync-tile', '.sync-catalog-link', '.sync-scard-catalog', '.sync-empty-platforms',
    '.sync-section', '.cap-table-secondary', '.cap-card-head', '.cap-card-actions']) {
    assert.ok(!cssNoComments.includes(gone), `${gone} deleted from the partial (a comment MAY still name it to explain why)`);
  }
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css),
    'zero hardcoded hex anywhere in the partial (theme vars only)');
});

