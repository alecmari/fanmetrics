'use strict';

// Stage 5 (hardening, fix #6) — the org-roster "total reach" must be base-aware
// and AGREE with the dashboard headline for the same artist. The old
// `r.followers || r.monthly_listeners || r.listeners` summed the spurious tiny
// Spotify-follower number for streaming artists (and borrowed the wrong metric
// for a genuine 0-follower account), so the roster reach disagreed with the
// dashboard and sorted the roster by the wrong value.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-reach-'));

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
} catch (_) { /* ok */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadWorkspace } = require('../electron/v2/read-models/workspace-read-model');
const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');

const NOW = new Date().toISOString();
const DAY = '2026-06-01';

let _n = 0;
function freshDb() {
  closeDatabase();
  _n++;
  bootstrap(path.join(TEST_BASE, `ws-reach-${_n}.sqlite`));
  return getDb();
}

function seedAccount(db, id, name) {
  db.prepare('INSERT INTO accounts (id, name, created_at, updated_at) VALUES (?,?,?,?)').run(id, name, NOW, NOW);
}
function seedPlatform(db, accountId, platformKey, basePlatform) {
  db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
              VALUES (?,?,?,1,?,?)`).run(accountId, platformKey, basePlatform, NOW, NOW);
}
function seedSnap(db, accountId, platformKey, basePlatform, { followers = null, monthlyListeners = null, listeners = null } = {}) {
  db.prepare(`INSERT INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, monthly_listeners, listeners, payload_json)
      VALUES (?,?,?,?,?,?,?,?,'{}')`)
    .run(accountId, platformKey, basePlatform, DAY, NOW, followers, monthlyListeners, listeners);
}

// 2026-09-25 optimize-16 w0-3: owner decision 10 dropped the summed roster
// "reach". The consistency this file guards now holds PER ACCOUNT: the roster's
// reading for a platform (value + named measure) equals the dashboard card's.
function rosterAudience(id) {
  const a = loadWorkspace().artists.find(x => x.id === id);
  return a ? Object.fromEntries(a.audience.map(r => [r.platformKey, { value: r.value, measure: r.measure }])) : null;
}
function dashAudience(id) {
  return Object.fromEntries(loadDashboard(id).platformCards
    .filter(c => c.followers != null)
    .map(c => [c.platform, { value: c.followers, measure: c.measure }]));
}

test('streaming artist reading is monthly_listeners, NOT the spurious tiny followers', () => {
  const db = freshDb();
  seedAccount(db, 'str', 'Streamer');
  seedPlatform(db, 'str', 'spotify', 'spotify');
  seedSnap(db, 'str', 'spotify', 'spotify', { followers: 1200, monthlyListeners: 50000 });
  assert.deepEqual(rosterAudience('str'), { spotify: { value: 50000, measure: 'monthly_listeners' } });
  assert.deepEqual(dashAudience('str'), rosterAudience('str'));
});

test('social artist reading is followers', () => {
  const db = freshDb();
  seedAccount(db, 'soc', 'Socialite');
  seedPlatform(db, 'soc', 'instagram', 'instagram');
  seedSnap(db, 'soc', 'instagram', 'instagram', { followers: 8000 });
  assert.deepEqual(rosterAudience('soc'), { instagram: { value: 8000, measure: 'followers' } });
  assert.deepEqual(dashAudience('soc'), rosterAudience('soc'));
});

test('genuine 0-follower account reads 0 (does NOT borrow another metric)', () => {
  const db = freshDb();
  seedAccount(db, 'zero', 'Newcomer');
  seedPlatform(db, 'zero', 'twitter', 'twitter');
  seedSnap(db, 'zero', 'twitter', 'twitter', { followers: 0, listeners: 999 });
  assert.deepEqual(rosterAudience('zero'), { twitter: { value: 0, measure: 'followers' } });
  assert.deepEqual(dashAudience('zero'), rosterAudience('zero'));
});

test('multi-platform artist lists each reading on its own — nothing is summed', () => {
  const db = freshDb();
  seedAccount(db, 'multi', 'Crossover');
  seedPlatform(db, 'multi', 'instagram', 'instagram');
  seedPlatform(db, 'multi', 'spotify', 'spotify');
  seedSnap(db, 'multi', 'instagram', 'instagram', { followers: 8000 });
  seedSnap(db, 'multi', 'spotify', 'spotify', { followers: 1200, monthlyListeners: 50000 });
  const a = loadWorkspace().artists.find(x => x.id === 'multi');
  assert.equal(a.totalReach, undefined, 'no cross-platform total (decision 10)');
  assert.deepEqual(rosterAudience('multi'), {
    instagram: { value: 8000, measure: 'followers' },
    spotify: { value: 50000, measure: 'monthly_listeners' },
  });
  assert.deepEqual(dashAudience('multi'), rosterAudience('multi'));
});

test('a streaming row with no listener metric is a missing reading, not 0', () => {
  const db = freshDb();
  seedAccount(db, 'apl', 'Apple Only');
  seedPlatform(db, 'apl', 'apple', 'apple');
  seedSnap(db, 'apl', 'apple', 'apple', {});
  assert.deepEqual(rosterAudience('apl'), {});
  const card = loadDashboard('apl').platformCards.find(c => c.platform === 'apple');
  assert.equal(card.followers, null);
  assert.equal(card.measure, null);
  assert.equal(card.delta7dAbs, null);
});

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});
