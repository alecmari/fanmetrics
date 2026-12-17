// 2026-09-25 optimize-16 w1b — unit 1.8, the passport components.
//
// DESIGN-1.6 §4.1 (passport contract), §4.7 (components), §4.8 (tokens), §1.1.
// Every figure asserted here comes from the CLONE database (read-only), copied
// below verbatim as [date, scraped_at, value, followers_source, window_label]:
//   daily_snapshots, account a622d8bb… (Elias Thorne) platform_key instagram /
//   facebook / youtube; account 5e92973e… (Delia Marsh) platform_key spotify
//   (monthly_listeners, followers); posts (Elias, instagram, published ≥ Jun 1);
//   raw_scrape_results (Elias instagram, Sep 21: two reads). Nothing is typed by
//   hand: the expected sentences are what the ONE usual/Rule W produce.
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const R = path.join(__dirname, '..', 'renderer', 'social');
const imp = (rel) => import(pathToFileURL(path.join(R, rel)).href);
const NOW = '2026-09-25T17:00:00Z';

const pts = (rows) => rows.map(([date, at, value, source, window]) => ({ date, at, value, source, window }));
const last = (a) => a[a.length - 1];

const IG = pts([
  ["2026-05-18", "2026-05-25T20:14:07.787772+00:00", 27700, "unknown", null],
  ["2026-05-25", "2026-05-25T17:46:43.542Z", 27724, null, null],
  ["2026-05-28", "2026-05-29T02:36:21.066Z", 27717, null, null],
  ["2026-05-29", "2026-05-29T15:29:35.814Z", 27712, null, null],
  ["2026-05-31", "2026-06-01T03:57:27.384Z", 27701, null, null],
  ["2026-06-01", "2026-06-02T01:57:49.881Z", 27689, null, null],
  ["2026-06-02", "2026-06-02T16:37:56.527Z", 27677, null, null],
  ["2026-06-03", "2026-06-03T20:29:04.313Z", 27677, null, null],
  ["2026-06-07", "2026-06-08T04:48:49.635Z", 27667, null, null],
  ["2026-06-08", "2026-06-08T22:43:50.483Z", 27664, null, null],
  ["2026-06-09", "2026-06-09T16:04:41.756Z", 27654, null, null],
  ["2026-06-10", "2026-06-10T22:04:44.054Z", 27647, null, null],
  ["2026-06-11", "2026-06-12T04:17:27.017Z", 27655, null, null],
  ["2026-06-12", "2026-06-12T15:52:52.077Z", 27653, null, null],
  ["2026-06-15", "2026-06-15T15:35:51.073Z", 27641, null, null],
  ["2026-06-16", "2026-06-16T15:38:45.559Z", 27642, null, null],
  ["2026-06-17", "2026-06-17T14:35:21.144Z", 27637, null, null],
  ["2026-06-18", "2026-06-18T15:07:54.448Z", 27628, null, null],
  ["2026-06-19", "2026-06-19T16:03:48.287Z", 27614, null, null],
  ["2026-06-21", "2026-06-21T15:29:36.288Z", 27597, null, null],
  ["2026-06-22", "2026-06-22T14:41:30.624Z", 27591, null, null],
  ["2026-06-23", "2026-06-23T15:03:42.166Z", 27586, null, null],
  ["2026-06-24", "2026-06-24T15:21:01.097Z", 27579, null, null],
  ["2026-06-26", "2026-06-26T14:21:32.466Z", 27587, null, null],
  ["2026-06-29", "2026-06-29T16:42:49.709Z", 27562, null, null],
  ["2026-06-30", "2026-06-30T21:36:01.447Z", 27548, null, null],
  ["2026-07-01", "2026-07-01T15:02:34.234Z", 27546, null, null],
  ["2026-07-02", "2026-07-02T17:46:43.659Z", 27544, null, null],
  ["2026-07-05", "2026-07-05T23:48:47.164Z", 27522, null, null],
  ["2026-07-06", "2026-07-06T15:12:27.477Z", 27519, null, null],
  ["2026-07-08", "2026-07-08T23:24:06.704Z", 27497, null, null],
  ["2026-07-09", "2026-07-09T17:05:42.591Z", 27497, null, null],
  ["2026-07-10", "2026-07-10T19:00:34.600Z", 27501, null, null],
  ["2026-07-12", "2026-07-12T17:59:39.240Z", 27502, null, null],
  ["2026-07-13", "2026-07-13T16:00:04.100Z", 27520, null, null],
  ["2026-07-14", "2026-07-15T02:16:16.245Z", 27568, null, null],
  ["2026-07-16", "2026-07-16T15:24:18.650Z", 27645, null, null],
  ["2026-07-20", "2026-07-20T16:43:20.534Z", 27764, null, null],
  ["2026-07-22", "2026-07-22T16:06:39.397Z", 27789, null, null],
  ["2026-07-27", "2026-07-27T15:57:35.867Z", 27831, null, null],
  ["2026-07-28", "2026-07-28T19:27:12.235Z", 27841, null, null],
  ["2026-07-30", "2026-07-30T15:56:41.244Z", 27848, null, null],
  ["2026-08-03", "2026-08-03T17:08:33.672Z", 27852, null, null],
  ["2026-08-05", "2026-08-05T14:43:06.817Z", 27875, null, null],
  ["2026-08-06", "2026-08-06T16:43:58.065Z", 27871, null, null],
  ["2026-08-10", "2026-08-10T15:57:42.156Z", 27885, null, null],
  ["2026-08-11", "2026-08-11T18:37:57.535Z", 27876, "exact", null],
  ["2026-08-13", "2026-08-13T16:28:32.195Z", 27900, "exact", null],
  ["2026-08-14", "2026-08-14T21:54:43.885Z", 27939, "exact", null],
  ["2026-08-18", "2026-08-18T17:03:39.090Z", 27944, null, null],
  ["2026-08-24", "2026-08-24T21:07:46.745Z", 27957, "exact", null],
  ["2026-08-25", "2026-08-25T18:16:54.418Z", 27958, "exact", null],
  ["2026-08-31", "2026-08-31T19:07:00.926Z", 27950, "exact", null],
  ["2026-09-08", "2026-09-08T15:36:05.024Z", 27952, "exact", null],
  ["2026-09-14", "2026-09-14T19:04:06.326Z", 27951, "exact", null],
  ["2026-09-21", "2026-09-21T21:01:03.881Z", 36802, "exact", null],
]);
const FB = pts([
  ["2026-08-03", "2026-08-03T17:07:55.870Z", 13563, "og_likes", null],
  ["2026-08-05", "2026-08-05T14:42:32.757Z", 13564, "og_likes", null],
  ["2026-08-06", "2026-08-06T16:42:57.473Z", 13000, "rounded", null],
  ["2026-08-10", "2026-08-10T15:56:35.284Z", 13555, "og_likes", null],
  ["2026-08-11", "2026-08-11T18:36:52.048Z", 13553, "og_likes", null],
  ["2026-08-14", "2026-08-14T23:03:03.967Z", 13552, "og_likes", null],
  ["2026-08-18", "2026-08-18T17:02:31.565Z", 13547, "og_likes", null],
  ["2026-08-24", "2026-08-24T21:06:28.930Z", 13543, "og_likes", null],
  ["2026-08-25", "2026-08-25T18:15:45.609Z", 13540, "og_likes", null],
  ["2026-08-31", "2026-08-31T19:17:49.532Z", 13532, "og_likes", null],
  ["2026-09-08", "2026-09-08T15:34:46.615Z", 13521, "og_likes", null],
  ["2026-09-14", "2026-09-14T19:03:04.477Z", 13520, "og_likes", null],
  ["2026-09-21", "2026-09-21T18:06:07.911Z", 15845, "exact", null],
]);
const YT = pts([
  ["2026-05-18", "2026-05-25T20:14:07.787772+00:00", 6220, "unknown", null],
  ["2026-05-25", "2026-05-25T17:45:38.588Z", 6220, null, null],
  ["2026-05-28", "2026-05-29T02:34:32.642Z", 6220, null, null],
  ["2026-05-29", "2026-05-29T15:28:27.622Z", 6220, null, null],
  ["2026-05-31", "2026-06-01T03:57:18.032Z", 6230, null, null],
  ["2026-06-01", "2026-06-02T01:57:39.255Z", 6230, null, null],
  ["2026-06-02", "2026-06-02T16:36:44.226Z", 6230, null, null],
  ["2026-06-03", "2026-06-03T20:27:49.225Z", 6230, null, null],
  ["2026-06-07", "2026-06-08T04:47:32.855Z", 6230, null, null],
  ["2026-06-08", "2026-06-08T22:42:33.995Z", 6230, null, null],
  ["2026-06-09", "2026-06-09T16:03:10.253Z", 6230, null, null],
  ["2026-06-10", "2026-06-10T22:02:25.829Z", 6230, null, null],
  ["2026-06-11", "2026-06-12T04:15:57.736Z", 6240, null, null],
  ["2026-06-12", "2026-06-12T15:51:46.435Z", 6240, null, null],
  ["2026-06-15", "2026-06-15T15:34:24.828Z", 6240, null, null],
  ["2026-06-16", "2026-06-16T15:37:12.153Z", 6240, null, null],
  ["2026-06-17", "2026-06-17T14:33:48.452Z", 6240, null, null],
  ["2026-06-18", "2026-06-18T15:06:10.402Z", 6240, null, null],
  ["2026-06-19", "2026-06-19T16:01:56.505Z", 6240, null, null],
  ["2026-06-21", "2026-06-21T15:28:06.146Z", 6240, null, null],
  ["2026-06-22", "2026-06-22T14:40:01.642Z", 6240, null, null],
  ["2026-06-23", "2026-06-23T15:02:13.240Z", 6240, null, null],
  ["2026-06-24", "2026-06-24T15:19:32.777Z", 6240, null, null],
  ["2026-06-26", "2026-06-26T14:19:51.373Z", 6240, null, null],
  ["2026-06-29", "2026-06-29T16:41:11.988Z", 6240, null, null],
  ["2026-06-30", "2026-06-30T21:34:30.194Z", 6240, null, null],
  ["2026-07-01", "2026-07-01T15:00:53.139Z", 6240, null, null],
  ["2026-07-02", "2026-07-02T17:45:04.911Z", 6240, null, null],
  ["2026-07-05", "2026-07-05T23:46:32.450Z", 6240, null, null],
  ["2026-07-06", "2026-07-06T15:10:00.544Z", 6240, null, null],
  ["2026-07-08", "2026-07-08T23:21:38.659Z", 6240, null, null],
  ["2026-07-09", "2026-07-09T14:43:02.594Z", 6240, null, null],
  ["2026-07-10", "2026-07-10T18:58:11.245Z", 6250, null, null],
  ["2026-07-12", "2026-07-12T17:57:20.770Z", 6250, null, null],
  ["2026-07-13", "2026-07-13T15:52:09.191Z", 6250, null, null],
  ["2026-07-14", "2026-07-15T02:12:54.851Z", 6250, null, null],
  ["2026-07-16", "2026-07-16T15:22:41.256Z", 6260, null, null],
  ["2026-07-20", "2026-07-20T16:41:43.536Z", 6260, null, null],
  ["2026-07-22", "2026-07-22T16:05:14.836Z", 6260, null, null],
  ["2026-07-27", "2026-07-27T15:56:05.877Z", 6260, null, null],
  ["2026-07-28", "2026-07-28T19:25:46.291Z", 6260, null, null],
  ["2026-07-30", "2026-07-30T15:55:09.120Z", 6260, null, null],
  ["2026-08-03", "2026-08-03T17:07:33.889Z", 6260, null, null],
  ["2026-08-05", "2026-08-05T14:42:10.973Z", 6260, null, null],
  ["2026-08-06", "2026-08-06T16:42:33.369Z", 6260, null, null],
  ["2026-08-10", "2026-08-10T15:56:15.205Z", 6270, null, null],
  ["2026-08-11", "2026-08-11T18:36:27.337Z", 6270, null, null],
  ["2026-08-13", "2026-08-13T16:24:50.139Z", 6270, null, null],
  ["2026-08-14", "2026-08-14T21:53:13.607Z", 6270, null, null],
  ["2026-08-18", "2026-08-18T17:02:11.069Z", 6270, null, null],
  ["2026-08-25", "2026-08-25T18:15:20.843Z", 6270, null, null],
  ["2026-09-08", "2026-09-08T15:34:25.632Z", 6260, null, null],
  ["2026-09-14", "2026-09-14T19:02:33.152Z", 6260, null, null],
  ["2026-09-21", "2026-09-21T18:05:45.786Z", 6720, null, null],
]);
const KML = pts([
  ["2026-08-30", "2026-08-31T20:13:58.552Z", 12504, null, "last_28_days"],
  ["2026-09-07", "2026-09-08T16:26:44.553Z", 12930, null, "last_28_days"],
  ["2026-09-12", "2026-09-14T19:18:50.106Z", 12991, null, "last_28_days"],
  ["2026-09-13", "2026-09-14T20:28:40.577Z", 12947, null, "last_28_days"],
  ["2026-09-20", "2026-09-21T18:26:43.050Z", 12814, null, "last_28_days"],
]);
const KF = pts([
  ["2026-08-30", "2026-08-31T20:13:58.552Z", 4699, null, "last_28_days"],
  ["2026-09-07", "2026-09-08T16:26:44.553Z", 4703, null, "last_28_days"],
  ["2026-09-12", "2026-09-14T19:18:50.106Z", 4706, null, "last_28_days"],
  ["2026-09-13", "2026-09-14T20:28:40.577Z", 4708, null, "last_28_days"],
  ["2026-09-20", "2026-09-21T18:26:43.050Z", 4716, null, "last_28_days"],
]);
const IG_POSTS = [
  [1413, "2026-06-04T00:37:25.000Z", "reel"],
  [1483, "2026-06-24T03:08:17.000Z", "image"],
  [1528, "2026-07-10T22:47:30.000Z", "image"],
  [1549, "2026-07-29T21:50:44.000Z", "reel"],
  [1554, "2026-08-04T16:28:21.000Z", "reel"],
  [1574, "2026-08-05T21:16:29.000Z", "image"],
  [1582, "2026-08-10T19:36:58.000Z", "image"],
  [1581, "2026-08-13T01:06:49.000Z", "reel"],
  [1603, "2026-08-28T02:14:09.000Z", "reel"],
  [1602, "2026-08-31T18:08:36.000Z", "image"],
  [1654, "2026-09-04T19:30:44.000Z", "reel"],
  [1621, "2026-09-05T22:07:21.000Z", "reel"],
  [1638, "2026-09-08T18:17:28.000Z", "image"],
  [1637, "2026-09-09T15:04:32.000Z", "reel"],
  [1653, "2026-09-10T15:48:47.000Z", "reel"],
  [1652, "2026-09-14T02:36:33.000Z", "reel"],
  [1651, "2026-09-15T18:06:30.000Z", "reel"],
  [1650, "2026-09-17T15:59:15.000Z", "image"],
].map(([id, published_at, type]) => ({ id, published_at, type }));
const IG_READS = [{ n: 36713, at: '2026-09-21T18:07:26.459Z' }, { n: 36802, at: '2026-09-21T21:01:03.878Z' }];

