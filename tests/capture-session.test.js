'use strict';

// Capture Window (3.6) — CaptureRun orchestration tests: checklist progress %,
// canImport gating, status events, source_origin tagging, lifecycle.

const test = require('node:test');
const assert = require('node:assert/strict');

const { CaptureRun } = require('../electron/capture/capture-session');
const { getSpec } = require('../electron/internal-tier/observer/checklist-spec');

const ARTIST = '5VwbPHL6PkVk9LXCpQ2V9Z';
const AEV = `https://generic.wg.spotify.com/audience-engagement-view/v1/artist/${ARTIST}`;

const STATS_28D = { streams: { current_period_agg: '5362' }, followers: { current_period_agg: '2030' } };
const LOCATIONS = { geography: [{ name: 'United States', num: '1252' }] };
const TOP_CITIES = { geography: [{ name: 'London', num: '54', region: 'ENG', country: 'GB' }] };
const GENDER = { female: '40', male: '55', nonbinary: '1', unknown: '4' };
const GENDER_BY_AGE = { age_18_24: '24', age_25_34: '37' };
const SONGS = { songs: [{ trackName: 'September', numStreams: '5362' }] };

function feedRequired(run) {
  run.handleResponse({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D });
  run.handleResponse({ url: `${AEV}/gender?time_filter=28day`, json: GENDER });
  run.handleResponse({ url: `${AEV}/gender-by-age?time_filter=28day`, json: GENDER_BY_AGE });
  run.handleResponse({ url: `${AEV}/locations?time_filter=28day`, json: LOCATIONS });
  run.handleResponse({ url: `${AEV}/top-cities?time_filter=28day`, json: TOP_CITIES });
  run.handleResponse({ url: `https://generic.wg.spotify.com/catalog-view/v1/artist/${ARTIST}/songs?time-filter=28day`, json: SONGS });
}

test('run: unknown platform throws; known platform exposes the checklist', () => {
  assert.throws(() => new CaptureRun('myspace', { accountId: 'a', runId: 'r' }), /No capture shaper/);
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });
  const status = run.getStatus();
  assert.equal(status.platform, 'spotify');
  // stepsTotal counts only the steps a user can actually do — BLOCKED roles
  // (§4: the census proved no endpoint exists) are surfaced as `blockedSteps`
  // instead of sitting in the denominator forever.
  assert.equal(status.stepsTotal, getSpec('spotify').items.filter((i) => !i.blocked).length);
  assert.equal(status.steps.length, getSpec('spotify').items.length, 'every item still renders');
  assert.equal(status.percent, 0);
  assert.equal(status.canImport, false);
  assert.equal(status.state, 'running');
  assert.ok(status.instruction, 'an instruction is always present');
});

test('run: percent = done steps / total steps; required-first instruction', () => {
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });
  run.handleResponse({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D });
  const s1 = run.getStatus();
  assert.equal(s1.stepsDone, 1);
  assert.equal(s1.percent, Math.round((1 / s1.stepsTotal) * 100));
  // The next instruction is the first unsatisfied REQUIRED item's hint (gender,
  // whose hint points at Audience ▸ Demographics), NOT the optional window toggles.
  assert.match(s1.instruction, /Demographics/i, 'gender hint comes before optional window toggles');
  assert.equal(s1.canImport, false);
});

test('run: all required steps → canImport true even with optional steps open', () => {
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });
  feedRequired(run);
  const s = run.getStatus();
  assert.equal(s.canImport, true, 'all required satisfied');
  assert.ok(s.percent < 100, 'optional 7d/12mo windows still open');
  assert.match(s.instruction, /7 days|12 months/i, 'remaining instruction points at an optional step');
});

test('run: status events fire on every observation', () => {
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });
  const seen = [];
  const off = run.onStatus((s) => seen.push(s.stepsDone));
  run.handleResponse({ url: `${AEV}/stats?from_date=2026-05-11&to_date=2026-06-08`, json: STATS_28D });
  assert.ok(seen.length >= 1, 'listener fired');
  off();
  run.handleResponse({ url: `${AEV}/gender?time_filter=28day`, json: GENDER });
  assert.equal(seen.length, 1, 'unsubscribed listener does not fire');
});

test('run: unmatched URLs are ignored and never count', () => {
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });
  const matched = run.handleResponse({ url: 'https://accounts.spotify.com/login', json: { nope: 1 } });
  assert.equal(matched, false);
  assert.equal(run.getStatus().counts.responses, 0);
});

