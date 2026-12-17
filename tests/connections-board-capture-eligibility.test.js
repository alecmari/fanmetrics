'use strict';

// F-35 (capture failure visibility): the board's `capture` action
// (screens/connections/handlers.js:663-684, boardActions.capture) is reached
// from a "Start capture" <a> that card.js's renderCaptureActions draws for
// EVERY roster row on the board, regardless of platform — pinned unconditional
// by tests/connections-board.test.js's frozen U-60 (a) clause, and outside
// this unit's writable scope to change.
//
// EMPIRICAL TRACE: SoundCloud (adapters/connections-adapter.js PLATFORM_META,
// authModel 'client_cred') and YouTube/YouTube Music both land in
// ARTIST_SURFACES (adapters/connections-adapter.js — the "for Artists"
// hand-run lane classifier), so a board row for either DOES draw the "Start
// capture" CTA. Clicking it used to reach captureApi.open() unconditionally,
// which validateCapturePlatform() (electron/shared/validate.js) rejects for
// any platform outside the CLOSED 7-platform set (spotify, apple, amazon,
// pandora, groover, submithub, dailyplaylists) — SoundCloud and YouTube Music
// are barred from ever joining that set. The handler already surfaced that
// rejection visibly (never a silent no-op — `if (res && res.error) showToast
// ('error', ...)`), but with the backend's generic "Invalid capture platform"
// string. The CTA itself cannot be suppressed or disabled from this unit's
// writable surface (card.js is out of scope, and its own test pins the
// unconditional render), so the fix lives in the one thing this unit CAN
// write: a pre-flight check in the `capture` handler itself that names the
// platform-specific reason BEFORE any IPC round-trip.

const test = require('node:test');
const _toasts = [];
globalThis.__SA_TOAST_SPY__ = (t) => { _toasts.push(t); };
require('node:test').beforeEach(() => { _toasts.length = 0; });
const lastToast = () => (_toasts.length ? _toasts[_toasts.length - 1] : null);

const assert = require('node:assert/strict');
const path = require('path');

async function loadBoardActions() {
  const mod = await import('file://' + path.resolve(
    __dirname, '..', 'renderer', 'social', 'screens', 'connections', 'handlers.js'));
  return mod.boardActions;
}

function stubEvent() {
  return { preventDefault() { this.prevented = true; }, prevented: false };
}

test('F-35: capture on a SoundCloud row names its client-credential reason and never reaches the IPC bridge', async () => {
  const boardActions = await loadBoardActions();
  let openCalls = 0;
  globalThis.window = { api: { capture: { open: async () => { openCalls++; return {}; } } } };

  const ev = stubEvent();
  await boardActions.capture(
    { dataset: { platform: 'soundcloud', accountId: 'acct-1' } },
    { activeArtistId: 'acct-1' },
    'click',
    ev
  );

  assert.equal(openCalls, 0, 'capture.open is never called for a platform outside the closed 7-set');
  assert.equal(ev.prevented, true, 'the anchor default navigation is still prevented regardless');
  const toast = lastToast();
  assert.ok(toast, 'a toast is shown — never a silent no-op');
  assert.match(toast.text, /soundcloud/i, 'the message names the platform');
  assert.match(toast.text, /client.credential/i, 'the message states the REAL reason (client-credential path), not the generic backend error');
  assert.doesNotMatch(toast.text, /invalid capture platform/i,
    'the honest platform-specific reason replaces the generic backend string, not just wraps it');

  delete globalThis.window;
});

test('F-35: capture on a YouTube Music row names its no-capture-family reason and never reaches the IPC bridge', async () => {
  const boardActions = await loadBoardActions();
  let openCalls = 0;
  globalThis.window = { api: { capture: { open: async () => { openCalls++; return {}; } } } };

  const ev = stubEvent();
  await boardActions.capture(
    { dataset: { platform: 'youtubemusic', accountId: 'acct-1' } },
    { activeArtistId: 'acct-1' },
    'click',
    ev
  );

  assert.equal(openCalls, 0, 'capture.open is never called for YouTube Music');
  const toast = lastToast();
  assert.ok(toast, 'a toast is shown — never a silent no-op');
  assert.match(toast.text, /youtube music/i, 'the message names the platform');
  assert.match(toast.text, /no capture family|does not have a capture/i, 'the message states there is no capture family for it');

  delete globalThis.window;
});

test('F-35: capture on a real capture-eligible platform (Spotify) is unaffected — still reaches the IPC bridge', async () => {
  const boardActions = await loadBoardActions();
  const openArgs = [];
  globalThis.window = { api: { capture: { open: async (...a) => { openArgs.push(a); return {}; } } } };

  const ev = stubEvent();
  await boardActions.capture(
    { dataset: { platform: 'spotify', accountId: 'acct-1' } },
    { activeArtistId: 'acct-1' },
    'click',
    ev
  );

  assert.equal(openArgs.length, 1, 'the closed-set platform still opens the capture window');
  assert.deepEqual(openArgs[0].slice(0, 2), ['acct-1', 'spotify']);
  assert.equal(lastToast(), null, 'no pre-flight toast on the happy path for an eligible platform');

  delete globalThis.window;
});

test('F-35: the ineligibility pre-flight fires before the "select an artist" guard, and without an artist still toasts (never a silent no-op)', async () => {
  const boardActions = await loadBoardActions();
  let openCalls = 0;
  globalThis.window = { api: { capture: { open: async () => { openCalls++; return {}; } } } };

  const ev = stubEvent();
  await boardActions.capture(
    { dataset: { platform: 'soundcloud' } },
    { activeArtistId: null },
    'click',
    ev
  );

  assert.equal(openCalls, 0);
  const toast = lastToast();
  assert.ok(toast, 'a toast still fires with no active artist');
  assert.match(toast.text, /soundcloud/i, 'the ineligibility reason, not the generic "select an artist" prompt, is what surfaces');

  delete globalThis.window;
});
