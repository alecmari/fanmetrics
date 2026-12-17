'use strict';

// opt-w1f-u1f-rounded-readings.test.js — optimize-16 w1f (2026-09-25).
// Untagged readings that equal their own K/M display rounding are marked ≈
// (inferred, "looks rounded") when the same series also holds exact-tagged
// readings off that step. Elias Thorne's TikTok read 88,300 … 88,100 untagged
// Apr–May 2026 ('unknown' or NULL source), then 'exact' 88,000, 87,995 … from
// May 25; the untagged ones merged into the exact run as if exact.
// Display and metadata only: no stored value changes. Two runtimes, one rule:
//   renderer/social/adapters/_shared/passport.js  untaggedRoundedStep
//   electron/v2/read-models/presentation/audience-change.js approxReadingStep

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const PP = () => import('file://' + path.join(ROOT, 'renderer/social/adapters/_shared/passport.js'));
const AC = require(path.join(ROOT, 'electron/v2/read-models/presentation/audience-change.js'));
const { CLONE_DB } = require('./_clone-fixture.cjs');
const DB = process.env.SA_CLONE_DB || CLONE_DB;

// Real clone rows (daily_snapshots, account a622d8bb…, platform_key 'tiktok').
const TIKTOK = [
  ['2026-04-13', 88300, 'unknown'], ['2026-04-19', 88300, null], ['2026-04-21', 88200, null],
  ['2026-05-12', 88100, null], ['2026-05-18', 88100, 'unknown'], ['2026-05-25', 88000, 'exact'],
  ['2026-05-31', 87995, 'exact'], ['2026-06-01', 87981, 'exact'], ['2026-09-14', 87339, 'exact'],
  ['2026-09-21', 87479, 'exact'],
].map(([date, value, source]) => ({ date, value, source }));

// 2026-09-25 optimize-16 w1f integration: the step is the largest K/M DISPLAY
// step (100 · 1,000 · 100,000 · 1,000,000) the value is a multiple of, no
// longer "3 significant figures" (tests/opt-w1f-u1fi-display-step.test.js).
test('the rule: ≥10,000, a multiple of a K/M display step, untagged, with exact evidence off-step', async () => {
  const P = await PP();
  const step = P.untaggedRoundedStep;
  assert.equal(P.displayRoundingStep(88300), 100);
  assert.equal(P.displayRoundingStep(842000), 1000);
  assert.equal(P.displayRoundingStep(9900), 0, 'below 10,000 the platform prints the whole number');
  assert.equal(step(88300, 'unknown', TIKTOK), 100);
  assert.equal(step(88200, null, TIKTOK), 100);
  assert.equal(step(88000, 'exact', TIKTOK), 0, 'an exact-tagged reading is exact even when round');
  assert.equal(step(84890, 'unknown', TIKTOK), 0, 'not a multiple of its step: not display-rounded');
  assert.equal(step(88300, 'og_likes', TIKTOK), 0, 'a recorded non-precision tag is not "untagged"');
  const allRound = TIKTOK.map((p) => ({ ...p, value: Math.round(p.value / 100) * 100 }));
  assert.equal(step(88300, 'unknown', allRound), 0, 'no exact reading off the step: no evidence, no mark');
});

test('passport: an untagged round reading is ≈ inferred; exact readings stay exact; stored values unchanged', async () => {
  const P = await PP();
  const before = JSON.stringify(TIKTOK);
  const apr = P.buildPassport({ kind: 'followers', platform: 'tiktok', value: 88200, source: null, dataDate: '2026-04-21', series: TIKTOK });
  assert.equal(apr.exact.mark, 'rounded');
  assert.equal(apr.exact.inferred, true);
  assert.equal(apr.exact.step, 100);
  assert.equal(apr.value.n, 88200, 'the stored value is printed, never altered');
  // Fix round (2026-09-25): the ≈ is a GUESS about an untagged reading, not a
  // recorded precision, so the §10 "Precision not recorded" exception stays.
  assert.equal(apr.exact.precisionRecorded, false, 'an inferred step never counts as recorded precision');
  assert.deepEqual(P.precisionGap(apr) && P.precisionGap(apr).dates, ['2026-04-21']);
  const aprUnknown = P.buildPassport({ kind: 'followers', platform: 'tiktok', value: 88300, source: 'unknown', dataDate: '2026-04-13', series: TIKTOK });
  assert.equal(aprUnknown.exact.mark, 'rounded');
  assert.equal(aprUnknown.exact.precisionRecorded, false);
  assert.ok(P.precisionGap(aprUnknown), "'unknown' stays in the precision gap");
  // A reading the platform itself rounded still records its precision.
  const said = P.buildPassport({ kind: 'followers', platform: 'tiktok', value: 88300, source: 'rounded', dataDate: '2026-04-13', series: TIKTOK });
  assert.equal(said.exact.inferred, false);
  assert.equal(said.exact.precisionRecorded, true);
  assert.match(P.sentencePassport(apr), /about 88,200 .*looks rounded/);
  const sep = P.buildPassport({ kind: 'followers', platform: 'tiktok', value: 87479, source: 'exact', dataDate: '2026-09-21', series: TIKTOK });
  assert.equal(sep.exact.mark, null);
  assert.equal(sep.exact.precisionRecorded, true);
  assert.equal(JSON.stringify(TIKTOK), before, 'inputs are not mutated');
});

