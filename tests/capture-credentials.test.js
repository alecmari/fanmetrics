'use strict';

// Capture Window (3.6) — credential-helper tests.
// Login URL matchers, autofill script safety (no submit, injection-safe
// embedding), and the secret-store roundtrip under the capture:<platform>
// namespace (fake safeStorage — mirrors tests/secret-store.test.js; skips
// nothing because the fake is always available, but pins the unavailable
// path explicitly the way CI without a keychain would hit it).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const { createSecretStore } = require('../electron/store/secret-store');
const helper = require('../electron/capture/credential-helper');

function makeFakeSafeStorage(opts = {}) {
  const available = opts.available !== false;
  const TAG = 'ENC:';
  return {
    isEncryptionAvailable() { return available; },
    encryptString(s) { return Buffer.from(TAG + s, 'utf8'); },
    decryptString(buf) {
      const s = Buffer.isBuffer(buf) ? buf.toString('utf8') : String(buf);
      if (!s.startsWith(TAG)) throw new Error('bad ciphertext');
      return s.slice(TAG.length);
    },
  };
}

function freshStore(opts) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'capture-creds-'));
  return createSecretStore({ safeStorage: makeFakeSafeStorage(opts), userDataDir: dir });
}

// ── Login URL matchers ────────────────────────────────────────────────────────

test('login matchers: every platform detects its known login URL', () => {
  assert.ok(helper.isLoginUrl('spotify', 'https://accounts.spotify.com/en/login?continue=x'));
  assert.ok(helper.isLoginUrl('apple', 'https://idmsa.apple.com/appleauth/auth/signin'));
  assert.ok(helper.isLoginUrl('amazon', 'https://www.amazon.com/ap/signin?openid.pape=x'));
  assert.ok(helper.isLoginUrl('pandora', 'https://www.pandora.com/account/sign-in'));
  assert.ok(helper.isLoginUrl('groover', 'https://groover.co/en/login/'));
  assert.ok(helper.isLoginUrl('submithub', 'https://www.submithub.com/login'));
  assert.ok(helper.isLoginUrl('dailyplaylists', 'https://dailyplaylists.com/login'));
});

test('login matchers: dashboard URLs are NOT login pages', () => {
  assert.ok(!helper.isLoginUrl('spotify', 'https://artists.spotify.com/c/artist/x/home'));
  assert.ok(!helper.isLoginUrl('amazon', 'https://artists.amazon.com/reports/overview'));
  assert.ok(!helper.isLoginUrl('submithub', 'https://www.submithub.com/submissions'));
  assert.ok(!helper.isLoginUrl('unknown-platform', 'https://anything/login'));
});

// ── Script builders ───────────────────────────────────────────────────────────

