'use strict';

// THE DESKTOP CLOUD-SESSION AUTHORITY (breakdown v1.3 §2.4).
//
// One place owns the Supabase auth session on the desktop: the memoized client,
// the rehydration of a stored session onto it, and — the part that actually
// broke — the write-back of ROTATED refresh tokens.
//
// The defect this module exists to close. Supabase rotates the refresh token
// every time it refreshes an access token. `setSession` rotates at response
// time, and that rotation was already persisted; but the client also refreshes
// in the BACKGROUND (`autoRefreshToken: true`), and nothing observed those
// rotations. The next restore then replayed the OLD refresh token, GoTrue's
// reuse detection revoked the whole session family, and a signed-in desktop
// silently became a signed-out one (this is what expired the owner's production
// session on 2026-07-05). So this module subscribes to the client's own auth
// state and persists BOTH tokens the moment a TOKEN_REFRESHED arrives.
//
// Two properties the write path must have, because two writers now exist (the
// response-time path and the background subscriber) and they can be in flight
// at the same time:
//
//   SERIALIZED   every write goes through one promise chain, so two writes can
//                never interleave and leave the entry holding an access token
//                from one rotation and a refresh token from another. Both
//                tokens are always written in ONE `setEntry`, never separately.
//   STALE-SAFE   a write is stamped with the sequence number of the moment its
//                BASE was read, not the moment it lands. A write whose base is
//                older than one already applied is REJECTED rather than
//                allowed to reinstate a superseded refresh token — which is
//                the same reuse-detection kill, arrived at from the other side.
//
// A third property, because the entry can change IDENTITY under the queue and
// not merely value (S2-P4 round-2 review F1):
//
//   GENERATIONAL every write also carries the GENERATION of the session it was
//                observed against. Sign-out and sign-in each END the current
//                session, so a write admitted for the session that was live
//                when it was observed is refused if a different session is live
//                by the time it reaches the head of the chain. A generation is
//                claimed when an operation BEGINS, not when it persists — see
//                `beginSignIn` (S2-P4-F1, round-3 residual R3-1).
//
// And a fourth, because serializing the writes made the sign-out safe and made
// it HOSTAGE (S2-P4-F1, round-3 residual R3-3):
//
//   BOUNDED      `clear()` waits a bounded time for the chain and then deletes
//                anyway. A store write that never settles may not keep a live
//                refresh token on disk for the rest of the process's life.
//
// Dependencies are the secret store and a relay-config description. Nothing
// here touches IPC, and nothing it returns carries a token: `describe()` is the
// only session read on the surface and it is redacted by construction.

const AUTH_NAMESPACE = 'team';
const AUTH_ENTRY = 'authSession';

// The one auth event that means "the tokens on the wire are no longer the
// tokens in the store". Narrow on purpose: a broader set would persist on
// events that carry the same tokens and make the stale check do the work of
// the filter.
const ROTATION_EVENT = 'TOKEN_REFRESHED';

// How long a sign-out will wait for the serialized chain before it deletes the
// credential anyway (S2-P4-F1, round-3 residual R3-3). It is a HOSTAGE bound,
// not a latency budget: the ordinary path settles in microseconds and never
// reaches it, and the only thing on the other side of it is a store call that
// may never return at all.
const DEFAULT_CLEAR_TIMEOUT_MS = 2000;

const TIMED_OUT = Symbol('clear-timeout');

