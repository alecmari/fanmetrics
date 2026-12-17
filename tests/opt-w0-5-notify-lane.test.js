'use strict';

// ---------------------------------------------------------------------------
// optimize-16 wave 0 · unit 0.5 — the notify lane applies the presentation
// rules BEFORE it hands out seats (gap2-01, gap2-02, gap2-v2,
// today-capture-gaps-false, today-ytm-rounding-artifacts,
// today-risers-materiality).
//
// Fixtures are the owner's REAL rows from the cloned profile (2026-09-25):
//   · Elias Thorne's YouTube Music stream readings Aug 24 → Sep 21 2026, all ten
//     songs, as stored (api source, 100-step rounding at and above 1,000);
//   · Pantomime' real sustained-rise evidence (12/wk vs 3.79 baseline);
//   · Amber Signal's real 992 → 1,000 crossing;
//   · Paper Lanterns on Spotify: CSV imports to Jun 2, a manual point on
//     Jun 16 (58,110), then passive `last_28_days` captures to Sep 20 (69,263)
//     — the rows the staleness detector cannot see, which make its "no new
//     streams capture since Jun 16" false for the song.
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');

const { loadFindings } = require('../electron/v2/read-models/findings-read-model');
const P = require('../electron/v2/read-models/presentation/findings');
const fmt = require('../electron/menubar/format');

const {
  freshDb, seedCaptures, seedAwaiting, AWAIT_TITLE, rec, tup, publish, staleCrossing, LADDER_EV, RISE_EV, M, ACCT, YTM,
} = require('./helpers/opt-w0-5-fixture');

// ── 1 · THE LANE TEST ───────────────────────────────────────────────────────

test('LANE: 3 stale crossings ahead of 1 fresh material rise — the rise gets a seat', () => {
  const db = freshDb();
  seedCaptures(db);
  const rows = [
    // The real starvers: Spotify crossings from Mar 2025, Apr 2025, May 2026.
    staleCrossing('fp-check', 0, 'Watch the Clock', '2025-03-25'),
    staleCrossing('fp-over', 1, 'The Daydreamer', '2025-04-14'),
    staleCrossing('fp-sept', 2, 'September (feat. Ava Lindqvist)', '2026-05-18'),
    // A fresh rise on Middle of Nowhere: 60/wk against a usual 10 is +50/wk on
    // an artist doing 350 YouTube Music streams a week — 14%, material.
    {
      record: rec('fp-rise', 3, 'notify', RISE_EV(60, 10)),
      tuple: tup('fp-rise', 'cusum-quiet-gainer', 'Middle of Nowhere', 'youtubemusic', 'streams:youtubemusic',
        '2026-08-31', '2026-09-21', 'up'),
    },
  ];
  const out = publish(db, rows);
  assert.equal(out.ok, true, out.reason);
  const by = new Map(out.decisions.map((d) => [d.identityFp, d]));
  assert.equal(by.get('fp-rise').presentedTier, 'notify', 'the fresh rise is seated');
  for (const fp of ['fp-check', 'fp-over', 'fp-sept']) {
    assert.equal(by.get(fp).presentedTier, 'badge', fp + ' is too old to interrupt');
    assert.equal(by.get(fp).laneReason, 'aged');
    assert.equal(by.get(fp).firstNotifiedGeneration, null, 'an aged row never consumed a seat');
  }
  // The persisted row obeys 046's CHECK: a presentation reason is not stored.
  const stored = db.prepare('SELECT presented_tier, demotion_reason FROM finding_notifications WHERE identity_fp = ?').get('fp-check');
  assert.deepEqual({ ...stored }, { presented_tier: 'badge', demotion_reason: null });

  // The read model publishes the same plan, and the menu bar reads that flag.
  const vm = loadFindings(ACCT, { db });
  assert.equal(vm.clock, '2026-09-21', 'the clock is the artist\'s newest capture day');
  assert.equal(vm.bellCount, 1);
  const bell = fmt.bellRows(vm);
  assert.deepEqual(bell.map((f) => f.identityFp), ['fp-rise']);
  assert.equal(fmt.findingSentence(bell[0], 2026), bell[0].presentation.sentence,
    'the notification prints the read model\'s sentence');
  assert.match(bell[0].presentation.sentence,
    /^“Middle of Nowhere” ran above its usual streams on YouTube Music for 2 weeks: 60 a week against a usual 10, an extra 14% of the artist’s weekly YouTube Music streams \(Aug 31 → Sep 21\)$/);
  db.close();
});

