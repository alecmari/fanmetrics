'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Spotify capture shaper — songs window-classification tests.
// (3.6 capture-accuracy fix: windowed numStreams must NEVER populate allTimeStreams)
//
// Proves:
//   1. _windowFromSongsUrl classifies time-filter params correctly.
//   2. A windowed-only capture (28d URL) leaves releases[].allTimeStreams null
//      in the built payload.
//   3. A 7-day capture leaves allTimeStreams null and puts the count nowhere
//      harmful (verified by checking the payload — windowed count is NOT in
//      the cumulative column).
//   4. Unknown / absent time-filter → conservative null (never allTimeStreams).
//   5. A hypothetical all-time capture → allTimeStreams populated.
//   6. Mixed windows: 28d + 7d songs responses merge by title; allTimeStreams null
//      (neither was all-time).
//   7. Window stored on state.relDataByWindow, not flat relData.
// ─────────────────────────────────────────────────────────────────────────────

const test   = require('node:test');
const assert = require('node:assert/strict');

const shaper = require('../electron/capture/shapers/spotify');

const ARTIST = '5VwbPHL6PkVk9LXCpQ2V9Z';
const AEV    = `https://generic.wg.spotify.com/audience-engagement-view/v1/artist/${ARTIST}`;
const CAT    = `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST}/songs`;

// Minimal stats fixture to satisfy the empty-harvest guard.
const STATS_28D = {
  streams:   { current_period_agg: '5362' },
  listeners: { current_period_agg: '2803' },
  followers: { current_period_agg: '2030' },
};

// Songs fixture with windowed numStreams values.
const SONGS_28D = {
  songs: [
    { trackName: 'Paper Lanterns', numStreams: '3293', numListeners: '1240', numSavers: '88' },
    { trackName: 'September',      numStreams: '1100', numListeners: '420',  numSavers: '34' },
  ],
};

const SONGS_7D = {
  songs: [
    { trackName: 'Paper Lanterns', numStreams: '861',  numListeners: '340',  numSavers: '22' },
  ],
};

// Hypothetical all-time fixture (not confirmed live as of 2026-06-11, but the
// classification rule must handle it when it eventually appears).
const SONGS_ALL_TIME = {
  songs: [
    { trackName: 'Paper Lanterns', numStreams: '56471', numListeners: '22000', numSavers: '1800' },
  ],
};

// ── 1. _windowFromSongsUrl classification ────────────────────────────────────

test('_windowFromSongsUrl: 28day → 28d', () => {
  assert.equal(shaper._windowFromSongsUrl(`${CAT}?time-filter=28day`), '28d');
});

test('_windowFromSongsUrl: 7day → 7d', () => {
  assert.equal(shaper._windowFromSongsUrl(`${CAT}?time-filter=7day`), '7d');
});

test('_windowFromSongsUrl: 90day → 90d', () => {
  assert.equal(shaper._windowFromSongsUrl(`${CAT}?time-filter=90day`), '90d');
});

test('_windowFromSongsUrl: 12month → 12mo', () => {
  assert.equal(shaper._windowFromSongsUrl(`${CAT}?time-filter=12month`), '12mo');
});

test('_windowFromSongsUrl: alltime → all-time', () => {
  assert.equal(shaper._windowFromSongsUrl(`${CAT}?time-filter=alltime`), 'all-time');
});

test('_windowFromSongsUrl: lifetime → all-time', () => {
  assert.equal(shaper._windowFromSongsUrl(`${CAT}?time-filter=lifetime`), 'all-time');
});

test('_windowFromSongsUrl: missing param → unknown', () => {
  assert.equal(shaper._windowFromSongsUrl(`${CAT}`), 'unknown');
});

test('_windowFromSongsUrl: unrecognised value → unknown (conservative)', () => {
  assert.equal(shaper._windowFromSongsUrl(`${CAT}?time-filter=custom_range`), 'unknown');
});

// ── 2. 28d-only capture: allTimeStreams null in payload ───────────────────────

test('28d windowed songs: allTimeStreams is null (must not corrupt cumulative column)', () => {
  const state = shaper.createState();
  // Stats event (so payload is not an empty harvest)
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  // 28d songs response — the three bad values (3272 / 861 / 3293) would hit this path
  shaper.shape({ url: `${CAT}?time-filter=28day`, json: SONGS_28D }, state);

  const p = shaper.buildPayload(state);

  assert.equal(p.releases.length, 2);
  const cooler = p.releases.find(r => r.title === 'Paper Lanterns');
  assert.ok(cooler, 'Paper Lanterns must be in releases');
  assert.equal(cooler.allTimeStreams, null,
    'BUG FIX: 28d windowed numStreams (3293) must NOT populate allTimeStreams — was data corruption');
  // 28d count should not appear in last7dStreams either (it is a 28d, not 7d, window)
  assert.equal(cooler.last7dStreams, null,
    '28d count must not appear in last7dStreams (that slot is for 7d windows)');
  // Signals listeners from the 28d window should still be present
  assert.equal(cooler.signals.listeners28d, 1240, 'listeners28d signal preserved');
  // Window bookkeeping
  assert.ok(cooler.signals.observedWindows.includes('28d'), 'observedWindows records 28d');
});

