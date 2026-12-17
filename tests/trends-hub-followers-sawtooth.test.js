'use strict';

// FB-SAWTOOTH (chart series): Facebook scrapes land on different provenance
// tiers on different days — exact og_likes (13,602) one day, rounded DOM
// ("13K" → 13000) the next — which painted a sawtooth on every followers chart
// fed by loadTrendsHub (Explore overlay, Timeline overlay, Audience followers).
// Commit 8f27095 fixed this for the Dashboard Δ7d KPI only; this suite pins the
// chart-series fix in trends-hub-read-model.js:
//
//   Selection rule: per platform, find the BEST followers_source tier in the
//   queried window and keep only readings at that tier — lower-tier days are
//   dropped (selection only, never averaged/fabricated), so the renderer's
//   forward-fill carries the last authoritative value across them.
//
// Also pins the no-op guarantees: single-tier platforms (incl. all-NULL legacy
// provenance) are byte-identical to before, and other platforms/metrics are
// unaffected.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'trends-hub-sawtooth-'));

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
const { loadTrendsHub } = require('../electron/v2/read-models/trends-hub-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `sawtooth-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-05-25T10:00:00.000Z';
const A1 = 'aaaaaaaa-0000-0000-0000-0000000000s1';

function seedAccount(db, id = A1, name = 'Sawtooth Artist') {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

function seedPlatform(db, accountId, platformKey, basePlatform) {
  db.prepare(`
    INSERT INTO account_platforms
      (account_id, platform_key, base_platform, enabled, persona_id, created_at, updated_at)
    VALUES (?, ?, ?, 1, NULL, ?, ?)
  `).run(accountId, platformKey, basePlatform, NOW, NOW);
}

// Seed a snapshot with an explicit followers_source (discrete column, mirrored
// into payload_json the way the write model persists it). source = null seeds a
// legacy row with no provenance at all.
function seedSnapshot(db, accountId, platformKey, basePlatform, date, followers, source) {
  db.prepare(`
    INSERT INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at,
       followers, followers_source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    accountId, platformKey, basePlatform, date, `${date}T08:00:00.000Z`,
    followers, source || null,
    JSON.stringify(source ? { followers_source: source } : {}),
  );
}

function followersFor(hub, platformKey) {
  assert.equal(hub.metrics.followers.empty, undefined, 'followers metric should not be empty');
  const entry = hub.metrics.followers.perPlatform.find((p) => p.platformKey === platformKey);
  assert.ok(entry, `expected a followers entry for ${platformKey}`);
  return entry;
}

test('alternating exact/rounded facebook days: exact-tier days win, rounded days never inject the sawtooth', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'facebook', 'facebook');

  // 8 consecutive days alternating tiers: exact 13,602 / rounded "13K" → 13000.
  const days = [
    ['2026-05-18', 13600, 'exact'],
    ['2026-05-19', 13000, 'rounded'],
    ['2026-05-20', 13601, 'exact'],
    ['2026-05-21', 13000, 'rounded'],
    ['2026-05-22', 13602, 'exact'],
    ['2026-05-23', 13000, 'rounded'],
    ['2026-05-24', 13602, 'exact'],
    ['2026-05-25', 13000, 'rounded'],
  ];
  for (const [date, followers, source] of days) {
    seedSnapshot(db, A1, 'facebook', 'facebook', date, followers, source);
  }

  const hub = loadTrendsHub(A1, { rangeDays: 30, group: 'daily' });
  const fb = followersFor(hub, 'facebook');

  // Only the exact-tier days survive; every rounded day is dropped (its absence
  // is carried over by the renderer's forward-fill — never plotted as 13000).
  assert.deepEqual(
    fb.points,
    [
      { date: '2026-05-18', value: 13600 },
      { date: '2026-05-20', value: 13601 },
      { date: '2026-05-22', value: 13602 },
      { date: '2026-05-24', value: 13602 },
    ],
    'series must contain exact-tier readings only',
  );
  // No flip between tiers anywhere in the series: 13000 must never appear.
  assert.ok(fb.points.every((pt) => pt.value !== 13000), 'rounded 13000 must not appear');
  // The series is non-sawtooth: monotone here because the exact readings are.
  for (let i = 1; i < fb.points.length; i++) {
    assert.ok(fb.points[i].value >= fb.points[i - 1].value, 'no rounded-induced dip');
  }
  assert.equal(fb.currentValue, 13602);
});

test('rounded-only platform (single tier) is untouched — every day still charts', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'facebook', 'facebook');
  const days = [
    ['2026-05-22', 13000, 'rounded'],
    ['2026-05-23', 13000, 'rounded'],
    ['2026-05-24', 14000, 'rounded'],
    ['2026-05-25', 14000, 'rounded'],
  ];
  for (const [date, followers, source] of days) {
    seedSnapshot(db, A1, 'facebook', 'facebook', date, followers, source);
  }

  const hub = loadTrendsHub(A1, { rangeDays: 30, group: 'daily' });
  const fb = followersFor(hub, 'facebook');
  assert.equal(fb.points.length, 4, 'single-tier series keeps every day');
  assert.equal(fb.currentValue, 14000);
});

test('legacy rows with NO followers_source behave exactly as before (uniform rounded tier)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-23', 5000, null);
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-24', 5100, null);
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', 5200, null);

  const hub = loadTrendsHub(A1, { rangeDays: 30, group: 'daily' });
  const ig = followersFor(hub, 'instagram');
  assert.deepEqual(ig.points.map((p) => p.value), [5000, 5100, 5200]);
});

test('tier filtering is per-platform: a mixed-tier facebook does not disturb a clean instagram', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'facebook', 'facebook');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'facebook', 'facebook', '2026-05-23', 13602, 'og_likes');
  seedSnapshot(db, A1, 'facebook', 'facebook', '2026-05-24', 13000, 'rounded');
  seedSnapshot(db, A1, 'facebook', 'facebook', '2026-05-25', 13000, 'rounded');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-23', 5000, 'exact');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-24', 5100, 'exact');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', 5200, 'exact');

  const hub = loadTrendsHub(A1, { rangeDays: 30, group: 'daily' });
  const fb = followersFor(hub, 'facebook');
  const ig = followersFor(hub, 'instagram');
  // FB: og_likes (rank 2) is the best tier in-window → only that day survives;
  // trailing rounded days must not drag the line down to 13000.
  assert.deepEqual(fb.points, [{ date: '2026-05-23', value: 13602 }]);
  assert.equal(fb.currentValue, 13602);
  // IG: uniform exact tier, untouched.
  assert.deepEqual(ig.points.map((p) => p.value), [5000, 5100, 5200]);
});

test('mixed tiers under weekly grouping: bucket closes on the best-tier reading, not a rounded artifact', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'facebook', 'facebook');
  // One ISO week (Mon 2026-05-18 … Sun 2026-05-24): exact midweek, rounded at
  // the end. Without tier selection the weekly 'last' bucket closes on 13000.
  seedSnapshot(db, A1, 'facebook', 'facebook', '2026-05-19', 13602, 'exact');
  seedSnapshot(db, A1, 'facebook', 'facebook', '2026-05-21', 13000, 'rounded');
  seedSnapshot(db, A1, 'facebook', 'facebook', '2026-05-23', 13000, 'rounded');

  const hub = loadTrendsHub(A1, { rangeDays: 30, group: 'weekly' });
  const fb = followersFor(hub, 'facebook');
  assert.deepEqual(fb.points, [{ date: '2026-05-18', value: 13602 }]);
});

test('platforms with no follower data at all still return an honest empty metric', () => {
  freshDb();
  const db = getDb();
  seedAccount(db);
  seedPlatform(db, A1, 'facebook', 'facebook');
  const hub = loadTrendsHub(A1, { rangeDays: 30, group: 'daily' });
  assert.equal(hub.metrics.followers.empty, true);
});
