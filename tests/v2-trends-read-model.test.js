'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Stub electron and electron-log before importing the db module — the read
// model and the db connection both depend on electron.app.getPath() at boot
// time.
// ---------------------------------------------------------------------------

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v2-trends-read-model-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) { /* electron-log may be transitively required */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadTrends } = require('../electron/v2/read-models/trends-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `trends-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const NOW = '2026-05-25T10:00:00.000Z';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

function seedPlatform(db, accountId, platformKey, basePlatform, opts = {}) {
  db.prepare(`
    INSERT INTO account_platforms
      (account_id, platform_key, base_platform, enabled, label, username, profile_url, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    accountId,
    platformKey,
    basePlatform,
    opts.enabled === false ? 0 : 1,
    opts.label || null,
    opts.username || null,
    opts.profileUrl || null,
    NOW,
    NOW,
  );
}

function seedSnap(db, accountId, platformKey, basePlatform, date, followers, opts = {}) {
  db.prepare(`
    INSERT OR IGNORE INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at,
       followers, monthly_listeners, listeners, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(
    accountId,
    platformKey,
    basePlatform,
    date,
    `${date}T10:00:00.000Z`,
    followers,
    opts.monthlyListeners != null ? opts.monthlyListeners : null,
    opts.listeners != null ? opts.listeners : null,
  );
}

const A1 = '11111111-1111-1111-1111-111111111111';
const A2 = '22222222-2222-2222-2222-222222222222';

test('loadTrends: unknown / archived account returns empty', () => {
  freshDb();
  const out = loadTrends('00000000-0000-0000-0000-000000000000');
  assert.equal(out.artist, null);
  assert.deepEqual(out.platforms, []);
  assert.equal(out.snapshotCount, 0);
  closeDatabase();
});

test('loadTrends: account with no snapshots returns empty platforms', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'No History Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  const out = loadTrends(A1);
  assert.equal(out.artist.id, A1);
  assert.deepEqual(out.platforms, []);
  assert.equal(out.snapshotCount, 0);
  closeDatabase();
});

test('loadTrends: single snapshot returns one point with null changePct', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Solo Snapshot');
  seedPlatform(db, A1, 'instagram', 'instagram', { username: 'soloshot' });
  seedSnap(db, A1, 'instagram', 'instagram', '2026-04-01', 1000);
  const out = loadTrends(A1, { rangeDays: 0 });
  assert.equal(out.platforms.length, 1);
  const p = out.platforms[0];
  assert.equal(p.points.length, 1);
  assert.equal(p.currentValue, 1000);
  assert.equal(p.changePct, null);
  closeDatabase();
});

test('loadTrends: rangeDays filters rows older than window (anchored on latest snapshot)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Range Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2025-01-01', 100);
  seedSnap(db, A1, 'instagram', 'instagram', '2025-12-01', 800);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-01-15', 900);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-02-01', 1000);
  const out = loadTrends(A1, { rangeDays: 30 });
  assert.equal(out.platforms.length, 1);
  const dates = out.platforms[0].points.map((pt) => pt.date);
  // Latest snapshot is 2026-02-01, range = 30d, so window starts 2026-01-02.
  // Both 2026-01-15 and 2026-02-01 should be included; the older two excluded.
  assert.deepEqual(dates, ['2026-01-15', '2026-02-01']);
  assert.equal(out.rangeStart, '2026-01-02');
  assert.equal(out.rangeEnd, '2026-02-01');
  closeDatabase();
});

