'use strict';

// tests/opt-w2-u212-sheets-mirror.test.js — optimize-16 w2pre, unit 2.12
// (decision 17, 2026-09-25). The Google Sheets mirror is rebuilt from the
// database as dated rows with no totals. Hermetic: a seeded in-memory DB, so
// these rules hold on every machine. tests/opt-w2-u212-sheets-clone.test.js
// checks the same rows against the owner's cloned profile and the app.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const S = require('../electron/sheets-sync.js');
const { AUDIENCE_HEADER, STREAMS_HEADER } = S;
const A = Object.fromEntries(AUDIENCE_HEADER.map((h, i) => [h, i]));
const T = Object.fromEntries(STREAMS_HEADER.map((h, i) => [h, i]));

function schema(db) {
  db.exec(`
    CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT, archived_at TEXT);
    CREATE TABLE personas (id TEXT PRIMARY KEY, account_id TEXT, name TEXT, is_primary INTEGER DEFAULT 0);
    CREATE TABLE account_platforms (account_id TEXT, platform_key TEXT, base_platform TEXT, enabled INTEGER DEFAULT 1,
      label TEXT, username TEXT, persona_id TEXT);
    CREATE TABLE daily_snapshots (account_id TEXT, platform_key TEXT, base_platform TEXT, snapshot_date TEXT,
      followers INTEGER, monthly_listeners INTEGER, listeners INTEGER, followers_source TEXT);
    CREATE TABLE releases (id TEXT PRIMARY KEY, account_id TEXT, title TEXT, canonical_key TEXT,
      release_type TEXT, release_date TEXT, payload_json TEXT DEFAULT '{}');
    CREATE TABLE release_metric_points (release_id TEXT, platform_key TEXT, captured_at TEXT, streams INTEGER,
      source TEXT, payload_json TEXT DEFAULT '{}');
    CREATE TABLE posts (account_id TEXT, platform_key TEXT, base_platform TEXT, post_type TEXT, caption TEXT,
      title TEXT, url TEXT, published_at TEXT, indexed_at TEXT, payload_json TEXT DEFAULT '{}', deleted_at TEXT);
  `);
}

const MAX = 'max-id';
const KIT = 'kit-id';

