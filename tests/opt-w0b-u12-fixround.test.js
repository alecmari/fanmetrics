'use strict';

// optimize-16 wave 0b, unit 0.12 — fix round (2026-09-25). Regressions for the
// verifier's findings against presentation/usual.js and usual-words.js:
//   1. an interleaved reading of another source (one 'rounded' read, a weekly
//      'unknown' backfill row) is a stray, never a "measure changed" claim —
//      Rule W, the usual and the jump window share ONE measure run;
//   2. "No measurable change" only below one rounding step (|Δ| < step), the
//      same cut-off as renderer/social/lib/passport-format.js describeChange;
//   3. §4.3's shared base date for cross-artist surfaces (sharedBaseDate +
//      opts.baseDate);
//   4. the strict source-family rule of audience-change.js is available, and
//      the difference it makes on the clone is pinned (open cross-unit call);
//   5. the ladder never contradicts the printed per-week change.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');

const U = require('../electron/v2/read-models/presentation/usual');
const W = require('../electron/v2/read-models/presentation/usual-words');
const { SERIES } = require('./opt-w0b-u12-fixtures.test.js');

const MINUS = '−';
const KERNEL = pathToFileURL(path.join(__dirname, '../renderer/social/lib/passport-format.js')).href;
const TWIN = pathToFileURL(path.join(__dirname, '../renderer/social/adapters/_shared/usual.js')).href;
const DAY = 86400000;
const dayOf = (d) => Math.round(Date.parse(d + 'T00:00:00Z') / DAY);

// ── 1. interleaved strays ───────────────────────────────────────────────────

test('u12 fix · Delia Facebook Aug 28: one "rounded" read on Aug 25 is a stray, not a measure change', () => {
  const { points, opts, words } = SERIES.deliaFacebook;
  const c = U.weeklyComparison(points, { ...opts, endDate: '2026-08-28' });
  assert.equal(c.ok, true);
  assert.equal(c.reason, null);
  assert.deepEqual([c.base.date, c.base.value, c.base.source, c.new.date, c.change], ['2026-08-22', 6610, 'og_likes', '2026-08-28', 1]);
  assert.equal(W.changeText(c, words), '+1 vs 6,610 · Aug 22');
  const c30 = U.weeklyComparison(points, { ...opts, endDate: '2026-08-30' });
  assert.deepEqual([c30.ok, c30.base.date, c30.change, c30.switch], [true, '2026-08-24', 0, null]);
  assert.ok(!/Not comparable|first reading/.test(W.changeText(c30, words)));
});

test('u12 fix · Elias Instagram May 25: interleaved weekly backfill rows do not break live capture', () => {
  const { points, opts, words } = SERIES.maxInstagram;
  const c = U.weeklyComparison(points, { ...opts, endDate: '2026-05-25' });
  assert.equal(c.ok, true);
  assert.deepEqual([c.base.date, c.base.value, c.base.source, c.days, c.change], ['2026-05-12', 27733, null, 13, -9]);
  assert.deepEqual([c.over, c.gap, c.gapDays], [true, true, 13]);
  assert.equal(W.changeText(c, words), `${MINUS}9 vs 27,733 · May 12, over 13 days (about ${MINUS}5 a week) (gap)`);
});

test('u12 fix · the Sep 21 Facebook switch is still a switch', () => {
  const k = U.weeklyComparison(SERIES.deliaFacebook.points, SERIES.deliaFacebook.opts);
  assert.deepEqual([k.ok, k.reason, k.switch.date, k.switch.sinceSwitch.change], [false, 'source_changed', '2026-09-21', -2]);
  const m = U.weeklyComparison(SERIES.maxFacebook.points, SERIES.maxFacebook.opts);
  assert.deepEqual([m.ok, m.reason, m.switch.date, m.switch.sinceSwitch], [false, 'source_changed', '2026-09-21', null]);
});

