'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// CK-1 FIX 1 — TikTok key entry for linked/suffixed accounts (e.g. tiktok_2).
//
// Root cause: the TikTok OAuth panel's Client Key/Secret/Fixed-port inputs
// live inside a `.conn-card[data-platform="tiktok_2"]` wrapper (per-card,
// vm.platform-scoped), but the panel's field-read calls in handlers.js used
// to hardcode `_readField('tiktok', accountId, field)`. `_readField` locates
// the enclosing card via `.conn-card[data-platform="tiktok"]...` — for a
// suffixed card that selector never matches, so every field silently read ''
// and Save/Connect failed with "Client ID and Client Secret are required"
// even though the user had typed real values.
//
// Fix: derive the field-scoping platform from the CLICKED element's own
// `.conn-card` ancestor (`_cardPlatform(target)`), independent of the
// canonical platform used for the credential SAVE itself (TikTok client
// credentials remain one shared app-wide credential regardless of which
// suffixed card's panel saved them).
// ─────────────────────────────────────────────────────────────────────────────

const { test } = require('node:test');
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

// ── Minimal fake DOM ──────────────────────────────────────────────────────────
// No jsdom in this repo (tests/render-scroll-preservation.test.js takes the
// same approach) — a tiny hand-rolled querySelector/closest shim is enough to
// exercise _readField / _cardPlatform's real matching logic.

function makeInput(fieldName, value) {
  return { dataset: { connField: fieldName }, value };
}

function makeCard(platform, accountId, fields) {
  const inputs = Object.entries(fields).map(([name, value]) => makeInput(name, value));
  return {
    dataset: { platform, accountId },
    querySelector(sel) {
      const m = /\[data-conn-field="([^"]+)"\]/.exec(sel);
      if (!m) return null;
      return inputs.find((i) => i.dataset.connField === m[1]) || null;
    },
  };
}

function makeButtonInCard(card, extraDataset) {
  return {
    dataset: { ...extraDataset },
    closest(sel) {
      return sel === '.conn-card' ? card : null;
    },
  };
}

function makeDocument(cards) {
  return {
    querySelector(sel) {
      const pm = /\.conn-card\[data-platform="([^"]*)"\]\[data-account-id="([^"]*)"\]/.exec(sel);
      if (!pm) return null;
      const [, platform, accountId] = pm;
      return cards.find((c) => c.dataset.platform === platform && c.dataset.accountId === accountId) || null;
    },
  };
}

function withDom(cards, fn) {
  const priorDocument = global.document;
  const priorCSS = global.CSS;
  global.document = makeDocument(cards);
  global.CSS = { escape: (s) => String(s) };
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      global.document = priorDocument;
      global.CSS = priorCSS;
    });
}

function withWindowApi(api, fn) {
  const priorWindow = global.window;
  global.window = { api: { connections: api } };
  return Promise.resolve()
    .then(fn)
    .finally(() => { global.window = priorWindow; });
}

// ── FIX 1a: connections-tiktok-oauth-start reads fields off a suffixed card ──

test('FIX 1: connections-tiktok-oauth-start reads Client Key/Secret from a tiktok_2 card (not the hardcoded "tiktok" card)', async () => {
  const { actions } = await import('../renderer/social/screens/connections/handlers.js');

  const card = makeCard('tiktok_2', 'openid-2', {
    clientId: 'REAL_CLIENT_KEY',
    clientSecret: 'REAL_CLIENT_SECRET',
    fixedPort: '',
  });
  const target = makeButtonInCard(card, { accountId: 'openid-2' });

  const calls = { clientSave: null, tiktokOauthStart: null };
  const api = {
    async clientSave(payload) { calls.clientSave = payload; return { connected: false }; },
    async tiktokOauthStart(payload) { calls.tiktokOauthStart = payload; return { flowId: 'flow-1' }; },
    async tiktokOauthComplete() { return { ok: true }; },
  };

  const ctx = { activeArtistId: 'artist-1', notice: null, _render: () => {} };

  await withDom([card], () => withWindowApi(api, () => actions['connections-tiktok-oauth-start'](target, ctx)));

  assert.ok(calls.clientSave, 'clientSave must have been called (fields were read as non-empty)');
  assert.equal(calls.clientSave.clientId, 'REAL_CLIENT_KEY',
    'FIX 1: clientId must be read from the tiktok_2 card, not silently empty');
  assert.equal(calls.clientSave.clientSecret, 'REAL_CLIENT_SECRET');
  assert.equal(calls.clientSave.platform, 'tiktok',
    'the SAVE itself stays canonical "tiktok" — one shared app-wide credential');

  assert.ok(calls.tiktokOauthStart, 'tiktokOauthStart must have been called after a successful credential save');
});

