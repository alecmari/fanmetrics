'use strict';

// optimize-16 w1a unit 0.14, fix round (2026-09-25): regressions for the
// verifier's findings on electron/v2/read-models/presentation/post-performance.js.
//   1. asOf given as a date must end at the exact end of the Central day
//      (a fixed +6 h read 00:xx CDT captures of the NEXT day).
//   2. The card chip is muted below 0.5× (DESIGN-1.6 line 802).
//   3. The chip text is the multiplier only ("357×"); the spoken form is
//      badge.words ("357× usual").

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const {
  BASIS, endOfCentralDay, captureDay, postPerformance, groupPerformance, loadPostPerformance,
} = require('../electron/v2/read-models/presentation/post-performance');

// ── 1 · end of the Central day ───────────────────────────────────────────────

test('u14 fix: endOfCentralDay is exact under CDT, CST and on both DST-change days', () => {
  // CDT (UTC−5): Aug 22 ends at 04:59:59.999Z on Aug 23.
  assert.equal(new Date(endOfCentralDay('2026-08-22')).toISOString(), '2026-08-23T04:59:59.999Z');
  // CST (UTC−6): Jan 15 ends at 05:59:59.999Z on Jan 16.
  assert.equal(new Date(endOfCentralDay('2026-01-15')).toISOString(), '2026-01-16T05:59:59.999Z');
  // Spring forward (Mar 8 2026): the day starts CST and ends CDT.
  assert.equal(new Date(endOfCentralDay('2026-03-08')).toISOString(), '2026-03-09T04:59:59.999Z');
  // Fall back (Nov 1 2026): the day starts CDT and ends CST.
  assert.equal(new Date(endOfCentralDay('2026-11-01')).toISOString(), '2026-11-02T05:59:59.999Z');
  assert.equal(endOfCentralDay('not a day'), null);
  for (const day of ['2026-08-22', '2026-01-15', '2026-03-08', '2026-11-01', '2026-12-31']) {
    const end = endOfCentralDay(day);
    assert.equal(captureDay(end), day, `${day}: last ms is still that day`);
    assert.notEqual(captureDay(end + 1), day, `${day}: next ms is the next day`);
  }
});

function reel(id, day, points) {
  return { id, platform: 'instagram', basePlatform: 'instagram', postType: 'reel', url: `https://www.instagram.com/reel/x${id}/`, publishedAt: day + 'T15:00:00Z', points };
}

test('u14 fix: a date asOf never reads a capture from the next Central day (CDT)', () => {
  // The clone's Delia reel 1588 shape: 2,050 at 08:32 CDT Aug 22, 2,205 at
  // 00:01 CDT Aug 23. As of Aug 22 the figure is 2,050.
  const post = reel(1588, '2026-08-18', [
    { capturedAt: '2026-08-22T13:32:55.355Z', views: 2050, likes: 137 },
    { capturedAt: '2026-08-23T05:01:53.436Z', views: 2205, likes: 138 },
  ]);
  const r = postPerformance(post, [post], { asOf: '2026-08-22' });
  assert.equal(r.figure.value, 2050);
  assert.equal(r.figure.date, '2026-08-22');
  const next = postPerformance(post, [post], { asOf: '2026-08-23' });
  assert.equal(next.figure.value, 2205);
  // Under CST the hour 05:00–05:59Z is still the old day and IS read.
  const winter = reel(9, '2026-01-10', [
    { capturedAt: '2026-01-14T13:00:00Z', views: 100 },
    { capturedAt: '2026-01-16T05:30:00Z', views: 200 }, // 23:30 CST Jan 15
  ]);
  assert.equal(postPerformance(winter, [winter], { asOf: '2026-01-15' }).figure.value, 200);
});

test('u14 fix: the returned figure is never dated after a date asOf (synthetic sweep)', () => {
  const pts = [];
  // A capture every 20 minutes from Jun 1 to Sep 1 2026, views = minute index.
  for (let t = Date.parse('2026-06-01T00:00:00Z'), i = 1; t < Date.parse('2026-09-01T00:00:00Z'); t += 20 * 60000, i += 1) {
    pts.push({ capturedAt: new Date(t).toISOString(), views: i });
  }
  const post = reel(1, '2026-05-31', pts);
  for (const day of ['2026-06-02', '2026-06-23', '2026-06-29', '2026-07-10', '2026-07-16', '2026-08-22']) {
    const r = postPerformance(post, [post], { asOf: day });
    assert.equal(r.figure.date, day, day);
    assert.ok(Date.parse(r.figure.capturedAt) <= endOfCentralDay(day), day);
    assert.ok(Date.parse(r.figure.capturedAt) > endOfCentralDay(day) - 20 * 60000, `${day}: the last capture of that day`);
  }
});