async function passports() {
  const P = await imp('adapters/_shared/passport.js');
  const base = { persona: 'Elias Thorne III', artist: 'Elias Thorne', now: NOW, expectedDays: 7, lane: 'team' };
  const mk = (platform, series, extra = {}) => {
    const l = last(series);
    return P.buildPassport({
      ...base, field: 'followers', platform, platformKey: platform, handle: '@eliasthornemusic',
      value: l.value, source: l.source, dataDate: l.date, capturedAt: l.at, points: series, ...extra,
    });
  };
  const ig = mk('instagram', IG, { method: 'browser', reads: IG_READS, refresh: { path: ['Connections', 'Instagram', '@eliasthornemusic', 'Collect now'] } });
  const fb = mk('facebook', FB, { method: 'browser' });
  const yt = mk('youtube', YT, { rounding: 'sig3' });
  const kit = (field, s) => {
    const l = last(s);
    return P.buildPassport({
      field, platform: 'spotify', handle: 'Delia Marsh', artist: 'Delia Marsh', value: l.value,
      windowLabel: field === 'monthly_listeners' ? l.window : null, dataDate: l.date, capturedAt: l.at,
      now: NOW, expectedDays: 7, lane: 'team', method: 'for_artists', points: s, compareOpts: { baseDate: '2026-08-30' },
    });
  };
  return { P, ig, fb, yt, kML: kit('monthly_listeners', KML), kF: kit('followers', KF) };
}