test('S3 F1: loadTrends honors an explicit endIso anchor instead of always MAX(snapshot_date)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Endiso Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2025-01-01', 100);
  seedSnap(db, A1, 'instagram', 'instagram', '2025-12-01', 800);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-01-15', 900);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-02-01', 1000); // the account's real latest

  // An explicit endIso anchors the window on THAT date instead of the
  // account's latest snapshot (2026-02-01) — the 2026-02-01 point must NOT
  // appear when the caller's window ends earlier.
  const out = loadTrends(A1, { rangeDays: 30, endIso: '2026-01-20' });
  assert.equal(out.rangeEnd, '2026-01-20', 'rangeEnd reflects the override, not MAX(snapshot_date)');
  assert.equal(out.rangeStart, '2025-12-21');
  const dates = out.platforms[0].points.map((pt) => pt.date);
  assert.deepEqual(dates, ['2026-01-15'], 'only points up to the endIso anchor are included');
  closeDatabase();
});

test('S3 F1: loadTrends clamps an endIso override that is AFTER the real latest snapshot (never invents a future window)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Clamp Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2026-01-15', 900);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-02-01', 1000);

  const out = loadTrends(A1, { rangeDays: 30, endIso: '2026-06-01' });
  assert.equal(out.rangeEnd, '2026-02-01', 'clamped down to the real latest snapshot, not the requested future date');
  closeDatabase();
});

test('S3 F1: loadTrends without endIso is byte-identical to the pre-F1 default anchor', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Default Anchor Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2026-01-15', 900);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-02-01', 1000);

  const withoutEndIso = loadTrends(A1, { rangeDays: 30 });
  assert.equal(withoutEndIso.rangeEnd, '2026-02-01', 'absent endIso still anchors on MAX(snapshot_date)');
  closeDatabase();
});

test('loadTrends: rangeDays=0 returns full history', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Full History');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2024-01-01', 50);
  seedSnap(db, A1, 'instagram', 'instagram', '2025-01-01', 500);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-01-01', 5000);
  const out = loadTrends(A1, { rangeDays: 0 });
  assert.equal(out.platforms[0].points.length, 3);
  closeDatabase();
});

test('loadTrends: monthly_listeners is used when followers is null', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Spotify Artist');
  seedPlatform(db, A1, 'spotify', 'spotify');
  // Spotify rows have followers null but monthly_listeners populated.
  seedSnap(db, A1, 'spotify', 'spotify', '2026-04-01', null, { monthlyListeners: 12000 });
  seedSnap(db, A1, 'spotify', 'spotify', '2026-05-01', null, { monthlyListeners: 15000 });
  const out = loadTrends(A1, { rangeDays: 0 });
  assert.equal(out.platforms.length, 1);
  const values = out.platforms[0].points.map((pt) => pt.value);
  assert.deepEqual(values, [12000, 15000]);
  assert.equal(out.platforms[0].currentValue, 15000);
  closeDatabase();
});

test('loadTrends: streaming row with monthly_listeners=0 is skipped, not charted as a 0 dip', () => {
  // Regression: the Spotify scraper used to coerce an absent monthly-listeners
  // value to 0 via `|| 0`, persisting a real 0 row on a failed/omitted scrape.
  // For streaming bases a non-positive listener count is never a real reading,
  // so the read model must skip it rather than chart the impossible V-dip.
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Spotify Zero Dip');
  seedPlatform(db, A1, 'spotify', 'spotify');
  seedSnap(db, A1, 'spotify', 'spotify', '2026-04-01', null, { monthlyListeners: 12000 });
  seedSnap(db, A1, 'spotify', 'spotify', '2026-04-15', null, { monthlyListeners: 0 }); // failed scrape — skipped
  seedSnap(db, A1, 'spotify', 'spotify', '2026-05-01', null, { monthlyListeners: 15000 });
  const out = loadTrends(A1, { rangeDays: 0 });
  assert.equal(out.platforms.length, 1);
  const points = out.platforms[0].points;
  assert.equal(points.length, 2);
  assert.deepEqual(points.map((pt) => pt.date), ['2026-04-01', '2026-05-01']);
  assert.deepEqual(points.map((pt) => pt.value), [12000, 15000]);
  closeDatabase();
});

