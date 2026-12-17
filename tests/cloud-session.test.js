'use strict';

// The desktop cloud-session authority (breakdown v1.3 §2.4).
//
// The defect under test is a real one, not a hypothetical: Supabase rotates the
// refresh token on every refresh, the client refreshes in the BACKGROUND, and
// nothing used to observe those rotations. The stored refresh token went stale,
// the next restore replayed it, GoTrue's reuse detection revoked the session
// family, and a signed-in desktop became a signed-out one with no error
// anywhere. Everything below is offline: no relay is contacted, no credential is
// read, and the Supabase client is a double.

const test = require('node:test');
const assert = require('node:assert/strict');

const { createCloudSession } = require('../electron/cloud/cloud-session');

const CONFIG = Object.freeze({ ok: true, url: 'https://relay.invalid', anonKey: 'anon-key' });

const tick = () => new Promise((resolve) => setImmediate(resolve));

// A Supabase double. `_emit` plays the role of the client's own background
// refresh, which is the only way the rotation this module exists to catch ever
// becomes visible.
function fakeClient({ setSession = null, authState = true } = {}) {
  const listeners = [];
  const calls = { setSession: [], signOut: 0 };
  const client = {
    _calls: calls,
    _listenerCount: () => listeners.length,
    _emit: (event, session) => { for (const fn of listeners.slice()) fn(event, session); },
    auth: {
      setSession: async (tokens) => {
        calls.setSession.push(tokens);
        if (typeof setSession === 'function') return setSession(tokens);
        return { data: { session: null }, error: null };
      },
    },
  };
  if (authState) {
    client.auth.onAuthStateChange = (fn) => {
      listeners.push(fn);
      return {
        data: {
          subscription: {
            unsubscribe: () => {
              const i = listeners.indexOf(fn);
              if (i >= 0) listeners.splice(i, 1);
            },
          },
        },
      };
    };
  }
  return client;
}

function fakeStore(initial = null, { onSet = null, getEntry = null } = {}) {
  let current = initial;
  const writes = [];
  return {
    _writes: writes,
    _current: () => current,
    isAvailable: () => true,
    getEntry: getEntry || ((ns, k) => ((ns === 'team' && k === 'authSession') ? current : null)),
    setEntry: async (ns, k, value) => {
      if (typeof onSet === 'function') await onSet(value);
      writes.push(value);
      current = value;
    },
    deleteEntry: async () => { writes.push(null); current = null; },
  };
}

function session(extra = {}) {
  return {
    access_token: 'at-OLD', refresh_token: 'rt-OLD',
    userId: 'user-1', email: 'owner@example.invalid', signedInAt: '2026-07-01T00:00:00.000Z',
    ...extra,
  };
}

function make({ store, client, createClientImpl = null }) {
  return createCloudSession({
    secretStore: store,
    describeConfig: () => CONFIG,
    createClientImpl: createClientImpl || (() => client),
  });
}

test('the client is memoized and built with persistSession disabled', () => {
  const client = fakeClient();
  const seen = [];
  const cs = make({
    store: fakeStore(session()),
    client,
    createClientImpl: (url, key, opts) => { seen.push({ url, key, opts }); return client; },
  });

  assert.equal(cs.getClient(), client);
  assert.equal(cs.getClient(), client, 'the same client is returned, not a second one');
  assert.equal(seen.length, 1, 'the factory runs once — the client is memoized');
  assert.equal(seen[0].url, CONFIG.url);
  assert.equal(seen[0].key, CONFIG.anonKey);
  // The secret store is the only session store on the desktop. A second,
  // unsynchronized copy inside supabase-js is exactly the drift this closes.
  assert.equal(seen[0].opts.auth.persistSession, false);
  assert.equal(seen[0].opts.auth.autoRefreshToken, true);
  assert.equal(client._listenerCount(), 1, 'the rotation observer is attached once');
});

test('a BACKGROUND TOKEN_REFRESHED persists both rotated tokens in one write', async () => {
  const store = fakeStore(session());
  const client = fakeClient();
  const cs = make({ store, client });
  cs.getClient();

  client._emit('TOKEN_REFRESHED', { access_token: 'at-NEW', refresh_token: 'rt-NEW' });
  await cs.flush();

  assert.equal(store._writes.length, 1, 'both tokens land in ONE entry write, never two');
  assert.deepEqual(store._current(), session({ access_token: 'at-NEW', refresh_token: 'rt-NEW' }));
  assert.equal(store._current().userId, 'user-1', 'non-token fields survive the rotation write');
});

test('an auth event that is not a rotation writes nothing', async () => {
  const store = fakeStore(session());
  const client = fakeClient();
  const cs = make({ store, client });
  cs.getClient();

  client._emit('SIGNED_IN', { access_token: 'at-NEW', refresh_token: 'rt-NEW' });
  client._emit('TOKEN_REFRESHED', { access_token: 'at-OLD', refresh_token: 'rt-OLD' });
  await cs.flush();

  assert.deepEqual(store._writes, [], 'no event other than a real rotation may write');
});

