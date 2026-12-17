'use strict';

// tests/opt-w1a-u13-pure.test.js — optimize-16 wave 1a, unit 0.13 (collection
// read models), 2026-09-25.
//
// Pure-function pins for electron/v2/read-models/presentation/collection/**.
// Every fixture row below is copied from the owner's clone
// (scratchpad/profile/fanmetrics.sqlite, read-only):
//   - Elias Thorne · instagram_2 (MrSynthman) runs Jul 16 → Aug 24, 2026, with
//     their real ids, times, error codes and acknowledged_at;
//   - Delia Marsh · facebook partial-read warnings ("Collected 18 of 20
//     requested posts") and meta.items per run;
//   - Apple stream_imports.incompleteSteps for both artists;
//   - TikTok's Aug 6 "Profile reports 269 posts but none were extracted".

const test = require('node:test');
const assert = require('node:assert/strict');

const cs = require('../electron/v2/read-models/presentation/collection/collector-status.js');
const ledger = require('../electron/v2/read-models/presentation/collection/run-ledger.js');
const queue = require('../electron/v2/read-models/presentation/collection/capture-queue.js');
const map = require('../electron/v2/read-models/presentation/collection/coverage-map.js');
const sched = require('../electron/v2/read-models/presentation/collection/schedule-truth.js');

const ACK = '2026-08-18T17:45:43.513Z';
const run = (id, started, finished, status, code = null, items = null, ack = null, type = 'dashboard') => ({
  id, platform_key: 'instagram_2', run_type: type, status, started_at: started, finished_at: finished,
  duration_ms: null, error_code: code, error_message: null, acknowledged_at: ack,
  meta_json: JSON.stringify(items === null ? {} : { items }),
});

// Elias Thorne · instagram_2, real rows (clone, scrape_runs, run_type != comments).
const IG2 = [
  run('run_bf6f08d3', '2026-07-16T15:24:40.299Z', '2026-07-16T15:27:30.453Z', 'success', null, 20),
  run('run_67de7bb3', '2026-07-20T16:43:41.998Z', '2026-07-20T16:43:48.346Z', 'failed', 'E_UNKNOWN', null, ACK),
  run('run_d923fc26', '2026-07-20T16:47:52.283Z', '2026-07-20T16:47:59.293Z', 'failed', 'E_UNKNOWN', null, ACK),
  run('run_11df3631', '2026-07-22T16:07:01.203Z', '2026-07-22T16:07:07.797Z', 'failed', 'E_UNKNOWN', null, ACK),
  run('run_ce40c694', '2026-07-27T15:57:55.512Z', '2026-07-27T15:58:01.536Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_aed36739', '2026-07-27T16:00:55.776Z', '2026-07-27T16:01:01.939Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_1b1f9885', '2026-07-27T16:01:21.520Z', '2026-07-27T16:01:27.422Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_e13edbed', '2026-07-27T16:09:46.398Z', '2026-07-27T16:09:52.944Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_b51c4be7', '2026-07-27T16:10:04.899Z', '2026-07-27T16:10:10.427Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_026e2d0c', '2026-07-27T16:11:01.905Z', '2026-07-27T16:11:07.593Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_9694dfb5', '2026-07-28T19:27:33.788Z', '2026-07-28T19:27:41.241Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_138cd386', '2026-07-30T15:56:57.998Z', '2026-07-30T15:57:06.454Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_26c9be4f', '2026-08-03T17:08:49.968Z', '2026-08-03T17:08:57.599Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_a8b2fdd6', '2026-08-05T14:43:23.197Z', '2026-08-05T14:43:29.485Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_c089891b', '2026-08-06T16:44:20.158Z', '2026-08-06T16:44:43.519Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_aug13', '2026-08-13T16:28:50.114Z', '2026-08-13T16:31:55.544Z', 'success', null, 20),
  run('run_aug14', '2026-08-14T21:54:57.476Z', '2026-08-14T21:57:38.324Z', 'success', null, 20),
  run('run_f30e64a9', '2026-08-18T17:03:55.889Z', '2026-08-18T17:04:02.701Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_71a0db97', '2026-08-18T17:14:45.068Z', '2026-08-18T17:14:52.285Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_5bfcd0c9', '2026-08-18T17:20:27.165Z', '2026-08-18T17:20:34.101Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_d58838a9', '2026-08-18T17:21:31.832Z', '2026-08-18T17:21:38.553Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_9946b2d9', '2026-08-18T17:29:39.262Z', '2026-08-18T17:29:46.678Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_24ffa08b', '2026-08-18T17:30:14.969Z', '2026-08-18T17:30:21.953Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_03f55a28', '2026-08-18T17:36:55.349Z', '2026-08-18T17:37:02.328Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_9b9f0ec4', '2026-08-18T17:38:44.965Z', '2026-08-18T17:38:53.777Z', 'failed', 'INSTAGRAM_AUTH_REQUIRED', null, ACK),
  run('run_2c47ce63', '2026-08-18T17:43:00.382Z', '2026-08-18T17:45:43.519Z', 'success', null, 20),
  run('run_f6d56379', '2026-08-24T21:08:06.983Z', '2026-08-24T21:11:01.515Z', 'success', null, 20),
];

// ── dates and words ─────────────────────────────────────────────────────────