test('passport compare: a change from an untagged round reading is rounded (≈)', async () => {
  const P = await PP();
  const pts = TIKTOK.filter((p) => p.date >= '2026-05-12' && p.date <= '2026-05-25');
  const c = P.compareFor(pts, { kind: 'audience', platform: 'tiktok', series: TIKTOK });
  assert.equal(c.rounded, true, 'a change that starts on an untagged 88,100 (May 12 or 18) is ≈');
  assert.equal(c.fromPrecision, false, 'the base was guessed ≈, not recorded (fix round)');
  const exactOnly = TIKTOK.filter((p) => p.date >= '2026-09-14');
  assert.equal(P.compareFor(exactOnly, { kind: 'audience', platform: 'tiktok', series: TIKTOK }).rounded, false);
  const marked = P.markUntaggedRounded(TIKTOK);
  assert.deepEqual(marked.filter((p) => p.inferredRounded).map((p) => p.date),
    ['2026-04-13', '2026-04-19', '2026-04-21', '2026-05-12', '2026-05-18']);
});

test('audience-change: same family rule unchanged, the change is marked ≈ with its step', () => {
  const pts = TIKTOK.filter((p) => p.source !== 'unknown');     // the 'captured' family (untagged + exact)
  const r = AC.audienceChange(pts, {});
  assert.equal(r.change, 87479 - 88300, 'the number itself is unchanged (from the Apr 19 untagged 88,300)');
  const m = AC.markChangeExactness(r, pts);
  assert.equal(m.rounded, true);
  assert.equal(m.fromStep, 100);
  assert.equal(m.toStep, 0);
  assert.deepEqual(m.points.filter((p) => p.approx).map((p) => p.date), ['2026-04-19', '2026-04-21', '2026-05-12']);
  const exact = AC.markChangeExactness(AC.audienceChange(TIKTOK.slice(-2), {}), TIKTOK.slice(-2));
  assert.equal(exact.rounded, false);
});

test('renderer twin: passport markChangeExactness gives the same record marks as the main side', async () => {
  const P = await PP();
  const RC = await import('file://' + path.join(ROOT, 'renderer/social/adapters/_shared/audience-change.js'));
  const pts = TIKTOK.filter((p) => p.source !== 'unknown');
  for (const opts of [{}, { windowDays: 7, baseline: 'at-or-before' }, { windowDays: 180 }]) {
    const main = AC.markChangeExactness(AC.audienceChange(pts, opts), pts);
    const ren = P.markChangeExactness(RC.audienceChange(pts, opts), pts);
    for (const k of ['rounded', 'fromStep', 'toStep', 'change', 'ok']) assert.equal(ren[k], main[k], k + ' ' + JSON.stringify(opts));
    assert.deepEqual(ren.points.map((q) => !!q.approx), main.points.map((q) => !!q.approx));
  }
  const r = P.markChangeExactness(RC.audienceChange(pts, {}), pts);
  assert.equal(r.rounded, true);
  assert.equal(r.change, 87479 - 88300, 'the change itself is never altered');
});

test('one rule in two runtimes: passport and audience-change agree on every reading', async () => {
  const P = await PP();
  const probe = [...TIKTOK, { value: 842000, source: null }, { value: 9900, source: null }, { value: 84890, source: 'unknown' }, { value: 13900, source: '' }];
  for (const p of probe) {
    assert.equal(P.untaggedRoundedStep(p.value, p.source, TIKTOK), AC.approxReadingStep(p.value, p.source, TIKTOK), JSON.stringify(p));
  }
});

test('clone DB: Elias TikTok untagged Apr–May readings are ≈, exact readings from May 25 are not', { skip: !fs.existsSync(DB) && 'clone DB not present' }, async () => {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(DB, { readOnly: true });
  const rows = db.prepare(`SELECT snapshot_date AS date, followers AS value, followers_source AS source
    FROM daily_snapshots WHERE account_id LIKE 'a622d8bb%' AND platform_key = 'tiktok' AND followers IS NOT NULL
    ORDER BY snapshot_date`).all().map((r) => ({ ...r }));
  db.close();
  const P = await PP();
  const marked = rows.filter((r) => P.untaggedRoundedStep(r.value, r.source, rows) > 0);
  assert.ok(marked.length > 40, `untagged round readings found: ${marked.length}`);
  assert.ok(marked.every((r) => r.source !== 'exact'));
  const aprMay = rows.filter((r) => r.date >= '2026-04-01' && r.date < '2026-05-25');
  assert.ok(aprMay.length >= 10);
  assert.ok(aprMay.every((r) => P.untaggedRoundedStep(r.value, r.source, rows) === 100), 'every Apr–May reading is ≈ (step 100)');
  assert.ok(rows.filter((r) => r.date >= '2026-05-25').every((r) => r.source === 'exact' && P.untaggedRoundedStep(r.value, r.source, rows) === 0));
  const odd = rows.find((r) => r.date === '2025-12-15');
  assert.equal(odd && odd.value, 84890);
  assert.equal(P.untaggedRoundedStep(odd.value, odd.source, rows), 0, '84,890 is not a display rounding');
  // Main-side twin on the same rows.
  const r = AC.audienceChange(rows, { windowDays: 180 });
  const m = AC.markChangeExactness(r, rows);
  assert.equal(m.to.value, 87479);
  assert.ok(m.points.some((p) => p.approx), 'the run carries marked untagged readings');
});
