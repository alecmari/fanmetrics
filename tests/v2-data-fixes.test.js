'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-data-fixes-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertRelease, upsertReleaseMetricPoint, upsertReleaseTrack } = require('../electron/v2/write-models/releases');
const { upsertPitchSubmission } = require('../electron/v2/write-models/pitches');
const { backupDatabase, listBackups } = require('../electron/v2/db/backup');
const { deleteReleases, deletePitchRows, reassignPitchRows } = require('../electron/v2/write-models/data-fixes');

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

// ── Fixture helpers ───────────────────────────────────────────────────────────

function makeAccount(suffix) {
  const id = `acc-df-${suffix}`;
  upsertAccount({ id, name: `DataFix Account ${suffix}` });
  return id;
}

function makeRelease(accountId, title, opts = {}) {
  const id = opts.id || crypto.randomUUID();
  const now = new Date().toISOString();
  upsertRelease({ id, accountId, title, canonicalKey: `title:${title}`, createdAt: now, updatedAt: now });
  return id;
}

function makeMetricPoint(releaseId, platformKey = 'spotify', n = 1) {
  // Use distinct captured_at values to avoid the UNIQUE constraint
  for (let i = 0; i < n; i++) {
    const ts = new Date(Date.now() - i * 86400000).toISOString();
    upsertReleaseMetricPoint({ releaseId, platformKey, capturedAt: ts, streams: 100 * (i + 1) });
  }
}

function makeTrack(releaseId, isrc = null) {
  const id = crypto.randomUUID();
  upsertReleaseTrack({ id, releaseId, title: 'Track', isrc, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() });
  return id;
}

function makePitch(accountId, suffix) {
  // Returns the integer rowid inserted.
  upsertPitchSubmission({
    accountId,
    platformKey: 'spotify',
    status: 'pending',
    curatorName: `curator-${suffix}`,
    trackTitle: `track-${suffix}`,
    datePitched: `2026-01-${String(suffix).padStart(2, '0')}`,
  });
  // The rowid is the last inserted id — look it up.
  const row = getDb().prepare(
    `SELECT id FROM pitch_submissions WHERE account_id = ? AND curator_name = ?`
  ).get(accountId, `curator-${suffix}`);
  return row ? row.id : null;
}

// ── backup.js tests ───────────────────────────────────────────────────────────

test('backupDatabase: creates a backup file on disk and returns { ok, path }', async () => {
  freshDb();
  makeAccount('bk1');

  const result = await backupDatabase('test-backup');
  assert.equal(result.ok, true, 'backup should succeed');
  assert.ok(typeof result.path === 'string' && result.path.length > 0, 'path should be a non-empty string');
  assert.ok(fs.existsSync(result.path), 'backup file should exist on disk');
  assert.ok(result.path.endsWith('.sqlite'), 'backup file should have .sqlite extension');
  assert.ok(path.basename(result.path).includes('test-backup'), 'tag should appear in filename');
});

test('backupDatabase: returns { ok:false, code:"no-db" } when DB not initialized', async () => {
  closeDatabase(); // ensure no DB open
  const result = await backupDatabase('no-db-test');
  assert.equal(result.ok, false);
  assert.equal(result.code, 'no-db');
  // Re-open for subsequent tests
  freshDb();
});

test('backupDatabase: prunes to newest 10 backups when >10 exist', async () => {
  freshDb();
  makeAccount('bk-prune');

  // Create 12 backups with distinct tags (the timestamp part includes seconds,
  // so rapid consecutive calls may share a timestamp — use distinct tags to
  // ensure 12 distinct filenames even if called within the same second).
  for (let i = 0; i < 12; i++) {
    // Inject a counter into the tag to guarantee 12 distinct filenames.
    const uniqueTag = `prune-tag-${String(i).padStart(2, '0')}`;
    const result = await backupDatabase(uniqueTag);
    assert.equal(result.ok, true, `backup ${i} should succeed`);
  }

  const backups = listBackups();
  assert.ok(backups !== null, 'listBackups should return an array');
  // fix16 backup-migrate-r1-1: the generic cap governs only the classes without
  // a keep rule of their own; pre-migration / pre-repair copies the boot took
  // are kept by their own rules and do not count here.
  const generic = backups.filter((b) => /-prune-tag-\d{2}(-\d{4})?\.sqlite$/.test(b.path));
  assert.equal(generic.length, 10, `should keep exactly the newest 10 generic backups after pruning, got ${generic.length}`);
  assert.ok(generic.every((b) => !/prune-tag-0[01](-\d{4})?\.sqlite$/.test(b.path)), 'the two oldest generic backups are the ones pruned');
});

