'use strict';

// Controller auth: signIn/signOut against a mock Supabase client. Proves the
// relay session is established + persisted (for RLS) and reflected in status,
// without touching the live project.

const test = require('node:test');
const assert = require('node:assert/strict');
const { createTeamController } = require('../electron/team/controller');

function mockSupabase({ ok = true } = {}) {
  const calls = [];
  return {
    _calls: calls,
    auth: {
      signInWithPassword: async (creds) => {
        calls.push(creds);
        if (!ok) return { data: null, error: { message: 'Invalid login credentials' } };
        return {
          data: { session: { access_token: 'at-' + creds.email, refresh_token: 'rt-' + creds.email }, user: { email: creds.email, id: 'user-1' } },
          error: null,
        };
      },
      setSession: async () => ({ data: {}, error: null }),
      signOut: async () => ({ error: null }),
    },
  };
}

function mockSecretStore() {
  const store = new Map();
  return {
    _store: store,
    isAvailable: () => true,
    getEntry: (ns, k) => store.get(`${ns}/${k}`) || null,
    setEntry: async (ns, k, v) => { store.set(`${ns}/${k}`, v); },
    deleteEntry: async (ns, k) => { store.delete(`${ns}/${k}`); },
  };
}

function makeController(supabase, secretStore) {
  return createTeamController({
    secretStore,
    deps: {
      supabase,
      store: { loadSettings: () => ({}), savePartialSettings: async () => {} },
      getDbSafe: () => null,
      deviceKeyStore: { isAvailable: () => true, getIdentity: () => null, getActiveEpoch: () => 0 },
      now: () => Date.parse('2026-06-28T11:00:00.000Z'),
    },
  });
}

test('signIn establishes + persists a relay session and reflects it in status', async () => {
  const sb = mockSupabase({ ok: true });
  const secretStore = mockSecretStore();
  const ctrl = makeController(sb, secretStore);

  assert.equal(ctrl.getStatus().authState, 'signed-out');
  const res = await ctrl.signIn({ email: 'ava@greendoor.example', password: 'pw' });
  assert.equal(res.authState, 'signed-in');
  assert.equal(res.relayState, 'idle');
  assert.equal(sb._calls.length, 1, 'called supabase signInWithPassword');
  const stored = secretStore._store.get('team/authSession');
  assert.ok(stored && stored.access_token === 'at-ava@greendoor.example', 'session persisted');
  assert.equal(stored.email, 'ava@greendoor.example');
  assert.equal(ctrl.getStatus().authState, 'signed-in', 'status reflects auth across calls');
});

test('signIn with bad credentials throws AUTH_FAILED and persists nothing', async () => {
  const sb = mockSupabase({ ok: false });
  const secretStore = mockSecretStore();
  const ctrl = makeController(sb, secretStore);
  await assert.rejects(() => ctrl.signIn({ email: 'x@y.com', password: 'wrong' }), (err) => err && err.code === 'E_TEAM_AUTH_FAILED');
  assert.equal(secretStore._store.has('team/authSession'), false, 'no session stored on failure');
  assert.equal(ctrl.getStatus().authState, 'signed-out');
});

test('signOut clears the persisted session', async () => {
  const sb = mockSupabase({ ok: true });
  const secretStore = mockSecretStore();
  const ctrl = makeController(sb, secretStore);
  await ctrl.signIn({ email: 'zoe@greendoor.example', password: 'pw' });
  assert.equal(ctrl.getStatus().authState, 'signed-in');
  const out = await ctrl.signOut();
  assert.equal(out.authState, 'signed-out');
  assert.equal(secretStore._store.has('team/authSession'), false);
});
