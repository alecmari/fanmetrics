'use strict';

// opt-u26-thresholds.test.js — 2026-09-24 optimize-16 U26.
//
// Read-model thresholds are SCALE-RELATIVE, not fitted to two artists.
// Properties pinned here:
//   1. drivers: multiplying a series by 1000 finds the same rises, at every
//      sensitivity; thresholds are percentiles of the series' OWN residuals
//      (with a minimum-sample fallback that is stated); a quiet window is
//      allowed to be empty and says "No event stood out this period".
//   2. surge: multiplying every view/stream count by 1000 surfaces the same
//      items in the same order; the only growth gate is the item's own
//      history.
//   3. freshness board: staleness = age > 3 × the lane's expected interval,
//      for the 0.5d (API), 1d (browser) and 7d (For-Artists) lanes.
//   4. discography: the young guard fires on thin EVIDENCE (a long-released
//      song first captured last week), not only on release age.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'opt-u26-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
try {
  require.cache[require.resolve('electron-log')] = {
    id: require.resolve('electron-log'),
    filename: require.resolve('electron-log'),
    loaded: true,
    exports: { info: () => {}, warn: () => {}, error: () => {} },
  };
} catch (_) {}

const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const drivers = require('../electron/v2/read-models/drivers-read-model');
const surge = require('../electron/v2/read-models/surge-read-model');
const board = require('../electron/v2/read-models/freshness-board-read-model');
const disco = require('../electron/v2/read-models/discography-read-model');

let _n = 0;
function freshDb() {
  closeDatabase();
  _n++;
  bootstrap(path.join(TEST_BASE, `u26-${_n}.sqlite`));
  return getDb();
}
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  fs.rmSync(TEST_BASE, { recursive: true, force: true });
});

const DAY_MS = 24 * 60 * 60 * 1000;
const NOW_ISO = new Date().toISOString();

// Deterministic pseudo-random (no Math.random in tests).
function lcg(seed) {
  let x = seed >>> 0;
  return () => { x = (Math.imul(x, 1664525) + 1013904223) >>> 0; return x / 2 ** 32; };
}

function isoDay(baseMs, d) { return new Date(baseMs + d * DAY_MS).toISOString().slice(0, 10); }

// A level series: daily captures with noisy growth plus a few real jumps.
function levelSeries({ days = 160, seed = 7, scale = 1, jumpsAt = [40, 90, 130], quietTail = 0 } = {}) {
  const rnd = lcg(seed);
  const base = Date.UTC(2026, 0, 1);
  const out = [];
  let v = 1000;
  for (let d = 0; d < days; d++) {
    const inTail = d >= days - quietTail;
    let step = inTail ? 1 : 5 + Math.round(rnd() * 20);
    if (!inTail && jumpsAt.includes(d)) step += 400;
    v += step;
    out.push({ date: isoDay(base, d), value: v * scale });
  }
  return out;
}

const riseKeys = (res) => res.rises.map((r) => `${r.windowStart}>${r.windowEnd}`).sort();

// ── 1 · drivers ────────────────────────────────────────────────────────────

test('U26 drivers: ×1000 on every value finds exactly the same rises at every sensitivity', () => {
  const s1 = levelSeries({ scale: 1 });
  const s1000 = levelSeries({ scale: 1000 });
  for (const id of drivers.PROFILE_IDS) {
    const a = drivers.detectRises(s1, 'level', drivers.PROFILES[id]);
    const b = drivers.detectRises(s1000, 'level', drivers.PROFILES[id]);
    assert.deepEqual(riseKeys(b), riseKeys(a), `${id}: same rises at 1000× scale`);
    assert.ok(Math.abs(a.threshold.value - b.threshold.value) < 1e-9, `${id}: same threshold`);
  }
});