test('listBackups: returns entries newest-first with size and createdAt', async () => {
  freshDb();
  makeAccount('bk-list');

  const r1 = await backupDatabase('list-a');
  const r2 = await backupDatabase('list-b');
  assert.equal(r1.ok, true);
  assert.equal(r2.ok, true);

  const backups = listBackups();
  assert.ok(Array.isArray(backups), 'listBackups should return an array');
  assert.ok(backups.length >= 1, 'should have at least 1 backup');
  for (const entry of backups) {
    assert.ok(typeof entry.path === 'string', 'path should be a string');
    assert.ok(typeof entry.size === 'number', 'size should be a number');
    assert.ok(entry.size > 0, 'backup file should have positive size');
    assert.ok(entry.createdAt instanceof Date, 'createdAt should be a Date');
  }
});

test('listBackups: returns [] when no backups directory exists yet', async () => {
  // Use a fresh DB that has never had a backup run.
  freshDb();
  // Remove the backups dir if it exists.
  const db = getDb();
  const row = db.prepare('PRAGMA database_list').get();
  if (row && row.file) {
    const backupsDir = path.join(path.dirname(row.file), 'backups');
    if (fs.existsSync(backupsDir)) {
      fs.rmSync(backupsDir, { recursive: true, force: true });
    }
  }
  const backups = listBackups();
  // Should return either [] or null (depends on DB state), not throw.
  assert.ok(backups === null || Array.isArray(backups), 'listBackups should not throw');
  if (Array.isArray(backups)) {
    assert.equal(backups.length, 0, 'should have 0 backups in an empty directory');
  }
});

// ── deleteReleases — happy path ───────────────────────────────────────────────

test('deleteReleases: removes release + cascade metric_points + cascade tracks', async () => {
  freshDb();
  const accountId = makeAccount('dr1');

  const relId = makeRelease(accountId, 'Delete Me');
  makeMetricPoint(relId, 'spotify', 3);
  makeTrack(relId, 'ISRC-001');

  // Confirm rows exist
  const pointsBefore = getDb().prepare('SELECT COUNT(*) AS n FROM release_metric_points WHERE release_id = ?').get(relId).n;
  const tracksBefore = getDb().prepare('SELECT COUNT(*) AS n FROM release_tracks WHERE release_id = ?').get(relId).n;
  assert.equal(pointsBefore, 3, 'should have 3 metric points before delete');
  assert.equal(tracksBefore, 1, 'should have 1 track before delete');

  const result = await deleteReleases({ accountId, releaseIds: [relId] });
  assert.equal(result.ok, true, 'deleteReleases should succeed');
  assert.equal(result.removedReleases, 1);
  assert.equal(result.removedPoints, 3);

  // Confirm cascade
  const relRow = getDb().prepare('SELECT id FROM releases WHERE id = ?').get(relId);
  assert.equal(relRow, undefined, 'release row should be gone');
  const pointsAfter = getDb().prepare('SELECT COUNT(*) AS n FROM release_metric_points WHERE release_id = ?').get(relId).n;
  assert.equal(pointsAfter, 0, 'metric points should cascade-delete');
  const tracksAfter = getDb().prepare('SELECT COUNT(*) AS n FROM release_tracks WHERE release_id = ?').get(relId).n;
  assert.equal(tracksAfter, 0, 'tracks should cascade-delete');

  // Backup file should have been created
  const backups = listBackups();
  assert.ok(backups && backups.length > 0, 'backup should exist after deleteReleases');
});

