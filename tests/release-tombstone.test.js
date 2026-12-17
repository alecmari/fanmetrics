'use strict';

// Release-tombstone regression tests (migration 014).
//
// Two behaviours, end-to-end against a temp DB:
//   1. deleteReleases (the Health "fix bad data" path) records a tombstone in
//      deleted_releases for every removed release, keyed by its normalized title
//      and the canonical platform key(s) it carried data on.
//   2. The extension/collector ingest path (sync-import) SKIPS a tombstoned title
//      on re-sync — so deleting a mis-attributed Apple Music / Pandora release
//      actually sticks instead of being resurrected by the next dashboard sync.
//
// Deterministic: capturedAt values are hardcoded literals, never the wall clock.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'release-tombstone-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const {
  upsertRelease,
  upsertReleaseMetricPoint,
  tombstoneRelease,
  isReleaseTombstoned,
  listReleaseTombstones,
} = require('../electron/v2/write-models/releases');
const { deleteReleases } = require('../electron/v2/write-models/data-fixes');
const { buildSyncPreview, commitSyncImport } = require('../electron/sync-import');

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

function makeAccount(suffix, name) {
  const id = `acc-tomb-${suffix}`;
  upsertAccount({ id, name: name || `Tombstone Account ${suffix}` });
  return id;
}

function makeReleaseWithPoint(accountId, title, platformKey) {
  const id = crypto.randomUUID();
  const now = new Date().toISOString();
  upsertRelease({ id, accountId, title, canonicalKey: `title:${title.toLowerCase()}`, createdAt: now, updatedAt: now });
  if (platformKey) {
    upsertReleaseMetricPoint({ releaseId: id, platformKey, capturedAt: '2026-06-08', streams: 100 });
  }
  return id;
}

// ── write-model: tombstoneRelease / isReleaseTombstoned ─────────────────────────

test('tombstoneRelease + isReleaseTombstoned: exact (title, platform) match', () => {
  freshDb();
  const accountId = makeAccount('wm');

  const res = tombstoneRelease({ accountId, title: 'Waiting For Tonight', platformKey: 'applemusic' });
  assert.equal(res.ok, true);
  assert.equal(res.inserted, true);
  assert.equal(res.normalizedTitle, 'waiting for tonight');

  assert.equal(isReleaseTombstoned({ accountId, title: 'Waiting For Tonight', platformKey: 'applemusic' }), true);
  // Normalization is shared — a punctuation/casing variant still matches.
  assert.equal(isReleaseTombstoned({ accountId, title: 'waiting  for   tonight!', platformKey: 'applemusic' }), true);
  // Different platform → not blocked (platform-scoped tombstone).
  assert.equal(isReleaseTombstoned({ accountId, title: 'Waiting For Tonight', platformKey: 'spotify' }), false);
  // Different title → not blocked.
  assert.equal(isReleaseTombstoned({ accountId, title: 'Some Other Song', platformKey: 'applemusic' }), false);
});

test('tombstoneRelease: wildcard platform blocks every platform', () => {
  freshDb();
  const accountId = makeAccount('wild');
  tombstoneRelease({ accountId, title: 'Blue', platformKey: '*' });

  assert.equal(isReleaseTombstoned({ accountId, title: 'Blue', platformKey: 'pandora' }), true);
  assert.equal(isReleaseTombstoned({ accountId, title: 'Blue', platformKey: 'applemusic' }), true);
  assert.equal(isReleaseTombstoned({ accountId, title: 'Blue', platformKey: 'spotify' }), true);
});

test('tombstoneRelease: idempotent (ON CONFLICT DO NOTHING)', () => {
  freshDb();
  const accountId = makeAccount('idem');
  const first  = tombstoneRelease({ accountId, title: 'Distance', platformKey: 'pandora' });
  const second = tombstoneRelease({ accountId, title: 'Distance', platformKey: 'pandora' });
  assert.equal(first.inserted, true,  'first write inserts');
  assert.equal(second.inserted, false, 're-tombstone is a no-op, not a duplicate');
  assert.equal(listReleaseTombstones({ accountId }).length, 1);
});

test('isReleaseTombstoned: scoped per account', () => {
  freshDb();
  const a = makeAccount('a');
  const b = makeAccount('b');
  tombstoneRelease({ accountId: a, title: 'Blue', platformKey: 'pandora' });
  assert.equal(isReleaseTombstoned({ accountId: a, title: 'Blue', platformKey: 'pandora' }), true);
  assert.equal(isReleaseTombstoned({ accountId: b, title: 'Blue', platformKey: 'pandora' }), false,
    'a tombstone for account A must not block account B');
});

// ── deleteReleases writes tombstones derived from the release's metric points ────

test('deleteReleases: writes a tombstone keyed by title + the platform it had data on', async () => {
  freshDb();
  const accountId = makeAccount('del-apple');
  const relId = makeReleaseWithPoint(accountId, 'Waiting For Tonight', 'applemusic');

  const result = await deleteReleases({ accountId, releaseIds: [relId] });
  assert.equal(result.ok, true);
  assert.equal(result.removedReleases, 1);
  assert.equal(result.tombstoned, 1, 'one (release × platform) tombstone written');

  // The release is gone…
  assert.equal(getDb().prepare('SELECT id FROM releases WHERE id=?').get(relId), undefined);
  // …and a tombstone records its title for the applemusic platform.
  assert.equal(isReleaseTombstoned({ accountId, title: 'Waiting For Tonight', platformKey: 'applemusic' }), true);
  const rows = listReleaseTombstones({ accountId });
  assert.equal(rows.length, 1);
  assert.equal(rows[0].platform_key, 'applemusic');
  assert.equal(rows[0].normalized_title, 'waiting for tonight');
  assert.equal(rows[0].original_title, 'Waiting For Tonight');
});

