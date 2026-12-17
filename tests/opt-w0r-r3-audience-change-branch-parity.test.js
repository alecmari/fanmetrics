'use strict';

// optimize-16 w0r repair (2026-09-25), unit r3-audience-change.
// The renderer keeps a mirror of the audience-change algorithm (it cannot
// import electron modules). This file drives EVERY branch of that algorithm
// through both copies: each case asserts the branch it is meant to reach (so a
// case cannot silently stop exercising it) AND that main and renderer agree.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MAIN = require(path.join(ROOT, 'electron/v2/read-models/presentation/audience-change.js'));
let TWIN;
test.before(async () => {
  TWIN = await import('file://' + path.join(ROOT, 'renderer/social/adapters/_shared/audience-change.js'));
});

const day = (n) => new Date(Date.UTC(2026, 8, 1) + n * 86400000).toISOString().slice(0, 10);
const series = (rows) => rows.map(([d, value, source]) => (source === undefined
  ? { date: day(d), value } : { date: day(d), value, source }));

function both(fn, ...args) {
  const a = MAIN[fn](...args);
  const b = TWIN[fn](...args);
  assert.deepEqual(b, a, `${fn} parity ${JSON.stringify(args).slice(0, 160)}`);
  return a;
}

test('branch parity · detectStep: every refusal and the flag', () => {
  // fewer than three readings
  assert.equal(both('detectStep', series([[0, 1], [14, 5]]), 4), null);
  // no net change / non-finite change
  assert.equal(both('detectStep', series([[0, 1], [7, 5], [14, 1]]), 0), null);
  assert.equal(both('detectStep', series([[0, 1], [7, 5], [14, 9]]), NaN), null);
  // window of one week or less is its own step
  assert.equal(both('detectStep', series([[0, 100], [3, 150], [7, 200]]), 100), null);
  // no move in the net direction
  assert.equal(both('detectStep', series([[0, 100], [7, 110], [14, 120]]), -5), null);
  // share below STEP_SHARE: a steady climb, no week carries most of it
  assert.equal(both('detectStep', series([[0, 100], [7, 110], [14, 120], [21, 130], [28, 140]]), 40), null);
  // share above STEP_MAX_SHARE: a week that moved far more than the net, then reversed
  assert.equal(both('detectStep', series([[0, 1000], [5, 1100], [14, 1040]]), 40), null);
  // below STEP_MIN_FRACTION of the baseline reading
  assert.equal(both('detectStep', series([[0, 100000], [7, 100100], [14, 100600]]), 600), null);
  // did not HOLD (base 0 skips the fraction rule; latest keeps < half the step)
  assert.equal(both('detectStep', series([[0, 0], [10, 100], [14, 200], [21, 140]]), 140), null);
  // flagged (Elias Thorne Instagram, Sep 14 → Sep 21)
  const ig = series([[-8, 27957], [-1, 27950], [7, 27952], [13, 27951], [20, 36802]]);
  const step = both('detectStep', ig, 36802 - 27957);
  assert.ok(step);
  assert.equal(step.change, 8851);
  assert.equal(step.toDate, day(20));
});

