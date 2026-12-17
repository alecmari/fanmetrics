'use strict';

// surge-read-model.test.js — "Surging Now" (problem sheet §5.1).
//
// Consumed-layer tests for electron/v2/read-models/surge-read-model.js: a
// deterministic, SQL-first, no-LLM anomaly engine. Covers the hard honesty
// gates from the spec:
//   SURGE-02 — < 2 capture points structurally excluded (INNER JOIN rn=1/rn=2)
//   SURGE-03 — baseline-cliff guard (HAVING prev >= MIN_PREV + JS belt)
//   SURGE-04 — v1 metrics are posts.views + releases.streams ONLY (no listeners)
//   SURGE-05 — never despike; cross-platform score normalization
//   Gate 6  — wall-clock freshness: latest capture older than SURGE_STALE_MS
//             is excluded outright ("surging NOW" is a recency claim)
//
// Capture points are seeded RELATIVE to now (daysAgoIso) — the freshness gate
// compares the latest capture to wall-clock now, so fixed calendar dates
// would rot as real time passes (the FIX-11 date-drift lesson).
//
// Harness mirrors tests/v2-read-models-seeded.test.js (raw db.prepare seeds,
// same electron/electron-log stub preamble).

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'surge-read-model-'));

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

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  const dbPath = path.join(TEST_BASE, `surge-${_counter}.sqlite`);
  bootstrap(dbPath);
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const NOW = new Date().toISOString();
const DAY_MS = 24 * 60 * 60 * 1000;

function daysAgoIso(n) {
  return new Date(Date.now() - n * DAY_MS).toISOString();
}

function daysAgoDate(n) {
  return new Date(Date.now() - n * DAY_MS).toISOString().slice(0, 10);
}

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

