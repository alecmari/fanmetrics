'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// WU-B7 — token keep-warm backstop (TRACK-B-OAUTH.md §2.4 M6).
// ─────────────────────────────────────────────────────────────────────────────
// The job walks a fake secret-store; the YouTube/TikTok clients are injected so
// nothing touches the OS keystore or the network. Pins the M6 contract:
//   • one token's refresh THROWING does not stop the others (the walk survives);
//   • transient failure (429/5xx/timeout typed code) is DISTINCT from a
//     revocation (yt_reauth_required / invalid_grant);
//   • the job NEVER logs a token VALUE;
//   • a missing TikTok client (B3 not yet landed) is a graceful skip, not error.

const test = require('node:test');
const assert = require('node:assert/strict');

const refreshJob = require('../electron/connections/refresh-job');

// A fake store exposing only getNamespace, with google.channels + tiktok maps.
function makeStore(google = {}, tiktok = {}) {
  const blob = { google, tiktok };
  return { getNamespace: (ns) => JSON.parse(JSON.stringify(blob[ns] || {})) };
}

// A capturing logger that records every argument passed to it (to assert no
// token value is ever logged).
function capturingLogger() {
  const lines = [];
  const rec = (level) => (...args) => lines.push({ level, args });
  return { info: rec('info'), warn: rec('warn'), error: rec('error'), lines };
}

// All entries due: an expired access token (expiresAt in the past) is always due.
const DUE = { refreshToken: 'rt', accessToken: 'at', expiresAt: 0, lastRefreshedAt: 0 };

// ─────────────────────────────────────────────────────────────────────────────

test('_isDue: expired access token is due; a fresh recently-refreshed one is not', () => {
  const now = 1_000_000_000;
  const skew = 24 * 60 * 60 * 1000;
  assert.equal(refreshJob._isDue({ expiresAt: 0 }, now, skew, 7), true, 'no expiry → due');
  assert.equal(refreshJob._isDue({ expiresAt: now - 1 }, now, skew, 7), true, 'past expiry → due');
  // Far-future expiry + refreshed just now → not due.
  assert.equal(
    refreshJob._isDue({ expiresAt: now + 100 * skew, lastRefreshedAt: now }, now, skew, 7),
    false,
    'fresh + recently refreshed → not due',
  );
  // Far-future expiry but refreshed 8 days ago → due (stale).
  assert.equal(
    refreshJob._isDue({ expiresAt: now + 100 * skew, lastRefreshedAt: now - 8 * 24 * 60 * 60 * 1000 }, now, skew, 7),
    true,
    'not refreshed in >7d → due',
  );
});

test('_classifyOutcome maps refresh/transient/revoked', () => {
  assert.equal(refreshJob._classifyOutcome({ accessToken: 'x' }), 'refreshed');
  assert.equal(refreshJob._classifyOutcome({ ok: true }), 'refreshed');
  assert.equal(refreshJob._classifyOutcome({ error: 'yt_token_temporarily_unavailable' }), 'transient');
  assert.equal(refreshJob._classifyOutcome({ error: 'yt_reauth_required' }), 'revoked');
  assert.equal(refreshJob._classifyOutcome({ error: 'invalid_grant' }), 'revoked');
});

test('walk: one channel throwing does NOT stop the other channels', async () => {
  const store = makeStore({
    channels: {
      UC_ok: { ...DUE },
      UC_throws: { ...DUE },
      UC_ok2: { ...DUE },
    },
  });
  const calls = [];
  const youtubeClient = {
    getAccessToken: async (channelId) => {
      calls.push(channelId);
      if (channelId === 'UC_throws') throw new Error('boom with secret rt-VALUE');
      return { accessToken: 'fresh' };
    },
  };
  const logger = capturingLogger();
  const summary = await refreshJob.runOnce({
    secretStore: store, youtubeClient, tiktokClient: null, logger, now: () => 1_000_000_000,
  });

  assert.equal(calls.length, 3, 'all three channels were visited despite the middle throw');
  assert.equal(summary.refreshed, 2, 'two refreshed');
  assert.equal(summary.errored, 1, 'one errored (the throw)');
  // The throwing channel is recorded as 'threw', the walk continued.
  const threw = summary.records.find((r) => r.key === 'UC_throws');
  assert.equal(threw.outcome, 'threw');
});

