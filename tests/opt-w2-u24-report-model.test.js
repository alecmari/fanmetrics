'use strict';

// tests/opt-w2-u24-report-model.test.js — the Catalog report's numbers
// (screens/music/catalog/report-model.js; DESIGN-1.6 §5.4, §4.3 Rule W, §4.4
// usual). optimize-16 w2a1, unit u24-catalog, 2026-09-25.
//
// Part 1 pins the rules on small synthetic series. Part 2 recomputes the
// whole-catalog Spotify 7-day figure and its prior on the cloned owner DB
// (read-only, sqlite3 -readonly) and skips when the clone is not on this Mac.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { execFileSync } = require('node:child_process');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const load = () => import(url('screens/music/catalog/report-model.js'));

// One Spotify reading per (release, day).
const r = (releaseId, at, streams, own7d) => ({ releaseId, at, streams, own7d });

const dayNum = (d) => Date.UTC(+d.slice(0, 4), +d.slice(5, 7) - 1, +d.slice(8, 10)) / 86400000;
function weekly(releaseId, days, start, perWeek, ownStart, { own = true } = {}) {
  // Between consecutive days the lifetime grows at perWeek[i] a week (so an
  // interval of 6 or 8 days still reads the same rate); own7d = its own figure.
  const out = [];
  let v = start;
  days.forEach((d, i) => {
    if (i > 0) v += Math.round((perWeek[i - 1] * (dayNum(d) - dayNum(days[i - 1]))) / 7);
    out.push(r(releaseId, d, v, own ? ownStart + i : null));
  });
  return out;
}

const DAYS = ['2026-07-19', '2026-07-26', '2026-08-02', '2026-08-09', '2026-08-16', '2026-08-23', '2026-08-30', '2026-09-06', '2026-09-12', '2026-09-20'];

test('Rule W: the prior is the newest capture day at least 6 days before the newest', async () => {
  const { ruleWBase } = await load();
  assert.equal(ruleWBase(['2026-09-12', '2026-09-17', '2026-09-20'], '2026-09-20'), '2026-09-12', 'Sep 17 is only 3 days before');
  assert.equal(ruleWBase(['2026-09-14', '2026-09-20'], '2026-09-20'), '2026-09-14', 'exactly 6 days qualifies');
  assert.equal(ruleWBase(['2026-09-18', '2026-09-20'], '2026-09-20'), null, 'nothing old enough → no prior');
});

test('this week and the prior are Spotify\'s own 7-day figures; absent is never zero', async () => {
  const { buildCatalogReport } = await load();
  const readings = [
    r('a', '2026-09-12', 1000, 635), r('a', '2026-09-20', 1900, 1238),
    r('b', '2026-09-12', 500, null), r('b', '2026-09-20', 600, 40),
    r('c', '2026-09-20', 90, null),
  ];
  const rep = buildCatalogReport({
    releases: [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }, { id: 'c', title: 'C' }, { id: 'd', title: 'D' }],
    readings, today: '2026-09-25',
  });
  assert.equal(rep.endDay, '2026-09-20');
  assert.equal(rep.baseDay, '2026-09-12');
  const by = Object.fromEntries(rep.rows.map((x) => [x.id, x]));
  assert.deepEqual([by.a.week.n, by.a.prior.n], [1238, 635]);
  assert.equal(by.b.week.n, 40);
  assert.equal(by.b.prior, null, 'no 7-day figure on the base day → no prior (never 0)');
  assert.equal(by.b.priorReason, 'no_earlier');
  assert.equal(by.c.week, null, 'a capture without Spotify\'s own figure is not a 0');
  assert.equal(by.c.weekReason, 'none_on_day');
  assert.equal(by.d.week, null);
  assert.equal(by.d.weekReason, 'not_on_spotify');
  assert.equal(by.d.allTime, null);
  // Ranked by the 7-day figure, then all time.
  assert.deepEqual(rep.rows.map((x) => x.id), ['a', 'b', 'c', 'd']);
});

test('albums add their tracks; a partial day is marked ◐ and the prior uses the SAME tracks', async () => {
  const { buildCatalogReport } = await load();
  const readings = [
    r('t1', '2026-09-13', 100, 10), r('t1', '2026-09-20', 120, 12),
    r('t2', '2026-09-13', 200, 20), r('t2', '2026-09-20', 230, 25),
    r('t3', '2026-09-13', 300, null), r('t3', '2026-09-20', 310, null),
  ];
  const album = { id: 'alb', title: 'Album', isGroup: true, members: [{ id: 't1' }, { id: 't2' }, { id: 't3' }] };
  const rep = buildCatalogReport({ releases: [album], readings, today: '2026-09-25' });
  const row = rep.rows[0];
  assert.equal(row.week.n, 37);
  assert.deepEqual(row.week.partial, { n: 2, of: 3 });
  assert.equal(row.prior.n, 30, 'the prior sums the same two tracks');
  assert.equal(row.allTime.n, 660, 'all time needs every track and is Spotify only');
});

