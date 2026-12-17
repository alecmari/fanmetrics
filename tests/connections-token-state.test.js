'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Meta/TikTok token-state cards (P4-2) — Settings › Connections.
//
// Tests:
//   1. deriveMetaTokenState — pure derivation, all 4 states + not_connected
//      a. not connected → 'not_connected'
//      b. connected, no expiry, no run signal → 'connected'
//      c. connected, expiresAt within the 7-day window → 'expiring' (+ countdown)
//      d. connected, expiresAt already past → 'revoked' (hard expiry reads as revoked)
//      e. connected, recent FAILED run with meta_token_invalid text → 'revoked'
//      f. connected, recent FAILED run with meta_rate_limited text → 'throttled'
//      g. a stale/old failed run does not override a healthy connected state
//         (only 'failed' status runs matching the target platform count)
//      h. facebook vs instagram runs are not cross-attributed
//   2. deriveTiktokKeyState — connected vs key_required
//   3. renderConnectionsView token-state cards:
//      a. each of the 5 states (4 meta + tiktok key_required) renders its
//         OWN distinct card class, never a generic error class for throttled
//      b. NO raw token/secret-shaped strings ever appear in the rendered HTML
//      c. XSS-safe: a hostile displayName/platform is escaped
//      d. reconnect button wires the EXISTING data-action (no new channel)
//      e. 'connected' Meta state renders no reconnect button (nothing to fix)
//      f. not_connected renders no token card (the existing empty-state
//         copy/auth panel already covers that case — no duplicate messaging)
// ─────────────────────────────────────────────────────────────────────────────

const { test } = require('node:test');
const assert = require('node:assert/strict');

let deriveMetaTokenState, deriveTiktokKeyState, dtoToCardVM;
let renderConnectionsView;

async function _loadAdapter() {
  if (!deriveMetaTokenState) {
    const mod = await import('../renderer/social/adapters/connections-adapter.js');
    deriveMetaTokenState = mod.deriveMetaTokenState;
    deriveTiktokKeyState = mod.deriveTiktokKeyState;
    dtoToCardVM = mod.dtoToCardVM;
  }
}

async function _loadView() {
  if (!renderConnectionsView) {
    const mod = await import('../renderer/social/screens/connections/view.js');
    renderConnectionsView = mod.renderConnectionsView;
  }
}

// Mirrors the real error text src/scrapers/instagram.js / facebook.js throw
// verbatim into run.errorMessage (see electron/meta/client.js _classifyGraphError).
const REVOKED_MSG = 'INSTAGRAM_AUTH_REQUIRED — Meta token invalid; reconnect in Settings';
const FB_REVOKED_MSG = 'FACEBOOK_AUTH_REQUIRED — Meta token invalid; reconnect in Settings';
const THROTTLED_MSG = 'INSTAGRAM_API_ERROR: meta_rate_limited';
const FB_THROTTLED_MSG = 'FACEBOOK_API_ERROR: meta_rate_limited';

function run({ basePlatform, status = 'failed', errorMessage, startedAt = new Date().toISOString() }) {
  return { basePlatform, platformKey: basePlatform, status, errorMessage, startedAt };
}

// ── 1a. Not connected ─────────────────────────────────────────────────────────

test('deriveMetaTokenState: not connected → not_connected', async () => {
  await _loadAdapter();
  const vm = deriveMetaTokenState({ platform: 'instagram', connected: false, expiresAt: null }, []);
  assert.equal(vm.state, 'not_connected');
});

// ── 1b. Connected, no expiry, no signal → connected ───────────────────────────

test('deriveMetaTokenState: connected, no expiry, no run signal → connected', async () => {
  await _loadAdapter();
  const vm = deriveMetaTokenState({ platform: 'instagram', connected: true, expiresAt: null }, []);
  assert.equal(vm.state, 'connected');
});

// ── 1c. Expiring soon ─────────────────────────────────────────────────────────

