'use strict';

// tests/numbers17-u5b-streams-ledger.test.js — numbers-17 U5b (owner ruling
// 2026-10-12): the weekly brief's streams ledger is CUMULATIVE. The headline is
// one combined figure (Σ per-service gains, each over its own window) with the
// per-service breakdown always beside it; Spotify's own 7-day figure is a
// named cross-check row and never part of any sum. Hermetic, fixture-shaped
// (an artist with 2 tracks over Spotify, Apple under both keys, Amazon,
// YouTube and YouTube Music). A real-fixture block runs when the frozen
// fixture is present.

const test = require('node:test');
const assert = require('node:assert/strict');
const { DatabaseSync } = require('node:sqlite');

const B = require('../electron/v2/read-models/weekly-brief-read-model.js');
const { CLONE_FIXTURE, CLONE_FIXTURE_SKIP } = require('./_clone-fixture.cjs');

const QUIET_SCHEMA = `
CREATE TABLE accounts (id TEXT PRIMARY KEY, name TEXT NOT NULL, archived_at TEXT);
CREATE TABLE account_platforms (account_id TEXT, platform_key TEXT, base_platform TEXT, enabled INTEGER DEFAULT 1,
  label TEXT, username TEXT, persona_id TEXT);
CREATE TABLE daily_snapshots (account_id TEXT, platform_key TEXT, base_platform TEXT, snapshot_date TEXT, scraped_at TEXT,
  followers INTEGER, followers_source TEXT, monthly_listeners INTEGER, payload_json TEXT);
CREATE TABLE release_metric_points (account_id TEXT, release_id TEXT, platform_key TEXT, captured_at TEXT, streams INTEGER,
  source TEXT, payload_json TEXT);
CREATE TABLE releases (id TEXT PRIMARY KEY, account_id TEXT, title TEXT, release_date TEXT);
CREATE TABLE personas (id TEXT PRIMARY KEY, account_id TEXT, name TEXT, is_primary INTEGER DEFAULT 0);
CREATE TABLE posts (id INTEGER PRIMARY KEY, account_id TEXT, platform_key TEXT, base_platform TEXT, post_type TEXT,
  caption TEXT, title TEXT, description TEXT, url TEXT, published_at TEXT, deleted_at TEXT);
CREATE TABLE post_metric_points (post_id INTEGER, account_id TEXT, captured_at TEXT, views INTEGER, likes INTEGER);
`;
const NOW = '2026-10-12T15:00:00Z';
const ACC = 'acc-mix';

function seed() {
  const db = new DatabaseSync(':memory:');
  db.exec(QUIET_SCHEMA);
  db.prepare("INSERT INTO accounts (id, name) VALUES (?, 'Mix Artist')").run(ACC);
  db.prepare("INSERT INTO releases (id, account_id, title, release_date) VALUES ('a', ?, 'Song A', '2025-01-01')").run(ACC);
  db.prepare("INSERT INTO releases (id, account_id, title, release_date) VALUES ('b', ?, 'Song B', '2025-01-01')").run(ACC);
  const put = (rid, pk, day, n, payload) => db.prepare(
    `INSERT INTO release_metric_points (account_id, release_id, platform_key, captured_at, streams, source, payload_json)
     VALUES (?, ?, ?, ?, ?, 'exact', ?)`).run(ACC, rid, pk, `${day}T18:00:00.000Z`, n, payload ? JSON.stringify(payload) : null);
  // Spotify: both tracks, a 9-day span (Oct 3 -> Oct 12); own 7-day figure rides on the newest rows.
  put('a', 'spotify', '2026-10-03', 10000); put('a', 'spotify', '2026-10-12', 10500, { last7dStreams: 120 });
  put('b', 'spotify', '2026-10-03', 5000); put('b', 'spotify', '2026-10-12', 5300, { last7dStreams: 90 });
  // Apple Music: ONE track, read under both keys (apple then applemusic): one platform.
  put('a', 'apple', '2026-10-05', 20000); put('a', 'applemusic', '2026-10-12', 20300);
  // Amazon: a single reading, no prior.
  put('a', 'amazon', '2026-10-12', 700);
  // YouTube (video) and YouTube Music are separate services.
  put('a', 'youtube', '2026-10-05', 3000); put('a', 'youtube', '2026-10-12', 3050);
  put('a', 'youtubemusic', '2026-10-05', 4000); put('a', 'youtubemusic', '2026-10-12', 4100);
  return db;
}