test('U26 drivers: the threshold is a percentile of THIS series\' own upward residuals', () => {
  const s = levelSeries({ days: 200 });
  const prep = drivers._prepareIntervalScoring(s, 'level');
  assert.ok(prep.upwardScores.length >= drivers.MIN_PERCENTILE_SAMPLE);
  const strict = drivers.detectRises(s, 'level', drivers.PROFILES.strict).threshold;
  const loose = drivers.detectRises(s, 'level', drivers.PROFILES.exploratory).threshold;
  assert.equal(strict.basis, 'series-percentile');
  assert.equal(strict.percentile, drivers.PROFILES.strict.risePercentile);
  assert.ok(prep.upwardScores.includes(strict.value) || strict.value === 0,
    'the bar is one of the series\' own residuals (nearest-rank)');
  assert.ok(strict.value >= loose.value, 'strict never sits below exploratory');
});

test('U26 drivers: too few scored intervals → the stated robust-deviation fallback, never a borrowed percentile', () => {
  const few = drivers._seriesThreshold([0.2, 0.5, 1.1], drivers.PROFILES.balanced);
  assert.equal(few.basis, 'robust-deviation');
  assert.equal(few.value, drivers.PROFILES.balanced.riseResidualMin);
  assert.equal(few.percentile, null);
  assert.equal(few.sample, 3);
  assert.equal(few.required, drivers.MIN_PERCENTILE_SAMPLE);
});

test('U26 drivers: a quiet month may be empty — and that is an answer, not a failure', () => {
  const s = levelSeries({ days: 160, quietTail: 30 });
  const lastMs = Date.parse(`${s[s.length - 1].date}T00:00:00Z`);
  for (const id of drivers.PROFILE_IDS) {
    const res = drivers.detectRises(s, 'level', drivers.PROFILES[id], { windowStartMs: lastMs - 28 * DAY_MS });
    assert.equal(res.rises.length, 0, `${id}: no rise in a flat month`);
    assert.equal(res.unavailable, null, 'empty because nothing stood out, not because nothing could be judged');
  }
  // The same series over its whole history still finds its real jumps.
  const whole = drivers.detectRises(s, 'level', drivers.PROFILES.strict);
  assert.ok(whole.rises.length > 0);
  assert.equal(drivers.QUIET_PERIOD_MESSAGE, 'No event stood out this period');
});

// ── 2 · surge ──────────────────────────────────────────────────────────────