// ── the passport (adapter) ─────────────────────────────────────────────────

test('Instagram: +8,851 Sep 14 → Sep 21, unusual, against the one usual (+18, −7 to +68)', async () => {
  const { P, ig } = await passports();
  assert.equal(ig.metric.kind, 'followers');
  assert.equal(ig.value.n, 36802);
  assert.equal(ig.period.kind, 'point');
  assert.equal(ig.asOf.basis, 'moment');
  assert.equal(ig.asOf.grade, 'fresh');
  assert.equal(ig.exact.mark, null);
  assert.equal(ig.exact.precisionRecorded, true);
  assert.deepEqual([ig.compare.from, ig.compare.to], [{ n: 27951, date: '2026-09-14' }, { n: 36802, date: '2026-09-21' }]);
  assert.equal(ig.compare.delta, 8851);
  assert.equal(ig.compare.unusual, true);
  assert.equal(ig.compare.usualText, 'A usual week is about +18 (the last 8 weeks ran −7 to +68)');
  assert.equal(P.isMaterial(ig), true);
  assert.equal(P.sentencePassport(ig),
    '36,802 Instagram followers, @eliasthornemusic, exact, as of September 21. Up 8,851, 31.7 percent, since September 14. Unusual.');
  // 2026-09-25 optimize-16 w1bi: §4.7 lede is ONE sentence; the change moved to the Compared with row.
  assert.equal(P.aboutLede(ig, { now: NOW }),
    'Instagram showed 36,802 followers when the app read it on Sep 21 at 4:01 PM.');
  assert.equal(P.compareSentence(ig, { now: NOW }), '8,851 more than the reading on Sep 14.');
});