test('loadTrends: streaming row with absent monthly_listeners yields no point (not a 0)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Spotify Absent');
  seedPlatform(db, A1, 'spotify', 'spotify');
  seedSnap(db, A1, 'spotify', 'spotify', '2026-04-01', null, { monthlyListeners: 12000 });
  seedSnap(db, A1, 'spotify', 'spotify', '2026-04-15', null); // monthly_listeners null/absent — skipped
  seedSnap(db, A1, 'spotify', 'spotify', '2026-05-01', null, { monthlyListeners: 15000 });
  const out = loadTrends(A1, { rangeDays: 0 });
  assert.equal(out.platforms.length, 1);
  const points = out.platforms[0].points;
  assert.equal(points.length, 2);
  assert.deepEqual(points.map((pt) => pt.value), [12000, 15000]);
  // No 0 point ever charted.
  assert.ok(!points.some((pt) => pt.value === 0));
  closeDatabase();
});

test('loadTrends: rows with both followers and monthly_listeners null are skipped', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Mixed Nulls');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2026-04-01', 100);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-04-15', null); // skipped
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', 200);
  const out = loadTrends(A1, { rangeDays: 0 });
  assert.equal(out.platforms[0].points.length, 2);
  assert.deepEqual(
    out.platforms[0].points.map((pt) => pt.date),
    ['2026-04-01', '2026-05-01']
  );
  closeDatabase();
});

test('loadTrends: compound platform key carries through label + username', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Compound Artist');
  seedPlatform(db, A1, 'instagram', 'instagram', { username: 'primary' });
  seedPlatform(db, A1, 'instagram_2', 'instagram', { username: 'secondary' });
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', 100);
  seedSnap(db, A1, 'instagram_2', 'instagram', '2026-05-01', 50);
  const out = loadTrends(A1, { rangeDays: 0 });
  assert.equal(out.platforms.length, 2);
  const byKey = Object.fromEntries(out.platforms.map((p) => [p.platformKey, p]));
  assert.equal(byKey['instagram'].username, 'primary');
  assert.equal(byKey['instagram_2'].username, 'secondary');
  assert.equal(byKey['instagram_2'].basePlatform, 'instagram');
  closeDatabase();
});

test('loadTrends: changePct computed from first→last value in range, percent', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Growth Artist');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  seedSnap(db, A1, 'tiktok', 'tiktok', '2026-04-01', 1000);
  seedSnap(db, A1, 'tiktok', 'tiktok', '2026-04-15', 1100);
  seedSnap(db, A1, 'tiktok', 'tiktok', '2026-05-01', 1300);
  const out = loadTrends(A1, { rangeDays: 0 });
  assert.equal(out.platforms[0].currentValue, 1300);
  // (1300 - 1000) / 1000 = 0.3 → 30.0%
  assert.equal(out.platforms[0].changePct, 30);
  closeDatabase();
});

test('loadTrends: explicit "all" string for rangeDays returns full history', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'All Range');
  seedPlatform(db, A1, 'youtube', 'youtube');
  seedSnap(db, A1, 'youtube', 'youtube', '2024-06-01', 100);
  seedSnap(db, A1, 'youtube', 'youtube', '2026-05-01', 5000);
  const out = loadTrends(A1, { rangeDays: 'all' });
  assert.equal(out.platforms[0].points.length, 2);
  closeDatabase();
});

test('loadTrends: snapshots from a disabled-but-historical platform still surface', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Toggled Off');
  // The user previously tracked twitter then turned it off; the snapshots
  // remain in the table. The chart should still expose them so the history
  // isn't lost; the renderer is free to hide them by default.
  seedPlatform(db, A1, 'twitter', 'twitter', { enabled: false });
  seedSnap(db, A1, 'twitter', 'twitter', '2026-03-01', 5000);
  seedSnap(db, A1, 'twitter', 'twitter', '2026-04-01', 6000);
  const out = loadTrends(A1, { rangeDays: 0 });
  assert.equal(out.platforms.length, 1);
  assert.equal(out.platforms[0].platformKey, 'twitter');
  closeDatabase();
});