// ── 3. 7d-only capture ───────────────────────────────────────────────────────

test('7d windowed songs: allTimeStreams null; 7d count visible in last7dStreams', () => {
  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-06-01&to_date=2026-06-08`, json: STATS_28D }, state);
  shaper.shape({ url: `${CAT}?time-filter=7day`, json: SONGS_7D }, state);

  const p = shaper.buildPayload(state);

  const cooler = p.releases.find(r => r.title === 'Paper Lanterns');
  assert.ok(cooler, 'Paper Lanterns present');
  assert.equal(cooler.allTimeStreams, null,
    '7d windowed numStreams (861) must NOT be in allTimeStreams');
  assert.equal(cooler.last7dStreams, 861,
    '7d count (861) must be in last7dStreams');
});

// ── 4. Unknown/absent window: conservative null ───────────────────────────────

test('missing time-filter param: allTimeStreams stays null (conservative)', () => {
  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  // URL has no time-filter param — classified as 'unknown'
  shaper.shape({ url: `${CAT}`, json: SONGS_28D }, state);

  const p = shaper.buildPayload(state);

  const cooler = p.releases.find(r => r.title === 'Paper Lanterns');
  assert.ok(cooler, 'Paper Lanterns present');
  assert.equal(cooler.allTimeStreams, null,
    'unknown window → conservative null; never writes to the cumulative column');
  assert.equal(cooler.last7dStreams, null,
    'unknown window → last7dStreams also null');
});

// ── 5. All-time capture: allTimeStreams populated (the one correct case) ──────

test('all-time songs (hypothetical): allTimeStreams populated correctly', () => {
  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  // Hypothetical all-time time-filter — the only case where allTimeStreams should be set
  shaper.shape({ url: `${CAT}?time-filter=lifetime`, json: SONGS_ALL_TIME }, state);

  const p = shaper.buildPayload(state);

  const cooler = p.releases.find(r => r.title === 'Paper Lanterns');
  assert.ok(cooler, 'Paper Lanterns present');
  assert.equal(cooler.allTimeStreams, 56471,
    'all-time window: numStreams (56471) must populate allTimeStreams');
  assert.equal(cooler.last7dStreams, null,
    'last7dStreams null when only all-time was observed');
});

// ── 6. Mixed windows: 28d + 7d; allTimeStreams stays null ─────────────────────

test('mixed 28d + 7d songs: merged by title; allTimeStreams null (neither is all-time)', () => {
  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  // 28d response first (the dashboard default)
  shaper.shape({ url: `${CAT}?time-filter=28day`, json: SONGS_28D }, state);
  // 7d response (user switches the window in the UI)
  shaper.shape({ url: `${CAT}?time-filter=7day`, json: SONGS_7D }, state);

  const p = shaper.buildPayload(state);

  // Both responses reference "Paper Lanterns" → must be merged (not duplicated)
  const coolerEntries = p.releases.filter(r => r.title === 'Paper Lanterns');
  assert.equal(coolerEntries.length, 1, 'Paper Lanterns must appear exactly once (merged)');

  const cooler = coolerEntries[0];
  assert.equal(cooler.allTimeStreams, null,
    'mixed 28d+7d: allTimeStreams must stay null — neither window is all-time');
  assert.equal(cooler.last7dStreams, 861,
    'mixed: 7d count (861) lands in last7dStreams');
  // Listeners come from whichever window set them first (28d in this order)
  assert.ok(cooler.signals.listeners28d != null, 'listeners28d preserved from 28d response');
  // Both windows tracked
  assert.ok(cooler.signals.observedWindows.includes('28d'), 'observedWindows includes 28d');
  assert.ok(cooler.signals.observedWindows.includes('7d'), 'observedWindows includes 7d');
});

// ── HARD-010: all-time-window 0 must not clobber the real 28d-only signals ────
// The all-time catalog /songs response populates allTimeStreams but sends the
// 28-day-only metrics (numListeners/numSavers/numCanvasViews) as a literal 0.
// That 0 is a window artifact — it must neither seed nor block the real 28d value.
const SONGS_ALL_TIME_ZERO_28D = {
  songs: [
    // all-time cumulative streams present; listeners/savers/canvas zeroed by the window.
    { trackName: 'Paper Lanterns', numStreams: '56471', numListeners: '0', numSavers: '0', numCanvasViews: '0' },
  ],
};

test('HARD-010: all-time numListeners=0 then 28d numListeners=1240 → listeners28d=1240 (not 0)', () => {
  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  // All-time fires FIRST (sets allTimeStreams, sends 28d-only metrics as 0)…
  shaper.shape({ url: `${CAT}?time-filter=lifetime`, json: SONGS_ALL_TIME_ZERO_28D }, state);
  // …then the user opens the 28d view with the REAL listeners/savers.
  shaper.shape({ url: `${CAT}?time-filter=28day`, json: SONGS_28D }, state);

  const p = shaper.buildPayload(state);
  const cooler = p.releases.find(r => r.title === 'Paper Lanterns');
  assert.ok(cooler, 'Paper Lanterns present');
  // allTimeStreams from the all-time window is authoritative and kept.
  assert.equal(cooler.allTimeStreams, 56471, 'all-time cumulative streams preserved');
  // The real 28d signals win over the all-time-window 0 artifact.
  assert.equal(cooler.signals.listeners28d, 1240, 'real 28d listeners must overwrite all-time 0');
  assert.equal(cooler.signals.saves28d, 88, 'real 28d savers must overwrite all-time 0');
});

test('HARD-010: all-time-only capture leaves 28d-only signals null (0 demoted, not fabricated)', () => {
  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  shaper.shape({ url: `${CAT}?time-filter=lifetime`, json: SONGS_ALL_TIME_ZERO_28D }, state);

  const p = shaper.buildPayload(state);
  const cooler = p.releases.find(r => r.title === 'Paper Lanterns');
  assert.ok(cooler, 'Paper Lanterns present');
  assert.equal(cooler.allTimeStreams, 56471, 'all-time streams kept');
  // No 28d window was ever observed → an honest null, NOT the window-artifact 0.
  assert.equal(cooler.signals.listeners28d == null, true, 'listeners28d null (all-time 0 demoted)');
  assert.equal(cooler.signals.saves28d == null, true, 'saves28d null (all-time 0 demoted)');
});

test('HARD-010: a genuine 28d 0 IS authoritative (real zero preserved, not demoted)', () => {
  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  // A track that genuinely had 0 listeners in the 28d window.
  shaper.shape({ url: `${CAT}?time-filter=28day`, json: {
    songs: [{ trackName: 'Quiet Track', numStreams: '5', numListeners: '0', numSavers: '0' }],
  } }, state);

  const p = shaper.buildPayload(state);
  const quiet = p.releases.find(r => r.title === 'Quiet Track');
  assert.ok(quiet, 'Quiet Track present');
  // The 0 came from a REAL 28d window — it is a measurement, kept as 0 (not null).
  assert.equal(quiet.signals.listeners28d, 0, 'genuine 28d 0 preserved as 0');
  assert.equal(quiet.signals.saves28d, 0, 'genuine 28d 0 preserved as 0');
});

test('mixed 28d + 7d: second song (28d-only) gets null last7dStreams and null allTimeStreams', () => {
  const state = shaper.createState();
  shaper.shape({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D }, state);
  shaper.shape({ url: `${CAT}?time-filter=28day`, json: SONGS_28D }, state);
  shaper.shape({ url: `${CAT}?time-filter=7day`,  json: SONGS_7D  }, state);

  const p = shaper.buildPayload(state);

  // "September" appears only in the 28d response, not 7d
  const sep = p.releases.find(r => r.title === 'September');
  assert.ok(sep, 'September present');
  assert.equal(sep.allTimeStreams, null, 'September allTimeStreams null');
  assert.equal(sep.last7dStreams, null, 'September last7dStreams null (absent from 7d list)');
});

// ── 7. State shape: relDataByWindow, no relData ───────────────────────────────

test('state uses relDataByWindow keyed by window, not flat relData', () => {
  const state = shaper.createState();
  shaper.shape({ url: `${CAT}?time-filter=28day`, json: SONGS_28D }, state);
  shaper.shape({ url: `${CAT}?time-filter=7day`,  json: SONGS_7D  }, state);

  // New per-window dict
  assert.ok(typeof state.relDataByWindow === 'object', 'relDataByWindow must exist');
  assert.ok(state.relDataByWindow['28d'] != null, '28d window stored');
  assert.ok(state.relDataByWindow['7d']  != null, '7d window stored');
  // Old flat relData field must NOT exist on state (it was removed)
  assert.ok(!('relData' in state), 'flat relData field must not exist on state (removed)');
});
