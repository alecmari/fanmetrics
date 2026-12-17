'use strict';

// FIX 1 — Facebook follower flip-flop creates fake deltas.
//
// FB follower counts alternate between a rounded DOM value ("13K" → 13000) and
// an exact value (13,602) across scrapes. The dashboard's Δ7d delta used to
// difference whatever two endpoints bracketed the 7-day window regardless of
// provenance tier, so an exact latest minus a rounded 7d-prior manufactured a
// "+602 followers" step that never happened (and the reverse manufactured a
// crater). The read model now refuses to difference across provenance tiers:
// it differences against the most-recent SAME-tier prior in the window, and if
// none exists it suppresses the delta (null) rather than reporting a rounding
// artifact as a real gain/loss.
//
// These are read-model-level assertions against a real SQLite DB. The discrete
// daily_snapshots.followers_source column is the provenance the read model now
// reads for the delta guard (production stamps it via write-models/snapshots.js).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-flipflop-'));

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
  bootstrap(path.join(TEST_BASE, `dashboard-flipflop-${_counter}.sqlite`));
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A1 = '44444444-4444-4444-4444-444444444444';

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
// Seed a daily_snapshots row with an explicit followers_source (discrete column).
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

// ── Flip-flop suppression: exact latest vs rounded 7d-prior → no fake delta ───

test('flip-flop: exact latest with only rounded priors in the window suppresses the delta', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Flip Flop FB');
  seedPlatform(db, A1, 'facebook', 'facebook');
  // 10 days 2026-04-01..2026-04-10. Every prior day is the rounded "13K" (13000);
  // only the latest day resolved the exact 13,602. The 7d-prior anchor (04-03) is
  // rounded, and there is NO exact prior at/before it → suppress.
  for (let i = 1; i <= 9; i++) {
    const d = `2026-04-0${i}`;
    seedSnap(db, A1, 'facebook', 'facebook', d, 13000, 'rounded');
  }
  seedSnap(db, A1, 'facebook', 'facebook', '2026-04-10', 13602, 'exact');

  const out = loadDashboard(A1);
  const card = cardFor(out, 'facebook');
  assert.ok(card, 'fb card present');
  assert.equal(card.followers, 13602, 'headline uses the latest exact value');
  assert.equal(card.delta7dAbs, null, 'no fake "+602" — cross-tier delta suppressed');
  assert.equal(card.delta7d, null, 'percentage suppressed too');
  closeDatabase();
});

// ── Same-tier differencing still works (the common case) ──────────────────────

test('same-tier: all-exact history reports the real 7d delta', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Steady FB');
  seedPlatform(db, A1, 'facebook', 'facebook');
  // 04-04 exact 13100 → 04-10 exact 13600. Genuine +500 over the window.
  // 2026-09-27 optimize-16 u211 outbound-parity fix: the base reading is now
  // the newest one at least 6 days back (Rule W's BASE_MIN_DAYS, matching the
  // weekly brief's usual.js — see dashboard-read-model.js's change7d), not
  // strictly 7+ days back, so 04-04 (6 days back) is the base, not 04-03.
  const vals = [13000, 13100, 13200, 13300, 13400, 13450, 13500, 13600];
  const dates = ['2026-04-03', '2026-04-04', '2026-04-05', '2026-04-06', '2026-04-07', '2026-04-08', '2026-04-09', '2026-04-10'];
  for (let i = 0; i < dates.length; i++) {
    seedSnap(db, A1, 'facebook', 'facebook', dates[i], vals[i], 'exact');
  }
  const out = loadDashboard(A1);
  const card = cardFor(out, 'facebook');
  assert.equal(card.delta7dAbs, 500, 'real same-tier delta preserved (13600 - 13100)');
  closeDatabase();
});

// ── Prefer the most-recent SAME-tier prior over a nearer cross-tier one ───────

test('mixed: differences against the same-tier exact prior, not a nearer rounded row', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Mixed FB');
  seedPlatform(db, A1, 'facebook', 'facebook');
  // Latest 04-10 exact 14000. 7d cutoff = 04-03.
  //   04-03 rounded 13000  (the nearest prior at/before cutoff, but wrong tier)
  //   04-02 exact  13500   (the most-recent SAME-tier prior → should be chosen)
  //   04-01 exact  13400
  seedSnap(db, A1, 'facebook', 'facebook', '2026-04-01', 13400, 'exact');
  seedSnap(db, A1, 'facebook', 'facebook', '2026-04-02', 13500, 'exact');
  seedSnap(db, A1, 'facebook', 'facebook', '2026-04-03', 13000, 'rounded');
  seedSnap(db, A1, 'facebook', 'facebook', '2026-04-08', 13900, 'exact');
  seedSnap(db, A1, 'facebook', 'facebook', '2026-04-09', 13950, 'exact');
  seedSnap(db, A1, 'facebook', 'facebook', '2026-04-10', 14000, 'exact');

  const out = loadDashboard(A1);
  const card = cardFor(out, 'facebook');
  // 14000 - 13500 (same-tier exact) = 500, NOT 14000 - 13000 (rounded) = 1000.
  assert.equal(card.delta7dAbs, 500, 'differenced against the same-tier exact prior');
  closeDatabase();
});

// ── graph and exact are the SAME top tier — a graph↔exact transition is real ──

// 2026-09-25 optimize-16 w0-3: the Δ7d rule is now the shared audienceChange()
// primitive, which matches source STRINGS exactly (owner-adopted plan, theme A:
// "exact source matching rather than similar rank"). graph and exact are two
// different instruments, so a graph latest with only exact priors has no
// like-for-like 7-day change; the card says why instead of printing +600.
test('graph and exact are different sources: the cross-source delta is suppressed and explained', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Graph Exact FB');
  seedPlatform(db, A1, 'facebook', 'facebook');
  seedSnap(db, A1, 'facebook', 'facebook', '2026-04-03', 13000, 'exact');
  seedSnap(db, A1, 'facebook', 'facebook', '2026-04-04', 13100, 'exact');
  seedSnap(db, A1, 'facebook', 'facebook', '2026-04-10', 13600, 'graph');

  const out = loadDashboard(A1);
  const card = cardFor(out, 'facebook');
  assert.equal(card.delta7dAbs, null, 'graph vs exact is not like-for-like');
  assert.equal(card.change7d.reason, 'source-changed');
  assert.equal(card.change7d.sourceChanged, true);
  closeDatabase();
});

// ── Legacy NULL source rows behave as one (rounded) tier → unchanged behavior ──

test('legacy: NULL-source history all differences normally (byte-compatible)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Legacy FB');
  seedPlatform(db, A1, 'facebook', 'facebook');
  // No followers_source at all (legacy rows). All treated as the same tier, so
  // the delta is computed exactly as before this fix.
  seedSnap(db, A1, 'facebook', 'facebook', '2026-04-03', 13000, null);
  seedSnap(db, A1, 'facebook', 'facebook', '2026-04-06', 13200, null);
  seedSnap(db, A1, 'facebook', 'facebook', '2026-04-10', 13500, null);

  const out = loadDashboard(A1);
  const card = cardFor(out, 'facebook');
  assert.equal(card.delta7dAbs, 500, 'legacy NULL-source rows difference normally (13500 - 13000)');
  closeDatabase();
});
