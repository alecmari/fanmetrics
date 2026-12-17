'use strict';

// PERF/036 correctness guard — the "latest metric point per post" subqueries in
// the read models are now account-scoped (WHERE account_id = ? against
// idx_pmp_account_post_captured). This test proves the scoping is PURELY a
// performance change: for a target account, the read-model output with another
// tenant's metric points present in the table is byte-identical to the output
// with the target account alone (i.e. scoping dropped no rows and leaked none).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'pmp-account-scoping-'));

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
const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `pmp-scoping-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const NOW = '2026-06-20T10:00:00.000Z';
const A1 = 'aaaaaaaa-1111-1111-1111-111111111111';
const A2 = 'bbbbbbbb-2222-2222-2222-222222222222';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

function seedPost(db, accountId, extId, publishedAt) {
  const info = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       post_type, caption, published_at, indexed_at, payload_json)
    VALUES (?, 'instagram', 'instagram', ?, ?, 'reel', ?, ?, ?, '{}')
  `).run(accountId, extId, `instagram:${extId}`, `caption ${extId}`, publishedAt, NOW);
  return info.lastInsertRowid;
}

// Mirrors the production write path (write-models/posts.js upsertMetricPoint):
// account_id is populated on every point.
function seedMetric(db, postId, capturedAt, { likes, comments, views }) {
  db.prepare(`
    INSERT INTO post_metric_points
      (post_id, account_id, captured_at, likes, comments, views)
    VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, ?3, ?4, ?5)
  `).run(postId, capturedAt, likes ?? null, comments ?? null, views ?? null);
}

// Seeds A1's fixture: two posts, each with an older point and a LATEST point —
// so the latest-per-post pick is actually exercised. Returns nothing; post ids
// are deterministic per fresh DB (AUTOINCREMENT from 1).
function seedTargetAccount(db) {
  seedAccount(db, A1, 'Target Artist');
  const p1 = seedPost(db, A1, 'IG-1', '2026-06-01T12:00:00.000Z');
  seedMetric(db, p1, '2026-06-02T00:00:00.000Z', { likes: 10, comments: 1, views: 100 });
  seedMetric(db, p1, '2026-06-10T00:00:00.000Z', { likes: 50, comments: 5, views: 900 });
  const p2 = seedPost(db, A1, 'IG-2', '2026-06-05T12:00:00.000Z');
  seedMetric(db, p2, '2026-06-06T00:00:00.000Z', { likes: 7, comments: 2, views: 40 });
  seedMetric(db, p2, '2026-06-12T00:00:00.000Z', { likes: 70, comments: 20, views: 4000 });
}

// Seeds a NOISY second tenant whose points are newer than all of A1's (under
// an unscoped MAX(captured_at) GROUP BY post_id these rows share the scan; a
// buggy scope-by-join could also mis-attribute them).
function seedNoiseAccount(db) {
  seedAccount(db, A2, 'Noise Artist');
  const q1 = seedPost(db, A2, 'IG-9', '2026-06-03T12:00:00.000Z');
  seedMetric(db, q1, '2026-06-18T00:00:00.000Z', { likes: 99999, comments: 9999, views: 999999 });
  const q2 = seedPost(db, A2, 'IG-10', '2026-06-04T12:00:00.000Z');
  seedMetric(db, q2, '2026-06-19T00:00:00.000Z', { likes: 88888, comments: 8888, views: 888888 });
}

// Strip the only legitimately id-dependent field (posts.id / topPost.id shift
// by 2 when the noise account's posts are seeded first) so the two runs can be
// compared deepEqual on VALUES rather than rowids.
function normalize(out) {
  const clone = JSON.parse(JSON.stringify(out));
  for (const p of clone.posts) delete p.id;
  if (clone.aggregates && clone.aggregates.topPost) delete clone.aggregates.topPost.id;
  return clone;
}

test('PERF/036 guard: account-scoped latest-point subqueries return identical results to a single-tenant DB (nothing dropped)', () => {
  // Control: A1 alone.
  freshDb();
  seedTargetAccount(getDb());
  const alone = loadPostHistory(A1, { rangeDays: 36500 });
  closeDatabase();

  // Same fixture with a noisy tenant seeded FIRST (different rowids, newer captures).
  freshDb();
  seedNoiseAccount(getDb());
  seedTargetAccount(getDb());
  const withNoise = loadPostHistory(A1, { rangeDays: 36500 });
  closeDatabase();

  // Sanity: the fixture actually produced posts with metrics.
  assert.equal(alone.total, 2);
  assert.equal(alone.posts.length, 2);
  assert.ok(alone.posts.every((p) => p.likes != null && p.views != null),
    'latest metric points must be joined (scoping must not drop rows)');

  // Latest-per-post picks the newest capture, not the first.
  const byExt = Object.fromEntries(withNoise.posts.map((p) => [p.externalPostId, p]));
  assert.equal(byExt['IG-1'].likes, 50);
  assert.equal(byExt['IG-1'].views, 900);
  assert.equal(byExt['IG-2'].likes, 70);
  assert.equal(byExt['IG-2'].views, 4000);

  // The guard: another tenant's rows change NOTHING for the target account.
  assert.deepEqual(normalize(withNoise), normalize(alone));

  // And no leak: none of the noise tenant's magnitudes appear.
  assert.ok(withNoise.posts.every((p) => p.views < 100000), 'no cross-tenant metric leak');
});

test('PERF/036 guard: all-time aggregates (lifetime sums + topPost) are unchanged by other tenants', () => {
  freshDb();
  seedTargetAccount(getDb());
  const alone = loadPostHistory(A1); // all-time path (aggRow / topPostRow)
  closeDatabase();

  freshDb();
  seedNoiseAccount(getDb());
  seedTargetAccount(getDb());
  const withNoise = loadPostHistory(A1);
  closeDatabase();

  assert.equal(alone.aggregates.totalViews, 4900); // 900 + 4000 (latest points only)
  assert.equal(alone.aggregates.totalLikes, 120);  // 50 + 70
  assert.equal(alone.aggregates.topPost.views, 4000);
  assert.deepEqual(normalize(withNoise), normalize(alone));
});
