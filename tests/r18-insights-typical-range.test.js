'use strict';

// release-18 insights — the typical-range capsule's numbers
// (read-models/_typical-range.js) and the additive `typicalRange` row field on
// the post-history read model.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const {
  TYPICAL_RANGE_RULES, quantile, typicalRangeOf, placeInRange, typicalRangeForPost,
} = require('../electron/v2/read-models/_typical-range');

test('quantile: linear interpolation between closest ranks (PERCENTILE.INC)', () => {
  const s = [1, 2, 3, 4, 5];
  assert.equal(quantile(s, 0.25), 2);
  assert.equal(quantile(s, 0.5), 3);
  assert.equal(quantile(s, 0.75), 4);
  assert.equal(quantile([10, 20, 30, 40], 0.5), 25);
  assert.equal(quantile([10, 20, 30, 40], 0.25), 17.5);
  assert.equal(quantile([7], 0.75), 7);
  assert.equal(quantile([], 0.5), null);
});

test('typicalRangeOf: the median-centred middle half; one viral post barely moves it', () => {
  const base = [100, 120, 140, 160, 180, 200, 220];
  const r = typicalRangeOf(base);
  assert.deepEqual(r, { p25: 130, p50: 160, p75: 190, n: 7 });
  const viral = typicalRangeOf([...base.slice(0, 6), 5_000_000]);
  assert.equal(viral.p50, 160);
  assert.equal(viral.p75, 190);
});

test('typicalRangeOf: fewer than 5 measured posts → null (no capsule)', () => {
  assert.equal(TYPICAL_RANGE_RULES.MIN_POSTS, 5);
  assert.equal(typicalRangeOf([1, 2, 3, 4]), null);
  assert.equal(typicalRangeOf([]), null);
  assert.equal(typicalRangeOf(null), null);
});

test('typicalRangeOf: zeros, nulls and non-numbers are not views and do not count', () => {
  assert.equal(typicalRangeOf([0, 0, null, 'x', 5, 6, 7, 8]), null);
  assert.equal(typicalRangeOf([0, 5, 6, 7, 8, 9]).n, 5);
});

test('placeInRange: below / within / above, edges within', () => {
  const r = { p25: 100, p50: 150, p75: 200 };
  assert.equal(placeInRange(50, r), 'below');
  assert.equal(placeInRange(100, r), 'within');
  assert.equal(placeInRange(200, r), 'within');
  assert.equal(placeInRange(201, r), 'above');
  assert.equal(placeInRange(null, r), null);
  assert.equal(placeInRange(100, null), null);
});

test('typicalRangeForPost: carries the range, the position and whether the post is still young', () => {
  const r = { p25: 100, p50: 150, p75: 200, n: 9 };
  const old = typicalRangeForPost({ views: 250, publishedDay: '2026-10-01' }, r, { anchorDate: '2026-10-20' });
  assert.deepEqual(old, { p25: 100, p50: 150, p75: 200, n: 9, weeks: 12, position: 'above', young: false });
  const young = typicalRangeForPost({ views: 20, publishedDay: '2026-10-17' }, r, { anchorDate: '2026-10-20' });
  assert.equal(young.young, true);
  assert.equal(young.position, 'below');
  assert.equal(typicalRangeForPost({ views: null }, r), null);
  assert.equal(typicalRangeForPost({ views: 10 }, null), null);
});

// ── the read model ──────────────────────────────────────────────────────────

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r18-typical-range-'));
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
} catch (_) { /* optional */ }

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');