// ── 2 · YouTube Music precision ─────────────────────────────────────────────

// 2026-09-25 optimize-16 w0r (repair round r5): a rounded crossing is held
// back only until a later reading confirms it. Amber Signal's REAL series reads
// 1,000 on Aug 31, then 1,000, 1,000 and 1,100 — the rung is established, so
// the crossing is real (was: a permanent "reached about" rounding step).
test('PRECISION: Amber Signal 992 → 1,000 on YouTube Music counts once later readings stay at or above 1,000', () => {
  const db = freshDb();
  seedCaptures(db);
  const out = publish(db, [{
    record: rec('fp-gl', 0, 'notify', LADDER_EV(1000, 992, 1000)),
    tuple: tup('fp-gl', 'milestone-ladder', 'Amber Signal', 'youtubemusic', 'streams:youtubemusic',
      '2026-08-25', '2026-08-31', 'up', M(1000)),
  }]);
  assert.equal(out.ok, true, out.reason);
  assert.equal(out.decisions[0].presentedTier, 'notify');
  assert.equal(out.decisions[0].laneReason, null);
  const vm = loadFindings(ACCT, { db });
  const p = vm.findings[0].presentation;
  assert.equal(p.bell, true);
  assert.equal(p.rounded, null);
  // 2026-09-25 optimize-16 w0r fix round: the repeated 1,000 readings (Sep 8,
  // Sep 14) cannot establish a rung a rounded 1,000 may sit under; Sep 21's
  // 1,100 (a full 100 step past it) does, and is the reading named.
  assert.deepEqual(p.confirmation, { state: 'confirmed', stepUnits: 100, day: '2026-09-21', valueUnits: 1100 });
  assert.equal(p.headline, '“Amber Signal” crossed 1,000 streams on YouTube Music, confirmed by the Sep 21 reading of 1,100');
  assert.ok(!/reading 1,000/.test(p.sentence), '"reading 1,000" repeated the rung and is gone');
  db.close();
});

test('PRECISION: a rounded crossing on the NEWEST reading is one unconfirmed step — held back, awaiting confirmation', () => {
  const db = freshDb();
  seedCaptures(db);
  seedAwaiting(db);
  const out = publish(db, [{
    record: rec('fp-aw', 0, 'notify', LADDER_EV(2000, 1950, 2000)),
    tuple: tup('fp-aw', 'milestone-ladder', AWAIT_TITLE, 'youtubemusic', 'streams:youtubemusic',
      '2026-09-14', '2026-09-21', 'up', M(2000)),
  }]);
  assert.equal(out.ok, true, out.reason);
  assert.equal(out.decisions[0].presentedTier, 'badge');
  assert.equal(out.decisions[0].laneReason, 'rounding-step');
  const vm = loadFindings(ACCT, { db });
  const p = vm.findings[0].presentation;
  assert.equal(p.bell, false);
  // 2026-09-25 optimize-16 w0r fix round: the shape also carries the reading
  // that confirmed it (`valueUnits`), null while awaiting.
  assert.deepEqual(p.confirmation, { state: 'awaiting', stepUnits: 100, day: null, valueUnits: null });
  assert.equal(p.headline, '“Awaiting Song” reached about 2,000 streams on YouTube Music, which rounds to the nearest 100; '
    + 'awaiting confirmation from a later reading');
  db.close();
});

