'use strict';

// ONB guard: connections-open-capture must not be a silent no-op when there is
// no active artist (activeArtistId null before any artist is added). It should
// toast "Select an artist first." and NOT call capture.open.

const test = require('node:test');
// ── toast spy ────────────────────────────────────────────────────────────────
// The legacy `ctx.notice = { kind, text }` write channel migrated to direct
// core/toast.js showToast() calls; tests observe notifications through the
// __SA_TOAST_SPY__ test seam (see renderer/social/core/toast.js) instead of
// reading ctx.notice.
const _toasts = [];
globalThis.__SA_TOAST_SPY__ = (t) => { _toasts.push(t); };
require('node:test').beforeEach(() => { _toasts.length = 0; });
const lastToast = () => (_toasts.length ? _toasts[_toasts.length - 1] : null);

const assert = require('node:assert/strict');
const path = require('path');

async function loadActions() {
  const mod = await import('file://' + path.resolve(
    __dirname, '..', 'renderer', 'social', 'screens', 'connections', 'handlers.js'));
  return mod.actions;
}

function makeCtx(overrides = {}) {
  let rerendered = 0;
  return {
    activeArtistId: null,
    // 154-1: capture handlers refuse unless the ctx says this build may
    // collect. The shipped default is OFF (collection moved to the scraper
    // app); this file is about the ARTIST guard. Manual capture remains
    // available by default; the capability split is covered separately.
    manualCaptureWindowAvailable: true,
    notice: null,
    _render() { rerendered++; },
    get _rerenderCount() { return rerendered; },
    ...overrides,
  };
}

test('connections-open-capture with no active artist toasts and does not open capture', async () => {
  const actions = await loadActions();
  let openCalls = 0;
  globalThis.window = { api: { capture: { open: async () => { openCalls++; return {}; } } } };

  const ctx = makeCtx({ activeArtistId: null });
  await actions['connections-open-capture']({ dataset: { platform: 'spotify' } }, ctx);

  assert.equal(openCalls, 0, 'capture.open must NOT be called without an artist');
  assert.ok(lastToast(), 'a notice is set');
  assert.equal(lastToast().kind, 'info');
  assert.match(lastToast().text, /select an artist/i);

  delete globalThis.window;
});

test('connections-open-capture with an active artist opens the capture window', async () => {
  const actions = await loadActions();
  const openArgs = [];
  globalThis.window = { api: { capture: { open: async (...a) => { openArgs.push(a); return {}; } } } };

  const ctx = makeCtx({ activeArtistId: 'artist-1' });
  await actions['connections-open-capture']({ dataset: { platform: 'spotify' } }, ctx);

  assert.equal(openArgs.length, 1, 'capture.open called once');
  assert.equal(openArgs[0][0], 'artist-1', 'opened for the active artist');
  assert.equal(openArgs[0][1], 'spotify', 'opened for the clicked platform');
  assert.equal(lastToast(), null, 'no error notice on the happy path');

  delete globalThis.window;
});

test('connections-open-capture is a true no-op on a malformed click (no platform)', async () => {
  const actions = await loadActions();
  let openCalls = 0;
  globalThis.window = { api: { capture: { open: async () => { openCalls++; return {}; } } } };

  const ctx = makeCtx({ activeArtistId: 'artist-1' });
  await actions['connections-open-capture']({ dataset: {} }, ctx);

  assert.equal(openCalls, 0, 'no platform → no open');
  assert.equal(lastToast(), null, 'no toast for a malformed click');

  delete globalThis.window;
});
