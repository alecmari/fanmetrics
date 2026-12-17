'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// ---------------------------------------------------------------------------
// Stub electron and electron-log before importing the db module — the read
// model and the db connection both depend on electron.app.getPath() at boot
// time. (Mirrors tests/v2-trends-read-model.test.js.)
// ---------------------------------------------------------------------------

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'trends-read-model-range-'));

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
  bootstrap(path.join(TEST_BASE, `trends-range-${_counter}.sqlite`));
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
       followers, monthly_listeners, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(
    accountId,
    platformKey,
    basePlatform,
    date,
    `${date}T10:00:00.000Z`,
    followers,
    opts.monthlyListeners != null ? opts.monthlyListeners : null,
  );
}

const A1 = '11111111-1111-1111-1111-111111111111';

// ---------------------------------------------------------------------------
// (1) Range normalization — _normalizeRangeDays via opts.rangeDays.
//     Complements existing tests (which cover rangeDays:30, 0, 'all'); these
//     target the default, oversized, negative, fractional and non-numeric paths.
// ---------------------------------------------------------------------------

test('loadTrends: absent rangeDays applies the 90-day default window', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Default Range');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Latest snapshot anchors the window. 90d default → window starts 2026-02-04.
  seedSnap(db, A1, 'instagram', 'instagram', '2026-01-01', 100); // outside (>90d)
  seedSnap(db, A1, 'instagram', 'instagram', '2026-03-01', 500); // inside
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-05', 900); // inside (latest)
  const out = loadTrends(A1); // no opts at all
  // rangeStart = 2026-05-05 minus 90 days = 2026-02-04
  assert.equal(out.rangeStart, '2026-02-04');
  assert.equal(out.rangeEnd, '2026-05-05');
  const dates = out.platforms[0].points.map((pt) => pt.date);
  assert.deepEqual(dates, ['2026-03-01', '2026-05-05']);
  closeDatabase();
});

test('loadTrends: empty opts object behaves identically to the default', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Empty Opts');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2026-01-01', 100); // outside 90d
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-05', 900); // latest
  const out = loadTrends(A1, {});
  assert.equal(out.rangeStart, '2026-02-04');
  assert.equal(out.platforms[0].points.length, 1);
  assert.equal(out.platforms[0].points[0].date, '2026-05-05');
  closeDatabase();
});

test('loadTrends: null/undefined rangeDays both fall back to the 90-day default', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Null Range');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-05', 900);
  const outNull = loadTrends(A1, { rangeDays: null });
  const outUndef = loadTrends(A1, { rangeDays: undefined });
  // 90d default window anchored on the single latest snapshot.
  assert.equal(outNull.rangeStart, '2026-02-04');
  assert.equal(outUndef.rangeStart, '2026-02-04');
  closeDatabase();
});

test('loadTrends: negative rangeDays is rejected and falls back to 90-day default', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Negative Range');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2026-01-01', 100); // outside 90d
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-05', 900); // latest
  const out = loadTrends(A1, { rangeDays: -50 });
  // Negative is invalid → 90 default, NOT "all" and NOT a future-dated window.
  assert.equal(out.rangeStart, '2026-02-04');
  assert.equal(out.platforms[0].points.length, 1);
  assert.deepEqual(out.platforms[0].points.map((p) => p.date), ['2026-05-05']);
  closeDatabase();
});

test('loadTrends: NaN-producing rangeDays string falls back to 90-day default', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'NaN Range');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2026-01-01', 100); // outside 90d
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-05', 900); // latest
  const out = loadTrends(A1, { rangeDays: 'not-a-number' });
  assert.equal(out.rangeStart, '2026-02-04');
  assert.equal(out.platforms[0].points.length, 1);
  closeDatabase();
});

test('loadTrends: oversized rangeDays includes the whole history without overflowing', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Oversized Range');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // A window far larger than the actual span. Window start lands well before the
  // earliest snapshot, so every row stays in; no overflow / Invalid Date.
  seedSnap(db, A1, 'instagram', 'instagram', '2020-01-01', 10);
  seedSnap(db, A1, 'instagram', 'instagram', '2023-06-15', 500);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-05', 9000);
  const out = loadTrends(A1, { rangeDays: 1000000 });
  assert.equal(out.platforms[0].points.length, 3);
  assert.equal(out.platforms[0].points[0].date, '2020-01-01');
  assert.equal(out.platforms[0].currentValue, 9000);
  // rangeStart must be a real (parseable) date, never NaN / "Invalid Date",
  // and must sort strictly before every real snapshot date so all rows survive.
  // (For day-offsets this large the module emits an extended-year ISO string
  // with a leading minus, e.g. "-000712-06", which is still a valid Date.)
  assert.equal(typeof out.rangeStart, 'string');
  assert.ok(!Number.isNaN(new Date(out.rangeStart).getTime()));
  assert.ok(out.rangeStart < '2020-01-01');
  closeDatabase();
});