test('PRECISION: a later reading that falls back under the rung does not confirm it', () => {
  const ctx = P.buildContext({
    clock: '2026-09-28',
    points: [
      { release_id: 'r', title: 'W', platform_key: 'youtubemusic', day: '2026-09-14', streams: 1950, source: 'api', period: null },
      { release_id: 'r', title: 'W', platform_key: 'youtubemusic', day: '2026-09-21', streams: 2000, source: 'api', period: null },
      { release_id: 'r', title: 'W', platform_key: 'youtubemusic', day: '2026-09-28', streams: 1900, source: 'api', period: null },
      // A rolling-window capture never confirms a running-total rung.
      { release_id: 'r', title: 'W', platform_key: 'youtubemusic', day: '2026-09-27', streams: 5000, source: 'passive', period: 'l28' },
    ],
  });
  const f = P.flatten({
    identityFp: 'w', tier: 'notify', status: 'active', window: { start: '2026-09-14', end: '2026-09-21' },
    evidence: LADDER_EV(2000, 1950, 2000),
    address: { detectorId: 'milestone-ladder', entity: 'W', platform: 'youtubemusic', metric: 'streams:youtubemusic', direction: 'up', qualifier: M(2000) },
  });
  assert.deepEqual(P.confirmation(f, ctx), { state: 'awaiting', stepUnits: 100n, day: null, valueUnits: null }); // 2026-09-25 w0r: + valueUnits
  assert.deepEqual(P.rounding(f, ctx), { stepUnits: 100n });
});

test('PRECISION: a crossing a full step past the rung is real (1,100 past 1,000)', () => {
  const f = P.flatten({
    identityFp: 'x', tier: 'notify', status: 'active', window: { start: '2026-09-14', end: '2026-09-21' },
    evidence: LADDER_EV(1000, 1000, 1100),
    address: { detectorId: 'milestone-ladder', entity: 'Watch the Clock', platform: 'youtubemusic', metric: 'streams:youtubemusic', direction: 'up', qualifier: M(1000) },
  });
  assert.equal(P.rounding(f, null), null);
});

// ── 3 · materiality ─────────────────────────────────────────────────────────

test('MATERIALITY: Pantomime 12/wk vs 3.79 is 2% of Elias\'s YouTube Music week — findable, never an alert', () => {
  const db = freshDb();
  seedCaptures(db);
  // Pantomime' REAL evidence from the clone roster.
  const pantomime = [
    { k: 'cusumMicros', vMicros: '24387501' }, { k: 'decisionIntervalMicros', vMicros: '8366664' },
    { k: 'slackMicros', vMicros: '1045833' }, { k: 'weeklyDeltaMicros', vMicros: '12000000' },
    { k: 'baselineMedianMicros', vMicros: '3791666' }, { k: 'baselineMadMicros', vMicros: '2091666' },
    { k: 'baselineSpreadMicros', vMicros: '2091666' }, { k: 'baselineSampleCount', vMicros: '12' },
    { k: 'nonZeroBaselineCount', vMicros: '11' }, { k: 'sustainedWeeksCount', vMicros: '2' },
    { k: 'cadenceDays', vMicros: '7' },
  ];
  const out = publish(db, [
    {
      record: rec('fp-pantomime', 0, 'notify', pantomime),
      tuple: tup('fp-pantomime', 'cusum-quiet-gainer', 'Pantomime', 'youtubemusic', 'streams:youtubemusic', '2026-09-07', '2026-09-21', 'up'),
    },
    {
      record: rec('fp-eob', 1, 'notify', RISE_EV(60, 10)),
      tuple: tup('fp-eob', 'cusum-quiet-gainer', 'Middle of Nowhere', 'youtubemusic', 'streams:youtubemusic', '2026-08-31', '2026-09-21', 'up'),
    },
  ]);
  const by = new Map(out.decisions.map((d) => [d.identityFp, d]));
  assert.equal(by.get('fp-pantomime').presentedTier, 'badge');
  assert.equal(by.get('fp-pantomime').laneReason, 'immaterial');
  assert.equal(by.get('fp-eob').presentedTier, 'notify');

  const vm = loadFindings(ACCT, { db });
  const ch = vm.findings.find((f) => f.identityFp === 'fp-pantomime').presentation;
  // Artist YTM week, Aug 31 → Sep 21 (real): 14,744 → 15,794 over 21 days = 350/wk.
  assert.equal(ch.shareText, '2%');
  assert.equal(ch.material, false);
  assert.equal(ch.recent, true);
  db.close();
});