test('ctDay files an instant on its Central day; a bare day and a UTC midnight stay as stored', () => {
  // Spotify top tracks' last run: 2026-06-12T04:29Z is Jun 11 at 11:29 PM CT.
  assert.equal(cs.ctDay('2026-06-12T04:29:41.255Z'), '2026-06-11');
  assert.equal(cs.ctDay('2026-09-21T18:21:32.061Z'), '2026-09-21');
  assert.equal(cs.ctDay('2026-09-20'), '2026-09-20');
  assert.equal(cs.ctDay('2026-08-23T00:00:00Z'), '2026-08-23', 'a UTC-midnight bare day is not shifted to the previous Central evening');
  assert.equal(cs.ctDay(null), null);
  assert.equal(cs.ctDay(''), null);
  assert.equal(cs.ctDay(0), null, 'never an epoch date');
  assert.equal(cs.ctDay('2026-02-31'), null);
});

test('formats: fmtDay / fmtWindow / fmtWeekdayDay / fmtDayList follow the §4.2 date grammar', () => {
  assert.equal(cs.fmtDay('2026-08-04', '2026-09-25'), 'Aug 4');
  assert.equal(cs.fmtDay('2025-08-04', '2026-09-25'), 'Aug 4, 2025');
  assert.equal(cs.fmtWindow('2026-09-10', '2026-09-14', '2026-09-25'), 'Sep 10–14');
  assert.equal(cs.fmtWindow('2026-07-20', '2026-08-13', '2026-09-25'), 'Jul 20 – Aug 13');
  assert.equal(cs.fmtWeekdayDay('2026-10-19', '2026-09-25'), 'Mon Oct 19');
  assert.equal(cs.fmtDayList(['2026-09-21', '2026-09-22', '2026-09-23', '2026-09-24'], '2026-09-25'), 'Sep 21, 22, 23, 24');
  assert.equal(cs.fmtDayList(['2026-08-31', '2026-09-08', '2026-09-14'], '2026-09-25'), 'Aug 31, Sep 8, Sep 14');
  assert.equal(cs.kindList(['age', 'gender']), 'age & gender');
  assert.equal(cs.cadenceWords(1), 'daily');
  assert.equal(cs.cadenceWords(7), 'weekly');
  assert.equal(cs.cadenceWords(null), null);
  assert.equal(cs.weekStart('2026-09-25'), '2026-09-21', 'weeks start on Monday');
});

test('no formatter emits ISO dates, slash dates or an ASCII hyphen between dates', () => {
  const outs = [
    cs.fmtWindow('2026-07-20', '2026-08-13', '2026-09-25'),
    cs.fmtWindow('2026-09-15', '2026-09-20', '2026-09-25'),
    cs.fmtDayList(['2026-08-25', '2026-08-31'], '2026-09-25'),
  ];
  for (const s of outs) {
    assert.doesNotMatch(s, /\d{4}-\d{2}-\d{2}/);
    assert.doesNotMatch(s, /\d{2}\/\d{2}/);
    assert.doesNotMatch(s, /\d\s?-\s?[A-Z]/);
  }
});

// ── run grading ─────────────────────────────────────────────────────────────

test('gradeRun: Delia Facebook Sep 24 is partial 18 of 20 from the collector\'s own warning', () => {
  const g = cs.gradeRun({
    id: 'run_3e34c60e', platform_key: 'facebook', run_type: 'scheduled', status: 'success',
    started_at: '2026-09-24T16:00:58.708Z', finished_at: '2026-09-24T16:01:45.691Z', meta_json: '{"items":18}',
  }, [{ run_id: 'run_3e34c60e', code: 'FACEBOOK_PARTIAL_POST_COLLECTION', requested: 20, collected: 18 }]);
  assert.equal(g.outcome, 'partial');
  assert.deepEqual(g.sample, { n: 18, of: 20, reported: null });
  assert.equal(g.day, '2026-09-24');
});

test('gradeRun: TikTok Aug 6 reached the profile and read no posts (269 reported)', () => {
  const g = cs.gradeRun({
    id: 'run_fa9cc6ff', platform_key: 'tiktok', run_type: 'dashboard', status: 'success',
    started_at: '2026-08-06T16:42:30.646Z', finished_at: '2026-08-06T16:42:51.525Z', meta_json: '{"items":0}',
  }, [{ run_id: 'run_fa9cc6ff', code: 'TIKTOK_NO_POSTS_DISCOVERED', reported: 269 }]);
  assert.equal(g.outcome, 'no_posts_read');
  assert.equal(g.sample.n, 0);
  assert.equal(g.sample.reported, 269);
});

test('gradeRun: cancelled is "interrupted", a failure with no recorded cause never gets a guessed one', () => {
  const c = cs.gradeRun({ id: 'x', status: 'cancelled', started_at: '2026-08-22T07:30:57.192Z', meta_json: '{}' });
  assert.equal(c.outcome, 'cancelled');
  assert.equal(c.cause.plain, 'interrupted');
  const f = cs.gradeRun({ id: 'y', status: 'failed', error_code: 'E_UNKNOWN', error_message: 'Instagram: could not extract profile data for @themrsynthman. Session may be invalid.', started_at: '2026-07-20T16:43:41.998Z', meta_json: '{}' });
  assert.equal(f.cause.plain, 'no cause recorded');
  assert.equal(f.cause.recorded, false);
  assert.match(f.cause.message, /Session may be invalid/, 'the collector\'s own words stay available for the About card');
  const s = cs.gradeRun({ id: 'z', status: 'failed', error_code: 'SPOTIFY_NOT_CONFIGURED', started_at: '2026-06-12T04:29:41.255Z', meta_json: '{}' });
  assert.equal(s.cause.plain, 'Spotify app keys are missing');
});