const brief = () => B.loadWeeklyBrief(seed(), { accountId: ACC, now: NOW });
const row = (b, key) => b.ledger.find((r) => r.key === key);

test('U5b: the headline is the cumulative lifetime total and ONE combined gain, never Spotify\'s own 7 days', () => {
  const b = brief();
  assert.equal(row(b, 'spotify_plays_week'), undefined, 'the Spotify own-7d row is no longer the streams headline');
  const tot = row(b, 'streams_total');
  assert.equal(tot.kind, 'streams_total');
  // 10,500 + 5,300 + 20,300 + 700 + 3,050 + 4,100
  assert.equal(tot.lifetime.value, 43950);
  assert.equal(tot.latest, 43950);
  assert.match(tot.latestText, /^≈ ?43,950$|^≈ 43,950$/, 'YouTube Music is a rounded service: the total carries ≈');
  assert.match(tot.lifetime.text, /^≈[\u2009 ]43,950 streams across 5 services, through Oct 12$/, 'the sentence carries the same ≈ as latestText');
  assert.match(tot.lifetime.text, /through Oct 12$/);
  // gain = Σ per-service gains: 800 (Spotify, 9 days) + 300 + 50; YouTube Music (rounded counts) is left out.
  assert.equal(tot.gain.value, 1150);
  const sum = tot.breakdown.filter((x) => x.included).reduce((a, x) => a + x.gain, 0);
  assert.equal(sum, tot.gain.value, 'the breakdown always adds up to the headline');
  // No rounded part in the gain (YouTube Music is left out), so no ≈ on it.
  assert.equal(tot.gain.text, '+1,150 streams across 3 of 5 services, over 7\u20139 days, 1\u20132 of 2 tracks per service');
  assert.doesNotMatch(tot.gain.text, /this week/i, 'spans differ, so it is never "this week"');
  assert.equal(tot.gain.everySpanIsWindow, false);
});

test('U5b: YouTube Music (rounded counts) has no weekly change on its own row or in the breakdown; its lifetime keeps ≈', () => {
  const b = brief();
  const ytm = row(b, 'cumulative:youtubemusic');
  assert.equal(ytm.latest, 4100);
  assert.equal(ytm.latestText, '≈\u20094,100', 'its own lifetime is a rounded figure');
  assert.equal(ytm.gain.value, null);
  assert.equal(ytm.gain.text, null);
  assert.equal(ytm.gain.perWeek, null);
  assert.equal(ytm.gain.perWeekText, null);
  assert.equal(ytm.gain.noGainReason, 'rounded-counts');
  assert.equal(ytm.gain.noGainText, 'The service rounds its counts, so a weekly change is not measurable');
  assert.equal(ytm.vsText, ytm.gain.noGainText);
  const tot = row(b, 'streams_total');
  const bk = tot.breakdown.find((x) => x.platform === 'youtubemusic');
  assert.equal(bk.included, false);
  assert.equal(bk.gain, null);
  assert.equal(bk.gainText, null);
  assert.equal(bk.noGainReason, 'rounded-counts');
  assert.equal(bk.lifetimeText, '≈\u20094,100');
  assert.ok(tot.breakdown.filter((x) => x.included).every((x) => !/≈/.test(x.gainText || '')), 'no included gain has a rounded part');
});

test('U5b: a platform with a 9-day span states the span and a per-7-day rate; its own end day is used', () => {
  const sp = row(brief(), 'cumulative:spotify');
  assert.equal(sp.latest, 15800);
  assert.equal(sp.gain.value, 800);
  assert.equal(sp.gain.spanDays, 9);
  assert.equal(sp.gain.text, '+800 streams over 9 days');
  assert.equal(sp.gain.perWeekText, 'about +622 per 7 days');
  assert.equal(sp.asOf, '2026-10-12');
});

test('U5b: a platform with no prior reading is excluded and named, never a 0', () => {
  const b = brief();
  const am = row(b, 'cumulative:amazon');
  assert.equal(am.latest, 700);
  assert.equal(am.gain.value, null);
  assert.equal(am.gain.noGainReason, 'first-reading');
  assert.equal(am.gain.noGainText, 'No earlier reading to compare yet');
  assert.doesNotMatch(JSON.stringify(am.gain), /"value":0\b/);
  const tot = row(b, 'streams_total');
  assert.deepEqual(tot.gain.excluded.map((x) => [x.platform, x.reason]), [['youtubemusic', 'rounded-counts'], ['amazon', 'first-reading']]);
  assert.deepEqual(tot.gain.coverage, { n: 3, of: 5 });
});

