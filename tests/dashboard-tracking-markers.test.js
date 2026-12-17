'use strict';

// Dashboard tracking-start markers — derivation + view integration.
//
// Tests cover:
//   A. _trackingLabel() — label composition from platform keys.
//   B. buildReachSeries() — milestones from trackingStartMarkers: grouping by
//      date, first-date skip (already applied by the read model; reach-series
//      must NOT skip anything it receives), frac computation, edge cases.
//   C. Dashboard read model — query groups platforms by first-snapshot date and
//      skips the earliest entry. (Requires a real SQLite DB via the test harness
//      used by dashboard-reach-zero.test.js.)
//
// D. (renderDashboardView() — reach.milestones threaded into lineChart HTML)
//    RETIRED S4-U2 (THE HOME SWAP): screens/dashboard/view.js is deleted.
//    Today (its replacement) has no reach-over-time chart at all (an
//    editorial movers/signals/pins layout instead, using sparkline() not
//    lineChart()+chartShell()) — genuinely no equivalent to repoint to.
//    buildReachSeries() itself (section B, the shared adapters/reach-series.js
//    helper) is untouched and still fully covered above/below.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');

// ─── A: _trackingLabel ───────────────────────────────────────────────────────

async function loadReachSeries() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'adapters', 'reach-series.js')
  );
  return mod;
}





// ─── B: buildReachSeries milestones ──────────────────────────────────────────

// Helper: build a minimal trendsVM with one platform (10 daily points).
function minimalTrendsVM(platformKey = 'spotify', startDate = '2025-01-01', points = 10) {
  const pts = [];
  const d = new Date(startDate + 'T00:00:00Z');
  for (let i = 0; i < points; i += 1) {
    const dateStr = d.toISOString().slice(0, 10);
    pts.push({ date: dateStr, value: 1000 + i * 50 });
    d.setUTCDate(d.getUTCDate() + 1);
  }
  return { platforms: [{ platformKey, points: pts }] };
}












// ─── C: Dashboard read model — trackingStartMarkers derivation ───────────────

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'dash-track-markers-'));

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
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');

let _dbCounter = 0;
function freshDb() {
  closeDatabase();
  _dbCounter++;
  bootstrap(path.join(TEST_BASE, `dash-track-markers-${_dbCounter}.sqlite`));
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-06-01T10:00:00.000Z';
const A1 = '22222222-2222-2222-2222-222222222222';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}
function seedPlatform(db, accountId, platformKey, basePlatform) {
  db.prepare(`
    INSERT INTO account_platforms
      (account_id, platform_key, base_platform, enabled, label, username, profile_url, created_at, updated_at)
    VALUES (?, ?, ?, 1, NULL, NULL, NULL, ?, ?)
  `).run(accountId, platformKey, basePlatform, NOW, NOW);
}
function seedSnap(db, accountId, platformKey, basePlatform, date, followers) {
  db.prepare(`
    INSERT OR IGNORE INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at,
       followers, monthly_listeners, listeners, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, '{}')
  `).run(accountId, platformKey, basePlatform, date, `${date}T10:00:00.000Z`, followers);
}

test('loadDashboard: only one distinct tracking date → no markers (first date skipped)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Single Date Artist');
  // Both platforms have their first snapshot on the same date.
  seedPlatform(db, A1, 'spotify', 'spotify');
  seedSnap(db, A1, 'spotify', 'spotify', '2025-01-01', 5000);
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  seedSnap(db, A1, 'tiktok', 'tiktok', '2025-01-01', 20000);

  const out = loadDashboard(A1);
  assert.ok(Array.isArray(out.trackingStartMarkers), 'trackingStartMarkers is an array');
  assert.equal(out.trackingStartMarkers.length, 0, 'Single shared date → only the earliest → all skipped → empty');
  closeDatabase();
});

test('loadDashboard: two distinct tracking dates → one marker (earliest skipped)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Two Date Artist');
  // spotify starts Jan 1; tiktok starts Apr 11 (the cliff).
  seedPlatform(db, A1, 'spotify', 'spotify');
  seedSnap(db, A1, 'spotify', 'spotify', '2025-01-01', 5000);
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  seedSnap(db, A1, 'tiktok', 'tiktok', '2025-04-11', 800000);

  const out = loadDashboard(A1);
  assert.ok(Array.isArray(out.trackingStartMarkers), 'trackingStartMarkers is an array');
  assert.equal(out.trackingStartMarkers.length, 1, 'One marker for the second (non-earliest) date');
  const m = out.trackingStartMarkers[0];
  assert.equal(m.date, '2025-04-11', 'Marker date is TikTok onboarding date');
  assert.ok(Array.isArray(m.platformKeys), 'platformKeys is an array');
  assert.ok(m.platformKeys.includes('tiktok'), 'platformKeys includes tiktok');
  closeDatabase();
});