test('deleteReleases: bulk delete returns correct counts', async () => {
  freshDb();
  const accountId = makeAccount('dr2');

  const ids = [];
  for (let i = 0; i < 3; i++) {
    const id = makeRelease(accountId, `Bulk Release ${i}`);
    makeMetricPoint(id, 'spotify', 2);
    ids.push(id);
  }

  const result = await deleteReleases({ accountId, releaseIds: ids });
  assert.equal(result.ok, true);
  assert.equal(result.removedReleases, 3);
  assert.equal(result.removedPoints, 6);

  const remaining = getDb().prepare(`SELECT id FROM releases WHERE id IN (${ids.map(() => '?').join(',')})`)
    .all(...ids);
  assert.equal(remaining.length, 0, 'all three releases should be gone');
});

test('deleteReleases: group-membership track stubs are explicitly removed', async () => {
  freshDb();
  const accountId = makeAccount('dr-group');

  // Create a "member" release and a "group" parent release.
  const memberId = makeRelease(accountId, 'Member Track');
  const groupId  = makeRelease(accountId, 'Group Parent');

  // Simulate a group membership stub: a release_tracks row owned by the GROUP
  // release, with payload_json.member_release_id pointing at the member.
  const now = new Date().toISOString();
  getDb().prepare(`
    INSERT INTO release_tracks (id, release_id, title, isrc, track_number, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    crypto.randomUUID(), groupId, 'Member Track', null, 1,
    JSON.stringify({ member_release_id: memberId }),
    now, now
  );

  const stubsBefore = getDb().prepare(
    `SELECT id FROM release_tracks WHERE release_id = ? AND json_extract(payload_json, '$.member_release_id') = ?`
  ).all(groupId, memberId);
  assert.equal(stubsBefore.length, 1, 'group membership stub should exist');

  // Delete the MEMBER release — group stub should be cleaned up.
  const result = await deleteReleases({ accountId, releaseIds: [memberId] });
  assert.equal(result.ok, true);
  assert.equal(result.removedReleases, 1);

  const stubsAfter = getDb().prepare(
    `SELECT id FROM release_tracks WHERE json_extract(payload_json, '$.member_release_id') = ?`
  ).all(memberId);
  assert.equal(stubsAfter.length, 0, 'group membership stubs should be removed when member is deleted');

  // Group release itself should still exist
  const groupRow = getDb().prepare('SELECT id FROM releases WHERE id = ?').get(groupId);
  assert.ok(groupRow, 'group release should still exist');
});

// ── deleteReleases — guards ───────────────────────────────────────────────────

test('deleteReleases: wrong-account returns { ok:false, code:"wrong-account" }', async () => {
  freshDb();
  const ownerAccountId = makeAccount('dr-own');
  const otherAccountId = makeAccount('dr-other');
  const relId = makeRelease(ownerAccountId, 'Owned Release');

  const result = await deleteReleases({ accountId: otherAccountId, releaseIds: [relId] });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'wrong-account', 'should reject with wrong-account');

  // Release should still exist
  const row = getDb().prepare('SELECT id FROM releases WHERE id = ?').get(relId);
  assert.ok(row, 'release should still exist after wrong-account rejection');
});

test('deleteReleases: missing id returns { ok:false, code:"not-found" }', async () => {
  freshDb();
  const accountId = makeAccount('dr-missing');

  const result = await deleteReleases({ accountId, releaseIds: ['nonexistent-id'] });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'not-found');
});

test('deleteReleases: missing account returns { ok:false, code:"not-found" }', async () => {
  freshDb();
  const result = await deleteReleases({ accountId: 'no-such-account', releaseIds: ['some-id'] });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'not-found');
});

// ── deleteReleases — atomicity ────────────────────────────────────────────────

test('deleteReleases: transaction atomicity — mixed valid+invalid batch deletes NOTHING', async () => {
  freshDb();
  const accountId = makeAccount('dr-atom');
  const goodId = makeRelease(accountId, 'Good Release Atom');
  makeMetricPoint(goodId, 'spotify', 1);

  // Mix a valid id with a nonexistent id — guards catch this before the txn,
  // so nothing should be deleted.
  const result = await deleteReleases({ accountId, releaseIds: [goodId, 'bad-id-does-not-exist'] });
  assert.equal(result.ok, false, 'should fail due to missing id');

  // The good release must still be intact.
  const row = getDb().prepare('SELECT id FROM releases WHERE id = ?').get(goodId);
  assert.ok(row, 'good release should still exist after atomic rejection');
  const pointCount = getDb().prepare('SELECT COUNT(*) AS n FROM release_metric_points WHERE release_id = ?').get(goodId).n;
  assert.equal(pointCount, 1, 'metric point should still exist');
});

// ── deletePitchRows — happy path ──────────────────────────────────────────────

test('deletePitchRows: removes pitch rows and returns correct count', async () => {
  freshDb();
  const accountId = makeAccount('dp1');

  const id1 = makePitch(accountId, 1);
  const id2 = makePitch(accountId, 2);
  assert.ok(id1 !== null && id2 !== null, 'fixture pitches should be inserted');

  const result = await deletePitchRows({ accountId, pitchIds: [id1, id2] });
  assert.equal(result.ok, true);
  assert.equal(result.removed, 2);

  const remaining = getDb().prepare('SELECT id FROM pitch_submissions WHERE account_id = ?').all(accountId);
  assert.equal(remaining.length, 0, 'all pitch rows should be removed');
});

test('deletePitchRows: single pitch delete', async () => {
  freshDb();
  const accountId = makeAccount('dp2');
  const id1 = makePitch(accountId, 1);
  const id2 = makePitch(accountId, 2);

  const result = await deletePitchRows({ accountId, pitchIds: [id1] });
  assert.equal(result.ok, true);
  assert.equal(result.removed, 1);

  const remaining = getDb().prepare('SELECT id FROM pitch_submissions WHERE account_id = ?').all(accountId);
  assert.equal(remaining.length, 1, 'second pitch should still exist');
  assert.equal(remaining[0].id, id2);
});

// ── deletePitchRows — guards ──────────────────────────────────────────────────

test('deletePitchRows: wrong-account returns { ok:false, code:"wrong-account" }', async () => {
  freshDb();
  const ownerAccountId = makeAccount('dp-own');
  const otherAccountId = makeAccount('dp-other');
  const pitchId = makePitch(ownerAccountId, 1);

  const result = await deletePitchRows({ accountId: otherAccountId, pitchIds: [pitchId] });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'wrong-account');

  // Row should still exist
  const row = getDb().prepare('SELECT id FROM pitch_submissions WHERE id = ?').get(pitchId);
  assert.ok(row, 'pitch row should still exist after wrong-account rejection');
});

test('deletePitchRows: missing id returns { ok:false, code:"not-found" }', async () => {
  freshDb();
  const accountId = makeAccount('dp-missing');
  const result = await deletePitchRows({ accountId, pitchIds: [99999] });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'not-found');
});

test('deletePitchRows: missing account returns { ok:false, code:"not-found" }', async () => {
  freshDb();
  const result = await deletePitchRows({ accountId: 'no-such-account', pitchIds: [1] });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'not-found');
});

// ── deletePitchRows — atomicity ───────────────────────────────────────────────

test('deletePitchRows: mixed valid+invalid ids rejects before txn — NOTHING deleted', async () => {
  freshDb();
  const accountId = makeAccount('dp-atom');
  const goodId = makePitch(accountId, 1);

  const result = await deletePitchRows({ accountId, pitchIds: [goodId, 99999] });
  assert.equal(result.ok, false);

  const row = getDb().prepare('SELECT id FROM pitch_submissions WHERE id = ?').get(goodId);
  assert.ok(row, 'valid pitch row must survive after partial-batch rejection');
});

// ── reassignPitchRows — happy path ────────────────────────────────────────────

test('reassignPitchRows: moves pitch rows to the target account', async () => {
  freshDb();
  const fromAccountId = makeAccount('rp-from');
  const toAccountId   = makeAccount('rp-to');

  const id1 = makePitch(fromAccountId, 1);
  const id2 = makePitch(fromAccountId, 2);

  const result = await reassignPitchRows({ fromAccountId, toAccountId, pitchIds: [id1, id2] });
  assert.equal(result.ok, true);
  assert.equal(result.moved, 2);

  // Rows now belong to toAccountId
  const movedRows = getDb().prepare(
    'SELECT id, account_id FROM pitch_submissions WHERE id IN (?, ?)'
  ).all(id1, id2);
  for (const row of movedRows) {
    assert.equal(row.account_id, toAccountId, 'row should now belong to toAccountId');
  }

  // From account should have no pitches
  const fromRows = getDb().prepare('SELECT id FROM pitch_submissions WHERE account_id = ?').all(fromAccountId);
  assert.equal(fromRows.length, 0, 'fromAccount should have no pitches after reassign');
});

// ── reassignPitchRows — guards ────────────────────────────────────────────────

test('reassignPitchRows: wrong-account rows return { ok:false, code:"wrong-account" }', async () => {
  freshDb();
  const ownerAccountId = makeAccount('rp-own');
  const otherAccountId = makeAccount('rp-other');
  const destAccountId  = makeAccount('rp-dest');
  const pitchId = makePitch(ownerAccountId, 1);

  const result = await reassignPitchRows({
    fromAccountId: otherAccountId,
    toAccountId: destAccountId,
    pitchIds: [pitchId],
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'wrong-account');

  // Row should still belong to ownerAccountId
  const row = getDb().prepare('SELECT account_id FROM pitch_submissions WHERE id = ?').get(pitchId);
  assert.equal(row.account_id, ownerAccountId, 'row should still belong to original owner');
});

test('reassignPitchRows: nonexistent fromAccountId returns { ok:false, code:"not-found" }', async () => {
  freshDb();
  const toAccountId = makeAccount('rp-to-nf');
  const result = await reassignPitchRows({
    fromAccountId: 'no-such',
    toAccountId,
    pitchIds: [1],
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'not-found');
});

test('reassignPitchRows: nonexistent toAccountId returns { ok:false, code:"not-found" }', async () => {
  freshDb();
  const fromAccountId = makeAccount('rp-from-nf');
  const pitchId = makePitch(fromAccountId, 1);
  const result = await reassignPitchRows({
    fromAccountId,
    toAccountId: 'no-such',
    pitchIds: [pitchId],
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'not-found');

  // Row should still exist and still belong to fromAccount
  const row = getDb().prepare('SELECT account_id FROM pitch_submissions WHERE id = ?').get(pitchId);
  assert.equal(row.account_id, fromAccountId, 'row should still belong to fromAccount');
});

test('reassignPitchRows: missing pitch id returns { ok:false, code:"not-found" }', async () => {
  freshDb();
  const fromAccountId = makeAccount('rp-pid-nf');
  const toAccountId   = makeAccount('rp-to-pid-nf');
  const result = await reassignPitchRows({
    fromAccountId,
    toAccountId,
    pitchIds: [99999],
  });
  assert.equal(result.ok, false);
  assert.equal(result.code, 'not-found');
});

// ── reassignPitchRows — atomicity ─────────────────────────────────────────────

test('reassignPitchRows: mixed valid+invalid ids rejects before txn — NOTHING moved', async () => {
  freshDb();
  const fromAccountId = makeAccount('rp-atom-from');
  const toAccountId   = makeAccount('rp-atom-to');
  const goodId = makePitch(fromAccountId, 1);

  const result = await reassignPitchRows({
    fromAccountId,
    toAccountId,
    pitchIds: [goodId, 99999],
  });
  assert.equal(result.ok, false);

  // goodId must still belong to fromAccount
  const row = getDb().prepare('SELECT account_id FROM pitch_submissions WHERE id = ?').get(goodId);
  assert.equal(row.account_id, fromAccountId, 'valid row must not be moved after partial-batch rejection');
});
