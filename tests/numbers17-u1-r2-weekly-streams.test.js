'use strict';

// numbers-17 U1 revision 2 — the critic's repros, kept as permanent tests,
// plus a fixture-backed parity check over both real artists.
//   1. Rule 1: a lane last read before its platform's window still counts in
//      the lifetime (its latest reading), and the combined lifetime states
//      "N of M tracks".
//   2. A history bucket's combined names every platform it leaves out
//      (joined / basis-changed / unconfirmed / stale / not read), exactly as
//      weeklyStreamsChange's combined does.
//   3. A prior more than MAX_SPAN_FACTOR × window old is not a "went up"
//      figure: the lane is excluded and named 'prior-too-old'.
//   4. rangeDays states the real date range when lanes end on different days.
//   5. apple + applemusic: independent basis segment numbering is never
//      differenced across the two counters.
//   6. combinedLine / lifetimeLine word rule 4 one way for every surface.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ws = require('../electron/v2/read-models/presentation/weekly-streams');
const reg = require('../electron/v2/read-models/presentation/platform-registry');

const P = (platform_key, captured_at, streams, extra) => ({ platform_key, captured_at, streams, ...(extra || {}) });

test('rule 1: a stale lane still counts in its platform lifetime and in the combined lifetime (critic repro)', () => {
  const lanes = [
    ...ws.lanesFromPoints([P('soundcloud', '2026-05-25', 100)], 'a'),
    ...ws.lanesFromPoints([P('spotify', '2026-05-25', 500)], 'b'),
    ...ws.lanesFromPoints([P('spotify', '2026-10-01', 900)], 'c'),
  ];
  const w = ws.weeklyStreamsChange(lanes);
  const sp = ws.platformWeek(w, 'spotify');
  assert.equal(ws.platformWeek(w, 'soundcloud').lifetime, 100);
  assert.equal(sp.lifetime, 1400, "track b's 500 is its latest reading: it is lifetime");
  assert.equal(sp.lifetimeFrom, '2026-05-25');
  assert.equal(sp.dataThrough, '2026-10-01');
  assert.deepEqual(sp.staleLanes, [{ owner: 'b', lastCapture: '2026-05-25', value: 500 }]);
  assert.deepEqual(sp.tracks, { read: 2, fresh: 1, measured: 0, total: 3 });
  assert.equal(w.lifetimeTotal.value, 1500);
  assert.deepEqual(w.lifetimeTotal.tracks, { withReading: 3, total: 3 });
  assert.equal(sp.gain, null, 'a stale lane is never in a gain');
});

test('rule 1: lifetimeTotal says "N of M tracks" when a track has no reading at all', () => {
  const lanes = ws.lanesFromPoints([P('spotify', '2026-09-24', 10), P('spotify', '2026-10-01', 20)], 'r1');
  const w = ws.weeklyStreamsChange(lanes, { owners: ['r1', 'r2'] });
  assert.deepEqual(w.lifetimeTotal.tracks, { withReading: 1, total: 2 });
  assert.equal(reg.lifetimeLine(w.lifetimeTotal), '20 streams across 1 service, 1 of 2 tracks, through Oct 1');
});

test('history bucket combined names a platform read with no gain, and matches the headline (critic repro)', () => {
  const l = ws.lanesFromPoints([P('spotify', '2026-09-21', 100), P('spotify', '2026-09-28', 150), P('amazon', '2026-09-28', 40)], 'r1');
  const b0 = ws.weeklyGainHistory(l).get(0).combined;
  const head = ws.weeklyStreamsChange(l).combined;
  assert.deepEqual(b0.coverage, { n: 1, of: 2 });
  assert.deepEqual(b0.coverage, head.coverage);
  assert.equal(b0.everySpanIsWindow, true);
  assert.deepEqual(b0.excludedPlatforms.map((x) => [x.platform, x.reason]), [['amazon', 'first-reading']]);
  assert.deepEqual(head.excludedPlatforms.map((x) => [x.platform, x.reason]), [['amazon', 'first-reading']]);
  assert.equal(b0.excludedPlatforms[0].label, 'Amazon Music');
  assert.equal(b0.gain, head.gain);
});