// 2026-09-25 optimize-16 w1a (fix round): the ceiling is the HIGHEST short
// read, as DESIGN-1.6 §5.8 states it ("reads up to 18 of 20"), no longer the
// most common read ("usually reads 17 of 20 (up to 18)"), so a 17-of-20 read
// is partial for an account that reads up to 18.
test('establishedCeiling: Delia Facebook reads up to 18 of 20 (real Aug–Sep reads); a 17 is below it', () => {
  // meta.items for Delia's Facebook runs, Aug 1 → Sep 24 (clone), partial warnings requested 20.
  const reads = [17, 17, 17, 13, 17, 16, 16, 16, 17, 17, 5, 17, 16, 16, 16, 14, 14, 14, 14, 14, 18, 18, 18, 3, 18, 18, 18, 17, 17, 17];
  const graded = reads.map((n, i) => ({ outcome: 'partial', day: cs.addDays('2026-08-01', i), sample: { n, of: 20 } }));
  const c = cs.establishedCeiling(graded, { from: '2026-07-31', to: '2026-09-25' });
  assert.equal(c.n, 18);
  assert.equal(c.max, 18);
  assert.equal(c.of, 20);
  assert.equal(c.usual, 17, 'the most common read is kept, but it is not the ceiling');
  assert.equal(c.full, false);
  assert.equal(cs.ceilingLine(c), 'reads up to 18 of 20');
  assert.equal(cs.isBelowCeiling({ outcome: 'partial', sample: { n: 17, of: 20 } }, c), true, '17 of 20 is partial for this account');
  assert.equal(cs.isBelowCeiling({ outcome: 'partial', sample: { n: 18, of: 20 } }, c), false, '18 of 20 is its normal');
  assert.equal(cs.isBelowCeiling({ outcome: 'full', sample: { n: 20, of: null } }, c), false, 'a full read is never judged');
});

// 2026-09-25 optimize-16 w1a (fix round): the full-20 reads no longer count
// toward the ceiling while short reads outnumber them; TikTok's browser reader
// "reads 19 of 20 (normal for the browser reader)" (§5.8).
test('establishedCeiling: TikTok\'s browser reader read 19 of 20 on every short run; a zero read never sets a ceiling', () => {
  const reads = [19, 19, 19, 19, 19, 19, 19, 19, 19, 20, 20, 20, 20, 19, 19, 20, 20, 20, 19, 19, 19, 19, 19, 0, 19, 19];
  const graded = reads.map((n, i) => ({ outcome: n === 0 ? 'no_posts_read' : (n < 20 ? 'partial' : 'full'), day: cs.addDays('2026-07-06', i * 2), sample: { n, of: n < 20 ? 20 : null } }));
  const c = cs.establishedCeiling(graded, { from: '2026-07-06', to: '2026-08-31' });
  assert.equal(c.n, 19);
  assert.equal(c.steady, true);
  assert.equal(cs.ceilingLine(c), 'reads 19 of 20');
  assert.equal(cs.ceilingLine(c, { method: 'browser', before: '2026-09-01', refDay: '2026-09-25' }), 'reads 19 of 20 (normal for the browser reader, before Sep 1)');
  assert.equal(cs.establishedCeiling([], {}), null, 'no reads, no ceiling (never 0)');
});

test('establishedCeiling: an account that normally reads everything keeps a full ceiling; rare short reads never set one (Elias Facebook 4 and 5 of 20)', () => {
  const full = (d) => ({ outcome: 'full', day: d, sample: { n: 20, of: null } });
  const short = (d, n) => ({ outcome: 'partial', day: d, sample: { n, of: 20 } });
  const graded = [full('2026-04-21'), full('2026-04-21'), full('2026-04-23'), short('2026-04-25', 4), full('2026-04-28'), full('2026-04-28'), short('2026-05-01', 5), short('2026-05-12', 5)];
  const c = cs.establishedCeiling(graded, { from: '2026-03-23', to: '2026-05-17' });
  assert.equal(c.full, true);
  assert.equal(c.n, 20);
  assert.equal(cs.ceilingLine(c), null, 'nothing short to state');
  assert.equal(cs.isBelowCeiling(short('2026-05-12', 5), c), true);
  // too few short days to establish anything: no ceiling, and a short read is partial
  const few = cs.establishedCeiling([short('2026-04-19', 19)], {});
  assert.equal(few, null);
  assert.equal(cs.isBelowCeiling(short('2026-04-19', 19), few), true);
  // a one-off deep read of another size never sets the ceiling for 20
  const deep = cs.establishedCeiling([short('2026-07-01', 18), short('2026-07-02', 18), short('2026-07-03', 17), short('2026-07-04', 128)].map((g, i) => (i === 3 ? { ...g, sample: { n: 128, of: 200 } } : g)), {});
  assert.deepEqual([deep.n, deep.of], [18, 20]);
});