test('MATERIALITY: the artist\'s week is summed within ONE platform and a missing reading is absent', () => {
  const ctx = P.buildContext({
    clock: '2026-09-21',
    points: [
      { release_id: 'a', title: 'A', platform_key: 'youtubemusic', day: '2026-08-31', streams: 100, source: 'api', period: null },
      { release_id: 'a', title: 'A', platform_key: 'youtubemusic', day: '2026-09-21', streams: 130, source: 'api', period: null },
      // Only one reading in the window: absent from the sum, not a zero.
      { release_id: 'b', title: 'B', platform_key: 'youtubemusic', day: '2026-09-21', streams: 999, source: 'api', period: null },
      // Another platform never joins the YouTube Music week.
      { release_id: 'a', title: 'A', platform_key: 'spotify', day: '2026-08-31', streams: 1000, source: 'imported', period: null },
      { release_id: 'a', title: 'A', platform_key: 'spotify', day: '2026-09-21', streams: 9000, source: 'imported', period: null },
    ],
  });
  assert.equal(P.artistWeeklyMicros(ctx, 'youtubemusic', '2026-08-31', '2026-09-21'), 10000000n, '30 over 21 days = 10/wk');
  assert.equal(P.artistWeeklyMicros(ctx, 'amazon', '2026-08-31', '2026-09-21'), null, 'no readings → absent');
});

// ── 4 · capture gaps per lane ───────────────────────────────────────────────

test('LANE GAPS: Paper Lanterns on Spotify is a stopped import lane, not a song gap (passive to Sep 20)', () => {
  const db = freshDb();
  seedCaptures(db);
  // The REAL staleness evidence from the clone roster (day counts are whole units).
  const ev = [
    { k: 'medianCadenceDays', vMicros: '7' }, { k: 'thresholdDays', vMicros: '21' },
    { k: 'observedGapDays', vMicros: '97' }, { k: 'cadenceSampleCount', vMicros: '28' },
    { k: 'lastValueMicros', vMicros: '58110000000' },
  ];
  const out = publish(db, [{
    record: rec('fp-ctm', 0, 'notify', ev),
    tuple: tup('fp-ctm', 'relative-staleness', 'Paper Lanterns', 'spotify', 'streams:spotify', '2026-06-16', '2026-07-08', 'n/a'),
  }]);
  assert.equal(out.decisions[0].presentedTier, 'log');
  assert.equal(out.decisions[0].laneReason, 'covered-by-another-lane');
  const vm = loadFindings(ACCT, { db });
  const p = vm.findings[0].presentation;
  assert.equal(p.bell, false);
  assert.deepEqual(
    { covered: p.lane.covered, lastDay: p.lane.lastDay, lastSource: p.lane.lastSource, newestDay: p.lane.newestDay, newestSource: p.lane.newestSource },
    { covered: true, lastDay: '2026-06-16', lastSource: 'manual', newestDay: '2026-09-20', newestSource: 'passive' },
  );
  // 2026-09-25 optimize-16 w0 fix round: the continuing captures are on
  // another BASIS (rolling 28-day), and the sentence names it.
  assert.equal(p.lane.newestPeriod, 'last_28_days');
  assert.equal(p.sentence, '“Paper Lanterns” on Spotify: stream totals stopped after Jun 16; rolling 28-day captures continue (through Sep 20)');
  db.close();
});