test('loadTrends: returns only the requested account', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist One');
  seedAccount(db, A2, 'Artist Two');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A2, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', 1000);
  seedSnap(db, A2, 'instagram', 'instagram', '2026-05-01', 9999);
  const out = loadTrends(A1, { rangeDays: 0 });
  assert.equal(out.platforms.length, 1);
  assert.equal(out.platforms[0].currentValue, 1000);
  assert.equal(out.artist.name, 'Artist One');
  closeDatabase();
});

test('loadTrends: archived account is treated as absent', () => {
  freshDb();
  const db = getDb();
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(A1, 'Archived Artist', NOW, NOW, NOW);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', 1000);
  const out = loadTrends(A1, { rangeDays: 0 });
  assert.equal(out.artist, null);
  assert.deepEqual(out.platforms, []);
  closeDatabase();
});

test('loadTrends: points are sorted ascending by date within each platform', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Sort Test');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Insert out of order; the read model must sort.
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-10', 300);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', 100);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-05', 200);
  const out = loadTrends(A1, { rangeDays: 0 });
  const dates = out.platforms[0].points.map((pt) => pt.date);
  assert.deepEqual(dates, ['2026-05-01', '2026-05-05', '2026-05-10']);
  closeDatabase();
});

test('loadTrends: snapshotCount reflects total rows for the account, not just in-range', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Count Test');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2024-01-01', 50);
  seedSnap(db, A1, 'instagram', 'instagram', '2025-01-01', 200);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', 1000);
  // 30-day window covers only the last snapshot but snapshotCount is total.
  const out = loadTrends(A1, { rangeDays: 30 });
  assert.equal(out.snapshotCount, 3);
  assert.equal(out.platforms[0].points.length, 1);
  assert.equal(out.earliestSnapshotDate, '2024-01-01');
  closeDatabase();
});

test('loadTrends: an isolated outlier spike is dropped (chart bridges its neighbours)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Spike Test');
  seedPlatform(db, A1, 'spotify', 'spotify');
  // Stable ~2000 monthly listeners with one bad ~14000 reading that reverts.
  seedSnap(db, A1, 'spotify', 'spotify', '2026-05-01', null, { monthlyListeners: 2000 });
  seedSnap(db, A1, 'spotify', 'spotify', '2026-05-08', null, { monthlyListeners: 2100 });
  seedSnap(db, A1, 'spotify', 'spotify', '2026-05-15', null, { monthlyListeners: 14000 });
  seedSnap(db, A1, 'spotify', 'spotify', '2026-05-22', null, { monthlyListeners: 2050 });
  seedSnap(db, A1, 'spotify', 'spotify', '2026-05-29', null, { monthlyListeners: 2000 });
  const out = loadTrends(A1, { rangeDays: 0 });
  const values = out.platforms[0].points.map((pt) => pt.value);
  // The 14000 spike is removed; the surrounding readings remain in order.
  assert.deepEqual(values, [2000, 2100, 2050, 2000]);
  // Window stats reflect the cleaned series, not the spike.
  assert.equal(out.platforms[0].currentValue, 2000);
  assert.equal(out.platforms[0].firstValue, 2000);
  closeDatabase();
});

test('loadTrends: a genuine step-change is NOT treated as a spike', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Step Test');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Followers step up and STAY up — neighbours disagree, so nothing is dropped.
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', 1000);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-08', 1000);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-15', 3000);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-22', 3000);
  const out = loadTrends(A1, { rangeDays: 0 });
  const values = out.platforms[0].points.map((pt) => pt.value);
  assert.deepEqual(values, [1000, 1000, 3000, 3000]);
  closeDatabase();
});

test('loadTrends: a sustained ramp is NOT treated as a spike', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Ramp Test');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', 1000);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-08', 2000);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-15', 4000);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-22', 8000);
  const out = loadTrends(A1, { rangeDays: 0 });
  const values = out.platforms[0].points.map((pt) => pt.value);
  assert.deepEqual(values, [1000, 2000, 4000, 8000]);
  closeDatabase();
});

