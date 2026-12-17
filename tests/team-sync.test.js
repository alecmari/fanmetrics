'use strict';

// Controller-level integration of v1 snapshot sync: two fully-wired team
// controllers sharing a relay mock + a DEK converge through syncNow(). Proves the
// controller resolves relay/DEK/org/peer and drives pushSnapshot/pullAndMerge end
// to end (the syncNow throw-stub is gone).

const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { DatabaseSync } = require('node:sqlite');

const { createTeamController } = require('../electron/team/controller');
// FU-SY-4: the retired snapshot engine is deleted; the controller takes its
// transport as an injected seam no production path can supply. These hermetic
// controllers inject the test stand-in so the surviving orchestration stays
// exercised. Assertions are unchanged.
const { createLegacySyncTransport } = require('./helpers/legacy-sync-transport');
const legacySyncTransport = createLegacySyncTransport();


const T1 = '2026-06-28T11:00:00.000Z';

function seedDb(orgId, peerId, label) {
  const db = new DatabaseSync(':memory:');
  db.exec(`
    PRAGMA foreign_keys = ON;
    CREATE TABLE schema_migrations (name TEXT PRIMARY KEY);
    INSERT INTO schema_migrations (name) VALUES ('034_mesh_freshness.sql');
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL);
    CREATE TABLE mesh_org (org_id TEXT PRIMARY KEY, owner_peer_id TEXT, epoch INTEGER, created_at TEXT, updated_at TEXT, payload_json TEXT);
    CREATE TABLE sync_local_identity (id TEXT PRIMARY KEY, peer_id TEXT, org_id TEXT, device_label TEXT, paired_at TEXT);
    CREATE TABLE sync_peers (peer_id TEXT PRIMARY KEY, org_id TEXT, device_label TEXT, last_seen_at TEXT, first_seen_at TEXT, is_current_member INTEGER, revoked_at TEXT, payload_json TEXT);
    CREATE TABLE posts (
      id INTEGER PRIMARY KEY, account_id TEXT NOT NULL, platform_key TEXT NOT NULL, base_platform TEXT NOT NULL,
      external_post_id TEXT NOT NULL, canonical_key TEXT NOT NULL, caption TEXT, indexed_at TEXT NOT NULL, deleted_at TEXT,
      payload_json TEXT NOT NULL DEFAULT '{}', origin_peer_id TEXT, sync_updated_at TEXT, sync_synced_at TEXT,
      UNIQUE(account_id, platform_key, external_post_id), UNIQUE(canonical_key)
    );
  `);
  db.prepare('INSERT INTO accounts (id, name) VALUES (?, ?)').run('acct-1', 'Artist');
  db.prepare('INSERT INTO mesh_org (org_id, owner_peer_id, epoch, created_at, updated_at, payload_json) VALUES (?, ?, 1, ?, ?, ?)')
    .run(orgId, peerId, T1, T1, JSON.stringify({ orgName: 'GreenDoorArtists' }));
  db.prepare('INSERT INTO sync_local_identity (id, peer_id, org_id, device_label, paired_at) VALUES (?, ?, ?, ?, ?)')
    .run('self', peerId, orgId, label, T1);
  db.prepare('INSERT INTO sync_peers (peer_id, org_id, device_label, last_seen_at, first_seen_at, is_current_member, revoked_at) VALUES (?, ?, ?, ?, ?, 1, NULL)')
    .run(peerId, orgId, label, T1, T1);
  db.prepare('INSERT INTO sync_peers (peer_id, org_id, device_label, last_seen_at, first_seen_at, is_current_member, revoked_at) VALUES (?, ?, ?, ?, ?, 1, NULL)')
    .run(peerId + '-other', orgId, 'Other', T1, T1);
  return db;
}