test('LANE GAPS: ten songs on one open lane take ONE seat, and the gap is never aged', () => {
  const db = freshDb();
  seedCaptures(db);
  const titles = Object.keys(YTM);
  const ev = [
    { k: 'medianCadenceDays', vMicros: '7' }, { k: 'thresholdDays', vMicros: '21' },
    { k: 'observedGapDays', vMicros: '119' }, { k: 'cadenceSampleCount', vMicros: '25' },
  ];
  const rows = titles.map((t, i) => ({
    record: rec('fp-yt-' + i, i, 'notify', ev),
    // YouTube (video) streams: imports ended May 25; nothing else writes that lane.
    tuple: tup('fp-yt-' + i, 'relative-staleness', t, 'youtube', 'streams:youtube', '2026-05-25', '2026-06-16', 'n/a'),
  }));
  const out = publish(db, rows);
  const seated = out.decisions.filter((d) => d.presentedTier === 'notify');
  assert.equal(seated.length, 1, 'one seat for the lane, not ten');
  assert.equal(out.decisions.filter((d) => d.laneReason === 'entity-seat').length, 9);
  assert.equal(out.decisions.filter((d) => d.laneReason === 'aged').length, 0,
    'an open gap is current: its window end (the threshold day) does not creep');
  const vm = loadFindings(ACCT, { db });
  assert.equal(vm.findings[0].presentation.subject, 'lane:youtube:streams');
  assert.equal(vm.findings[0].presentation.sentence, '“Pantomime” on YouTube: no new streams capture since May 25 (119 days)');
  db.close();
});

// ── 5 · suppressed ──────────────────────────────────────────────────────────

test('SUPPRESSED: a suppressed fresh finding never takes a seat or reaches the bell', () => {
  const db = freshDb();
  seedCaptures(db);
  const r = rec('fp-sup', 0, 'notify', RISE_EV(60, 10), 'suppressed');
  const out = publish(db, [
    { record: r, tuple: tup('fp-sup', 'cusum-quiet-gainer', 'Marlow', 'youtubemusic', 'streams:youtubemusic', '2026-08-31', '2026-09-21', 'up') },
    {
      record: rec('fp-eob', 1, 'notify', RISE_EV(60, 10)),
      tuple: tup('fp-eob', 'cusum-quiet-gainer', 'Middle of Nowhere', 'youtubemusic', 'streams:youtubemusic', '2026-08-31', '2026-09-21', 'up'),
    },
  ]);
  const by = new Map(out.decisions.map((d) => [d.identityFp, d]));
  assert.equal(by.get('fp-sup').presentedTier, 'log');
  assert.equal(by.get('fp-eob').presentedTier, 'notify');
  db.close();
});

// ── 6 · rank by materiality ─────────────────────────────────────────────────

test('RANK: among rises in contention, the larger share seats first (the budget goes to what matters)', () => {
  const rows = [];
  const ctxPoints = [];
  // One platform, 4 songs, artist week 1,000/wk.
  ['A', 'B', 'C', 'D'].forEach((t, i) => {
    ctxPoints.push({ release_id: t, title: t, platform_key: 'spotify', day: '2026-09-07', streams: 1000, source: 'imported', period: null });
    ctxPoints.push({ release_id: t, title: t, platform_key: 'spotify', day: '2026-09-21', streams: 1500, source: 'imported', period: null });
    // lifts: A 150 (15%), B 400 (40%), C 110 (11%), D 300 (30%)
    const lift = [150, 400, 110, 300][i];
    rows.push({
      identityFp: 'fp-' + t, tier: 'notify', status: 'active', window: { start: '2026-09-07', end: '2026-09-21' },
      evidence: RISE_EV(lift + 10, 10),
      address: { detectorId: 'cusum-quiet-gainer', entity: t, platform: 'spotify', metric: 'streams:spotify', direction: 'up', qualifier: '' },
    });
  });
  const ctx = P.buildContext({ clock: '2026-09-21', points: ctxPoints });
  const plan = P.planLane(rows, { ctx, generation: 1, entityOf: (fp) => fp.slice(3) });
  const seated = plan.filter((d) => d.presentedTier === 'notify').map((d) => d.identityFp);
  assert.deepEqual(seated.sort(), ['fp-A', 'fp-B', 'fp-D'], 'C (11%) is the one left on budget');
  assert.equal(plan[2].laneReason, 'budget');
});

// ── 7 · counts are whole units ──────────────────────────────────────────────

test('EVIDENCE: day and week counts are whole units, micros keys are micros', () => {
  const f = { evidence: [{ k: 'observedGapDays', vMicros: '97' }, { k: 'lastValueMicros', vMicros: '58110000000' }] };
  assert.equal(P.evCount(f, 'observedGapDays'), 97n);
  assert.equal(P.evCount(f, 'lastValueMicros'), 58110n);
});
