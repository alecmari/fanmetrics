'use strict';

// opt-w2a1-u26-read-models.test.js — 2026-09-25 optimize-16 w2a1, unit u26
// (DESIGN-1.6 §5.5, the Audience page).
//
// The two read-side additions the page stands on, on a hermetic database:
//   · audience-read-model.js loadAudienceReadings — the raw readings leg
//     (opt-in on loadPooled: every other caller's response is unchanged);
//     nulls stay null, windows and origins come from the stored payload, the
//     ZIP3 plays are kept per window, the per-song countries name the capture
//     they show;
//   · comment-intel-read-model.js — "Questions from fans" by the stated rule
//     and "Regulars", with the undated platforms named, both only on the
//     opt-in depth response.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-w2a1-u26-'));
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
    exports: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} },
  };
} catch (_) { /* optional test logger */ }

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const AUD = require('../electron/v2/read-models/audience-read-model');
const { loadCommentIntel, isFanQuestion } = require('../electron/v2/read-models/comment-intel-read-model');

const ACC = 'u26-artist';
const NOW = '2026-09-25T12:00:00.000Z';
let n = 0;
function freshDb() {
  closeDatabase();
  n += 1;
  const db = bootstrap(path.join(TEST_BASE, `u26-${n}.sqlite`));
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(ACC, 'Test Artist', NOW, NOW);
  return db;
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* best effort */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

function snap(db, pk, base, date, cols = {}, payload = {}) {
  db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at,
      followers, followers_source, monthly_listeners, listeners, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(ACC, pk, base, date, `${date}T18:00:00.000Z`, cols.followers == null ? null : cols.followers,
      cols.source || null, cols.ml == null ? null : cols.ml, cols.listeners == null ? null : cols.listeners,
      JSON.stringify(payload));
}

test('u26 · the readings leg is opt-in: loadPooled without `readings` is unchanged', () => {
  const db = freshDb();
  snap(db, 'instagram', 'instagram', '2026-09-14', { followers: 100, source: 'exact' });
  const plain = AUD.loadPooled(ACC, { pooled: true });
  assert.ok(!('readings' in plain), 'no readings key unless asked');
  const withIt = AUD.loadPooled(ACC, { pooled: true, readings: true });
  assert.ok(withIt.readings && Array.isArray(withIt.readings.series), 'the leg rides on pooled when asked');
});

test('u26 · readings keep nulls null, read the stored window and origin, and anchor on the newest capture', () => {
  const db = freshDb();
  db.prepare("INSERT INTO account_platforms (account_id, platform_key, base_platform, username, enabled, created_at, updated_at) VALUES (?, 'instagram', 'instagram', 'maxc', 1, ?, ?)").run(ACC, NOW, NOW);
  snap(db, 'instagram', 'instagram', '2026-09-14', { followers: 100, source: 'exact' });
  snap(db, 'instagram', 'instagram', '2026-09-21', { followers: 120, source: 'exact' });
  snap(db, 'pandora', 'pandora', '2026-09-20', { ml: 2, listeners: 2 }, { window_label: 'l365' });
  snap(db, 'applemusic', 'applemusic', '2026-05-25', { ml: 41 }, { source: 'workbook-backfill', monthly_listeners: 41 });
  const r = AUD.loadAudienceReadings(ACC);
  assert.equal(r.anchor, '2026-09-21', 'the artist\'s newest audience reading');
  const pandora = r.series.find((s) => s.platformKey === 'pandora');
  assert.equal(pandora.points[0].followers, null, 'a missing follower count is null, never 0');
  assert.equal(pandora.points[0].window, 'l365', 'the stored window label, as stored');
  const apple = r.series.find((s) => s.platformKey === 'applemusic');
  assert.equal(apple.points[0].origin, 'workbook-backfill', 'the stored origin (a spreadsheet import)');
  assert.equal(apple.points[0].window, null, 'no stored window is null, never guessed');
  const ig = r.accounts.find((a) => a.platformKey === 'instagram');
  assert.equal(ig.username, 'maxc');
});

test('u26 · post figures: views where reported, likes where a Facebook photo stores 0 views', () => {
  const db = freshDb();
  snap(db, 'facebook', 'facebook', '2026-09-21', { followers: 10, source: 'exact' });
  const post = (pk, ext, type) => db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id,
      canonical_key, post_type, caption, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, 'hello', '2026-09-15T10:00:00.000Z', ?, '{}')`)
    .run(ACC, pk, pk, ext, `k-${ext}`, type, NOW).lastInsertRowid;
  const photo = post('facebook', 'p1', 'photo');
  const reel = post('facebook', 'p2', 'video');
  const pmp = db.prepare('INSERT INTO post_metric_points (post_id, captured_at, likes, views, account_id) VALUES (?, ?, ?, ?, ?)');
  pmp.run(photo, '2026-09-21T10:00:00.000Z', 12, 0, ACC);
  pmp.run(reel, '2026-09-20T10:00:00.000Z', 3, 500, ACC);
  pmp.run(reel, '2026-09-21T10:00:00.000Z', 4, 900, ACC);
  const r = AUD.loadAudienceReadings(ACC);
  const byId = new Map(r.posts.map((p) => [p.id, p]));
  assert.deepEqual(byId.get(Number(photo)).figure, { n: 12, noun: 'likes', asOf: '2026-09-21' },
    'a stored 0 views on a Facebook photo means "not reported" — likes are used');
  assert.deepEqual(byId.get(Number(reel)).figure, { n: 900, noun: 'views', asOf: '2026-09-21' },
    'the newest capture\'s figure');
});

test('u26 · Pandora ZIP3 plays are kept per stored window, latest capture of each, never merged', () => {
  const db = freshDb();
  snap(db, 'pandora', 'pandora', '2026-09-20', { ml: 2 });
  const geo = db.prepare(`INSERT INTO audience_geo (account_id, platform_key, captured_at, scope, code, name, listeners, period, source)
    VALUES (?, 'pandora', ?, 'country', 'US', ?, ?, ?, 'extension')`);
  geo.run(ACC, '2026-06-10', 'ZIP3-660', 173, 'lifetime');
  geo.run(ACC, '2026-06-10', 'ZIP3-346', 98, 'lifetime');
  geo.run(ACC, '2026-09-13', 'ZIP3-945', 7, 'l365');
  geo.run(ACC, '2026-09-20', 'ZIP3-945', 12, 'l365');
  geo.run(ACC, '2026-09-20', 'ZIP3-327', 4, 'l365');
  const r = AUD.loadAudienceReadings(ACC);
  const life = r.zip.find((z) => z.period === 'lifetime');
  const l365 = r.zip.find((z) => z.period === 'l365');
  assert.deepEqual(life.areas, [{ zip: '660', value: 173 }, { zip: '346', value: 98 }]);
  assert.equal(l365.capturedAt, '2026-09-20');
  assert.equal(l365.captures, 2, 'the window\'s captures are counted');
  assert.deepEqual(l365.areas.map((a) => a.zip), ['945', '327'], 'only the latest capture of the window');
});

test('u26 · per-song countries show the latest capture that is at least half as full as the fullest', () => {
  const db = freshDb();
  snap(db, 'apple', 'apple', '2026-09-19', {});
  db.prepare("INSERT INTO releases (id, account_id, title, canonical_key, created_at, updated_at) VALUES ('rel-1', ?, 'Paper Lanterns', 'cooler-than-me', ?, ?)")
    .run(ACC, NOW, NOW);
  const rg = db.prepare(`INSERT INTO release_geo (account_id, release_id, platform_key, captured_at, scope, code, name, listeners, period, source)
    VALUES (?, 'rel-1', 'applemusic', ?, 'country', ?, ?, ?, 'ltd', 'extension')`);
  const full = ['US', 'JP', 'GB', 'CA', 'DE', 'FR'];
  full.forEach((c, i) => rg.run(ACC, '2026-08-29', c, c, 100 - i));
  rg.run(ACC, '2026-09-19', 'US', 'US', 5);
  rg.run(ACC, '2026-09-19', 'JP', 'JP', 2);
  const r = AUD.loadAudienceReadings(ACC);
  const song = r.songs.find((s) => s.releaseId === 'rel-1');
  assert.equal(song.latest.capturedAt, '2026-09-19');
  assert.equal(song.latest.countries, 2);
  assert.equal(song.shown.capturedAt, '2026-08-29', 'a 2-country capture is a partial read, not a collapse');
  assert.equal(song.shown.rows.length, 6);
});

// ── comment rules ───────────────────────────────────────────────────────────

test('u26 · isFanQuestion: a "?" AND (second person OR a request word)', () => {
  assert.equal(isFanQuestion('What key is this?'), true, 'request word: key');
  assert.equal(isFanQuestion('Bro what cords do u play??'), true, 'second person: u');
  assert.equal(isFanQuestion('can I have the sheet music for this?'), true, 'request word: sheet');
  assert.equal(isFanQuestion('Where are you playing next?'), true);
  assert.equal(isFanQuestion('Who else is here?'), false, 'a question with neither is not asked of the artist');
  assert.equal(isFanQuestion('I love your voice'), false, 'no question mark, no question');
  assert.equal(isFanQuestion('Keyboard?'), false, 'a request word only as a whole word');
});

function seedComments(db) {
  db.prepare("INSERT INTO account_platforms (account_id, platform_key, base_platform, username, enabled, created_at, updated_at) VALUES (?, 'instagram', 'instagram', '@maxc', 1, ?, ?)").run(ACC, NOW, NOW);
  const post = (pk, ext) => db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id,
      canonical_key, post_type, caption, published_at, indexed_at, payload_json)
    VALUES (?, ?, ?, ?, ?, 'reel', ?, '2026-09-01T10:00:00.000Z', ?, '{}')`)
    .run(ACC, pk, pk, ext, `k-${ext}`, `caption ${ext}`, NOW).lastInsertRowid;
  const posts = [1, 2, 3, 4, 5, 6].map((i) => post('instagram', `ig${i}`));
  const fb = post('facebook', 'fb1');
  const ins = db.prepare(`INSERT INTO comments (account_id, platform_key, base_platform, post_id, external_comment_id,
      author_name, text, posted_at, captured_at, likes, replies, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, '{}')`);
  let id = 0;
  const c = (pk, postId, author, text, postedAt, likes) => {
    id += 1;
    ins.run(ACC, pk, pk, postId, `c${id}`, author, text, postedAt, postedAt || '2026-09-20T10:00:00.000Z', likes);
  };
  c('instagram', posts[0], 'fan_a', 'What key is this?', '2026-09-20T10:00:00.000Z', 44);
  c('instagram', posts[0], 'fan_b', 'Do you have tickets for Chicago?', '2026-09-19T10:00:00.000Z', null);
  c('instagram', posts[1], 'fan_c', 'Can you post the chords?', '2026-09-18T10:00:00.000Z', 44);
  c('instagram', posts[1], 'maxc', 'Thanks! Want the link?', '2026-09-18T11:00:00.000Z', 90);
  c('instagram', posts[2], 'fan_d', 'What key is this?', '2026-08-01T10:00:00.000Z', 99);
  c('facebook', fb, 'fb_fan', 'What key is this?', null, 5);
  for (let i = 0; i < 6; i += 1) c('instagram', posts[i], 'regular_r', 'love it', '2026-09-10T10:00:00.000Z', 1);
  for (let i = 0; i < 4; i += 1) c('instagram', posts[i], 'almost_a', 'nice', '2026-09-10T10:00:00.000Z', 1);
  for (let i = 0; i < 6; i += 1) c('instagram', posts[i], 'maxc', 'thank you', '2026-09-10T12:00:00.000Z', 1);
}