test('the whole catalog: songs reporting that day; different songs on the base day → the like-for-like subset', async () => {
  const { buildCatalogReport } = await load();
  const readings = [
    r('a', '2026-09-13', 1, 100), r('a', '2026-09-20', 2, 110),
    r('b', '2026-09-13', 1, null), r('b', '2026-09-20', 2, 50),
  ];
  const rep = buildCatalogReport({ releases: [{ id: 'a' }, { id: 'b' }], readings, today: '2026-09-25' });
  assert.equal(rep.catalog.week.n, 160);
  assert.equal(rep.catalog.prior, null, 'b had no figure on the base day');
  assert.equal(rep.catalog.priorReason, 'not_same_songs');
  assert.deepEqual([rep.catalog.common.songs, rep.catalog.common.n, rep.catalog.common.prior], [1, 110, 100]);
});

test('heat intervals: per week between captures, short (<4 days) and gap (>10 days) columns flagged and never tinted', async () => {
  const { buildCatalogReport } = await load();
  const days = ['2026-08-01', '2026-08-04', '2026-08-17', '2026-08-23', '2026-08-30'];
  const readings = [r('a', days[0], 0, null), r('a', days[1], 300, null), r('a', days[2], 1600, null), r('a', days[3], 2200, null), r('a', days[4], 2900, null)];
  const rep = buildCatalogReport({ releases: [{ id: 'a' }], readings, today: '2026-09-25' });
  assert.deepEqual(rep.columns.map((c) => [c.days, c.short, c.gap]), [[3, true, false], [13, false, true], [6, false, false], [7, false, false]]);
  const iv = rep.rows[0].intervals;
  assert.equal(iv[0].perWeek, 700, '300 in 3 days → 700 a week');
  assert.equal(iv[1].perWeek, 700);
  assert.equal(iv[0].cls, 'hatched');
  assert.equal(iv[1].cls, 'hatched');
});

test('usual (§4.4) and the tint: only an interval the one judge() calls unusual is tinted', async () => {
  const { buildCatalogReport } = await load();
  // Nine steady weeks of ~100, then a week of 1,000.
  const per = [100, 104, 98, 101, 99, 103, 97, 100, 1000];
  const rep = buildCatalogReport({ releases: [{ id: 'a', title: 'A' }], readings: weekly('a', DAYS, 5000, per, 100), today: '2026-09-25' });
  const row = rep.rows[0];
  assert.ok(row.usual.ok, 'enough weekly hops for a usual');
  assert.ok(Math.abs(row.usual.median - 100) < 5, `usual ≈ 100, got ${row.usual.median}`);
  const last = row.intervals[row.intervals.length - 1];
  assert.equal(last.cls, 'above2', '10× a usual week is the second tint step');
  const tinted = row.intervals.filter((x) => /above|below/.test(x.cls || ''));
  assert.equal(tinted.length, 1, 'usual weeks stay neutral');
  // Needs attention names that single step.
  assert.equal(rep.moved.length, 1);
  assert.deepEqual([rep.moved[0].from, rep.moved[0].to, rep.moved[0].direction], ['2026-09-12', '2026-09-20', 'up']);
});

test('too little history: no usual, nothing tinted, nothing called moved', async () => {
  const { buildCatalogReport } = await load();
  const rep = buildCatalogReport({ releases: [{ id: 'a' }], readings: weekly('a', DAYS.slice(-3), 10, [5, 900], 1), today: '2026-09-25' });
  assert.equal(rep.rows[0].usual.ok, false);
  assert.ok(rep.rows[0].intervals.every((x) => x.cls === 'unjudged' || x.cls === 'hatched'));
  assert.equal(rep.moved.length, 0);
});

test('upcoming releases count down from today (the only use of today); a release date is a calendar day', async () => {
  const { buildCatalogReport, releaseDay } = await load();
  assert.equal(releaseDay('2026-11-13T00:00:00Z'), '2026-11-13', 'never shifted to Nov 12 by a zone');
  const rep = buildCatalogReport({
    releases: [{ id: 'up', title: 'Blue Fields', releaseDate: '2026-11-13T00:00:00Z' }, { id: 'a' }],
    readings: [r('a', '2026-09-20', 5, 1)], today: '2026-09-25',
  });
  assert.equal(rep.upcoming.length, 1);
  assert.equal(rep.upcoming[0].daysTo, 49);
  assert.equal(rep.rows.find((x) => x.id === 'up').weekReason, 'upcoming');
});