test('deleteReleases: a release with no metric points is tombstoned with the "*" wildcard', async () => {
  freshDb();
  const accountId = makeAccount('del-nopoints');
  const relId = makeReleaseWithPoint(accountId, 'Orphan Title', null); // no metric point

  const result = await deleteReleases({ accountId, releaseIds: [relId] });
  assert.equal(result.ok, true);
  assert.equal(result.tombstoned, 1);
  const rows = listReleaseTombstones({ accountId });
  assert.equal(rows[0].platform_key, '*', 'no provenance → wildcard tombstone');
  // Wildcard blocks any platform.
  assert.equal(isReleaseTombstoned({ accountId, title: 'Orphan Title', platformKey: 'spotify' }), true);
});

test('deleteReleases: a release with points on two platforms tombstones both', async () => {
  freshDb();
  const accountId = makeAccount('del-multi');
  const relId = makeReleaseWithPoint(accountId, 'Crossover', 'applemusic');
  upsertReleaseMetricPoint({ releaseId: relId, platformKey: 'spotify', capturedAt: '2026-06-08', streams: 50 });

  const result = await deleteReleases({ accountId, releaseIds: [relId] });
  assert.equal(result.tombstoned, 2, 'one tombstone per distinct platform key');
  assert.equal(isReleaseTombstoned({ accountId, title: 'Crossover', platformKey: 'applemusic' }), true);
  assert.equal(isReleaseTombstoned({ accountId, title: 'Crossover', platformKey: 'spotify' }), true);
});

// ── the resurrection scenario, end-to-end through sync-import ────────────────────

const ACCOUNT_NAME = 'Test Artist';

// An Apple Music collector payload (platform='apple' → metric platform 'applemusic').
function applePayload(capturedAt, titles) {
  return {
    platform: 'apple',
    kind: 'streaming',
    artistRef: { id: 'ami:identity:abc', name: ACCOUNT_NAME }, // matches the account
    capturedAt,
    period: { label: 'l28' },
    releases: titles.map((title) => ({ title, isrc: null, allTimeStreams: 1234, last7dStreams: 12, signals: {} })),
  };
}

test('sync-import: a deleted Apple release is NOT resurrected by the next sync', async () => {
  freshDb();
  const accountId = makeAccount('resurrect', ACCOUNT_NAME);

  // 1. First sync brings in the (mis-attributed) release "Waiting For Tonight".
  const day1 = applePayload('2026-06-08', ['Waiting For Tonight']);
  const prev1 = buildSyncPreview(accountId, day1);
  assert.ok(prev1.ok && prev1.token, 'first preview ok with token');
  assert.equal(prev1.preview.newReleases, 1);
  const commit1 = commitSyncImport(accountId, prev1.token);
  assert.ok(commit1.ok);
  const relId = getDb().prepare('SELECT id FROM releases WHERE account_id=? AND title=?')
    .get(accountId, 'Waiting For Tonight').id;
  assert.ok(relId, 'release landed after first sync');

  // 2. User deletes it via the Health data-fix path → tombstone (applemusic).
  const del = await deleteReleases({ accountId, releaseIds: [relId] });
  assert.equal(del.ok, true);
  assert.equal(del.tombstoned, 1);

  // 3. A LATER sync (new capturedAt → new payload hash, so NOT short-circuited by
  //    file-hash idempotency) still shows the bad title plus a legit new one.
  const day2 = applePayload('2026-06-15', ['Waiting For Tonight', 'Real Song']);
  const prev2 = buildSyncPreview(accountId, day2);
  assert.ok(prev2.ok && prev2.token, 'second preview ok (different hash, not already-imported)');
  assert.equal(prev2.preview.tombstoneSkipped, 1, 'preview flags the tombstoned title as skipped');
  assert.equal(prev2.preview.newReleases, 1, 'only the legit "Real Song" counts as new');

  const commit2 = commitSyncImport(accountId, prev2.token);
  assert.ok(commit2.ok);
  assert.equal(commit2.detail.tombstoneSkipped, 1, 'commit skipped the tombstoned title');

  // 4. The discography has "Real Song" but NEVER resurrects "Waiting For Tonight".
  const titles = getDb().prepare('SELECT title FROM releases WHERE account_id=? ORDER BY title').all(accountId)
    .map((r) => r.title);
  assert.deepEqual(titles, ['Real Song']);
});

test('sync-import: a non-tombstoned title imports normally (guard is targeted)', async () => {
  freshDb();
  const accountId = makeAccount('clean', ACCOUNT_NAME);
  // Tombstone an unrelated title so the table is non-empty.
  tombstoneRelease({ accountId, title: 'Some Banned Title', platformKey: 'applemusic' });

  const payload = applePayload('2026-06-08', ['A Perfectly Good Song']);
  const prev = buildSyncPreview(accountId, payload);
  assert.equal(prev.preview.tombstoneSkipped, undefined, 'no skip when nothing matches');
  assert.equal(prev.preview.newReleases, 1);
  const commit = commitSyncImport(accountId, prev.token);
  assert.ok(commit.ok);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM releases WHERE account_id=?').get(accountId).n, 1);
});
