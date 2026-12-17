'use strict';

// stream-lift.js — GROUND-TRUTH §3 cumulative-difference math, tested hard.
// streams are CUMULATIVE: lift = (last − first) in-window per platform, clamp
// negatives (restatements), NEVER SUM. < 2 points → honest null.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'stream-lift-'));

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
const { upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');
const { computeStreamLift, _addDays } = require('../electron/v2/read-models/stream-lift');

const A = 'aaaaaaaa-0000-0000-0000-0000000lift1';
const R = 'rrrrrrrr-0000-0000-0000-0000000lift1';
const NOW = '2026-06-01T00:00:00Z';
let _n = 0;

// release_date anchor = 2026-03-01 → 30-day window [2026-03-01, 2026-03-31].
function seed(points, releaseDate = '2026-03-01') {
  closeDatabase();
  bootstrap(path.join(TEST_BASE, `sl-${++_n}.sqlite`));
  const db = getDb();
  db.prepare('INSERT INTO accounts (id, name, archived_at, created_at, updated_at) VALUES (?,?,?,?,?)')
    .run(A, 'Artist', null, NOW, NOW);
  db.prepare(`INSERT INTO releases (id, account_id, title, release_type, release_date, canonical_key, payload_json, created_at, updated_at)
    VALUES (?,?,?,'single',?,?, '{}', ?, ?)`).run(R, A, 'Song', releaseDate, `title:${R}`, NOW, NOW);
  for (const p of points) {
    upsertReleaseMetricPoint({ releaseId: R, platformKey: p.platform || 'spotify', capturedAt: p.at, streams: p.streams });
  }
  return db;
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

test('_addDays is UTC-safe (no off-by-one)', () => {
  assert.equal(_addDays('2026-03-01', 30), '2026-03-31');
  assert.equal(_addDays('2026-12-31', 1), '2027-01-01');
});

test('lift DIFFERENCES cumulative endpoints (never sums)', () => {
  seed([
    { at: '2026-03-05T00:00:00Z', streams: 1000 },
    { at: '2026-03-20T00:00:00Z', streams: 1500 },
  ]);
  const res = computeStreamLift(A, R);
  const sp = res.byPlatform.find((p) => p.platformKey === 'spotify');
  assert.equal(sp.lift, 500, 'lift = last − first (1500 − 1000)');
  assert.notEqual(sp.lift, 2500, 'NOT the sum of the points');
  assert.equal(res.totalLift, 500);
  assert.equal(res.hasData, true);
  assert.equal(res.anchorSource, 'release_date');
  assert.equal(res.windowStart, '2026-03-01');
  assert.equal(res.windowEnd, '2026-03-31');
});

test('a negative difference (restatement) is clamped to 0, never shown negative', () => {
  seed([
    { at: '2026-03-05T00:00:00Z', streams: 2000 },
    { at: '2026-03-20T00:00:00Z', streams: 1800 }, // restated down
  ]);
  const res = computeStreamLift(A, R);
  const sp = res.byPlatform.find((p) => p.platformKey === 'spotify');
  assert.equal(sp.lift, 0, 'clamped to 0 (−200 restatement not shown)');
  assert.equal(res.totalLift, 0);
});

test('window boundaries are inclusive; out-of-window points are excluded', () => {
  seed([
    { at: '2026-03-01T00:00:00Z', streams: 100 },   // exactly windowStart — included as first
    { at: '2026-03-31T23:59:00Z', streams: 600 },   // on windowEnd date — included as last
    { at: '2026-04-05T00:00:00Z', streams: 9999 },  // after window — excluded
    { at: '2026-02-20T00:00:00Z', streams: 10 },    // before window — excluded
  ]);
  const res = computeStreamLift(A, R);
  const sp = res.byPlatform.find((p) => p.platformKey === 'spotify');
  assert.equal(sp.points, 2, 'only the two in-window points count');
  assert.equal(sp.first, 100);
  assert.equal(sp.last, 600);
  assert.equal(sp.lift, 500, 'the 9999 after-window reading does not leak into the lift');
});

test('a single in-window point yields an HONEST null lift (no fabricated number)', () => {
  seed([{ at: '2026-03-10T00:00:00Z', streams: 1234 }]);
  const res = computeStreamLift(A, R);
  const sp = res.byPlatform.find((p) => p.platformKey === 'spotify');
  assert.equal(sp.points, 1);
  assert.equal(sp.lift, null, 'one point → null, not a fake 0 or the raw level');
  assert.equal(res.totalLift, null, 'no non-null platform → totalLift null');
  assert.equal(res.hasData, false);
});

test('multi-platform: totalLift sums per-platform deltas (not cumulative points)', () => {
  seed([
    { platform: 'spotify',    at: '2026-03-05T00:00:00Z', streams: 1000 },
    { platform: 'spotify',    at: '2026-03-20T00:00:00Z', streams: 1500 }, // +500
    { platform: 'applemusic', at: '2026-03-06T00:00:00Z', streams: 300 },
    { platform: 'applemusic', at: '2026-03-25T00:00:00Z', streams: 1100 }, // +800
  ]);
  const res = computeStreamLift(A, R);
  assert.equal(res.totalLift, 1300, '500 + 800 — sum of DELTAS, not of cumulative readings');
  assert.equal(res.byPlatform.length, 2);
});

test('anchor falls back to release_date; uses release_insights add-date when present', () => {
  // No insights → release_date anchor.
  let db = seed([{ at: '2026-03-10T00:00:00Z', streams: 50 }]);
  assert.equal(computeStreamLift(A, R).anchorSource, 'release_date');

  // Add an earlier insight row → anchor becomes its (earliest) captured_at date.
  db.prepare(`INSERT INTO release_insights (account_id, release_id, platform_key, captured_at, kind, label)
    VALUES (?,?,?,?,?,?)`).run(A, R, 'spotify', '2026-02-15T00:00:00Z', 'engagement', 'mal');
  const res = computeStreamLift(A, R);
  assert.equal(res.anchorSource, 'release_insights');
  assert.equal(res.anchorDate, '2026-02-15');
  assert.equal(res.windowEnd, _addDays('2026-02-15', 30));
});

test('no anchor (no insights, no release_date) → honest empty result', () => {
  seed([{ at: '2026-03-10T00:00:00Z', streams: 50 }], null);
  const res = computeStreamLift(A, R);
  assert.equal(res.anchorDate, null);
  assert.equal(res.hasData, false);
  assert.deepEqual(res.byPlatform, []);
  assert.equal(res.totalLift, null);
});

test('missing db / accountId / releaseId → honest empty (never throws)', () => {
  seed([{ at: '2026-03-10T00:00:00Z', streams: 50 }]);
  assert.equal(computeStreamLift(null, R, { db: null }).hasData, false);
  assert.equal(computeStreamLift(A, null).hasData, false);
});

// YT-CHECK (numbers-17 F-U2, owner rule 6): `youtube` (video) and `youtubemusic`
// are SEPARATE services. The registry's ONE metric-key fold merges them only on
// a real HANDOFF (the video lane's newest reading is strictly before the music
// lane's first), so a release with two CONCURRENT counters yields two
// byPlatform entries and totalLift is their honest sum, while a handoff is one
// counter and is never double counted in the Attribution readout.
test('concurrent youtube + youtubemusic lanes are TWO services (the conditional fold does not merge them)', () => {
  seed([
    { platform: 'spotify',      at: '2026-03-05T00:00:00Z', streams: 1000 },
    { platform: 'spotify',      at: '2026-03-20T00:00:00Z', streams: 1500 }, // +500
    { platform: 'youtube',      at: '2026-03-06T00:00:00Z', streams: 200 },
    { platform: 'youtube',      at: '2026-03-15T00:00:00Z', streams: 260 },  // +60
    { platform: 'youtubemusic', at: '2026-03-10T00:00:00Z', streams: 210 },
    { platform: 'youtubemusic', at: '2026-03-25T00:00:00Z', streams: 340 },  // +130
  ]);
  const res = computeStreamLift(A, R);
  assert.equal(res.byPlatform.filter((p) => p.platformKey === 'youtube').length, 1);
  assert.equal(res.byPlatform.filter((p) => p.platformKey === 'youtubemusic').length, 1);
  assert.equal(res.byPlatform.find((p) => p.platformKey === 'youtube').lift, 60);
  assert.equal(res.byPlatform.find((p) => p.platformKey === 'youtubemusic').lift, 130);
  assert.equal(res.totalLift, 690, 'spotify 500 + youtube 60 + youtubemusic 130');
});

test('a youtube lane that ENDS before the youtubemusic lane begins is one counter (handoff): counted once', () => {
  seed([
    { platform: 'youtube',      at: '2026-03-06T00:00:00Z', streams: 200 },
    { platform: 'youtube',      at: '2026-03-12T00:00:00Z', streams: 260 },
    { platform: 'youtubemusic', at: '2026-03-18T00:00:00Z', streams: 270 },
    { platform: 'youtubemusic', at: '2026-03-25T00:00:00Z', streams: 340 },
  ]);
  const res = computeStreamLift(A, R);
  assert.equal(res.byPlatform.length, 1);
  assert.equal(res.byPlatform[0].platformKey, 'youtubemusic');
  assert.equal(res.byPlatform[0].first, 200);
  assert.equal(res.byPlatform[0].last, 340);
  assert.equal(res.byPlatform[0].lift, 140, 'one merged cumulative difference, not 60 + 70');
  assert.equal(res.totalLift, 140);
});

test('the handoff is judged on the whole history: a youtube lane that ended BEFORE the window still folds', () => {
  // Window is Mar 1–31; the video lane ended in February, the music lane starts in March.
  seed([
    { platform: 'youtube',      at: '2026-02-10T00:00:00Z', streams: 3000 },
    { platform: 'youtube',      at: '2026-02-20T00:00:00Z', streams: 3200 },
    { platform: 'youtubemusic', at: '2026-03-04T00:00:00Z', streams: 3250 },
    { platform: 'youtubemusic', at: '2026-03-22T00:00:00Z', streams: 3400 },
  ]);
  const res = computeStreamLift(A, R);
  assert.equal(res.byPlatform.length, 1);
  assert.equal(res.byPlatform[0].platformKey, 'youtubemusic');
  assert.equal(res.byPlatform[0].lift, 150);
});

// A release with data on ONLY youtubemusic stays "YouTube Music" — never relabelled "YouTube".
test('youtubemusic-only data stays the youtubemusic service', () => {
  seed([
    { platform: 'youtubemusic', at: '2026-03-04T00:00:00Z', streams: 50 },
    { platform: 'youtubemusic', at: '2026-03-22T00:00:00Z', streams: 90 },
  ]);
  const res = computeStreamLift(A, R);
  assert.equal(res.byPlatform.length, 1);
  assert.equal(res.byPlatform[0].platformKey, 'youtubemusic');
  assert.equal(res.byPlatform[0].lift, 40);
  assert.equal(res.totalLift, 40);
});