test('u12 fix · replaced and back: another measure holding the gap for > 14 days is a real switch', () => {
  const pts = [
    { date: '2026-08-01', value: 100, source: null },
    { date: '2026-08-05', value: 300, source: 'rounded' },
    { date: '2026-08-12', value: 300, source: 'rounded' },
    { date: '2026-08-19', value: 300, source: 'rounded' },
    { date: '2026-08-20', value: 110, source: null },
    { date: '2026-08-22', value: 112, source: null },
  ];
  const c = U.weeklyComparison(pts, { kind: 'audience' });
  assert.deepEqual([c.ok, c.reason, c.switch.date, c.switch.sinceSwitch.change], [false, 'source_changed', '2026-08-20', 2]);
  // The same shape with the old measure back inside 14 days is a stray.
  const near = [
    { date: '2026-08-10', value: 100, source: null },
    { date: '2026-08-14', value: 300, source: 'rounded' },
    { date: '2026-08-20', value: 110, source: null },
  ];
  const n = U.weeklyComparison(near, { kind: 'audience' });
  assert.deepEqual([n.ok, n.base.date, n.change], [true, '2026-08-10', 10]);
});

test('u12 fix · invariant over every clone series and every end date: one measure run for Rule W, usual and jump', () => {
  let checked = 0;
  for (const name of Object.keys(SERIES)) {
    const { points, opts } = SERIES[name];
    const fam = (p) => (opts.family || U.sourceFamily)(p);
    const dates = Array.from(new Set(points.map((p) => p.date))).sort();
    for (const endDate of dates) {
      const o = { ...opts, endDate };
      const { list } = U.prepareReadings(points, o);
      if (!list.length) continue;
      const nw = list[list.length - 1];
      const c = U.weeklyComparison(points, o);
      if (c.ok) {
        assert.equal(c.base.family, c.new.family, `${name} ${endDate}: base shares new's source family`);
        assert.ok(dayOf(c.new.date) - dayOf(c.base.date) >= 6, `${name} ${endDate}: base at least 6 days back`);
      } else if (c.switch) {
        // No reading of new's measure could have been the base: none in
        // [switch − 14 days, new − 6 days].
        const lo = dayOf(c.switch.date) - 14;
        const hi = nw.day - 6;
        const bad = list.filter((r) => r.family === nw.family && r.method === nw.method && r.window === nw.window
          && r.day >= lo && r.day <= hi && r.date !== c.switch.date);
        assert.deepEqual(bad.map((r) => r.date), [], `${name} ${endDate}: a switch claim with a same-measure base available`);
      }
      const u = U.usualFor(points, o);
      for (const h of u.hops) {
        const from = list.find((r) => r.date === h.from);
        const to = list.find((r) => r.date === h.to);
        assert.equal(from.family, nw.family, `${name} ${endDate}: hop ${h.from} is new's measure`);
        assert.equal(to.family, nw.family, `${name} ${endDate}: hop ${h.to} is new's measure`);
      }
      const jc = U.jumpCheck(points, o);
      if (jc.base90) assert.equal(jc.base90.family, nw.family, `${name} ${endDate}: 90-day base is new's measure`);
      assert.equal(fam(points.find((p) => p.date === nw.date)), nw.family);
      checked += 1;
    }
  }
  assert.ok(checked > 250, `checked ${checked} end dates`);
});

// ── 2. one rounding step is a measurable change ─────────────────────────────

test('u12 fix · Elias YouTube Aug 5 → Aug 11 (6,260 → 6,270, step 10) is "≈ +10", as the format kernel says', async () => {
  const { points, opts, words } = SERIES.maxYouTube;
  const c = U.weeklyComparison(points, { ...opts, endDate: '2026-08-11' });
  assert.deepEqual([c.base.date, c.base.value, c.new.value, c.new.step, c.change], ['2026-08-05', 6260, 6270, 10, 10]);
  assert.equal(c.withinRounding, false);
  // 2026-09-25 optimize-16 w1c: a display-rounded base carries ≈ like the change (one reading, one mark).
  assert.equal(W.changeText(c, words), '≈\u2009+10 vs ≈\u20096,260 · Aug 5');
  assert.equal(U.comparePassport(points, { ...opts, endDate: '2026-08-11' }).reason, null);
  const K = await import(KERNEL);
  const k = K.describeChange({ from: 6260, to: 6270, rounded: true, step: 10 });
  assert.notEqual(k.kind, 'unmeasurable');
  assert.equal(k.delta, c.change);
  // Below one step both say "no measurable change".
  const same = U.weeklyComparison([{ date: '2026-08-05', value: 6260 }, { date: '2026-08-11', value: 6260 }], { rounding: 'sig3' });
  assert.equal(same.withinRounding, true);
  assert.equal(K.describeChange({ from: 6260, to: 6260, rounded: true, step: 10 }).kind, 'unmeasurable');
});

