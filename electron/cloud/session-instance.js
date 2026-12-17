'use strict';

// THE ONE MAIN-PROCESS CLOUD SESSION (U1 / R7).
//
// `electron/cloud/cloud-session.js` documents at length why the desktop may
// have exactly ONE authority over `('team','authSession')`: supabase-js rotates
// the refresh token on every refresh, and a second instance that also holds the
// client is a second, unsynchronized writer of the same tokens. Reusing an old
// refresh token trips GoTrue's reuse detection and revokes the whole session
// family — which is what silently signed the owner's desktop out on 2026-07-05.
//
// The invariant used to be maintained by ACCIDENT: exactly one caller
// (`electron/team/controller.js`) constructed one, and `_syncTokenSupplier` in
// `electron/ipc-handlers.js` carried a comment explaining that it deliberately
// did NOT stand up a second one — and therefore refreshed nothing, so an expired
// access token surfaced as HTTP 401 in every sync run until something else
// happened to open Team & Devices and run the controller's own restore.
//
// This module makes the invariant STRUCTURAL instead of documentary. There is
// one place that mints the instance, both consumers take it from here, and the
// sync token supplier can finally read a LIVE token because it is holding the
// same client the controller signs in on.
//
// ── KEYED BY SECRET STORE, NOT BY PROCESS ────────────────────────────────────
//
// A bare module-level singleton would be wrong in one specific and important
// way: the identity of a cloud session is the identity of the store it writes.
// The app has exactly one secret store, so it gets exactly one cloud session —
// that is the whole R7 guarantee. A test that builds a controller over its own
// fake store must NOT be handed the previous test's session bound to a
// different store, and a process-wide singleton would do exactly that (silently,
// and only sometimes). Keying on the store makes "one session per store" the
// rule, which is both the production guarantee and the test isolation.
//
// The map is WEAK: a store that goes out of scope takes its session with it and
// nothing here keeps a disposed instance alive.

const { createCloudSession } = require('./cloud-session');

const _byStore = new WeakMap();

// Used only when no secret store is supplied at all — a caller that wants "the
// app's session" without holding a handle. Kept separate from the WeakMap so a
// null key never has to be representable.
let _default = null;

function _describeConfigDefault() {
  try {
    return require('../team/relay-config').describeRelayConfig();
  } catch (_) {
    return null;
  }
}

/**
 * The shared cloud session for a given secret store.
 *
 * FIRST CALLER WINS, and that is the point: whichever consumer asks first mints
 * the instance, and every later consumer — the team controller, the sync token
 * supplier, the identity orchestrator — receives that same instance rather than
 * a second authority over the same tokens. `describeConfig` from a later call is
 * ignored on purpose; two consumers disagreeing about the config would be two
 * clients again, arrived at by a different route.
 *
 * @param {object} [deps]
 * @param {object} [deps.secretStore]     the store this session owns the auth entry in
 * @param {Function} [deps.describeConfig] () → relay config description
 * @returns {object} the cloud-session instance
 */
function getSharedCloudSession(deps = {}) {
  const secretStore = deps && deps.secretStore ? deps.secretStore : null;
  const describeConfig = (deps && typeof deps.describeConfig === 'function')
    ? deps.describeConfig
    : _describeConfigDefault;

  if (!secretStore) {
    if (!_default) _default = createCloudSession({ secretStore: null, describeConfig });
    return _default;
  }

  const existing = _byStore.get(secretStore);
  if (existing) return existing;

  const instance = createCloudSession({ secretStore, describeConfig });
  _byStore.set(secretStore, instance);
  return instance;
}

/**
 * Has a session already been minted for this store? Exists so the R7 regression
 * test can assert "the controller and the token supplier share one instance"
 * without minting a third one to ask the question with.
 *
 * @param {object} secretStore
 * @returns {boolean}
 */
function hasSharedCloudSession(secretStore) {
  if (!secretStore) return !!_default;
  return _byStore.has(secretStore);
}

// Test seam. The WeakMap cannot be enumerated, so a test that wants a clean slate
// for the NO-STORE default clears it here; per-store entries are already isolated
// by their key.
function _resetDefaultSharedCloudSessionForTests() {
  _default = null;
  _restored = new WeakMap();
}