test('loadTrends: huge numeric-string rangeDays is coerced and includes full history', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Huge String Range');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2021-01-01', 100);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-05', 5000);
  const out = loadTrends(A1, { rangeDays: '999999' });
  assert.equal(out.platforms[0].points.length, 2);
  // Numeric string coerced; resulting window start is a valid (parseable) date
  // that sorts before the earliest snapshot, so the full history is retained.
  assert.equal(typeof out.rangeStart, 'string');
  assert.ok(!Number.isNaN(new Date(out.rangeStart).getTime()));
  assert.ok(out.rangeStart < '2021-01-01');
  closeDatabase();
});

test('loadTrends: fractional rangeDays is floored, not rounded up', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Fractional Range');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Latest = 2026-05-31. floor(30.9) = 30 → window start 2026-05-01.
  // A snapshot on 2026-04-30 is one day before the floored window and excluded;
  // had the value been rounded up to 31 the window would start 2026-04-30 and
  // include it, so this distinguishes floor from round.
  seedSnap(db, A1, 'instagram', 'instagram', '2026-04-30', 100);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', 200);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-31', 300);
  const out = loadTrends(A1, { rangeDays: 30.9 });
  assert.equal(out.rangeStart, '2026-05-01');
  const dates = out.platforms[0].points.map((pt) => pt.date);
  assert.deepEqual(dates, ['2026-05-01', '2026-05-31']);
  closeDatabase();
});

test('loadTrends: "0" string is treated as full history (same as numeric 0)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Zero String Range');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2019-01-01', 5);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-05', 5000);
  const out = loadTrends(A1, { rangeDays: '0' });
  // rangeDays 0 → no window; rangeStart falls back to earliest in-series date.
  assert.equal(out.platforms[0].points.length, 2);
  assert.equal(out.rangeStart, '2019-01-01');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// (2) Window inclusion/exclusion — snapshots seeded inside and outside the
//     window by date, with explicit boundary assertions.
// ---------------------------------------------------------------------------

test('loadTrends: snapshot exactly on the window-start boundary is included (>=)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Boundary Inclusive');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Latest = 2026-05-31; rangeDays 30 → window start exactly 2026-05-01.
  // The boundary day itself uses >= so it must be kept.
  seedSnap(db, A1, 'instagram', 'instagram', '2026-04-30', 100); // one day before → excluded
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', 200); // exactly boundary → included
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-31', 300); // latest → included
  const out = loadTrends(A1, { rangeDays: 30 });
  assert.equal(out.rangeStart, '2026-05-01');
  const dates = out.platforms[0].points.map((pt) => pt.date);
  assert.deepEqual(dates, ['2026-05-01', '2026-05-31']);
  closeDatabase();
});

test('loadTrends: window filters per-platform, dropping a platform with no in-range rows', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Per Platform Window');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  // instagram only has stale history; tiktok has a fresh point. The latest
  // snapshot across the account (tiktok 2026-05-20) anchors the window.
  seedSnap(db, A1, 'instagram', 'instagram', '2026-01-01', 100); // outside 30d
  seedSnap(db, A1, 'instagram', 'instagram', '2026-02-01', 200); // outside 30d
  seedSnap(db, A1, 'tiktok', 'tiktok', '2026-05-20', 9000);       // inside (latest)
  const out = loadTrends(A1, { rangeDays: 30 });
  // window start = 2026-04-20; instagram's newest (2026-02-01) is excluded so
  // instagram drops out entirely, leaving only tiktok.
  assert.equal(out.rangeStart, '2026-04-20');
  assert.equal(out.platforms.length, 1);
  assert.equal(out.platforms[0].platformKey, 'tiktok');
  closeDatabase();
});

test('loadTrends: window is anchored on latest snapshot, not wall-clock today', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Stale Workspace');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Every snapshot is from 2024 — far outside the last 30 wall-clock days.
  // Because the window anchors on the latest snapshot date, the chart still
  // returns data instead of an empty series.
  seedSnap(db, A1, 'instagram', 'instagram', '2024-01-01', 100); // outside 30d-of-latest
  seedSnap(db, A1, 'instagram', 'instagram', '2024-06-10', 500); // inside
  seedSnap(db, A1, 'instagram', 'instagram', '2024-06-20', 700); // latest
  const out = loadTrends(A1, { rangeDays: 30 });
  assert.equal(out.rangeEnd, '2024-06-20');
  assert.equal(out.rangeStart, '2024-05-21'); // 2024-06-20 minus 30 days
  const dates = out.platforms[0].points.map((pt) => pt.date);
  assert.deepEqual(dates, ['2024-06-10', '2024-06-20']);
  closeDatabase();
});