test('U5b: apple and applemusic are one service; youtube and youtubemusic are two', () => {
  const b = brief();
  const keys = b.ledger.map((r) => r.key).filter((k) => k.startsWith('cumulative:'));
  assert.deepEqual(keys, ['cumulative:spotify', 'cumulative:applemusic', 'cumulative:amazon', 'cumulative:youtubemusic', 'cumulative:youtube', 'cumulative:pandora'].filter((k) => keys.includes(k)));
  assert.ok(keys.includes('cumulative:applemusic') && !keys.includes('cumulative:apple'));
  assert.ok(keys.includes('cumulative:youtube') && keys.includes('cumulative:youtubemusic'));
  const ap = row(b, 'cumulative:applemusic');
  assert.equal(ap.latest, 20300, 'not double counted across the two keys');
  assert.equal(ap.gain.value, 300);
  assert.equal(ap.gain.spanDays, 7);
});

test('U5b: an album with one track missing says "N of M tracks"', () => {
  const b = brief();
  const ap = row(b, 'cumulative:applemusic');
  assert.equal(ap.tracksText, '1 of 2 tracks measured');
  const tot = row(b, 'streams_total');
  assert.match(tot.gain.text, /, \d–2 of 2 tracks per service$|, 1 of 2 tracks$/);
  assert.equal(tot.breakdown.find((x) => x.platform === 'spotify').tracksText, null, 'Spotify read both tracks');
});