let n = 0;
function freshDb() {
  closeDatabase();
  n += 1;
  bootstrap(path.join(TEST_BASE, `tr-${n}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const A1 = '44444444-4444-4444-4444-444444444444';
const NOW = '2026-10-20T10:00:00.000Z';
const DAY = 86_400_000;
const daysBefore = (back) => new Date(Date.parse('2026-10-20T15:00:00Z') - back * DAY).toISOString();

function seedAccount(db) {
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(A1, 'Range Artist', NOW, NOW);
}
let ext = 0;
function seedPost(db, { back, views, type = 'reel', base = 'instagram' }) {
  ext += 1;
  const info = db.prepare(`INSERT INTO posts
    (account_id, platform_key, base_platform, external_post_id, canonical_key, post_type, caption, title, description, url, published_at, indexed_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, NULL)`)
    .run(A1, base, base, `x${ext}`, `${base}:x${ext}`, type, `post ${ext}`, daysBefore(back), NOW);
  db.prepare(`INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, shares, saves, engagement_rate)
    VALUES (?, ?, ?, 1, 1, ?, NULL, NULL, NULL)`).run(info.lastInsertRowid, A1, '2026-10-20T12:00:00.000Z', views);
  return info.lastInsertRowid;
}

test('loadPostHistory: typicalRange over the last 12 weeks, settled posts, same platform + category', () => {
  const db = freshDb();
  seedAccount(db);
  // Population: settled reels inside 12 weeks.
  for (const [back, views] of [[10, 100], [20, 200], [30, 300], [40, 400], [50, 500]]) seedPost(db, { back, views });
  // Outside the population: too old, too young, other category, other platform.
  seedPost(db, { back: 100, views: 90_000 });
  const young = seedPost(db, { back: 2, views: 50 });
  seedPost(db, { back: 15, views: 70_000, type: 'image' });
  seedPost(db, { back: 15, views: 80_000, base: 'tiktok' });

  const out = loadPostHistory(A1, { limit: 50 });
  const row = out.posts.find((p) => p.id === young);
  assert.ok(row.typicalRange, 'young post still placed against the range');
  assert.equal(row.typicalRange.n, 5);
  assert.equal(row.typicalRange.p25, 200);
  assert.equal(row.typicalRange.p50, 300);
  assert.equal(row.typicalRange.p75, 400);
  assert.equal(row.typicalRange.weeks, 12);
  assert.equal(row.typicalRange.position, 'below');
  assert.equal(row.typicalRange.young, true);
  // A category with fewer than 5 posts gets no range.
  const img = out.posts.find((p) => p.postType === 'image');
  assert.equal(img.typicalRange, null);
  // typicalMultiple is computed exactly as before (its own 90-day median).
  assert.ok('typicalMultiple' in row);
  closeDatabase();
});

test('loadPostHistory: no posts → no rows; a post with no views → typicalRange null', () => {
  const db = freshDb();
  seedAccount(db);
  const out = loadPostHistory(A1);
  assert.deepEqual(out.posts, []);
  ext += 1;
  db.prepare(`INSERT INTO posts
    (account_id, platform_key, base_platform, external_post_id, canonical_key, post_type, caption, title, description, url, published_at, indexed_at, deleted_at)
    VALUES (?, 'instagram', 'instagram', ?, ?, 'reel', 'x', NULL, NULL, NULL, ?, ?, NULL)`)
    .run(A1, `y${ext}`, `instagram:y${ext}`, daysBefore(3), NOW);
  const out2 = loadPostHistory(A1);
  assert.equal(out2.posts.length, 1);
  assert.equal(out2.posts[0].typicalRange, null);
  closeDatabase();
});

// fix round 1 — the range is the post's OWN account, never pooled across a
// second account on the same base platform.
function seedKeyedPost(db, { back, views, key, base = 'instagram', type = 'reel' }) {
  ext += 1;
  const info = db.prepare(`INSERT INTO posts
    (account_id, platform_key, base_platform, external_post_id, canonical_key, post_type, caption, title, description, url, published_at, indexed_at, deleted_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, NULL, NULL, ?, ?, NULL)`)
    .run(A1, key, base, `k${ext}`, `${key}:k${ext}`, type, `post ${ext}`, daysBefore(back), NOW);
  db.prepare(`INSERT INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, shares, saves, engagement_rate)
    VALUES (?, ?, ?, 1, 1, ?, NULL, NULL, NULL)`).run(info.lastInsertRowid, A1, '2026-10-20T12:00:00.000Z', views);
  return info.lastInsertRowid;
}

test('loadPostHistory: a small second account is measured against its OWN range, not the big account\'s', () => {
  const db = freshDb();
  seedAccount(db);
  for (const [back, views] of [[10, 90_000], [20, 100_000], [30, 110_000], [40, 120_000], [50, 130_000]]) {
    seedKeyedPost(db, { back, views, key: 'instagram' });
  }
  for (const [back, views] of [[11, 900], [21, 1000], [31, 1100], [41, 1200], [51, 1300]]) {
    seedKeyedPost(db, { back, views, key: 'instagram_2' });
  }
  const small = seedKeyedPost(db, { back: 3, views: 1150, key: 'instagram_2' });
  const big = seedKeyedPost(db, { back: 3, views: 115_000, key: 'instagram' });
  const out = loadPostHistory(A1, { limit: 50 });
  const s = out.posts.find((p) => p.id === small).typicalRange;
  assert.equal(s.p50, 1100, 'the small account\'s own median');
  assert.equal(s.position, 'within', 'never "below" because a bigger account shares the platform');
  const b = out.posts.find((p) => p.id === big).typicalRange;
  assert.equal(b.p50, 110_000);
  assert.equal(b.position, 'within');
  closeDatabase();
});
