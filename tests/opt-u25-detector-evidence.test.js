'use strict';

// ---------------------------------------------------------------------------
// optimize-16 U25 — findings engine: minimum evidence relative to the series'
// own scale. PROPERTY tests, not stored-row pins: each asserts a behaviour the
// detectors must hold for ANY artist (daily vs weekly capture, tiny vs 10M
// counts, brand-new release, quiet month), not a count read off one database.
//
//   1. zeros-then-+N never notifies (cusum, mad-rate, and the full layer)
//   2. gap-scaled series give equal results (cusum: irregular capture days ==
//      regular ones for the same process; mad-rate: likewise per day)
//   3. scale invariance: x1000 the series -> the same finding set
//   4. rolling-window overlap does not produce runs of notifies
//   5. milestone rungs work at 100 and at 10M; notify is size-relative
//   6. roster: a roster published under older rules is re-evaluated once and
//      its stale identities are SUPERSEDED, not left live
// ---------------------------------------------------------------------------

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const { diffDays, addDays } = require('../electron/v2/engine/calendar.js');
const cusum = require('../electron/v2/engine/detectors/cusum-quiet-gainer.js');
const madRate = require('../electron/v2/engine/detectors/mad-rate-outlier.js');
const ladder = require('../electron/v2/engine/detectors/milestone-ladder.js');
const { runDetectors, DETECTOR_RULES_EFFECTIVE_AT } = require('../electron/v2/engine/detectors');

const M = 1_000_000n;
const START = '2025-01-06'; // a Monday

/** Deterministic LCG noise in [-amp, +amp]. */
function noise(seed) {
  let x = seed >>> 0;
  return (amp) => {
    x = (Math.imul(x, 1664525) + 1013904223) >>> 0;
    return BigInt(Math.floor((x / 2 ** 32) * (2 * amp + 1)) - amp);
  };
}

function series(windowType, points, entity = 'Song', metric = 'streams:spotify') {
  return { entity, metric, windowType, points };
}
function pt(day, units, source = 'spotify') {
  return { day, value: BigInt(units) * M, source };
}
function scaled(s, k) {
  return { ...s, points: s.points.map((p) => ({ ...p, value: p.value * BigInt(k) })) };
}
/** Identity-level summary of a candidate set (qualifier excluded; see test 3). */
function shape(cands) {
  return cands
    .map((c) => `${c.detectorId}|${c.entity}|${c.metric}|${c.window.start}|${c.window.end}|${c.direction}|${c.tier}`)
    .sort();
}
const notifies = (cands) => cands.filter((c) => c.tier === 'notify');

/** A counter series: one capture per week on `weekday` offset, value = f(dayIndex). */
function weeklyCounter(weeks, valueAtDay, dayOffset = () => 6) {
  const pts = [];
  for (let w = 0; w < weeks; w += 1) {
    const d = w * 7 + dayOffset(w);
    pts.push({ day: addDays(START, d), value: valueAtDay(d), source: 'spotify' });
  }
  return pts;
}

// ── 1 · zeros then +N ─────────────────────────────────────────────────────────

test('U25: a counter that sits at zero and then jumps (0,0,...,+99,+5,...) never notifies', () => {
  for (const tail of [[99, 5], [99, 5, 5, 5], [1, 1, 1], [5000, 20, 30]]) {
    const values = [];
    let v = 0;
    for (let w = 0; w < 20; w += 1) values.push(v);
    for (const step of tail) { v += step; values.push(v); }
    const pts = values.map((u, w) => pt(addDays(START, w * 7), u));
    const got = cusum.run([series('counter', pts)], diffDays);
    assert.deepEqual(notifies(got), [], `tail ${tail.join(',')} must not notify: ${JSON.stringify(got)}`);
  }
});

