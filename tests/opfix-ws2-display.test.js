'use strict';

// WS2 honest-display: DISP-1 (Facebook posts → "—" not "0 views") and
// DISP-4 (persona reach is base-aware: Spotify uses monthly_listeners).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opfix-ws2disp-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'), filename: require.resolve('electron-log'), loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
const { loadPersonas } = require('../electron/v2/read-models/personas-read-model');

let _c = 0;
function freshDb() { closeDatabase(); _c++; bootstrap(path.join(TEST_BASE, `d-${_c}.sqlite`)); }
process.on('exit', () => { try { closeDatabase(); } catch (_) {} try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {} });

const NOW = '2026-06-10T00:00:00Z';
const A1 = 'aaaaaaaa-0000-0000-0000-0000000disp1';

function acct() {
  getDb().prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(A1, 'Disp Artist', null, NOW, NOW);
}
function post(id, base, views) {
  getDb().prepare(`INSERT INTO posts (id, account_id, platform_key, base_platform, external_post_id, canonical_key, caption, published_at, indexed_at, payload_json)
    VALUES (?,?,?,?,?,?,?,?,?, '{}')`).run(id, A1, base, base, 'ext' + id, base + ':ext' + id, base + ' post', '2026-06-0' + id + 'T00:00:00Z', NOW);
  getDb().prepare(`INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, engagement_rate, payload_json)
    VALUES (?1,(SELECT account_id FROM posts WHERE id = ?1),?2,?3,?4,?5,?6, '{}')`).run(id, NOW, 5, 1, views, 0.1);
}

test('DISP-1: Bluesky posts report views=null (—); FB + IG real views are kept', () => {
  freshDb(); acct();
  post(1, 'bluesky', 0);      // no impression metric → null
  post(2, 'instagram', 1234); // real → kept
  post(3, 'facebook', 4200);  // FB reports real views now → kept
  const vm = loadPostHistory(A1, {});
  const bs = vm.posts.find((p) => p.basePlatform === 'bluesky');
  const ig = vm.posts.find((p) => p.basePlatform === 'instagram');
  const fb = vm.posts.find((p) => p.basePlatform === 'facebook');
  assert.equal(bs.views, null, 'bluesky views nulled so the renderer shows —');
  assert.equal(ig.views, 1234, 'instagram real views preserved');
  assert.equal(fb.views, 4200, 'facebook real views preserved (no longer blanket-nulled)');
});

test('DISP-4: persona reach uses monthly_listeners for Spotify (not followers)', () => {
  freshDb(); acct();
  getDb().prepare('INSERT INTO personas (id, account_id, name, is_primary, created_at, updated_at) VALUES (?,?,?,?,?,?)')
    .run('p1', A1, 'Main', 1, NOW, NOW);
  getDb().prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, username, persona_id, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,?)`).run(A1, 'spotify', 'spotify', 1, 'eliasthorne', 'p1', NOW, NOW);
  getDb().prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, monthly_listeners, payload_json)
    VALUES (?,?,?,?,?,?,?, '{}')`).run(A1, 'spotify', 'spotify', '2026-06-10', NOW, 2017, 2776);
  const vm = loadPersonas(A1);
  const spotify = vm.personas[0].platforms.find((p) => p.platformKey === 'spotify');
  assert.equal(spotify.followers, 2776, 'Spotify reach = monthly_listeners, not the followers column (2017)');
});
