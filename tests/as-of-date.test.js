'use strict';

// W4 as-of-date tests. Verifies that:
//  1. loadDashboard(accountId, { asOfDate }) caps KPI tiles + audience + top-posts
//     to the snapshot data that existed as of that date.
//  2. loadDiscography(accountId, { asOfDate }) caps release Total + weekly delta
//     to metric points captured on or before that date.
//  3. loadPostHistory(accountId, { asOfDate }) excludes posts published after
//     that date (top-posts upper bound).
//  4. asOfDate=null (or absent) reproduces current output exactly (no regression).
//  5. Honest empty: a week before any data → that section returns empty/null
//     values, never current data or fabricated numbers.
//  6. validateAsOfDate rejects malformed inputs.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'as-of-date-'));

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
const { loadDiscography } = require('../electron/v2/read-models/discography-read-model');
const { loadPostHistory } = require('../electron/v2/read-models/post-history-read-model');
const { validateAsOfDate } = require('../electron/shared/validate');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  bootstrap(path.join(TEST_BASE, `asof-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

// ---------------------------------------------------------------------------
// Seed helpers
// ---------------------------------------------------------------------------

const NOW = '2026-06-07T10:00:00.000Z';
const A1 = 'aaaaaaaa-aabb-aabb-aabb-000000000001';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)'
  ).run(id, name, NOW, NOW);
}

function seedPlatform(db, accountId, platformKey, basePlatform) {
  db.prepare(`
    INSERT OR IGNORE INTO account_platforms
      (account_id, platform_key, base_platform, enabled, created_at, updated_at)
    VALUES (?, ?, ?, 1, ?, ?)
  `).run(accountId, platformKey, basePlatform || platformKey, NOW, NOW);
}

function seedSnapshot(db, accountId, platformKey, basePlatform, snapshotDate, followers) {
  db.prepare(`
    INSERT OR IGNORE INTO daily_snapshots
      (account_id, platform_key, base_platform, snapshot_date, scraped_at,
       followers, monthly_listeners, listeners, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, NULL, NULL, '{}')
  `).run(accountId, platformKey, basePlatform || platformKey, snapshotDate,
    snapshotDate + 'T12:00:00.000Z', followers);
}

function seedRelease(db, id, accountId, title) {
  db.prepare(`
    INSERT INTO releases
      (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?, ?, ?, 'single', '2026-01-01', ?, '{}', ?, ?)
  `).run(id, accountId, title, `title:${title.toLowerCase()}`, NOW, NOW);
}

function seedReleasePoint(db, releaseId, platformKey, capturedAt, streams) {
  db.prepare(`
    INSERT OR IGNORE INTO release_metric_points
      (release_id, platform_key, captured_at, streams, payload_json)
    VALUES (?, ?, ?, ?, '{}')
  `).run(releaseId, platformKey, capturedAt, streams);
}

let _postSeq = 0;
// Returns the inserted post's rowid.
function seedPost(db, accountId, platformKey, basePlatform, publishedAt, caption) {
  _postSeq++;
  const extId = `ext-${_postSeq}`;
  // canonical_key must be NOT NULL UNIQUE — use a stable unique key per post.
  const canonicalKey = `${accountId}:${platformKey}:${extId}`;
  const info = db.prepare(`
    INSERT INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       caption, published_at, deleted_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, '{}')
  `).run(accountId, platformKey, basePlatform || platformKey, extId, canonicalKey,
    caption || 'Post caption', publishedAt, NOW);
  return info.lastInsertRowid;
}

// ---------------------------------------------------------------------------
// Tests: dashboard asOfDate
// ---------------------------------------------------------------------------

test('dashboard: asOfDate=null → current behavior (latest snapshot used)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Two weeks of snapshots: week-1 = 1000, week-2 (latest) = 2000.
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', 1000);
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-06-01', 2000);

  const result = loadDashboard(A1); // no asOfDate → should use latest (2000)
  assert.strictEqual(result.platformCards.length, 1);
  assert.strictEqual(result.platformCards[0].followers, 2000,
    'no asOfDate → latest snapshot value');
  closeDatabase();
});

test('dashboard: asOfDate caps to prior week snapshot (KPI tiles re-anchor)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Week-1 snapshot: 1000. Week-2 snapshot: 2000.
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', 1000);
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-06-01', 2000);

  // Cap to 2026-05-31 (before the week-2 snapshot date 2026-06-01).
  const result = loadDashboard(A1, { asOfDate: '2026-05-31' });
  assert.strictEqual(result.platformCards.length, 1);
  assert.strictEqual(result.platformCards[0].followers, 1000,
    'asOfDate 2026-05-31 → only week-1 snapshot visible → 1000 followers');
  closeDatabase();
});

test('dashboard: asOfDate = exact snapshot date → includes that snapshot', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', 1000);
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-06-01', 2000);

  // Cap to exactly 2026-06-01 (the snapshot date itself) → should include it.
  const result = loadDashboard(A1, { asOfDate: '2026-06-01' });
  assert.strictEqual(result.platformCards[0].followers, 2000,
    'asOfDate equal to snapshot date → that snapshot is included (inclusive bound)');
  closeDatabase();
});

test('dashboard: asOfDate before all snapshots → honest empty (no fabricated KPIs)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', 1000);
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-06-01', 2000);

  // A date before any snapshot → no snapshots visible.
  const result = loadDashboard(A1, { asOfDate: '2026-01-01' });
  // Platform card still exists (it's sourced from account_platforms, not snapshots)
  // but the followers should be null (HARD-038: no snapshot → honest unknown "—",
  // never a fabricated 0 that would read as "this artist has 0 followers").
  assert.strictEqual(result.platformCards.length, 1);
  assert.strictEqual(result.platformCards[0].followers, null,
    'no snapshots before asOfDate → followers = null (honest empty, not a fabricated 0)');
  // 2026-09-25 optimize-16 w0: no snapshot → no total at all. totalReach is
  // null (absent), not 0 — an absent total is not a total of zero.
  assert.strictEqual(result.artist.totalReach, null,
    'no snapshots before asOfDate → totalReach = null (honest empty, not a fabricated 0)');
  closeDatabase();
});

test('dashboard: asOfDate caps top-posts (recentPosts excludes future posts)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-25', 1000);
  // Post published before the cutoff and after.
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-20T10:00:00.000Z', 'Old post');
  seedPost(db, A1, 'instagram', 'instagram', '2026-06-05T10:00:00.000Z', 'New post');

  const result = loadDashboard(A1, { asOfDate: '2026-05-31' });
  const captions = result.recentPosts.map(p => p.caption);
  assert.ok(captions.includes('Old post'), 'post before asOfDate is included');
  assert.ok(!captions.includes('New post'), 'post after asOfDate is excluded');
  closeDatabase();
});

test('dashboard: delta7d re-anchors to as-of week (not current week)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Three snapshots: 14d ago, 7d ago, today (from week-1 perspective).
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-11', 800);
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-05-18', 1000);
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-06-01', 2000);

  // As-of 2026-05-25: only the first two snapshots are visible.
  // Latest in window = 2026-05-18 (1000). Prior >= 7d earlier = 2026-05-11 (800).
  // delta7dAbs should be 200 (1000 - 800), not 1000 (2000 - 1000).
  const result = loadDashboard(A1, { asOfDate: '2026-05-25' });
  const card = result.platformCards[0];
  assert.strictEqual(card.followers, 1000, 'as-of anchor is 2026-05-18 (latest <= asOfDate)');
  assert.strictEqual(card.delta7dAbs, 200, 'delta7d computed relative to as-of anchor, not today');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Tests: discography asOfDate
// ---------------------------------------------------------------------------

const R1 = 'rrrrrrrr-0000-0000-0000-000000000001';

test('discography: asOfDate=null → latest capture = Total (current behavior)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'My Single');
  seedReleasePoint(db, R1, 'spotify', '2026-05-20T00:00:00.000Z', 10000);
  seedReleasePoint(db, R1, 'spotify', '2026-06-01T00:00:00.000Z', 12000);

  const result = loadDiscography(A1);
  assert.strictEqual(result.releases[0].total, 12000,
    'no asOfDate → latest capture = 12000');
  closeDatabase();
});

test('discography: asOfDate caps to prior capture (Total + delta re-anchor)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'My Single');
  // Two captures 14 days apart.
  seedReleasePoint(db, R1, 'spotify', '2026-05-18T00:00:00.000Z', 10000);
  seedReleasePoint(db, R1, 'spotify', '2026-06-01T00:00:00.000Z', 12000);

  // Cap to 2026-05-25 → only the May 18 capture is visible.
  const result = loadDiscography(A1, { asOfDate: '2026-05-25' });
  assert.strictEqual(result.releases[0].total, 10000,
    'asOfDate 2026-05-25 → only May 18 capture visible → Total = 10000');
  // Only one capture → delta must be null (honest empty).
  assert.strictEqual(result.releases[0].combinedGain.pct, null,
    'one capture in as-of window → weekDelta = null (no fabricated delta)');
  closeDatabase();
});

test('discography: asOfDate with two captures >= 7d apart → correct delta', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'My Single');
  // Three captures; only the first two are in the as-of window.
  seedReleasePoint(db, R1, 'spotify', '2026-05-04T00:00:00.000Z', 8000);
  seedReleasePoint(db, R1, 'spotify', '2026-05-18T00:00:00.000Z', 10000);
  seedReleasePoint(db, R1, 'spotify', '2026-06-01T00:00:00.000Z', 12000);

  // Cap to 2026-05-25 → two captures visible (May 4 and May 18, 14d apart).
  const result = loadDiscography(A1, { asOfDate: '2026-05-25' });
  const rel = result.releases[0];
  assert.strictEqual(rel.total, 10000, 'latest in window = 10000');
  // Delta: (10000 - 8000) / 8000 * 100 = 25.0
  assert.strictEqual(rel.combinedGain.pct, 25.0, 'delta computed from as-of captures, not current');
  closeDatabase();
});

test('discography: asOfDate before any captures → honest empty (releases list present, Total=0)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'My Single');
  seedReleasePoint(db, R1, 'spotify', '2026-05-18T00:00:00.000Z', 10000);

  // A date before any captures.
  const result = loadDiscography(A1, { asOfDate: '2026-01-01' });
  // Release still in the list (it existed), but Total = 0 (no metric points).
  assert.strictEqual(result.releases.length, 1, 'release still listed');
  assert.strictEqual(result.releases[0].total, 0,
    'no captures before asOfDate → Total = 0 (honest empty, not current 10000)');
  assert.strictEqual(result.releases[0].combinedGain.pct, null,
    'no captures before asOfDate → weekDelta = null (honest empty)');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Tests: post-history asOfDate
// ---------------------------------------------------------------------------

test('post-history: asOfDate excludes posts published after that date', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-20T10:00:00.000Z', 'Old post');
  seedPost(db, A1, 'instagram', 'instagram', '2026-06-01T10:00:00.000Z', 'New post');

  const result = loadPostHistory(A1, { asOfDate: '2026-05-31' });
  const captions = result.posts.map(p => p.caption);
  assert.ok(captions.includes('Old post'), 'post before asOfDate is returned');
  assert.ok(!captions.includes('New post'), 'post after asOfDate is excluded');
  assert.strictEqual(result.total, 1, 'total count reflects asOfDate filter');
  closeDatabase();
});

test('post-history: asOfDate=null → no upper bound (all posts returned)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-20T10:00:00.000Z', 'Old post');
  seedPost(db, A1, 'instagram', 'instagram', '2026-06-05T10:00:00.000Z', 'Future post');

  const result = loadPostHistory(A1); // no asOfDate
  assert.strictEqual(result.total, 2, 'no asOfDate → both posts returned');
  closeDatabase();
});

test('post-history: asOfDate before all posts → honest empty', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPost(db, A1, 'instagram', 'instagram', '2026-05-20T10:00:00.000Z', 'Post');

  const result = loadPostHistory(A1, { asOfDate: '2026-01-01' });
  assert.strictEqual(result.total, 0, 'asOfDate before all posts → honest empty');
  assert.deepStrictEqual(result.posts, []);
  closeDatabase();
});

test('post-history: post with null published_at passes through asOfDate filter', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  // Post with null published_at (unknown date) should pass through, not be excluded.
  db.prepare(`
    INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key,
      caption, published_at, deleted_at, indexed_at, payload_json)
    VALUES (?, 'instagram', 'instagram', 'null-date-post', 'unique:null-date-post',
            'Undated post', NULL, NULL, ?, '{}')
  `).run(A1, NOW);

  const result = loadPostHistory(A1, { asOfDate: '2026-01-01' });
  // Undated post should pass through (can't confirm it's after the cutoff).
  assert.strictEqual(result.total, 1, 'post with null published_at passes asOfDate filter');
  assert.strictEqual(result.posts[0].caption, 'Undated post');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Tests: null-path regression (asOfDate=null or absent = current behavior)
// ---------------------------------------------------------------------------

test('regression: asOfDate=null on dashboard produces identical output to no-opts call', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedSnapshot(db, A1, 'instagram', 'instagram', '2026-06-01', 2000);

  const withNull = loadDashboard(A1, { asOfDate: null });
  const withoutOpts = loadDashboard(A1);
  // Platform cards should be identical.
  assert.strictEqual(withNull.platformCards[0].followers, withoutOpts.platformCards[0].followers,
    'asOfDate=null is byte-for-byte equivalent to no opts (no regression)');
  assert.strictEqual(withNull.artist.totalReach, withoutOpts.artist.totalReach);
  closeDatabase();
});

test('regression: asOfDate=null on discography produces identical output to no-opts call', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R1, A1, 'Single A');
  seedReleasePoint(db, R1, 'spotify', '2026-06-01T00:00:00.000Z', 5000);

  const withNull = loadDiscography(A1, { asOfDate: null });
  const withoutOpts = loadDiscography(A1);
  assert.strictEqual(withNull.releases[0].total, withoutOpts.releases[0].total,
    'asOfDate=null on discography = no-opts (no regression)');
  closeDatabase();
});

test('regression: asOfDate=null on postHistory produces identical output to no-opts call', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedPlatform(db, A1, 'instagram', 'instagram');
  seedPost(db, A1, 'instagram', 'instagram', '2026-06-01T10:00:00.000Z', 'Post');

  const withNull = loadPostHistory(A1, { asOfDate: null });
  const withoutOpts = loadPostHistory(A1);
  assert.strictEqual(withNull.total, withoutOpts.total,
    'asOfDate=null on postHistory = no-opts (no regression)');
  closeDatabase();
});

// ---------------------------------------------------------------------------
// Tests: validateAsOfDate
// ---------------------------------------------------------------------------

test('validateAsOfDate: valid YYYY-MM-DD strings are accepted', () => {
  assert.strictEqual(validateAsOfDate('2026-05-18'), '2026-05-18');
  assert.strictEqual(validateAsOfDate('2026-01-01'), '2026-01-01');
  assert.strictEqual(validateAsOfDate('2000-12-31'), '2000-12-31');
});

test('validateAsOfDate: null/undefined/empty → returns null (no cap)', () => {
  assert.strictEqual(validateAsOfDate(null), null);
  assert.strictEqual(validateAsOfDate(undefined), null);
  assert.strictEqual(validateAsOfDate(''), null);
});

test('validateAsOfDate: malformed strings throw', () => {
  assert.throws(() => validateAsOfDate('2026-13-01'), /YYYY-MM-DD/);
  assert.throws(() => validateAsOfDate('05-18-2026'), /YYYY-MM-DD/);
  assert.throws(() => validateAsOfDate('2026/05/18'), /YYYY-MM-DD/);
  assert.throws(() => validateAsOfDate('not-a-date'), /YYYY-MM-DD/);
  assert.throws(() => validateAsOfDate(20260518), /must be a YYYY-MM-DD string/);
});

test('validateAsOfDate: full ISO timestamp strings throw (only bare date accepted)', () => {
  // The export adapter computes a clean date before passing; a raw ISO timestamp
  // in opts is a bug and should be rejected fast.
  assert.throws(() => validateAsOfDate('2026-05-18T00:00:00.000Z'), /YYYY-MM-DD/);
});

// ---------------------------------------------------------------------------
// Test: DISCOGRAPHY BOUNDARY — captures on asOfDate Sunday are INCLUDED
// (covers the sibling substr fix in discography-read-model.js that compares
// substr(captured_at, 1, 10) <= asOfDate instead of the full ISO timestamp)
// ---------------------------------------------------------------------------

const R2 = 'rrrrrrrr-0000-0000-0000-000000000002';
const AS_OF_SUNDAY = '2026-05-24'; // A Sunday (last day of the Mon May 18–Sun May 24 week)

test('discography boundary: release_metric_point captured on asOfDate Sunday at noon UTC is INCLUDED in Total', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  // Release with one metric point captured exactly on the asOfDate Sunday at noon UTC.
  // The sibling fix compares substr(captured_at, 1, 10) <= asOfDate which normalizes
  // 'YYYY-MM-DDT12:00:00Z' → 'YYYY-MM-DD', so the point IS included (same date, not after).
  seedRelease(db, R2, A1, 'Sunday Single');
  seedReleasePoint(db, R2, 'spotify', AS_OF_SUNDAY + 'T12:00:00Z', 9999);

  const result = loadDiscography(A1, { asOfDate: AS_OF_SUNDAY });

  assert.strictEqual(result.releases.length, 1, 'release is listed');
  assert.strictEqual(result.releases[0].total, 9999,
    `point captured at ${AS_OF_SUNDAY}T12:00:00Z is INCLUDED when asOfDate=${AS_OF_SUNDAY} (substr date-only comparison)`);
  // Only one capture point → weekDelta must be null (honest empty, not a fabricated 0).
  assert.strictEqual(result.releases[0].combinedGain.pct, null,
    'single capture on asOfDate → weekDelta = null (honest empty, no prior point)');
  closeDatabase();
});

test('discography boundary: release_metric_point captured at 23:59:59 on asOfDate Sunday is INCLUDED', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R2, A1, 'Late Sunday Single');
  // Captured at 23:59:59 on the as-of Sunday — the latest possible instant that day.
  seedReleasePoint(db, R2, 'spotify', AS_OF_SUNDAY + 'T23:59:59Z', 8888);

  const result = loadDiscography(A1, { asOfDate: AS_OF_SUNDAY });

  assert.strictEqual(result.releases[0].total, 8888,
    `point captured at ${AS_OF_SUNDAY}T23:59:59Z is INCLUDED when asOfDate=${AS_OF_SUNDAY} (substr strips time)`);
  closeDatabase();
});

test('discography boundary: release_metric_point captured at 00:00:00 on the NEXT day is EXCLUDED', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, A1, 'Artist');
  seedRelease(db, R2, A1, 'Next-Day Single');
  const NEXT_DAY = '2026-05-25'; // Monday after the Sunday asOfDate
  // A point on the next day must NOT be included — the selected week ends Sunday.
  seedReleasePoint(db, R2, 'spotify', NEXT_DAY + 'T00:00:00Z', 7777);

  const result = loadDiscography(A1, { asOfDate: AS_OF_SUNDAY });

  assert.strictEqual(result.releases[0].total, 0,
    `point captured at ${NEXT_DAY}T00:00:00Z is EXCLUDED when asOfDate=${AS_OF_SUNDAY}`);
  closeDatabase();
});