test('U25: a gauge that sits at zero and then jumps never notifies (mad-rate)', () => {
  const pts = [];
  for (let d = 0; d < 60; d += 1) pts.push(pt(addDays(START, d), 0));
  for (let d = 60; d < 75; d += 1) pts.push(pt(addDays(START, d), 500 + (d - 60) * 400));
  for (const windowType of ['gauge', 'rolling']) {
    const got = madRate.run([series(windowType, pts, 'account:spotify', 'monthly_listeners')]);
    assert.deepEqual(notifies(got), [], `${windowType}: ${JSON.stringify(notifies(got))}`);
  }
});

test('U25: through the whole detector layer, a zero-then-jump release raises no notify', () => {
  const rows = [];
  for (let w = 0; w < 24; w += 1) {
    const units = w < 18 ? 0 : 99 + (w - 18) * 5;
    const day = addDays(START, w * 7);
    rows.push({
      entity: 'YTM Track', metric: 'streams:youtubemusic', source: 'youtubemusic', windowType: 'counter',
      valueMicros: (BigInt(units) * M).toString(), eventTime: day, capturedAt: `${day}T12:00:00.000Z`,
    });
  }
  const got = runDetectors({ active: rows, assertions: [], aliases: [], datasetNow: null, params: {} });
  const loud = notifies(got).filter((c) => c.detectorId !== 'milestone-ladder');
  assert.deepEqual(loud, [], JSON.stringify(loud));
});

// ── 2 · gap scaling ───────────────────────────────────────────────────────────

test('U25: CUSUM deltas are gap-normalised — irregular capture days give the same findings', () => {
  // A process gaining exactly 100/day. Captured every Sunday, or on a day that
  // wanders through the week (gaps of 3..11 days), it is the SAME process:
  // before the gap normalisation the wandering schedule read its long gaps as
  // "gains" and its short ones as slumps.
  const steady = (d) => BigInt(d * 100) * M;
  const wander = (w) => [6, 2, 4, 1, 5, 3, 6][w % 7];
  const regular = cusum.run([series('counter', weeklyCounter(30, steady, () => 6))], diffDays);
  const irregular = cusum.run([series('counter', weeklyCounter(30, steady, wander))], diffDays);
  assert.deepEqual(shape(irregular), shape(regular));
  assert.deepEqual(regular, [], 'a constant process raises nothing at any cadence');

  // A genuine shift (100/day -> 160/day at a week boundary) is found by both
  // schedules, once, in the same place give or take the week the shift fell in.
  const shifted = (d) => BigInt(d < 112 ? d * 100 : 11200 + (d - 112) * 160) * M;
  const a = cusum.run([series('counter', weeklyCounter(24, shifted, () => 6))], diffDays);
  const b = cusum.run([series('counter', weeklyCounter(24, shifted, wander))], diffDays);
  assert.equal(a.length, 1, JSON.stringify(a));
  assert.equal(b.length, 1, JSON.stringify(b));
  assert.equal(a[0].tier, b[0].tier);
  assert.ok(Math.abs(diffDays(a[0].window.start, b[0].window.start)) <= 7);
});

test('U25: mad-rate rates are per day — a daily and an every-other-day capture agree on tiers', () => {
  const rnd = noise(7);
  const values = [];
  for (let d = 0; d < 90; d += 1) values.push(1000 * d + Number(rnd(80)) + (d >= 70 && d < 76 ? (d - 69) * 9000 : 0));
  const daily = values.map((u, d) => pt(addDays(START, d), u));
  const everyOther = daily.filter((_, d) => d % 2 === 0);
  const tiersA = madRate.run([series('gauge', daily, 'account:x', 'listeners')]).map((c) => c.tier);
  const tiersB = madRate.run([series('gauge', everyOther, 'account:x', 'listeners')]).map((c) => c.tier);
  assert.ok(tiersA.includes('badge') || tiersA.includes('notify'), 'the fixture must flag the surge');
  assert.equal(tiersA.includes('notify'), tiersB.includes('notify'), 'the surge is equally loud at either cadence');
});

// ── 3 · scale invariance ──────────────────────────────────────────────────────