test('a RESPONSE-TIME rotation from setSession is persisted', async () => {
  const store = fakeStore(session());
  const client = fakeClient({
    setSession: async () => ({ data: { session: { access_token: 'at-R', refresh_token: 'rt-R' } } }),
  });
  const cs = make({ store, client });

  assert.equal(await cs.restore(client), true);
  await cs.flush();

  assert.equal(store._writes.length, 1);
  assert.equal(store._current().access_token, 'at-R');
  assert.equal(store._current().refresh_token, 'rt-R');
  assert.equal(store._current().email, 'owner@example.invalid');
});

test('a RESTART restores the stored session onto the client and writes nothing when nothing rotated', async () => {
  const store = fakeStore(session());
  const client = fakeClient({
    setSession: async (tokens) => ({ data: { session: { ...tokens } } }),
  });
  const cs = make({ store, client });

  assert.equal(await cs.restore(client), true);
  await cs.flush();

  assert.deepEqual(client._calls.setSession, [{ access_token: 'at-OLD', refresh_token: 'rt-OLD' }]);
  assert.deepEqual(store._writes, [], 'an unchanged session must not be rewritten');
  assert.equal(cs.describe().hasSession, true);
});

test('a refresh FAILURE never throws and never disturbs the stored session', async () => {
  const store = fakeStore(session());
  const client = fakeClient({
    setSession: async () => { throw new Error('refresh_token_already_used'); },
  });
  const cs = make({ store, client });

  assert.equal(await cs.restore(client), false, 'an expired session is re-auth, not an error');
  await cs.flush();
  assert.deepEqual(store._writes, [], 'a failed refresh writes nothing');
  assert.deepEqual(store._current(), session(), 'the stored session is left exactly as it was');
});

test('SIGN-OUT clears the session and an in-flight refresh cannot resurrect it', async () => {
  const store = fakeStore(session());
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  const client = fakeClient({
    setSession: async () => {
      await gate;
      return { data: { session: { access_token: 'at-LATE', refresh_token: 'rt-LATE' } } };
    },
  });
  const cs = make({ store, client });
  cs.getClient();

  const restoring = cs.restore(client);       // observes the session, then blocks
  await tick();
  assert.equal(await cs.clear(), true);       // the user signs out meanwhile
  release();
  await restoring;
  await cs.flush();

  assert.equal(store._current(), null, 'a refresh already in flight must not reinstate a signed-out session');
  assert.equal(cs.describe().hasSession, false);

  // Teardown releases the observer, which otherwise keeps the client — and the
  // write path — alive after the controller is gone.
  assert.equal(client._listenerCount(), 1);
  assert.equal(cs.dispose(), true);
  assert.equal(client._listenerCount(), 0);
  assert.equal(cs.getClient(), null, 'a disposed session mints nothing');
  assert.equal(cs.describe().disposed, true);
});

// A secret store whose write is NOT atomic: the two token fields land in two
// steps with a yield between them, and every entry/exit is recorded. That window
// is the entire reason the write path is serialized, and it is the only way a
// test can tell serialization from its absence — a store that writes in one
// synchronous step can never be caught interleaving, which is why the original
// concurrency test passed with `_writeChain` removed (S2-P4 round-1 review F4).
function interleavingStore(initial = null) {
  let current = initial;
  const writes = [];
  const trace = [];
  let inFlight = 0;
  let maxInFlight = 0;
  return {
    _writes: writes,
    _trace: trace,
    _current: () => current,
    _maxInFlight: () => maxInFlight,
    isAvailable: () => true,
    getEntry: (ns, k) => ((ns === 'team' && k === 'authSession') ? current : null),
    setEntry: async (ns, k, value) => {
      inFlight += 1;
      maxInFlight = Math.max(maxInFlight, inFlight);
      trace.push(`begin:${value.refresh_token}`);
      current = { ...current, access_token: value.access_token };
      await tick();
      current = { ...current, refresh_token: value.refresh_token };
      trace.push(`end:${value.refresh_token}`);
      writes.push(value);
      inFlight -= 1;
    },
    deleteEntry: async () => { writes.push(null); current = null; },
  };
}