test('ceilingEras: one ceiling per collection method; the browser era keeps its own after the Sep 1 seam', () => {
  const graded = [];
  for (let i = 0; i < 20; i += 1) graded.push({ outcome: 'partial', day: cs.addDays('2026-08-01', i), sample: { n: 19, of: 20 } });
  for (let i = 0; i < 5; i += 1) graded.push({ outcome: 'full', day: cs.addDays('2026-09-01', i * 5), sample: { n: 20, of: null } });
  const eras = cs.ceilingEras(graded, [{ day: '2026-09-01', from: 'browser', to: 'api' }], '2026-09-25');
  assert.equal(eras.length, 2);
  assert.deepEqual([eras[0].from, eras[0].to, eras[0].method, eras[0].ceiling.n], [null, '2026-08-31', 'browser', 19]);
  assert.deepEqual([eras[1].from, eras[1].to, eras[1].method, eras[1].ceiling], ['2026-09-01', null, 'api', null]);
});

test('handCadence: a hand capture\'s own rhythm (median gap of its newest six capture days); weekly default when too short', () => {
  // Delia Marsh · Daily Playlists capture days (clone): Jun 12, Jun 26, Jul 6, Jul 13 → gaps 14, 10, 7 → median 10
  assert.deepEqual(cs.handCadence(['2026-06-12', '2026-06-26', '2026-07-06', '2026-07-13']).expectedDays, 10);
  // Elias Thorne · Apple, the newest six: Aug 18, 24, 31, Sep 8, 14, 21 → 6, 7, 8, 6, 7 → 7 (weekly; the words and due date agree)
  const apple = cs.handCadence(['2026-08-06', '2026-08-18', '2026-08-24', '2026-08-31', '2026-09-08', '2026-09-14', '2026-09-21']);
  assert.deepEqual([apple.expectedDays, apple.basis], [7, 'own_history']);
  assert.equal(cs.cadenceWords(apple.expectedDays), 'weekly');
  // Elias Pandora: Aug 24, 31, Sep 6, 8, 14, 21 → 7, 6, 2, 6, 7 → 6 → stated as 7
  assert.equal(cs.handCadence(['2026-08-24', '2026-08-31', '2026-09-06', '2026-09-08', '2026-09-14', '2026-09-21']).expectedDays, 7);
  // SubmitHub (Elias) has one capture day: the weekly default, labelled
  assert.deepEqual(cs.handCadence(['2026-06-16']), { expectedDays: 7, basis: 'default', sampleDays: ['2026-06-16'] });
});

test('skipRun counts distinct capture DAYS, not rows: Delia Apple age skipped on the last 6 (Sep 14 had two captures)', () => {
  // Delia Marsh · apple · stream_imports.incompleteSteps (clone).
  const caps = [
    ['2026-07-13T16:16:20.209Z', null],
    ['2026-07-20T17:50:10.018Z', null],
    ['2026-08-18T18:33:47.232Z', ['song-geo', 'playlists', 'stations', 'gender', 'age']],
    ['2026-08-24T22:27:38.878Z', ['playlists', 'stations', 'gender', 'age']],
    ['2026-08-31T20:15:19.467Z', ['song-geo', 'playlists', 'stations', 'gender', 'age']],
    ['2026-09-08T16:27:58.833Z', ['song-geo', 'playlists', 'stations', 'gender', 'age']],
    ['2026-09-14T19:20:07.421Z', ['song-geo', 'playlists', 'stations', 'gender', 'age']],
    ['2026-09-14T20:29:57.353Z', ['song-geo', 'playlists', 'stations', 'gender', 'age']],
    ['2026-09-21T18:31:01.564Z', ['song-geo', 'playlists', 'stations', 'gender', 'age']],
  ].map(([at, steps]) => ({ created_at: at, stepsList: steps || [] }));
  const age = cs.skipRun(caps, 'age');
  assert.equal(age.consecutive, 6);
  assert.equal(age.since, '2026-08-18');
  const geo = cs.skipRun(caps, 'song-geo');
  assert.equal(geo.consecutive, 4, 'Aug 24 did not skip song geography');
});

test('artistCadence: scheduled runs in the last 7 days mean daily; otherwise the median gap of the last six sweeps', () => {
  const sched = [{ run_type: 'scheduled', status: 'success', platform_key: 'facebook', started_at: '2026-09-24T16:00:58.708Z' }];
  assert.deepEqual(cs.artistCadence(sched, { now: '2026-09-25' }).expectedDays, 1);
  const days = ['2026-08-24', '2026-08-25', '2026-08-31', '2026-09-08', '2026-09-14', '2026-09-21'];
  const manual = days.flatMap((d) => ['instagram', 'facebook'].map((pk) => ({ run_type: 'dashboard', status: 'success', platform_key: pk, started_at: `${d}T18:05:44.020Z` })));
  const c = cs.artistCadence(manual, { now: '2026-09-25', connectionCount: 2 });
  assert.equal(c.basis, 'by_hand');
  assert.equal(c.expectedDays, 6);
  assert.equal(cs.cadenceWords(c.expectedDays), 'weekly', 'six days reads as about weekly');
});

