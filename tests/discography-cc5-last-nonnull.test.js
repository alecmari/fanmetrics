'use strict';

// CC-5 — aux metric columns (saves / playlist_adds / shazams / purchases) must
// read the most-recent NON-NULL value across a release's points, not just the
// latest row. A capture session that observed no engagement window writes null
// aux columns (honest "no reading", e.g. a streams-only refresh) — the latest
// row must not drop a value an earlier point recorded. The `streams` column was
// already walk-protected (the anchorIdx loop); the asymmetry was the bug.
//
// Covers both fix sites in loadReleaseDetail: the per-platform `table` and the
// `signals` builder.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'cc5-lastnonnull-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');
const { upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `cc5-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();
const A1 = 'aaaaaaaa-0000-0000-0000-0000000c5001';
const R1 = 'rrrrrrrr-0000-0000-0000-0000000c5001';

function seedAccount(db, id, name) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
    .run(id, name, null, NOW, NOW);
}
function seedRelease(db, id, accountId, title) {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', '2026-04-01', ?, '{}', ?, ?)
  `).run(id, accountId, title, `title:${id}`, NOW, NOW);
}

// Seed a release where the NEWEST capture per platform has null aux columns,
// but an earlier capture recorded real values.
function seedRelease_latestNullAux() {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Big Single');

  // spotify: an even-older value (100) then a newer real value (200) then a
  // streams-only refresh (null aux). Last-non-null must be 200 (not the oldest
  // 100, and NOT null).
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: '2026-04-01T00:00:00.000Z', streams: 800, saves: 100, playlistAdds: 5 });
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: '2026-04-08T00:00:00.000Z', streams: 1000, saves: 200, playlistAdds: 15 });
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'spotify', capturedAt: '2026-04-15T00:00:00.000Z', streams: 1500 /* no saves/playlists this session */ });

  // apple: shazams + purchases recorded in the first capture, latest is streams-only.
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'applemusic', capturedAt: '2026-04-01T00:00:00.000Z', streams: 3000, shazams: 412, purchases: 50 });
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'applemusic', capturedAt: '2026-04-15T00:00:00.000Z', streams: 3500 });

  // amazon: streams-only the whole time — aux must stay honestly null.
  upsertReleaseMetricPoint({ releaseId: R1, platformKey: 'amazon', capturedAt: '2026-04-10T00:00:00.000Z', streams: 500 });

  return loadReleaseDetail(A1, R1);
}

test('CC-5 table: aux columns walk back to the last NON-NULL reading (not the null latest)', () => {
  const detail = seedRelease_latestNullAux();
  const sp = detail.table.find((r) => r.platformKey === 'spotify');
  assert.ok(sp, 'spotify table row present');
  assert.equal(sp.total, 1500, 'streams anchor = latest non-null streams');
  assert.equal(sp.saves, 200, 'saves = most-recent non-null (200), not null and not the oldest 100');
  assert.equal(sp.playlists, 15, 'playlist_adds = most-recent non-null (15)');

  const ap = detail.table.find((r) => r.platformKey === 'applemusic');
  assert.ok(ap, 'apple table row present');
  assert.equal(ap.shazams, 412, 'shazams retained from earlier capture');
  assert.equal(ap.purchases, 50, 'purchases retained from earlier capture');
});

test('CC-5 table: a platform that NEVER recorded an aux value stays honestly null', () => {
  const detail = seedRelease_latestNullAux();
  const az = detail.table.find((r) => r.platformKey === 'amazon');
  assert.ok(az, 'amazon table row present');
  assert.equal(az.saves, null, 'never-set saves stays null (no fabrication)');
  assert.equal(az.shazams, null, 'never-set shazams stays null');
});

test('CC-5 totalRow: aux sums include the walked-back values', () => {
  const detail = seedRelease_latestNullAux();
  // saves only on spotify (200); shazams only on apple (412); purchases apple (50).
  assert.equal(detail.total.saves, 200, 'roll-up saves sums the recovered value');
  assert.equal(detail.total.shazams, 412, 'roll-up shazams sums the recovered value');
  assert.equal(detail.total.purchases, 50, 'roll-up purchases sums the recovered value');
});

test('CC-5 signals: column-backed metrics use last-non-null, not the null latest', () => {
  const detail = seedRelease_latestNullAux();

  const sp = detail.signals.find((s) => s.platformKey === 'spotify');
  assert.ok(sp, 'spotify signal present (would be dropped pre-CC-5: latest saves null)');
  const saves = sp.metrics.find((m) => m.key === 'saves');
  assert.ok(saves, 'saves metric present');
  assert.equal(saves.value, 200, 'saves value = last non-null');
  const playlistAdds = sp.metrics.find((m) => m.key === 'playlistAdds');
  assert.equal(playlistAdds.value, 15, 'playlistAdds value = last non-null');

  const ap = detail.signals.find((s) => s.platformKey === 'apple');
  assert.ok(ap, 'apple signal present');
  const shazams = ap.metrics.find((m) => m.key === 'shazams');
  assert.ok(shazams, 'shazams metric present (not dropped by null latest)');
  assert.equal(shazams.value, 412);
  const purchases = ap.metrics.find((m) => m.key === 'purchases');
  assert.equal(purchases.value, 50);
});

test('CC-5 signals: a base with no aux ever recorded is excluded (no fabricated 0)', () => {
  const detail = seedRelease_latestNullAux();
  // amazon has streams only and no payload signals → no metrics → excluded.
  const az = detail.signals.find((s) => s.platformKey === 'amazon');
  assert.equal(az, undefined, 'amazon excluded from signals (honest empty)');
});