test('CONCURRENT refreshes are SERIALIZED — two live writes never overlap', async () => {
  // The property `_writeChain` exists for, tested by making it observable: two
  // rotations are BOTH admitted (each newer than the last), and each write takes
  // two steps to land. Serialized, the second write cannot begin until the first
  // has ended. Unserialized, both are in flight at once and the entry is exposed
  // holding one rotation's access token beside another's refresh token — the
  // mixed pair that gets a session family revoked.
  //
  // Non-vacuity, re-checked by hand each round: loading cloud-session.js with
  // `_writeChain.then(run, run)` replaced by `Promise.resolve().then(run)` — the
  // sequence guard untouched — makes THIS test fail and no other.
  const store = interleavingStore(session());
  const client = fakeClient();
  const cs = make({ store, client });
  cs.getClient();

  // Both rotations are observed before either write lands, which is exactly the
  // background client refreshing twice in quick succession.
  client._emit('TOKEN_REFRESHED', { access_token: 'at-R1', refresh_token: 'rt-R1' });
  client._emit('TOKEN_REFRESHED', { access_token: 'at-R2', refresh_token: 'rt-R2' });
  await cs.flush();

  assert.equal(store._maxInFlight(), 1,
    `two rotation writes were in flight at once — the write path is not serialized: ${JSON.stringify(store._trace)}`);
  assert.deepEqual(store._trace, ['begin:rt-R1', 'end:rt-R1', 'begin:rt-R2', 'end:rt-R2'],
    'each write must complete before the next begins');
  assert.deepEqual(store._current(), session({ access_token: 'at-R2', refresh_token: 'rt-R2' }),
    'the entry ends holding BOTH tokens of the same rotation');
  assert.equal(store._writes.length, 2, 'both rotations were real writes — neither was skipped as stale');
});

test('SIGN-OUT ordered behind an IN-FLIGHT rotation deletes what that rotation wrote', async () => {
  // The F3 interleaving at the authority's own boundary, at the point where
  // ordering is the only thing that can save it: the rotation write has already
  // been admitted and is HALFWAY THROUGH the store when the user signs out, so
  // it cannot be refused — it can only be undone. `clear()` joins the same
  // chain, so it runs AFTER that write and removes the entry the write
  // re-created. A clear that went straight to the store would run first and be
  // undone instead.
  const store = interleavingStore(session());
  const client = fakeClient();
  const cs = make({ store, client });
  cs.getClient();

  client._emit('TOKEN_REFRESHED', { access_token: 'at-LATE', refresh_token: 'rt-LATE' });
  await tick();                        // the rotation write is now mid-flight
  assert.deepEqual(store._trace, ['begin:rt-LATE'], 'the fixture must catch the write half-done');

  const cleared = cs.clear();          // queued behind the in-flight rotation write
  assert.equal(await cleared, true);
  await cs.flush();

  assert.equal(store._current(), null, 'the sign-out must win the ordering, not race it');
  assert.deepEqual(store._trace, ['begin:rt-LATE', 'end:rt-LATE'], 'the clear ran after the write, not during it');
  assert.equal(cs.describe().hasSession, false);
});

test('SIGN-OUT SUPERSEDES a rotation still queued — it is refused, not written and undone', async () => {
  // The same interleaving one step earlier, where the generation guard does the
  // work instead of the ordering. The rotation has been observed and queued but
  // has NOT reached the head of the chain when the sign-out ends its session, so
  // the write never happens at all: nothing is written for a session that no
  // longer exists, not even transiently.
  const store = interleavingStore(session());
  const client = fakeClient();
  const cs = make({ store, client });
  cs.getClient();

  client._emit('TOKEN_REFRESHED', { access_token: 'at-LATE', refresh_token: 'rt-LATE' });
  const cleared = cs.clear();          // queued in the SAME turn — the rotation has not run yet
  assert.equal(await cleared, true);
  await cs.flush();

  assert.deepEqual(store._trace, [], 'a rotation whose session has ended must not reach the store at all');
  assert.equal(store._current(), null);
  assert.equal(cs.describe().hasSession, false);
});

test('a rotation observed AFTER a clear finds no session and writes nothing', async () => {
  // Ordering alone does not cover the other side of the sign-out: a rotation
  // observed after the clear carries a NEWER stamp, so the sequence guard would
  // admit it and it would write a fresh entry — signing the desktop back in with
  // a token nobody asked to keep. A rotation updates a session; it never creates
  // one.
  const store = fakeStore(session());
  const client = fakeClient();
  const cs = make({ store, client });
  cs.getClient();

  assert.equal(await cs.clear(), true);
  client._emit('TOKEN_REFRESHED', { access_token: 'at-ZOMBIE', refresh_token: 'rt-ZOMBIE' });
  await cs.flush();

  assert.equal(store._current(), null, 'a post-clear rotation may not resurrect the session');
  assert.equal(cs.describe().hasSession, false);
});

// ── SIGN-IN ADOPTION AND SESSION GENERATIONS (S2-P4 round-2 review F1) ──────

