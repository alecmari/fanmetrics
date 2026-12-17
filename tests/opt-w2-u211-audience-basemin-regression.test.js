'use strict';

// tests/opt-w2-u211-audience-basemin-regression.test.js — optimize-16 w2b2
// u211 outbound-parity fix regression (2026-09-27).
//
// dashboard-read-model.js's change7d called audienceChange() with
// `windowDays: 7, baseline: 'at-or-before'`, which requires a base reading
// STRICTLY 7+ days older than the latest one. The weekly brief (and its
// underlying Rule W definition, presentation/usual.js weeklyComparison) only
// requires 6+ days (USUAL_RULES.BASE_MIN_DAYS) — already proven equivalent to
// `audienceChange({ windowDays: 6, baseline: 'at-or-before' })` by
// tests/opt-w0bi-audience-family.test.js ("Rule W ≡ at-or-before 6 days").
//
// On a daily series with NO gap at all in the last week (a reading every
// single day), the off-by-one meant the dashboard walked straight past the
// correct 6-day-back base and kept going until it hit a real gap further
// back, manufacturing a false multi-day "gap" the brief never saw (Delia
// Marsh's Instagram on the refreshed clone fixture: dashboard said "over 13
// days (gap)" from Sep 14, the brief correctly said Sep 21 — no gap at all).
//
// This synthesizes that exact shape: daily readings for the last 7 days
// (so a reading sits exactly 6 days back, the true Rule-W base), then a
// 13-day gap back to an older reading — the wrong base the old `windowDays: 7`
// cutoff fell through to.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'u211-basemin-'));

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

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `u211-basemin-${_counter}.sqlite`));
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A1 = '55555555-5555-5555-5555-555555555555';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, '2026-04-10T00:00:00.000Z', '2026-04-10T00:00:00.000Z');
}
function seedPlatform(db, accountId, platformKey, basePlatform) {
  db.prepare(`
    INSERT INTO account_platforms
      (account_id, platform_key, base_platform, enabled, label, username, profile_url, created_at, updated_at)
    VALUES (?, ?, ?, 1, NULL, NULL, NULL, ?, ?)
  `).run(accountId, platformKey, basePlatform, '2026-04-10T00:00:00.000Z', '2026-04-10T00:00:00.000Z');
}
function seedSnap(db, accountId, platformKey, basePlatform, date, followers, source) {
  db.prepare(`
    INSERT INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at,
       followers, followers_source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    accountId, platformKey, basePlatform, date, date + 'T10:00:00.000Z',
    followers, source || null, JSON.stringify(source ? { followers_source: source } : {}),
  );
}
function cardFor(out, platformKey) {
  return out.platformCards.find((c) => c.platform === platformKey);
}

test('u211 regression: a reading every day this week names its own 6-day-back base, not a stale gap further back', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Basemin Test');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // An old, isolated reading 13 days before the true base — this is the WRONG
  // answer the strict 7-day cutoff used to fall back to.
  seedSnap(db, A1, 'instagram', 'instagram', '2026-09-08', 5348, 'exact');
  // Daily readings 2026-09-21 .. 2026-09-27 (no gap at all): Sep 21 sits
  // exactly 6 days back from Sep 27, the Rule-W base.
  const vals = { '2026-09-21': 5347, '2026-09-22': 5347, '2026-09-23': 5347, '2026-09-24': 5347, '2026-09-25': 5347, '2026-09-26': 5347, '2026-09-27': 5350 };
  for (const [d, v] of Object.entries(vals)) seedSnap(db, A1, 'instagram', 'instagram', d, v, 'exact');

  const out = loadDashboard(A1);
  const card = cardFor(out, 'instagram');
  assert.ok(card, 'instagram card present');
  assert.equal(card.change7d.from.date, '2026-09-21', 'the base is the 6-day-back reading, not the 13-day-old one');
  assert.equal(card.change7d.to.date, '2026-09-27');
  assert.equal(card.delta7dAbs, 3, '5350 - 5347');
});
