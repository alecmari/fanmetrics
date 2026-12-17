'use strict';

// ---------------------------------------------------------------------------
// Calendar read model — Central day-boundary bucketing + empty month.
//
// 2026-09-27 optimize-16 D13: loadCalendar buckets posts by the post's CENTRAL
// (America/Chicago) calendar day (was the UTC date), NOT host-local wall time.
// The text below describes the pre-D13 UTC contract; the parity argument is
// unchanged because post-history now filters on the same Central day.
//
// CALPOST-1 / NAV1-DAY-TZ (historical): loadCalendar(accountId, year, month) buckets posts
// by the post's *UTC* calendar date (substr(published_at,1,10)), NOT local wall
// time. This is deliberate: the day-panel "View in Posts" deep-link scopes the
// post-history read model by that same UTC date string, so bucketing by UTC is
// what makes the grid day key agree with the deep-link window (panel count ==
// deep-link count). The month arg is 1–12 at the IPC boundary (see
// tests/calendar-adapter-month). See tests/calendar-deep-link-tz.test.js for the
// cross-read-model parity proof.
//
// We still pin US Eastern as the host TZ — precisely so a regression back to
// local-time bucketing would be CAUGHT here (under UTC the host TZ is
// irrelevant; under local time these assertions would flip). The 2026 DST
// transitions (spring-forward 2026-03-08, fall-back 2026-11-01) are pinned BEFORE
// requiring any module. Seeded published_at values are UTC instants; comments
// note both the UTC calendar day (the bucket) and the US-Eastern wall-clock.
// ---------------------------------------------------------------------------

process.env.TZ = 'America/New_York';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

// --- standard DB-backed read-model harness (electron/electron-log stubbed) --
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'calendar-rm-dst-'));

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
    exports: { info() {}, warn() {}, error() {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { loadCalendar } = require('../electron/v2/read-models/calendar-read-model');

let _n = 0;
function freshDb() {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, 'db-' + (++_n) + '.sqlite'));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

// ---------------------------------------------------------------------------
// Seed helpers (mirror tests/v2-read-models-seeded.test.js conventions)
// ---------------------------------------------------------------------------

const NOW = new Date().toISOString();
const ACC = 'aaaaaaaa-0000-0000-0000-000000000001';

function seedAccount(db, id, name) {
  db.prepare(
    'INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, ?, ?, ?)'
  ).run(id, name, null, NOW, NOW);
}

function seedPost(db, accountId, externalId, publishedAt, opts = {}) {
  const platformKey = opts.platformKey || 'instagram';
  const basePlatform = opts.basePlatform || 'instagram';
  const canonicalKey = `${platformKey}\x00${externalId}`;
  db.prepare(`
    INSERT OR IGNORE INTO posts
      (account_id, platform_key, base_platform, external_post_id, canonical_key,
       caption, url, published_at, indexed_at, deleted_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '{}')
  `).run(accountId, platformKey, basePlatform, externalId, canonicalKey,
    opts.caption || 'Test post', opts.url || null, publishedAt, NOW, opts.deletedAt || null);
  const row = db.prepare('SELECT id FROM posts WHERE canonical_key = ?').get(canonicalKey);
  return row ? row.id : null;
}

function seedMetric(db, postId, capturedAt, likes, comments, views) {
  db.prepare(`
    INSERT OR IGNORE INTO post_metric_points (post_id, account_id, captured_at, likes, comments, views, payload_json)
    VALUES (?1, (SELECT account_id FROM posts WHERE id = ?1), ?2, ?3, ?4, ?5, '{}')
  `).run(postId, capturedAt, likes, comments, views);
}

// ---------------------------------------------------------------------------
// (1) DST spring-forward — 2026-03-08 (clocks jump 02:00 EST -> 03:00 EDT)
// ---------------------------------------------------------------------------

test('DST spring-forward: posts on 2026-03-08 bucket into day 8 of March (no off-by-one)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'Spring Artist');
  // 2026-03-08T08:30:00Z == 03:30 EDT (just after the spring-forward gap).
  seedPost(db, ACC, 'sp-after-gap', '2026-03-08T08:30:00.000Z');
  // 2026-03-08T06:45:00Z == 01:45 EST (just before the 02:00 gap, same wall day).
  seedPost(db, ACC, 'sp-before-gap', '2026-03-08T06:45:00.000Z');
  // 2026-03-08T17:00:00Z == 13:00 EDT (afternoon, same day).
  seedPost(db, ACC, 'sp-afternoon', '2026-03-08T17:00:00.000Z');

  const result = loadCalendar(ACC, 2026, 3);
  assert.strictEqual(result.totalPosts, 3);
  // All three land on day 8 — not bled into day 7 or day 9.
  assert.ok(result.days[8], 'day 8 should hold the DST-transition posts');
  assert.strictEqual(result.days[8].length, 3);
  assert.ok(!result.days[7], 'no post should leak into day 7');
  assert.ok(!result.days[9], 'no post should leak into day 9');
});