test('freshnessGrade reuses freshness.js regradeAgainstCadence: aging after one interval, stale after three', () => {
  assert.equal(cs.freshnessGrade(4, 7), 'fresh');
  assert.equal(cs.freshnessGrade(8, 7), 'aging');
  assert.equal(cs.freshnessGrade(71, 7), 'stale');
  assert.equal(cs.freshnessGrade(null, 7), null, 'unmeasurable is not fresh');
  assert.equal(cs.freshnessGrade(3, null), null);
});

// ── run ledger ──────────────────────────────────────────────────────────────

test('ledger: MrSynthman Instagram is down Jul 20 – Aug 13 (24 days), sign-in needed, recovered with a full sample', () => {
  const led = ledger.buildConnectionLedger({ runs: IG2, now: '2026-09-25', label: 'Instagram (MrSynthman)' });
  assert.equal(led.outages.length, 2, 'the Aug 13–14 successes split the record into two outages');
  const [first, second] = led.outages;
  assert.equal(first.from, '2026-07-20');
  assert.equal(first.to, '2026-08-13');
  assert.equal(first.days, 24);
  assert.equal(first.failures, 14);
  assert.equal(first.lastAttemptDay, '2026-08-06');
  assert.deepEqual(first.noRunGaps.map((g) => [g.from, g.to]), [['2026-07-23', '2026-07-26'], ['2026-07-31', '2026-08-02'], ['2026-08-07', '2026-08-12']]);
  assert.equal(first.primaryCause.plain, 'sign-in needed');
  assert.equal(first.recovery.outcome, 'full');
  assert.equal(first.title, 'Instagram (MrSynthman) down 24 days (Jul 20 – Aug 13) · sign-in needed · recovered with a full sample');
  assert.match(first.detail, /last failed attempt Aug 6/);
  assert.match(first.detail, /no runs Aug 7–12/);
  // the second outage: 8 sign-in failures in 40 minutes on Aug 18
  assert.equal(second.from, '2026-08-18');
  assert.equal(second.to, '2026-08-18');
  assert.equal(second.failures, 8);
  assert.equal(second.short, true);
  assert.match(second.title, /down under a day \(Aug 18, 8 failed attempts\) · sign-in needed · recovered the same day/);
});

test('ledger: "sign-in needed ×19, Jul 27 → Aug 18" is the cause count across both outages, not one outage', () => {
  const led = ledger.buildConnectionLedger({ runs: IG2, now: '2026-09-25', label: 'Instagram (MrSynthman)' });
  const signIn = led.outages.flatMap((o) => o.causes).filter((c) => c.plain === 'sign-in needed');
  assert.equal(signIn.reduce((n, c) => n + c.n, 0), 19);
  assert.equal(signIn.map((c) => c.from).sort()[0], '2026-07-27');
  assert.equal(signIn.map((c) => c.to).sort().pop(), '2026-08-18');
});

test('ledger: acknowledgements split into cleared automatically / dismissed / open — never the bare word', () => {
  const led = ledger.buildConnectionLedger({ runs: IG2, now: '2026-09-25', label: 'x' });
  // Every failure was acknowledged at 17:45:43.513Z, 6 ms from the Aug 18 recovery run's finish: auto-calm.
  assert.deepEqual(led.acks, { auto: 22, dismissed: 0, open: 0 });
  assert.equal(ledger.ackKind({ acknowledged_at: '2026-08-20T09:00:00.000Z' }, [{ finished_at: '2026-08-18T17:45:43.519Z' }]), 'dismissed');
  assert.equal(ledger.ackKind({ acknowledged_at: null }, []), 'open');
});

test('ledger: a cancelled run neither opens nor closes an outage', () => {
  const runs = [
    run('a', '2026-09-01T10:00:00Z', '2026-09-01T10:01:00Z', 'failed', 'E_SCRAPE_TIMEOUT'),
    run('b', '2026-09-02T10:00:00Z', '2026-09-02T10:01:00Z', 'cancelled', 'CANCELLED'),
    run('c', '2026-09-04T10:00:00Z', '2026-09-04T10:01:00Z', 'success', null, 20),
  ];
  const led = ledger.buildConnectionLedger({ runs, now: '2026-09-25', label: 'Facebook' });
  assert.equal(led.outages.length, 1);
  assert.equal(led.outages[0].days, 3);
  assert.equal(led.outages[0].cancelledDuring, 1);
  assert.equal(led.cancelled, 1);
});

test('ledger: an old unanswered failure reads as stopped, not "failing" (Spotify top tracks, Jun 11)', () => {
  const runs = [run('s', '2026-06-12T04:29:41.255Z', '2026-06-12T04:29:42.000Z', 'failed', 'SPOTIFY_NOT_CONFIGURED')];
  const led = ledger.buildConnectionLedger({ runs, now: '2026-09-25', label: 'Spotify top tracks' });
  assert.equal(led.outages[0].stopped, true);
  assert.equal(led.outages[0].title, 'Spotify top tracks stopped after a failed run on Jun 11 · Spotify app keys are missing · no runs since');
});