test('branch parity · audienceChange: every reason, both baseline modes, window and cap options', () => {
  // no readings (empty, and only unusable readings)
  assert.equal(both('audienceChange', [], {}).reason, 'no-readings');
  assert.equal(both('audienceChange', [{ date: 'garbage', value: 5 }, { date: day(1), value: null }, { date: day(2), value: '' }, { date: day(3), value: 'x' }, { value: 4 }, null], {}).reason, 'no-readings');
  // one reading, unwindowed and windowed
  assert.equal(both('audienceChange', series([[0, 5]]), {}).reason, 'one-reading');
  const w = both('audienceChange', series([[0, 5], [20, 7]]), { windowDays: 7 });
  assert.equal(w.reason, 'one-reading');
  assert.equal(w.windowDays, 7);
  // source changed inside a first-in-window span
  assert.equal(both('audienceChange', series([[0, 13520, 'og_likes'], [7, 15845, 'exact']]), { windowDays: 30 }).reason, 'source-changed');
  // at-or-before: nothing far enough back
  assert.equal(both('audienceChange', series([[18, 10], [20, 12]]), { windowDays: 7, baseline: 'at-or-before' }).reason, 'no-baseline');
  // at-or-before: only a reading of ANOTHER source is far enough back
  assert.equal(both('audienceChange', series([[0, 10, 'og_likes'], [18, 11, 'exact'], [20, 12, 'exact']]), { windowDays: 7, baseline: 'at-or-before' }).reason, 'source-changed');
  // at-or-before: ok, with a newer other-source reading noted.
  // 2026-09-25 optimize-16 w0bi: the family RUN rule (usual.js _measureRun):
  // an interleaved other-family reading is a stray, but same-family readings
  // more than 14 days apart around it end the run (replaced and came back).
  const ab = both('audienceChange', series([[0, 10, 'exact'], [4, 11, 'og_likes'], [9, 12, 'exact'], [12, 13, 'og_likes'], [20, 14, 'exact']]), { windowDays: 7, baseline: 'at-or-before' });
  assert.equal(ab.ok, true);
  assert.equal(ab.change, 2);
  assert.equal(ab.from.date, day(9));
  assert.equal(ab.sourceChanged, true);
  const replaced = both('audienceChange', series([[0, 10, 'exact'], [9, 11, 'og_likes'], [20, 14, 'exact']]), { windowDays: 7, baseline: 'at-or-before' });
  assert.equal(replaced.ok, false, '20 days apart around an og_likes reading: the run ended');
  assert.equal(replaced.reason, 'source-changed');
  // stamping began is not a source change: untagged then 'exact' is one family
  const stamped = both('audienceChange', series([[0, 10, null], [5, 11, 'exact'], [9, 12, null], [20, 14, 'exact']]), { windowDays: 7, baseline: 'at-or-before' });
  assert.equal(stamped.ok, true);
  assert.equal(stamped.change, 2);
  assert.equal(stamped.sourceChanged, false);
  // endDate caps readings; invalid measure falls back; windowDays 0 / negative mean "no window"
  const capped = both('audienceChange', series([[0, 10], [5, 12], [10, 99]]), { endDate: day(5), measure: 'nonsense', windowDays: 0 });
  assert.equal(capped.change, 2);
  assert.equal(capped.measure, 'followers');
  assert.equal(capped.windowDays, null);
  assert.equal(both('audienceChange', series([[0, 10], [5, 12]]), { windowDays: -3 }).windowDays, null);
  // zero baseline → no percentage; 'unknown' is its own source, never merged with untagged
  assert.equal(both('audienceChange', series([[0, 0], [5, 12]]), {}).pctChange, null);
  const yt2 = both('audienceChange', series([[0, 3000, 'unknown'], [7, 3000, 'unknown'], [17, 13900, null], [20, 14100, null]]), {});
  assert.equal(yt2.change, 200);
  assert.equal(yt2.sourceChanged, true);
  // unordered input is sorted by capture day
  assert.equal(both('audienceChange', series([[20, 12, 'exact'], [0, 10, 'exact'], [13, 11, 'exact']]), {}).from.value, 10);
});

test('branch parity · sourceKey, sameSourceSpan, measures', () => {
  for (const p of [{ date: 'x' }, { source: null }, { source: '' }, { source: 5 }, { source: 'exact' }, null]) {
    both('sourceKey', p);
  }
  assert.equal(MAIN.sourceKey({ date: 'x' }), undefined);
  assert.equal(MAIN.sourceKey({ source: '' }), null);
  assert.equal(MAIN.sourceKey({ source: 5 }), null);
  both('sameSourceSpan', []);
  both('sameSourceSpan', series([[0, 1], [3, 2]]));
  both('sameSourceSpan', series([[0, 1, 'a'], [3, 2, 'b']]));
  // 2026-09-25 w0bi: the family rule and the run, on both sides.
  for (const p of [{ date: 'x' }, { source: null }, { source: '' }, { source: 5 }, { source: 'exact' }, { source: 'og_likes' }, { source: 'unknown' }, null]) {
    both('sourceFamily', p);
  }
  assert.equal(MAIN.sourceFamily({ source: null }), MAIN.sourceFamily({ source: 'exact' }));
  assert.equal(MAIN.sourceFamily({ date: 'x' }), 'captured');
  assert.notEqual(MAIN.sourceFamily({ source: 'unknown' }), 'captured');
  both('sameSourceSpan', series([[0, 1, null], [3, 2, 'exact'], [5, 3, 'rounded'], [7, 4, 'exact']]));
  both('sameSourceSpan', series([[0, 1, null], [3, 2, 'rounded'], [30, 4, 'exact']]));
  for (const [b, k] of [['youtube', undefined], ['youtubemusic_2', 'follower'], ['instagram', 'follower'], ['spotify', 'listener'], ['spotify', 'listeners'], ['spotify', 'monthly_listeners'], [null, undefined]]) {
    both('measureFor', b, k);
  }
  assert.equal(MAIN.measureFor('youtubemusic_2'), 'subscribers');
  for (const [m, n] of [['followers', 1], ['followers', -1], ['monthly_listeners', 2], ['bogus', 3]]) both('measureNoun', m, n);
  for (const b of ['spotify_2', 'apple', 'instagram', '', null]) both('isStreamingBase', b);
  assert.equal(MAIN.isStreamingBase('spotify_2'), true);
});