test('ADOPT establishes a session on the chain, and a queued OLD rotation cannot overwrite it', async () => {
  // The round-2 F1 hazard at the authority's own boundary. A rotation of the
  // session that is being replaced is observed first and its write is still
  // queued when a DIFFERENT user signs in. Serialization alone would order the
  // rotation first and let the adoption win by arriving last; the generation
  // guard refuses it outright, so the new session is never even transiently
  // wearing the old user's identity.
  const store = interleavingStore(session());
  const client = fakeClient();
  const cs = make({ store, client });
  cs.getClient();

  client._emit('TOKEN_REFRESHED', { access_token: 'at-ROT', refresh_token: 'rt-ROT' });
  const adopted = await cs.adopt({
    access_token: 'at-NEWUSER', refresh_token: 'rt-NEWUSER',
    userId: 'user-2', email: 'other@example.invalid', signedInAt: '2026-07-02T00:00:00.000Z',
  });
  await cs.flush();

  assert.deepEqual(adopted, { applied: true });
  assert.deepEqual(store._trace, ['begin:rt-NEWUSER', 'end:rt-NEWUSER'],
    'the superseded rotation must not reach the store');
  // `interleavingStore` MERGES token fields onto whatever it holds (it models a
  // rotation's two-step write), so the record identity is read off the write
  // itself — the entry the authority handed the store.
  assert.equal(store._writes.length, 1, 'exactly one write reached the store');
  assert.equal(store._writes[0].userId, 'user-2', 'the signed-in user owns the entry');
  assert.equal(store._current().refresh_token, 'rt-NEWUSER');
  assert.equal(store._current().access_token, 'at-NEWUSER');
});

test('an ADOPTION superseded by a later sign-out is refused, and the sign-out stands', async () => {
  // The other direction: the sign-in write is queued, the user signs out before
  // it lands, and the adoption must not resurrect the session it was about to
  // establish. `clear()` is never refused — a delete is safe in any generation —
  // so the desktop ends signed out either way.
  const store = interleavingStore(session());
  const client = fakeClient();
  const cs = make({ store, client });
  cs.getClient();

  client._emit('TOKEN_REFRESHED', { access_token: 'at-BUSY', refresh_token: 'rt-BUSY' });
  await tick();                                   // the chain is busy mid-write
  const adopting = cs.adopt({ access_token: 'at-IN', refresh_token: 'rt-IN', userId: 'user-2' });
  const cleared = cs.clear();                     // the user signs out first
  assert.deepEqual(await adopting, { applied: false, reason: 'superseded' });
  assert.equal(await cleared, true);
  await cs.flush();

  assert.equal(store._current(), null, 'a superseded sign-in may not resurrect a signed-out desktop');
  assert.equal(cs.describe().hasSession, false);
});

test('a rotation observed AFTER an adoption belongs to the NEW session and lands on it', async () => {
  // The generation guard must not become a blanket refusal: once the new session
  // is the current one, its own background rotations are ordinary writes.
  const store = fakeStore(session());
  const client = fakeClient();
  const cs = make({ store, client });
  cs.getClient();

  await cs.adopt({ access_token: 'at-NEW', refresh_token: 'rt-NEW', userId: 'user-2', email: 'other@example.invalid' });
  client._emit('TOKEN_REFRESHED', { access_token: 'at-NEW2', refresh_token: 'rt-NEW2' });
  await cs.flush();

  assert.equal(store._current().userId, 'user-2', 'the rotation updated the new session, not the old one');
  assert.equal(store._current().refresh_token, 'rt-NEW2');
  assert.equal(store._current().access_token, 'at-NEW2');
});

test('adopt refuses a non-object record rather than writing one', async () => {
  const store = fakeStore(null);
  const cs = make({ store, client: fakeClient() });
  for (const bad of [null, undefined, 'session', 42, ['at', 'rt']]) {
    assert.deepEqual(await cs.adopt(bad), { applied: false, reason: 'invalid' });
  }
  await cs.flush();
  assert.deepEqual(store._writes, []);
});

test('CONCURRENT refreshes: the STALE one is rejected outright', async () => {
  // Both writers are live at once: `restore` read the store and is waiting on
  // setSession, and the client's own background refresh lands while it waits.
  // The background rotation is NEWER. If the older write were allowed to land
  // afterwards it would reinstate a superseded refresh token — the same reuse
  // revocation, arrived at from the other side.
  const store = fakeStore(session());
  let release = null;
  const gate = new Promise((resolve) => { release = resolve; });
  const client = fakeClient({
    setSession: async () => {
      await gate;
      return { data: { session: { access_token: 'at-R1', refresh_token: 'rt-R1' } } };
    },
  });
  const cs = make({ store, client });
  cs.getClient();

  const restoring = cs.restore(client);       // stamped against the at-OLD base
  await tick();
  client._emit('TOKEN_REFRESHED', { access_token: 'at-R2', refresh_token: 'rt-R2' });
  await cs.flush();
  assert.equal(store._current().refresh_token, 'rt-R2', 'the newer rotation lands');

  release();
  await restoring;
  await cs.flush();

  assert.equal(store._current().access_token, 'at-R2');
  assert.equal(store._current().refresh_token, 'rt-R2', 'the older rotation must NOT overwrite the newer one');
  assert.equal(store._writes.length, 1, 'the stale write is rejected outright, not merely reordered');
  for (const write of store._writes) {
    assert.ok(write.access_token && write.refresh_token, 'every write carries BOTH tokens');
  }
});