test('loadTrends: a social followers DROPOUT to 0 between agreeing neighbours is dropped (no V-dive)', () => {
  // The streaming-only positive guard never reaches social `followers` (a genuine
  // 0 is preserved as presence). A failed/partial scrape that stores followers=0
  // between two agreeing real readings must be despiked, or trends draws the same
  // impossible dive-to-zero-and-recover the spike repair exists to kill.
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'TikTok Dropout');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  seedSnap(db, A1, 'tiktok', 'tiktok', '2026-05-01', 2000);
  seedSnap(db, A1, 'tiktok', 'tiktok', '2026-05-08', 0); // failed scrape — dropped
  seedSnap(db, A1, 'tiktok', 'tiktok', '2026-05-15', 2000);
  const out = loadTrends(A1, { rangeDays: 0 });
  const values = out.platforms[0].points.map((pt) => pt.value);
  assert.deepEqual(values, [2000, 2000], 'the 0 dropout is removed; the chart bridges the neighbours');
  closeDatabase();
});

test('loadTrends: a bad FINAL scrape (last-point spike) is dropped so it cannot skew currentValue', () => {
  // The last point has no right-neighbour, so the interior rule never reaches it.
  // It is judged against the two prior (agreeing) points instead.
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Bad Final Scrape');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', 1000);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-08', 1010);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-15', 1005);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-22', 3200); // bad last scrape
  const out = loadTrends(A1, { rangeDays: 0 });
  const values = out.platforms[0].points.map((pt) => pt.value);
  assert.deepEqual(values, [1000, 1010, 1005], 'the bad final reading is removed');
  assert.equal(out.platforms[0].currentValue, 1005, 'currentValue is the last GOOD reading, not 3200');
  closeDatabase();
});

// ── Explicit per-metric series (followerSeries / listenerSeries) ─────────────
// These back the honest Followers-vs-Monthly-listeners split in the Trends view.

test('loadTrends: Spotify exposes BOTH a real followerSeries and a listenerSeries', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Spotify Dual');
  seedPlatform(db, A1, 'spotify', 'spotify');
  // Spotify captures a real follower count AND monthly listeners (separate cols).
  seedSnap(db, A1, 'spotify', 'spotify', '2026-04-01', 1200, { monthlyListeners: 12000 });
  seedSnap(db, A1, 'spotify', 'spotify', '2026-05-01', 1300, { monthlyListeners: 15000 });
  const out = loadTrends(A1, { rangeDays: 0 });
  const p = out.platforms[0];
  // Primary (back-compat) is the listener value, as before.
  assert.deepEqual(p.points.map((pt) => pt.value), [12000, 15000]);
  // followerSeries charts the REAL (smaller) follower count.
  assert.ok(p.followerSeries, 'followerSeries present');
  assert.deepEqual(p.followerSeries.points.map((pt) => pt.value), [1200, 1300]);
  assert.equal(p.followerSeries.currentValue, 1300);
  // listenerSeries charts the monthly listeners.
  assert.ok(p.listenerSeries, 'listenerSeries present');
  assert.deepEqual(p.listenerSeries.points.map((pt) => pt.value), [12000, 15000]);
  closeDatabase();
});

test('loadTrends: a listener-only streaming base (Pandora) has a listenerSeries but NO followerSeries', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Pandora Only');
  seedPlatform(db, A1, 'pandora', 'pandora');
  // CSV import writes listeners, leaves followers/monthly_listeners null.
  seedSnap(db, A1, 'pandora', 'pandora', '2026-04-01', null, { listeners: 8000 });
  seedSnap(db, A1, 'pandora', 'pandora', '2026-05-01', null, { listeners: 9000 });
  const out = loadTrends(A1, { rangeDays: 0 });
  const p = out.platforms[0];
  assert.equal(p.followerSeries, null, 'no follower data → no followerSeries (excluded from Followers)');
  assert.ok(p.listenerSeries, 'listenerSeries present');
  assert.deepEqual(p.listenerSeries.points.map((pt) => pt.value), [8000, 9000]);
  closeDatabase();
});