test('history bucket combined: basis-changed, unconfirmed and too-recent platforms are named, never silently dropped', () => {
  const lanes = [
    { id: 'x|applemusic', owner: 'x', platform: 'applemusic', readings: [
      { day: '2026-09-14', at: '2026-09-14', value: 900, seg: 0 },
      { day: '2026-09-28', at: '2026-09-28', value: 500, seg: 1 },
    ] },
    { id: 'x|pandora', owner: 'x', platform: 'pandora', readings: [
      { day: '2026-09-20', at: '2026-09-20', value: 30, seg: 0 },
      { day: '2026-09-28', at: '2026-09-28', value: 30, seg: 0, pending: true, raw: 20 },
    ] },
    { id: 'x|amazon', owner: 'x', platform: 'amazon', readings: [
      { day: '2026-09-26', at: '2026-09-26', value: 10, seg: 0 },
      { day: '2026-09-28', at: '2026-09-28', value: 11, seg: 0 },
    ] },
    { id: 'x|spotify', owner: 'x', platform: 'spotify', readings: [
      { day: '2026-09-21', at: '2026-09-21', value: 100, seg: 0 },
      { day: '2026-09-28', at: '2026-09-28', value: 160, seg: 0 },
    ] },
  ];
  const head = ws.weeklyStreamsChange(lanes).combined;
  const b0 = ws.weeklyGainHistory(lanes).get(0).combined;
  const pairs = (c) => c.excludedPlatforms.map((x) => [x.platform, x.reason]).sort();
  assert.deepEqual(pairs(head), [['amazon', 'too-recent'], ['applemusic', 'basis-changed'], ['pandora', 'unconfirmed-drop']]);
  assert.deepEqual(pairs(b0), pairs(head));
  assert.deepEqual(b0.coverage, { n: 1, of: 4 });
  assert.deepEqual(b0.coverage, head.coverage);
  assert.equal(b0.gain, 60);
  assert.equal(head.gain, 60);
});

test('weekly cadence: bucket 0 combined equals the headline combined (gain, included, excluded, coverage)', () => {
  const pts = [];
  for (const [k, base, step] of [['spotify', 1000, 70], ['amazon', 200, 3], ['youtubemusic', 500, 10], ['pandora', 50, 0]]) {
    ['2026-09-07', '2026-09-14', '2026-09-21', '2026-09-28', '2026-10-05'].forEach((d, i) => pts.push(P(k, d, base + step * i)));
  }
  pts.push(P('soundcloud', '2026-10-05', 9));
  pts.sort((a, b) => (a.captured_at < b.captured_at ? -1 : a.captured_at > b.captured_at ? 1 : 0));
  const lanes = ws.lanesFromPoints(ws.normalizeCumulativeStreams(pts), 'r');
  const head = ws.weeklyStreamsChange(lanes).combined;
  const b0 = ws.weeklyGainHistory(lanes).get(0).combined;
  assert.equal(head.gain, 70 + 3 + 0, 'YouTube Music rounds its counts, so its +10 is left out (r19-a)');
  for (const k of ['gain', 'perWeek', 'spanRange', 'everySpanIsWindow', 'coverage']) assert.deepEqual(b0[k], head[k], k);
  assert.deepEqual(b0.includedPlatforms.slice().sort(), head.includedPlatforms.slice().sort());
  assert.deepEqual(b0.excludedPlatforms.map((x) => [x.platform, x.reason]), head.excludedPlatforms.map((x) => [x.platform, x.reason]));
});

test('a prior more than 3 × the window old is excluded and named prior-too-old, never a months-long "went up" (critic repro)', () => {
  const w = ws.weeklyStreamsChange([
    ...ws.lanesFromPoints([P('spotify', '2026-06-01', 0), P('spotify', '2026-10-01', 9000)], 'a'),
    ...ws.lanesFromPoints([P('amazon', '2026-09-24', 10), P('amazon', '2026-10-01', 20)], 'b'),
  ]);
  assert.equal(ws.MAX_SPAN_FACTOR, 3);
  assert.equal(w.combined.gain, 10);
  assert.deepEqual(w.combined.spanRange, { min: 7, max: 7 });
  assert.deepEqual(w.combined.excludedPlatforms.map((x) => [x.platform, x.reason]), [['spotify', 'prior-too-old']]);
  const sp = ws.platformWeek(w, 'spotify');
  assert.equal(sp.gain, null);
  assert.equal(sp.noGainReason, 'prior-too-old');
  assert.equal(sp.lifetime, 9000, 'lifetime is untouched');
  assert.deepEqual(w.priorTooOld, [{ platform: 'spotify', owner: 'a', date: '2026-10-01', priorDate: '2026-06-01', spanDays: 122 }]);
  // 21 days is still measured (Delia Marsh's Apple Music spans 15 days, Elias Thorne's 14).
  const ok = ws.weeklyStreamsChange(ws.lanesFromPoints([P('applemusic', '2026-09-10', 100), P('applemusic', '2026-10-01', 130)]));
  assert.deepEqual([ok.combined.gain, ok.combined.spanRange], [30, { min: 21, max: 21 }]);
});