const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = process.env.SA_W05_CLONE_DB || CLONE_DB;

test('u14 fix clone: Delia reel 1588 as of Aug 22 is 2,050 (captured Aug 22), not 2,205', {
  skip: fs.existsSync(CLONE) ? false : 'the read-only clone is not on this machine',
}, () => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try {
    const vm = loadPostPerformance(db, '5e92973e-6893-41d2-92bf-581659f7343e', { postIds: [1588], asOf: '2026-08-22' });
    assert.equal(vm.results.length, 1);
    const f = vm.results[0].figure;
    assert.equal(f.value, 2050);
    assert.equal(f.capturedAt, '2026-08-22T13:32:55.355Z');
    assert.equal(f.date, '2026-08-22');
  } finally {
    db.close();
  }
});

// ── 2 + 3 · the chip ─────────────────────────────────────────────────────────

function fbVideo(id, day, points) {
  return { id, platform: 'facebook', basePlatform: 'facebook', postType: 'video', publishedAt: day + 'T15:00:00Z', points };
}
const pt = (day, views) => ({ capturedAt: day + 'T15:00:00Z', views });
const PEERS = [2, 3, 4, 5, 6].map((id, i) => fbVideo(id, `2026-08-0${i + 1}`, [pt(`2026-08-${String(i + 8).padStart(2, '0')}`, 1000)]));
const withViews = (v) => postPerformance(fbVideo(1, '2026-09-10', [pt('2026-09-17', v)]), PEERS);

test('u14 fix: a same-age chip is muted below 0.5× and at full strength from 0.5×', () => {
  const weak = withViews(300); // 0.30×
  assert.equal(weak.basis, BASIS.SAME_AGE);
  assert.equal(weak.words.badge.muted, true);
  assert.equal(weak.words.badge.weak, true);
  assert.equal(weak.words.badge.approx, false, 'muted for weakness, never marked ≈');
  assert.equal(weak.words.badge.label, null, 'still same age');
  const half = withViews(500); // 0.50×
  assert.equal(half.words.badge.muted, false);
  const strong = withViews(3570);
  assert.equal(strong.words.badge.muted, false);
  assert.equal(strong.words.badge.weak, false);
  // The group badge is the lead's, so a weak lead's chip is muted there too.
  assert.equal(groupPerformance([weak]).badge.muted, true);
});

test('u14 fix: the chip is the multiplier only; the spoken form carries "usual"', () => {
  const cases = [
    // 2026-09-25 optimize-16 w1ai-a: orchestrator ruling (b) — whole numbers
    // under 1,000, no two-significant-figure rounding (was '360×').
    [357000, '357×', '357× usual'],
    [3000, '3.0×', '3.0× usual'],
    [300, '0.30×', '30% of usual'],
    [480, '0.48×', 'about half of usual'],
  ];
  for (const [views, text, words] of cases) {
    const b = withViews(views).words.badge;
    assert.equal(b.text, text, String(views));
    assert.equal(b.words, words, String(views));
    assert.doesNotMatch(b.text, /usual|about/, 'the chip is a number');
  }
  // The display line keeps its words and its base.
  assert.equal(withViews(3000).words.display, '3.0× usual (usual ≈\u20091,000 views at 7 days)');
});

test('u14 fix: an ages-differ chip is ≈ plus the multiplier, muted, labelled', () => {
  const target = fbVideo(1, '2026-09-10', [pt('2026-09-17', 220000)]);
  const peers = [2, 3, 4, 5, 6].map((id, i) => fbVideo(id, `2026-07-0${i + 1}`, [pt('2026-09-15', 1000)]));
  const r = postPerformance(target, [target, ...peers]);
  assert.equal(r.basis, BASIS.AGES_DIFFER);
  assert.equal(r.words.badge.text, '≈ 220×');
  assert.equal(r.words.badge.words, '≈ 220× usual');
  assert.equal(r.words.badge.muted, true);
  assert.equal(r.words.badge.label, 'ages differ');
});