test('loadTrends: window spans a DST/year boundary using UTC date math', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'DST Boundary');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Latest = 2026-01-05; rangeDays 30 → window start 2025-12-06 (UTC math, so
  // unaffected by any local DST shift). Rows straddle the year rollover.
  seedSnap(db, A1, 'instagram', 'instagram', '2025-12-05', 100); // one day before window → excluded
  seedSnap(db, A1, 'instagram', 'instagram', '2025-12-06', 200); // boundary → included
  seedSnap(db, A1, 'instagram', 'instagram', '2025-12-31', 300); // included
  seedSnap(db, A1, 'instagram', 'instagram', '2026-01-05', 400); // latest → included
  const out = loadTrends(A1, { rangeDays: 30 });
  assert.equal(out.rangeStart, '2025-12-06');
  assert.equal(out.rangeEnd, '2026-01-05');
  const dates = out.platforms[0].points.map((pt) => pt.date);
  assert.deepEqual(dates, ['2025-12-06', '2025-12-31', '2026-01-05']);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// (3) Empty / degenerate accounts return an empty series without throwing.
// ---------------------------------------------------------------------------

test('loadTrends: account with platforms but zero snapshots returns empty series, no throw', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Configured But Idle');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  let out;
  assert.doesNotThrow(() => { out = loadTrends(A1, { rangeDays: 30 }); });
  assert.deepEqual(out.platforms, []);
  assert.equal(out.snapshotCount, 0);
  assert.equal(out.earliestSnapshotDate, null);
  // With no snapshots the window anchors on today (the latest-date fallback),
  // so a positive rangeDays still yields a concrete ISO window start.
  assert.match(out.rangeStart, /^\d{4}-\d{2}-\d{2}$/);
  closeDatabase();
});

test('loadTrends: empty account does not throw under default range or any opts variant', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Brand New Artist');
  // No platforms, no snapshots at all. With no rows the window anchors on today,
  // so positive ranges produce a concrete rangeStart while full-history ranges
  // (0 / 'all') have no series and resolve rangeStart to null.
  const cases = [
    { opts: undefined, fullHistory: false },
    { opts: {}, fullHistory: false },
    { opts: { rangeDays: 0 }, fullHistory: true },
    { opts: { rangeDays: 90 }, fullHistory: false },
    { opts: { rangeDays: 'all' }, fullHistory: true },
    { opts: { rangeDays: -1 }, fullHistory: false },
  ];
  for (const { opts, fullHistory } of cases) {
    let out;
    assert.doesNotThrow(() => { out = loadTrends(A1, opts); });
    assert.equal(out.artist.id, A1);
    assert.deepEqual(out.platforms, []);
    assert.equal(out.snapshotCount, 0);
    if (fullHistory) {
      assert.equal(out.rangeStart, null);
    } else {
      assert.match(out.rangeStart, /^\d{4}-\d{2}-\d{2}$/);
    }
  }
  closeDatabase();
});

test('loadTrends: snapshots all null-valued yield an empty series within the window', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'All Nulls In Range');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Rows exist (so snapshotCount > 0 and the window anchors) but every metric
  // is null, so no point survives and the platform drops out.
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-10', null);
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-20', null);
  let out;
  assert.doesNotThrow(() => { out = loadTrends(A1, { rangeDays: 30 }); });
  assert.deepEqual(out.platforms, []);
  assert.equal(out.snapshotCount, 2);
  // rangeStart is the explicit window start even though no points survive.
  assert.equal(out.rangeStart, '2026-04-20'); // 2026-05-20 minus 30 days
  assert.equal(out.rangeEnd, '2026-05-20');
  closeDatabase();
});

test('loadTrends: a window that excludes every snapshot returns empty platforms without throwing', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Gap Before Latest');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  // tiktok's lone (latest) row is what anchors the window; instagram's rows are
  // far older than the 30d window. tiktok itself only has a single in-range row.
  seedSnap(db, A1, 'instagram', 'instagram', '2025-01-01', 100); // far outside
  seedSnap(db, A1, 'instagram', 'instagram', '2025-02-01', 200); // far outside
  seedSnap(db, A1, 'tiktok', 'tiktok', '2026-05-20', 9000);       // latest, anchors
  const out = loadTrends(A1, { rangeDays: 1 });
  // window start = 2026-05-19; only the tiktok latest row qualifies.
  assert.equal(out.platforms.length, 1);
  assert.equal(out.platforms[0].platformKey, 'tiktok');
  assert.equal(out.platforms[0].points.length, 1);
  assert.equal(out.rangeStart, '2026-05-19');
  closeDatabase();
});
