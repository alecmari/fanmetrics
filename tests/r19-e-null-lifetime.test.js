'use strict';

// 1.9 Plan E task 9 (N5, reader half): a streaming reading with no lifetime
// figure is never read as zero or as a drop.
//
// The writer (electron/sync-import/index.js, the release_metric_points call)
// stores a window-only capture (the dashboard showed "Last 28 days", not
// "Lifetime") as a row with `streams` NULL and the 7-day count in
// payload_json.last7dStreams. Each reader skips such a row on its own; this
// file proves it, one case per reader site (eleven sites in seven files).
//
// Fixture (per case, a fresh database): one release, Spotify lifetime 900 on
// Oct 27 and 1000 on Nov 3, then a window-only reading on Nov 10 (`streams`
// NULL, payload.last7dStreams 50). Every row is written through
// upsertReleaseMetricPoint with the arguments the writer passes, so it is the
// row a database written by the current code holds. Sites that only see one
// service (the Apple drop verdicts, the YouTube lineage fold) or one shape
// (a phantom's namesakes, an as-of view, a surge history) get the extra lane
// or release they need, named in each case.
//
// Each reader's own fields are mapped onto { lifetime, weeklyChange, latest };
// a reader without one of them leaves it undefined and is not asserted on it.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const { installElectronStub, makeTempBase } = require('./helpers/concurrency');
const BASE = makeTempBase('r19-e-null-lifetime');
installElectronStub(BASE);
test.after(() => { try { fs.rmSync(BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ } });

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertRelease, upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');
const DRM = require('../electron/v2/read-models/discography-read-model');
const { sameAgeRank } = require('../electron/v2/read-models/release-same-age');
const B = require('../electron/v2/read-models/weekly-brief-read-model');
const { loadSurge } = require('../electron/v2/read-models/surge-read-model');
const { computeStreamLift } = require('../electron/v2/read-models/stream-lift');
const { loadTrendsHub } = require('../electron/v2/read-models/trends-hub-read-model');

const ACC = 'acc-null-lifetime';
const at = (day, time = '18:00:00') => `${day}T${time}.000Z`;
const WINDOW_ONLY_AT = at('2026-11-10', '09:00:00');

let n = 0;
function fresh() {
  closeDatabase();
  bootstrap(path.join(BASE, `n-${++n}.db`));
  upsertAccount({ id: ACC, name: 'Null Lifetime Artist' });
}
function release(title, releaseDate, canonicalKey) {
  return upsertRelease({ accountId: ACC, title, releaseDate, canonicalKey }).id;
}

// The writer's call (electron/sync-import/index.js): streams is the lifetime
// total or NULL, the 7-day count rides in payload, mode 'replace'.
function readLifetime(releaseId, platformKey, capturedAt, lifetime) {
  return upsertReleaseMetricPoint({
    releaseId, platformKey, capturedAt, streams: lifetime, listeners: null, source: 'passive',
    payload: { period: 'all_time', last7dStreams: null, signals: {}, streamsBasis: 'lifetime' },
    mode: 'replace',
  });
}
function readWindowOnly(releaseId, platformKey, capturedAt = WINDOW_ONLY_AT, last7dStreams = 50) {
  return upsertReleaseMetricPoint({
    releaseId, platformKey, capturedAt, streams: null, listeners: null, source: 'passive',
    payload: { period: 'last_28_days', last7dStreams, signals: {} },
    mode: 'replace',
  });
}

// The brief's fixture: lifetime 1000 on Nov 3 (900 a week before), then the
// window-only reading on Nov 10.
function seedSong({ platformKey = 'spotify', title = 'Song', releaseDate = '2026-10-20', canonicalKey = 'title:song', id } = {}) {
  const rel = id || release(title, releaseDate, canonicalKey);
  readLifetime(rel, platformKey, at('2026-10-27'), 900);
  readLifetime(rel, platformKey, at('2026-11-03'), 1000);
  readWindowOnly(rel, platformKey);
  return rel;
}

const tableRow = (detail, pk) => (detail.table || []).find((r) => r.platformKey === pk);
const seriesOf = (detail, pk) => ((detail.chart && detail.chart.series) || []).find((s) => s.platformKey === pk);
const lbp = (st, pk) => (st.lifetimeByPlatform || []).find((x) => x.platform === pk);

// A per-capture series must not draw the window-only capture as a point at 0
// or as a fall: every point after the first lifetime reading is >= the one
// before it and never 0.
function assertNoFallToNothing(values, label) {
  const from = values.findIndex((v) => v != null && v > 0);
  assert.ok(from >= 0, `${label}: the series has a lifetime point`);
  for (let i = from + 1; i < values.length; i++) {
    assert.notEqual(values[i], 0, `${label}: point ${i} is not drawn at 0`);
    if (values[i] != null) assert.ok(values[i] >= values[i - 1], `${label}: point ${i} is not a fall (${values[i - 1]} -> ${values[i]})`);
  }
}

// ---- the fixture is the row the writer really stores -------------------------

test('fixture: the window-only reading is stored with streams NULL and its 7-day count in payload', () => {
  fresh();
  const rel = seedSong();
  const row = getDb().prepare('SELECT streams, payload_json FROM release_metric_points WHERE release_id = ? AND captured_at = ?').get(rel, WINDOW_ONLY_AT);
  assert.ok(row, 'the write model writes the row (it neither refuses nor drops a NULL-lifetime reading)');
  assert.equal(row.streams, null);
  const p = JSON.parse(row.payload_json);
  assert.equal(p.last7dStreams, 50);
  assert.equal(p.period, 'last_28_days');
  assert.equal(p.streamsBasis, undefined);
  const lifetimes = getDb().prepare('SELECT streams FROM release_metric_points WHERE release_id = ? AND streams IS NOT NULL ORDER BY captured_at').all(rel);
  assert.deepEqual(lifetimes.map((r) => r.streams), [900, 1000]);
});

// ---- the eleven sites --------------------------------------------------------

// Surge needs a history to judge a surge by: daily lifetime readings before
// the Nov 3 1000, then the window-only reading. `withWindowOnly: false` is the
// control (the same history with no window-only row).
const SURGE_NOW = Date.parse(at('2026-11-10', '10:00:00'));
const SURGE_HISTORY = [
  ['2026-10-26', 300], ['2026-10-27', 304], ['2026-10-28', 305], ['2026-10-29', 311],
  ['2026-10-30', 313], ['2026-10-31', 320], ['2026-11-01', 322], ['2026-11-02', 330],
];
function surgeItem({ withWindowOnly }) {
  fresh();
  const rel = release('Song', '2026-10-01', 'title:song');
  for (const [day, v] of SURGE_HISTORY) readLifetime(rel, 'spotify', at(day), v);
  readLifetime(rel, 'spotify', at('2026-11-03'), 1000);
  if (withWindowOnly) readWindowOnly(rel, 'spotify');
  const out = loadSurge(ACC, { now: SURGE_NOW });
  return out.items.find((i) => i.kind === 'release' && i.id === rel) || null;
}
let _surgeControl;
const surgeControl = () => (_surgeControl === undefined ? (_surgeControl = surgeItem({ withWindowOnly: false })) : _surgeControl);

const READERS = [
  {
    name: 'discography _accountAppleVerdicts (Apple drop verdicts)',
    // Reached by loadReleaseDetail -> _normalizeStreams(..., { appleVerdicts: _accountAppleVerdicts }).
    // The site only reads Apple lanes, so the release carries an Apple Music
    // lane beside Spotify with the same readings.
    read() {
      fresh();
      const rel = seedSong();
      seedSong({ id: rel, platformKey: 'applemusic' });
      const d = DRM.loadReleaseDetail(ACC, rel);
      const ap = tableRow(d, 'applemusic');
      assert.equal(ap.unconfirmedDrop, undefined, 'the window-only day is not an unconfirmed Apple drop');
      assert.equal(ap.basisChange, undefined, 'nor an Apple restatement');
      assert.equal(ap.week, 100);
      assertNoFallToNothing(seriesOf(d, 'applemusic').points, 'Apple series');
      return { lifetime: ap.total, weeklyChange: ap.week, latest: seriesOf(d, 'applemusic').points.at(-1) };
    },
  },
  {
    name: 'discography _foldedPhantomIdsFor (which namesake has data)',
    // Reached by loadReleaseDetail(A). "Song" A has the lifetime readings;
    // "Song" B (newer, so listed first) has ONLY a window-only reading; the
    // Apple phantom "Song - Single" P carries Amazon 300. P must fold into
    // the namesake WITH data (A), as the catalog folds it.
    read() {
      fresh();
      const a = seedSong({ canonicalKey: 'upc:0001' });
      const b = release('Song', '2026-11-01', 'upc:0002');
      readWindowOnly(b, 'spotify');
      const p = release('Song - Single', '2026-10-20', 'title:song - single');
      readLifetime(p, 'amazon', at('2026-11-03'), 300);
      const d = DRM.loadReleaseDetail(ACC, a);
      const sp = tableRow(d, 'spotify');
      assert.ok(tableRow(d, 'amazon'), 'the phantom folds into the namesake with a lifetime reading, not the window-only one');
      assert.equal(tableRow(d, 'amazon').total, 300);
      const cat = DRM.loadDiscography(ACC).releases.find((r) => r.id === a);
      assert.equal(cat.total, 1300, 'the catalog folds the same phantom into the same release');
      assert.equal(sp.week, 100);
      assertNoFallToNothing(seriesOf(d, 'spotify').points, 'Spotify series');
      return { lifetime: sp.total, weeklyChange: sp.week, latest: seriesOf(d, 'spotify').points.at(-1) };
    },
  },
  {
    name: 'discography loadDiscography everReadIds (as-of view)',
    // An as-of view reads a release with no reading by then as 0 only when it
    // has a lifetime reading at some time; a release whose only reading is
    // window-only was never read: its total is null, not 0.
    read() {
      fresh();
      const rel = seedSong();
      const wo = release('Window Only', '2026-10-20', 'title:window only');
      readWindowOnly(wo, 'spotify');
      const disc = DRM.loadDiscography(ACC, { asOfDate: '2026-11-10' });
      const song = disc.releases.find((r) => r.id === rel);
      const other = disc.releases.find((r) => r.id === wo);
      assert.ok(other, 'the window-only release is listed');
      assert.equal(other.total, null, 'a release read only through a window has no lifetime: null, never 0');
      assertNoFallToNothing(song.spark, 'catalog spark');
      const sp = lbp(song, 'spotify');
      assert.equal(sp.gain, 100);
      return { lifetime: song.total, weeklyChange: sp.gain, latest: song.spark.at(-1) };
    },
  },
  {
    name: 'release-same-age sameAgeRank',
    // Has no lifetime or latest; its weekly change is the week-K gain. Three
    // comparables (days 7 and 14 of their own life) make a rank. K is the
    // newest complete week at the newest LIFETIME reading (Nov 3, day 14).
    read() {
      fresh();
      const rel = seedSong();
      for (const [i, date] of ['2026-08-01', '2026-08-15', '2026-09-01'].entries()) {
        const c = release(`Other ${i}`, date, `title:other ${i}`);
        const day = (k) => new Date(Date.parse(`${date}T00:00:00Z`) + k * 86400000).toISOString().slice(0, 10);
        readLifetime(c, 'spotify', at(day(7)), 500 + i);
        readLifetime(c, 'spotify', at(day(14)), 600 + i * 50);
      }
      const r = sameAgeRank(getDb(), ACC, rel);
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.equal(r.week, 2, 'the week is the Nov 3 reading\'s, not the window-only day\'s');
      assert.equal(r.toDay, 14);
      assert.equal(r.gain, 100);
      return { weeklyChange: r.gain };
    },
  },
  {
    name: 'weekly brief _cumulativeLanes',
    read() {
      fresh();
      seedSong();
      const brief = B.loadWeeklyBrief(getDb(), { accountId: ACC, now: at('2026-11-10', '20:00:00') });
      const sp = brief.ledger.find((r) => r.key === 'cumulative:spotify');
      const tot = brief.ledger.find((r) => r.key === 'streams_total');
      assert.ok(sp && tot, 'the brief has a Spotify row and a total');
      assert.equal(sp.asOf, '2026-11-03', 'the Spotify row is through the lifetime reading');
      assert.equal(sp.gain.value, 100);
      assert.equal(tot.lifetime.value, 1000);
      return { lifetime: tot.lifetime.value, weeklyChange: sp.gain.value, latest: sp.latest };
    },
  },
  {
    name: 'surge _RELEASE_SURGE_SQL (latest vs prior reading)',
    // The latest/prior pair: the window-only row is not the latest reading.
    read() {
      const it = surgeItem({ withWindowOnly: true });
      assert.ok(it, 'the Nov 3 surge still surfaces');
      assert.equal(it.capturedAt, at('2026-11-03'));
      assert.equal(it.prev, 330);
      return { lifetime: it.curr, weeklyChange: it.absDelta, latest: it.curr };
    },
  },
  {
    name: 'surge _attachReleaseMedians (median of earlier readings)',
    // vsMedianMultiple = curr / median of the readings before the latest.
    read() {
      const ctl = surgeControl();
      const it = surgeItem({ withWindowOnly: true });
      assert.ok(it && ctl);
      const earlier = SURGE_HISTORY.map(([, v]) => v).sort((x, y) => x - y);
      const median = (earlier[3] + earlier[4]) / 2;
      assert.equal(it.vsMedianMultiple, 1000 / median);
      assert.equal(it.vsMedianMultiple, ctl.vsMedianMultiple);
      return { lifetime: it.curr, weeklyChange: it.absDelta, latest: it.curr };
    },
  },
  {
    name: 'surge _fetchReleaseHistory (cadence, plateau and interval history)',
    // The history behind gates 7, 9 and 10: the item's interval scoring is the
    // same as with no window-only row at all.
    read() {
      const ctl = surgeControl();
      const it = surgeItem({ withWindowOnly: true });
      assert.ok(it && ctl);
      for (const k of ['pairWindowDays', 'intervalDays', 'logRatePerDay', 'residual', 'residualUnavailable', 'residualBaselineIntervals', 'rankBasis']) {
        assert.deepEqual(it[k], ctl[k], `${k} is unchanged by the window-only reading`);
      }
      assert.equal(it.residualBaselineIntervals, SURGE_HISTORY.length - 1);
      return { lifetime: it.curr, weeklyChange: it.absDelta, latest: it.curr };
    },
  },
  {
    name: 'stream-lift computeStreamLift',
    // Lift over the 30 days from the release date (Oct 20 - Nov 19).
    read() {
      fresh();
      const rel = seedSong();
      const r = computeStreamLift(ACC, rel);
      const sp = r.byPlatform.find((p) => p.platformKey === 'spotify');
      assert.equal(sp.lastAt, at('2026-11-03'), 'the window ends on the lifetime reading');
      assert.equal(sp.points, 2);
      assert.equal(sp.first, 900);
      return { lifetime: sp.last, weeklyChange: sp.lift, latest: sp.last };
    },
  },
  {
    name: 'trends hub _releaseLevelSeries (release lift)',
    // Release lift compares the newest dated release with the one before it,
    // day-aligned from each release day. The window-only day (day 21) is not
    // drawn: the series ends on the Nov 3 reading (day 14).
    read() {
      fresh();
      const db = getDb();
      db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
        VALUES (?, 'instagram', 'instagram', 1, ?, ?)`).run(ACC, at('2026-11-10'), at('2026-11-10'));
      db.prepare(`INSERT INTO daily_snapshots (account_id, platform_key, base_platform, snapshot_date, scraped_at, followers, payload_json)
        VALUES (?, 'instagram', 'instagram', '2026-11-10', ?, 10, '{}')`).run(ACC, at('2026-11-10'));
      const old = release('Old Single', '2026-09-01', 'title:old single');
      readLifetime(old, 'spotify', at('2026-09-01'), 0);
      readLifetime(old, 'spotify', at('2026-09-08'), 500);
      readLifetime(old, 'spotify', at('2026-09-29'), 800);
      seedSong();
      const lift = loadTrendsHub(ACC, { rangeDays: 90, group: 'daily' }).modules.releaseLift;
      assert.ok(!lift.empty, JSON.stringify(lift));
      assert.equal(lift.current.title, 'Song');
      assert.equal(lift.days, 14, 'the shared span ends on the Nov 3 reading, not the window-only day');
      const pts = lift.current.points;
      assert.equal(pts.at(-1).day, 14);
      assertNoFallToNothing(pts.map((p) => p.value), 'release lift series');
      const byDay = new Map(pts.map((p) => [p.day, p.value]));
      return { lifetime: byDay.get(14), weeklyChange: byDay.get(14) - byDay.get(7), latest: pts.at(-1).value };
    },
  },
  {
    name: 'platform-registry foldMetricPlatformKeys (YouTube lineage)',
    // Reached by loadDiscography (unfiltered points -> _aliasMetricPlatformKeys).
    // The site only reads YouTube lanes: the video lane's last lifetime
    // reading (1000, Nov 3) is before YouTube Music's first (1000, Nov 5), a
    // handoff, so the two are one counter. The video lane's window-only Nov 10
    // reading is not its newest reading and does not split them in two.
    // YouTube Music is a rounded service: no weekly change (Task 3, D14).
    read() {
      fresh();
      const rel = seedSong({ platformKey: 'youtube' });
      readLifetime(rel, 'youtubemusic', at('2026-11-05'), 1000);
      const song = DRM.loadDiscography(ACC).releases.find((r) => r.id === rel);
      assert.deepEqual(song.lifetimeByPlatform.map((x) => x.platform), ['youtubemusic'], 'one counter, not two services');
      return { lifetime: song.total, latest: lbp(song, 'youtubemusic').lifetime };
    },
  },
];

for (const { name, read } of READERS) {
  test(`${name}: the window-only reading is not a zero and not a drop`, () => {
    const out = read();
    if ('lifetime' in out) assert.equal(out.lifetime, 1000);          // still the Nov 3 figure
    if ('weeklyChange' in out) assert.notEqual(out.weeklyChange, -1000); // never a fall to nothing
    if ('latest' in out) assert.notEqual(out.latest, 0);
    if ('latest' in out) assert.equal(out.latest, 1000);
  });
}

test('eleven reader sites, one case each', () => {
  assert.equal(READERS.length, 11);
});
