'use strict';

// Persona-aware aggregation (3.5 rewrite, Stage 3a). Personas are a SOCIAL-ONLY
// layer over the existing compound-account model: a persona maps to a set of
// account_platforms rows via persona_id. "All personas" (personaId null) MUST
// reproduce today's artist-total behavior byte-for-byte; a specific persona
// scopes posts/snapshots to its enabled platform_keys; an unknown persona falls
// back to the artist total. Covers dashboard + trends + calendar + post-history.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'persona-scoping-'));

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
const { upsertPersona, assignPlatformToPersona } = require('../electron/v2/write-models/personas');
const { loadDashboard } = require('../electron/v2/read-models/dashboard-read-model');
const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
const { loadTrends } = require('../electron/v2/read-models/trends-read-model');
const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `persona-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = new Date().toISOString();
const A1 = 'aaaaaaaa-0000-0000-0000-0000000000a1';
const UNKNOWN_PERSONA = 'pppppppp-0000-0000-0000-00000000ffff';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, name, null, NOW, NOW);
}
function seedPlatform(db, accountId, platformKey, basePlatform) {
  db.prepare(`
    INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, ?)
  `).run(accountId, platformKey, basePlatform, NOW, NOW);
}
function seedSnapshot(db, accountId, platformKey, basePlatform, snapshotDate, followers) {
  db.prepare(`
    INSERT OR IGNORE INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, snapshotDate, NOW, followers);
}
function seedPost(db, accountId, platformKey, basePlatform, externalId, publishedAt) {
  const canonicalKey = `${platformKey}\x00${externalId}`;
  db.prepare(`
    INSERT OR IGNORE INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       caption, published_at, indexed_at, deleted_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, '{}')
  `).run(accountId, platformKey, basePlatform, externalId, canonicalKey, 'Post', publishedAt, NOW);
}

// Seed an artist with two personas mapping to DISJOINT platform_keys:
//   Persona Alpha -> [instagram]
//   Persona Beta  -> [tiktok]
// plus an UNASSIGNED platform (youtube) that belongs to neither persona — the
// artist total includes it but neither persona scope does.
function seedTwoPersonas(db) {
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  seedPlatform(db, A1, 'youtube', 'youtube');

  const alpha = upsertPersona({ accountId: A1, name: 'Alpha', isPrimary: true });
  const beta = upsertPersona({ accountId: A1, name: 'Beta', isPrimary: false });
  assignPlatformToPersona({ accountId: A1, platformKey: 'instagram', personaId: alpha.id });
  assignPlatformToPersona({ accountId: A1, platformKey: 'tiktok', personaId: beta.id });
  // youtube intentionally left unassigned (persona_id NULL).

  // Snapshots: 10 days each so delta math is well-defined per platform.
  for (let i = 0; i < 10; i++) {
    const d = new Date('2026-04-01T00:00:00.000Z');
    d.setUTCDate(d.getUTCDate() + i);
    const dk = d.toISOString().slice(0, 10);
    seedSnapshot(db, A1, 'instagram', 'instagram', dk, 1000 + i * 100);
    seedSnapshot(db, A1, 'tiktok',    'tiktok',    dk, 2000 + i * 50);
    seedSnapshot(db, A1, 'youtube',   'youtube',   dk, 500 + i * 10);
  }

  // Posts (April 2026, noon UTC so local-day bucketing lands in April everywhere).
  seedPost(db, A1, 'instagram', 'instagram', 'ig1', '2026-04-05T12:00:00.000Z');
  seedPost(db, A1, 'instagram', 'instagram', 'ig2', '2026-04-06T12:00:00.000Z');
  seedPost(db, A1, 'tiktok',    'tiktok',    'tt1', '2026-04-07T12:00:00.000Z');
  seedPost(db, A1, 'youtube',   'youtube',   'yt1', '2026-04-08T12:00:00.000Z');

  return { alpha: alpha.id, beta: beta.id };
}