test('autofill script: compiles, fills, dispatches events, NEVER submits', () => {
  const script = helper.buildAutofillScript('user@example.com', 'hunter2');
  assert.doesNotThrow(() => new Function(`return ${script}`), 'script compiles');
  assert.ok(script.includes('dispatchEvent'), 'dispatches input events');
  assert.ok(!/\.submit\(/.test(script), 'never submits the form');
  assert.ok(!/\.click\(/.test(script), 'never clicks the button');
  assert.ok(!/requestSubmit/.test(script), 'never requestSubmit');
  assert.ok(!/keydown|keypress|Enter/i.test(script), 'never synthesizes Enter');
});

test('autofill script: credential values are JSON-embedded (injection-safe)', () => {
  const evil = '";document.body.innerHTML="pwned";//';
  const script = helper.buildAutofillScript(evil, 'pass"word\\with\'quotes');
  assert.doesNotThrow(() => new Function(`return ${script}`), 'still compiles with hostile values');
  assert.ok(script.includes(JSON.stringify(evil)), 'value embedded via JSON.stringify');
});

test('snapshot script: compiles and is read-only', () => {
  const script = helper.buildSnapshotScript();
  assert.doesNotThrow(() => new Function(`return ${script}`));
  assert.ok(!/\.value\s*=(?!=)/.test(script), 'snapshot never writes a field (assignment, not comparison)');
  assert.ok(!/\.click\(|\.submit\(/.test(script), 'read-only');
  assert.ok(/hasUser/.test(script), 'reports whether a username/email field is present (enables Autofill on step-1 of a two-step login)');
});

// ── Cross-step accumulation (two-step logins) ─────────────────────────────────

test('mergePendingCreds: accumulates username then password across separate pages', () => {
  // Two-step login: page 1 has the email field only, page 2 has the password.
  let acc = helper.mergePendingCreds(null, { hasForm: false, hasUser: true, username: 'a@b.com', password: '' });
  assert.equal(acc.username, 'a@b.com');
  assert.equal(acc.password, '');
  assert.equal(acc.changed, true);
  // Page 2: password appears, username field is GONE from the DOM — stays sticky.
  acc = helper.mergePendingCreds(acc, { hasForm: true, hasUser: false, username: '', password: 's3cret' });
  assert.deepEqual({ username: acc.username, password: acc.password }, { username: 'a@b.com', password: 's3cret' });
  assert.equal(acc.changed, true, 'password newly seen → changed');
});

test('mergePendingCreds: stable read does not flap changed; new value overwrites (account switch)', () => {
  const prev = { username: 'a@b.com', password: 's3cret' };
  const same = helper.mergePendingCreds(prev, { username: 'a@b.com', password: 's3cret' });
  assert.equal(same.changed, false, 'identical re-read is not a change (debounce can advance)');
  const switched = helper.mergePendingCreds(prev, { username: 'c@d.com', password: 's3cret' });
  assert.equal(switched.username, 'c@d.com');
  assert.equal(switched.changed, true, 'a different non-empty value overwrites');
  const blanked = helper.mergePendingCreds(prev, { username: '', password: '' });
  assert.deepEqual({ u: blanked.username, p: blanked.password }, { u: 'a@b.com', p: 's3cret' }, 'empty snapshot never erases accumulated values');
});

// ── Save-offer gating (no navigation required) ────────────────────────────────

const AVAIL_UNSAVED = { available: true, saved: false };

test('shouldOfferSave: fires once both fields present and stable — no navigate-away needed', () => {
  const pending = { username: 'a@b.com', password: 's3cret' };
  assert.equal(helper.shouldOfferSave({ pending, savedStatus: AVAIL_UNSAVED, dismissed: false, stableTicks: 0 }), false, 'debounced on the tick the field first appears');
  assert.equal(helper.shouldOfferSave({ pending, savedStatus: AVAIL_UNSAVED, dismissed: false, stableTicks: 1 }), true, 'offers once stable for one extra poll');
});

test('shouldOfferSave: suppressed when incomplete, dismissed, already saved, or store unavailable', () => {
  const pending = { username: 'a@b.com', password: 's3cret' };
  assert.equal(helper.shouldOfferSave({ pending: { username: 'a@b.com', password: '' }, savedStatus: AVAIL_UNSAVED, stableTicks: 5 }), false, 'no password yet');
  assert.equal(helper.shouldOfferSave({ pending: { username: '', password: 's3cret' }, savedStatus: AVAIL_UNSAVED, stableTicks: 5 }), false, 'no username yet');
  assert.equal(helper.shouldOfferSave({ pending, savedStatus: AVAIL_UNSAVED, dismissed: true, stableTicks: 5 }), false, 'user dismissed for the session');
  assert.equal(helper.shouldOfferSave({ pending, savedStatus: { available: true, saved: true }, stableTicks: 5 }), false, 'already saved');
  assert.equal(helper.shouldOfferSave({ pending, savedStatus: { available: false, saved: false }, stableTicks: 5 }), false, 'OS secure store unavailable');
  assert.equal(helper.shouldOfferSave({}), false, 'no args → no offer (never throws)');
});

// ── Secret-store roundtrip (capture:<platform> namespace) ─────────────────────

test('creds roundtrip: save → status → getCredentials → clear', async () => {
  const store = freshStore();
  await helper.saveCredentials('spotify', { username: 'a@b.com', password: 's3cret' }, store);

  const status = helper.getCredentialsStatus('spotify', store);
  assert.deepEqual(status, { available: true, saved: true, username: 'a@b.com', unreadable: null });
  assert.ok(!('password' in status), 'status DTO NEVER carries the password');

  const full = helper.getCredentials('spotify', store);
  assert.deepEqual(full, { username: 'a@b.com', password: 's3cret' });

  await helper.clearCredentials('spotify', store);
  assert.deepEqual(helper.getCredentialsStatus('spotify', store), { available: true, saved: false, username: null, unreadable: null });
  assert.equal(helper.getCredentials('spotify', store), null);
});

test('creds: namespaces are per-platform (no cross-talk)', async () => {
  const store = freshStore();
  await helper.saveCredentials('spotify', { username: 'sp@x.com', password: 'p1' }, store);
  await helper.saveCredentials('groover', { username: 'gr@x.com', password: 'p2' }, store);
  assert.equal(helper.getCredentials('spotify', store).username, 'sp@x.com');
  assert.equal(helper.getCredentials('groover', store).username, 'gr@x.com');
  await helper.clearCredentials('spotify', store);
  assert.equal(helper.getCredentials('spotify', store), null);
  assert.equal(helper.getCredentials('groover', store).username, 'gr@x.com', 'other platform untouched');
});

test('creds: per-artist scope keeps independent slots (Elias vs Delia bug)', async () => {
  const store = freshStore();
  const MAX = '11111111-2222-3333-4444-555555555555';
  const DELIA = '5e92973e-6893-41d2-92bf-581659f7343e';

  // Elias saves under his per-artist scope; Delia's scoped slot stays empty —
  // so HER capture window shows the "Remember?" offer instead of Elias's login.
  await helper.saveCredentials('spotify', { username: 'max@x.com', password: 'p1' }, store, MAX);
  assert.deepEqual(
    helper.getCredentialsStatus('spotify', store, DELIA),
    { available: true, saved: false, username: null, unreadable: null },
    'Delia sees NO saved login (not Elias\'s)'
  );

  // Delia saves hers; both coexist without clobbering.
  await helper.saveCredentials('spotify', { username: 'delia@x.com', password: 'p2' }, store, DELIA);
  assert.equal(helper.getCredentials('spotify', store, MAX).username, 'max@x.com');
  assert.equal(helper.getCredentials('spotify', store, DELIA).username, 'delia@x.com');

  // The SHARED slot (no scope) is a third independent slot — legacy saves
  // keep working for shared-scope sessions.
  assert.equal(helper.getCredentials('spotify', store), null);
  await helper.saveCredentials('spotify', { username: 'shared@x.com', password: 'p3' }, store);
  assert.equal(helper.getCredentials('spotify', store).username, 'shared@x.com');
  assert.equal(helper.getCredentials('spotify', store, DELIA).username, 'delia@x.com', 'scoped slot untouched');

  // Forget is scope-local: clearing Delia's leaves Elias's and the shared slot.
  await helper.clearCredentials('spotify', store, DELIA);
  assert.equal(helper.getCredentials('spotify', store, DELIA), null);
  assert.equal(helper.getCredentials('spotify', store, MAX).username, 'max@x.com');
  assert.equal(helper.getCredentials('spotify', store).username, 'shared@x.com');
});

test('secret-store: scoped capture namespace accepted, junk scope rejected', async () => {
  const store = freshStore();
  await store.setEntry('capture:spotify:5e92973e-6893-41d2-92bf-581659f7343e', 'login', { username: 'u', password: 'p' });
  assert.equal(store.getEntry('capture:spotify:5e92973e-6893-41d2-92bf-581659f7343e', 'login').username, 'u');
  await assert.rejects(() => store.setEntry('capture:spotify:', 'login', { a: 1 }), /Unknown secret namespace/);
  await assert.rejects(() => store.setEntry('capture:spotify:UPPER-Case', 'login', { a: 1 }), /Unknown secret namespace/);
  await assert.rejects(() => store.setEntry('capture:spotify:a:b', 'login', { a: 1 }), /Unknown secret namespace/);
});

test('creds: safeStorage unavailable → refuse to persist, graceful status (CI pattern)', async () => {
  const store = freshStore({ available: false });
  await assert.rejects(
    () => helper.saveCredentials('spotify', { username: 'a@b.com', password: 'x' }, store),
    (err) => err && err.code === 'E_SECRETS_UNAVAILABLE',
  );
  const status = helper.getCredentialsStatus('spotify', store);
  assert.deepEqual(status, { available: false, saved: false, username: null, unreadable: null });
});

test('creds: empty username or password is rejected before touching the store', async () => {
  const store = freshStore();
  await assert.rejects(() => helper.saveCredentials('spotify', { username: '', password: 'x' }, store));
  await assert.rejects(() => helper.saveCredentials('spotify', { username: 'a', password: '' }, store));
});

test('secret-store: capture:<platform> namespaces accepted, junk rejected', async () => {
  const store = freshStore();
  await store.setEntry('capture:spotify', 'login', { username: 'u', password: 'p' });
  assert.equal(store.getEntry('capture:spotify', 'login').username, 'u');
  await assert.rejects(() => store.setEntry('capture:', 'login', { a: 1 }), /Unknown secret namespace/);
  await assert.rejects(() => store.setEntry('capture:UPPER', 'login', { a: 1 }), /Unknown secret namespace/);
  await assert.rejects(() => store.setEntry('captureX', 'login', { a: 1 }), /Unknown secret namespace/);
});

test('secret-store: redactSecrets masks the stored capture password', () => {
  const { redactSecrets } = require('../electron/store/secret-store');
  const out = redactSecrets({ 'capture:spotify': { login: { username: 'u@x.com', password: 'hunter2', savedAt: '2026-06-11' } } });
  assert.equal(out['capture:spotify'].login.password, '[redacted]');
  assert.equal(out['capture:spotify'].login.username, 'u@x.com');
  assert.equal(out['capture:spotify'].login.savedAt, '2026-06-11');
});

// ── pickBestSnapshot (new) ────────────────────────────────────────────────────

test('pickBestSnapshot: merges email-frame + password-frame into one snapshot', () => {
  const snaps = [
    { hasForm: false, hasUser: true,  username: 'a@b.com', password: '' },
    { hasForm: true,  hasUser: false, username: '',         password: 's3cret' },
  ];
  const result = helper.pickBestSnapshot(snaps);
  assert.deepEqual(result, { hasForm: true, hasUser: true, username: 'a@b.com', password: 's3cret' });
});

test('pickBestSnapshot: empty array returns null (never throws)', () => {
  assert.equal(helper.pickBestSnapshot([]), null);
  assert.equal(helper.pickBestSnapshot([null]), null);
  assert.equal(helper.pickBestSnapshot(null), null);
  assert.doesNotThrow(() => helper.pickBestSnapshot(undefined));
});

test('pickBestSnapshot: single full snapshot passes through', () => {
  const snap = { hasForm: true, hasUser: true, username: 'a@b.com', password: 'pw' };
  const result = helper.pickBestSnapshot([snap]);
  assert.deepEqual(result, snap);
});

// ── buildSnapshotScript / buildAutofillScript now contain deepQuery / shadowRoot ─

test('buildSnapshotScript contains deepQuery and shadowRoot traversal', () => {
  const script = helper.buildSnapshotScript();
  assert.ok(script.includes('deepQuery'), 'snapshot uses deepQuery');
  assert.ok(script.includes('shadowRoot'), 'snapshot walks shadow roots');
  assert.doesNotThrow(() => new Function(`return ${script}`), 'script still compiles');
  // Remains read-only — deepQuery addition must not introduce writes
  assert.ok(!/\.value\s*=(?!=)/.test(script), 'snapshot never assigns .value');
  assert.ok(!/\.click\(|\.submit\(/.test(script), 'snapshot never clicks or submits');
});

test('buildAutofillScript contains deepQuery and shadowRoot traversal', () => {
  const script = helper.buildAutofillScript('user@example.com', 'hunter2');
  assert.ok(script.includes('deepQuery'), 'autofill uses deepQuery');
  assert.ok(script.includes('shadowRoot'), 'autofill walks shadow roots');
  assert.doesNotThrow(() => new Function(`return ${script}`), 'script still compiles');
  assert.ok(!/\.submit\(/.test(script), 'autofill never submits');
  assert.ok(!/\.click\(/.test(script), 'autofill never clicks');
});

// ── mergePendingCreds two-step accumulation (explicit spec coverage) ──────────

test('mergePendingCreds two-step: feed email-only then password-only snapshot → accumulates both', () => {
  let acc = helper.mergePendingCreds(null, { hasForm: false, hasUser: true, username: 'user@apple.com', password: '' });
  assert.equal(acc.username, 'user@apple.com');
  assert.equal(acc.password, '');
  assert.equal(acc.changed, true);

  acc = helper.mergePendingCreds(acc, { hasForm: true, hasUser: false, username: '', password: 'ApplePass!' });
  assert.equal(acc.username, 'user@apple.com', 'username stays sticky from step 1');
  assert.equal(acc.password, 'ApplePass!', 'password added from step 2');
  assert.equal(acc.changed, true);
});

// ── _isAuthFrameHost (new; imported via test-hook export) ────────────────────

test('_isAuthFrameHost: allowlisted Apple auth hosts match', () => {
  // capture-host.js exports _isAuthFrameHost as a test hook
  const { _isAuthFrameHost } = require('../electron/capture/capture-host');
  assert.equal(_isAuthFrameHost('https://idmsa.apple.com/appleauth/auth/signin'), true);
  assert.equal(_isAuthFrameHost('https://appleid.apple.com/auth/authorize'), true);
  // subdomains
  assert.equal(_isAuthFrameHost('https://sub.idmsa.apple.com/foo'), true);
});

test('_isAuthFrameHost: non-allowlisted hosts return false', () => {
  const { _isAuthFrameHost } = require('../electron/capture/capture-host');
  assert.equal(_isAuthFrameHost('https://accounts.spotify.com/login'), false);
  assert.equal(_isAuthFrameHost('https://evil.com/idmsa.apple.com'), false);
  assert.equal(_isAuthFrameHost('not-a-url'), false);
  assert.equal(_isAuthFrameHost(''), false);
});

// ── isLoginUrl: Apple auth iframe URLs resolve as login pages ─────────────────

test('isLoginUrl: Apple idmsa auth URL is a login page', () => {
  assert.ok(helper.isLoginUrl('apple', 'https://idmsa.apple.com/appleauth/auth/signin'));
  assert.ok(helper.isLoginUrl('apple', 'https://appleid.apple.com/auth/authorize'));
  assert.ok(!helper.isLoginUrl('apple', 'https://music.apple.com/artist'));
});
