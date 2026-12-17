'use strict';

// Area (a) read-model + pins audit — dashboard `_reach()` presence-over-truthiness.
//
// The dashboard read model derives a platform's "reach" (and the per-card
// `followers` value + the artist rollup `totalReach`) from the latest daily
// snapshot via `_reach(row)`. The fix under test is that `_reach()` keys off
// *presence* (`row.followers != null`) rather than truthiness: a platform whose
// real follower count is a genuine 0 must report 0, NOT silently borrow a
// different metric (monthly_listeners / listeners). The previous truthy check
// would skip past a 0 follower count and surface the Spotify-style listener
// number instead, inflating both the card and the totalReach rollup.
//
// We also guard the empty-account case: loadDashboard for an unknown account
// must return the frozen EMPTY shape without throwing.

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

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-reach-zero-'));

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
const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `dashboard-reach-zero-${_counter}.sqlite`));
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

// followers/monthly_listeners/listeners are passed through verbatim so a test
// can seed a genuine 0 alongside a populated secondary metric.
function seedSnap(db, accountId, platformKey, basePlatform, date, opts = {}) {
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
    opts.followers != null ? opts.followers : null,
    opts.monthlyListeners != null ? opts.monthlyListeners : null,
    opts.listeners != null ? opts.listeners : null,
  );
}

const A1 = '11111111-1111-1111-1111-111111111111';

test('loadDashboard: a platform with a genuine 0 followers reports reach/followers as 0 and does NOT borrow monthly_listeners', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Zero Followers Artist');
  // A single platform whose latest snapshot has an explicit 0 followers but a
  // populated monthly_listeners. Presence-over-truthiness must report 0, not
  // fall through to 12000.
  seedPlatform(db, A1, 'instagram', 'instagram', { username: 'zeroshot' });
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', {
    followers: 0,
    monthlyListeners: 12000,
  });

  const out = loadDashboard(A1);

  assert.equal(out.platformCards.length, 1);
  const card = out.platformCards[0];
  assert.equal(card.platform, 'instagram');
  // The fix: a real 0 follower count is reported as 0 — NOT the 12000 listeners.
  assert.equal(card.followers, 0);
  // The rollup is the sum of per-platform reach; it must also be 0 here.
  assert.equal(out.artist.totalReach, 0);
  closeDatabase();
});

test('loadDashboard: 0-followers platform does not inflate totalReach across a multi-platform mix', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Mixed Reach Artist');
  // instagram: real 0 followers but listeners present (must contribute 0).
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnap(db, A1, 'instagram', 'instagram', '2026-05-01', {
    followers: 0,
    listeners: 5000,
  });
  // tiktok: a normal positive follower count.
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  seedSnap(db, A1, 'tiktok', 'tiktok', '2026-05-01', { followers: 800 });
  // spotify: followers genuinely null → presence falls through to listeners.
  seedPlatform(db, A1, 'spotify', 'spotify');
  seedSnap(db, A1, 'spotify', 'spotify', '2026-05-01', { monthlyListeners: 9000 });

  const out = loadDashboard(A1);

  const byKey = Object.fromEntries(out.platformCards.map((c) => [c.platform, c]));
  // 0-followers instagram contributes 0, not 5000.
  assert.equal(byKey['instagram'].followers, 0);
  assert.equal(byKey['tiktok'].followers, 800);
  // Spotify has null followers so presence legitimately falls through to listeners.
  assert.equal(byKey['spotify'].followers, 9000);
  // totalReach = 0 + 800 + 9000 = 9800 (the 5000 listeners must NOT be borrowed).
  assert.equal(out.artist.totalReach, 9800);
  closeDatabase();
});

test('HARD-038: an enabled platform with NO snapshot reports followers = null (not 0)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Never Scraped Artist');
  // Enabled platform, but no daily_snapshots row at all — followers are UNKNOWN.
  seedPlatform(db, A1, 'instagram', 'instagram');

  const out = loadDashboard(A1);
  const card = out.platformCards.find((c) => c.platform === 'instagram');
  assert.ok(card, 'enabled platform still renders a card');
  // The fix: unknown followers is null so the adapter's `== null` guard shows
  // "—" rather than a fabricated, confident "0 followers".
  assert.equal(card.followers, null, 'no snapshot → followers null, not 0');
  closeDatabase();
});

test('loadDashboard: unknown / empty account returns the EMPTY shape without throwing', () => {
  freshDb();
  let out;
  assert.doesNotThrow(() => {
    out = loadDashboard('00000000-0000-0000-0000-000000000000');
  });
  assert.equal(out.artist, null);
  assert.deepEqual(out.platformCards, []);
  assert.deepEqual(out.recentPosts, []);
  assert.deepEqual(out.recentPostGroups, []);
  assert.equal(out.anomalies, null);
  assert.equal(out.postsIndexed, 0);
  assert.equal(out.lastIndexedAt, null);
  closeDatabase();
});

test('loadDashboard: known account with no platforms/snapshots returns artist with empty cards and zero reach', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'No Platforms Artist');
  // Account exists but has zero account_platforms and zero snapshots/posts.
  let out;
  assert.doesNotThrow(() => {
    out = loadDashboard(A1);
  });
  assert.equal(out.artist.id, A1);
  assert.equal(out.artist.name, 'No Platforms Artist');
  assert.deepEqual(out.artist.enabledPlatforms, []);
  // 2026-09-25 optimize-16 w0: no platform holds a reading, so there is no
  // total at all — null, not a fabricated 0 (absent is not 0).
  assert.equal(out.artist.totalReach, null);
  assert.equal(out.artist.lastScrapedAt, null);
  assert.deepEqual(out.platformCards, []);
  assert.deepEqual(out.recentPosts, []);
  assert.deepEqual(out.recentPostGroups, []);
  assert.equal(out.postsIndexed, 0);
  assert.equal(out.lastIndexedAt, null);
  closeDatabase();
});