// ---------------------------------------------------------------------------
// 1) NULL persona == no opts == artist total (NO REGRESSION).
// ---------------------------------------------------------------------------

test('dashboard: personaId null is byte-for-byte equal to no-opts (artist total)', () => {
  freshDb();
  const db = getDb();
  seedTwoPersonas(db);

  const bare = loadDashboard(A1);
  const explicitNull = loadDashboard(A1, { personaId: null });
  assert.deepStrictEqual(explicitNull, bare, 'null persona must reproduce the artist total exactly');
  // Artist total spans all three platforms.
  assert.strictEqual(bare.platformCards.length, 3);
  closeDatabase();
});

test('trends / calendar / postHistory: personaId null equals no-opts (artist total)', () => {
  freshDb();
  const db = getDb();
  seedTwoPersonas(db);

  assert.deepStrictEqual(loadTrends(A1, { personaId: null }), loadTrends(A1, {}));
  assert.deepStrictEqual(loadCalendar(A1, 2026, 4, { personaId: null }), loadCalendar(A1, 2026, 4));
  assert.deepStrictEqual(loadPostHistory(A1, { personaId: null }), loadPostHistory(A1, {}));
  // Artist post total = 4 (2 IG + 1 TT + 1 YT).
  assert.strictEqual(loadPostHistory(A1, {}).total, 4);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// 2) A specific persona scopes to its platform_keys ONLY.
// ---------------------------------------------------------------------------

test('dashboard: a persona scopes platformCards + recentPosts to its keys only', () => {
  freshDb();
  const db = getDb();
  const { alpha, beta } = seedTwoPersonas(db);

  const a = loadDashboard(A1, { personaId: alpha });
  assert.deepStrictEqual(a.platformCards.map(c => c.platform), ['instagram'],
    'Alpha only owns instagram');
  // Reach scoped to instagram's latest snapshot only (1900), not the artist total.
  assert.strictEqual(a.artist.totalReach, 1900);
  // recentPosts limited to instagram (ig1, ig2).
  assert.deepStrictEqual(a.recentPosts.map(p => p.platform).sort(), ['instagram', 'instagram']);
  assert.strictEqual(a.postsIndexed, 2);

  const b = loadDashboard(A1, { personaId: beta });
  assert.deepStrictEqual(b.platformCards.map(c => c.platform), ['tiktok']);
  assert.strictEqual(b.artist.totalReach, 2450); // tiktok day 10: 2000 + 9*50
  assert.deepStrictEqual(b.recentPosts.map(p => p.platform), ['tiktok']);
  assert.strictEqual(b.postsIndexed, 1);
  closeDatabase();
});

test('trends: a persona scopes the platforms list to its keys only', () => {
  freshDb();
  const db = getDb();
  const { alpha, beta } = seedTwoPersonas(db);

  const a = loadTrends(A1, { personaId: alpha });
  assert.deepStrictEqual(a.platforms.map(p => p.platformKey), ['instagram']);

  const b = loadTrends(A1, { personaId: beta });
  assert.deepStrictEqual(b.platforms.map(p => p.platformKey), ['tiktok']);

  // Artist total spans all three platforms.
  const all = loadTrends(A1, {});
  assert.deepStrictEqual(all.platforms.map(p => p.platformKey).sort(), ['instagram', 'tiktok', 'youtube']);
  closeDatabase();
});

test('calendar: a persona scopes the month posts + tracked pills to its keys only', () => {
  freshDb();
  const db = getDb();
  const { alpha, beta } = seedTwoPersonas(db);

  const a = loadCalendar(A1, 2026, 4, { personaId: alpha });
  assert.strictEqual(a.totalPosts, 2, 'Alpha sees only its 2 instagram posts');
  assert.deepStrictEqual(Object.keys(a.platformCounts), ['instagram']);
  assert.deepStrictEqual(a.trackedPlatforms.map(p => p.platformKey), ['instagram']);
  assert.strictEqual(a.totalIndexed, 2, 'indexed totals scoped to the persona too');

  const b = loadCalendar(A1, 2026, 4, { personaId: beta });
  assert.strictEqual(b.totalPosts, 1);
  assert.deepStrictEqual(b.trackedPlatforms.map(p => p.platformKey), ['tiktok']);
  closeDatabase();
});

test('postHistory: a persona scopes the post list to its keys only', () => {
  freshDb();
  const db = getDb();
  const { alpha, beta } = seedTwoPersonas(db);

  const a = loadPostHistory(A1, { personaId: alpha });
  assert.strictEqual(a.total, 2);
  assert.ok(a.posts.every(p => p.platform === 'instagram'));

  const b = loadPostHistory(A1, { personaId: beta });
  assert.strictEqual(b.total, 1);
  assert.strictEqual(b.posts[0].platform, 'tiktok');
  closeDatabase();
});

test('postHistory: persona scope COMPOSES with the explicit platform filter (both apply)', () => {
  freshDb();
  const db = getDb();
  const { alpha } = seedTwoPersonas(db);

  // Alpha owns instagram; asking for tiktok within Alpha's scope ⇒ empty (AND).
  const crossed = loadPostHistory(A1, { personaId: alpha, platform: 'tiktok' });
  assert.strictEqual(crossed.total, 0, 'platform filter AND persona scope ⇒ disjoint ⇒ empty');

  // Asking for instagram within Alpha's scope ⇒ Alpha's instagram posts.
  const matched = loadPostHistory(A1, { personaId: alpha, platform: 'instagram' });
  assert.strictEqual(matched.total, 2);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// 3) Unknown persona id falls back to the artist total.
// ---------------------------------------------------------------------------

test('dashboard / postHistory: unknown personaId falls back to the artist total', () => {
  freshDb();
  const db = getDb();
  seedTwoPersonas(db);

  const dash = loadDashboard(A1, { personaId: UNKNOWN_PERSONA });
  assert.deepStrictEqual(dash, loadDashboard(A1), 'unknown persona ⇒ artist total (no scoping)');
  assert.strictEqual(dash.platformCards.length, 3);

  const ph = loadPostHistory(A1, { personaId: UNKNOWN_PERSONA });
  assert.strictEqual(ph.total, 4, 'unknown persona ⇒ all artist posts');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// 4) Persona that exists but owns NO enabled platforms ⇒ honest empty scope.
// ---------------------------------------------------------------------------

test('dashboard / postHistory: a persona with zero platforms ⇒ honest empty, NOT artist total', () => {
  freshDb();
  const db = getDb();
  seedTwoPersonas(db);
  // A real persona with no assigned platforms.
  const ghost = upsertPersona({ accountId: A1, name: 'Ghost', isPrimary: false });

  const dash = loadDashboard(A1, { personaId: ghost.id });
  assert.deepStrictEqual(dash.platformCards, [], 'no platforms ⇒ no cards (not the 3-platform artist total)');
  assert.deepStrictEqual(dash.recentPosts, []);
  // 2026-09-25 optimize-16 w0: an empty scope has no reading, so no total —
  // null, not a fabricated 0 (absent is not 0).
  assert.strictEqual(dash.artist.totalReach, null);
  assert.strictEqual(dash.postsIndexed, 0);

  const ph = loadPostHistory(A1, { personaId: ghost.id });
  assert.strictEqual(ph.total, 0, 'empty persona ⇒ honest empty, never the artist total');

  const trends = loadTrends(A1, { personaId: ghost.id });
  assert.deepStrictEqual(trends.platforms, []);

  const cal = loadCalendar(A1, 2026, 4, { personaId: ghost.id });
  assert.strictEqual(cal.totalPosts, 0);
  assert.deepStrictEqual(cal.trackedPlatforms, []);
  closeDatabase();
});