function seed() {
  const db = new DatabaseSync(':memory:');
  schema(db);
  db.prepare('INSERT INTO accounts VALUES (?,?,NULL)').run(MAX, 'Elias Thorne');
  db.prepare('INSERT INTO accounts VALUES (?,?,NULL)').run(KIT, 'Delia Marsh');
  db.prepare("INSERT INTO accounts VALUES ('gone','Archived Artist','2026-04-19')").run();
  db.prepare("INSERT INTO personas VALUES ('p1', ?, 'Elias Thorne III', 1)").run(MAX);
  db.prepare("INSERT INTO personas VALUES ('p2', ?, 'MrSynthman', 0)").run(MAX);
  const ap = db.prepare('INSERT INTO account_platforms VALUES (?,?,?,1,NULL,?,?)');
  ap.run(MAX, 'instagram', 'instagram', 'eliasthornemusic', 'p1');
  ap.run(MAX, 'instagram_2', 'instagram', 'themrsynthman', 'p2');
  ap.run(MAX, 'facebook', 'facebook', 'eliasthornemusic', 'p1');
  ap.run(MAX, 'spotify', 'spotify', 'Elias Thorne III', 'p1');
  ap.run(MAX, 'twitter', 'twitter', 'maxc', 'p1'); // tracked, never read
  ap.run(KIT, 'instagram', 'instagram', 'DeliaMarshMusic', null);
  const snap = db.prepare('INSERT INTO daily_snapshots VALUES (?,?,?,?,?,?,?,?)');
  // Elias Instagram (persona 1): weekly, exact.
  snap.run(MAX, 'instagram', 'instagram', '2026-09-07', 27900, null, null, 'exact');
  snap.run(MAX, 'instagram', 'instagram', '2026-09-14', 27951, null, null, 'exact');
  snap.run(MAX, 'instagram', 'instagram', '2026-09-21', 36802, null, null, 'exact');
  // MrSynthman Instagram: its own account, never summed into Elias's.
  snap.run(MAX, 'instagram_2', 'instagram', '2026-09-14', 346288, null, null, 'exact');
  snap.run(MAX, 'instagram_2', 'instagram', '2026-09-21', 346019, null, null, 'exact');
  // Facebook: page likes (og_likes) then an exact follower count — a change of instrument.
  snap.run(MAX, 'facebook', 'facebook', '2026-09-14', 13520, null, null, 'og_likes');
  snap.run(MAX, 'facebook', 'facebook', '2026-09-21', 15845, null, null, 'exact');
  // Spotify: monthly listeners + followers; a failed-scrape listeners 0 is missing.
  snap.run(MAX, 'spotify', 'spotify', '2026-09-06', 2060, 2258, 2258, null);
  snap.run(MAX, 'spotify', 'spotify', '2026-09-12', 2064, 0, null, null);
  snap.run(MAX, 'spotify', 'spotify', '2026-09-20', 2122, 2558, 2558, null);
  // Delia Instagram: read in weeks 2 and 0, not in week 1.
  snap.run(KIT, 'instagram', 'instagram', '2026-09-01', 5300, null, null, 'exact');
  snap.run(KIT, 'instagram', 'instagram', '2026-09-24', 5349, null, null, 'exact');

  const rel = db.prepare("INSERT INTO releases VALUES (?,?,?,?,'single',?,'{}')");
  rel.run('r1', MAX, 'Amber Signal', 'title:amber signal', '2026-01-01');
  rel.run('r2', MAX, 'September', 'title:september', '2026-08-01');
  const pt = db.prepare("INSERT INTO release_metric_points VALUES (?,?,?,?,?,'{}')");
  // Spotify: two weeks of Amber Signal; September joins in the newest week.
  pt.run('r1', 'spotify', '2026-09-07T12:00:00Z', 1000, 'scrape');
  pt.run('r1', 'spotify', '2026-09-14T12:00:00Z', 1100, 'scrape');
  pt.run('r1', 'spotify', '2026-09-21T12:00:00Z', 1250, 'scrape');
  pt.run('r2', 'spotify', '2026-09-21T12:00:00Z', 5000, 'scrape');
  // YouTube Music aliases to YouTube; read only in weeks 2 and 0.
  pt.run('r1', 'youtubemusic', '2026-09-07T12:00:00Z', 300, 'scrape');
  pt.run('r1', 'youtubemusic', '2026-09-21T12:00:00Z', 360, 'scrape');
  // A wrong-clock import dated in the future: left out and named.
  pt.run('r1', 'spotify', '2099-01-01T00:00:00Z', 999999, 'import');

  const post = db.prepare("INSERT INTO posts VALUES (?,?,?,?,?,NULL,?,?,?,?,NULL)");
  post.run(MAX, 'instagram', 'instagram', 'image', '=IMPORTXML("x")', 'https://instagram.com/p/1', '2026-09-20', '2026-09-21', JSON.stringify({ views: 0, likes: 40, comments: 0, shares: 3, saves: 2 }));
  post.run(MAX, 'instagram', 'instagram', 'reel', 'a reel', 'https://instagram.com/reel/2', '2026-09-19', '2026-09-21', JSON.stringify({ views: 900, likes: 50 }));
  post.run(KIT, 'instagram', 'instagram', 'reel', 'delia reel', 'https://instagram.com/reel/3', '2026-09-18', '2026-09-21', JSON.stringify({ views: 120, likes: 9 }));
  return db;
}

const TODAY = '2026-09-25';
const mirror = () => S.buildSheetsMirror(seed(), { today: TODAY, generatedAt: '2026-09-25T15:00:00Z' });
const tab = (m, key) => m.tabs.find((t) => t.key === key);

