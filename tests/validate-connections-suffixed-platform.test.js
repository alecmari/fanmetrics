'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// CK-1 FIX 2 — Meta App ID/Secret save (and OAuth start) rejected for suffixed
// keys (instagram_2, facebook_2, tiktok_2, ...).
//
// electron/shared/validate.js canonicalized ONLY the exact 'instagram' /
// 'facebook' literals to 'meta' (validateConnectionsClientSave), and
// validateMetaOauthStart required an exact platform ∈ {facebook, instagram}.
// A linked/second account's card sends its own compound platform_key
// (e.g. "instagram_2") — before this fix that always threw "platform must be
// one of: soundcloud, spotify, meta, tiktok" / '"facebook" or "instagram"'
// BEFORE any OAuth/credential flow could start.
//
// Fix: strip a trailing `_\d+` suffix in both validators' canonicalization
// step, mirroring the renderer's existing strip in
// renderer/social/adapters/connections-adapter.js's dtoToCardVM. The
// validators remain closed allowlists — an unknown base (e.g. "youtube_2")
// must still be rejected.
// ─────────────────────────────────────────────────────────────────────────────

const test = require('node:test');
const assert = require('node:assert/strict');

const {
  validateConnectionsClientSave,
  validateMetaOauthStart,
} = require('../electron/shared/validate.js');

// ── validateConnectionsClientSave: suffixed Meta sub-platforms ──────────────

test('FIX 2: validateConnectionsClientSave — instagram_2 canonicalizes to meta (not rejected)', () => {
  const r = validateConnectionsClientSave({
    platform: 'instagram_2', clientId: 'app-id-123', clientSecret: 'app-secret-456',
  });
  assert.equal(r.platform, 'meta', 'instagram_2 must canonicalize to the shared meta namespace');
});

test('FIX 2: validateConnectionsClientSave — facebook_3 canonicalizes to meta', () => {
  const r = validateConnectionsClientSave({
    platform: 'facebook_3', clientId: 'app-id-123', clientSecret: 'app-secret-456',
  });
  assert.equal(r.platform, 'meta');
});

test('FIX 2: validateConnectionsClientSave — tiktok_2 canonicalizes to tiktok', () => {
  const r = validateConnectionsClientSave({
    platform: 'tiktok_2', clientId: 'client-key', clientSecret: 'client-secret',
  });
  assert.equal(r.platform, 'tiktok');
});

test('FIX 2: validateConnectionsClientSave — soundcloud_2 / spotify_2 canonicalize to their base', () => {
  assert.equal(
    validateConnectionsClientSave({ platform: 'soundcloud_2', clientId: 'a', clientSecret: 'b' }).platform,
    'soundcloud',
  );
  assert.equal(
    validateConnectionsClientSave({ platform: 'spotify_10', clientId: 'a', clientSecret: 'b' }).platform,
    'spotify',
  );
});

test('FIX 2: validateConnectionsClientSave — an unknown base with a suffix is STILL rejected (closed allowlist)', () => {
  assert.throws(
    () => validateConnectionsClientSave({ platform: 'youtube_2', clientId: 'a', clientSecret: 'b' }),
    /platform must be one of/,
  );
});

// ── validateMetaOauthStart: suffixed instagram/facebook ──────────────────────

test('FIX 2: validateMetaOauthStart — instagram_2 strips to instagram and is accepted', () => {
  const r = validateMetaOauthStart({ platform: 'instagram_2', accountId: 'acc-123' });
  assert.equal(r.platform, 'instagram',
    'the returned platform must be the stripped base — downstream startFlow() scopes off this exact value');
  assert.equal(r.accountId, 'acc-123');
});

test('FIX 2: validateMetaOauthStart — facebook_2 strips to facebook and is accepted', () => {
  const r = validateMetaOauthStart({ platform: 'facebook_2', accountId: 'acc-456' });
  assert.equal(r.platform, 'facebook');
});

test('FIX 2: validateMetaOauthStart — bare instagram/facebook still accepted unchanged (no regression)', () => {
  assert.equal(validateMetaOauthStart({ platform: 'instagram', accountId: 'a' }).platform, 'instagram');
  assert.equal(validateMetaOauthStart({ platform: 'facebook', accountId: 'a' }).platform, 'facebook');
});

test('FIX 2: validateMetaOauthStart — an unrelated platform with a suffix is still rejected', () => {
  assert.throws(
    () => validateMetaOauthStart({ platform: 'twitter_2', accountId: 'acc-1' }),
    /platform must be "facebook" or "instagram"/,
  );
});

test('FIX 2: validateMetaOauthStart — a bogus non-numeric suffix is not stripped and is rejected', () => {
  // Guards the regex: only a trailing _<digits> counts as a linked-account
  // suffix; "instagram_backup" must not silently pass.
  assert.throws(
    () => validateMetaOauthStart({ platform: 'instagram_backup', accountId: 'acc-1' }),
    /platform must be "facebook" or "instagram"/,
  );
});

// ── End-to-end: the validator's stripped output reaches meta/oauth.js's own
//    platform gate — proving "instagram_2 connect reaches OAuth start" (not
//    just that the validator itself doesn't throw). ────────────────────────

test('FIX 2: an instagram_2 card\'s oauth-start payload — after validation — is accepted by meta/oauth.js startFlow (fails later, for an unrelated reason, not on platform)', async () => {
  const { createMetaOauth } = require('../electron/meta/oauth.js');

  // No client creds configured — startFlow should get past the platform
  // check and fail at 'meta_oauth_no_client' instead, proving the (stripped)
  // platform was accepted.
  const fakeSecretStore = {
    isAvailable: () => true,
    getNamespace: () => ({}),
  };
  const oauth = createMetaOauth({ secretStore: fakeSecretStore });

  const clean = validateMetaOauthStart({ platform: 'instagram_2', accountId: 'acc-123' });
  const result = await oauth.startFlow({ platform: clean.platform, accountId: clean.accountId });

  assert.notEqual(result && result.error, 'meta_oauth_bad_platform',
    'FIX 2: a suffixed card must not be rejected at the platform gate');
  assert.equal(result && result.error, 'meta_oauth_no_client',
    'expected failure reason is the (unrelated) missing client credentials, confirming platform passed');
});