function createCloudSession({
  secretStore = null,
  describeConfig = null,
  createClientImpl = null,
  clearTimeoutMs = DEFAULT_CLEAR_TIMEOUT_MS,
} = {}) {
  let _cachedSupabase = null;
  let _subscription = null;
  let _observing = false;
  let _disposed = false;

  // The serialized write path. `_observed` stamps a rotation when its BASE is
  // read; `_applied` is the highest stamp that has been admitted for writing.
  let _writeChain = Promise.resolve();
  let _observed = 0;
  let _applied = 0;

  // ── SESSION GENERATIONS (S2-P4 round-2 review F1) ─────────────────────────
  //
  // Serializing the writes orders them; it does not say WHICH SESSION each one
  // belongs to, and the auth entry changes identity — not merely value —
  // whenever the user signs out or signs in. Two interleavings the sequence
  // guard alone cannot see, both observed against the real controller:
  //
  //   (a) a sign-in whose store write is blocked completes AFTER a sign-out and
  //       puts the session back. The desktop said signed out and is signed in.
  //   (b) a background rotation of the OLD session, blocked mid-write, lands
  //       after a NEW user has signed in and overwrites that user's entry with
  //       the old user's identity carrying a rotated token.
  //
  // Both are the same defect: a write that was correct for the session it
  // observed is a corruption when it lands on a different one. So `clear()` and
  // `adopt()` each END the current session and open a new GENERATION, every
  // rotation and adoption records the generation it was observed against, and a
  // queued write whose generation is no longer current is refused at the head of
  // the chain instead of being applied to a session it never belonged to.
  //
  // `clear()` itself is never refused. A delete is destructive and safe in any
  // generation, and refusing one is the single outcome that could leave a live
  // refresh token on disk after the user pressed sign out.
  let _generation = 0;

  function _observe() {
    _observed += 1;
    return _observed;
  }

  // End the current session and open the next one. Called SYNCHRONOUSLY by the
  // operation that ends it, so anything already queued is bound to the session
  // it actually observed rather than to whichever one happens to be live when it
  // reaches the front.
  function _newGeneration() {
    _generation += 1;
    return _generation;
  }

  function _enqueue(run) {
    const next = _writeChain.then(run, run);
    _writeChain = next.then(() => undefined, () => undefined);
    return next;
  }

  // A corrupted or unreadable entry is NOT an error the caller has to handle —
  // it means there is no session, which is re-auth, not a crash.
  function _readStored() {
    if (!secretStore || typeof secretStore.getEntry !== 'function') return null;
    try {
      const raw = secretStore.getEntry(AUTH_NAMESPACE, AUTH_ENTRY);
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
      return raw;
    } catch (_) {
      return null;
    }
  }

  // The delete, as one never-throwing step. Used both on the chain and — when a
  // wedged write has held the chain past the bound — beside it.
  function _deleteStored() {
    if (!secretStore || typeof secretStore.deleteEntry !== 'function') return Promise.resolve(false);
    return Promise.resolve()
      .then(() => secretStore.deleteEntry(AUTH_NAMESPACE, AUTH_ENTRY))
      .then(() => true, () => false);
  }

  // The rotated pair, or null when nothing actually changed.
  function _rotationOf(session, base) {
    if (!session || !session.access_token || !session.refresh_token) return null;
    if (base && session.access_token === base.access_token
        && session.refresh_token === base.refresh_token) return null;
    return { access_token: session.access_token, refresh_token: session.refresh_token };
  }

  // Persist BOTH tokens atomically, serialized, rejecting a stale base and a
  // superseded session.
  function _persistRotation(seq, gen, rotated) {
    return _enqueue(async () => {
      if (_disposed) return { applied: false, reason: 'disposed' };
      // The session this rotation belongs to has ended — a sign-out or a
      // different user's sign-in happened while this write was queued. A
      // rotation UPDATES the session it was observed on; it may never be
      // applied to the one that replaced it.
      if (gen !== _generation) return { applied: false, reason: 'superseded' };
      if (seq <= _applied) return { applied: false, reason: 'stale' };
      if (!secretStore || typeof secretStore.setEntry !== 'function') {
        return { applied: false, reason: 'unavailable' };
      }
      // Admission decides the outcome, so a later write that is already queued
      // behind this one cannot be overtaken by a re-read.
      _applied = seq;
      const base = _readStored();
      // A rotation UPDATES a session; it never CREATES one. Ordering alone
      // handles a rotation that was already in flight when the user signed out
      // (`clear` is queued behind it and deletes what it wrote), but a rotation
      // observed AFTER the clear carries a newer stamp and would otherwise be
      // admitted — writing a fresh entry and signing the desktop back in with a
      // token nobody asked to keep. There is no session to rotate, so there is
      // nothing to write.
      if (!base) return { applied: false, reason: 'cleared' };
      try {
        await secretStore.setEntry(AUTH_NAMESPACE, AUTH_ENTRY, {
          ...base,
          access_token: rotated.access_token,
          refresh_token: rotated.refresh_token,
        });
      } catch (_) {
        // Persistence is best-effort: the in-memory session is still live and
        // the next rotation will try again.
        return { applied: false, reason: 'write-failed' };
      }
      return { applied: true };
    });
  }

  // Subscription wiring. Never throws: a client without an auth-state surface
  // (a test double, an older client) must still be usable, it simply has no
  // background-rotation cover.
  function _attachRotationListener(sb) {
    if (_observing || _disposed) return null;
    if (!sb || !sb.auth || typeof sb.auth.onAuthStateChange !== 'function') return null;
    _observing = true;
    try {
      const res = sb.auth.onAuthStateChange((event, session) => {
        if (_disposed || event !== ROTATION_EVENT) return;
        // Stamp BEFORE reading, so this write is ordered by when it observed
        // the store, not by when it happens to reach the front of the chain.
        const seq = _observe();
        const gen = _generation;
        const rotated = _rotationOf(session, _readStored());
        if (!rotated) return;
        void _persistRotation(seq, gen, rotated);
      });
      _subscription = (res && res.data && res.data.subscription) || null;
      return _subscription;
    } catch (_) {
      _observing = false;
      return null;
    }
  }

  // The memoized client. `persistSession: false` because the secret store is
  // the only session store on the desktop — letting supabase-js keep its own
  // copy would create a second, unsynchronized writer of the same tokens.
  function getClient() {
    if (_disposed) return null;
    if (_cachedSupabase) return _cachedSupabase;
    const cfg = typeof describeConfig === 'function' ? describeConfig() : null;
    if (!cfg || !cfg.ok) return null;
    _cachedSupabase = _mintClient(cfg);
    if (!_cachedSupabase) return null;
    _attachRotationListener(_cachedSupabase);
    return _cachedSupabase;
  }

  function _mintClient(cfg) {
    try {
      const { createClient } = require('@supabase/supabase-js');
      const factory = typeof createClientImpl === 'function' ? createClientImpl : createClient;
      const sb = factory(cfg.url, cfg.anonKey, {
        auth: { persistSession: false, autoRefreshToken: true },
      });
      return sb;
    } catch (_) {
      return null;
    }
  }

  // Best-effort rehydration of a stored session onto a client. Documented
  // NEVER-THROWS: an expired or invalid session means the user signs in again,
  // which is not an error any caller can act on.
  async function restore(sb) {
    if (_disposed) return false;
    if (!sb || !sb.auth || typeof sb.auth.setSession !== 'function') return false;
    const stored = _readStored();
    if (!stored || !stored.access_token || !stored.refresh_token) return false;
    // The base is read here, so the stamp belongs here — a rotation the
    // subscriber observes while `setSession` is in flight is NEWER than this
    // one and must win.
    const seq = _observe();
    const gen = _generation;
    _attachRotationListener(sb);
    try {
      const res = await sb.auth.setSession({
        access_token: stored.access_token,
        refresh_token: stored.refresh_token,
      });
      const rotated = _rotationOf(res && res.data && res.data.session, stored);
      if (rotated) await _persistRotation(seq, gen, rotated);
      return true;
    } catch (_) {
      return false;
    }
  }

  // Sign-in. THE ONLY WAY the auth entry is CREATED (S2-P4 round-2 review F1).
  // A caller that writes the entry itself is writing outside the chain that owns
  // it, and both directions of that boundary were reproducible against the real
  // controller: a blocked sign-in write resurrected a session the user had just
  // signed out of, and a blocked rotation of the previous session overwrote the
  // one the user had just signed in to.
  //
  // Adopting opens a NEW generation: every rotation observed on the session this
  // one replaces is refused from here on, and this write is itself refused if a
  // later sign-out or sign-in has already ended the session it establishes.
  //
  // Never validates the record beyond "is it a plain object" — the controller
  // owns what a session record contains, and this module owns when it lands.
  //
  // ── THE INITIATION WINDOW (S2-P4-F1, round-3 residual R3-1) ───────────────
  //
  // Minting the generation HERE covers a sign-in from the moment it persists.
  // It does not cover the moment it BEGAN, and a sign-in begins one network
  // round-trip earlier: `signInWithPassword` is in flight, the user signs out,
  // the sign-out completes with nothing queued to order it against, the RPC then
  // answers, and this function opens a BRAND NEW generation that nothing can
  // refuse — writing a live refresh token back to a desktop that reported itself
  // signed out. The generation guard was correct and simply started too late.
  //
  // So an operation that will establish a session only later claims the
  // generation it began in, up front, through `beginSignIn()`. If anything ends
  // that generation before the record arrives — a sign-out, an unpair, another
  // sign-in — the adoption is refused. Ambiguity resolves to signed-out; there
  // is no path on which it resolves to a resurrected session.
  //
  // `adopt(entry)` is the immediate form: it begins and completes in one step,
  // so its initiation generation is the live one by definition.
  function beginSignIn() {
    const origin = _generation;
    let spent = false;
    return {
      adopt(entry) {
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
          return Promise.resolve({ applied: false, reason: 'invalid' });
        }
        if (spent) return Promise.resolve({ applied: false, reason: 'spent' });
        spent = true;
        // The session this sign-in began in has already ended.
        if (origin !== _generation) {
          return Promise.resolve({ applied: false, reason: 'superseded' });
        }
        return _adoptNow(entry);
      },
    };
  }

  function adopt(entry) {
    return beginSignIn().adopt(entry);
  }

  function _adoptNow(entry) {
    const record = { ...entry };
    const gen = _newGeneration();
    const seq = _observe();
    return _enqueue(async () => {
      if (_disposed) return { applied: false, reason: 'disposed' };
      if (gen !== _generation) return { applied: false, reason: 'superseded' };
      if (!secretStore || typeof secretStore.setEntry !== 'function') {
        return { applied: false, reason: 'unavailable' };
      }
      // Claim the stamp too, so a rotation observed against the PREVIOUS session
      // is stale as well as superseded — either guard alone refuses it.
      if (seq > _applied) _applied = seq;
      // A store failure is NOT swallowed here: the caller asked to sign in and
      // has to learn that the session did not persist. This is the one write on
      // the chain whose failure is the caller's business.
      await secretStore.setEntry(AUTH_NAMESPACE, AUTH_ENTRY, record);
      return { applied: true };
    });
  }

  // Sign-out. THE ONLY WAY the auth entry is cleared — a caller that deletes it
  // itself is writing outside this chain, which is how an in-flight rotation
  // used to land after a sign-out and resurrect the session (S2-P4 round-1
  // review F3). The stamp is claimed first, the delete is queued behind
  // whatever write is already running, and a rotation observed after this one
  // finds no session to rotate (see `_persistRotation`).
  //
  // Clearing also ends the generation, so a rotation or an adoption observed
  // against the session being signed out of is refused rather than merely
  // reordered — the sign-out wins even when the queued write reaches the store
  // after it.
  //
  // ── AND IT IS BOUNDED (S2-P4-F1, round-3 residual R3-3) ───────────────────
  //
  // Queueing the delete behind the chain is what makes it ordered, and it is
  // also what made it HOSTAGE: a `secretStore.setEntry()` that never settles —
  // an OS keychain prompt nobody answers, a wedged credential daemon — held the
  // head of the chain, and sign-out and unpair could then never clear the
  // persisted credential again for the life of the process. The user pressed
  // sign out and a live refresh token stayed on disk indefinitely, which is the
  // exact outcome the serialization was introduced to prevent.
  //
  // A delete is destructive and safe in ANY generation, so `clear()` is the one
  // operation permitted to leave the chain. It waits the bound for its turn and
  // then deletes BESIDE the chain — without leaving it. The queued delete stays
  // exactly where it was, which is what makes stepping over safe: the write that
  // wedged the chain is still followed by that delete if it ever lands, and a
  // write queued behind is generation-refused at admission. The bypass adds a
  // delete; it never removes the ordered one.
  function clear() {
    // The generation ENDS here and nothing downstream needs its number: a delete
    // is safe in every generation, so `clear()` never re-checks the one it opened.
    // Ending it is the whole effect — an in-flight `beginSignIn()` and any write
    // observed against the outgoing session are refused from this line onward.
    _newGeneration();
    const seq = _observe();
    // Claimed at INITIATION rather than at the head of the chain, so a write
    // observed against the session being signed out of is stale from this moment
    // on even if the chain never reaches this delete.
    if (seq > _applied) _applied = seq;
    const queued = _enqueue(() => _deleteStored());
    const bound = Number(clearTimeoutMs);
    if (!Number.isFinite(bound) || bound < 0) return queued;
    return _clearWithin(queued, bound);
  }

  async function _clearWithin(queued, ms) {
    let timer = null;
    const expiry = new Promise((resolve) => {
      timer = setTimeout(() => resolve(TIMED_OUT), ms);
      if (timer && typeof timer.unref === 'function') timer.unref();
    });
    const first = await Promise.race([queued.then((ok) => ok, () => false), expiry]);
    if (timer) clearTimeout(timer);
    if (first !== TIMED_OUT) return first;
    // The chain did not reach the delete in time. Delete beside it. The queued
    // delete is still queued and still runs if the chain ever unwedges, so a
    // write that was inside the store call when this ran is followed by it.
    return _deleteStored();
  }

  // Teardown: the subscriber holds the client alive and would keep writing
  // after the controller is gone.
  function dispose() {
    _disposed = true;
    _observing = false;
    const sub = _subscription;
    _subscription = null;
    _cachedSupabase = null;
    if (sub && typeof sub.unsubscribe === 'function') {
      try { sub.unsubscribe(); } catch (_) { /* teardown is best-effort */ }
    }
    return true;
  }

  // The ONLY session read on the surface, and it is redacted by construction:
  // no access token, no refresh token, nothing that could be forwarded over IPC
  // and become a credential in the renderer.
  function describe() {
    const stored = _readStored();
    return {
      hasSession: !!(stored && stored.access_token && stored.refresh_token),
      email: (stored && stored.email) || null,
      userId: (stored && stored.userId) || null,
      signedInAt: (stored && stored.signedInAt) || null,
      observing: _observing,
      disposed: _disposed,
    };
  }

  // Settles when every queued write has run. Exists so callers and tests can
  // observe the serialized path rather than sleep on it.
  function flush() {
    return _writeChain;
  }

  return { getClient, restore, beginSignIn, adopt, clear, dispose, describe, flush };
}

module.exports = { createCloudSession };
