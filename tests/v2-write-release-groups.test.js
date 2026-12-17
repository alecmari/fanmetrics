'use strict';

// Release-group write model (manual album/EP grouping): create/dissolve
// idempotency, the no-nesting + single-parent guards, membership replacement,
// and the refusal to dissolve a non-group release.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-write-release-groups-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertRelease } = require('../electron/v2/write-models/releases');
const {
  createReleaseGroup,
  setGroupMembers,
  dissolveGroup,
} = require('../electron/v2/write-models/release-groups');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// Seed an account + N single releases; returns their ids.
function seed(accountId, titles) {
  upsertAccount({ id: accountId, name: 'Artist' });
  return titles.map((t) => upsertRelease({
    accountId, title: t, releaseType: 'single', canonicalKey: `title:${t.toLowerCase()}`,
  }).id);
}

test('createReleaseGroup: parent row (payload grouping:manual, group: key) + ordered membership', () => {
  freshDb();
  const [a, b] = seed('acc-1', ['Song A', 'Song B']);

  const res = createReleaseGroup({
    accountId: 'acc-1', title: 'Album X', releaseType: 'album',
    releaseDate: '2026-03-01', memberReleaseIds: [a, b],
  });
  assert.equal(res.ok, true);
  assert.equal(res.memberCount, 2);

  const parent = getDb().prepare('SELECT * FROM releases WHERE id=?').get(res.id);
  assert.equal(parent.account_id, 'acc-1');
  assert.equal(parent.title, 'Album X');
  assert.equal(parent.release_type, 'album');
  assert.equal(parent.release_date, '2026-03-01');
  assert.equal(parent.canonical_key, 'group:album x', 'group: key namespace — never collides with a real release');
  assert.equal(JSON.parse(parent.payload_json).grouping, 'manual');

  const tracks = getDb().prepare(
    'SELECT * FROM release_tracks WHERE release_id=? ORDER BY track_number'
  ).all(res.id);
  assert.equal(tracks.length, 2);
  assert.equal(tracks[0].title, 'Song A');
  assert.equal(tracks[0].track_number, 1);
  assert.equal(JSON.parse(tracks[0].payload_json).member_release_id, a);
  assert.equal(tracks[0].isrc, `local:${a}`, 'title-keyed member gets a synthetic stable isrc key');
  assert.equal(JSON.parse(tracks[1].payload_json).member_release_id, b);
  closeDatabase();
});

test('createReleaseGroup: member with a real ISRC canonical key carries it onto the track row', () => {
  freshDb();
  upsertAccount({ id: 'acc-isrc', name: 'Artist' });
  const a = upsertRelease({ accountId: 'acc-isrc', title: 'A', isrc: 'USX17600366', canonicalKey: 'isrc:USX17600366' }).id;
  const b = upsertRelease({ accountId: 'acc-isrc', title: 'B', canonicalKey: 'title:b' }).id;
  const res = createReleaseGroup({ accountId: 'acc-isrc', title: 'EP', releaseType: 'ep', memberReleaseIds: [a, b] });
  const tracks = getDb().prepare('SELECT * FROM release_tracks WHERE release_id=? ORDER BY track_number').all(res.id);
  assert.equal(tracks[0].isrc, 'USX17600366');
  closeDatabase();
});

test('createReleaseGroup: idempotent — same title re-creates into the SAME parent, membership replaced', () => {
  freshDb();
  const [a, b, c] = seed('acc-2', ['A', 'B', 'C']);

  const r1 = createReleaseGroup({ accountId: 'acc-2', title: 'EP One', releaseType: 'ep', memberReleaseIds: [a, b] });
  const r2 = createReleaseGroup({ accountId: 'acc-2', title: 'EP One', releaseType: 'ep', memberReleaseIds: [a, b, c] });
  assert.equal(r2.id, r1.id, 'same normalized title resolves to the same parent');

  const parents = getDb().prepare(
    "SELECT * FROM releases WHERE account_id='acc-2' AND canonical_key LIKE 'group:%'"
  ).all();
  assert.equal(parents.length, 1, 'no duplicate parent row');

  const tracks = getDb().prepare('SELECT * FROM release_tracks WHERE release_id=?').all(r1.id);
  assert.equal(tracks.length, 3, 'membership wholesale-replaced, not appended');
  closeDatabase();
});

test('createReleaseGroup: guards — two parents, nesting, unknown member, too few', () => {
  freshDb();
  const [a, b, c] = seed('acc-3', ['A', 'B', 'C']);
  const g1 = createReleaseGroup({ accountId: 'acc-3', title: 'First', releaseType: 'album', memberReleaseIds: [a, b] });
  assert.equal(g1.ok, true);

  // A member can never sit inside two parents.
  const dup = createReleaseGroup({ accountId: 'acc-3', title: 'Second', releaseType: 'album', memberReleaseIds: [b, c] });
  assert.deepEqual(dup, { ok: false, code: 'member-already-grouped' });

  // A group can never nest inside another group.
  const nest = createReleaseGroup({ accountId: 'acc-3', title: 'Nest', releaseType: 'album', memberReleaseIds: [g1.id, c] });
  assert.deepEqual(nest, { ok: false, code: 'member-is-group' });

  // Unknown / foreign member ids are rejected outright.
  const unknown = createReleaseGroup({ accountId: 'acc-3', title: 'Ghost', releaseType: 'ep', memberReleaseIds: [c, 'no-such-id'] });
  assert.deepEqual(unknown, { ok: false, code: 'unknown-member' });

  // Fewer than 2 DISTINCT members (dupes collapse) is refused.
  const few = createReleaseGroup({ accountId: 'acc-3', title: 'Solo', releaseType: 'ep', memberReleaseIds: [c, c] });
  assert.deepEqual(few, { ok: false, code: 'too-few-members' });
  closeDatabase();
});