test('FIX 1: connections-tiktok-oauth-start still works for the base (unsuffixed) tiktok card', async () => {
  const { actions } = await import('../renderer/social/screens/connections/handlers.js');

  const card = makeCard('tiktok', 'openid-1', {
    clientId: 'BASE_KEY',
    clientSecret: 'BASE_SECRET',
    fixedPort: '43817',
  });
  const target = makeButtonInCard(card, { accountId: 'openid-1' });

  const calls = { clientSave: null, tiktokOauthStart: null };
  const api = {
    async clientSave(payload) { calls.clientSave = payload; return { connected: false }; },
    async tiktokOauthStart(payload) { calls.tiktokOauthStart = payload; return { flowId: 'flow-2' }; },
    async tiktokOauthComplete() { return { ok: true }; },
  };
  const ctx = { activeArtistId: 'artist-1', notice: null, _render: () => {} };

  await withDom([card], () => withWindowApi(api, () => actions['connections-tiktok-oauth-start'](target, ctx)));

  assert.equal(calls.clientSave.clientId, 'BASE_KEY');
  assert.equal(calls.clientSave.clientSecret, 'BASE_SECRET');
  assert.equal(calls.tiktokOauthStart.fixedPort, 43817, 'FIX 4: fixed port must thread into the start payload');
});

test('FIX 1: connections-tiktok-oauth-start with a SECOND card present does not cross-read the wrong card\'s fields', async () => {
  const { actions } = await import('../renderer/social/screens/connections/handlers.js');

  const cardBase = makeCard('tiktok', 'openid-1', { clientId: 'WRONG', clientSecret: 'WRONG', fixedPort: '' });
  const cardLinked = makeCard('tiktok_2', 'openid-2', { clientId: 'RIGHT', clientSecret: 'RIGHT-SECRET', fixedPort: '' });
  const target = makeButtonInCard(cardLinked, { accountId: 'openid-2' });

  const calls = { clientSave: null };
  const api = {
    async clientSave(payload) { calls.clientSave = payload; return { connected: false }; },
    async tiktokOauthStart() { return { flowId: 'flow-3' }; },
    async tiktokOauthComplete() { return { ok: true }; },
  };
  const ctx = { activeArtistId: 'artist-1', notice: null, _render: () => {} };

  await withDom([cardBase, cardLinked], () => withWindowApi(api, () => actions['connections-tiktok-oauth-start'](target, ctx)));

  assert.equal(calls.clientSave.clientId, 'RIGHT', 'must read the CLICKED card, not the first/base card in the DOM');
  assert.equal(calls.clientSave.clientSecret, 'RIGHT-SECRET');
});

// ── FIX 1b: the generic connections-client-save action (Save credentials btn) ─

test('FIX 1: connections-client-save (TikTok panel button, canonical data-platform="tiktok") reads fields from the clicked tiktok_2 card', async () => {
  const { actions } = await import('../renderer/social/screens/connections/handlers.js');

  const card = makeCard('tiktok_2', 'openid-2', {
    clientId: 'SAVE_KEY', clientSecret: 'SAVE_SECRET',
  });
  // Mirrors view.js: the button's own data-platform is the canonical 'tiktok'
  // save target, distinct from the enclosing card's (suffixed) platform.
  const target = makeButtonInCard(card, { platform: 'tiktok', accountId: 'openid-2' });

  const calls = { clientSave: null };
  const api = { async clientSave(payload) { calls.clientSave = payload; return { connected: false }; } };
  const ctx = { activeArtistId: 'artist-1', notice: null, _render: () => {} };

  await withDom([card], () => withWindowApi(api, () => actions['connections-client-save'](target, ctx)));

  assert.ok(calls.clientSave, 'clientSave must be called');
  assert.equal(calls.clientSave.clientId, 'SAVE_KEY');
  assert.equal(calls.clientSave.clientSecret, 'SAVE_SECRET');
  assert.equal(calls.clientSave.platform, 'tiktok', 'canonical save platform is unaffected by card scoping');
  assert.ok(!lastToast() || lastToast().kind !== 'error',
    'must not surface "Client ID and Client Secret are required" when real values were typed');
});

test('FIX 1: connections-client-save still works for a normal (non-suffixed) card whose button data-platform matches vm.platform', async () => {
  const { actions } = await import('../renderer/social/screens/connections/handlers.js');

  const card = makeCard('spotify', 'app', { clientId: 'SP_ID', clientSecret: 'SP_SECRET' });
  const target = makeButtonInCard(card, { platform: 'spotify', accountId: 'app' });

  const calls = { clientSave: null };
  const api = { async clientSave(payload) { calls.clientSave = payload; return { connected: false }; } };
  const ctx = { activeArtistId: null, notice: null, _render: () => {} };

  await withDom([card], () => withWindowApi(api, () => actions['connections-client-save'](target, ctx)));

  assert.equal(calls.clientSave.clientId, 'SP_ID');
  assert.equal(calls.clientSave.clientSecret, 'SP_SECRET');
  assert.equal(calls.clientSave.platform, 'spotify');
});

test('FIX 1: connections-client-save surfaces the "required" error when fields really are empty (regression guard)', async () => {
  const { actions } = await import('../renderer/social/screens/connections/handlers.js');

  const card = makeCard('tiktok_2', 'openid-2', { clientId: '', clientSecret: '' });
  const target = makeButtonInCard(card, { platform: 'tiktok', accountId: 'openid-2' });

  const calls = { clientSave: false };
  const api = { async clientSave() { calls.clientSave = true; return { connected: false }; } };
  const ctx = { activeArtistId: 'artist-1', notice: null, _render: () => {} };

  await withDom([card], () => withWindowApi(api, () => actions['connections-client-save'](target, ctx)));

  assert.equal(calls.clientSave, false, 'must not call clientSave when both fields are genuinely empty');
  assert.ok(lastToast() && lastToast().kind === 'error', 'must surface the required-fields error');
});