test('loadDashboard: multiple platforms onboarded on same second date collapse to one marker', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Cliff Artist');
  seedPlatform(db, A1, 'spotify', 'spotify');
  seedSnap(db, A1, 'spotify', 'spotify', '2024-01-01', 5000);
  // tiktok + instagram both start on the same "cliff" date.
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  seedSnap(db, A1, 'tiktok', 'tiktok', '2025-04-11', 800000);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2025-04-11', 400000);
  // youtube arrives later.
  seedPlatform(db, A1, 'youtube', 'youtube');
  seedSnap(db, A1, 'youtube', 'youtube', '2025-04-28', 100000);

  const out = loadDashboard(A1);
  // Dates: 2024-01-01 (spotify, skipped), 2025-04-11 (tiktok+instagram), 2025-04-28 (youtube).
  assert.equal(out.trackingStartMarkers.length, 2, 'Two distinct non-earliest dates → two markers');
  const cliff = out.trackingStartMarkers.find((m) => m.date === '2025-04-11');
  assert.ok(cliff, 'Cliff marker exists for 2025-04-11');
  assert.equal(cliff.platformKeys.length, 2, 'Two platforms in the cliff marker');
  assert.ok(cliff.platformKeys.includes('tiktok'), 'tiktok in the cliff marker');
  assert.ok(cliff.platformKeys.includes('instagram'), 'instagram in the cliff marker');
  const late = out.trackingStartMarkers.find((m) => m.date === '2025-04-28');
  assert.ok(late, 'Late marker exists for 2025-04-28');
  assert.ok(late.platformKeys.includes('youtube'), 'youtube in the late marker');
  closeDatabase();
});

test('loadDashboard: account with no snapshots returns empty trackingStartMarkers', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'No Snapshots Artist');
  seedPlatform(db, A1, 'spotify', 'spotify');
  // No snapshots seeded.
  const out = loadDashboard(A1);
  assert.ok(Array.isArray(out.trackingStartMarkers), 'trackingStartMarkers is an array');
  assert.equal(out.trackingStartMarkers.length, 0, 'No snapshots → no markers');
  closeDatabase();
});

// DEEP-054: compound accounts (instagram, instagram_2) are DISTINCT accounts and
// may begin tracking on different dates. The markers query now GROUPs BY
// platform_key, so each compound account gets its own first-tracking milestone
// instead of MIN()-collapsing into one base_platform row that dropped the
// later-starting _2 account's date.
test('loadDashboard: compound keys (instagram_2) get their own platform_key marker', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Compound Artist');
  seedPlatform(db, A1, 'spotify', 'spotify');
  seedSnap(db, A1, 'spotify', 'spotify', '2024-01-01', 5000);
  // The two instagram compound accounts start on DIFFERENT dates.
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2025-01-01', 300000);
  seedPlatform(db, A1, 'instagram_2', 'instagram');
  seedSnap(db, A1, 'instagram_2', 'instagram', '2025-01-10', 50000);

  const out = loadDashboard(A1);
  // Earliest date (2024-01-01 spotify) is skipped. Both 2025-01-01 (instagram)
  // and 2025-01-10 (instagram_2) survive as distinct platform_key markers —
  // the later _2 date is NOT swallowed by base_platform collapsing.
  const dates = out.trackingStartMarkers.map((m) => m.date);
  assert.ok(dates.includes('2025-01-01'), 'instagram first-tracking marker present');
  assert.ok(dates.includes('2025-01-10'), 'instagram_2 (later) first-tracking marker present');
  const ig2 = out.trackingStartMarkers.find((m) => m.date === '2025-01-10');
  assert.ok(ig2.platformKeys.includes('instagram_2'), 'marker labelled by platform_key instagram_2');
  closeDatabase();
});

// ─── FIX-2: true timestamp interpolation ─────────────────────────────────────
// A marker 1 day after the lower bracket date must land proportionally at
// lo + 1/(hiMs - loMs) — NOT at the old midpoint lo + 0.5.

