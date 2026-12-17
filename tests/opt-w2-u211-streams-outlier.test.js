'use strict';

// tests/opt-w2-u211-streams-outlier.test.js — optimize-16 W2 integration
// (2026-09-27, u211 parity). THE one weekly-streams definition
// (presentation/weekly-streams.js normalizeCumulativeStreams) used to hold
// every non-Apple song at its running maximum, so ONE bad high reading froze
// the song until it grew past it: Elias Thorne's Amazon "Marlow" read 609 on
// May 25 between 507 and 511 and was held at 609 into September, so its real
// 531 → 534 week counted 0; "September" read 24 on Aug 30, then 3, 4, 6.
// The rule now judges each drop by the NEXT capture days only:
//   · spike   — above the level, the next two captures fall back below it but
//               not below the level: excluded (held, `spikeFrom`);
//   · bad low — below the level, the next capture is back at/above it:
//               clamped (`clampedFrom`), as before;
//   · reset   — below the level and the next capture is ALSO below it: a new
//               basis segment (`basisChange.reason 'reset'`), never a gain or
//               a loss across the break;
//   · a lower NEWEST reading is clamped until a later capture decides.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const WS = require('../electron/v2/read-models/presentation/weekly-streams.js');

const pts = (pk, list) => list.map(([d, s]) => ({ release_id: 'r', platform_key: pk, captured_at: `${d}T12:00:00Z`, streams: s }));
const vals = (rows) => rows.map((r) => r.streams);

test('spike: an isolated high reading the next two captures fall back from is excluded, flagged, and the song resumes', () => {
  const out = WS.normalizeCumulativeStreams(pts('amazon', [
    ['2026-05-11', 507], ['2026-05-18', 507], ['2026-05-25', 609], ['2026-06-01', 511], ['2026-06-09', 514],
  ]));
  assert.deepEqual(vals(out), [507, 507, 507, 511, 514]);
  assert.equal(out[2].spikeFrom, 609);
  assert.equal(out[3].clampedFrom, undefined, 'the persistent level is not a bad reading');
  assert.equal(out.some((r) => r.basisChange), false, 'a spike is not a reset');
});

test('bad low reading: a dip the next capture recovers from is clamped, exactly as before', () => {
  const out = WS.normalizeCumulativeStreams(pts('pandora', [
    ['2026-05-18', 318], ['2026-05-25', 324], ['2026-06-01', 129], ['2026-06-16', 337],
  ]));
  assert.deepEqual(vals(out), [318, 324, 324, 337]);
  assert.equal(out[2].clampedFrom, 129);
});

test('reset: a lower level that persists starts a new basis; the week across it is a marker, the weeks after it count', () => {
  const out = WS.normalizeCumulativeStreams(pts('amazon', [
    ['2026-08-17', 23], ['2026-08-23', 24], ['2026-08-30', 24], ['2026-09-07', 3], ['2026-09-13', 4], ['2026-09-20', 6],
  ]));
  assert.deepEqual(vals(out), [23, 24, 24, 3, 4, 6], 'the lifetime is the latest reading');
  assert.deepEqual(out.map((r) => r.basisSeg || 0), [0, 0, 0, 1, 1, 1]);
  assert.deepEqual(out[3].basisChange, { reason: 'reset', previous: 24, previousAt: '2026-08-30T12:00:00Z' });
  const lanes = WS.lanesFromPoints(out, 'r');
  const now = WS.weeklyStreamsChange(lanes, { endDay: '2026-09-20' });
  assert.equal(now.combined.gain, 2, 'Sep 13 → Sep 20: 4 → 6');
  const across = WS.weeklyStreamsChange(lanes, { endDay: '2026-09-07' });
  assert.equal(across.combined.gain, null, 'never a −21 loss');
  assert.equal(across.basisChanged.length, 1);
  assert.equal(WS.appleRestatements(out).length, 0, 'a reset is never disclosed as an Apple restatement');
});