test('u12 fix · the cut-off agrees with describeChange for every step multiple, both signs', async () => {
  const K = await import(KERNEL);
  for (const step of [10, 100, 1000]) {
    for (const d of [-2 * step, -step, -step + 1, 0, step - 1, step, 2 * step]) {
      const from = 50 * step;
      const c = U.weeklyComparison([{ date: '2026-09-01', value: from, step }, { date: '2026-09-08', value: from + d, step }], {});
      const k = K.describeChange({ from, to: from + d, rounded: true, step });
      assert.equal(c.withinRounding, k.kind === 'unmeasurable', `step ${step}, Δ ${d}`);
    }
  }
});

test('u12 fix · lane totals: no measurable change only when no lane moved a full step', () => {
  const lane = (date, a, b) => ({ date, value: a + b, parts: { x: { value: a, step: 1000 }, y: { value: b, step: 1000 } } });
  const quiet = U.weeklyComparison([lane('2026-09-01', 12000, 5000), lane('2026-09-08', 12000, 5000)], { kind: 'cumulative' });
  assert.equal(quiet.withinRounding, true);
  const step = U.weeklyComparison([lane('2026-09-01', 12000, 5000), lane('2026-09-08', 13000, 5000)], { kind: 'cumulative' });
  assert.equal(step.withinRounding, false);
  const ytm = U.weeklyComparison(SERIES.deliaYouTubeMusic.points, SERIES.deliaYouTubeMusic.opts);
  assert.equal(ytm.withinRounding, false, 'Delia YouTube Music: 9 exact plays moved');
});

test('u12 fix · "smaller than the rounding" needs every hop within a step AND a usual under one step', () => {
  const yt = U.usualFor(SERIES.maxYouTube.points, SERIES.maxYouTube.opts);
  assert.deepEqual([yt.allWithinStep, yt.step], [true, 10]);
  // A steady +1 step every week is a measurable +10 a week, not "smaller than rounding".
  const steady = [];
  for (let w = 0; w <= 9; w += 1) {
    steady.push({ date: new Date(Date.UTC(2026, 6, 6) + w * 7 * DAY).toISOString().slice(0, 10), value: 6200 + 10 * w });
  }
  const s = U.usualFor(steady, { kind: 'audience', rounding: 'sig3' });
  assert.equal(s.ok, true);
  assert.equal(s.median, 10);
  assert.equal(s.allWithinStep, false);
  assert.equal(W.usualSentence(s, { platform: 'youtube' }).startsWith('A usual week is about +10'), true);
});

// ── 3. one shared base date across artists ──────────────────────────────────

test('u12 fix · sharedBaseDate: the latest day on or before the window start both artists have', () => {
  const members = [
    { key: 'max', points: SERIES.maxSpotifyListeners.points },
    { key: 'delia', points: SERIES.deliaSpotifyListeners.points },
  ];
  const sb = U.sharedBaseDate(members, '2026-09-14', { kind: 'rolling', window: '28d' });
  // Elias has Aug 30, Sep 6, Sep 12; Delia Aug 30, Sep 7, Sep 12, Sep 13 → Sep 12.
  assert.deepEqual([sb.ok, sb.date, sb.members, sb.excluded], [true, '2026-09-12', ['max', 'delia'], []]);
  for (const m of members) {
    const c = U.weeklyComparison(m.points, { kind: 'rolling', window: '28d', baseDate: sb.date });
    assert.equal(c.ok, true);
    assert.equal(c.basis, 'shared');
    assert.equal(c.base.date, '2026-09-12', `${m.key} is measured from the shared day`);
    assert.equal(c.baseLagDays, 0);
  }
  const p = U.comparePassport(members[0].points, { kind: 'rolling', window: '28d', baseDate: sb.date });
  assert.deepEqual([p.basis, p.from.date], ['shared', '2026-09-12']);
  assert.equal(U.comparePassport(members[0].points, { kind: 'rolling', window: '28d' }).basis, 'weekly');
});