test('Facebook: the page likes → followers switch is "not comparable", never growth', async () => {
  const { P, fb } = await passports();
  assert.equal(fb.metric.kind, 'followers');
  assert.equal(P.compareKind(fb), 'not_comparable');
  assert.equal(fb.compare.delta, null);
  assert.equal(fb.compare.switchDate, '2026-09-21');
  assert.equal(fb.compare.otherBase.n, 13520);
  assert.equal(fb.compare.otherBase.noun, 'page likes');
  assert.equal(P.changeParts(fb).words, 'Not comparable: measure changed Sep 21');
  assert.equal(P.metricKindFor({ field: 'followers', platform: 'facebook', source: 'og_likes' }), 'page_likes');
});

test('YouTube: ≈ 6,720 subscribers, rounded to the nearest 10; the change carries ≈', async () => {
  const { P, yt } = await passports();
  assert.equal(yt.metric.kind, 'subscribers');
  assert.equal(yt.exact.mark, 'rounded');
  assert.equal(yt.exact.step, 10);
  const ch = P.changeParts(yt);
  assert.equal(ch.value, '≈ +460');
  assert.equal(ch.pct, '≈ +7%');
  assert.match(P.sentencePassport(yt), /^about 6,720 YouTube subscribers, @eliasthornemusic, YouTube rounded it/);
});