test('U5b: Spotify\'s own 7-day figure is a named cross-check row, never part of any sum', () => {
  const b = brief();
  const chk = row(b, 'spotify_own_7d_check');
  assert.equal(chk.kind, 'crosscheck');
  assert.match(chk.label, /^Spotify's own 7-day figure, cross-check/);
  assert.equal(chk.own.value, 210);
  assert.equal(chk.latestText, '210');
  assert.equal(chk.ourGain.value, 800, 'the cumulative Spotify gain sits beside it for comparison');
  const tot = row(b, 'streams_total');
  assert.equal(tot.gain.value, 1150);
  assert.ok(!JSON.stringify(tot).includes('"platform_own_7d"'));
  // the checked order: combined first, per service, then the cross-check
  const keys = b.ledger.map((r) => r.key);
  assert.ok(keys.indexOf('streams_total') < keys.indexOf('cumulative:spotify'));
  assert.ok(keys.indexOf('cumulative:youtube') < keys.indexOf('spotify_own_7d_check'));
});

test('U5b: a stale service (YouTube last read a month back) keeps its lifetime but is left out of the gain and named', () => {
  const db = seed();
  const put = (pk, day, n) => db.prepare(`INSERT INTO release_metric_points (account_id, release_id, platform_key, captured_at, streams, source)
    VALUES (?, 'a', ?, ?, ?, 'exact')`).run(ACC, pk, `${day}T18:00:00.000Z`, n);
  db.prepare("DELETE FROM release_metric_points WHERE platform_key = 'youtube'").run();
  put('youtube', '2026-09-01', 2900); put('youtube', '2026-09-08', 2950);
  // The YouTube Music counter was already running while the video counter was last read, so these are two
  // concurrent services (a video lane that ENDED before the music lane began would be one counter, F-U2).
  put('youtubemusic', '2026-09-01', 3900);
  const b = B.loadWeeklyBrief(db, { accountId: ACC, now: NOW });
  const tot = row(b, 'streams_total');
  assert.deepEqual(tot.gain.excluded.map((x) => [x.platform, x.reason]).sort(), [['amazon', 'first-reading'], ['youtube', 'not-read-recently'], ['youtubemusic', 'rounded-counts']]);
  assert.equal(tot.lifetime.value, 43850, 'its newest lifetime reading still counts toward the cumulative total');
  assert.match(tot.lifetime.text, /\(YouTube through Sep 8\)/);
  const yt = row(b, 'cumulative:youtube');
  assert.equal(yt.gain.value, null);
  assert.match(yt.gain.noGainText, /last read Sep 8/);
});

// Plan A fix wave A9: an excluded breakdown row has one shape whatever its
// reason (the shared combineWeekly row()): no span and no dates, for a stale
// row with a measurable gain and for a stale rounded row alike.
test('U5b: an excluded breakdown row has no span and no dates, whatever its reason (stale, stale and rounded, rounded)', () => {
  const db = seed();
  const put = (pk, day, n) => db.prepare(`INSERT INTO release_metric_points (account_id, release_id, platform_key, captured_at, streams, source)
    VALUES (?, 'a', ?, ?, ?, 'exact')`).run(ACC, pk, `${day}T18:00:00.000Z`, n);
  db.prepare("DELETE FROM release_metric_points WHERE platform_key IN ('youtube', 'youtubemusic')").run();
  put('youtube', '2026-09-01', 2900); put('youtube', '2026-09-08', 2950);
  put('youtubemusic', '2026-09-01', 3900); put('youtubemusic', '2026-09-08', 4000);
  const tot = row(B.loadWeeklyBrief(db, { accountId: ACC, now: NOW }), 'streams_total');
  for (const key of ['youtube', 'youtubemusic', 'amazon']) {
    const bk = tot.breakdown.find((x) => x.platform === key);
    assert.equal(bk.included, false, key);
    for (const f of ['gain', 'perWeek', 'spanDays', 'spanMinDays', 'spanMaxDays', 'fromDate', 'toDate']) {
      assert.equal(bk[f], null, `${key}.${f} is null on an excluded row`);
    }
  }
  assert.equal(tot.breakdown.find((x) => x.platform === 'youtube').noGainReason, 'not-read-recently');
  assert.equal(tot.breakdown.find((x) => x.platform === 'youtubemusic').noGainReason, 'not-read-recently', 'stale wins over rounded');
  assert.equal(tot.breakdown.find((x) => x.platform === 'youtubemusic').lifetimeText, '≈ 4,000', 'its lifetime keeps ≈');
});

const skipFx = CLONE_FIXTURE_SKIP;
test('U5b fixture: the cumulative rows on the frozen clone add up and carry dates', { skip: skipFx }, () => {
  const db = new DatabaseSync(CLONE_FIXTURE, { readOnly: true });
  try {
    for (const id of ['a622d8bb-ad69-45db-a80e-7bb7b7547ce7', '5e92973e-6893-41d2-92bf-581659f7343e']) {
      const b = B.loadWeeklyBrief(db, { accountId: id, now: NOW });
      const tot = row(b, 'streams_total');
      assert.ok(tot, id);
      const life = b.ledger.filter((r) => r.kind === 'streams_platform').reduce((a, r) => a + r.lifetime.value, 0);
      assert.equal(life, tot.lifetime.value, 'per-service lifetimes add up to the combined total');
      const gain = tot.breakdown.filter((x) => x.included).reduce((a, x) => a + x.gain, 0);
      assert.equal(gain, tot.gain.value);
      for (const p of tot.breakdown) assert.ok(p.dataThrough && p.dataThroughText, `${p.platform} states its data-through day`);
      assert.equal(row(b, 'spotify_plays_week'), undefined);
    }
  } finally { db.close(); }
});

// ---- revision 1: critic repros as permanent tests ------------------------------

test('U5b r1: own figure with songs on different days says so and gives the real range (no "7 days")', () => {
  const db = seed();
  // The newest capture carries no own figure; each song's newest one is on a different day.
  db.prepare("UPDATE release_metric_points SET payload_json = NULL WHERE platform_key = 'spotify'").run();
  const own = (rid, day, n, v) => db.prepare(`INSERT INTO release_metric_points (account_id, release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES (?, ?, 'spotify', ?, ?, 'exact', ?)`).run(ACC, rid, `${day}T18:00:00.000Z`, n, JSON.stringify({ last7dStreams: v }));
  own('a', '2026-10-10', 10400, 110); own('b', '2026-10-08', 5100, 70);
  const b = B.loadWeeklyBrief(db, { accountId: ACC, now: NOW });
  const chk = row(b, 'spotify_own_7d_check');
  assert.ok(chk, 'cross-check row exists');
  assert.equal(chk.own.sameDay, false);
  assert.match(chk.own.text, /summed from each song's newest own figure, Oct 8–Oct 10/);
  assert.doesNotMatch(chk.own.text, /in the 7 days to .* to /);
  assert.equal(chk.passport.period.days, 9, 'Oct 2 to Oct 10, not a flat 7');
  assert.equal(chk.passport.period.from, '2026-10-02');
});

test('U5b r1: the ledger has one YouTube Music week number', () => {
  const b = brief();
  assert.equal(row(b, 'youtubemusic_plays_week'), undefined);
  assert.ok(row(b, 'cumulative:youtubemusic'));
});

test('U5b r1: a gain of exactly 1 reads "stream", and lifetime.text carries the same ≈ as latestText', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(QUIET_SCHEMA);
  db.prepare("INSERT INTO accounts (id, name) VALUES ('s1', 'Solo')").run();
  db.prepare("INSERT INTO releases (id, account_id, title, release_date) VALUES ('a', 's1', 'S', '2025-01-01')").run();
  const put = (pk, day, n) => db.prepare(`INSERT INTO release_metric_points (account_id, release_id, platform_key, captured_at, streams, source)
    VALUES ('s1', 'a', ?, ?, ?, 'exact')`).run(pk, `${day}T18:00:00.000Z`, n);
  put('soundcloud', '2026-10-05', 99); put('soundcloud', '2026-10-12', 100);
  const b = B.loadWeeklyBrief(db, { accountId: 's1', now: NOW });
  const sc = row(b, 'cumulative:soundcloud');
  assert.equal(sc.gain.text, '+1 stream over 7 days');
  const yt = new DatabaseSync(':memory:');
  yt.exec(QUIET_SCHEMA);
  const tot = row(brief(), 'streams_total');
  assert.equal(tot.latestText.startsWith('≈'), tot.lifetime.text.startsWith('≈'));
});

test('U5b r1: release in its first 8 weeks - combined gain, registry-order breakdown, N of M, own cross-check, phantom + husk folds', () => {
  const db = new DatabaseSync(':memory:');
  db.exec(QUIET_SCHEMA);
  db.prepare("INSERT INTO accounts (id, name) VALUES ('r1', 'Rel')").run();
  db.prepare("INSERT INTO releases (id, account_id, title, release_date) VALUES ('n', 'r1', 'New Song', '2026-09-20')").run();
  db.prepare("INSERT INTO releases (id, account_id, title, release_date) VALUES ('n2', 'r1', 'New Song - Single', '2026-09-20')").run();
  db.exec("ALTER TABLE releases ADD COLUMN canonical_key TEXT; ALTER TABLE releases ADD COLUMN payload_json TEXT;");
  db.prepare("INSERT INTO releases (id, account_id, title, release_date, canonical_key) VALUES ('h', 'r1', 'New Song', '2026-09-20', 'pandora-track:x')").run();
  const put = (rid, pk, day, n, payload) => db.prepare(`INSERT INTO release_metric_points (account_id, release_id, platform_key, captured_at, streams, source, payload_json)
    VALUES ('r1', ?, ?, ?, ?, 'exact', ?)`).run(rid, pk, `${day}T18:00:00.000Z`, n, payload ? JSON.stringify(payload) : null);
  put('n', 'spotify', '2026-10-03', 1000); put('n', 'spotify', '2026-10-12', 1500, { last7dStreams: 300 });
  // Apple read on the "- Single" phantom: folds into the real release, one service.
  put('n2', 'apple', '2026-10-05', 400); put('n2', 'apple', '2026-10-12', 560);
  put('n', 'youtubemusic', '2026-10-12', 90);
  put('h', 'pandora', '2026-10-05', 7); put('h', 'pandora', '2026-10-12', 9); // husk: same title as a populated release, dropped
  const b = B.loadWeeklyBrief(db, { accountId: 'r1', now: NOW });
  const r = row(b, 'release:n');
  if (!r) throw new Error('release row missing: ' + b.ledger.map((x) => x.key).join(','));
  assert.equal(r.kind, 'release');
  assert.equal(r.latestKind, 'gain');
  assert.equal(r.latest, 660, '500 Spotify (9 days) + 160 Apple (7 days)');
  assert.deepEqual(r.gain.coverage, { n: 2, of: 3 });
  assert.match(r.latestText, /across 2 of 3 services, over 7–9 days/);
  assert.deepEqual(r.breakdown.map((x) => x.platform), ['spotify', 'applemusic', 'youtubemusic'], 'registry order, apple folded, pandora husk excluded');
  assert.equal(r.breakdown[0].gainText, '+500 streams over 9 days');
  assert.equal(r.breakdown[2].included, false);
  assert.equal(r.spotifyOwn7d.value, 300);
  assert.match(r.spotifyOwn7d.text, /own 7-day figure/i);
  assert.equal(row(b, 'release:n2'), undefined, 'the phantom is not its own row');
  assert.equal(row(b, 'streams_total').latest, 1500 + 560 + 90, 'lifetime counts the phantom Apple once');
});

// ── revision 2 ──────────────────────────────────────────────────────────────

function mini(id, title, relDate, rows) {
  const db = new DatabaseSync(':memory:');
  db.exec(QUIET_SCHEMA);
  db.prepare('INSERT INTO accounts (id, name) VALUES (?, ?)').run(id, 'Mini');
  if (title) db.prepare('INSERT INTO releases (id, account_id, title, release_date) VALUES (?, ?, ?, ?)').run('r', id, title, relDate);
  for (const [pk, day, n] of rows) {
    db.prepare(`INSERT INTO release_metric_points (account_id, release_id, platform_key, captured_at, streams, source)
      VALUES (?, 'r', ?, ?, ?, 'exact')`).run(id, pk, `${day}T18:00:00.000Z`, n);
  }
  return db;
}

test('U5b r2: an artist with no streams rows has no streams ledger rows and does not throw', () => {
  const b = B.loadWeeklyBrief(mini('e1', null, null, []), { accountId: 'e1', now: NOW });
  assert.equal(b.ledger.filter((r) => /^(streams_total|cumulative:|release:|spotify_own_7d_check)/.test(r.key)).length, 0);
});

test('U5b r2: a service whose readings are all null contributes no lifetime and no row figure', () => {
  const db = mini('n1', 'S', '2025-01-01', [['spotify', '2026-10-05', 1000], ['spotify', '2026-10-12', 1200]]);
  db.prepare(`INSERT INTO release_metric_points (account_id, release_id, platform_key, captured_at, streams, source)
    VALUES ('n1', 'r', 'amazon', '2026-10-12T18:00:00.000Z', NULL, 'exact')`).run();
  const b = B.loadWeeklyBrief(db, { accountId: 'n1', now: NOW });
  const tot = row(b, 'streams_total');
  assert.equal(tot.lifetime.value, 1200, 'null-only Amazon adds nothing');
  assert.equal(tot.gain.value, 200);
  const az = row(b, 'cumulative:amazon');
  if (az) { assert.equal(az.latest, null); assert.equal(az.gain.value, null); }
});

test('U5b r2: the combined gain carries its from and to dates', () => {
  const tot = row(brief(), 'streams_total');
  assert.equal(tot.gain.fromDate, '2026-10-03');
  assert.equal(tot.gain.toDate, '2026-10-12');
  assert.equal(tot.gain.datesText, 'Oct 3 → Oct 12');
});

test('U5b r2: with no gain anywhere the total and release rows give the reason in vsText and fall back to lifetime', () => {
  const db = mini('g1', 'Fresh', '2026-10-01', [['spotify', '2026-10-12', 500]]);
  const b = B.loadWeeklyBrief(db, { accountId: 'g1', now: NOW });
  const tot = row(b, 'streams_total');
  assert.equal(tot.latest, 500);
  assert.equal(tot.gain.value, null);
  assert.equal(tot.vsText, 'No service has an earlier reading to compare yet');
  const rel = row(b, 'release:r');
  assert.equal(rel.latestKind, 'lifetime');
  assert.equal(rel.latest, 500);
  assert.equal(rel.vsText, 'No service has an earlier reading to compare yet');
  assert.match(rel.label, /streams so far/);
  assert.equal(rel.passport.value.n, 500);
});

test('U5b r2: a new release with readings only on Apple Music still gets its row', () => {
  const db = mini('a1', 'Apple Only', '2026-09-30', [['applemusic', '2026-10-05', 100], ['applemusic', '2026-10-12', 180]]);
  const b = B.loadWeeklyBrief(db, { accountId: 'a1', now: NOW });
  const rel = row(b, 'release:r');
  if (!rel) throw new Error('no release row: ' + b.ledger.map((x) => x.key).join(','));
  assert.equal(rel.latest, 80);
  assert.equal(rel.latestKind, 'gain');
  assert.deepEqual(rel.breakdown.map((x) => x.platform), ['applemusic']);
});

test('U5b r2: the steady item and the card for a service use the service window the ledger prints', () => {
  const b = brief();
  const sp = row(b, 'cumulative:spotify');
  const steady = [...(b.steady.items || []), ...(b.cards || [])].filter((i) => (i.key || i.id) === 'streams:spotify');
  for (const it of steady) {
    const cmp = it.passport && it.passport.compare;
    if (!cmp) continue;
    assert.equal(cmp.delta, sp.gain.value);
    assert.equal(cmp.from.date, sp.gain.fromDate);
    assert.equal(cmp.to.date, sp.gain.toDate);
  }
});