test('rangeDays states the real date range when lanes end on different days (critic repro)', () => {
  const w = ws.weeklyStreamsChange([
    ...ws.lanesFromPoints([P('spotify', '2026-09-24', 100), P('spotify', '2026-10-01', 150)], 'A'),
    ...ws.lanesFromPoints([P('spotify', '2026-09-19', 10), P('spotify', '2026-09-26', 20)], 'B'),
  ]);
  const sp = ws.platformWeek(w, 'spotify');
  assert.deepEqual([sp.spanDays, sp.fromDate, sp.toDate, sp.rangeDays], [7, '2026-09-19', '2026-10-01', 12]);
  assert.equal(w.combined.rangeDays, 12);
  assert.equal(w.combined.breakdown[0].rangeDays, 12);
});

test('apple + applemusic: a restatement on one key is never differenced against the other key (lanesFromPoints)', () => {
  const lanes = ws.lanesFromPoints([
    P('apple', '2026-09-01', 1000, { basisSeg: 0 }),
    P('apple', '2026-09-04', 500, { basisSeg: 1 }),
    P('applemusic', '2026-09-11', 1100, { basisSeg: 0 }),
  ], 'rel');
  assert.equal(lanes.length, 1, 'one platform');
  assert.deepEqual(lanes[0].readings.map((r) => r.seg), ['apple#0', 'apple#1', 'applemusic#0']);
  const ap = ws.platformWeek(ws.weeklyStreamsChange(lanes), 'applemusic');
  assert.equal(ap.gain, null, 'no prior on the same counter and basis');
  assert.equal(ap.noGainReason, 'basis-changed');
  assert.equal(ap.lifetime, 1100);
  // Without any restatement the two keys are one counter, as before.
  const plain = ws.lanesFromPoints([P('apple', '2026-09-04', 500), P('applemusic', '2026-09-11', 530)], 'rel');
  assert.deepEqual(plain[0].readings.map((r) => r.seg), [0, 0]);
  assert.equal(ws.platformWeek(ws.weeklyStreamsChange(plain), 'apple').gain, 30);
});

test('apple + applemusic: two lanes of one owner merged by weeklyStreamsChange keep their seg numbering apart', () => {
  const laneA = { id: 'rel|apple', owner: 'rel', platform: 'apple', readings: [
    { day: '2026-09-01', at: '2026-09-01', value: 1000, seg: 0 },
    { day: '2026-09-04', at: '2026-09-04', value: 500, seg: 1 },
  ] };
  const laneB = { id: 'rel|applemusic', owner: 'rel', platform: 'applemusic', readings: [
    { day: '2026-09-11', at: '2026-09-11', value: 1100, seg: 0 },
  ] };
  const ap = ws.platformWeek(ws.weeklyStreamsChange([laneA, laneB]), 'applemusic');
  assert.equal(ap.gain, null);
  assert.equal(ap.lifetime, 1100);
  assert.deepEqual(ap.tracks, { read: 1, fresh: 1, measured: 0, total: 1 });
});

test('combinedLine / lifetimeLine: one wording of rule 4 for every surface', () => {
  assert.equal(reg.combinedLine({ gain: 3210, coverage: { n: 4, of: 5 }, spanRange: { min: 7, max: 9 } }),
    '+3,210 streams across 4 of 5 services, over 7–9 days');
  assert.equal(reg.combinedLine({ gain: 1, coverage: { n: 1, of: 1 }, spanRange: { min: 7, max: 7 } }),
    '+1 stream across 1 service, over 7 days');
  assert.equal(reg.combinedLine({ gain: 0, coverage: { n: 2, of: 2 }, spanRange: { min: 7, max: 7 } }),
    '+0 streams across 2 services, over 7 days', 'a measured flat week is a real 0');
  assert.equal(reg.combinedLine({ gain: null, coverage: { n: 0, of: 3 } }), null, 'no gain is never printed as 0');
  assert.equal(reg.combinedLine(ws.EMPTY_COMBINED), null);
  assert.equal(reg.lifetimeLine({ value: 381774, coverage: { n: 7, of: 7 }, tracks: { withReading: 11, total: 11 } }),
    '381,774 streams across 7 services', 'no data-through day given → none invented');
  assert.equal(reg.lifetimeLine(null), null);
});

