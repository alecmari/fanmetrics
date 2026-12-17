'use strict';

// Dashboard read-model metric honesty — HARD-002 / HARD-008.
//
// Two fabricated-zero classes the dashboard "Recent posts" section must NOT
// commit:
//   HARD-002 — a post with NO post_metric_points row LEFT JOINs to NULL. The
//     read model must emit likes/comments/views = null (not 0) so the renderer
//     renders "—" instead of a confident "0 likes".
//   HARD-008 — Bluesky has no impression metric, so the read model nulls its
//     views regardless of the stored value. Facebook is NO LONGER in this class:
//     it genuinely reports views (DOM scrape + null-honest Graph path), so a real
//     FB view count flows through like any other view-reporting platform.
//
// These are read-model-level assertions: they call loadDashboard against a real
// SQLite DB and inspect the returned recentPosts view models.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'dashboard-metric-null-'));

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
  bootstrap(path.join(TEST_BASE, `dashboard-metric-null-${_counter}.sqlite`));
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const NOW = '2026-06-01T10:00:00.000Z';
const A1 = '33333333-3333-3333-3333-333333333333';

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
function seedPost(db, accountId, platformKey, basePlatform, extId) {
  const info = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       caption, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, extId, `${platformKey}:${extId}`,
         `post ${extId}`, NOW, NOW);
  return info.lastInsertRowid;
}
function seedMetric(db, postId, { likes = null, comments = null, views = null }) {
  db.prepare(`
    INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, payload_json)
    VALUES (?, (SELECT account_id FROM posts WHERE id = ?), ?, ?, ?, ?, '{}')
  `).run(postId, postId, NOW, likes, comments, views);
}

function findPost(out, extId) {
  return out.recentPosts.find((p) => p.externalPostId === extId);
}

// ── HARD-002: absent metric point → null, not 0 ──────────────────────────────

test('HARD-002: a post with NO metric point returns likes/comments/views = null', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Honesty Artist');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  seedPost(db, A1, 'tiktok', 'tiktok', 'NOMETRIC'); // no post_metric_points row

  const out = loadDashboard(A1);
  const p = findPost(out, 'NOMETRIC');
  assert.ok(p, 'post is present in recentPosts');
  assert.equal(p.likes, null, 'absent likes is null, not 0');
  assert.equal(p.comments, null, 'absent comments is null, not 0');
  assert.equal(p.views, null, 'absent views is null, not 0');
  closeDatabase();
});

test('HARD-002: a real measured 0 is preserved (not nulled)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Honesty Artist');
  seedPlatform(db, A1, 'tiktok', 'tiktok');
  const id = seedPost(db, A1, 'tiktok', 'tiktok', 'REALZERO');
  seedMetric(db, id, { likes: 0, comments: 0, views: 0 });

  const out = loadDashboard(A1);
  const p = findPost(out, 'REALZERO');
  assert.ok(p, 'post is present');
  assert.equal(p.likes, 0, 'a genuinely measured 0 likes is preserved');
  assert.equal(p.comments, 0, 'a genuinely measured 0 comments is preserved');
  // HARD-019 REVERSES the third assertion, which used to read `0`. Likes and
  // comments can genuinely be zero; `views` is a LIFETIME counter and cannot be
  // read as 0 by a working collector — across the owner's workspace not one of
  // TikTok's 3,213 view rows is 0, while the platforms with fabricated zeros
  // have thousands. A 0 here is a failed read and must render "—".
  assert.equal(p.views, null, 'a 0 on a lifetime view counter is a failed read, not a measurement');
  closeDatabase();
});

// ── HARD-008 (revised): FB now reports views; only Bluesky is view-less ───────

test('FB views flow through: a real DOM-scraped FB view count is preserved', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'FB Artist');
  seedPlatform(db, A1, 'facebook', 'facebook');
  const id = seedPost(db, A1, 'facebook', 'facebook', 'FBPOST');
  // The DOM scraper genuinely extracts FB view counts ("N views"/"N plays").
  seedMetric(db, id, { likes: 12, comments: 3, views: 8200 });

  const out = loadDashboard(A1);
  const p = findPost(out, 'FBPOST');
  assert.ok(p, 'fb post present');
  assert.equal(p.views, 8200, 'FB is no longer blanket-nulled — real view count flows through');
  assert.equal(p.likes, 12, 'real FB likes preserved');
  assert.equal(p.comments, 3, 'real FB comments preserved');
  closeDatabase();
});

test('FB absent view metric stays null (not fabricated 0)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'FB Artist');
  seedPlatform(db, A1, 'facebook', 'facebook');
  const id = seedPost(db, A1, 'facebook', 'facebook', 'FBNOVIEW');
  // A photo/text FB post has no view metric — the scraper stores null, never 0.
  seedMetric(db, id, { likes: 4, comments: 1, views: null });

  const out = loadDashboard(A1);
  const p = findPost(out, 'FBNOVIEW');
  assert.ok(p, 'fb post present');
  assert.equal(p.views, null, 'absent FB views stays null → renderer shows "—"');
  closeDatabase();
});

test('HARD-008: Bluesky post returns views = null', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'BS Artist');
  seedPlatform(db, A1, 'bluesky', 'bluesky');
  const id = seedPost(db, A1, 'bluesky', 'bluesky', 'BSPOST');
  seedMetric(db, id, { likes: 5, comments: 1, views: 0 });

  const out = loadDashboard(A1);
  const p = findPost(out, 'BSPOST');
  assert.ok(p, 'bluesky post present');
  assert.equal(p.views, null, 'Bluesky has no impressions → views null');
  closeDatabase();
});