test('createReleaseGroup: cross-account member is unknown (account scoping)', () => {
  freshDb();
  const [a, b] = seed('acc-4', ['A', 'B']);
  const [x] = seed('acc-5', ['X', 'Y']);
  const res = createReleaseGroup({ accountId: 'acc-4', title: 'Mix', releaseType: 'album', memberReleaseIds: [a, x] });
  assert.deepEqual(res, { ok: false, code: 'unknown-member' });
  // And the failed create left no parent/membership rows behind.
  const parents = getDb().prepare("SELECT COUNT(*) c FROM releases WHERE account_id='acc-4' AND canonical_key LIKE 'group:%'").get();
  assert.equal(parents.c, 0);
  void b;
  closeDatabase();
});

test('createReleaseGroup: structurally-bad args return null (house convention)', () => {
  freshDb();
  seed('acc-6', ['A', 'B']);
  assert.equal(createReleaseGroup({}), null);
  assert.equal(createReleaseGroup({ accountId: 'acc-6', title: 'T', releaseType: 'single', memberReleaseIds: [] }), null,
    'releaseType must be album|ep');
  assert.equal(createReleaseGroup({ accountId: 'acc-6', title: '', releaseType: 'album', memberReleaseIds: [] }), null);
  closeDatabase();
});

test('setGroupMembers: replaces membership; freed member can be grouped elsewhere; not-a-group guard', () => {
  freshDb();
  const [a, b, c, d] = seed('acc-7', ['A', 'B', 'C', 'D']);
  const g = createReleaseGroup({ accountId: 'acc-7', title: 'G', releaseType: 'album', memberReleaseIds: [a, b] });

  // Keeping an existing member while swapping the other is legal.
  const set = setGroupMembers({ accountId: 'acc-7', groupId: g.id, memberReleaseIds: [a, c] });
  assert.equal(set.ok, true);
  assert.equal(set.memberCount, 2);
  const memberIds = getDb().prepare('SELECT payload_json FROM release_tracks WHERE release_id=? ORDER BY track_number').all(g.id)
    .map((t) => JSON.parse(t.payload_json).member_release_id);
  assert.deepEqual(memberIds, [a, c]);

  // b is free again → groupable into a new parent.
  const g2 = createReleaseGroup({ accountId: 'acc-7', title: 'G2', releaseType: 'ep', memberReleaseIds: [b, d] });
  assert.equal(g2.ok, true);

  // Targeting a non-group release refuses.
  const bad = setGroupMembers({ accountId: 'acc-7', groupId: a, memberReleaseIds: [c, d] });
  assert.deepEqual(bad, { ok: false, code: 'not-a-group' });
  closeDatabase();
});

test('dissolveGroup: deletes parent + membership, members untouched; refuses non-groups', () => {
  freshDb();
  const db = getDb();
  const [a, b] = seed('acc-8', ['A', 'B']);
  const g = createReleaseGroup({ accountId: 'acc-8', title: 'Gone', releaseType: 'album', memberReleaseIds: [a, b] });

  const res = dissolveGroup({ accountId: 'acc-8', groupId: g.id });
  assert.deepEqual(res, { ok: true, removed: true });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM releases WHERE id=?').get(g.id).c, 0, 'parent deleted');
  assert.equal(db.prepare('SELECT COUNT(*) c FROM release_tracks WHERE release_id=?').get(g.id).c, 0, 'membership deleted');
  assert.equal(db.prepare("SELECT COUNT(*) c FROM releases WHERE account_id='acc-8'").get().c, 2, 'members survive');

  // Dissolving a REAL release must refuse — never deletes catalog data.
  const refuse = dissolveGroup({ accountId: 'acc-8', groupId: a });
  assert.deepEqual(refuse, { ok: false, code: 'not-a-group' });
  assert.equal(db.prepare('SELECT COUNT(*) c FROM releases WHERE id=?').get(a).c, 1);

  // Missing id → idempotent no-op.
  assert.deepEqual(dissolveGroup({ accountId: 'acc-8', groupId: 'nope' }), { ok: true, removed: false });
  closeDatabase();
});

test('dissolveGroup: account-scoped — another account cannot dissolve my group', () => {
  freshDb();
  const [a, b] = seed('acc-9', ['A', 'B']);
  upsertAccount({ id: 'acc-10', name: 'Other' });
  const g = createReleaseGroup({ accountId: 'acc-9', title: 'Mine', releaseType: 'ep', memberReleaseIds: [a, b] });

  const res = dissolveGroup({ accountId: 'acc-10', groupId: g.id });
  assert.deepEqual(res, { ok: true, removed: false }, 'foreign group looks missing — nothing deleted');
  assert.equal(getDb().prepare('SELECT COUNT(*) c FROM releases WHERE id=?').get(g.id).c, 1);
  closeDatabase();
});