test('no tab has a Total column, and no row sums platforms (decision 17)', () => {
  const m = mirror();
  for (const t of m.tabs) {
    if (!t.header) continue;
    assert.ok(!t.header.some((h) => /total/i.test(h)), `${t.name} header: ${t.header.join(', ')}`);
  }
  // Every audience row names ONE platform key; every streams row ONE service.
  for (const r of tab(m, 'audience').rows) assert.ok(r[A['Platform key']] && !/[,+]/.test(r[A['Platform key']]));
  for (const r of tab(m, 'streams').rows) assert.ok(r[T['Service key']] && !/[,+]/.test(r[T['Service key']]));
  assert.deepEqual(S.mirrorProblems(m), []);
});

test('audience: each account is its own row — MrSynthman\'s Instagram is never added to Elias\'s', () => {
  const rows = tab(mirror(), 'audience').rows.filter((r) => r[A['Week ends']] === '2026-09-21' && r[A.Artist] === 'Elias Thorne');
  const ig = rows.find((r) => r[A['Platform key']] === 'instagram');
  const ig2 = rows.find((r) => r[A['Platform key']] === 'instagram_2');
  assert.equal(ig[A.Value], 36802);
  assert.equal(ig[A.Persona], 'Elias Thorne III');
  assert.equal(ig[A.Account], '@eliasthornemusic');
  assert.equal(ig2[A.Value], 346019);
  assert.equal(ig2[A.Persona], 'MrSynthman');
  assert.equal(ig2[A.Platform], 'Instagram (2)');
  assert.ok(!rows.some((r) => r[A.Value] === 36802 + 346019));
});

test('audience: every value carries its measure, its own date and the 7-day same-source change', () => {
  const rows = tab(mirror(), 'audience').rows;
  const ig = rows.find((r) => r[A['Platform key']] === 'instagram' && r[A['Week ends']] === '2026-09-21');
  assert.equal(ig[A.Measure], 'followers');
  assert.equal(ig[A['As of']], '2026-09-21');
  assert.equal(ig[A['Change over 7 days']], 36802 - 27951);
  assert.equal(ig[A['Change measured from']], '2026-09-14');
  assert.match(ig[A['About the change']], /same source/);
  // Spotify: monthly listeners and followers are two named series, never one.
  const spML = rows.find((r) => r[A['Platform key']] === 'spotify' && r[A.Measure] === 'monthly listeners' && r[A['Week ends']] === '2026-09-21');
  const spF = rows.find((r) => r[A['Platform key']] === 'spotify' && r[A.Measure] === 'followers' && r[A['Week ends']] === '2026-09-21');
  assert.equal(spML[A.Value], 2558);
  assert.equal(spML[A['As of']], '2026-09-20');
  assert.equal(spF[A.Value], 2122);
  // Week 1 (Sep 8 – 14): its only listener reading (Sep 12) is a failed-scrape 0, which
  // is missing — the week is blank with a reason, never 0.
  const spMLw1 = rows.find((r) => r[A['Platform key']] === 'spotify' && r[A.Measure] === 'monthly listeners' && r[A['Week ends']] === '2026-09-14');
  assert.equal(spMLw1[A.Value], '');
  assert.match(spMLw1[A['Why blank']], /Not read this week/);
});

test('audience: a change across a source switch is not measured (og_likes → exact is not +2,325)', () => {
  const fb = tab(mirror(), 'audience').rows.find((r) => r[A['Platform key']] === 'facebook' && r[A['Week ends']] === '2026-09-21');
  assert.equal(fb[A.Value], 15845);
  assert.equal(fb[A['Change over 7 days']], '');
  assert.match(fb[A['About the change']], /source changed/);
  const fbPrev = tab(mirror(), 'audience').rows.find((r) => r[A['Platform key']] === 'facebook' && r[A['Week ends']] === '2026-09-14');
  assert.match(fbPrev[A.Source], /page likes, not followers/);
  assert.match(fbPrev[A['Exact?']], /different measure/);
});