test('run: buildPayload tags source_origin=passive + incompleteSteps', () => {
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });
  feedRequired(run);
  const p = run.buildPayload();
  assert.equal(p.source_origin, 'passive');
  assert.ok(Array.isArray(p.incompleteSteps), 'unsatisfied optional steps recorded');
  assert.ok(p.incompleteSteps.includes('stats:7d'));
  assert.equal(p.platform, 'spotify');
});

// CAP-46: `incompleteSteps` used to be computed ONLY inside buildPayload() (so
// it existed only in the stream_imports ledger, after an import actually
// happened) and was absent from getStatus() — the DTO both the companion
// panel and the main renderer poll live, mid-run, before any import. A
// consumer of getStatus() had no way to see which required roles were still
// open; only the post-hoc ledger row did.
test('CAP-46: getStatus() carries the SAME incompleteSteps list buildPayload() attaches to the ledger', () => {
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });
  feedRequired(run);

  const status = run.getStatus();
  assert.ok(Array.isArray(status.incompleteSteps), 'incompleteSteps present on the live status DTO');
  assert.ok(status.incompleteSteps.includes('stats:7d'), 'the same unsatisfied role the ledger would record');

  const payload = run.buildPayload();
  assert.deepEqual(
    [...status.incompleteSteps].sort(),
    [...payload.incompleteSteps].sort(),
    'getStatus() and buildPayload() must never disagree about what is still open'
  );
});

test('run: complete capture omits incompleteSteps', () => {
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });
  feedRequired(run);
  run.handleResponse({ url: `${AEV}/stats?from_date=2026-06-01&to_date=2026-06-08`, json: STATS_28D });
  run.handleResponse({ url: `${AEV}/stats?from_date=2025-06-08&to_date=2026-06-08`, json: STATS_28D });
  // New optional checklist row (audience segments donut) — satisfy it too.
  run.handleResponse({
    url: 'https://generic.wg.spotify.com/audience-engagement-view/v1/artist/X/active-audience-headlines',
    json: { headlines: [
      { key: 'monthlyActive', percentage: 3 },
      { key: 'previouslyActive', percentage: 16 },
      { key: 'programmed', percentage: 81 },
    ], total: 53415 },
  });
  // 2026-06-15 hardening — the remaining optional per-song / per-release rows. A
  // TRULY complete walk also opens Releases, a song's Playlists + Source of streams,
  // and a release's engagement; satisfy each so the panel can reach 100%.
  run.handleResponse({
    url: `https://generic.wg.spotify.com/catalog-view/v2/artist/${ARTIST}/releases?time-filter=28day`,
    json: { releases: [{ id: 'rel1', name: 'September', releaseType: 'Single', firstReleased: '2026-05-08', songs: [{ id: 'OrkcgpNhy2bRMl66uR4UdQ' }] }] },
  });
  run.handleResponse({
    url: `https://generic.wg.spotify.com/song-stats-view/v2/artist/${ARTIST}/recording/OrkcgpNhy2bRMl66uR4UdQ/top-playlists?time-filter=1year`,
    json: { totalCount: 33, playlists: [{ name: 'Radio', streams: 246 }] },
  });
  run.handleResponse({
    url: `https://generic.wg.spotify.com/song-stats-view/v1/artist/${ARTIST}/recording/OrkcgpNhy2bRMl66uR4UdQ/sos-aggregates`,
    json: { sources: [{ sourceName: 'Editorial playlist', percentage: 50 }, { sourceName: 'Listener-owned', percentage: 50 }] },
  });
  run.handleResponse({
    url: `https://artists.spotify.com/c/artist/${ARTIST}/audience/release-engagement/rel1?country=`,
    json: { releaseName: 'September', monthlyActiveListeners: 1537, intentionalStreamers: 168 },
  });
  // Wave D — the census-proven per-song / home surfaces the checklist now
  // tracks. `song-geo` is a 3-PART role: country + city + timeline must all
  // land for the same recording before it counts.
  run.handleResponse({
    url: `https://generic.wg.spotify.com/song-stats-view/v1/artist/${ARTIST}/recording/OrkcgpNhy2bRMl66uR4UdQ/streams/country/aggregate?fromDate=2026-05-12&toDate=2026-06-08`,
    json: { geography: [{ name: 'US', localized_country: 'United States', num: 400 }] },
  });
  run.handleResponse({
    url: `https://generic.wg.spotify.com/song-stats-view/v1/artist/${ARTIST}/recording/OrkcgpNhy2bRMl66uR4UdQ/streams/city/aggregate?fromDate=2026-05-12&toDate=2026-06-08`,
    json: { geography: [{ name: 'Kansas City', region: 'MO', country: 'US', num: 90 }] },
  });
  run.handleResponse({
    url: `https://generic.wg.spotify.com/song-stats-view/v1/artist/${ARTIST}/recording/OrkcgpNhy2bRMl66uR4UdQ/streams/country/timeline?fromDate=2026-05-12&toDate=2026-06-08`,
    json: { countryTimelines: [{ countryCode: 'US', timelinePoint: [{ date: '2026-06-01', num: 12 }] }] },
  });
  run.handleResponse({
    url: `https://generic.wg.spotify.com/song-stats-view/v1/artist/${ARTIST}/recording/OrkcgpNhy2bRMl66uR4UdQ/stats?country=&fromDate=2026-05-12&toDate=2026-06-08`,
    json: { streams: { current_period_agg: 400, previous_period_agg: 380, period_change_pct: 5, current_period_timeseries: [{ x: '2026-06-01', y: 12 }] } },
  });
  run.handleResponse({
    url: `https://generic.wg.spotify.com/song-stats-view/v2/artist/${ARTIST}/recording/OrkcgpNhy2bRMl66uR4UdQ/info`,
    json: { total_stream_count: 5210, metadata: { id: 'OrkcgpNhy2bRMl66uR4UdQ', name: 'September', release_date: '2026-05-08' } },
  });
  run.handleResponse({
    url: `https://s4x-home-service.spotify.com/v1/artist-home-metrics?artistId=${ARTIST}&dateRange=28day`,
    json: { listeners: 1200, streams: 5210 },
  });
  run.handleResponse({
    url: `https://generic.wg.spotify.com/audience-engagement-view/v2/artist/${ARTIST}/annotations?from=2026-05-12&to=2026-06-08`,
    json: { timelineAnnotations: [{ date: '2026-05-08', annotations: { releasedNewMusicAnnotations: { releases: [{ id: 'rel1', name: 'September' }], total: 1 } } }] },
  });
  const s = run.getStatus();
  assert.equal(s.percent, 100);
  // `stream-sources` / `song-sources` are BLOCKED (no endpoint in the census),
  // so they are excluded from the bar rather than pinning it below 100 forever.
  assert.deepEqual(s.blockedSteps.sort(), ['song-sources', 'stream-sources']);
  const p = run.buildPayload();
  assert.ok(!('incompleteSteps' in p), 'no incompleteSteps at 100%');
});