// ── fixture-backed parity over both real artists ───────────────────────────

const FIXTURE = path.join(__dirname, '..', '.sa-work', 'fixtures', 'fixture-20261012.sqlite');
let DatabaseSync = null;
try { ({ DatabaseSync } = require('node:sqlite')); } catch (_) { DatabaseSync = null; }
const skipFixture = !DatabaseSync || !fs.existsSync(FIXTURE) ? 'fixture-20261012.sqlite or node:sqlite unavailable' : false;

function artistLanes(db, accountId) {
  const rows = db.prepare(`SELECT p.release_id, p.platform_key, p.captured_at, p.streams, p.source, p.payload_json
    FROM release_metric_points p JOIN releases r ON r.id = p.release_id
    WHERE r.account_id = ? AND p.streams IS NOT NULL ORDER BY p.captured_at, p.id`).all(accountId);
  const byRel = new Map();
  for (const r of rows) {
    if (!byRel.has(r.release_id)) byRel.set(r.release_id, []);
    byRel.get(r.release_id).push({ ...r });
  }
  const lanes = [];
  for (const [id, pts] of byRel) lanes.push(...ws.lanesFromPoints(ws.normalizeCumulativeStreams(pts), id));
  return lanes;
}

test('fixture parity: combined = sum of its breakdown; every platform is included or excluded exactly once', { skip: skipFixture }, () => {
  const db = new DatabaseSync(FIXTURE, { readOnly: true });
  try {
    const accounts = db.prepare('SELECT DISTINCT account_id FROM releases ORDER BY account_id').all().map((r) => r.account_id);
    const seen = {};
    for (const acct of accounts) {
      const w = ws.weeklyStreamsChange(artistLanes(db, acct));
      if (!w.perPlatform.length) continue;
      const c = w.combined;
      const inc = c.breakdown.filter((b) => b.included);
      assert.equal(c.gain, inc.reduce((a, b) => a + b.gain, 0), `${acct}: gain = Σ breakdown`);
      const named = [...c.includedPlatforms, ...c.excludedPlatforms.map((x) => x.platform)];
      assert.equal(new Set(named).size, named.length, 'no platform twice');
      assert.deepEqual(named.slice().sort(), w.perPlatform.map((p) => p.platform).sort(), 'every platform accounted for');
      assert.deepEqual(c.coverage, { n: c.includedPlatforms.length, of: w.perPlatform.length });
      assert.equal(w.lifetimeTotal.value, w.perPlatform.reduce((a, p) => a + (p.lifetime || 0), 0));
      assert.ok(!named.includes('apple'), 'apple folded into applemusic');
      for (const p of w.perPlatform) {
        assert.equal(p.tracks.read, w.perPlatform.find((q) => q.platform === p.platform).lanes.length + p.staleLanes.length);
        if (p.gain != null) assert.ok(p.spanMaxDays <= ws.MAX_SPAN_FACTOR * w.windowDays);
      }
      seen[acct] = { gain: c.gain, coverage: c.coverage, spanRange: c.spanRange, lifetime: w.lifetimeTotal.value };
    }
    // Delia Marsh (5e92973e…, 85 releases) and Elias Thorne (a622d8bb…, 11
    // releases) as of 2026-10-08 (fixture-20261012).
    assert.deepEqual(seen['5e92973e-6893-41d2-92bf-581659f7343e'],
      { gain: 8521, coverage: { n: 3, of: 3 }, spanRange: { min: 7, max: 15 }, lifetime: 4158212 }, 'Delia Marsh');
    assert.deepEqual(seen['a622d8bb-ad69-45db-a80e-7bb7b7547ce7'],
      { gain: 4842, coverage: { n: 6, of: 7 }, spanRange: { min: 7, max: 14 }, lifetime: 381774 },
      'Elias Thorne: lifetime includes SoundCloud (169) and Amazon (61) tracks last read before their window');
    assert.equal(reg.combinedLine(ws.weeklyStreamsChange(artistLanes(db, 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7')).combined),
      '\u2248\u2009+4,842 streams across 6 of 7 services, over 7–14 days, 5–11 of 11 tracks per service'); // YouTube Music is in the sum: ≈
  } finally {
    db.close();
  }
});