test('audience: absent is blank with a reason, never 0 and never carried forward', () => {
  const rows = tab(mirror(), 'audience').rows;
  const kit = rows.filter((r) => r[A.Artist] === 'Delia Marsh');
  const w1 = kit.find((r) => r[A['Week ends']] === '2026-09-17');
  assert.equal(w1[A.Value], '');
  assert.match(w1[A['Why blank']], /last read Sep 1, 2026; next Sep 24, 2026/);
  const tw = rows.find((r) => r[A['Platform key']] === 'twitter');
  assert.equal(tw[A.Value], '');
  assert.equal(tw[A['Why blank']], 'No audience reading stored for this account');
  for (const r of rows) {
    if (r[A.Value] === '') assert.ok(r[A['Why blank']], 'a blank must say why');
    else assert.ok(r[A['As of']], 'a value must carry its date');
  }
  // No value is ever 0 where nothing was stored.
  assert.ok(!rows.some((r) => r[A.Value] === 0));
});

test('audience: weeks end on the artist\'s newest reading, each artist on its own', () => {
  const rows = tab(mirror(), 'audience').rows;
  assert.ok(rows.filter((r) => r[A.Artist] === 'Elias Thorne').every((r) => ['2026-09-21', '2026-09-14', '2026-09-07'].includes(r[A['Week ends']])));
  assert.ok(rows.filter((r) => r[A.Artist] === 'Delia Marsh').every((r) => ['2026-09-24', '2026-09-17', '2026-09-10', '2026-09-03'].includes(r[A['Week ends']])));
  assert.equal(rows.find((r) => r[A.Artist] === 'Elias Thorne')[A.Week], 'Sep 15 – Sep 21, 2026');
  assert.ok(!rows.some((r) => r[A.Artist] === 'Archived Artist'));
});

test('streams: per-service weekly gain; a release read for the first time is named, never a gain', () => {
  const m = mirror();
  const rows = tab(m, 'streams').rows;
  const sp0 = rows.find((r) => r[T['Service key']] === 'spotify' && r[T['Week ends']] === '2026-09-21');
  assert.equal(sp0[T['Streams gained']], 150); // Amber Signal 1,100 → 1,250; September's 5,000 is its baseline
  assert.equal(sp0[T['Measured from']], '2026-09-14');
  assert.equal(sp0[T['Measured to']], '2026-09-21');
  assert.match(sp0[T.Note], /1 release first read this week/);
  assert.match(sp0[T.Note], /not a gain/);
  assert.match(sp0[T.Note], /Counts 1 of the 2 releases/);
  // Lifetime on ONE service (both Spotify releases), never across services.
  assert.equal(sp0[T['Lifetime streams on this service']], 6250);
});

test('streams: youtubemusic is its own service (YouTube Music); a week it was not read is blank with where its streams went', () => {
  const rows = tab(mirror(), 'streams').rows;
  const yt1 = rows.find((r) => r[T['Service key']] === 'youtubemusic' && r[T['Week ends']] === '2026-09-14');
  assert.equal(yt1[T['Streams gained']], '');
  assert.match(yt1[T['Why blank']], /Not read this week; .* next read \(Sep 21, 2026\)/);
  const yt0 = rows.find((r) => r[T['Service key']] === 'youtubemusic' && r[T['Week ends']] === '2026-09-21');
  // D14 (fix wave A5): YouTube Music rounds its counts, so the week it was read
  // states no gain (was 60 over 2 weeks) and the blank names why.
  assert.equal(yt0[T['Streams gained']], '');
  assert.match(yt0[T['Why blank']], /YouTube Music rounds its counts, so a weekly change is not measurable/);
  assert.equal(yt0[T['Lifetime streams on this service']], 360, 'lifetime still shows (D14 b)');
  assert.equal(yt0[T.Service], 'YouTube Music'); // numbers-17 F-U2: a youtubemusic-only release stays YouTube Music
});