function noisyCounter(seed) {
  const rnd = noise(seed);
  let v = 5000n;
  const pts = [];
  for (let w = 0; w < 40; w += 1) {
    const base = w < 28 ? 300n : 420n; // a quiet shift at week 28
    v += base + rnd(60);
    pts.push({ day: addDays(START, w * 7 + 6), value: v * M, source: 'spotify' });
  }
  return pts;
}

function noisyGauge(seed) {
  const rnd = noise(seed);
  const pts = [];
  let v = 20000n;
  for (let d = 0; d < 120; d += 1) {
    v += 40n + rnd(120) + (d >= 95 && d < 101 ? 6000n : 0n);
    pts.push({ day: addDays(START, d), value: v * M, source: 'spotify' });
  }
  return pts;
}

test('U25: scaling a series x1000 yields the same finding set (cusum, mad-rate gauge + rolling)', () => {
  let seen = 0;
  for (const seed of [1, 2, 3, 11]) {
    const c = series('counter', noisyCounter(seed));
    const base = cusum.run([c], diffDays);
    seen += base.length;
    assert.deepEqual(shape(cusum.run([scaled(c, 1000)], diffDays)), shape(base), `cusum seed ${seed}`);
    for (const wt of ['gauge', 'rolling']) {
      const g = series(wt, noisyGauge(seed), 'account:spotify', 'monthly_listeners');
      const gBase = madRate.run([g]);
      seen += gBase.length;
      assert.deepEqual(shape(madRate.run([scaled(g, 1000)])), shape(gBase), `${wt} seed ${seed}`);
    }
  }
  assert.ok(seen >= 8, `the fixtures must actually produce findings to compare; got ${seen}`);
});

test('U25: the milestone ladder maps onto itself under x1000 (rungs and tiers, above the notify floor)', () => {
  const pts = [pt('2025-01-06', 1200), pt('2025-02-03', 3000), pt('2025-03-03', 9000), pt('2025-04-07', 26000),
    pt('2025-06-02', 120000)];
  const a = ladder.run([series('counter', pts)], diffDays);
  const b = ladder.run([scaled(series('counter', pts), 1000)], diffDays);
  const key = (c, k) => `${c.window.start}|${c.window.end}|${c.tier}|${BigInt(c.qualifier) * BigInt(k)}`;
  assert.deepEqual(b.map((c) => key(c, 1)).sort(), a.map((c) => key(c, 1000)).sort());
});

// ── 4 · rolling overlap ───────────────────────────────────────────────────────

test('U25: a 28-day rolling gauge does not produce runs of notifies', () => {
  // Daily listeners ~100 with a one-week surge to 3000/day; the gauge is the
  // 28-day rolling sum, captured every day — 28 overlapping readings per day
  // of surge, exactly the shape that raised 273 notifies on one real series.
  const rnd = noise(42);
  const daily = [];
  for (let d = 0; d < 200; d += 1) daily.push(100 + Number(rnd(15)) + (d >= 140 && d < 147 ? 2900 : 0));
  const pts = [];
  for (let d = 27; d < 200; d += 1) {
    let sum = 0;
    for (let k = d - 27; k <= d; k += 1) sum += daily[k];
    pts.push(pt(addDays(START, d), sum));
  }
  const got = madRate.run([series('rolling', pts, 'account:spotify', 'monthly_listeners')]);
  const loud = notifies(got);
  assert.ok(loud.length <= 1, `at most one notify per excursion; got ${loud.length}`);
  // Weekly sampling: windows are Monday keys a week apart, never daily.
  for (const c of got) assert.equal(diffDays(c.window.end, c.window.start) % 7, 0, JSON.stringify(c.window));
  // And no two notify windows are adjacent (a "run" of notifies).
  const ends = loud.map((c) => c.window.end).sort();
  for (let i = 1; i < ends.length; i += 1) assert.ok(diffDays(ends[i], ends[i - 1]) > 7);
});