test('u12 fix · sharedBaseDate never lets one switched or new artist move everyone else', () => {
  const fb = [
    { key: 'delia', points: SERIES.deliaFacebook.points },
    { key: 'max', points: SERIES.maxFacebook.points },
  ];
  const before = U.sharedBaseDate(fb, '2026-09-14', { kind: 'audience' });
  assert.equal(before.ok, false);
  assert.equal(before.reason, 'no_members');
  assert.deepEqual(before.excluded, [
    { key: 'delia', reason: 'measure_changed', switchDate: '2026-09-21' },
    { key: 'max', reason: 'measure_changed', switchDate: '2026-09-21' },
  ]);
  const after = U.sharedBaseDate(fb, '2026-09-22', { kind: 'audience' });
  assert.deepEqual([after.ok, after.date], [true, '2026-09-21']);
  const k = U.weeklyComparison(SERIES.deliaFacebook.points, { kind: 'audience', baseDate: after.date });
  assert.deepEqual([k.ok, k.base.date, k.change], [true, '2026-09-21', -2]);
  const m = U.weeklyComparison(SERIES.maxFacebook.points, { kind: 'audience', baseDate: after.date });
  assert.deepEqual([m.ok, m.reason], [false, 'source_changed'], 'Elias has only one reading of the new measure');
  // An artist with no reading by the window start is listed, not silently used.
  const mixed = U.sharedBaseDate([
    { key: 'max', points: SERIES.maxInstagram.points },
    { key: 'late', points: [{ date: '2026-09-20', value: 5 }, { date: '2026-09-21', value: 6 }] },
    { key: 'empty', points: [{ date: '2026-09-01', value: null }] },
  ], '2026-09-14', { kind: 'audience' });
  assert.deepEqual([mixed.ok, mixed.date, mixed.members], [true, '2026-09-14', ['max']]);
  assert.deepEqual(mixed.excluded.map((e) => [e.key, e.reason]), [['late', 'too_little_history'], ['empty', 'no_readings']]);
  assert.equal(U.sharedBaseDate(fb, 'not a date').reason, 'no_window');
});

test('u12 fix · a shared base older than the shared day by > 10 days is marked as a gap', () => {
  const c = U.weeklyComparison([{ date: '2026-08-01', value: 100 }, { date: '2026-09-20', value: 150 }], { baseDate: '2026-08-20' });
  assert.deepEqual([c.ok, c.basis, c.base.date, c.baseLagDays, c.gap, c.gapDays], [true, 'shared', '2026-08-01', 19, true, 19]);
});

// ── 4. the source-family rule is an open cross-unit call ────────────────────

test('u12 fix · strictSourceFamily is audience-change.js\'s rule; on the clone it halves Elias Instagram\'s history', () => {
  assert.equal(U.strictSourceFamily({ source: null }), 'untagged');
  assert.equal(U.strictSourceFamily({}), 'untagged');
  assert.equal(U.strictSourceFamily({ source: 'exact' }), 'exact');
  assert.equal(U.strictSourceFamily({ source: 'unknown' }), 'unknown');
  const { points, opts } = SERIES.maxInstagram;
  const merged = U.usualFor(points, opts);
  const strict = U.usualFor(points, { ...opts, family: U.strictSourceFamily });
  assert.deepEqual([merged.k, Math.round(merged.median)], [8, 18], '§4.4 pins +18 over 8 weeks');
  assert.equal(strict.k, 4, 'strict: only the weeks since the Aug 11 relabel');
  assert.notEqual(Math.round(strict.median), 18);
});

// ── parity of the new surface ───────────────────────────────────────────────

test('u12 fix · the renderer twin gives the same answers for the new cases', async () => {
  const R = await import(TWIN);
  const cases = [
    [SERIES.deliaFacebook, { endDate: '2026-08-28' }],
    [SERIES.maxInstagram, { endDate: '2026-05-25' }],
    [SERIES.maxYouTube, { endDate: '2026-08-11' }],
    [SERIES.maxSpotifyListeners, { baseDate: '2026-09-12' }],
  ];
  for (const [s, extra] of cases) {
    const o = { ...s.opts, ...extra };
    assert.deepEqual(R.weeklyComparison(s.points, o), U.weeklyComparison(s.points, o));
    assert.equal(R.changeText(R.weeklyComparison(s.points, o), s.words), W.changeText(U.weeklyComparison(s.points, o), s.words));
  }
  const members = [{ key: 'a', points: SERIES.maxSpotifyListeners.points }, { key: 'b', points: SERIES.deliaSpotifyListeners.points }];
  assert.deepEqual(R.sharedBaseDate(members, '2026-09-14', { kind: 'rolling', window: '28d' }),
    U.sharedBaseDate(members, '2026-09-14', { kind: 'rolling', window: '28d' }));
  assert.equal(R.strictSourceFamily({ source: null }), 'untagged');
});