function seedPost(db, accountId, platformKey, basePlatform, externalId, publishedAt) {
  const canonicalKey = `${platformKey}\x00${externalId}`;
  db.prepare(`
    INSERT OR IGNORE INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       caption, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, externalId, canonicalKey,
    `Post ${externalId}`, publishedAt, NOW);
  return db.prepare('SELECT id FROM posts WHERE canonical_key = ?').get(canonicalKey).id;
}

function seedPostMetric(db, postId, capturedAt, views) {
  db.prepare(`
    INSERT OR IGNORE INTO post_metric_points (post_id, account_id, captured_at, views, payload_json)
    VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, ?3, '{}')
  `).run(postId, capturedAt, views);
}

function seedRelease(db, accountId, id, title) {
  db.prepare(`
    INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', '2026-01-01', ?, '{}', ?, ?)
  `).run(id, accountId, title, `title:${title.toLowerCase()}`, NOW, NOW);
}

function seedReleaseMetric(db, releaseId, platformKey, capturedAt, streams) {
  // account_id is denormalized from the parent release — mirrors the real
  // write path (write-models/releases.js upsertReleaseMetricPoint) so seeded
  // fixtures exercise the same account-scoped column the read model queries.
  db.prepare(`
    INSERT OR IGNORE INTO release_metric_points (release_id, account_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?1, (SELECT account_id FROM releases WHERE id = ?1), ?2, ?3, ?4, 'imported', '{}')
  `).run(releaseId, platformKey, capturedAt, streams);
}

function loadSurgeMod() {
  return require('../electron/v2/read-models/surge-read-model');
}

// ---------------------------------------------------------------------------
// SURGE-02: zero single-capture-point items (posts AND releases)
// ---------------------------------------------------------------------------

test('surge: single-capture-point post is structurally excluded', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000501';
  seedAccount(db, A1, 'Single Point Artist');
  const postId = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-1', '2026-04-01T00:00:00.000Z');
  seedPostMetric(db, postId, daysAgoIso(1), 5000);

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 0, 'a post with only 1 capture point must not surface');
  closeDatabase();
});

test('surge: single-capture-point release is structurally excluded', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000502';
  seedAccount(db, A1, 'Single Point Release Artist');
  seedRelease(db, A1, 'rel-1', 'September');
  seedReleaseMetric(db, 'rel-1', 'spotify', daysAgoIso(1), 500);

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 0, 'a release with only 1 capture point must not surface');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Core shape + real surge survives (a +300% single-step jump — not despiked)
// ---------------------------------------------------------------------------

test('surge: a real post surge (2 points, big jump) returns kind+id+growthPct and is NOT despiked', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000503';
  seedAccount(db, A1, 'Surging Artist');
  const postId = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-surge', '2026-04-01T00:00:00.000Z');
  // 11,100 -> 30,800 = +177.5% (mirrors the real DB-verified post-44 surge in
  // the problem sheet). A naive despike would flatten this; it must survive.
  // 8-day spike window, latest capture FRESH (1d ago). Updated from 12d to 8d
  // so gate 9 (pair-window <= 10d) passes while still demonstrating a multi-day
  // slow spike that gate 6 (freshness on curr_at) must not confuse with stale data.
  // 2026-09-24 optimize-16 U26: an item is compared with its OWN earlier interval, so a surfacing fixture needs one slower prior capture.
  seedPostMetric(db, postId, daysAgoIso(15), 10000);
  seedPostMetric(db, postId, daysAgoIso(8), 11100);
  seedPostMetric(db, postId, daysAgoIso(1), 30800);

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 1);
  const item = out.items[0];
  assert.strictEqual(item.kind, 'post');
  assert.strictEqual(item.id, postId);
  assert.ok(item.growthPct > 170 && item.growthPct < 185, `growthPct ~177.5, got ${item.growthPct}`);
  assert.strictEqual(item.metric, 'views');
  assert.strictEqual(item.prev, 11100);
  assert.strictEqual(item.curr, 30800);
  closeDatabase();
});

test('surge: a +300% single-step jump survives (spike is the signal, never despiked)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000504';
  seedAccount(db, A1, 'Spike Artist');
  const postId = seedPost(db, A1, 'instagram', 'instagram', 'ext-spike', '2026-04-01T00:00:00.000Z');
  // 2026-09-24 optimize-16 U26: an item is compared with its OWN earlier interval, so a surfacing fixture needs one slower prior capture.
  seedPostMetric(db, postId, daysAgoIso(3), 950);
  seedPostMetric(db, postId, daysAgoIso(2), 1000);
  seedPostMetric(db, postId, daysAgoIso(1), 4000); // +300%

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 1);
  assert.strictEqual(Math.round(out.items[0].growthPct), 300);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// SURGE-04: metric readiness — posts=views only, no listeners anywhere
// ---------------------------------------------------------------------------

test('surge: no item ever carries metric === "listeners"', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000505';
  seedAccount(db, A1, 'Listeners Artist');
  const postId = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-1', '2026-04-01T00:00:00.000Z');
  // 2026-09-24 optimize-16 U26: an item is compared with its OWN earlier interval, so a surfacing fixture needs one slower prior capture.
  seedPostMetric(db, postId, daysAgoIso(3), 90);
  seedPostMetric(db, postId, daysAgoIso(2), 100);
  seedPostMetric(db, postId, daysAgoIso(1), 500);
  seedRelease(db, A1, 'rel-1', 'September');
  seedReleaseMetric(db, 'rel-1', 'spotify', daysAgoIso(5), 90);
  seedReleaseMetric(db, 'rel-1', 'spotify', daysAgoIso(3), 100);
  seedReleaseMetric(db, 'rel-1', 'spotify', daysAgoIso(1), 500);

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.ok(out.items.length > 0);
  for (const item of out.items) {
    assert.notStrictEqual(item.metric, 'listeners');
    assert.ok(item.metric === 'views' || item.metric === 'streams');
  }
  closeDatabase();
});

// ---------------------------------------------------------------------------
// SURGE-03: baseline-cliff guard — no item with prev < floor (streams: 20)
// ---------------------------------------------------------------------------

test('surge: no Pandora-style release item with prev < 20 streams (baseline-cliff guard)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000506';
  seedAccount(db, A1, 'Cliff Artist');
  // 2026-09-24 optimize-16 U26: the floor is 2% of the median prior value
  // among the item's platform peers (not a fixed 20 streams). Pandora
  // "September" 1 -> 19 sits among Pandora peers in the thousands, so a prior
  // of 1 is under that floor and is still silenced.
  seedRelease(db, A1, 'rel-cliff', 'September');
  seedReleaseMetric(db, 'rel-cliff', 'pandora', daysAgoIso(3), 1);
  seedReleaseMetric(db, 'rel-cliff', 'pandora', daysAgoIso(2), 1);
  seedReleaseMetric(db, 'rel-cliff', 'pandora', daysAgoIso(1), 19);
  for (const [id, base] of [['peer-a', 4000], ['peer-b', 5000]]) {
    seedRelease(db, A1, id, `Pandora peer ${id}`);
    seedReleaseMetric(db, id, 'pandora', daysAgoIso(3), base);
    seedReleaseMetric(db, id, 'pandora', daysAgoIso(2), base + 10);
    seedReleaseMetric(db, id, 'pandora', daysAgoIso(1), base + 20);
  }
  // A legitimate release surge should still surface.
  seedRelease(db, A1, 'rel-real', 'Real Surge');
  seedReleaseMetric(db, 'rel-real', 'spotify', daysAgoIso(15), 120);
  seedReleaseMetric(db, 'rel-real', 'spotify', daysAgoIso(8), 129);
  seedReleaseMetric(db, 'rel-real', 'spotify', daysAgoIso(1), 337);

  const { loadSurge, SCALE_FLOOR_FRACTION } = loadSurgeMod();
  assert.equal(SCALE_FLOOR_FRACTION, 0.02);
  const out = loadSurge(A1);
  assert.ok(out.items.some((i) => i.id === 'rel-real'), 'the legitimate release surge must survive');
  assert.ok(!out.items.some((i) => i.id === 'rel-cliff'), 'the baseline-cliff release must be suppressed');
  closeDatabase();
});

test('surge: no post item with prev < 50 views (baseline-cliff guard)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000507';
  seedAccount(db, A1, 'Post Cliff Artist');
  const postId = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-cliff', '2026-04-01T00:00:00.000Z');
  seedPostMetric(db, postId, daysAgoIso(2), 2);
  seedPostMetric(db, postId, daysAgoIso(1), 40); // +1900%, but prev < 50

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 0, 'a post with prev < 50 views must be suppressed from ranking');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// SURGE-05: cross-platform normalization — growth-dominant scoring means a
// barely-above-floor +200% outranks a large-base +40% (updated from the
// pre-rebalance behavior where 0.6/0.4 weights let magnitude dominate).
// With 0.8/0.2 weights, growth% is the primary signal; magnitude is a
// tiebreaker among items with equivalent growth.
// ---------------------------------------------------------------------------

test('surge: a barely-above-floor +200% post outranks a large-base +40% post (growth-dominant scoring)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000508';
  seedAccount(db, A1, 'Normalization Artist');
  // Large base: 118,000 -> 165,200 (+40%).
  const bigPost = seedPost(db, A1, 'instagram', 'instagram', 'ext-big', '2026-04-01T00:00:00.000Z');
  // 2026-09-24 optimize-16 U26: an item is compared with its OWN earlier interval, so a surfacing fixture needs one slower prior capture.
  seedPostMetric(db, bigPost, daysAgoIso(15), 117000);
  seedPostMetric(db, bigPost, daysAgoIso(8), 118000);
  seedPostMetric(db, bigPost, daysAgoIso(1), 165200);
  // Barely-above-floor: 51 -> 153 (+200%).
  const smallPost = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-small', '2026-04-01T00:00:00.000Z');
  seedPostMetric(db, smallPost, daysAgoIso(15), 50);
  seedPostMetric(db, smallPost, daysAgoIso(8), 51);
  seedPostMetric(db, smallPost, daysAgoIso(1), 153);

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 2);
  const bigItem = out.items.find((i) => i.id === bigPost);
  const smallItem = out.items.find((i) => i.id === smallPost);
  // With growth-dominant 0.8/0.2 scoring, +200% outranks +40% regardless of base.
  assert.ok(smallItem.score > bigItem.score,
    `high-growth +200% (score ${smallItem.score}) must outrank large-base +40% (score ${bigItem.score})`);
  assert.strictEqual(out.items[0].id, smallPost);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Persona scoping — posts scoped, releases NOT persona-scoped (artist-level)
// ---------------------------------------------------------------------------

test('surge: persona scope filters posts but releases stay artist-level', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000509';
  seedAccount(db, A1, 'Persona Artist');
  db.prepare(`
    INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
    VALUES (?, 'tiktok', 'tiktok', 1, ?, ?), (?, 'instagram', 'instagram', 1, ?, ?)
  `).run(A1, NOW, NOW, A1, NOW, NOW);
  const P1 = 'persona-1';
  db.prepare(`
    INSERT INTO personas (id, account_id, name, is_primary, payload_json, created_at, updated_at)
    VALUES (?, ?, 'TikTok Persona', 1, '{}', ?, ?)
  `).run(P1, A1, NOW, NOW);
  db.prepare('UPDATE account_platforms SET persona_id = ? WHERE account_id = ? AND platform_key = ?')
    .run(P1, A1, 'tiktok');

  // 2026-09-24 optimize-16 U26: an item is compared with its OWN earlier interval, so a surfacing fixture needs one slower prior capture.
  const tkPost = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-tk', '2026-04-01T00:00:00.000Z');
  seedPostMetric(db, tkPost, daysAgoIso(3), 90);
  seedPostMetric(db, tkPost, daysAgoIso(2), 100);
  seedPostMetric(db, tkPost, daysAgoIso(1), 500);
  const igPost = seedPost(db, A1, 'instagram', 'instagram', 'ext-ig', '2026-04-01T00:00:00.000Z');
  seedPostMetric(db, igPost, daysAgoIso(3), 90);
  seedPostMetric(db, igPost, daysAgoIso(2), 100);
  seedPostMetric(db, igPost, daysAgoIso(1), 500);

  seedRelease(db, A1, 'rel-1', 'Artist Level Release');
  seedReleaseMetric(db, 'rel-1', 'spotify', daysAgoIso(5), 90);
  seedReleaseMetric(db, 'rel-1', 'spotify', daysAgoIso(3), 100);
  seedReleaseMetric(db, 'rel-1', 'spotify', daysAgoIso(1), 500);

  const { loadSurge } = loadSurgeMod();
  const scoped = loadSurge(A1, { personaId: P1 });
  const postItems = scoped.items.filter((i) => i.kind === 'post');
  assert.ok(postItems.every((i) => i.platform === 'tiktok'), 'persona scope must exclude the Instagram post');
  const releaseItems = scoped.items.filter((i) => i.kind === 'release');
  assert.strictEqual(releaseItems.length, 1, 'releases must remain artist-level even with a persona filter active');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Honest empty — no account / no data
// ---------------------------------------------------------------------------

test('surge: unknown account returns honest empty { items: [] }', () => {
  freshDb();
  const { loadSurge } = loadSurgeMod();
  const out = loadSurge('does-not-exist');
  assert.deepStrictEqual(out, { items: [] });
  closeDatabase();
});

test('surge: account with no posts/releases returns honest empty', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000510';
  seedAccount(db, A1, 'Empty Artist');
  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.deepStrictEqual(out, { items: [] });
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Streaming-catalog bases excluded from POSTS surge (spotify/youtubemusic)
// ---------------------------------------------------------------------------

test('surge: spotify/youtubemusic catalog "posts" never appear in posts surge', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000511';
  seedAccount(db, A1, 'Catalog Artist');
  const spotifyTrack = seedPost(db, A1, 'spotify', 'spotify', 'ext-track', '2026-04-01T00:00:00.000Z');
  seedPostMetric(db, spotifyTrack, daysAgoIso(10), 1000);
  seedPostMetric(db, spotifyTrack, daysAgoIso(1), 5000);

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 0, 'spotify catalog rows in `posts` must never surface as a post surge');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// TOP_N cap
// ---------------------------------------------------------------------------

test('surge: result is capped at TOP_N (8) items even with more surges available', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000512';
  seedAccount(db, A1, 'Many Surges Artist');
  for (let i = 0; i < 12; i++) {
    const postId = seedPost(db, A1, 'tiktok', 'tiktok', `ext-${i}`, '2026-04-01T00:00:00.000Z');
    seedPostMetric(db, postId, daysAgoIso(2), 100 + i);
    seedPostMetric(db, postId, daysAgoIso(1), 500 + i * 50);
  }

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.ok(out.items.length <= 8, `expected <= 8 items, got ${out.items.length}`);
  closeDatabase();
});

// ---------------------------------------------------------------------------
// vsMedianMultiple ("x N vs typical") only when >= 5 prior points
// ---------------------------------------------------------------------------

test('surge: vsMedianMultiple is null with < 5 prior points, populated with >= 5', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000513';
  seedAccount(db, A1, 'Median Artist');

  // Post with only 2 points total (1 prior) — no median.
  const sparsePost = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-sparse', '2026-04-01T00:00:00.000Z');
  // 2026-09-24 optimize-16 U26: an item is compared with its OWN earlier interval, so a surfacing fixture needs one slower prior capture.
  seedPostMetric(db, sparsePost, daysAgoIso(3), 95);
  seedPostMetric(db, sparsePost, daysAgoIso(2), 100);
  seedPostMetric(db, sparsePost, daysAgoIso(1), 500);

  // Post with 7 points total (6 prior, >= 5) — median should populate.
  const richPost = seedPost(db, A1, 'instagram', 'instagram', 'ext-rich', '2026-04-01T00:00:00.000Z');
  const priorViews = [100, 110, 105, 120, 115, 108];
  priorViews.forEach((v, idx) => {
    seedPostMetric(db, richPost, daysAgoIso(7 - idx), v);
  });
  seedPostMetric(db, richPost, daysAgoIso(1), 900);

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  const sparseItem = out.items.find((i) => i.id === sparsePost);
  const richItem = out.items.find((i) => i.id === richPost);
  assert.strictEqual(sparseItem.vsMedianMultiple, null, 'sparse post (< 5 prior points) must not carry a median multiple');
  assert.ok(richItem.vsMedianMultiple != null && richItem.vsMedianMultiple > 1, 'rich post (>= 5 prior points) should carry a median multiple');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Gate 6: wall-clock freshness — latest capture older than SURGE_STALE_MS
// is excluded outright ("surging NOW" is a recency claim).
// ---------------------------------------------------------------------------

test('surge: post whose LATEST capture is older than SURGE_STALE_MS is excluded', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000514';
  seedAccount(db, A1, 'Stale Artist');
  // Huge, legitimate-looking spike — but the latest capture is 9 days old.
  const postId = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-stale', '2026-04-01T00:00:00.000Z');
  seedPostMetric(db, postId, daysAgoIso(20), 11100);
  seedPostMetric(db, postId, daysAgoIso(9), 30800);

  const { loadSurge, SURGE_STALE_MS } = loadSurgeMod();
  assert.ok(9 * DAY_MS > SURGE_STALE_MS, 'precondition: 9d must exceed the stale threshold');
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 0, 'a mover last captured 9 days ago must not claim "surging now"');
  closeDatabase();
});

test('surge: release whose LATEST capture is stale is excluded', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000515';
  seedAccount(db, A1, 'Stale Release Artist');
  seedRelease(db, A1, 'rel-stale', 'Old News');
  seedReleaseMetric(db, 'rel-stale', 'spotify', daysAgoIso(40), 129);
  seedReleaseMetric(db, 'rel-stale', 'spotify', daysAgoIso(30), 337);

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 0, 'a release last captured a month ago must not surface');
  closeDatabase();
});

test('surge: freshness gate is per-item — stale sibling does not drag down a fresh mover', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000516';
  seedAccount(db, A1, 'Mixed Freshness Artist');
  const freshPost = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-fresh', '2026-04-01T00:00:00.000Z');
  // 2026-09-24 optimize-16 U26: an item is compared with its OWN earlier interval, so a surfacing fixture needs one slower prior capture.
  seedPostMetric(db, freshPost, daysAgoIso(3), 950);
  seedPostMetric(db, freshPost, daysAgoIso(2), 1000);
  seedPostMetric(db, freshPost, daysAgoIso(1), 4000);
  const stalePost = seedPost(db, A1, 'instagram', 'instagram', 'ext-old', '2026-04-01T00:00:00.000Z');
  seedPostMetric(db, stalePost, daysAgoIso(30), 1000);
  seedPostMetric(db, stalePost, daysAgoIso(20), 4000);

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 1);
  assert.strictEqual(out.items[0].id, freshPost, 'only the fresh mover survives');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Gate 7: spike-plateau recency — exclude items whose flat-top started >7d ago
// ---------------------------------------------------------------------------

test('surge gate-7: post flat-plateau since 50d, re-captured yesterday — excluded', () => {
  // PRE-CHANGE BEHAVIOR: the pre-change code checks only item.capturedAt (now-1d)
  // which is fresh, so gate 6 passes and the item surfaces with score≈0.
  // POST-CHANGE: gate 7 detects the plateau started now-50d (>7d) and excludes it.
  // This test is designed to FAIL against the pre-change code.
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000601';
  seedAccount(db, A1, 'Plateau Post Artist');
  const postId = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-plateau', '2026-01-01T00:00:00.000Z');
  seedPostMetric(db, postId, daysAgoIso(60), 7500);   // before spike
  seedPostMetric(db, postId, daysAgoIso(50), 15800);  // spike (now rn=2 vs rn=1)
  seedPostMetric(db, postId, daysAgoIso(1),  15800);  // re-captured yesterday, still flat

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 0,
    'flat-plateau since 50d ago must be excluded even though latest capture is yesterday');
  closeDatabase();
});

test('surge gate-7: genuinely rising this week — survives', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000602';
  seedAccount(db, A1, 'Rising Artist');
  const postId = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-rising', '2026-01-01T00:00:00.000Z');
  // 2026-09-24 optimize-16 U26: an item is compared with its OWN earlier interval, so a surfacing fixture needs one slower prior capture.
  seedPostMetric(db, postId, daysAgoIso(15), 190);
  seedPostMetric(db, postId, daysAgoIso(8), 200);   // prior, clearly different
  seedPostMetric(db, postId, daysAgoIso(1), 600);   // +200%, plateau starts yesterday

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 1, 'genuinely rising this week must survive gate 7');
  closeDatabase();
});

test('surge gate-7: epsilon edge — prior differs by >epsilon (floor) — plateau start = latest — survives', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000603';
  seedAccount(db, A1, 'Epsilon Artist');
  const postId = seedPost(db, A1, 'instagram', 'instagram', 'ext-eps', '2026-01-01T00:00:00.000Z');
  // latest=1000, prior=950 → diff=50, epsilon=max(1000*0.005, 25)=max(5,25)=25
  // 50 > 25 → NOT flat. Demonstrates the absFloor=25 dominating over the
  // percentage epsilon (5). Growth=(1000-950)/950*100=5.26% >= 3% passes gate 8.
  // plateau start = latest point (now-1d) → 1d <= 7d → survives gate 7.
  // 2026-09-24 optimize-16 U26: the epsilon floor is now half the item's
  // scale floor (2% of the peer-median prior → 950*0.02/2 = 9.5), so epsilon =
  // max(5, 9.5); the 50-view step still clears it. One slower prior capture
  // gives the item its own history to be compared with.
  seedPostMetric(db, postId, daysAgoIso(3), 940);
  seedPostMetric(db, postId, daysAgoIso(2), 950);
  seedPostMetric(db, postId, daysAgoIso(1), 1000);

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 1,
    'prior differing by > epsilon floor means plateau starts at latest point — item must survive');
  closeDatabase();
});

test('surge gate-7: release flat-plateau since 50d, re-captured yesterday — excluded', () => {
  // Uses bare YYYY-MM-DD captured_at strings (matching production release data format).
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000604';
  seedAccount(db, A1, 'Plateau Release Artist');
  seedRelease(db, A1, 'rel-plateau', 'Old Hit');
  seedReleaseMetric(db, 'rel-plateau', 'spotify', daysAgoDate(60), 5000);  // before spike
  seedReleaseMetric(db, 'rel-plateau', 'spotify', daysAgoDate(50), 12000); // spike (rn=2)
  seedReleaseMetric(db, 'rel-plateau', 'spotify', daysAgoDate(1),  12000); // re-captured, flat (rn=1)

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 0,
    'release flat-plateau since 50d must be excluded even though latest capture is yesterday');
  closeDatabase();
});

test('surge: injectable `now` makes the gate deterministic (fixed dates, shifted now)', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000517';
  seedAccount(db, A1, 'Injectable Now Artist');
  const postId = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-now', '2026-04-01T00:00:00.000Z');
  // prev updated from 2026-04-01 to 2026-04-04 so gate 9 (pair-window <= 10d)
  // passes relative to the freshView now (2026-04-13): 2026-04-13 - 2026-04-04 = 9d <= 10d.
  // 2026-09-24 optimize-16 U26: an item is compared with its OWN earlier interval, so a surfacing fixture needs one slower prior capture.
  seedPostMetric(db, postId, '2026-03-27T00:00:00.000Z', 10000);
  seedPostMetric(db, postId, '2026-04-04T00:00:00.000Z', 11100);
  seedPostMetric(db, postId, '2026-04-12T00:00:00.000Z', 30800);

  const { loadSurge } = loadSurgeMod();
  // One day after the latest capture — fresh, pair-window 9d, surfaces.
  const freshView = loadSurge(A1, { now: new Date('2026-04-13T00:00:00.000Z').getTime() });
  assert.strictEqual(freshView.items.length, 1, 'fresh relative to the injected now');
  // Three weeks later — latest capture (2026-04-12) is 21d old > SURGE_STALE_MS=7d → excluded.
  const staleView = loadSurge(A1, { now: new Date('2026-05-03T00:00:00.000Z').getTime() });
  assert.strictEqual(staleView.items.length, 0, 'stale relative to the injected now');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Gate 8: growth floor — calibrated on real data
// ---------------------------------------------------------------------------

test('surge gate-8: big-post tiny-growth (0.049%) is excluded even though it ranked #1 before', () => {
  // Pre-change: 960K-view post with +473 views (+0.049%) scored ~107 due to
  // magnitude dominance (log10(473)*100*0.4). Gate 8 now blocks it outright.
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000701';
  seedAccount(db, A1, 'Big Post Tiny Growth Artist');
  const postId = seedPost(db, A1, 'youtube', 'youtube', 'ext-bigpost', '2026-04-01T00:00:00.000Z');
  // 2026-09-24 optimize-16 U26: no fixed 3% floor any more — it is excluded
  // because +0.049% is SLOWER than this post's own previous interval.
  seedPostMetric(db, postId, daysAgoIso(5), 958000);
  seedPostMetric(db, postId, daysAgoIso(3), 959527);
  seedPostMetric(db, postId, daysAgoIso(1), 960000); // +0.049%

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 0,
    '960K-view post with +0.049% growth must not claim "surging now" (gate 8)');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Gate 9: delta-window recency — stale pair excluded
// ---------------------------------------------------------------------------

test('surge gate-9 (U26): a daily item whose last pair spans a 19-day hole is excluded; a weekly item\'s 7-day pair is not', () => {
  // 2026-09-24 optimize-16 U26: the pair window is 2× the item's OWN cadence,
  // not a fixed 10 days.
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000702';
  seedAccount(db, A1, 'Stale Pair Artist');
  const daily = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-stalepair', '2026-04-01T00:00:00.000Z');
  seedPostMetric(db, daily, daysAgoIso(23), 1000);
  seedPostMetric(db, daily, daysAgoIso(22), 1001);
  seedPostMetric(db, daily, daysAgoIso(21), 1002);
  seedPostMetric(db, daily, daysAgoIso(20), 1003);
  seedPostMetric(db, daily, daysAgoIso(1), 5000); // pair gap 19d vs cadence 1d
  const weekly = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-weekly', '2026-04-01T00:00:00.000Z');
  seedPostMetric(db, weekly, daysAgoIso(22), 1000);
  seedPostMetric(db, weekly, daysAgoIso(15), 1010);
  seedPostMetric(db, weekly, daysAgoIso(8), 1020);
  seedPostMetric(db, weekly, daysAgoIso(1), 5000); // pair gap 7d vs cadence 7d

  const { loadSurge, PAIR_WINDOW_INTERVALS } = loadSurgeMod();
  assert.equal(PAIR_WINDOW_INTERVALS, 2);
  const out = loadSurge(A1);
  assert.ok(!out.items.some((i) => i.id === daily), 'a pair far longer than its own cadence is excluded');
  const w = out.items.find((i) => i.id === weekly);
  assert.ok(w, 'a weekly item measured over one normal week survives');
  assert.ok(Math.abs(w.pairWindowDays - 14) < 0.01, 'the window it was judged against is stated');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// True surge: survives gates 8+9 and outranks bigger-magnitude lower-growth
// ---------------------------------------------------------------------------

test('surge gate-8/score: true surge (+50%, 5000-view delta) outranks bigger-magnitude lower-growth item', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000703';
  seedAccount(db, A1, 'True Surge Artist');
  // Genuine surge: +50% growth, 5,000-view delta, prev 3d ago.
  const truePost = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-true', '2026-04-01T00:00:00.000Z');
  // 2026-09-24 optimize-16 U26: an item is compared with its OWN earlier interval, so a surfacing fixture needs one slower prior capture.
  seedPostMetric(db, truePost, daysAgoIso(5), 9900);
  seedPostMetric(db, truePost, daysAgoIso(3), 10000);
  seedPostMetric(db, truePost, daysAgoIso(1), 15000); // +50%, absDelta=5000
  // Bigger magnitude, lower growth: +5%, 50,000-view delta, prev 3d ago.
  const bigPost = seedPost(db, A1, 'instagram', 'instagram', 'ext-big', '2026-04-01T00:00:00.000Z');
  seedPostMetric(db, bigPost, daysAgoIso(5), 990000);
  seedPostMetric(db, bigPost, daysAgoIso(3), 1000000);
  seedPostMetric(db, bigPost, daysAgoIso(1), 1050000); // +5%, absDelta=50000

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 2, 'both posts survive (each beats its own earlier interval)');
  const trueItem = out.items.find((i) => i.id === truePost);
  const bigItem = out.items.find((i) => i.id === bigPost);
  assert.ok(trueItem.score > bigItem.score,
    `true surge +50% (score ${trueItem.score}) must outrank bigger-magnitude +5% (score ${bigItem.score})`);
  assert.strictEqual(out.items[0].id, truePost, 'true surge ranks first');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Small-drift plateau: epsilon floor + gate 8 guard together
// ---------------------------------------------------------------------------

test('surge gate-8/7: small-drift plateau (±2-view wiggle on 200-view base) is excluded', () => {
  // Gate 8: growth ≈1% (2/200) < 3% → excluded.
  // Gate 7 epsilon floor also catches it: max(200*0.005=1, floor=25)=25;
  // a ±2-view change (2 < 25) is flat, plateau started 30d ago > 7d.
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000704';
  seedAccount(db, A1, 'Drift Plateau Artist');
  const postId = seedPost(db, A1, 'tiktok', 'tiktok', 'ext-drift', '2026-01-01T00:00:00.000Z');
  // 2026-09-24 optimize-16 U26: with no fixed floors this is decided by the
  // post's OWN history — its wiggles are as big as this one, so it is not
  // unusual (5 prior intervals → residual well under SURGE_MIN_RESIDUAL).
  seedPostMetric(db, postId, daysAgoIso(7), 198);
  seedPostMetric(db, postId, daysAgoIso(6), 202);
  seedPostMetric(db, postId, daysAgoIso(5), 198);
  seedPostMetric(db, postId, daysAgoIso(4), 202);
  seedPostMetric(db, postId, daysAgoIso(3), 197);
  seedPostMetric(db, postId, daysAgoIso(2),  198);
  seedPostMetric(db, postId, daysAgoIso(1),  200); // +1%, tiny delta, re-captured yesterday

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.strictEqual(out.items.length, 0,
    '±2-view drift plateau must be excluded (gate 8: <3% growth; gate 7: epsilon floor=25 > 200*0.005=1)');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Gate 8 release path: 1.5% excluded, 2.5% survives
// ---------------------------------------------------------------------------

test('surge (U26) release: judged against its OWN history — 1.5% can surge, 2.5% can be ordinary', () => {
  // 2026-09-24 optimize-16 U26: the fixed 2% release floor is retired. A slow
  // release accelerating to +1.5% IS moving for it; a release that always
  // grows ~3% per interval growing 2.5% is not.
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-000000000705';
  seedAccount(db, A1, 'Release Growth Artist');
  seedRelease(db, A1, 'rel-low', 'Slow Catalog Accelerating');
  seedReleaseMetric(db, 'rel-low', 'spotify', daysAgoIso(5), 9990);
  seedReleaseMetric(db, 'rel-low', 'spotify', daysAgoIso(3), 10000);
  seedReleaseMetric(db, 'rel-low', 'spotify', daysAgoIso(1), 10150); // +1.5%, faster than before
  seedRelease(db, A1, 'rel-high', 'Fast Catalog Ordinary');
  seedReleaseMetric(db, 'rel-high', 'spotify', daysAgoIso(5), 9700);
  seedReleaseMetric(db, 'rel-high', 'spotify', daysAgoIso(3), 10000);
  seedReleaseMetric(db, 'rel-high', 'spotify', daysAgoIso(1), 10250); // +2.5%, slower than before

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(A1);
  assert.ok(out.items.some((i) => i.id === 'rel-low'), 'an item faster than its own history surfaces');
  assert.ok(!out.items.some((i) => i.id === 'rel-high'), 'an item slower than its own history does not');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// GATE 10 (A7, 2026-08-27 engine audit) — INTERVAL HONESTY
//
// The old score ranked by raw `growthPct` between two captures whose gap ranges
// from 1 to 10 days (gate 9's cap), so "+8% over one day" and "+8% over nine
// days" ranked identically, and neither was compared against what THIS item's
// own intervals normally do. Real cadence makes that decisive: release stream
// points average a 5–12 day gap depending on service.
// ---------------------------------------------------------------------------

test('A7: identical growth over a SHORTER interval outranks the same growth over a longer one', () => {
  freshDb();
  const db = getDb();
  const { loadSurge } = loadSurgeMod();
  const acct = 'aaaaaaaa-0000-0000-0000-0000000rate1';
  seedAccount(db, acct, 'Rate Artist');

  // Both posts: 1000 → 1200 views (exactly +20%). The only difference is how
  // long that took. Under the old growth-only score these tied; the fast one is
  // unambiguously the bigger story.
  const fast = seedPost(db, acct, 'instagram', 'instagram', 'fast', daysAgoIso(30));
  // 2026-09-24 optimize-16 U26: an item is compared with its OWN earlier interval, so a surfacing fixture needs one slower prior capture.
  seedPostMetric(db, fast, daysAgoIso(3), 990);
  seedPostMetric(db, fast, daysAgoIso(2), 1000);
  seedPostMetric(db, fast, daysAgoIso(1), 1200);

  const slow = seedPost(db, acct, 'instagram', 'instagram', 'slow', daysAgoIso(30));
  seedPostMetric(db, slow, daysAgoIso(16), 990);
  seedPostMetric(db, slow, daysAgoIso(9), 1000);
  seedPostMetric(db, slow, daysAgoIso(1), 1200);

  const items = loadSurge(acct).items;
  const fastItem = items.find((i) => i.title === 'Post fast');
  const slowItem = items.find((i) => i.title === 'Post slow');
  assert.ok(fastItem && slowItem, 'both must survive the gates');
  assert.ok(Math.abs(fastItem.growthPct - slowItem.growthPct) < 0.001, 'raw growth is identical');
  assert.ok(fastItem.intervalDays < slowItem.intervalDays);
  assert.ok(fastItem.logRatePerDay > slowItem.logRatePerDay);
  assert.ok(items.indexOf(fastItem) < items.indexOf(slowItem),
    'the faster per-day rate ranks first — growth without its duration is not a number '
    + 'the owner can act on');
  closeDatabase();
});

test('A7: every item states the OBSERVATION DURATION its growth was measured over', () => {
  freshDb();
  const db = getDb();
  const { loadSurge } = loadSurgeMod();
  const acct = 'aaaaaaaa-0000-0000-0000-0000000rate2';
  seedAccount(db, acct, 'Rate Artist');
  const p = seedPost(db, acct, 'instagram', 'instagram', 'dur', daysAgoIso(30));
  // 2026-09-24 optimize-16 U26: an item is compared with its OWN earlier interval, so a surfacing fixture needs one slower prior capture.
  seedPostMetric(db, p, daysAgoIso(9), 990);
  seedPostMetric(db, p, daysAgoIso(5), 1000);
  seedPostMetric(db, p, daysAgoIso(1), 1400);

  const [item] = loadSurge(acct).items;
  assert.ok(item);
  assert.equal(item.intervalDays, 4, 'the duration is on the item, not merely implied');
  assert.ok(Number.isFinite(item.hoursWindow));
  assert.ok(Math.abs(item.intervalDays - item.hoursWindow / 24) < 0.01,
    'intervalDays and hoursWindow describe the same real capture pair');
  assert.ok(Number.isFinite(item.ratePctPerDay));
  assert.ok(['residual', 'rate'].includes(item.rankBasis),
    'the item says which question its rank answers');
  closeDatabase();
});

test('A7 THRESHOLD MIN_RATE_BASELINE_INTERVALS: one short is typed, at the bar a residual is scored', () => {
  const { MIN_RATE_BASELINE_INTERVALS } = loadSurgeMod();

  // `_priorIntervalRates` reads the item's history newest-first and skips the
  // LATEST pair (the one being judged), so k prior interval rates need exactly
  // k + 2 capture points in total.
  const run = (priorRates) => {
    freshDb();
    const db = getDb();
    const { loadSurge } = loadSurgeMod();
    const acct = `aaaaaaaa-0000-0000-0000-00000base${String(priorRates).padStart(2, '0')}`;
    seedAccount(db, acct, 'Baseline Artist');
    const p = seedPost(db, acct, 'instagram', 'instagram', 'base', daysAgoIso(60));
    const totalPoints = priorRates + 2;
    let v = 500;
    // Oldest → newest, deterministic but varied so the MAD is non-zero.
    for (let i = 0; i < totalPoints - 1; i++) {
      v += 20 + ((i * 13) % 17);
      seedPostMetric(db, p, daysAgoIso(totalPoints - i), v);
    }
    seedPostMetric(db, p, daysAgoIso(0.2), Math.round(v * 1.3)); // the spike
    const [item] = loadSurge(acct).items;
    closeDatabase();
    return item;
  };

  const below = run(MIN_RATE_BASELINE_INTERVALS - 1);
  assert.ok(below, 'the item still surfaces — the gate types the RESIDUAL, it does not drop the item');
  assert.equal(below.residual, null);
  assert.equal(below.residualUnavailable, 'insufficient-interval-history');
  assert.equal(below.rankBasis, 'rate', 'it falls back to a rate ranking, and says so');
  assert.ok(below.residualBaselineIntervals < MIN_RATE_BASELINE_INTERVALS);

  const at = run(MIN_RATE_BASELINE_INTERVALS);
  assert.ok(at);
  assert.ok(at.residualBaselineIntervals >= MIN_RATE_BASELINE_INTERVALS);
  assert.equal(at.residualUnavailable, null);
  assert.ok(Number.isFinite(at.residual));
  assert.equal(at.rankBasis, 'residual');
});

test('A7 THRESHOLD: a perfectly regular history yields a TYPED residual, never an infinite one', () => {
  freshDb();
  const db = getDb();
  const { loadSurge } = loadSurgeMod();
  const acct = 'aaaaaaaa-0000-0000-0000-0000000flat1';
  seedAccount(db, acct, 'Flat Artist');
  const p = seedPost(db, acct, 'instagram', 'instagram', 'flat', daysAgoIso(60));
  // Exact doubling every day: every prior interval has an IDENTICAL per-day log
  // rate of ln(2), so the spread of that sample is exactly 0. (Doubling rather
  // than ×1.1 because the stored values are integers — rounding a ×1.1 series
  // perturbs the ratios just enough to give it a spread.)
  let v = 500;
  for (let i = 10; i >= 1; i--) {
    seedPostMetric(db, p, daysAgoIso(i), v);
    v *= 2;
  }
  seedPostMetric(db, p, daysAgoIso(0.2), v * 3);

  const [item] = loadSurge(acct).items;
  assert.ok(item);
  assert.equal(item.residual, null);
  assert.equal(item.residualUnavailable, 'baseline-variation-unavailable',
    'a history with no variation cannot say how unusual anything is — it has never meant '
    + '"infinitely unusual"');
  assert.notEqual(item.residual, Infinity);
  assert.equal(item.rankBasis, 'rate');
  closeDatabase();
});

test('A7: an item scored against its own noise ranks ahead of one that could not be', () => {
  freshDb();
  const db = getDb();
  const { loadSurge, MIN_RATE_BASELINE_INTERVALS } = loadSurgeMod();
  const acct = 'aaaaaaaa-0000-0000-0000-0000000tier1';
  seedAccount(db, acct, 'Tier Artist');

  // A: enough varied history for a real residual.
  const withHistory = seedPost(db, acct, 'instagram', 'instagram', 'hist', daysAgoIso(60));
  let v = 500;
  const n = MIN_RATE_BASELINE_INTERVALS + 3;
  for (let i = 0; i < n; i++) {
    v += 20 + ((i * 13) % 17);
    seedPostMetric(db, withHistory, daysAgoIso(n - i), v);
  }
  seedPostMetric(db, withHistory, daysAgoIso(0.2), Math.round(v * 1.25));

  // B: three capture points — a much bigger raw growth, too little history for
  // a residual. (2026-09-24 optimize-16 U26: two points no longer surface at
  // all — there is no earlier interval of its own to compare with.)
  const noHistory = seedPost(db, acct, 'instagram', 'instagram', 'nohist', daysAgoIso(60));
  seedPostMetric(db, noHistory, daysAgoIso(1.8), 990);
  seedPostMetric(db, noHistory, daysAgoIso(1), 1000);
  seedPostMetric(db, noHistory, daysAgoIso(0.2), 4000);

  const items = loadSurge(acct).items;
  const a = items.find((i) => i.title === 'Post hist');
  const b = items.find((i) => i.title === 'Post nohist');
  assert.ok(a && b, 'both surface — neither is dropped');
  assert.equal(a.rankBasis, 'residual');
  assert.equal(b.rankBasis, 'rate');
  assert.ok(items.indexOf(a) < items.indexOf(b),
    'an item we can honestly call unusual ranks ahead of one we can only call big');
  closeDatabase();
});

test('A7: _logRatePerDay refuses an undefined ratio rather than substituting 0', () => {
  const { _logRatePerDay } = loadSurgeMod();
  assert.equal(_logRatePerDay(0, 100, 1), null, 'a ratio off zero is undefined, not infinite growth');
  assert.equal(_logRatePerDay(100, 0, 1), null);
  assert.equal(_logRatePerDay(100, 200, 0), null, 'a zero-length interval has no rate');
  assert.equal(_logRatePerDay(100, 200, null), null);
  // 100 → 200 over 2 days is ln(2)/2 per day.
  assert.ok(Math.abs(_logRatePerDay(100, 200, 2) - Math.log(2) / 2) < 1e-12);
  // And it composes back: the same rate over 4 days quadruples.
  assert.ok(Math.abs(Math.exp(_logRatePerDay(100, 400, 4) * 4) - 4) < 1e-9);
});

// ---------------------------------------------------------------------------
// PERF-154-6 (unit A3, DB quick wins) — 154-6 finding 1: the release-surge
// window scan is now account-scoped at the SQL level (not just the outer
// join). Finding 2: point_count comes off the same scan (no second table
// scan). Finding 3: the ×N-vs-typical median lookups are batched (one query
// for every surfaced item instead of one query per item). These tests pin
// query-plan account-scoping and full-output equivalence for the refactor.
// ---------------------------------------------------------------------------

test('PERF-154-6 finding 1: release-surge query plan uses idx_rmp_account_platform_captured, not a full scan', () => {
  freshDb();
  const db = getDb();
  const { _RELEASE_SURGE_SQL } = loadSurgeMod();
  const plan = db.prepare(`EXPLAIN QUERY PLAN ${_RELEASE_SURGE_SQL}`).all('acct-plan', 'acct-plan', 20);
  const planText = plan.map((row) => row.detail).join(' | ');
  assert.ok(
    /idx_rmp_account_platform_captured/i.test(planText),
    `expected the account-scoped index in the query plan, got: ${planText}`,
  );
  assert.ok(
    !/SCAN rmp\b/i.test(planText) && !/SCAN release_metric_points/i.test(planText),
    `expected no full-table SCAN of release_metric_points, got: ${planText}`,
  );
  closeDatabase();
});

test('PERF-154-6 finding 1: release surge never leaks another account\'s window even when accounts share a platform_key + captured_at', () => {
  freshDb();
  const db = getDb();
  const A1 = 'aaaaaaaa-0000-0000-0000-00000000a1a1';
  const A2 = 'aaaaaaaa-0000-0000-0000-00000000a2a2';
  seedAccount(db, A1, 'Account One');
  seedAccount(db, A2, 'Account Two');
  // Same platform_key, same captured_at instants, on releases with DIFFERENT
  // ids owned by different accounts — a pre-fix cross-tenant window scan
  // partitioned by (release_id, platform_key) would still be release_id-safe
  // in its OUTPUT (release_id differs), so this specifically stresses that
  // A2's huge, obviously-surging release never appears in A1's result set.
  const t1 = daysAgoIso(8);
  const t2 = daysAgoIso(1);
  const t0 = daysAgoIso(15); // 2026-09-24 optimize-16 U26: an item is compared with its OWN earlier interval, so a surfacing fixture needs one slower prior capture.
  seedRelease(db, A1, 'rel-a1', 'A1 Release');
  seedReleaseMetric(db, 'rel-a1', 'spotify', t0, 95);
  seedReleaseMetric(db, 'rel-a1', 'spotify', t1, 100);
  seedReleaseMetric(db, 'rel-a1', 'spotify', t2, 150); // +50%, above growth floor
  seedRelease(db, A2, 'rel-a2', 'A2 Release');
  seedReleaseMetric(db, 'rel-a2', 'spotify', t0, 95);
  seedReleaseMetric(db, 'rel-a2', 'spotify', t1, 100);
  seedReleaseMetric(db, 'rel-a2', 'spotify', t2, 100000); // huge surge, wrong tenant

  const { loadSurge } = loadSurgeMod();
  const outA1 = loadSurge(A1);
  assert.ok(outA1.items.some((i) => i.id === 'rel-a1'), 'A1\'s own surge surfaces');
  assert.ok(!outA1.items.some((i) => i.id === 'rel-a2'), 'A2\'s release never leaks into A1\'s result');

  const outA2 = loadSurge(A2);
  assert.ok(outA2.items.some((i) => i.id === 'rel-a2'), 'A2\'s own surge surfaces for A2');
  assert.ok(!outA2.items.some((i) => i.id === 'rel-a1'), 'A1\'s release never leaks into A2\'s result');
  closeDatabase();
});

test('PERF-154-6 finding 3: batched vsMedianMultiple matches the per-item computation on a multi-item fixture (posts + releases)', () => {
  freshDb();
  const db = getDb();
  const acct = 'aaaaaaaa-0000-0000-0000-0000000perf3';
  seedAccount(db, acct, 'Median Batch Artist');

  // Three posts, each with >= 6 history points (>= MIN_BASELINE_FOR_MEDIAN+1)
  // so vsMedianMultiple is computed for all of them via the SAME batched query
  // — this is exactly the case the old per-item loop handled one query at a
  // time. Different post_ids interleave in the IN(...) result set.
  const postSpecs = [
    { ext: 'm1', base: 200, mult: 1.6 },
    { ext: 'm2', base: 900, mult: 1.9 },
    { ext: 'm3', base: 60, mult: 2.4 },
  ];
  const postIds = [];
  for (const spec of postSpecs) {
    const pid = seedPost(db, acct, 'tiktok', 'tiktok', spec.ext, '2026-04-01T00:00:00.000Z');
    postIds.push(pid);
    // 6 history points at a stable level, then a fresh spike as the latest.
    for (let i = 7; i >= 2; i--) seedPostMetric(db, pid, daysAgoIso(i), spec.base + (i % 3));
    seedPostMetric(db, pid, daysAgoIso(1), Math.round(spec.base * spec.mult));
  }

  // Two releases, each with >= 6 history points, on different platform_keys
  // so the (release_id, platform_key) grouping is exercised across items.
  seedRelease(db, acct, 'rel-m1', 'Median Release One');
  for (let i = 7; i >= 2; i--) seedReleaseMetric(db, 'rel-m1', 'spotify', daysAgoIso(i), 300 + i);
  seedReleaseMetric(db, 'rel-m1', 'spotify', daysAgoIso(1), 900);

  seedRelease(db, acct, 'rel-m2', 'Median Release Two');
  for (let i = 7; i >= 2; i--) seedReleaseMetric(db, 'rel-m2', 'pandora', daysAgoIso(i), 40 + i);
  seedReleaseMetric(db, 'rel-m2', 'pandora', daysAgoIso(1), 200);

  const { loadSurge } = loadSurgeMod();
  const out = loadSurge(acct);

  // Every seeded item must surface (all clear the growth floor) and every one
  // must carry a real, finite, positive vsMedianMultiple — the batched query
  // must have found and applied that item's OWN history, not another item's.
  assert.strictEqual(out.items.length, postSpecs.length + 2, 'every seeded surge item surfaces');
  for (const item of out.items) {
    assert.ok(Number.isFinite(item.vsMedianMultiple), `${item.title} must carry a computed vsMedianMultiple`);
    assert.ok(item.vsMedianMultiple > 1, `${item.title}: vsMedianMultiple should reflect a real spike above its own median`);
  }

  // Cross-check one item's multiple independently, straight from the DB, to
  // prove the batched grouping attached the CORRECT item's own history (not a
  // sibling's) — median of postSpecs[2]'s 6 history points (60,61,62,63,64,65
  // minus the +1/+2 wobble) vs curr = round(60*2.4).
  const m3 = out.items.find((i) => i.title === 'Post m3');
  const histRows = db.prepare(`
    SELECT views FROM post_metric_points WHERE post_id = ? AND views IS NOT NULL
    ORDER BY captured_at DESC LIMIT -1 OFFSET 1
  `).all(postIds[2]);
  const sorted = histRows.map((r) => r.views).sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  const expectedMedian = sorted.length % 2 === 0 ? (sorted[mid - 1] + sorted[mid]) / 2 : sorted[mid];
  const expectedMult = m3.curr / expectedMedian;
  assert.ok(Math.abs(m3.vsMedianMultiple - expectedMult) < 1e-9,
    `m3 vsMedianMultiple should match independent per-item computation: got ${m3.vsMedianMultiple}, expected ${expectedMult}`);
  closeDatabase();
});