test('groupOutages: a shared window names each connection\'s own cause and sums the members\' counts (Elias, Aug 31 – Sep 8)', () => {
  const o = (key, label, plain, acks, failures) => ({
    from: '2026-08-31', to: '2026-09-08', ongoing: false, days: 8, minor: false, stopped: false, failures, cancelledDuring: 0,
    primaryCause: plain ? { plain, codes: [] } : null, causes: [{ plain: plain || 'no cause recorded', n: failures, codes: [], recorded: !!plain }],
    acks, detail: null, connectionKey: key, label,
  });
  const [g] = ledger.groupOutages([
    o('auto:twitch', 'Twitch', 'the Twitch app key is missing', { auto: 1, dismissed: 0, open: 0 }, 1),
    o('auto:youtube', 'YouTube', null, { auto: 0, dismissed: 1, open: 0 }, 1),
    o('auto:youtube_2', 'YouTube (MrSynthman)', null, { auto: 0, dismissed: 0, open: 2 }, 2),
  ], '2026-09-25');
  assert.equal(g.title, 'Twitch, YouTube and YouTube (MrSynthman) down 8 days (Aug 31\u2009–\u2009Sep 8) · Twitch: the Twitch app key is missing; YouTube and YouTube (MrSynthman): no cause recorded · recovered Sep 8');
  assert.deepEqual(g.acks, { auto: 1, dismissed: 1, open: 2 }, 'every member\'s acknowledgements, not the first one\'s');
  assert.equal(g.failures, 4);
  assert.equal(g.primaryCause, null, 'no single cause when members differ');
  assert.deepEqual(g.causes.map((c) => c.connectionKey), ['auto:twitch', 'auto:youtube', 'auto:youtube_2']);
  // a shared cause is said once
  const [same] = ledger.groupOutages([
    { ...o('auto:facebook', 'Facebook', 'the collector browser did not start', { auto: 5, dismissed: 0, open: 0 }, 5), from: '2026-09-10', to: '2026-09-14', days: 4 },
    { ...o('auto:instagram', 'Instagram', 'the collector browser did not start', { auto: 5, dismissed: 0, open: 0 }, 5), from: '2026-09-10', to: '2026-09-14', days: 4 },
  ], '2026-09-25');
  assert.equal(same.title, 'Facebook and Instagram down 4 days (Sep 10–14) · the collector browser did not start · recovered Sep 14');
  assert.deepEqual(same.acks, { auto: 10, dismissed: 0, open: 0 });
});

test('quietSpans: Delia has no runs Sep 15–20; a weekly by-hand artist is not "quiet" between sweeps', () => {
  const delia = ['2026-09-12', '2026-09-13', '2026-09-14', '2026-09-21', '2026-09-22'];
  assert.deepEqual(ledger.quietSpans(delia, { expectedDays: 1 }), [{ from: '2026-09-15', to: '2026-09-20', days: 6 }]);
  const max = ['2026-08-31', '2026-09-08', '2026-09-14', '2026-09-21'];
  assert.deepEqual(ledger.quietSpans(max, { expectedDays: 6 }), []);
});

// ── capture queue gates ─────────────────────────────────────────────────────

test('G-CAP: the real capture contract lists no Spotify roles, so the song-pages item is left out; Groover is registered', () => {
  const g = queue.gcapCheck();
  assert.equal(g.songPages.included, false);
  assert.match(g.songPages.reason, /no capture roles/);
  assert.equal(g.groover.included, true);
  assert.match(g.groover.reason, /read-only/);
  // Were the contract ever to list the roles, the item would be allowed.
  const fake = { PLATFORMS: { spotify: { roles: ['song-geo', 'song-stats', 'song-playlists'] }, groover: { kind: 'pitching', readOnly: true } } };
  assert.equal(queue.gcapCheck(fake).songPages.included, true);
  assert.equal(queue.gcapCheck({ PLATFORMS: {} }).groover.included, false);
});

test('queue: ranks closing window > required missing > overdue > pitching, one item per gesture with artist sub-rows', () => {
  const team = (svc, extra) => ({
    lane: 'team', platformKey: svc, service: cs.serviceLabel(svc), pitching: cs.isPitchingService(svc),
    lastCollected: { day: '2026-09-21' }, expectedDays: 7, expectedWords: 'weekly', freshness: 'fresh', ageDays: 4,
    dataThrough: null, required: { kinds: [], stale: [] }, recommended: { kinds: [], stale: [] }, kindSkip: {}, lastCapture: null, ...extra,
  });
  const artists = [
    { accountId: 'M', name: 'Elias Thorne', connections: [
      team('spotify', { dataThrough: '2026-08-28' }), // closes Sep 26: inside 7 days
      team('apple', { required: { kinds: ['age', 'gender'], afterDays: 14, stale: [{ kinds: ['age', 'gender'], date: '2026-08-04', ageDays: 52 }] }, kindSkip: { age: { consecutive: 6 }, gender: { consecutive: 6 } } }),
      team('dailyplaylists', { lastCollected: { day: '2026-07-16' }, freshness: 'stale', ageDays: 71 }),
    ] },
    { accountId: 'K', name: 'Delia Marsh', connections: [
      team('apple', { required: { kinds: ['age', 'gender'], afterDays: 14, stale: [{ kinds: ['age', 'gender'], date: '2026-07-18', ageDays: 69 }] }, kindSkip: { age: { consecutive: 6 }, gender: { consecutive: 6 } } }),
      team('dailyplaylists', { lastCollected: { day: '2026-07-13' }, freshness: 'stale', ageDays: 74 }),
    ] },
  ];
  const q = queue.buildCaptureQueue({ now: '2026-09-25', artists, gates: queue.gcapCheck() });
  assert.deepEqual(q.items.map((i) => i.tier), ['closing_window', 'required_missing', 'pitching']);
  assert.equal(q.items[0].deadline, '2026-09-26');
  assert.match(q.items[0].reason, /capture by Sat Sep 26/);
  const apple = q.items[1];
  assert.deepEqual(apple.artists.map((a) => a.name), ['Delia Marsh', 'Elias Thorne'], 'oldest data first');
  assert.equal(apple.artists[1].status, 'Last saved Aug 4 · skipped on the last 6 captures');
  assert.deepEqual(apple.unlocks, [{ screen: 'Audience', section: 'Who', what: 'Apple age & gender' }]);
  assert.equal(q.items[2].artists.length, 2, 'Daily Playlists is one gesture with two artist sub-rows');
  assert.ok(q.status.closingThisWeek);
});