test('Delia: listeners 12,504 → 12,814 and followers +17 on ONE named basis; listeners never tinted', async () => {
  const { P, kML, kF } = await passports();
  assert.equal(kML.metric.kind, 'monthly_listeners_28d');
  assert.deepEqual([kML.period.kind, kML.period.label, kML.period.from, kML.period.to], ['window', 'Last 28 days', '2026-08-24', '2026-09-20']);
  assert.equal(kML.asOf.basis, 'through');
  assert.deepEqual([kML.compare.from.n, kML.compare.to.n, kML.compare.delta], [12504, 12814, 310]);
  assert.deepEqual([kF.compare.from.n, kF.compare.to.n, kF.compare.delta], [4699, 4716, 17]);
  assert.equal(kML.compare.from.date, kF.compare.from.date, 'two faces of one screen share a basis');
  assert.equal(P.isMaterial(kML), false, 'a rolling gauge is never tinted');
  assert.equal(kF.period.kind, 'point');
});

test('period: built only from the STORED window label; none stored → recorded:false', async () => {
  const P = await imp('adapters/_shared/passport.js');
  assert.equal(P.windowDays('last_28_days'), 28);
  assert.equal(P.windowDays('l365'), 365);
  assert.equal(P.windowDays('last_7_days'), 7);
  assert.equal(P.windowDays(null), null);
  assert.equal(P.windowDays('all_time'), null);
  const p = P.periodFor('monthly_listeners_28d', { windowLabel: null, to: '2026-09-20' });
  assert.deepEqual([p.kind, p.recorded, p.label], ['window', false, null]);
  assert.equal(P.periodFor('followers', { windowLabel: 'last_28_days' }).kind, 'point');
});