test('U25: a sustained gauge excursion interrupts at most once per run', () => {
  const pts = [];
  for (let d = 0; d < 80; d += 1) {
    const surge = d >= 60 ? (d - 59) * 5000 : 0;
    pts.push(pt(addDays(START, d), 1000 * d + (d % 3) * 7 + surge));
  }
  const got = madRate.run([series('gauge', pts, 'account:x', 'listeners')]);
  assert.ok(got.filter((c) => c.tier !== 'log').length >= 3, 'the fixture must hold a sustained run');
  assert.ok(notifies(got).length <= 1, `one run, one interruption; got ${notifies(got).length}`);
});

// ── 5 · milestone rungs at 100 and at 10M ─────────────────────────────────────

test('U25: milestone rungs exist at 100 and at 10M, and the ladder is open-ended', () => {
  const small = ladder.run([series('counter', [pt('2026-01-05', 90), pt('2026-01-12', 110)])], diffDays);
  assert.deepEqual(small.map((c) => c.qualifier), [(100n * M).toString()]);
  assert.equal(small[0].tier, 'badge', '100 is below the notify floor');

  const big = ladder.run([series('counter', [pt('2026-01-05', 9_900_000), pt('2026-01-12', 10_100_000)])], diffDays);
  assert.deepEqual(big.map((c) => c.qualifier), [(10_000_000n * M).toString()]);
  assert.equal(big[0].tier, 'notify', 'a decade rung is a new order of magnitude for this series');

  const huge = ladder.run([series('counter', [pt('2026-01-05', 240_000_000), pt('2026-01-12', 260_000_000)])], diffDays);
  assert.deepEqual(huge.map((c) => c.qualifier), [(250_000_000n * M).toString()], 'rungs keep going past 1M');
  assert.equal(huge[0].tier, 'badge', 'a 2.5x rung on a young series is a badge');

  assert.deepEqual(ladder.rungsBetween(0n, 1000n * M).map((r) => r.micros / M), [100n, 250n, 500n, 1000n]);
});

test('U25: milestone notify is relative to the series — top rung of a step, decade or 10x a year ago', () => {
  // A multi-rung jump interrupts once: 900 -> 12,000 crosses 1k, 2.5k, 5k, 10k.
  const jump = ladder.run([series('counter', [pt('2026-01-05', 900), pt('2026-01-12', 12_000)])], diffDays);
  assert.deepEqual(jump.map((c) => [c.qualifier, c.tier]).sort(), [
    [(1000n * M).toString(), 'badge'],
    [(10_000n * M).toString(), 'notify'],
    [(2500n * M).toString(), 'badge'],
    [(5000n * M).toString(), 'badge'],
  ].sort());

  // A 1M+ series crossing 2.5M: badge — ordinary for its size.
  const routine = ladder.run([series('counter', [pt('2025-01-06', 2_000_000), pt('2026-01-05', 2_400_000),
    pt('2026-01-12', 2_600_000)])], diffDays);
  assert.equal(routine.find((c) => c.qualifier === (2_500_000n * M).toString()).tier, 'badge');

  // Hypergrowth: 2,500 is >= 10x the level a year earlier (200) -> notify.
  const grown = ladder.run([series('counter', [pt('2025-01-06', 200), pt('2026-01-05', 2_400),
    pt('2026-01-12', 2_600)])], diffDays);
  assert.equal(grown.find((c) => c.qualifier === (2500n * M).toString()).tier, 'notify');

  // A brand-new release (no year-old reading) earns only the decade clause:
  // 0 -> 2,600 interrupts once, on the 1,000 decade rung; 2,500 is a badge.
  const fresh = ladder.run([series('counter', [pt('2026-01-05', 0), pt('2026-01-12', 2_600)])], diffDays);
  assert.deepEqual(notifies(fresh).map((c) => c.qualifier), [(1000n * M).toString()]);
  assert.equal(fresh.find((c) => c.qualifier === (2500n * M).toString()).tier, 'badge');
  assert.equal(fresh.find((c) => c.qualifier === (100n * M).toString()).tier, 'badge');
});