test('a CORRUPTED secret entry is treated as no session, never as a crash', async () => {
  for (const [label, getEntry] of [
    ['an unreadable store', () => { throw new Error('keychain is locked'); }],
    ['a non-object entry', () => 'not-a-session'],
    ['a half-written entry', () => ({ access_token: 'at-OLD' })],
  ]) {
    const store = fakeStore(null, { getEntry });
    const client = fakeClient();
    const cs = make({ store, client });

    assert.equal(await cs.restore(client), false, `${label}: restore reports no session`);
    assert.deepEqual(client._calls.setSession, [], `${label}: nothing is pushed onto the client`);
    assert.deepEqual(store._writes, [], `${label}: nothing is written`);
    assert.equal(cs.describe().hasSession, false, `${label}: describe is honest about it`);
  }
});

test('nothing on the surface returns a token', async () => {
  // The controller hands its results to IPC. A token that reaches the renderer
  // is a credential leak whether or not anyone reads it, so the only session
  // read this module offers is redacted by construction.
  const store = fakeStore(session({ access_token: 'at-SECRET', refresh_token: 'rt-SECRET' }));
  const client = fakeClient({
    setSession: async () => ({ data: { session: { access_token: 'at-SECRET2', refresh_token: 'rt-SECRET2' } } }),
  });
  const cs = make({ store, client });
  cs.getClient();

  const described = cs.describe();
  assert.deepEqual(Object.keys(described).sort(),
    ['disposed', 'email', 'hasSession', 'observing', 'signedInAt', 'userId']);
  assert.equal(described.hasSession, true);
  assert.equal(described.email, 'owner@example.invalid');

  const surface = [
    described,
    await cs.restore(client),
    await cs.clear(),
    await cs.adopt(session({ access_token: 'at-SECRET3', refresh_token: 'rt-SECRET3' })),
    cs.dispose(),
    await cs.flush(),
  ];
  const serialized = JSON.stringify(surface);
  assert.ok(!serialized.includes('SECRET'), `a token reached the surface: ${serialized}`);
  assert.ok(!serialized.includes('access_token'), `a token field reached the surface: ${serialized}`);
  assert.ok(!serialized.includes('refresh_token'), `a token field reached the surface: ${serialized}`);
});

// ── THE CONTROLLER'S SIGN-OUT (S2-P4 round-1 review F3) ─────────────────────
//
// Everything above tests the authority in isolation, and the authority was
// right: `clear()` already joined the write chain. The defect was that the
// controller did not USE it — `signOut` (and `unpair`) deleted the auth entry
// themselves, outside the chain that owns it. The delete therefore ran while a
// rotation write was blocked in the keychain, and when that write completed it
// put the session back: the user pressed sign out, the desktop reported signed
// out, and a live refresh token was still on disk.
//
// So the regression is pinned through the REAL controller, at the real
// interleaving, rather than at the seam that was never broken.

const { createTeamController } = require('../electron/team/controller');

function gatedSecretStore(initial) {
  const map = new Map(Object.entries(initial));
  let gate = null;
  return {
    _map: map,
    _blockNextSet: () => { let release; gate = new Promise((r) => { release = r; }); return release; },
    isAvailable: () => true,
    getEntry: (ns, k) => map.get(`${ns}/${k}`) || null,
    setEntry: async (ns, k, v) => {
      if (gate) { const g = gate; gate = null; await g; }
      map.set(`${ns}/${k}`, v);
    },
    deleteEntry: async (ns, k) => { map.delete(`${ns}/${k}`); },
  };
}

// A client the controller will accept as `deps.supabase`, carrying the auth
// surface the rotation subscriber attaches to and the one relay read the health
// probe performs. Offline throughout.
function controllerClient() {
  const listeners = [];
  return {
    _emit: (event, s) => { for (const fn of listeners.slice()) fn(event, s); },
    _listenerCount: () => listeners.length,
    auth: {
      onAuthStateChange: (fn) => {
        listeners.push(fn);
        return { data: { subscription: { unsubscribe: () => {} } } };
      },
      setSession: async (t) => ({ data: { session: { ...t } }, error: null }),
      signOut: async () => ({ error: null }),
      // A DIFFERENT user from the one in `session()`, so an entry written by the
      // wrong writer is identifiable by whose it is, not only by its tokens.
      signInWithPassword: async () => ({
        data: {
          session: { access_token: 'at-signin', refresh_token: 'rt-signin' },
          user: { id: 'user-2', email: 'other@example.invalid' },
        },
        error: null,
      }),
    },
    from: () => ({ select: () => ({ eq: () => ({ limit: async () => ({ data: [], error: null }) }) }) }),
  };
}