function seedSurgeFixture(scale) {
  const db = freshDb();
  const A = 'aaaaaaaa-0000-0000-0000-00000000u26s';
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(A, 'Scale Artist', NOW_ISO, NOW_ISO);
  const now = Date.now();
  const ago = (d) => new Date(now - d * DAY_MS).toISOString();
  const post = (ext, base, series) => {
    const key = `tiktok\x00${ext}`;
    db.prepare(`INSERT INTO posts (account_id, platform_key, base_platform, external_post_id, canonical_key,
      caption, published_at, indexed_at, payload_json) VALUES (?, 'tiktok', 'tiktok', ?, ?, ?, ?, ?, '{}')`)
      .run(A, ext, key, `Post ${ext}`, ago(30), NOW_ISO);
    const id = db.prepare('SELECT id FROM posts WHERE canonical_key = ?').get(key).id;
    series.forEach(([d, v]) => db.prepare(`INSERT INTO post_metric_points (post_id, account_id, captured_at, views, payload_json)
      VALUES (?, ?, ?, ?, '{}')`).run(id, A, ago(d), Math.round(v * scale)));
    return ext;
  };
  // Surging vs its own history, ordinary vs its own history, tiny-base cliff.
  post('spike', 0, [[6, 1000], [5, 1010], [4, 1022], [3, 1030], [2, 1041], [1, 1052], [0.2, 2600]]);
  post('steady', 0, [[6, 5000], [5, 5200], [4, 5400], [3, 5600], [2, 5800], [1, 6000], [0.2, 6150]]);
  post('accel', 0, [[3, 900], [2, 920], [0.2, 1500]]);
  post('cliff', 0, [[3, 1], [2, 1], [0.2, 40]]);
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES ('rel-u26', ?, 'Scale Single', 'single', '2020-01-01', 'title:scale single', '{}', ?, ?)`).run(A, NOW_ISO, NOW_ISO);
  [[15, 20000], [8, 20100], [1, 23000]].forEach(([d, v]) => db.prepare(`INSERT INTO release_metric_points
    (release_id, account_id, platform_key, captured_at, streams, source, payload_json)
    VALUES ('rel-u26', ?, 'spotify', ?, ?, 'imported', '{}')`).run(A, ago(d), Math.round(v * scale)));
  return A;
}

test('U26 surge: ×1000 on every count surfaces the same items in the same order', () => {
  const A1 = seedSurgeFixture(1);
  const small = surge.loadSurge(A1).items.map((i) => `${i.kind}:${i.title}`);
  closeDatabase();
  const A2 = seedSurgeFixture(1000);
  const big = surge.loadSurge(A2).items.map((i) => `${i.kind}:${i.title}`);
  closeDatabase();
  assert.deepEqual(big, small);
  assert.ok(small.includes('post:Post spike'), 'a post far above its own history surfaces');
  assert.ok(small.includes('post:Post accel'), 'thin history: beating every earlier interval surfaces');
  assert.ok(!small.includes('post:Post steady'), 'a big post growing at its usual pace does not');
  assert.ok(!small.includes('post:Post cliff'), 'a prior far below its peers\' scale is a baseline cliff');
  assert.ok(small.includes('release:Scale Single'));
});

test('U26 surge: the own-history gate is the only growth gate', () => {
  const base = { residual: null, _priorRates: [] };
  assert.equal(surge._passesOwnHistory({ ...base, logRatePerDay: 0.5 }), false, 'no prior interval → nothing to compare with');
  assert.equal(surge._passesOwnHistory({ ...base, logRatePerDay: 0.5, _priorRates: [0.1, 0.4] }), true);
  assert.equal(surge._passesOwnHistory({ ...base, logRatePerDay: 0.3, _priorRates: [0.1, 0.4] }), false);
  assert.equal(surge._passesOwnHistory({ ...base, logRatePerDay: -0.1, _priorRates: [-0.5] }), false, 'shrinking is never a surge');
  assert.equal(surge._passesOwnHistory({ logRatePerDay: 0.01, residual: surge.SURGE_MIN_RESIDUAL }), true);
  assert.equal(surge._passesOwnHistory({ logRatePerDay: 0.9, residual: surge.SURGE_MIN_RESIDUAL - 0.01 }), false);
});

// ── 3 · freshness board ────────────────────────────────────────────────────

test('U26 freshness: stale = age > 3 × the lane\'s expected interval (0.5d / 1d / 7d lanes)', () => {
  const { recordConnectionCapture } = require('../electron/v2/write-models/connection-freshness');
  const NOW = '2026-09-24T12:00:00.000Z';
  const nowMs = Date.parse(NOW);
  const at = (days) => new Date(nowMs - days * DAY_MS).toISOString();
  const cases = [
    // [platformKey, base, tier, origin, expectedInterval, freshAge, staleAge]
    ['youtube', 'youtube', 'social', 'api', 0.5, 1.0, 1.6],
    ['instagram', 'instagram', 'social', 'scrape', 1, 2.0, 3.1],
    ['spotify', 'spotify', 'streaming', 'passive', 7, 14, 21.5],
  ];
  for (const [pk, base, tier, origin, interval, freshAge, staleAge] of cases) {
    for (const [age, want] of [[freshAge, 'fresh'], [interval * 3, 'due-soon'], [staleAge, 'stale']]) {
      const db = freshDb();
      db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
        .run('acct-u26', 'Lane Artist', NOW, NOW);
      db.prepare(`INSERT INTO account_platforms (account_id, platform_key, base_platform, enabled, created_at, updated_at)
        VALUES ('acct-u26', ?, ?, 1, ?, ?)`).run(pk, base, NOW, NOW);
      recordConnectionCapture({
        accountId: 'acct-u26', platformKey: pk, basePlatform: base, sourceTier: tier,
        sourceOrigin: origin, captureOutcome: 'ok', rowCount: 1, peerId: 'peer-u26', nowSyncedIso: at(age),
      });
      const b = board.computeFreshnessBoard('acct-u26', { nowSyncedIso: NOW });
      const conn = b.artists[0].personas[0].connections[0];
      assert.equal(conn.expectedIntervalDays, interval, `${origin} lane interval`);
      assert.equal(conn.staleAfterDays, interval * 3, `${origin} lane stale-after`);
      assert.equal(conn.status, want, `${origin} lane at ${age}d is ${want}`);
      closeDatabase();
    }
  }
  assert.equal(board._cadenceLane('groover', 'pitching', 'passive'), 'pitching');
  assert.equal(board.staleAfterDaysForLane('pitching'), 21);
});

// ── 4 · discography young-evidence guard ───────────────────────────────────

test('U26 discography: a five-year-old song first captured last week is guarded; observed history lifts it', () => {
  const anchor = '2026-06-30T00:00:00.000Z';
  const d = (n) => new Date(Date.parse(anchor) - n * DAY_MS).toISOString();
  assert.equal(disco._isThinHistoryForWindow([d(8), anchor], anchor, 7 * DAY_MS), true);
  assert.equal(disco._isThinHistoryForWindow([d(15), d(8), anchor], anchor, 7 * DAY_MS), false);
  assert.equal(disco._isThinHistoryForWindow([d(8), anchor], anchor, 0), false, 'all-time has no prior window');
  assert.equal(disco._isThinHistoryForWindow(
    [{ captured_at: d(15), streams: null }, { captured_at: d(8), streams: 5 }, { captured_at: anchor, streams: 9 }],
    anchor, 7 * DAY_MS,
  ), true, 'a capture with no reading is not evidence');

  const delta = { current: 1100, prior: 1000, abs: 100, pct: 10 };
  const guarded = disco._guardYoungPct(delta, '2021-01-01', anchor, 7 * DAY_MS, [d(8), anchor]);
  assert.equal(guarded.pct, null);
  assert.equal(guarded.pctReason, 'young');
  assert.equal(guarded.abs, 100, 'the absolute gain is untouched');
  const kept = disco._guardYoungPct(delta, '2021-01-01', anchor, 7 * DAY_MS, [d(14), d(8), anchor]);
  assert.equal(kept.pct, 10);

  // End to end through loadDiscography.
  const db = freshDb();
  const A = 'aaaaaaaa-0000-0000-0000-00000000u26d';
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?, ?, NULL, ?, ?)')
    .run(A, 'Catalog Artist', NOW_ISO, NOW_ISO);
  for (const [id, pts] of [
    ['r-thin', [[8, 1000], [0, 1100]]],
    ['r-seen', [[14, 950], [8, 1000], [0, 1100]]],
  ]) {
    db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
      VALUES (?, ?, ?, 'single', '2021-01-01', ?, '{}', ?, ?)`).run(id, A, id, `title:${id}`, NOW_ISO, NOW_ISO);
    for (const [n, v] of pts) {
      db.prepare(`INSERT INTO release_metric_points (release_id, account_id, platform_key, captured_at, streams, source, payload_json)
        VALUES (?, ?, 'spotify', ?, ?, 'imported', '{}')`).run(id, A, d(n), v);
    }
  }
  const out = disco.loadDiscography(A);
  const thin = out.releases.find((r) => r.id === 'r-thin');
  const seen = out.releases.find((r) => r.id === 'r-seen');
  assert.equal(thin.combinedGain.pct, null);
  assert.equal(thin.combinedGain.pctReason, 'young');
  assert.equal(thin.combinedGain.gain, 100);
  assert.equal(seen.combinedGain.pct, 10);
  assert.equal(seen.combinedGain.pctReason, null);
  closeDatabase();
});