test('walk: transient (5xx typed code) is distinct from revocation', async () => {
  const store = makeStore({
    channels: {
      UC_transient: { ...DUE },
      UC_revoked: { ...DUE },
    },
  });
  const youtubeClient = {
    getAccessToken: async (channelId) => {
      if (channelId === 'UC_transient') return { error: 'yt_token_temporarily_unavailable' };
      return { error: 'yt_reauth_required' };
    },
  };
  const logger = capturingLogger();
  const summary = await refreshJob.runOnce({
    secretStore: store, youtubeClient, tiktokClient: null, logger, now: () => 1_000_000_000,
  });

  assert.equal(summary.transient, 1, 'one transient');
  assert.equal(summary.revoked, 1, 'one revoked');
  assert.notEqual(summary.transient, summary.revoked === summary.transient,
    'transient and revoked are counted separately');
  const t = summary.records.find((r) => r.key === 'UC_transient');
  const v = summary.records.find((r) => r.key === 'UC_revoked');
  assert.equal(t.outcome, 'transient');
  assert.equal(v.outcome, 'revoked');
});

test('walk: NEVER logs a token value (even when a refresh throws with a secret in the message)', async () => {
  const store = makeStore({ channels: { UC_secret: { refreshToken: 'SUPER-SECRET-RT', accessToken: 'AT-SECRET', expiresAt: 0 } } });
  const youtubeClient = {
    getAccessToken: async () => { throw new Error('refresh failed for token SUPER-SECRET-RT / AT-SECRET'); },
  };
  const logger = capturingLogger();
  await refreshJob.runOnce({ secretStore: store, youtubeClient, tiktokClient: null, logger, now: () => 1_000_000_000 });

  const serialized = JSON.stringify(logger.lines);
  assert.ok(!serialized.includes('SUPER-SECRET-RT'), 'refresh token value never logged');
  assert.ok(!serialized.includes('AT-SECRET'), 'access token value never logged');
});

test('walk: missing TikTok client is a graceful skip, not an error', async () => {
  // The reserved 'client' sub-object is skipped; only real open_ids are walked.
  const store2 = {
    getNamespace: (ns) => (ns === 'tiktok'
      ? { client: { clientId: 'x' }, openid1: { ...DUE } }
      : {}),
  };
  const logger = capturingLogger();
  const summary = await refreshJob.runOnce({
    secretStore: store2, youtubeClient: { getAccessToken: async () => ({ accessToken: 'x' }) },
    tiktokClient: null, logger, now: () => 1_000_000_000,
  });
  const ttRec = summary.records.find((r) => r.platform === 'tiktok');
  assert.ok(ttRec, 'the tiktok open_id was visited');
  assert.equal(ttRec.outcome, 'skipped_no_client', 'absent client → benign skip');
  assert.equal(summary.errored, 0, 'a skip is NOT counted as an error');
});

test('walk: a TikTok client present is used and counted', async () => {
  const store = {
    getNamespace: (ns) => (ns === 'tiktok' ? { openidA: { ...DUE } } : {}),
  };
  const tiktokClient = { getAccessToken: async () => ({ accessToken: 'tt-fresh' }) };
  const logger = capturingLogger();
  const summary = await refreshJob.runOnce({
    secretStore: store, youtubeClient: { getAccessToken: async () => ({}) },
    tiktokClient, logger, now: () => 1_000_000_000,
  });
  const ttRec = summary.records.find((r) => r.platform === 'tiktok' && r.key === 'openidA');
  assert.equal(ttRec.outcome, 'refreshed');
});

test('runOnceSafe never throws even if the store enumeration is hostile', async () => {
  const hostileStore = { getNamespace: () => { throw new Error('store exploded'); } };
  const logger = capturingLogger();
  const summary = await refreshJob.runOnceSafe({
    secretStore: hostileStore, youtubeClient: {}, tiktokClient: null, logger, now: () => 1,
  });
  // runOnce internally guards each walk, so a throwing getNamespace yields an
  // empty-but-valid summary (no records), and runOnceSafe certainly does not throw.
  assert.ok(summary && typeof summary.walked === 'number');
  assert.equal(summary.walked, 0);
});

test('walk: only DUE tokens are refreshed (a fresh token is skipped entirely)', async () => {
  const now = 1_000_000_000;
  const fresh = { refreshToken: 'rt', accessToken: 'at', expiresAt: now + 100 * 24 * 60 * 60 * 1000, lastRefreshedAt: now };
  const store = makeStore({ channels: { UC_fresh: fresh, UC_due: { ...DUE } } });
  const calls = [];
  const youtubeClient = { getAccessToken: async (id) => { calls.push(id); return { accessToken: 'x' }; } };
  const summary = await refreshJob.runOnce({
    secretStore: store, youtubeClient, tiktokClient: null, logger: capturingLogger(), now: () => now,
  });
  assert.deepEqual(calls, ['UC_due'], 'only the due channel is touched; the fresh one is skipped');
  assert.equal(summary.walked, 1);
});

