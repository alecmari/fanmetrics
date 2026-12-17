'use strict';

// Read-only MCP tool layer (mcp-server/tools.js). Seeds a temp DB via the app's
// bootstrap, closes it, reopens READ-ONLY through tools.openDb(), and exercises
// the query tools — including the weekly_sweep composite and the run_select
// read-only guard.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'mcp-tools-'));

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
const { openDb, tools } = require('../mcp-server/tools');

const DB_PATH = path.join(TEST_BASE, 'mcp.sqlite');
const NOW = '2026-06-01T00:00:00.000Z';
const ACC = 'aaaaaaaa-0000-0000-0000-0000000mcp01';

function seedAll() {
  bootstrap(DB_PATH);
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, revision, created_at, updated_at) VALUES (?, ?, 0, ?, ?)').run(ACC, 'Sweep Artist', NOW, NOW);
  const personaId = 'persona-1';
  db.prepare('INSERT INTO personas (id, account_id, name, is_primary, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?)').run(personaId, ACC, 'Alt Ego', NOW, NOW);
  db.prepare('INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, username, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?)').run(ACC, 'tiktok', 'tiktok', 'main', NOW, NOW);
  db.prepare('INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, username, persona_id, created_at, updated_at) VALUES (?, ?, ?, 1, ?, ?, ?, ?)').run(ACC, 'tiktok_2', 'tiktok', 'alt', personaId, NOW, NOW);

  const snapStmt = db.prepare('INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, monthly_listeners, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const snap = (platform, base, date, followers, monthly) => snapStmt.run(ACC, platform, base, date, `${date}T12:00:00.000Z`, followers, monthly == null ? null : monthly, '{}');
  snap('tiktok', 'tiktok', '2026-05-25', 1000, null);
  snap('tiktok', 'tiktok', '2026-06-01', 1200, null);
  snap('tiktok_2', 'tiktok', '2026-06-01', 50000, null);
  snap('spotify', 'spotify', '2026-06-01', 300, 4200);

  const relId = 'rel-1';
  db.prepare('INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(relId, ACC, 'Hit Song', 'single', '2026-01-01', 'title:rel-1', '{}', NOW, NOW);
  const pointStmt = db.prepare('INSERT INTO release_metric_points (release_id, platform_key, captured_at, streams, shazams, purchases, source, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
  const point = (platform, date, streams, extra) => pointStmt.run(relId, platform, date, streams, (extra && extra.shazams) || null, (extra && extra.purchases) || null, 'imported', JSON.stringify((extra && extra.payload) || {}));
  point('spotify', '2026-05-25', 9000, null);
  point('spotify', '2026-06-01', 10000, null);
  point('applemusic', '2026-06-01', 1500, { shazams: 12, purchases: 3, payload: { avg_daily_listeners: 40, radio_spins: 2 } });

  const info = db.prepare('INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key, post_type, caption, published_at, indexed_at, payload_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)')
    .run(ACC, 'tiktok', 'tiktok', 'ext1', 'tiktok-ext1', 'reel', 'new clip', '2026-05-29T10:00:00.000Z', NOW, '{}');
  const postId = Number(info.lastInsertRowid);
  db.prepare('INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, shares, payload_json) VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, ?3, ?4, ?5, ?6, ?7)')
    .run(postId, '2026-06-01T00:00:00.000Z', 250, 12, 9000, 4, '{}');
  closeDatabase();
}

seedAll();
const rdb = openDb(DB_PATH);

process.on('exit', () => {
  try { rdb.close(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

test('listArtists returns the seeded artist', () => {
  const out = tools.listArtists(rdb);
  assert.ok(out.artists.some((a) => a.id === ACC && a.name === 'Sweep Artist'));
});

test('getFollowers returns latest per platform with persona split', () => {
  const out = tools.getFollowers(rdb, { accountId: ACC, asOf: '2026-06-01' });
  const byKey = Object.fromEntries(out.followers.map((f) => [f.platformKey, f]));
  assert.equal(byKey.tiktok.followers, 1200, 'latest tiktok followers');
  assert.equal(byKey.tiktok_2.followers, 50000);
  assert.equal(byKey.tiktok_2.persona, 'Alt Ego', 'persona split surfaced');
});

test('getReleaseMetrics sums streams across platforms', () => {
  const out = tools.getReleaseMetrics(rdb, { accountId: ACC, releaseId: 'rel-1', asOf: '2026-06-01' });
  assert.equal(out.totalStreams, 11500, 'spotify 10000 + apple 1500');
  const apple = out.platforms.find((p) => p.platformKey === 'applemusic');
  assert.equal(apple.shazams, 12);
  assert.equal(apple.avgDailyListeners, 40, 'payload extras surfaced');
});

test('weeklySweep computes follower + stream week-deltas and gathers posts', () => {
  const s = tools.weeklySweep(rdb, { accountId: ACC, weekOf: '2026-06-01' });
  assert.equal(s.weekOf, '2026-06-01');
  assert.equal(s.priorWeek, '2026-05-25');
  const tt = s.followers.find((f) => f.platformKey === 'tiktok');
  assert.equal(tt.weekDelta, 200, '1200 - 1000');
  assert.equal(s.catalog.totalStreams, 11500);
  assert.equal(s.catalog.weekDelta, 2500, '(10000+1500) - 9000');
  assert.equal(s.postsThisWeek.length, 1);
  assert.equal(s.postsThisWeek[0].latest.views, 9000);
  assert.ok(s.coverage && Array.isArray(s.coverage.available), 'coverage report present');
});

test('getListeners surfaces Spotify monthly listeners', () => {
  const out = tools.getListeners(rdb, { accountId: ACC, asOf: '2026-06-01' });
  const sp = out.listeners.find((l) => l.platformKey === 'spotify');
  assert.equal(sp.monthlyListeners, 4200);
});

test('run_select allows a SELECT and rejects writes / multi-statements', () => {
  const ok = tools.runSelect(rdb, { sql: 'SELECT COUNT(*) AS n FROM accounts' });
  assert.ok(ok.rows[0].n >= 1);
  assert.throws(() => tools.runSelect(rdb, { sql: 'DELETE FROM accounts' }), /only SELECT/i);
  assert.throws(() => tools.runSelect(rdb, { sql: 'SELECT 1; SELECT 2' }), /single statement/i);
});

test('describeSchema lists tables and a table columns', () => {
  const all = tools.describeSchema(rdb, {});
  assert.ok(all.tables.includes('daily_snapshots'));
  const one = tools.describeSchema(rdb, { table: 'releases' });
  assert.ok(one.columns.some((c) => c.name === 'canonical_key'));
  assert.throws(() => tools.describeSchema(rdb, { table: 'no-such; DROP' }), /invalid identifier/);
});