test('freshness grades: fresh within the interval, getting old to twice it, stale beyond, stopped neutral, none claimed without a cadence', async () => {
  const P = await imp('adapters/_shared/passport.js');
  const g = (d, exp) => P.gradeFor({ dataDate: d, now: NOW, expectedDays: exp });
  assert.equal(g('2026-09-21', 7), 'fresh');
  assert.equal(g('2026-09-15', 7), 'aging');
  assert.equal(g('2026-08-04', 7), 'stale');
  assert.equal(g('2026-09-21', null), null);
  assert.equal(P.gradeFor({ stopped: true }), 'stopped');
});

test('collector lane follows the schedule, not the reader method', async () => {
  const P = await imp('adapters/_shared/passport.js');
  assert.equal(P.collectorFor({ method: 'browser' }).lane, 'team');
  assert.equal(P.collectorFor({ method: 'api' }).lane, 'auto');
  assert.equal(P.collectorFor({ method: 'api', scheduled: false }).lane, 'team');
  assert.equal(P.collectorFor({ method: 'browser', scheduled: true }).lane, 'auto');
  assert.equal(P.collectorFor({ method: 'csv' }).lane, 'import');
  assert.equal(P.collectorFor({}).lane, null);
});

test('block head one-line rule: shared fields print once (≤ 3); a not-comparable passport never blocks the head', async () => {
  const { P, ig, fb, yt } = await passports();
  const b = P.blockShared([ig, fb, yt], { now: NOW, scopeText: 'Elias Thorne III accounts' });
  assert.equal(b.shared.compare, 'Sep 14 → Sep 21 · 7 days');
  assert.equal(b.shared.asOf, 'as of Sep 21 · 4 days ago');
  assert.ok(b.fields.length <= 3);
  assert.deepEqual(b.exceptions, [[], [], []]);
  const { kML, kF } = await passports();
  const k = P.blockShared([kML, kF], { now: NOW });
  assert.deepEqual(k.exceptions, [['asOf'], ['asOf']], '"through" and "as of" differ, so each row prints its own');
  assert.ok(k.notes.includes('Precision not recorded'));
});

// ── the components ──────────────────────────────────────────────────────────