test('u26 · questions from fans: the rule, the 14-day window, likes then recency, the artist left out', () => {
  const db = freshDb();
  seedComments(db);
  const r = loadCommentIntel(ACC, { now: NOW, windowDays: 365, depth: true });
  const q = r.questions;
  assert.equal(q.to, '2026-09-20', 'the window ends on the newest DATED comment, not the wall clock');
  assert.equal(q.from, '2026-09-07', 'and covers 14 days');
  assert.deepEqual(q.rows.map((x) => x.author), ['fan_a', 'fan_c', 'fan_b'],
    'most liked first (a tie broken by the newer); unmeasured likes rank last, never as 0');
  assert.ok(!q.rows.some((x) => x.author === 'maxc'), 'the artist\'s own handle is never a fan');
  assert.ok(!q.rows.some((x) => x.author === 'fan_d'), 'outside the 14 days');
  assert.equal(q.rows.find((x) => x.author === 'fan_b').likes, null);
  assert.equal(q.rows[1].postCaption, 'caption ig2', 'the row names the post it was asked on');
  assert.deepEqual(q.undatedPlatforms, [{ platformKey: 'facebook', comments: 1, dated: 0 }],
    'Facebook has no comment dates: left out, and named with that reason');
});

test('u26 · regulars: 5 or more different posts in 90 days, the artist left out', () => {
  const db = freshDb();
  seedComments(db);
  const g = loadCommentIntel(ACC, { now: NOW, windowDays: 365, depth: true }).regulars;
  assert.deepEqual(g.rows.map((r) => [r.author, r.posts]), [['regular_r', 6]]);
  assert.ok(!g.rows.some((r) => r.author === 'almost_a'), 'four posts is not a regular');
  assert.ok(!g.rows.some((r) => r.author === 'maxc'), 'the artist is not a regular fan');
  assert.equal(g.minPosts, 5);
  assert.equal(g.days, 90);
});

test('u26 · without depth the comment response is unchanged (no questions, no regulars)', () => {
  const db = freshDb();
  seedComments(db);
  const r = loadCommentIntel(ACC, { now: NOW, windowDays: 365 });
  assert.ok(!('questions' in r) && !('regulars' in r));
});