test('run: pitching platform routes DOM polls through shapeDom', () => {
  const run = new CaptureRun('dailyplaylists', { accountId: 'a', runId: 'r' });
  assert.equal(run.kind, 'pitching');
  const advanced = run.handleDom({
    hydrated: true, artistName: 'Elias', cardCount: 2, expandedCount: 1,
    headerStats: { songs: 9, submissions: 176, approved: 46, pending: 13 },
    rows: [{ trackTitle: 'T', playlistName: 'P', playlistUrl: 'u', curatorName: 'C', rawDate: '27/05/2026', rawStatus: 'Accepted' }],
  });
  assert.equal(advanced, true);
  const s = run.getStatus();
  assert.equal(s.percent, 100, 'all three DP checklist roles satisfied (songCards + headerStats + detailRows)');
  assert.equal(s.canImport, true);
});

test('run: lifecycle — imported and closed states stop intake', () => {
  const run = new CaptureRun('spotify', { accountId: 'a', runId: 'r' });
  feedRequired(run);
  run.markImported({ ok: true, imported: 5 });
  assert.equal(run.getStatus().state, 'imported');
  assert.deepEqual(run.getStatus().importResult, { ok: true, imported: 5 });
  const after = run.handleResponse({ url: `${AEV}/stats?from_date=2026-06-01&to_date=2026-06-08`, json: STATS_28D });
  assert.equal(after, false, 'no intake after import');

  const run2 = new CaptureRun('spotify', { accountId: 'a', runId: 'r2' });
  run2.close();
  assert.equal(run2.getStatus().state, 'closed');
});