test('tile: label, value and one provenance line; the number is a passport button', async () => {
  const { ig } = await passports();
  const C = await imp('components/passport.js');
  const html = C.passportTile(ig, { now: NOW });
  assert.match(html, /<button type="button" class="pp-num pp-num--tile n" data-action="passport:open" data-pp="/);
  assert.match(html, /aria-label="36,802 Instagram followers, @eliasthornemusic, exact, as of September 21\./);
  assert.match(html, /Captured by the team/);
  assert.match(html, /class="pp-flag">Unusual</);
  assert.equal((html.match(/class="pp-prov"/g) || []).length, 1, 'one provenance line');
  assert.doesNotMatch(html, /pp-pill/, 'no period pill on a point-in-time count');
});

test('marks are SVG, never typed glyphs: no ▲ ▼ ◐ ◇ ⚑ in markup text', async () => {
  const { ig, yt, kML } = await passports();
  const C = await imp('components/passport.js');
  const J = await imp('components/jump-card.js');
  const P = await imp('adapters/_shared/passport.js');
  const jm = P.jumpModel({ passport: ig, points: IG, posts: IG_POSTS });
  const html = [C.passportTile(ig), C.passportTile(yt), C.passportTile(kML), C.passportMicro(yt), J.renderJumpCard(jm)]
    .join('').replace(/(aria-label|data-pp)="[^"]*"/g, '');
  assert.doesNotMatch(html, /[▲▼◐◇◌⚑✎]/);
  // "≈" appears only inside a change value (text), never as the value's own mark
  assert.match(C.passportNumber(yt), /<svg class="pp-xm pp-xm--rounded pp-xm--pre"/);
});

test('deltaChip: colour only when unusual; "=" for no change; words for not comparable', async () => {
  const { fb, kML, kF } = await passports();
  const C = await imp('components/passport.js');
  assert.match(C.deltaChip(kML), /pp-d--up"/);
  assert.doesNotMatch(C.deltaChip(kML), /pp-d--material|pp-flag/, 'rolling: never tinted, never flagged');
  assert.doesNotMatch(C.deltaChip(kF), /pp-d--material/);
  assert.match(C.deltaChip(fb), /Not comparable: measure changed Sep 21/);
  const same = { metric: { kind: 'followers' }, compare: { sameSource: true, reason: null, delta: 0, from: { n: 10, date: '2026-09-14' }, to: { n: 10, date: '2026-09-21' } } };
  assert.match(C.deltaChip(same), /<span class="pp-d__eq" aria-hidden="true">=<\/span><span class="pp-d__w">No change</);
});

test('period pill: only for windowed metrics; "Window not recorded" is dashed', async () => {
  const C = await imp('components/passport.js');
  assert.equal(C.periodPill({ kind: 'point' }), '');
  assert.equal(C.periodPill(null), '');
  assert.equal(C.periodPill({ kind: 'window', recorded: true, label: 'Last 28 days' }), '<span class="pp-pill">Last 28 days</span>');
  assert.match(C.periodPill({ kind: 'window', recorded: false }), /pp-pill--unrecorded">Window not recorded</);
});

test('as-of stamp: fresh has no mark; stale has the ring and the word; stopped is neutral', async () => {
  const C = await imp('components/passport.js');
  const P = await imp('adapters/_shared/passport.js');
  const at = (d, extra = {}) => P.buildPassport({ kind: 'followers', value: 1, dataDate: d, now: NOW, expectedDays: 7, ...extra });
  const fresh = C.asOfStamp(at('2026-09-21'), { now: NOW });
  assert.doesNotMatch(fresh, /pp-fd/);
  assert.match(C.asOfStamp(at('2026-09-15'), { now: NOW }), /pp-fd--aging[\s\S]*Getting old/);
  assert.match(C.asOfStamp(at('2026-08-04'), { now: NOW }), /<svg class="pp-fd pp-fd--stale"[\s\S]*Stale/);
  const stopped = C.asOfStamp(at('2026-05-25', { stopped: true, stoppedDate: '2026-05-25' }), { now: NOW });
  assert.match(stopped, /pp-asof--stopped">Stopped May 25</);
  assert.doesNotMatch(stopped, /--bad|pp-fd/);
});

test('every interpolation is escaped', async () => {
  const C = await imp('components/passport.js');
  const P = await imp('adapters/_shared/passport.js');
  const p = P.buildPassport({ kind: 'followers', platform: 'instagram', handle: '<img src=x onerror=1>', value: 5, dataDate: '2026-09-21' });
  const html = C.passportTile(p) + C.scopeChip({ text: '"><script>' }) + C.sectionHead({ title: '<b>', shared: ['<i>'] });
  assert.doesNotMatch(html, /<img src=x|<script>|<b>|<i>/);
  assert.equal(C.legendItem(p, { swatch: 'red;background:url(x)' }).includes('style='), false, 'only a token name is accepted');
});

test('About card: DB-verified copy, the two reads line, no × button, no "reads agree"', async () => {
  const { ig } = await passports();
  const A = await imp('components/about-card.js');
  const html = A.renderAboutCard(ig, { now: NOW, writer: true });
  assert.match(html, /role="dialog"/);
  assert.match(html, /Two reads that day: 36,713 at 1:07 PM and 36,802 at 4:01 PM\. The later one is kept\./);
  assert.match(html, /Sep 21, 4:01 PM CT/);
  assert.match(html, /A usual week is about \+18 \(the last 8 weeks ran −7 to \+68\)/);
  assert.match(html, /Connections › Instagram › @eliasthornemusic › Collect now/);
  assert.doesNotMatch(html, /agree/i);
  assert.doesNotMatch(html, /passport:close|×/, 'no × in the popover form');
  assert.match(A.renderAboutCard(ig, { now: NOW, sheet: true }), /data-action="passport:close">Close</, 'the bottom sheet has a Close button');
  assert.match(A.renderAboutCard(ig, { now: NOW, writer: false }), /Your team refreshes this\./);
  assert.match(A.renderAboutCard(ig, { now: NOW, state: 'loading' }), /Reading run record…/);
  assert.match(A.renderAboutCard(ig, { now: NOW, state: 'error' }), /couldn’t read the run record[\s\S]*data-action="passport:retry">Retry</);
  const noReads = { ...ig, exact: { ...ig.exact, reads: [] } };
  assert.doesNotMatch(A.renderAboutCard(noReads, { now: NOW }), /reads that day/);
  assert.doesNotMatch(html, /Report a problem/, 'the report item appears only when wired');
  assert.match(A.renderAboutCard(ig, { now: NOW, canReport: true }), /Report a problem…[\s\S]*doesn’t change the data/);
});

test('jump card: the one jump sentence, posts between the readings, timing only', async () => {
  const { ig, kML } = await passports();
  const P = await imp('adapters/_shared/passport.js');
  const J = await imp('components/jump-card.js');
  const jm = P.jumpModel({ passport: ig, points: IG, posts: IG_POSTS });
  assert.equal(jm.headline, 'Unusual jump: +8,851 in the week to Sep 21 (a usual week is about +18)');
  assert.equal(jm.shareText, '96% of the change over the last 90 days came between these two readings.');
  assert.deepEqual(jm.posts.map((x) => [x.date, x.typeWord]), [['2026-09-15', 'reel'], ['2026-09-17', 'photo']]);
  const html = J.renderJumpCard(jm, { now: NOW, notes: true });
  assert.match(html, /Posted between the Sep 14 and Sep 21 readings \(timing only, ±7 days\)/);
  assert.match(html, /Open these posts in Content/);
  assert.match(html, /On this Mac · not shared with your team/);
  assert.doesNotMatch(html, /\b(drove|caused|because|thanks to|boosted|led to)\b/i);
  assert.equal(P.jumpModel({ passport: kML, points: KML }), null, 'a rolling gauge never jumps');
  assert.equal(J.renderJumpCard(null), '');
});

// ── tokens (01-tokens.css, sole writer) ─────────────────────────────────────

test('G-NUM: --font-num is Hanken via --font-sans; passport tokens declared; .n uses them', () => {
  const tokens = fs.readFileSync(path.join(R, 'styles', '01-tokens.css'), 'utf8');
  const css = fs.readFileSync(path.join(R, 'styles', '05-passport.css'), 'utf8');
  assert.match(tokens, /--font-num:\s*var\(--font-sans\);/);
  assert.match(tokens, /--num-feat:\s*"tnum" 1, "lnum" 1;/);
  for (const t of ['--pp-hero', '--pp-hero-w', '--pp-row', '--pp-meta', '--pp-col', '--fresh-aging', '--fresh-stale',
    '--gap-hatch', '--gap-fill', '--gutter', '--measure-reading', '--r-card', '--r-row', '--r-cell', '--cov-cell', '--cov-gap', '--cov-measured']) {
    assert.match(tokens, new RegExp(t + '\\s*:'), t);
  }
  assert.match(css, /:where\(\.n\)\s*\{[^}]*font-family:\s*var\(--font-num\)[^}]*tabular-nums lining-nums[^}]*var\(--num-feat\)/);
  assert.match(css, /:where\(\.ident\)\s*\{[^}]*var\(--font-mono\)/);
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /backdrop-filter/, 'content is opaque: no glass in the passport');
  assert.doesNotMatch(css.replace(/\/\*[\s\S]*?\*\//g, ''), /#[0-9a-f]{3,8}\b/i, 'tokens, never hex');
});