test('queue: a misfiled pitch set raises a flag and never becomes a chore', () => {
  const artists = [{ accountId: 'K', name: 'Delia Marsh', connections: [{
    lane: 'team', platformKey: 'groover', service: 'Groover', pitching: true, lastCollected: { day: '2026-07-13' }, freshness: 'stale', ageDays: 74,
    required: { kinds: [], stale: [] }, recommended: { kinds: [], stale: [] },
  }] }];
  const flags = [{ code: 'pitch_misfiled', service: 'groover', accountId: 'K' }];
  const q = queue.buildCaptureQueue({ now: '2026-09-25', artists, flags, gates: queue.gcapCheck() });
  assert.equal(q.items.length, 0);
  assert.equal(q.flags.length, 1);
  assert.match(q.emptyLine, /^Nothing to capture this week\./);
});

// ── coverage map overlays ───────────────────────────────────────────────────

test('coverage: a follower-source switch is a NEW source that holds (Delia Facebook og_likes → exact, Sep 21), not a passing "rounded" day', () => {
  const s = (d, src) => ({ snapshot_date: d, followers_source: src });
  const rows = [s('2026-08-24', 'og_likes'), s('2026-08-25', 'rounded'), s('2026-08-28', 'og_likes'), s('2026-09-14', 'og_likes'),
    s('2026-09-21', 'exact'), s('2026-09-22', 'exact'), s('2026-09-23', 'exact'), s('2026-09-24', 'exact')];
  // "rounded" had been seen earlier (May 28 onward), so seed it first.
  const withHistory = [s('2026-05-28', 'rounded'), s('2026-05-31', 'og_likes')].concat(rows);
  assert.deepEqual(map.sourceSwitches(withHistory), [{ day: '2026-09-21', from: 'og_likes', to: 'exact' }]);
});

test('coverage: the "unknown" placeholder is never a follower source, so it never makes a switch (Instagram unknown → exact, Aug 10/11/24)', () => {
  const s = (d, src) => ({ snapshot_date: d, followers_source: src });
  // clone: Instagram rows carry 'unknown' (migration 038 COALESCE) or no tag until Aug, then 'exact'
  const ig = [s('2025-04-11', 'unknown'), s('2026-05-18', 'unknown'), s('2026-05-25', ''), s('2026-08-23', null), s('2026-08-24', 'exact'), s('2026-09-24', 'exact')];
  assert.deepEqual(map.sourceSwitches(ig), []);
  // TikTok / SoundCloud / YouTube Music: 'unknown' through May, 'exact' from May 25 / Jun 1
  assert.deepEqual(map.sourceSwitches([s('2026-05-18', 'unknown'), s('2026-05-25', 'exact'), s('2026-09-21', 'exact')]), []);
  // Facebook: 'unknown' then 'rounded' (May 25), og_likes, a passing rounded day, then exact for good (Sep 21)
  const fb = [s('2026-05-18', 'unknown'), s('2026-05-25', 'rounded'), s('2026-05-31', 'og_likes'), s('2026-08-25', 'rounded'), s('2026-09-14', 'og_likes'), s('2026-09-21', 'exact'), s('2026-09-24', 'exact')];
  assert.deepEqual(map.sourceSwitches(fb), [{ day: '2026-09-21', from: 'og_likes', to: 'exact' }]);
  // a return to the placeholder after a real source is not a switch either
  assert.deepEqual(map.sourceSwitches([s('2026-06-01', 'exact'), s('2026-06-02', 'UNKNOWN'), s('2026-06-03', 'exact')]), []);
  assert.ok(map.PLACEHOLDER_SOURCES.has('unknown'));
});