// 2026-09-27 optimize-16 D13: the bucket is the post's CENTRAL
// (America/Chicago) day — no longer the UTC day — and post-history's day
// clauses use the same basis, so panel == deep-link still holds. Host TZ is
// pinned to US Eastern so neither UTC nor host-local bucketing can pass.
test('DST spring-forward: a Mar 8 04:30Z post is Central Mar 7 (22:30 CST); 08:30Z is Mar 8 (03:30 CDT)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'Spring Eve Artist');
  seedPost(db, ACC, 'utc8-ct7', '2026-03-08T04:30:00.000Z'); // 2026-03-07 22:30 CST
  seedPost(db, ACC, 'utc8-ct8', '2026-03-08T08:30:00.000Z'); // 2026-03-08 03:30 CDT (after the jump)

  const result = loadCalendar(ACC, 2026, 3);
  assert.strictEqual(result.totalPosts, 2);
  assert.deepEqual(result.days[7].map((p) => p.externalPostId), ['utc8-ct7']);
  assert.deepEqual(result.days[8].map((p) => p.externalPostId), ['utc8-ct8']);
});

// ---------------------------------------------------------------------------
// (1) DST fall-back — 2026-11-01 (Central falls back 02:00 CDT -> 01:00 CST)
// ---------------------------------------------------------------------------

test('DST fall-back: Nov 1 posts file on their Central day, including the repeated 01:xx hour', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'Fall Artist');
  seedPost(db, ACC, 'fb-oct31', '2026-11-01T04:30:00.000Z');   // 2026-10-31 23:30 CDT
  seedPost(db, ACC, 'fb-early', '2026-11-01T05:30:00.000Z');   // 2026-11-01 00:30 CDT
  seedPost(db, ACC, 'fb-rep-cdt', '2026-11-01T06:30:00.000Z'); // 01:30 CDT (first pass)
  seedPost(db, ACC, 'fb-rep-cst', '2026-11-01T07:30:00.000Z'); // 01:30 CST (repeated hour)
  seedPost(db, ACC, 'fb-late', '2026-11-02T05:59:00.000Z');    // 2026-11-01 23:59 CST

  const nov = loadCalendar(ACC, 2026, 11);
  assert.strictEqual(nov.totalPosts, 4);
  assert.deepEqual(nov.days[1].map((p) => p.externalPostId).sort(), ['fb-early', 'fb-late', 'fb-rep-cdt', 'fb-rep-cst']);
  assert.ok(!nov.days[2], 'no post leaks into Nov 2');
  const oct = loadCalendar(ACC, 2026, 10);
  assert.deepEqual(oct.days[31].map((p) => p.externalPostId), ['fb-oct31']);
});

test('DST fall-back: a Nov 1 03:30Z post (Oct 31 22:30 CDT) buckets in October, not November', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'Halloween Artist');
  seedPost(db, ACC, 'utc-nov1-ct-oct31', '2026-11-01T03:30:00.000Z');
  seedPost(db, ACC, 'nov-first', '2026-11-01T18:00:00.000Z'); // 12:00 CST Nov 1

  const nov = loadCalendar(ACC, 2026, 11);
  assert.strictEqual(nov.totalPosts, 1);
  assert.deepEqual(nov.days[1].map((p) => p.externalPostId), ['nov-first']);
  const oct = loadCalendar(ACC, 2026, 10);
  assert.strictEqual(oct.totalPosts, 1);
  assert.deepEqual(oct.days[31].map((p) => p.externalPostId), ['utc-nov1-ct-oct31']);
});

// ---------------------------------------------------------------------------
// (2) Month boundary — a near-midnight post lands in the right month only
// ---------------------------------------------------------------------------

test('month boundary: an Apr 1 03:30Z post (Mar 31 22:30 CDT) buckets in March', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'Boundary Artist');
  seedPost(db, ACC, 'utc-apr1-ct-mar31', '2026-04-01T03:30:00.000Z');

  const april = loadCalendar(ACC, 2026, 4);
  assert.strictEqual(april.totalPosts, 0, 'April must not claim a Central-March post');
  const march = loadCalendar(ACC, 2026, 3);
  assert.strictEqual(march.totalPosts, 1);
  assert.strictEqual(march.days[31][0].externalPostId, 'utc-apr1-ct-mar31');
});