function addPost(db, ext, caption) {
  db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, caption, indexed_at, sync_updated_at, sync_synced_at)
    VALUES ('acct-1','instagram-artist','instagram',?,?,?,?,?,?)`).run(ext, `instagram-artist ${ext}`, caption, T1, T1, T1);
}

function createRelayMock() {
  const objects = new Map();
  const deltas = [];
  const acks = [];
  let seq = 0;
  return {
    async publishDelta({ sealed, orgId, peerId, expectedAckCount = 0, rowCount = 0 }) {
      const id = `d-${++seq}`;
      const path = `org/${orgId}/delta/${peerId}/${id}.delta.enc`;
      objects.set(path, sealed.ciphertext);
      deltas.push({ id, org_id: orgId, origin_peer_id: peerId, storage_path: path, byte_size: sealed.ciphertext.length, epoch: sealed.envelope.epoch, expected_ack_count: expectedAckCount, row_count: rowCount, created_at: new Date(Date.parse(T1) + seq * 1000).toISOString(), pruned_at: null });
      return { deltaId: id, storagePath: path };
    },
    async listPendingDeltas({ orgId, peerId }) {
      const acked = new Set(acks.filter((a) => a.peer_id === peerId).map((a) => a.delta_id));
      return deltas.filter((d) => d.org_id === orgId && !d.pruned_at && d.origin_peer_id !== peerId && !acked.has(d.id));
    },
    async downloadDelta(p) { return objects.get(p); },
    async ackDelta({ deltaId, peerId }) { acks.push({ delta_id: deltaId, peer_id: peerId }); },
    _deltas: deltas,
  };
}

function makeController({ orgId, peerId, label, dek, relay, db }) {
  const settings = { teamSyncEnabled: true };
  const deviceKeyStore = {
    isAvailable: () => true,
    getIdentity: () => ({ deviceId: peerId, deviceLabel: label, signPub: 'sp-' + peerId, sealPub: 'kp-' + peerId }),
    getActiveEpoch: () => 1,
    getDek: () => dek,
  };
  const secretStore = {
    isAvailable: () => true,
    getEntry: (ns, k) => (ns === 'team' && k === 'session' ? { orgId, authState: 'local-paired' } : null),
    setEntry: async () => {},
    deleteEntry: async () => {},
  };
  const store = { loadSettings: () => settings, savePartialSettings: async (p) => { Object.assign(settings, p); } };
  return createTeamController({ secretStore, deps: { store, getDbSafe: () => db, deviceKeyStore, relay, legacySyncTransport, now: () => Date.parse(T1) } });
}

// FU-SY-4: 'two wired controllers converge through syncNow (snapshot push/pull/
// merge)' was DELETED here. Its premise was the merge engine itself — two peers
// exchanging encrypted snapshots and converging their posts tables through
// electron/mesh/merge.js. That engine is gone (owner ruling UF-OD-3/SD-56) and
// is not being replaced in this unit, so the convergence it asserted is not a
// behaviour this build has. Everything below still pins the surviving syncNow
// orchestration and its error classification.


test('syncNow throws NOT_PAIRED when there is no org (no longer a CLOCK_UNSYNCED stub)', async () => {
  const db = new DatabaseSync(':memory:');
  db.exec("CREATE TABLE schema_migrations (name TEXT PRIMARY KEY); CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT);");
  try {
    const ctrl = makeController({ orgId: 'org-x', peerId: 'peer-A', label: 'A', dek: crypto.randomBytes(32), relay: createRelayMock(), db });
    await assert.rejects(() => ctrl.syncNow(), (err) => err && err.code === 'E_TEAM_NOT_PAIRED');
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }
});

// ── Honest identity copy after a generic sync failure ───────────────────────
// An authenticated successful [] is absence, not revocation evidence. The
// identity-status contract must explicitly report membership/device revocation;
// stale and otherwise unresolved identities remain E_TEAM_IDENTITY_UNRESOLVED.

function makeControllerWithSupabase({ orgId, peerId, label, dek, relay, db, supabase }) {
  const settings = { teamSyncEnabled: true };
  const deviceKeyStore = {
    isAvailable: () => true,
    getIdentity: () => ({ deviceId: peerId, deviceLabel: label, signPub: 'sp-' + peerId, sealPub: 'kp-' + peerId }),
    getActiveEpoch: () => 1,
    getDek: () => dek,
  };
  const secretStore = {
    isAvailable: () => true,
    getEntry: (ns, k) => {
      if (ns !== 'team') return null;
      if (k === 'session') return { orgId, authState: 'signed-in' };
      if (k === 'authSession') return { userId: 'user-b', access_token: 'at', refresh_token: 'rt' };
      return null;
    },
    setEntry: async () => {},
    deleteEntry: async () => {},
  };
  const store = { loadSettings: () => settings, savePartialSettings: async (p) => { Object.assign(settings, p); } };
  return createTeamController({ secretStore, deps: { store, getDbSafe: () => db, deviceKeyStore, relay, legacySyncTransport, supabase, now: () => Date.parse(T1) } });
}

// A supabase double whose auth state is explicit. By default it holds a LIVE
// session for the stored user ('user-b') — the precondition for zero org rows
// meaning "revoked". Pass { session: null } to model an expired/unrefreshable
// stored session (setSession failed → client is anonymous): RLS then hides the
// org row for AUTH reasons and the controller must NOT read that as revoked.
function fakeSupabase(orgRows, {
  session = { user: { id: 'user-b' }, access_token: 'at', refresh_token: 'rt' },
  identityState = orgRows.length > 0 ? 'active' : 'identity_unresolved',
} = {}) {
  return {
    auth: {
      setSession: async () => (session ? { data: { session } } : { data: { session: null }, error: { message: 'Invalid Refresh Token' } }),
      getSession: async () => ({ data: { session } }),
    },
    rpc: async (name) => {
      assert.equal(name, 'sync_identity_status');
      return { data: { state: identityState }, error: null };
    },
    from: (table) => ({
      select: () => ({
        eq: () => ({
          limit: async () => (table === 'orgs' ? { data: orgRows, error: null } : { data: [], error: null }),
        }),
      }),
    }),
  };
}

test('syncNow maps an authenticated empty membership result to E_TEAM_IDENTITY_UNRESOLVED', async () => {
  const db = seedDb('org-r', 'peer-B', 'Mac B');
  const failingRelay = {
    async publishDelta() { const e = new Error('insert delta failed: new row violates row-level security policy'); throw e; },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
  try {
    const ctrl = makeControllerWithSupabase({
      orgId: 'org-r', peerId: 'peer-B', label: 'Mac B', dek: crypto.randomBytes(32),
      relay: failingRelay, db, supabase: fakeSupabase([]),
    });
    await assert.rejects(() => ctrl.syncNow(), (err) => (
      err
      && err.code === 'E_TEAM_IDENTITY_UNRESOLVED'
      && err.cause
      && /row-level security policy/.test(err.cause.message)
    ));
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }
});

test('syncNow keeps the original generic error when the relay still shows the org (NOT revoked)', async () => {
  const db = seedDb('org-r2', 'peer-B', 'Mac B');
  const failingRelay = {
    async publishDelta() { throw new Error('fetch failed: network flake'); },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
  try {
    const ctrl = makeControllerWithSupabase({
      orgId: 'org-r2', peerId: 'peer-B', label: 'Mac B', dek: crypto.randomBytes(32),
      relay: failingRelay, db, supabase: fakeSupabase([{ id: 'org-r2' }]), // org visible → still a member
    });
    await assert.rejects(() => ctrl.syncNow(), (err) => {
      assert.notEqual(err && err.code, 'E_TEAM_REVOKED');
      return /network flake/.test(err.message);
    });
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }
});

test('syncNow never claims revoked on E_TEAM_-coded failures (e.g. OFFLINE) even if the probe would say so', async () => {
  const db = seedDb('org-r3', 'peer-B', 'Mac B');
  const { teamError, TEAM_ERROR_CODES } = require('../electron/team/error-codes');
  const failingRelay = {
    async publishDelta() { throw teamError(TEAM_ERROR_CODES.OFFLINE, 'Relay unreachable.'); },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
  try {
    const ctrl = makeControllerWithSupabase({
      orgId: 'org-r3', peerId: 'peer-B', label: 'Mac B', dek: crypto.randomBytes(32),
      relay: failingRelay, db, supabase: fakeSupabase([]),
    });
    await assert.rejects(() => ctrl.syncNow(), (err) => err && err.code === 'E_TEAM_OFFLINE');
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }
});

test('syncNow maps a generic denial to AUTH_FAILED (never REVOKED) when the stored session is dead — anon RLS also hides the org row', async () => {
  const db = seedDb('org-r4', 'peer-B', 'Mac B');
  const failingRelay = {
    async publishDelta() { throw new Error('upload staging delta failed: new row violates row-level security policy'); },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
  try {
    const ctrl = makeControllerWithSupabase({
      orgId: 'org-r4', peerId: 'peer-B', label: 'Mac B', dek: crypto.randomBytes(32),
      relay: failingRelay, db,
      // Dead session + zero org rows: exactly what an expired sign-in looks
      // like on the live relay (proven 2026-07-05 — { error:null, rows:0 }).
      supabase: fakeSupabase([], { session: null }),
    });
    await assert.rejects(() => ctrl.syncNow(), (err) => {
      assert.notEqual(err && err.code, 'E_TEAM_REVOKED', 'expired session must never read as revoked');
      return err && err.code === 'E_TEAM_AUTH_FAILED';
    });
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }
});

test('syncNow treats a session for the WRONG user as auth-dead, not revoked', async () => {
  const db = seedDb('org-r5', 'peer-B', 'Mac B');
  const failingRelay = {
    async publishDelta() { throw new Error('permission denied'); },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
  try {
    const ctrl = makeControllerWithSupabase({
      orgId: 'org-r5', peerId: 'peer-B', label: 'Mac B', dek: crypto.randomBytes(32),
      relay: failingRelay, db,
      supabase: fakeSupabase([], { session: { user: { id: 'someone-else' }, access_token: 'x', refresh_token: 'y' } }),
    });
    await assert.rejects(() => ctrl.syncNow(), (err) => err && err.code === 'E_TEAM_AUTH_FAILED');
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }
});

test('restoring a session persists ROTATED tokens back to the secret store (prevents refresh-token reuse revocation)', async () => {
  const db = seedDb('org-r6', 'peer-B', 'Mac B');
  const failingRelay = {
    async publishDelta() { throw new Error('fetch failed: transient'); },
    async listPendingDeltas() { return []; },
    async downloadDelta() { return null; },
    async ackDelta() {},
  };
  // setSession refreshes (expired access token) → Supabase rotates the tokens.
  const rotated = { user: { id: 'user-b' }, access_token: 'at-NEW', refresh_token: 'rt-NEW' };
  const supabase = {
    auth: {
      setSession: async () => ({ data: { session: rotated } }),
      getSession: async () => ({ data: { session: rotated } }),
    },
    from: () => ({ select: () => ({ eq: () => ({ limit: async () => ({ data: [{ id: 'org-r6' }], error: null }) }) }) }),
  };
  const written = [];
  const settings = { teamSyncEnabled: true };
  const deviceKeyStore = {
    isAvailable: () => true,
    getIdentity: () => ({ deviceId: 'peer-B', deviceLabel: 'Mac B', signPub: 'sp', sealPub: 'kp' }),
    getActiveEpoch: () => 1,
    getDek: () => crypto.randomBytes(32),
  };
  const secretStore = {
    isAvailable: () => true,
    getEntry: (ns, k) => {
      if (ns !== 'team') return null;
      if (k === 'session') return { orgId: 'org-r6', authState: 'signed-in' };
      if (k === 'authSession') return { userId: 'user-b', access_token: 'at-OLD', refresh_token: 'rt-OLD' };
      return null;
    },
    setEntry: async (ns, k, v) => { written.push({ ns, k, v }); },
    deleteEntry: async () => {},
  };
  const store = { loadSettings: () => settings, savePartialSettings: async (p) => { Object.assign(settings, p); } };
  try {
    const ctrl = createTeamController({ secretStore, deps: { store, getDbSafe: () => db, deviceKeyStore, relay: failingRelay, legacySyncTransport, supabase, now: () => Date.parse(T1) } });
    await assert.rejects(() => ctrl.syncNow(), /transient/); // org visible → original error kept
    const auth = written.filter((w) => w.ns === 'team' && w.k === 'authSession');
    assert.equal(auth.length >= 1, true, 'rotated tokens were persisted');
    assert.equal(auth[auth.length - 1].v.refresh_token, 'rt-NEW');
    assert.equal(auth[auth.length - 1].v.access_token, 'at-NEW');
    assert.equal(auth[auth.length - 1].v.userId, 'user-b', 'non-token fields preserved');
  } finally {
    try { db.close(); } catch (_) { /* ignore */ }
  }
});

test('safeMessage carries honest copy for REVOKED / EPOCH_STALE / team_internal_error', () => {
  const { safeMessage, teamError, TEAM_ERROR_CODES } = require('../electron/team/error-codes');
  assert.match(safeMessage(teamError(TEAM_ERROR_CODES.REVOKED)), /Access revoked/);
  assert.match(safeMessage(teamError(TEAM_ERROR_CODES.EPOCH_STALE)), /encryption key/);
  assert.match(safeMessage(new Error('anything uncoded')), /went wrong talking to the team relay/i);
});