test('U25: a quiet month (flat series) raises nothing from the value detectors', () => {
  const flat = [];
  for (let d = 0; d < 60; d += 1) flat.push(pt(addDays(START, d), 12345));
  assert.deepEqual(cusum.run([series('counter', flat)], diffDays), []);
  assert.deepEqual(madRate.run([series('gauge', flat, 'account:x', 'listeners')]), []);
  assert.deepEqual(ladder.run([series('counter', flat)], diffDays), []);
});

// ── 6 · roster supersession under a rules change ─────────────────────────────

test('U25: a roster published under older rules is re-evaluated once and stale identities are superseded', async () => {
  const { runMigrations } = require('../electron/v2/db/migrate');
  const { applyPragmas } = require('../electron/v2/db/pragmas');
  const { runFindingsBootPass, decideAccount, DECISIONS, _resetForTest } = require('../electron/v2/findings/boot-pass');

  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-u25-'));
  const db = new DatabaseSync(path.join(base, 'u25.sqlite'));
  applyPragmas(db);
  runMigrations(db, { settings: { teamAutoSyncEnabled: false } });
  const STAMP = '2026-01-01T00:00:00.000Z';
  const acct = 'acct-u25';
  db.prepare('INSERT INTO accounts (id, organization_id, name, revision, archived_at, created_at, updated_at)'
    + ' VALUES (?, NULL, ?, 0, NULL, ?, ?)').run(acct, 'U25', STAMP, STAMP);
  db.prepare('INSERT INTO releases (id, account_id, persona_id, title, release_type, release_date, canonical_key,'
    + " payload_json, created_at, updated_at) VALUES (?, ?, NULL, 'Alpha', 'single', NULL, 'ck-a', '{}', ?, ?)")
    .run('rel-a', acct, STAMP, STAMP);
  const add = (day, streams) => db.prepare('INSERT INTO release_metric_points (release_id, platform_key, captured_at,'
    + " streams, source, payload_json) VALUES ('rel-a', 'spotify', ?, ?, 'test', '{}')").run(`${day}T12:00:00.000Z`, streams);
  add('2026-01-01', 900);
  add('2026-01-03', 1200);

  _resetForTest();
  // A publication stamped BEFORE the current rules took effect.
  await runFindingsBootPass({ db }, { _now: () => '2026-02-01T00:00:00.000Z' });
  assert.ok('2026-02-01T00:00:00.000Z' < DETECTOR_RULES_EFFECTIVE_AT);

  // Plant an identity the current rules do not produce (an old-rule leftover).
  db.prepare(`INSERT INTO findings SELECT account_id, 'stale-old-rule-identity', tier, status, schema_version,
    evidence_unit, evidence_json, rank_inputs_json, rank_score_micros, order_key, window_start, window_end,
    detector_id, entity, platform, metric, direction, qualifier, first_seen_generation, evaluated_over_json,
    findings_root, generation, superseded_at_generation, created_at, updated_at, seen_at, suppressed_until
    FROM findings WHERE account_id = ? LIMIT 1`).run(acct);

  const decision = decideAccount(db, acct);
  assert.equal(decision.evaluate, true);
  assert.equal(decision.decision, DECISIONS.RULES_NEWER, 'no new evidence, but the rules are newer');

  _resetForTest();
  const summary = await runFindingsBootPass({ db }, { _now: () => '2026-10-01T00:00:00.000Z' });
  assert.equal(summary.evaluated, 1);
  const stale = db.prepare("SELECT superseded_at_generation AS g FROM findings WHERE identity_fp = 'stale-old-rule-identity'").get();
  assert.equal(stale.g, 1, 'the old-rule identity is superseded at the re-evaluating generation, and kept');

  _resetForTest();
  const again = await runFindingsBootPass({ db }, { _now: () => '2026-10-02T00:00:00.000Z' });
  assert.equal(again.evaluated, 0, 'once re-evaluated under the current rules, the account is current');
  db.close();
  fs.rmSync(base, { recursive: true, force: true });
});