// ─────────────────────────────────────────────────────────────────────────────
// S2-P8-P2 — outcome classification (COLLECTOR-CONTRACT-v1.md §11, defect (b)).
//
// Two bugs stacked into one lie. `_classifyOutcome` matched `reauth_required`,
// which does NOT match the TikTok client's actual revocation code
// `tt_auth_required` (electron/tiktok/client.js:173/:210/:216/:238/:307/:377),
// so a revoked token fell through to 'error'. The TikTok branch of runOnce then
// rewrote EVERY 'error' to 'skipped_no_client' — so the one outcome that needs
// the user to reconnect was reported as "no client installed, nothing to do".
// ─────────────────────────────────────────────────────────────────────────────

test('_classifyOutcome: tt_auth_required is a revocation (the pattern used to miss it)', () => {
  assert.equal(refreshJob._classifyOutcome({ error: 'tt_auth_required' }), 'revoked');
  // The Google codes keep classifying exactly as before — `auth_required` is a
  // substring of `reauth_required`, so widening the pattern lost nothing.
  assert.equal(refreshJob._classifyOutcome({ error: 'yt_reauth_required' }), 'revoked');
  assert.equal(refreshJob._classifyOutcome({ error: 'invalid_grant' }), 'revoked');
  // A missing client is now decided by an exact sentinel, not by a blanket rewrite.
  assert.equal(refreshJob._classifyOutcome({ error: 'tt_no_client' }), 'skipped_no_client');
  assert.equal(refreshJob._classifyOutcome({ error: 'yt_no_client' }), 'skipped_no_client');
  // Transient stays transient; an unrecognised failure stays an honest error.
  assert.equal(refreshJob._classifyOutcome({ error: 'tt_token_temporarily_unavailable' }), 'transient');
  assert.equal(refreshJob._classifyOutcome({ error: 'tt_api_malformed' }), 'error');
});

// NAMED REGRESSION TEST (contract §11, verbatim): a revoked TikTok token yields
// 'revoked', never 'skipped_no_client'.
test('walk: a REVOKED TikTok token reports revoked — NEVER skipped_no_client', async () => {
  const store = {
    getNamespace: (ns) => (ns === 'tiktok' ? { openidRevoked: { ...DUE } } : {}),
  };
  const tiktokClient = { getAccessToken: async () => ({ error: 'tt_auth_required' }) };
  const summary = await refreshJob.runOnce({
    secretStore: store, youtubeClient: null, tiktokClient,
    logger: capturingLogger(), now: () => 1_000_000_000,
  });
  const rec = summary.records.find((r) => r.platform === 'tiktok' && r.key === 'openidRevoked');
  assert.ok(rec, 'the revoked open_id was walked');
  assert.equal(rec.outcome, 'revoked', 'a revoked TikTok token must report revoked');
  assert.notEqual(rec.outcome, 'skipped_no_client', 'and must never be laundered into a benign skip');
  assert.equal(summary.revoked, 1, 'the summary counts it as a revocation');
});

test('walk: an unclassified TikTok failure stays an error (not relabelled as a skip)', async () => {
  const store = {
    getNamespace: (ns) => (ns === 'tiktok' ? { openidBroken: { ...DUE } } : {}),
  };
  const tiktokClient = { getAccessToken: async () => ({ error: 'tt_api_malformed' }) };
  const summary = await refreshJob.runOnce({
    secretStore: store, youtubeClient: null, tiktokClient,
    logger: capturingLogger(), now: () => 1_000_000_000,
  });
  const rec = summary.records.find((r) => r.key === 'openidBroken');
  assert.equal(rec.outcome, 'error', 'an unrecognised provider failure is an error');
  assert.equal(summary.errored, 1, 'and it is counted as one');
});

test('walk: a THROWING TikTok refresh is still "threw", not a skip', async () => {
  const store = {
    getNamespace: (ns) => (ns === 'tiktok' ? { openidThrows: { ...DUE } } : {}),
  };
  const tiktokClient = { getAccessToken: async () => { throw new Error('socket hang up'); } };
  const summary = await refreshJob.runOnce({
    secretStore: store, youtubeClient: null, tiktokClient,
    logger: capturingLogger(), now: () => 1_000_000_000,
  });
  const rec = summary.records.find((r) => r.key === 'openidThrows');
  assert.equal(rec.outcome, 'threw');
  assert.equal(summary.errored, 1);
});