// FU-SY-6: `unpair()` in this tree is W1-hardened. Before it touches anything
// it demands a COMPLETE local-cleanup capability set — a usable database, a
// device-key store it can wipe, and a settings store it can write the durable
// retry marker to — and refuses with E_TEAM_UNPAIR_UNAVAILABLE otherwise. The
// lane's fixture predated that, so it never reached the session-clearing step
// this file is actually about. Supplying the capabilities (rather than
// weakening the refusal) is what lets the unpair arm test the thing it claims
// to test; the three mesh tables are the ones unpair truncates.
function cleanupCapableDb() {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec(`
    CREATE TABLE sync_local_identity (id INTEGER PRIMARY KEY);
    CREATE TABLE sync_peers (peer_id TEXT PRIMARY KEY);
    CREATE TABLE mesh_org (org_id TEXT PRIMARY KEY);
  `);
  return db;
}

function pairedController(secretStore, sb) {
  const db = cleanupCapableDb();
  let saved = {};
  return createTeamController({
    secretStore,
    deps: {
      supabase: sb,
      store: {
        loadSettings: () => saved,
        savePartialSettings: async (patch) => { saved = { ...saved, ...patch }; return { success: true }; },
      },
      getDbSafe: () => db,
      deviceKeyStore: {
        isAvailable: () => true,
        getIdentity: () => null,
        getActiveEpoch: () => 1,
        clearAll: async () => true,
      },
      now: () => Date.parse('2026-07-02T00:00:00.000Z'),
    },
  });
}

function pairedStore() {
  return gatedSecretStore({
    'team/session': { orgId: 'org-1', epoch: 1 },
    'team/authSession': session(),
  });
}

for (const [label, run] of [
  ['signOut', (ctrl) => ctrl.signOut()],
  ['unpair', (ctrl) => ctrl.unpair()],
]) {
  test(`${label} clears the auth session ON the serialized chain — an in-flight rotation cannot resurrect it`, async () => {
    const secretStore = pairedStore();
    const sb = controllerClient();
    const ctrl = pairedController(secretStore, sb);

    // loadHealth → _probeRelay → _restoreSession → the authority attaches its
    // real rotation subscriber to this client.
    await ctrl.loadHealth();
    assert.equal(sb._listenerCount(), 1, 'the real rotation subscriber must be attached');

    const release = secretStore._blockNextSet();
    sb._emit('TOKEN_REFRESHED', { access_token: 'at-new', refresh_token: 'rt-new' });
    await tick();                       // the rotation write is now blocked mid-flight

    const signingOut = run(ctrl);       // must queue BEHIND that write, not race it
    await tick();
    release();
    await signingOut;

    assert.equal(secretStore._map.has('team/authSession'), false,
      'the sign-out did not clear the auth session');
    for (let i = 0; i < 5; i += 1) await tick();
    assert.equal(secretStore._map.has('team/authSession'), false,
      `the released rotation write resurrected the session: ${JSON.stringify(secretStore._map.get('team/authSession'))}`);

    // …and a rotation arriving after the clear has nothing to rotate.
    sb._emit('TOKEN_REFRESHED', { access_token: 'at-later', refresh_token: 'rt-later' });
    for (let i = 0; i < 5; i += 1) await tick();
    assert.equal(secretStore._map.has('team/authSession'), false,
      'a rotation observed after sign-out may not write a session');
    assert.equal(ctrl.getStatus().authState, 'signed-out');
  });
}

// ── THE CONTROLLER'S SIGN-IN (S2-P4 round-2 review F1) ──────────────────────
//
// Round 1 closed the sign-OUT boundary and the evidence recorded the sign-IN one
// as a non-hazard. It was not. `signIn` wrote the auth entry with its own
// `secretStore.setEntry`, outside the chain that owns it, and two interleavings
// were reproducible against this controller with a keychain write blocked:
//
//   (a) RESURRECTION      the blocked sign-in write completes after a completed
//                         signOut/unpair. Both reported signed-out and then the
//                         desktop was signed in, holding a live refresh token.
//   (b) STALE OVERWRITE   a background rotation of the PREVIOUS session, blocked
//                         mid-write, lands after a different user has signed in
//                         and replaces that user's entry with the old user's
//                         identity carrying a rotated token.
//
// Both are pinned here through the REAL controller at the real interleaving.