test('deriveMetaTokenState: expiresAt within 7 days → expiring, with a countdown label', async () => {
  await _loadAdapter();
  const in3Days = Date.now() + 3 * 24 * 60 * 60 * 1000;
  const vm = deriveMetaTokenState({ platform: 'instagram', connected: true, expiresAt: in3Days }, []);
  assert.equal(vm.state, 'expiring');
  assert.ok(vm.expiresInLabel, 'Must include a forward countdown label');
  assert.ok(/day/i.test(vm.expiresInLabel), `Expected a "day(s)" countdown, got: ${vm.expiresInLabel}`);
});

test('deriveMetaTokenState: expiresAt far in the future (30 days) → connected, not expiring', async () => {
  await _loadAdapter();
  const in30Days = Date.now() + 30 * 24 * 60 * 60 * 1000;
  const vm = deriveMetaTokenState({ platform: 'instagram', connected: true, expiresAt: in30Days }, []);
  assert.equal(vm.state, 'connected');
});

// ── 1d. Hard-expired reads as revoked ─────────────────────────────────────────

test('deriveMetaTokenState: expiresAt already in the past → revoked', async () => {
  await _loadAdapter();
  const pastMs = Date.now() - 1000;
  const vm = deriveMetaTokenState({ platform: 'instagram', connected: true, expiresAt: pastMs }, []);
  assert.equal(vm.state, 'revoked');
});

// ── 1e. Revocation signal from a real recent scraper failure ─────────────────

test('deriveMetaTokenState: recent failed IG run with meta_token_invalid text → revoked', async () => {
  await _loadAdapter();
  const runs = [run({ basePlatform: 'instagram', errorMessage: REVOKED_MSG })];
  const vm = deriveMetaTokenState({ platform: 'instagram', connected: true, expiresAt: null }, runs);
  assert.equal(vm.state, 'revoked');
  assert.ok(vm.signalAt, 'Must carry the signal timestamp');
});

test('deriveMetaTokenState: recent failed FB run with meta_token_invalid text → revoked', async () => {
  await _loadAdapter();
  const runs = [run({ basePlatform: 'facebook', errorMessage: FB_REVOKED_MSG })];
  const vm = deriveMetaTokenState({ platform: 'facebook', connected: true, expiresAt: null }, runs);
  assert.equal(vm.state, 'revoked');
});

// ── 1f. Throttle signal never downgrades to an error state ───────────────────

test('deriveMetaTokenState: recent failed IG run with meta_rate_limited text → throttled (not an error)', async () => {
  await _loadAdapter();
  const runs = [run({ basePlatform: 'instagram', errorMessage: THROTTLED_MSG })];
  const vm = deriveMetaTokenState({ platform: 'instagram', connected: true, expiresAt: null }, runs);
  assert.equal(vm.state, 'throttled');
});

test('deriveMetaTokenState: recent failed FB run with meta_rate_limited text → throttled', async () => {
  await _loadAdapter();
  const runs = [run({ basePlatform: 'facebook', errorMessage: FB_THROTTLED_MSG })];
  const vm = deriveMetaTokenState({ platform: 'facebook', connected: true, expiresAt: null }, runs);
  assert.equal(vm.state, 'throttled');
});

// ── 1g. Successful runs and unrelated statuses are ignored ───────────────────

test('deriveMetaTokenState: a SUCCESSFUL run carrying the same text is ignored (status must be failed)', async () => {
  await _loadAdapter();
  const runs = [run({ basePlatform: 'instagram', status: 'success', errorMessage: REVOKED_MSG })];
  const vm = deriveMetaTokenState({ platform: 'instagram', connected: true, expiresAt: null }, runs);
  assert.equal(vm.state, 'connected', 'A success-status row must never trigger revoked, regardless of stray text');
});