test('loadTrends: a social platform has a followerSeries but NO listenerSeries', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Social Only');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2026-04-01', 1000);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', 1200);
  const out = loadTrends(A1, { rangeDays: 0 });
  const p = out.platforms[0];
  assert.ok(p.followerSeries, 'followerSeries present');
  assert.deepEqual(p.followerSeries.points.map((pt) => pt.value), [1000, 1200]);
  assert.equal(p.listenerSeries, null, 'social platform has no listener data');
  closeDatabase();
});

test('loadTrends: a streaming base whose followers column is 0/absent yields no followerSeries', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Spotify Zero Followers');
  seedPlatform(db, A1, 'spotify', 'spotify');
  // The actor omitted/zeroed followers but captured listeners — followers=0 is a
  // fabrication for a streaming base, so no followerSeries is produced.
  seedSnap(db, A1, 'spotify', 'spotify', '2026-04-01', 0, { monthlyListeners: 12000 });
  seedSnap(db, A1, 'spotify', 'spotify', '2026-05-01', 0, { monthlyListeners: 15000 });
  const out = loadTrends(A1, { rangeDays: 0 });
  const p = out.platforms[0];
  assert.equal(p.followerSeries, null, 'a streaming 0 follower count is not charted under Followers');
  assert.ok(p.listenerSeries, 'listenerSeries still present');
  closeDatabase();
});

test('loadTrends: a genuine final step-up (neighbours disagree) is NOT dropped', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Real Final Step');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', 1000);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-08', 2000);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-15', 6000); // prior two disagree → kept
  const out = loadTrends(A1, { rangeDays: 0 });
  const values = out.platforms[0].points.map((pt) => pt.value);
  assert.deepEqual(values, [1000, 2000, 6000], 'no despike when the two reference points disagree');
  closeDatabase();
});

// DEEP-052: the read model must surface per-platform freshness (last scraped_at +
// last charted data date) as DATA so the Trends adapter (S2) can render a
// "last data <date> / X days stale" annotation. A Spotify monthly_listeners
// series that ends well before the latest snapshot must carry that older
// lastDataDate, not silently pretend to be current.
test('loadTrends: each platform entry carries lastScrapedAt + lastDataDate (DEEP-052)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Freshness Artist');
  seedPlatform(db, A1, 'spotify', 'spotify');
  // Spotify monthly_listeners stops on 2026-05-05 — 20 days before the latest
  // snapshot in the workspace (instagram below), the DEEP-052 stale scenario.
  seedSnap(db, A1, 'spotify', 'spotify', '2026-05-01', null, { monthlyListeners: 5000 });
  seedSnap(db, A1, 'spotify', 'spotify', '2026-05-05', null, { monthlyListeners: 5200 });
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-25', 1000);

  const out = loadTrends(A1, { rangeDays: 0 });
  const byKey = Object.fromEntries(out.platforms.map((p) => [p.platformKey, p]));

  // Spotify: last charted point is its last monthly_listeners reading (2026-05-05),
  // and lastScrapedAt is that row's scraped_at — NOT the workspace's latest date.
  assert.equal(byKey.spotify.lastDataDate, '2026-05-05');
  assert.equal(byKey.spotify.lastScrapedAt, '2026-05-05T10:00:00.000Z');

  // Instagram: fresh — last data + scrape on the anchor day.
  assert.equal(byKey.instagram.lastDataDate, '2026-05-25');
  assert.equal(byKey.instagram.lastScrapedAt, '2026-05-25T10:00:00.000Z');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// S9 U6 A: followerSeries.points[].source — per-point provenance tier, additive.
// ---------------------------------------------------------------------------

