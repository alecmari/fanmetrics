'use strict';

// optimize-16 · U24 (2026-09-24) — Explore › Audience summary tiles measured a
// change across a SOURCE switch. Elias Thorne's Facebook page read `unknown`,
// then `og_likes` (page likes), then `exact` (followers) inside one 365-day
// window, and the tile printed "15,845 · +15,352 · +3114% since SEP 22, 2025".
// The rule (Today's, U4 — source-span.js): a change is measured only between
// readings of the same followers_source; a switch is said out loud.
//
// The points below are real rows from the owner's database (daily_snapshots,
// account a622d8bb…), thinned to the transitions.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const esm = (...p) => import('file://' + path.resolve(ROOT, ...p));

const pts = (rows) => rows.map(([date, value, source]) => ({ date, value, source }));

const FACEBOOK = pts([
  ['2025-09-22', 493, 'unknown'], ['2025-10-15', 83, 'unknown'], ['2026-04-20', 13000, 'unknown'],
  ['2026-04-21', 13000, null], ['2026-05-25', 13000, 'rounded'], ['2026-05-31', 13659, 'og_likes'],
  ['2026-06-12', 13000, 'rounded'], ['2026-06-23', 13630, 'og_likes'], ['2026-08-11', 13553, 'og_likes'],
  ['2026-09-14', 13520, 'og_likes'], ['2026-09-21', 15845, 'exact'],
]);
const INSTAGRAM = pts([
  ['2025-09-22', 7112, 'unknown'], ['2025-10-15', 16700, 'unknown'], ['2026-04-20', 27700, 'unknown'],
  ['2026-04-21', 27719, null], ['2026-06-23', 27586, null], ['2026-08-10', 27885, null],
  ['2026-08-11', 27876, 'exact'], ['2026-08-18', 27944, null], ['2026-09-14', 27951, 'exact'],
  ['2026-09-21', 36802, 'exact'],
]);
const YOUTUBE_2 = pts([
  ['2025-09-22', 2800, 'unknown'], ['2025-10-15', 2800, 'unknown'], ['2026-05-18', 3000, 'unknown'],
  ['2026-05-28', 13900, null], ['2026-06-23', 14400, null], ['2026-09-14', 14400, null],
  ['2026-09-21', 14400, null],
]);
// A series whose provider carries no provenance: compared as-is, unchanged.
const TWITCH = [{ date: '2026-06-01', value: 2979 }, { date: '2026-09-21', value: 2960 }];

function history() {
  const plat = (platformKey, basePlatform, username, points) => ({
    platformKey, basePlatform, label: basePlatform, username,
    followerSeries: { points }, listenerSeries: { points: [] },
  });
  return { platforms: [
    plat('facebook', 'facebook', 'eliasthornemusic', FACEBOOK),
    plat('instagram', 'instagram', 'eliasthornemusic', INSTAGRAM),
    plat('youtube_2', 'youtube', 'themrsynthmanofficial', YOUTUBE_2),
    plat('twitch', 'twitch', 'eliasthorne', TWITCH),
  ] };
}

async function loadVM() {
  globalThis.window = { api: { data: { history: async () => history() } } };
  try {
    const { loadExploreAudienceVM } = await esm('renderer', 'social', 'adapters', 'explore-audience-adapter.js');
    return await loadExploreAudienceVM('a622d8bb-ad69-45db-a80e-7bb7b7547ce7');
  } finally {
    delete globalThis.window;
  }
}

const byKey = (vm, k) => vm.accounts.find((a) => a.platformKey === k && a.kind === 'followers');

test('U24 · Facebook: og_likes → exact inside the window has NO like-for-like change (was +15,352 · +3114%)', async () => {
  const fb = byKey(await loadVM(), 'facebook');
  assert.equal(fb.latest.value, 15845);
  assert.equal(fb.windowChange.change, null, 'one exact reading — no change can be measured');
  assert.equal(fb.windowChange.pctChange, null);
  assert.equal(fb.windowChange.sourceChanged, true);
  assert.equal(fb.delta90.change, null, 'the 90-day chip refuses too');
  assert.equal(fb.delta90.sourceChanged, true);
});

test('U24 · Instagram: measured from the first live capture of its source family, labelled (was +29,690 · +417.5% since SEP 22, 2025)', async () => {
  const ig = byKey(await loadVM(), 'instagram');
  // 2026-09-25 optimize-16 w0bi: source FAMILY rule (orchestrator decision;
  // DATA-BLUEPRINT F1 "stamping began is not a source change"): untagged and
  // 'exact' are one instrument, so the span starts at the first live capture
  // (Apr 21, untagged 27,719), not at the first 'exact' stamp (Aug 11). The
  // legacy 'unknown' rows are still left out, so the switch is still said.
  assert.deepEqual(ig.windowChange, {
    change: 9083, pctChange: 32.8, fromDate: '2026-04-21', toDate: '2026-09-21', sourceChanged: true,
  });
});

test('U24 · YouTube @themrsynthmanofficial: the unknown→null step (3,000 → 13,900) is not growth (was +414.3%)', async () => {
  const yt = byKey(await loadVM(), 'youtube_2');
  assert.deepEqual(yt.windowChange, {
    change: 500, pctChange: 3.6, fromDate: '2026-05-28', toDate: '2026-09-21', sourceChanged: true,
  });
  assert.equal(yt.delta90.change, 0, 'a like-for-like 90-day baseline exists (Jun 23)');
  assert.equal(yt.delta90.sourceChanged, true);
});

test('U24 · a series with no provenance is compared exactly as before', async () => {
  const tw = byKey(await loadVM(), 'twitch');
  assert.deepEqual(tw.windowChange, { change: -19, pctChange: -0.6, fromDate: '2026-06-01', toDate: '2026-09-21' });
});

// 2026-09-25 optimize-16 w2a1: RETIRED with the markup it pinned — the U24 tiles (retired by DESIGN-1.6 §5.5 rebuilt Audience as one seven-section page (screens/explore/audience/**); this invariant is pinned on the new page in tests/opt-w2a1-u26-*.test.js.
//   was: test('U24 · the tiles say "(source changed)" and state the reason instead of a number')