test('month boundary: midnight Central — 05:00Z Apr 1 is day 1 of April, 04:59Z is Mar 31', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'Boundary Artist 2');
  seedPost(db, ACC, 'first-of-april', '2026-04-01T05:00:00.000Z'); // 00:00 CDT Apr 1
  seedPost(db, ACC, 'last-of-march', '2026-04-01T04:59:59.000Z');  // 23:59:59 CDT Mar 31

  const april = loadCalendar(ACC, 2026, 4);
  assert.strictEqual(april.totalPosts, 1);
  assert.strictEqual(april.days[1][0].externalPostId, 'first-of-april');
  const march = loadCalendar(ACC, 2026, 3);
  assert.strictEqual(march.totalPosts, 1);
  assert.strictEqual(march.days[31][0].externalPostId, 'last-of-march');
});

test('month boundary: year rollover — a Jan 1 2027 04:30Z post (Dec 31 22:30 CST) buckets in December 2026', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'NYE Artist');
  seedPost(db, ACC, 'utc-jan1-ct-nye', '2027-01-01T04:30:00.000Z');

  const jan = loadCalendar(ACC, 2027, 1);
  assert.strictEqual(jan.totalPosts, 0);
  const dec = loadCalendar(ACC, 2026, 12);
  assert.strictEqual(dec.totalPosts, 1);
  assert.strictEqual(dec.days[31][0].externalPostId, 'utc-jan1-ct-nye');
});

test('bare dates and UTC-midnight stamps keep their written day (never shifted to the Central evening before)', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'Day-only Artist');
  seedPost(db, ACC, 'bare', '2026-05-01');
  seedPost(db, ACC, 'utc-midnight', '2026-05-01T00:00:00.000Z');
  seedPost(db, ACC, 'ct-midnight', '2026-05-01T05:00:00.000Z');
  const may = loadCalendar(ACC, 2026, 5);
  assert.strictEqual(may.totalPosts, 3);
  assert.deepEqual(may.days[1].map((p) => p.externalPostId).sort(), ['bare', 'ct-midnight', 'utc-midnight']);
});

// ---------------------------------------------------------------------------
// (3) Empty month — valid structure, zero posts, does not throw
// ---------------------------------------------------------------------------

test('empty month: account with posts elsewhere yields zero posts and a valid shape for a barren month', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'Sparse Artist');
  // Posts exist, but only in April 2026 — February 2026 has none.
  seedPost(db, ACC, 'apr-1', '2026-04-10T16:00:00.000Z');
  seedPost(db, ACC, 'apr-2', '2026-04-20T16:00:00.000Z');

  let result;
  assert.doesNotThrow(() => { result = loadCalendar(ACC, 2026, 2); });
  assert.strictEqual(result.year, 2026);
  assert.strictEqual(result.month, 2);
  assert.deepEqual(result.days, {}, 'barren month has an empty day map');
  assert.strictEqual(result.totalPosts, 0);
  assert.deepEqual(result.platformCounts, {});
  assert.strictEqual(result.totalViews, 0);
  assert.strictEqual(result.totalLikes, 0);
  assert.strictEqual(result.totalComments, 0);
  // Archive-wide totals still reflect the posts that DO exist.
  assert.strictEqual(result.totalIndexed, 2);
  assert.ok(Array.isArray(result.trackedPlatforms));
});

test('empty month: leap-day February 2028 with no posts returns a safe empty shape', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'Leap Artist');

  let result;
  // Feb 2028 is a leap month (29 days). With no posts at all, the read model
  // must not throw and must return the canonical empty structure.
  assert.doesNotThrow(() => { result = loadCalendar(ACC, 2028, 2); });
  assert.strictEqual(result.year, 2028);
  assert.strictEqual(result.month, 2);
  assert.deepEqual(result.days, {});
  assert.strictEqual(result.totalPosts, 0);
  assert.strictEqual(result.totalIndexed, 0);
  assert.strictEqual(result.lastPostAt, null);
  assert.strictEqual(result.earliestPostAt, null);
});

// ---------------------------------------------------------------------------
// Bonus: metrics aggregate only over the in-month bucket on a DST day.
// ---------------------------------------------------------------------------

test('DST day: per-day metrics aggregate from the latest metric point only', () => {
  freshDb();
  const db = getDb();
  seedAccount(db, ACC, 'Metric Artist');
  const pid = seedPost(db, ACC, 'sp-metric', '2026-03-08T17:00:00.000Z'); // 13:00 EDT, day 8
  // Two metric points — only the freshest captured_at should be used.
  seedMetric(db, pid, '2026-03-08T18:00:00.000Z', 10, 1, 100);
  seedMetric(db, pid, '2026-03-09T18:00:00.000Z', 250, 7, 5000);

  const result = loadCalendar(ACC, 2026, 3);
  assert.strictEqual(result.totalPosts, 1);
  assert.ok(result.days[8]);
  assert.strictEqual(result.days[8][0].likes, 250);
  assert.strictEqual(result.days[8][0].comments, 7);
  assert.strictEqual(result.days[8][0].views, 5000);
  assert.strictEqual(result.totalLikes, 250);
  assert.strictEqual(result.totalComments, 7);
  assert.strictEqual(result.totalViews, 5000);
});