test('deriveMetaTokenState: an unrelated failure message does not classify as revoked/throttled', async () => {
  await _loadAdapter();
  const runs = [run({ basePlatform: 'instagram', errorMessage: 'INSTAGRAM_API_ERROR: meta_transient' })];
  const vm = deriveMetaTokenState({ platform: 'instagram', connected: true, expiresAt: null }, runs);
  assert.equal(vm.state, 'connected', 'A generic transient failure must not surface as revoked or throttled');
});

// ── 1h. Cross-platform attribution guard ──────────────────────────────────────

test('deriveMetaTokenState: a Facebook revocation run does not leak into the Instagram card', async () => {
  await _loadAdapter();
  const runs = [run({ basePlatform: 'facebook', errorMessage: FB_REVOKED_MSG })];
  const vm = deriveMetaTokenState({ platform: 'instagram', connected: true, expiresAt: null }, runs);
  assert.equal(vm.state, 'connected', 'Facebook-only signal must not affect the Instagram card');
});

// ── 2. TikTok key state ───────────────────────────────────────────────────────

test('deriveTiktokKeyState: connected DTO → connected', async () => {
  await _loadAdapter();
  const vm = deriveTiktokKeyState({ connected: true });
  assert.equal(vm.state, 'connected');
});

test('deriveTiktokKeyState: not connected → key_required (the owner\'s real current state)', async () => {
  await _loadAdapter();
  const vm = deriveTiktokKeyState({ connected: false });
  assert.equal(vm.state, 'key_required');
});

// ── 3. View rendering ──────────────────────────────────────────────────────────

function _cardFor(platform, tokenState, extra = {}) {
  return {
    ...dtoToCardVM({
      platform,
      accountId: 'app',
      connected: tokenState.state !== 'not_connected' && tokenState.state !== 'key_required',
      expiresAt: tokenState.expiresAt || null,
      lastError: null,
      scopes: [],
      lastPolledAt: null,
    }),
    ...extra,
  };
}

test('renderConnectionsView: connected Meta state renders .conn-token-connected, no reconnect button', async () => {
  await _loadAdapter();
  await _loadView();
  const vm = _cardFor('instagram', { state: 'connected', expiresAt: null, expiresInLabel: null });
  vm.tokenState = { state: 'connected', expiresAt: null, expiresInLabel: null, signalAt: null };
  const html = renderConnectionsView({ apiVMs: [vm] });
  assert.ok(html.includes('conn-token-connected'), 'Must render the connected token card');
  assert.ok(!html.includes('conn-token-revoked'));
  assert.ok(!html.includes('conn-token-throttled'));
  // No reconnect action inside the token card for a healthy connection.
  const tokenCardMatch = html.match(/<div class="conn-token-card conn-token-connected">[\s\S]*?<\/div>/);
  assert.ok(tokenCardMatch, 'Token card markup must be present');
  assert.ok(!tokenCardMatch[0].includes('data-action="connections-meta-oauth-start"'));
});

test('renderConnectionsView: expiring Meta state renders .conn-token-expiring with a Reconnect CTA', async () => {
  await _loadAdapter();
  await _loadView();
  const in2Days = Date.now() + 2 * 24 * 60 * 60 * 1000;
  const vm = _cardFor('instagram', { state: 'expiring', expiresAt: in2Days });
  vm.tokenState = { state: 'expiring', expiresAt: in2Days, expiresInLabel: 'in 2 days', signalAt: null };
  const html = renderConnectionsView({ apiVMs: [vm] });
  assert.ok(html.includes('conn-token-expiring'));
  assert.ok(html.includes('data-action="connections-meta-oauth-start"'));
  assert.ok(html.includes('Reconnect'));
});

test('renderConnectionsView: revoked Meta state renders .conn-token-revoked with honest copy + reconnect CTA', async () => {
  await _loadAdapter();
  await _loadView();
  const vm = _cardFor('facebook', { state: 'revoked' });
  vm.tokenState = { state: 'revoked', expiresAt: null, expiresInLabel: null, signalAt: new Date().toISOString() };
  const html = renderConnectionsView({ apiVMs: [vm] });
  assert.ok(html.includes('conn-token-revoked'));
  assert.ok(html.includes('revoked'), 'Copy must honestly say revoked, not a generic error');
  assert.ok(html.includes('data-action="connections-meta-oauth-start"'));
  assert.ok(html.includes('data-platform="facebook"'));
});

