'use strict';

// opt-w0bi-audience-family.test.js — optimize-16 wave 0b integration (w0bi,
// 2026-09-25): ONE source-family rule for the two canonical helpers.
//
// Orchestrator decision (DATA-BLUEPRINT F1, "stamping began is not a source
// change"): an untagged reading followed by 'exact' from the same collector is
// one family. presentation/audience-change.js (unit 0.3) and its renderer twin
// adopt usual.js's `sourceFamily` (unit 0.12) AND its measure run: an
// interleaved other-family reading is a stray, and other-family readings
// spanning more than 14 days end the run (the instrument was replaced and
// came back). A real switch — og_likes → exact, 'unknown' → a live capture —
// still breaks in both.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const U = require(path.join(ROOT, 'electron/v2/read-models/presentation/usual.js'));
const AC = require(path.join(ROOT, 'electron/v2/read-models/presentation/audience-change.js'));
const TWIN_PATH = path.join(ROOT, 'renderer/social/adapters/_shared/audience-change.js');
const { SERIES } = require('./opt-w0b-u12-fixtures.test.js');

const pts = (rows) => rows.map(([date, value, source]) => (source === undefined ? { date, value } : { date, value, source }));

const PROBES = [
  {}, { source: undefined }, { source: null }, { source: '' }, { source: 5 }, { source: 'exact' },
  { source: 'rounded' }, { source: 'og_likes' }, { source: 'unknown' }, null,
];

test('w0bi family · audience-change, its twin and usual.js use one sourceFamily', async () => {
  const TWIN = await import(TWIN_PATH);
  for (const p of PROBES) {
    assert.equal(AC.sourceFamily(p), U.sourceFamily(p), JSON.stringify(p));
    assert.equal(TWIN.sourceFamily(p), U.sourceFamily(p), JSON.stringify(p));
  }
  assert.equal(AC.sourceFamily({ source: null }), AC.sourceFamily({ source: 'exact' }), 'stamping began is not a source change');
  assert.notEqual(AC.sourceFamily({ source: 'og_likes' }), AC.sourceFamily({ source: 'exact' }));
  assert.notEqual(AC.sourceFamily({ source: 'unknown' }), AC.sourceFamily({ source: null }));
  assert.equal(AC.RUN_BREAK_DAYS, U.USUAL_RULES.HOP_MAX_DAYS);
});

test('w0bi family · the two helpers agree on every clone series at every end date (Rule W ≡ at-or-before 6 days)', () => {
  let n = 0;
  for (const name of ['maxInstagram', 'maxYouTube', 'deliaFacebook', 'maxFacebook']) {
    const points = SERIES[name].points;
    for (const end of [...new Set(points.map((p) => p.date))]) {
      n += 1;
      const w = U.weeklyComparison(points, { kind: 'audience', endDate: end });
      const a = AC.audienceChange(points, { endDate: end, windowDays: 6, baseline: 'at-or-before' });
      const wr = w.ok ? 'ok' : (['too_little_history', 'no_readings'].includes(w.reason) ? 'none' : 'switch');
      const ar = a.ok ? 'ok' : (['no-baseline', 'one-reading', 'no-readings'].includes(a.reason) ? 'none' : 'switch');
      assert.equal(ar, wr, `${name} @ ${end}: usual says ${wr}, audience-change says ${ar}`);
      if (w.ok) {
        assert.equal(a.change, w.change, `${name} @ ${end}: change`);
        assert.equal(a.from.date, w.base.date, `${name} @ ${end}: base`);
      }
    }
  }
  assert.ok(n > 100, `${n} cases`);
});

test('w0bi family · real Elias Thorne series (clone): Instagram merges, Facebook still breaks', async () => {
  const TWIN = await import(TWIN_PATH);
  // Instagram @eliasthornemusic: untagged and 'exact' interleave from Aug 10.
  const ig = pts([
    ['2026-04-20', 27700, 'unknown'], ['2026-04-21', 27719, null], ['2026-06-23', 27586, null], ['2026-08-10', 27885, null],
    ['2026-08-11', 27876, 'exact'], ['2026-08-18', 27944, null], ['2026-08-24', 27957, 'exact'], ['2026-09-14', 27951, 'exact'],
    ['2026-09-21', 36802, 'exact'],
  ]);
  const a = AC.audienceChange(ig, { measure: 'followers' });
  assert.equal(a.ok, true);
  assert.equal(a.from.date, '2026-04-21', 'from the first live capture, not the first exact stamp');
  assert.equal(a.change, 9083);
  assert.equal(a.sourceChanged, true, "the legacy 'unknown' row is still left out");
  assert.deepEqual(TWIN.audienceChange(ig, { measure: 'followers' }), a);
  // Facebook: untagged 13,000 (Apr 21 – May 12), then 'rounded' and 'og_likes'
  // for four months, then 'exact' 15,845. The untagged April readings are NOT
  // the same run as Sep 21: no "+2,845" growth is ever measured across them.
  const fb = pts([
    ['2026-04-20', 13000, 'unknown'], ['2026-04-21', 13000, null], ['2026-05-12', 13000, null],
    ['2026-05-25', 13000, 'rounded'], ['2026-05-31', 13659, 'og_likes'], ['2026-06-12', 13000, 'rounded'],
    ['2026-08-11', 13553, 'og_likes'], ['2026-09-14', 13520, 'og_likes'], ['2026-09-21', 15845, 'exact'],
  ]);
  for (const [opts, reason] of [
    [{}, 'source-changed'], [{ windowDays: 180 }, 'source-changed'],
    [{ windowDays: 7, baseline: 'at-or-before' }, 'source-changed'],
    [{ windowDays: 180, baseline: 'at-or-before' }, 'no-baseline'], // nothing at all 180 days back
  ]) {
    const f = AC.audienceChange(fb, { measure: 'followers', ...opts });
    assert.equal(f.ok, false, JSON.stringify(opts));
    assert.equal(f.change, null);
    assert.equal(f.reason, reason, JSON.stringify(opts));
    assert.deepEqual(TWIN.audienceChange(fb, { measure: 'followers', ...opts }), f);
  }
  // YouTube @themrsynthmanofficial: 'unknown' 3,000 → untagged 13,900 is a
  // change of pipeline, never growth.
  const yt = AC.audienceChange(pts([['2026-05-18', 3000, 'unknown'], ['2026-05-28', 13900, null], ['2026-09-21', 14400, null]]), {});
  assert.equal(yt.from.date, '2026-05-28');
  assert.equal(yt.change, 500);
});

test('w0bi family · Audience chainedIndex switches only where the family changes', async () => {
  const { chainedIndex } = await import(path.join(ROOT, 'renderer/social/adapters/explore-audience-adapter.js'));
  const stamped = pts([['2026-08-10', 27885, null], ['2026-08-11', 27876, 'exact'], ['2026-08-18', 27944, null], ['2026-08-24', 27957, 'exact']]);
  const c = chainedIndex(stamped);
  assert.equal(c.switches.length, 0, 'untagged ↔ exact is one instrument: no break, no ↻');
  assert.deepEqual(c.points.map((p) => p.source), [null, 'exact', null, 'exact'], 'each point still reports its raw tag');
  const fb = chainedIndex(pts([['2026-09-14', 13520, 'og_likes'], ['2026-09-21', 15845, 'exact']]));
  assert.equal(fb.switches.length, 1, 'og_likes → exact still switches');
  assert.equal(fb.points[1].brk, true);
});