test('several captures in one day keep the latest non-null of each field', async () => {
  const { indexReadings } = await load();
  const idx = indexReadings([r('a', '2026-09-20T10:00:00Z', 100, 7), r('a', '2026-09-20T20:00:00Z', null, 9)]);
  assert.deepEqual([idx.get('a').get('2026-09-20').streams, idx.get('a').get('2026-09-20').own7d], [100, 9]);
});

test('compareRows: Streams gained, Total streams, Newest, A–Z — a missing figure sinks, never ranks as 0', async () => {
  const { compareRows } = await load();
  // numbers-17: week = the combined gain (each service over its own window); Spotify's week is not a key.
  const rows = [
    { id: 'x', title: 'Zed', streams: { gain: null, lifetime: 900 }, releaseDay: '2024-01-01' },
    { id: 'y', title: 'alpha', streams: { gain: 5, lifetime: 100 }, releaseDay: '2026-01-01' },
    { id: 'z', title: 'Beta', streams: { gain: 50, lifetime: null }, releaseDay: null },
    { id: 'w', title: 'Wavy', streams: null, releaseDay: '2023-01-01' },
  ];
  const ids = (s, p) => rows.slice().sort(compareRows(s, p)).map((x) => x.id);
  assert.deepEqual(ids('week'), ['z', 'y', 'x', 'w']);
  assert.deepEqual(ids('total'), ['x', 'y', 'z', 'w']);
  assert.deepEqual(ids('newest'), ['y', 'x', 'w', 'z']);
  assert.deepEqual(ids('az'), ['y', 'z', 'w', 'x']);
});

// ── Part 2: recomputed on the cloned owner DB (read-only) ────────────────────

const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = process.env.SA_CLONE_DB
  || CLONE_DB;
const HAVE_CLONE = fs.existsSync(CLONE);

// The same rows the proposed read model (loadSpotifyReadings) returns.
function cloneReadings(accountId) {
  const sql = `SELECT m.release_id AS releaseId, m.captured_at AS at, m.streams AS streams,
      COALESCE(json_extract(m.payload_json,'$.last7dStreams'), json_extract(m.payload_json,'$.signals.streamsByWindow."7d"')) AS own7d
    FROM release_metric_points m JOIN releases r ON r.id = m.release_id
    WHERE r.account_id = '${accountId}' AND m.platform_key = 'spotify' ORDER BY m.captured_at`;
  const out = execFileSync('sqlite3', ['-readonly', '-json', CLONE, sql], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  return out.trim() ? JSON.parse(out) : [];
}

test('clone: Elias Thorne — the whole catalog on Spotify is 4,637 in the 7 days to Sep 20, was 3,345 (Sep 12)', { skip: !HAVE_CLONE && 'clone DB not on this Mac' }, async () => {
  const { buildCatalogReport } = await load();
  const readings = cloneReadings('a622d8bb-ad69-45db-a80e-7bb7b7547ce7');
  const releases = Array.from(new Set(readings.map((x) => x.releaseId))).map((id) => ({ id }));
  const rep = buildCatalogReport({ releases, readings, today: '2026-09-25' });
  assert.equal(rep.endDay, '2026-09-20');
  assert.equal(rep.baseDay, '2026-09-12');
  assert.deepEqual([rep.catalog.week.n, rep.catalog.week.songs, rep.catalog.week.of], [4637, 10, 10]);
  assert.deepEqual([rep.catalog.prior.n, rep.catalog.prior.day], [3345, '2026-09-12']);
  const coolerThanMe = rep.rows.find((x) => x.id === 'a5d9e8ea-b200-4c31-bb1b-4686176d515c');
  assert.deepEqual([coolerThanMe.week.n, coolerThanMe.prior.n, coolerThanMe.allTime.n], [1238, 635, 69263]);
});

test('clone: Delia Marsh — 5,892 from 78 of 81 songs (◐); no like-for-like prior over all 78, the 77 common songs instead', { skip: !HAVE_CLONE && 'clone DB not on this Mac' }, async () => {
  const { buildCatalogReport } = await load();
  const readings = cloneReadings('5e92973e-6893-41d2-92bf-581659f7343e');
  const releases = Array.from(new Set(readings.map((x) => x.releaseId))).map((id) => ({ id }));
  const rep = buildCatalogReport({ releases, readings, today: '2026-09-25' });
  assert.equal(rep.endDay, '2026-09-20');
  assert.equal(rep.baseDay, '2026-09-13', 'Sep 13 is the newest capture at least 6 days before Sep 20');
  assert.deepEqual([rep.catalog.week.n, rep.catalog.week.songs, rep.catalog.week.of, rep.catalog.week.partial], [5892, 78, 81, true]);
  assert.equal(rep.catalog.prior, null);
  assert.deepEqual([rep.catalog.common.songs, rep.catalog.common.n, rep.catalog.common.prior], [77, 5889, 6054]);
});