for (const [label, run] of [
  ['signOut', (ctrl) => ctrl.signOut()],
  ['unpair', (ctrl) => ctrl.unpair()],
]) {
  test(`a BLOCKED signIn cannot resurrect the session after ${label} — F1(a)`, async () => {
    const secretStore = pairedStore();
    const sb = controllerClient();
    const ctrl = pairedController(secretStore, sb);

    const release = secretStore._blockNextSet();
    const signingIn = ctrl.signIn({ email: 'other@example.invalid', password: 'pw' });
    await tick();                       // the sign-in write is now blocked mid-flight

    const signingOut = run(ctrl);       // must be ORDERED against that write, not race it
    await tick();
    release();
    await signingOut;
    await signingIn;
    for (let i = 0; i < 8; i += 1) await tick();

    assert.equal(secretStore._map.has('team/authSession'), false,
      `the blocked sign-in resurrected the session after ${label}: `
      + `${JSON.stringify(secretStore._map.get('team/authSession'))}`);
    assert.equal(ctrl.getStatus().authState, 'signed-out',
      'the desktop reported signed-out and must still be signed out');
  });
}

test('a BLOCKED rotation of the OLD session cannot overwrite a completed sign-in — F1(b)', async () => {
  const secretStore = pairedStore();
  const sb = controllerClient();
  const ctrl = pairedController(secretStore, sb);

  // loadHealth → _probeRelay → _restoreSession → the authority attaches its real
  // rotation subscriber, so the rotation below is the production one.
  await ctrl.loadHealth();
  assert.equal(sb._listenerCount(), 1, 'the real rotation subscriber must be attached');

  const release = secretStore._blockNextSet();
  sb._emit('TOKEN_REFRESHED', { access_token: 'at-rot', refresh_token: 'rt-rot' });
  await tick();                         // the OLD session's rotation write is blocked

  const signingIn = ctrl.signIn({ email: 'other@example.invalid', password: 'pw' });
  await tick();
  release();
  await signingIn;
  for (let i = 0; i < 10; i += 1) await tick();

  const stored = secretStore._map.get('team/authSession');
  assert.ok(stored, 'the completed sign-in must have persisted a session');
  assert.equal(stored.userId, 'user-2',
    `the old session's rotation overwrote the new sign-in: ${JSON.stringify(stored)}`);
  assert.equal(stored.email, 'other@example.invalid');
  assert.equal(stored.refresh_token, 'rt-signin',
    'the entry must hold the signed-in session\'s tokens, not the superseded rotation\'s');
  assert.equal(ctrl.getStatus().authState, 'signed-in');
});

// ── THE IN-FLIGHT SIGN-IN (S2-P4-F1, round-3 residual R3-1) ─────────────────
//
// Round 2 bound the sign-in to a session GENERATION, and the generation closed
// the interleaving it was aimed at: a sign-in whose STORE WRITE is blocked is
// ordered against a later sign-out and refused. It did not close the one before
// it. The generation was minted inside `adopt()` — which runs AFTER the auth RPC
// returns — so a sign-in still waiting on `signInWithPassword` was covered by
// nothing at all: sign out completed, the desktop reported signed-out, the RPC
// then answered, and `adopt()` minted a BRAND NEW generation that nothing could
// refuse and wrote a live refresh token back to disk.
//
// The fix is the one the dossier names: the generation is claimed at the
// operation's INITIATION, not at its persistence. A sign-in that began before a
// sign-out ended the session it began in can never establish one afterwards —
// an ambiguous session state resolves to signed-out, never to a resurrected
// session.

for (const [label, run] of [
  ['signOut', (ctrl) => ctrl.signOut()],
  ['unpair', (ctrl) => ctrl.unpair()],
]) {
  // A bounded timeout, because the failure mode under test is a HANG as often as
  // a wrong value: an unbounded wait is a defect, not a slow pass.
  test(`a signIn whose AUTH RPC is still in flight cannot resurrect the session after ${label} — R3-1`, { timeout: 15000 }, async () => {
    const secretStore = pairedStore();
    const sb = controllerClient();
    let releaseAuth = null;
    const authGate = new Promise((resolve) => { releaseAuth = resolve; });
    // The RPC is what is blocked here, NOT the keychain write. Nothing is queued
    // on the write chain yet, so ordering cannot help: only a generation claimed
    // at initiation covers this window.
    sb.auth.signInWithPassword = async () => {
      await authGate;
      return {
        data: {
          session: { access_token: 'at-signin', refresh_token: 'rt-signin' },
          user: { id: 'user-2', email: 'other@example.invalid' },
        },
        error: null,
      };
    };
    const ctrl = pairedController(secretStore, sb);

    const signingIn = ctrl.signIn({ email: 'other@example.invalid', password: 'pw' });
    await tick();                       // the auth RPC is in flight

    await run(ctrl);                    // …and completes fully while it hangs
    assert.equal(secretStore._map.has('team/authSession'), false,
      `${label} must have cleared the auth session before the RPC answers`);

    releaseAuth();
    await signingIn;
    for (let i = 0; i < 8; i += 1) await tick();

    assert.equal(secretStore._map.has('team/authSession'), false,
      `the in-flight sign-in resurrected the session after ${label}: `
      + `${JSON.stringify(secretStore._map.get('team/authSession'))}`);
    assert.equal(ctrl.getStatus().authState, 'signed-out',
      'the desktop reported signed-out and must still be signed out');
  });
}