test('collectors: a misfiled pitching service is set aside for that artist (no grade, no count), and the flag stands in', () => {
  const facts = {
    accountId: 'K', now: '2026-09-25', localPeerId: null, peers: new Map(), platforms: [], runs: [], warnings: [], methods: [],
    snapshots: [], releasePoints: [], kindRows: [], posts: [], healthEvents: [],
    heartbeats: [{ platform_key: 'groover', peer_id: 'p', last_captured_synced_at: '2026-07-13T16:09:00.062Z', source_origin: 'passive' }],
    imports: [
      { id: 'g', service: 'groover', created_at: '2026-07-13T16:09:00.061Z', source_origin: 'passive', steps: '["campaigns"]' },
      { id: 'd', service: 'dailyplaylists', created_at: '2026-07-13T16:00:00.000Z', source_origin: 'passive', steps: null },
    ],
  };
  const flag = { code: 'pitch_misfiled', service: 'groover', accountId: 'K', ownerAccountIds: ['M'], line: 'x' };
  const without = cs.buildArtistCollectors(facts, {});
  assert.ok(without.connections.some((c) => c.key === 'team:groover'), 'without the ownership check the row would be graded');
  const built = cs.buildArtistCollectors(facts, { flags: [flag, { ...flag, accountId: 'M' }] });
  assert.equal(built.connections.some((c) => c.key === 'team:groover'), false);
  assert.ok(built.connections.some((c) => c.key === 'team:dailyplaylists'), 'other pitching services stay');
  assert.deepEqual(built.flags, [flag], 'only the flags filed under this artist');
  const cov = map.buildArtistCoverage({ ...facts, warnings: [] }, built.connections, { weeks: map.mapWeeks('2026-09-25', 12), now: '2026-09-25' });
  assert.equal(cov.lanes.flatMap((l) => l.rows).some((r) => r.service === 'groover'), false, 'no Groover row on the map');
});

test('coverage: the TikTok method seam is Sep 1 (browser → official API); an unstamped run is never a seam', () => {
  const seams = cs.methodSeams([
    { captured_at: '2026-08-31T19:07:26.044Z', family: 'custom_browser', source_detail: null },
    { captured_at: '2026-09-01T20:29:23.843Z', family: null, source_detail: 'tiktok_display_api' },
    { captured_at: '2026-09-08T18:00:00.000Z', family: null, source_detail: null },
  ]);
  assert.deepEqual(seams, [{ day: '2026-09-01', from: 'browser', to: 'api' }]);
});

test('coverage: 11 states in 3 families; weeks fit the width formula and cap at 26', () => {
  assert.equal(map.STATES.length, 11);
  assert.deepEqual(Array.from(new Set(Object.values(map.STATE_FAMILY))).sort(), ['collected', 'incomplete', 'missing']);
  assert.equal(map.STATE_FAMILY.no_new_posts, 'collected');
  assert.equal(map.STATE_FAMILY.partial, 'incomplete');
  assert.equal(map.STATE_FAMILY.cancelled, 'missing');
  assert.equal(map.weeksForWidth(1000), 14);
  assert.equal(map.weeksForWidth(3440), 26);
  const w = map.mapWeeks('2026-09-25', 12);
  assert.equal(w.length, 12);
  assert.equal(w[11], '2026-09-21');
  assert.equal(w[0], '2026-07-06');
});

// ── schedule truth ──────────────────────────────────────────────────────────

test('schedule: the switch reads off but scheduled runs happened → a warning with both facts and no guessed cause', () => {
  const kit = (d, t) => ({ id: `r${d}`, run_type: 'scheduled', status: 'success', platform_key: 'facebook', started_at: `${d}T${t}Z` });
  const out = sched.buildScheduleTruth({
    now: '2026-09-25',
    settings: { autoScrapeEnabled: false, autoScrapeHour: 11, autoScrapePerArtist: { M: false } },
    schedulerState: { nextScheduledAtMs: 1790352000000, lastRunDate: '2026-09-24', timezone: 'America/Chicago' },
    artists: [
      { accountId: 'K', name: 'Delia Marsh', runs: [kit('2026-09-21', '18:03:42.805'), kit('2026-09-22', '16:17:50.560'), kit('2026-09-23', '16:19:45.678'), kit('2026-09-24', '16:00:58.708')] },
      { accountId: 'M', name: 'Elias Thorne', runs: [] },
    ],
  });
  assert.equal(out.warnings[0].code, 'switch_off_but_scheduled_runs');
  assert.equal(out.warnings[0].line, 'The main switch reads off, but scheduled runs happened on Sep 21, 22, 23 and 24. Check Settings › Schedule.');
  const k = out.artists[0];
  assert.equal(k.includedBasis, 'default', 'no per-artist key means included (scraper-runner getAutoScrapeConfig)');
  assert.equal(k.next, null, 'no next run is promised while the switch is off');
  assert.equal(k.line, 'Delia Marsh: collected automatically starting between 11:00 AM and 1:03 PM CT (Sep 21, 22, 23, 24).');
  for (const line of [k.line, ...out.warnings.map((w) => w.line)]) {
    assert.doesNotMatch(line, /catch-up|boot|start-up|because|probably/i, 'no cause label without run metadata');
  }
  assert.equal(out.artists[1].includedBySetting, false);
});

test('schedule: when the switch is on and runs are on time, the sentence reads "at 11:00 AM CT" with the next run', () => {
  const r = (d) => ({ id: d, run_type: 'scheduled', status: 'success', platform_key: 'facebook', started_at: `${d}T16:02:00.000Z` });
  const out = sched.buildScheduleTruth({
    now: '2026-09-25',
    settings: { autoScrapeEnabled: true, autoScrapeHour: 11, autoScrapePerArtist: {} },
    schedulerState: { nextScheduledAtMs: Date.parse('2026-09-25T16:00:00.000Z') },
    artists: [{ accountId: 'K', name: 'Delia Marsh', runs: [r('2026-09-23'), r('2026-09-24')] }],
  });
  assert.equal(out.warnings.length, 0);
  assert.equal(out.artists[0].line, 'Delia Marsh: collected automatically at 11:00 AM CT (Sep 23, 24); next today 11:00 AM.');
});