function seedSnapWithSource(db, accountId, platformKey, basePlatform, date, followers, followersSource, opts = {}) {
  db.prepare(`
    INSERT OR IGNORE INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at,
       followers, monthly_listeners, listeners, followers_source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(
    accountId,
    platformKey,
    basePlatform,
    date,
    `${date}T10:00:00.000Z`,
    followers,
    opts.monthlyListeners != null ? opts.monthlyListeners : null,
    opts.listeners != null ? opts.listeners : null,
    followersSource != null ? followersSource : null,
  );
}

test('loadTrends: followerSeries points carry a source tier straight from followers_source', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Provenance Artist');
  seedPlatform(db, A1, 'facebook', 'facebook');
  seedSnapWithSource(db, A1, 'facebook', 'facebook', '2026-05-01', 1000, 'rounded');
  seedSnapWithSource(db, A1, 'facebook', 'facebook', '2026-05-10', 1050, 'exact');
  seedSnapWithSource(db, A1, 'facebook', 'facebook', '2026-05-20', 1100, 'manual');

  const out = loadTrends(A1, { rangeDays: 0 });
  const fb = out.platforms.find((p) => p.platformKey === 'facebook');
  assert.ok(fb.followerSeries, 'follower series is populated');
  const bySource = Object.fromEntries(fb.followerSeries.points.map((p) => [p.date, p.source]));
  assert.equal(bySource['2026-05-01'], 'rounded');
  assert.equal(bySource['2026-05-10'], 'exact');
  assert.equal(bySource['2026-05-20'], 'manual');
  closeDatabase();
});

test('loadTrends: followerSeries point source is null when followers_source is NULL/untyped (never fabricated)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Untyped Provenance Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // seedSnap (the shared helper) never sets followers_source -> NULL column.
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', 500);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-10', 550);

  const out = loadTrends(A1, { rangeDays: 0 });
  const ig = out.platforms.find((p) => p.platformKey === 'instagram');
  assert.ok(ig.followerSeries);
  for (const pt of ig.followerSeries.points) {
    assert.equal(pt.source, null, 'untyped followers_source stays honest null, never coerced to a tier');
  }
  closeDatabase();
});

test('loadTrends: primary/listenerSeries points are unaffected — no source key added to non-follower series', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Streaming Artist');
  seedPlatform(db, A1, 'spotify', 'spotify');
  seedSnapWithSource(db, A1, 'spotify', 'spotify', '2026-05-01', null, 'exact', { monthlyListeners: 5000 });
  seedSnapWithSource(db, A1, 'spotify', 'spotify', '2026-05-10', null, 'exact', { monthlyListeners: 5200 });

  const out = loadTrends(A1, { rangeDays: 0 });
  const sp = out.platforms.find((p) => p.platformKey === 'spotify');
  assert.ok(sp.listenerSeries, 'streaming platform has a listener series');
  for (const pt of sp.listenerSeries.points) {
    assert.equal('source' in pt, false, 'listenerSeries points keep the pinned {date,value} shape — no source key');
  }
  // Spotify (a streaming base) has no positive followers here, so followerSeries
  // stays null — the primary series (top-level `points`) is the listener data,
  // and it must also be unaffected (back-compat top-level fields mirror it).
  for (const pt of sp.points) {
    assert.equal('source' in pt, false);
  }
  closeDatabase();
});

test('loadTrends: existing followerSeries point keys (date, value) remain unchanged when source is added', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Shape Pin Artist');
  seedPlatform(db, A1, 'twitter', 'twitter');
  seedSnapWithSource(db, A1, 'twitter', 'twitter', '2026-05-01', 200, 'graph');

  const out = loadTrends(A1, { rangeDays: 0 });
  const tw = out.platforms.find((p) => p.platformKey === 'twitter');
  const pt = tw.followerSeries.points[0];
  assert.equal(pt.date, '2026-05-01');
  assert.equal(pt.value, 200);
  assert.equal(pt.source, 'graph');
  assert.deepEqual(Object.keys(pt).sort(), ['date', 'source', 'value']);
  closeDatabase();
});