test('streams: a future-dated reading never moves the week grid; it is left out and named', () => {
  const m = mirror();
  assert.equal(m.endDays[MAX].streams, '2026-09-21');
  assert.ok(!tab(m, 'streams').rows.some((r) => r[T['Week ends']] > TODAY));
  assert.ok(m.warnings.some((w) => /Elias Thorne: 1 stream reading dated after Sep 25, 2026 left out/.test(w)));
});

test('posts: views, shares and saves follow the app\'s capability rules; blanks are never 0', () => {
  const tables = S.buildPostTablesForArtist(MAX, { db: seed() });
  const ig = tables.find((t) => t.platformKey === 'instagram');
  assert.equal(ig.label, 'Elias Thorne III · Instagram');
  const img = ig.posts.find((p) => p.type === 'image');
  const reel = ig.posts.find((p) => p.type === 'reel');
  assert.equal(img.views, null);   // an image post has no view count (app shows —)
  assert.equal(img.shares, null);  // Instagram shares are never collected
  assert.equal(img.saves, null);   // Instagram saves are never collected
  assert.equal(img.comments, 0);   // a real 0 comments stays 0
  assert.equal(reel.views, 900);
});

test('posts: every artist gets a posts view (not only Elias)', () => {
  const m = mirror();
  assert.deepEqual(m.postViews.map((v) => v.artistName).sort(), ['Delia Marsh', 'Elias Thorne']);
  assert.ok(m.postViews.every((v) => v.tables.length >= 1));
});

test('preview is a pure dry run: rows, counts and problems, no writer and no network', () => {
  const writerPath = require.resolve('../electron/sheets-writer.js');
  delete require.cache[writerPath];
  const p = S.previewSheetsSync(seed(), { today: TODAY, sampleRows: 3 });
  assert.equal(p.ok, true);
  assert.equal(require.cache[writerPath], undefined, 'the preview must not load the Sheets writer');
  assert.deepEqual(p.tabs.map((t) => t.name), ['Audience by week', 'Streams by week', 'Read me']);
  const aud = p.tabs[0];
  assert.equal(aud.sample.length, 3);
  assert.ok(aud.rowCount > 3);
  assert.ok(aud.blankRows >= 3);
  assert.deepEqual(p.problems, []);
  assert.equal(p.postViews.find((v) => v.name === 'Elias Thorne · Posts').posts, 2);
});

test('mirrorProblems catches a Total column and a blank without a reason', () => {
  const m = mirror();
  const t = tab(m, 'audience');
  t.header = t.header.concat(['Total']);
  t.rows = t.rows.map((r) => r.concat(['']));
  const r0 = t.rows.find((r) => r[A.Value] !== '');
  r0[A.Value] = '';
  const problems = S.mirrorProblems(m);
  assert.ok(problems.some((p) => /Total column/.test(p)));
  assert.ok(problems.some((p) => /blank without a reason/.test(p)));
});

test('runSheetsSync refuses to write without a database (never an empty mirror over real data)', async () => {
  await assert.rejects(
    S.runSheetsSync({ serviceAccountJsonPath: '/x', spreadsheetId: 'NO_DB', db: null }),
    /database is not available; nothing was written/,
  );
});

test('the Read me tab states the rules in words, including the old tabs no longer updated', () => {
  const rows = tab(mirror(), 'readme').rows.map((r) => r[0]).join('\n');
  assert.match(rows, /No figure is ever added across platforms or services/);
  assert.match(rows, /A blank is never a zero/);
  assert.match(rows, /Followers, Listeners, Streams and Posts tabs.*Total columns.*no longer updated.*\(retired, not updated\)/);
  assert.match(rows, /Elias Thorne/);
  assert.doesNotMatch(rows, /Archived Artist/);
});