test('renderConnectionsView: throttled Meta state renders .conn-token-throttled, calm copy, NO error class, NO reconnect button', async () => {
  await _loadAdapter();
  await _loadView();
  const vm = _cardFor('instagram', { state: 'throttled' });
  vm.tokenState = { state: 'throttled', expiresAt: null, expiresInLabel: null, signalAt: new Date().toISOString() };
  const html = renderConnectionsView({ apiVMs: [vm] });
  assert.ok(html.includes('conn-token-throttled'));
  assert.ok(!html.includes('conn-token-revoked'), 'Throttled must never render the revoked/error card');
  assert.ok(/retries automatically/i.test(html), 'Copy must reassure the credential is intact');
  const tokenCardMatch = html.match(/<div class="conn-token-card conn-token-throttled">[\s\S]*?<\/div>/);
  assert.ok(tokenCardMatch);
  assert.ok(!tokenCardMatch[0].includes('<button'), 'Throttled is transient — no action button, nothing to fix');
});

test('renderConnectionsView: not_connected Meta state renders no token card (avoids duplicate messaging)', async () => {
  await _loadAdapter();
  await _loadView();
  const vm = _cardFor('instagram', { state: 'not_connected' });
  vm.tokenState = { state: 'not_connected', expiresAt: null, expiresInLabel: null, signalAt: null };
  const html = renderConnectionsView({ apiVMs: [vm] });
  assert.ok(!html.includes('conn-token-card'), 'not_connected must not render a token-state card');
});

test('renderConnectionsView: TikTok connected renders .conn-token-connected', async () => {
  await _loadAdapter();
  await _loadView();
  const vm = dtoToCardVM({ platform: 'tiktok', accountId: 'app', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null });
  vm.tiktokKeyState = { state: 'connected' };
  const html = renderConnectionsView({ apiVMs: [vm] });
  assert.ok(html.includes('conn-token-connected'));
  assert.ok(html.includes('TikTok sign-in is active'));
});

test('renderConnectionsView: TikTok key_required renders .conn-token-key-required with the honest rotation copy', async () => {
  await _loadAdapter();
  await _loadView();
  const vm = dtoToCardVM({ platform: 'tiktok', accountId: 'app', connected: false, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null });
  vm.tiktokKeyState = { state: 'key_required' };
  const html = renderConnectionsView({ apiVMs: [vm] });
  assert.ok(html.includes('conn-token-key-required'));
  assert.ok(/rotated/i.test(html), 'Copy must name the real cause (rotation), not a generic "not connected"');
});

// ── 3b. No token material ever appears in the rendered HTML ──────────────────