test('a sign-in that begins AFTER the sign-out still establishes its session — R3-1 is not a blanket refusal', async () => {
  // The guard must refuse the window it was built for and nothing else: a
  // sign-in whose whole lifetime is after the sign-out is an ordinary sign-in.
  const secretStore = pairedStore();
  const sb = controllerClient();
  const ctrl = pairedController(secretStore, sb);

  await ctrl.signOut();
  assert.equal(secretStore._map.has('team/authSession'), false);

  await ctrl.signIn({ email: 'other@example.invalid', password: 'pw' });
  for (let i = 0; i < 5; i += 1) await tick();

  const stored = secretStore._map.get('team/authSession');
  assert.ok(stored, 'a sign-in begun after the sign-out must persist its session');
  assert.equal(stored.userId, 'user-2');
  assert.equal(stored.refresh_token, 'rt-signin');
  assert.equal(ctrl.getStatus().authState, 'signed-in');
});

// ── BOUNDED CLEAR (S2-P4-F1, round-3 residual R3-3) ─────────────────────────
//
// Serializing the writes made the sign-out SAFE and made it HOSTAGE. `clear()`
// is queued behind whatever write is at the head of the chain, so a
// `secretStore.setEntry()` that never settles — a keychain prompt nobody
// answers, an OS credential daemon that wedges — leaves sign-out and unpair
// unable to clear the persisted credential for the rest of the process's life.
// The user pressed sign out; a live refresh token stayed on disk indefinitely.
//
// A delete is destructive and safe in ANY generation, which is why `clear()` is
// the one operation that may delete BESIDE the chain: it waits a bounded time
// for its turn and then deletes anyway. It does not leave the chain — the queued
// delete stays queued — so a write that was inside the store call when the
// bounded delete ran is still followed by the ordered one if it ever lands.

const neverStore = (initial) => {
  const map = new Map(Object.entries(initial));
  return {
    _map: map,
    isAvailable: () => true,
    getEntry: (ns, k) => map.get(`${ns}/${k}`) || null,
    setEntry: () => new Promise(() => {}),          // never settles, ever
    deleteEntry: async (ns, k) => { map.delete(`${ns}/${k}`); },
  };
};

test('a never-settling secret write cannot hold sign-out hostage — R3-3', { timeout: 15000 }, async () => {
  const store = neverStore({ 'team/authSession': session() });
  const client = fakeClient();
  const cs = createCloudSession({
    secretStore: store,
    describeConfig: () => CONFIG,
    createClientImpl: () => client,
    clearTimeoutMs: 5,
  });
  cs.getClient();

  client._emit('TOKEN_REFRESHED', { access_token: 'at-WEDGE', refresh_token: 'rt-WEDGE' });
  await tick();                                     // the chain is wedged forever

  const cleared = await Promise.race([
    cs.clear(),
    new Promise((resolve) => { setTimeout(() => resolve('HUNG'), 2000); }),
  ]);
  assert.notEqual(cleared, 'HUNG', 'clear() must not wait forever on a wedged write');
  assert.equal(store._map.has('team/authSession'), false,
    'the persisted credential must be gone after a bounded sign-out');
  assert.equal(cs.describe().hasSession, false);
});

test('a write that settles AFTER a bounded clear is still followed by the ordered delete — R3-3', { timeout: 15000 }, async () => {
  // The step-over is only safe if the write it stepped over cannot reinstate the
  // session when it finally lands. The bounded delete does not CANCEL the queued
  // one, so the wedged write is still followed by it. This store's write settles
  // late, on demand.
  const map = new Map([['team/authSession', session()]]);
  let release = null;
  const store = {
    isAvailable: () => true,
    getEntry: (ns, k) => map.get(`${ns}/${k}`) || null,
    setEntry: async (ns, k, v) => {
      await new Promise((resolve) => { release = resolve; });
      map.set(`${ns}/${k}`, v);
    },
    deleteEntry: async (ns, k) => { map.delete(`${ns}/${k}`); },
  };
  const client = fakeClient();
  const cs = createCloudSession({
    secretStore: store,
    describeConfig: () => CONFIG,
    createClientImpl: () => client,
    clearTimeoutMs: 5,
  });
  cs.getClient();

  client._emit('TOKEN_REFRESHED', { access_token: 'at-LATE', refresh_token: 'rt-LATE' });
  await tick();
  await cs.clear();
  assert.equal(map.has('team/authSession'), false, 'the bounded clear deleted the entry');

  release();                                        // the stepped-over write lands now
  for (let i = 0; i < 8; i += 1) await tick();
  assert.equal(map.has('team/authSession'), false,
    `the late write resurrected the session: ${JSON.stringify(map.get('team/authSession'))}`);
});