// ── THE ACCESS-TOKEN SUPPLIER (R7) ───────────────────────────────────────────
//
// `electron/v2/sync/live-callers.js:53-88` documents the INTENDED production
// supplier — `cloudSession.getClient()` → `sb.auth.getSession()` →
// `data.session.access_token`, with `restore(sb)` run once per app start — and
// records that it was not the one wired. This is that supplier, defined ONCE so
// the sync engine and the identity orchestrator cannot drift into two answers
// about which token is current.
//
// WHY IT REFRESHES NOW, WHEN THE OLD ONE DELIBERATELY DID NOT. The old supplier
// read the persisted access token verbatim because refreshing would have meant
// standing up a SECOND cloud session, and a second writer of the rotated refresh
// token is what revoked the owner's session family once already. That reasoning
// was exactly right and it is why the fix is a shared instance rather than a
// second one: this supplier refreshes through the SAME client the controller
// signed in on, so every rotation still lands on the one serialized write chain
// that owns the entry.
//
// RESTORE RUNS AT MOST ONCE PER SESSION INSTANCE. `restore` is documented
// never-throws and re-persists any rotation it observes; running it per call
// would re-`setSession` on every sync cycle for no benefit. The promise is
// memoized, so concurrent first calls share one restore rather than racing two.
//
// THE STORED TOKEN IS THE FALLBACK, NOT THE SOURCE. When no client can be minted
// (config refused, supabase-js unavailable) the supplier still forwards the
// persisted access token, so a run that would have worked before this change
// still works — an expired one surfaces as a typed HTTP 401 in the run summary,
// exactly as it did. What it never does is return an empty string: the driver
// treats a supplier throw as `E_LIVE_TOKEN_UNAVAILABLE` / `E_SYNC_NO_SESSION`,
// which is a legible skip, while an empty bearer would be an opaque 401.
//
// ── NO STORED SESSION, NO CLIENT (FU-SY-6 / GW-2) ────────────────────────────
//
// `getClient()` MINTS a supabase-js client the moment it is called, and it was
// called unconditionally — so a fresh install that has never signed in still
// constructed one on every sync cycle, purely to ask it a question whose answer
// was already determined. The desktop keeps `persistSession: false`, so a freshly
// minted client carries a session only after `restore()` replays the STORED one;
// with nothing stored there is no live token to find and the stored fallback is
// empty too. The whole live branch is therefore dead work on a signed-out device
// — and, worse, an observable construction on a device that has consented to
// nothing.
//
// `describe()` is the redacted, pure read of the secret store — no client, no
// wire — so asking it first defers construction until a usable session is
// confirmed, and changes nothing for a device that has one. A session double
// without `describe` keeps the old unconditional behaviour, and a `describe`
// that throws is treated as "cannot tell", which also keeps it: this gate may
// only ever skip work that provably had nothing to do.
function _hasStoredSession(cloudSession) {
  if (!cloudSession || typeof cloudSession.describe !== 'function') return true;
  try {
    const described = cloudSession.describe();
    return !!(described && described.hasSession);
  } catch (_) {
    return true;
  }
}

let _restored = new WeakMap();

function _restoreOnce(cloudSession, sb) {
  if (_restored.has(cloudSession)) return _restored.get(cloudSession);
  const promise = Promise.resolve()
    .then(() => (typeof cloudSession.restore === 'function' ? cloudSession.restore(sb) : false))
    .catch(() => false);
  _restored.set(cloudSession, promise);
  return promise;
}

/**
 * Build the `getAccessToken` supplier the sync driver and the identity
 * orchestrator both use.
 *
 * @param {object} cloudSession  the shared instance
 * @param {object} [opts]
 * @param {object} [opts.secretStore] read-only fallback source for the stored token
 * @returns {Function} async () => access token (throws when there is none)
 */
function makeAccessTokenSupplier(cloudSession, { secretStore = null } = {}) {
  return async function getAccessToken() {
    let live = '';
    try {
      const sb = (_hasStoredSession(cloudSession) && cloudSession && typeof cloudSession.getClient === 'function')
        ? cloudSession.getClient()
        : null;
      if (sb && sb.auth && typeof sb.auth.getSession === 'function') {
        await _restoreOnce(cloudSession, sb);
        const res = await sb.auth.getSession();
        const session = res && res.data && res.data.session;
        if (session && typeof session.access_token === 'string') live = session.access_token;
      }
    } catch (_) {
      // A client that cannot answer is not an error the caller can act on; the
      // stored token below is the honest fallback.
      live = '';
    }
    if (live) return live;

    let stored = '';
    try {
      const entry = (secretStore && typeof secretStore.getEntry === 'function')
        ? secretStore.getEntry('team', 'authSession')
        : null;
      if (entry && typeof entry.access_token === 'string') stored = entry.access_token;
    } catch (_) {
      stored = '';
    }
    if (stored) return stored;

    throw new Error('no stored cloud session; sign in under Settings → Account');
  };
}

module.exports = {
  getSharedCloudSession,
  hasSharedCloudSession,
  makeAccessTokenSupplier,
  _resetDefaultSharedCloudSessionForTests,
};