test('a lower NEWEST reading is clamped until the next capture decides; two highs in a row are real growth', () => {
  assert.deepEqual(vals(WS.normalizeCumulativeStreams(pts('spotify', [['2026-09-06', 100], ['2026-09-13', 90]]))), [100, 100]);
  assert.deepEqual(vals(WS.normalizeCumulativeStreams(pts('spotify', [['2026-09-06', 100], ['2026-09-13', 200], ['2026-09-20', 150]]))), [100, 200, 200],
    'one lower reading after a high: not yet a spike (needs two)');
  assert.deepEqual(vals(WS.normalizeCumulativeStreams(pts('spotify', [['2026-09-06', 100], ['2026-09-13', 200], ['2026-09-20', 210]]))), [100, 200, 210]);
});

test('judged in capture order even when a caller interleaves two provenances of one lane', () => {
  // loadStreamsByService orders by the RAW key, then aliases youtubemusic → youtube.
  const rows = [
    { release_id: 'r', platform_key: 'youtube', captured_at: '2026-09-01T00:00:00Z', streams: 50 },
    { release_id: 'r', platform_key: 'youtube', captured_at: '2026-09-08T00:00:00Z', streams: 80 },
    { release_id: 'r', platform_key: 'youtube', captured_at: '2026-09-02T00:00:00Z', streams: 40 },
    { release_id: 'r', platform_key: 'youtube', captured_at: '2026-09-09T00:00:00Z', streams: 70 },
  ];
  assert.deepEqual(vals(WS.normalizeCumulativeStreams(rows)), [50, 80, 50, 80]);
});

test('Apple keeps its own artist-wide basis split (unchanged)', () => {
  const out = WS.normalizeCumulativeStreams(pts('applemusic', [['2026-09-06', 100], ['2026-09-12', 90], ['2026-09-19', 95]]));
  assert.equal(out[1].basisChange.reason, 'restated');
});

// ── the clone ───────────────────────────────────────────────────────────────

const { CLONE_DB } = require('./_clone-fixture.cjs');
const CLONE = CLONE_DB;
const skip = fs.existsSync(CLONE) ? false : 'the read-only clone is not on this machine';

function laneOf(db, releasePrefix, platform) {
  const rows = db.prepare(`SELECT release_id, platform_key, captured_at, streams, source, payload_json
                             FROM release_metric_points WHERE release_id LIKE ? AND platform_key = ?
                            ORDER BY captured_at`).all(`${releasePrefix}%`, platform);
  return WS.normalizeCumulativeStreams(rows);
}

test('clone · Elias Thorne Amazon: Marlow resumes after the May 25 spike; September resets on Sep 7; the week is +38', { skip }, () => {
  const db = new DatabaseSync(CLONE, { readOnly: true });
  try {
    const marlow = laneOf(db, '743638d2', 'amazon');
    const spike = marlow.find((r) => r.spikeFrom != null);
    assert.equal(String(spike.captured_at).slice(0, 10), '2026-05-25');
    assert.equal(spike.spikeFrom, 609);
    const last = marlow.filter((r) => r.streams != null).slice(-2);
    assert.deepEqual(last.map((r) => r.streams), [531, 534], 'no longer frozen at 609');

    const sept = laneOf(db, '5ce9af19', 'amazon');
    const reset = sept.find((r) => r.basisChange);
    assert.deepEqual([String(reset.captured_at).slice(0, 10), reset.basisChange.reason, reset.basisChange.previous, reset.streams], ['2026-09-07', 'reset', 24, 3]);

    const lanes = WS.lanesFromPoints(marlow, 'marlow').concat(WS.lanesFromPoints(sept, 'sept'));
    const w = WS.weeklyStreamsChange(lanes, { endDay: '2026-09-20' });
    assert.equal(w.combined.gain, 5, 'Marlow +3, September +2 (were 0 and 0)');
  } finally { db.close(); }
});