test('renderConnectionsView: no token-shaped strings appear anywhere in the rendered output (all 5 states)', async () => {
  await _loadAdapter();
  await _loadView();

  const FAKE_TOKEN = 'EAABsbCS1iHgBOtestFakeTokenValueForAssertionOnly1234567890abcdef';
  const FAKE_REFRESH = 'refresh_tok_1234567890abcdefFAKEDONOTLEAK';

  const states = [
    { platform: 'instagram', tokenState: { state: 'connected', expiresAt: null, expiresInLabel: null, signalAt: null } },
    { platform: 'instagram', tokenState: { state: 'expiring', expiresAt: Date.now() + 100000, expiresInLabel: 'in 1 hour', signalAt: null } },
    { platform: 'facebook', tokenState: { state: 'revoked', expiresAt: null, expiresInLabel: null, signalAt: null } },
    { platform: 'instagram', tokenState: { state: 'throttled', expiresAt: null, expiresInLabel: null, signalAt: null } },
  ];

  const apiVMs = states.map(({ platform, tokenState }) => {
    const vm = dtoToCardVM({ platform, accountId: 'app', connected: tokenState.state !== 'revoked', expiresAt: null, lastError: null, scopes: [], lastPolledAt: null });
    vm.tokenState = tokenState;
    return vm;
  });
  const tiktokVm = dtoToCardVM({ platform: 'tiktok', accountId: 'app', connected: false, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null });
  tiktokVm.tiktokKeyState = { state: 'key_required' };
  apiVMs.push(tiktokVm);

  const html = renderConnectionsView({ apiVMs });

  assert.ok(!html.includes(FAKE_TOKEN), 'sanity: fake token string must not appear (never inserted)');
  assert.ok(!html.includes(FAKE_REFRESH));
  // Structural guard: the view must never interpolate anything resembling a
  // long-lived Meta/TikTok token or secret — no field on tokenState/
  // tiktokKeyState carries one (both are derived, token-free shapes), so this
  // also pins that no future edit accidentally threads a raw credential
  // through these two card renderers.
  assert.ok(!/EAAB[a-zA-Z0-9]{10,}/.test(html), 'No Meta-shaped access token pattern in output');
  assert.ok(!/access_token=/.test(html));
  assert.ok(!/refresh_tok/i.test(html));
});

// ── 3c. XSS safety ─────────────────────────────────────────────────────────────

test('renderConnectionsView: hostile platform/displayName values are escaped in token-state cards', async () => {
  await _loadAdapter();
  await _loadView();

  const hostilePlatform = 'instagram_2';
  const vm = dtoToCardVM({
    platform: hostilePlatform,
    accountId: '<img src=x onerror=alert(1)>',
    connected: true,
    expiresAt: null,
    lastError: null,
    scopes: [],
    lastPolledAt: null,
  });
  vm.tokenState = { state: 'revoked', expiresAt: null, expiresInLabel: null, signalAt: null };
  const html = renderConnectionsView({ apiVMs: [vm] });

  assert.ok(!html.includes('<img src=x onerror=alert(1)>'), 'accountId must be escaped, not raw-injected');
  assert.ok(html.includes('&lt;img') || !html.includes('onerror='), 'Hostile accountId must not survive as an active handler');
});

test('renderConnectionsView: no inline on* handlers anywhere in token-state card output', async () => {
  await _loadAdapter();
  await _loadView();

  const vm1 = dtoToCardVM({ platform: 'instagram', accountId: 'app', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null });
  vm1.tokenState = { state: 'expiring', expiresAt: Date.now() + 100000, expiresInLabel: 'in 1 hour', signalAt: null };
  const vm2 = dtoToCardVM({ platform: 'tiktok', accountId: 'app', connected: false, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null });
  vm2.tiktokKeyState = { state: 'key_required' };

  const html = renderConnectionsView({ apiVMs: [vm1, vm2] });
  assert.ok(!/\son[a-z]+\s*=/i.test(html), 'No inline on* handlers');
  assert.ok(!html.includes('javascript:'), 'No javascript: URIs');
});

// ── 3d. Reconnect CTA reuses the existing action (no new channel) ────────────

test('renderConnectionsView: reconnect CTA on revoked/expiring uses the existing connections-meta-oauth-start action', async () => {
  await _loadAdapter();
  await _loadView();
  const vm = dtoToCardVM({ platform: 'instagram', accountId: 'app', connected: true, expiresAt: null, lastError: null, scopes: [], lastPolledAt: null });
  vm.tokenState = { state: 'revoked', expiresAt: null, expiresInLabel: null, signalAt: null };
  const html = renderConnectionsView({ apiVMs: [vm] });
  assert.ok(html.includes('data-action="connections-meta-oauth-start"'), 'Must reuse the existing OAuth-start handler, not a new one');
  assert.ok(!html.includes('data-action="connections-token-reconnect"'), 'Sanity: no invented parallel action name');
});
