'use strict';

// optimize-16 w2c, unit 2.3 (2026-09-27): the 1.6 release page
// (renderer/social/screens/music/release/page.js + page-model.js).
// DESIGN-1.6 §1.5 / §5.4 and the owner's habit hunt: the page leads with THIS
// WEEK on Spotify (judged against its usual week), then each other service's
// week (never added up), placements, and only then lifetime.
//
// The fixture numbers are Elias Thorne's "September (feat. Ava Lindqvist)" as
// the clone DB reads on 2026-09-27 (discography read model weekly.perPlatform:
// Spotify 21,745 → 22,644 between Sep 12 and Sep 20; Apple 462 → 521; the
// old cross-service weekly `abs` of 970 (one artist-wide window) must never be
// printed). numbers-17 (owner ruling 2026-10-12): the page now leads with the
// COMBINED gain (each service over its OWN window: 899 + 59 = 958) and the
// combined lifetime, then the per-platform breakdown.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);

function weeklySeries(start, weeks, perWeek, first) {
  const dates = []; const pts = [];
  const t0 = Date.parse(start + 'T00:00:00Z');
  for (let i = 0; i < weeks; i += 1) {
    dates.push(new Date(t0 + i * 7 * 86400000).toISOString().slice(0, 10));
    pts.push(first + perWeek * i);
  }
  return { dates, pts };
}

function vmFixture(overrides = {}) {
  const sp = weeklySeries('2026-06-28', 12, 880, 12000);
  // Spotify's last two captures are the Rule W pair the read model used.
  sp.dates.push('2026-09-20'); sp.pts.push(22644);
  sp.dates[sp.dates.length - 2] = '2026-09-12'; sp.pts[sp.pts.length - 2] = 21745;
  const ap = sp.pts.map((v) => Math.round(v / 43));
  return {
    id: 'rel-sept',
    title: 'September (feat. Ava Lindqvist)',
    releaseType: 'Single',
    releaseDate: '2026-05-08T00:00:00Z',
    isrc: 'QTZZ91328686',
    artworkUrl: null,
    placements: [],
    sparkChart: {
      hasData: true,
      dates: sp.dates,
      series: [
        { platformKey: 'spotify', points: sp.pts, measured: sp.pts.map(() => true) },
        { platformKey: 'applemusic', points: ap, measured: ap.map(() => true) },
      ],
    },
    lanesWeekly: {
      abs: 970, current: 23393, prior: 22423,
      perPlatform: [
        { platform: 'spotify', from: '2026-09-12', to: '2026-09-20', abs: 899, current: 22644, prior: 21745 },
        { platform: 'applemusic', from: '2026-09-12', to: '2026-09-19', abs: 59, current: 521, prior: 462 },
      ],
      notCaptured: [{ platform: 'soundcloud', lastCapture: '2026-05-25' }],
      joined: [], basisChanged: [], unconfirmed: [],
    },
    combinedGain: {
      gain: 958, perWeek: 958, pct: null, fromDate: '2026-09-12', toDate: '2026-09-20', spanRange: { min: 7, max: 8 }, everySpanIsWindow: false,
      coverage: { n: 2, of: 3 }, tracks: null,
      includedPlatforms: ['spotify', 'applemusic'],
      excludedPlatforms: [{ platform: 'soundcloud', label: 'SoundCloud', reason: 'not-read-recently', dataThrough: '2026-05-25' }],
    },
    combinedLifetime: {
      value: 23167, services: 3, coverage: { n: 3, of: 3 }, dataThroughFrom: '2026-05-25', dataThroughTo: '2026-09-20',
      dataThroughByPlatform: [
        { platform: 'spotify', label: 'Spotify', dataThrough: '2026-09-20' },
        { platform: 'applemusic', label: 'Apple Music', dataThrough: '2026-09-19' },
        { platform: 'soundcloud', label: 'SoundCloud', dataThrough: '2026-05-25' },
      ],
      tracks: { withReading: 1, total: 1 },
    },
    lifetimeByPlatform: [
      { platform: 'spotify', label: 'Spotify', lifetime: 22644, dataThrough: '2026-09-20', gain: 899, spanDays: 8, perWeek: 786.6, fromDate: '2026-09-12', toDate: '2026-09-20', included: true, excludedReason: null,
        spotifyOwn7d: { value: 851, day: '2026-09-20', fromDay: '2026-09-20', label: 'Spotify’s own 7-day figure' } },
      { platform: 'applemusic', label: 'Apple Music', lifetime: 521, dataThrough: '2026-09-19', gain: 59, spanDays: 7, perWeek: 59, fromDate: '2026-09-12', toDate: '2026-09-19', included: true, excludedReason: null },
      { platform: 'soundcloud', label: 'SoundCloud', lifetime: 2, dataThrough: '2026-05-25', gain: null, spanDays: null, included: false, excludedReason: 'not-read-recently' },
    ],
    tracksCoverage: { n: 1, of: 1 },
    lanesTable: [
      { platformKey: 'spotify', total: 22644, basisChange: null },
      { platformKey: 'applemusic', total: 521, basisChange: { reason: 'restated', date: '2026-09-12', previous: 519, previousDate: '2026-09-06' } },
      { platformKey: 'soundcloud', total: 2, basisChange: null },
    ],
    ...overrides,
  };
}

function ctxFixture(overrides = {}) {
  return {
    activeArtistId: 'artist-mel', artistName: 'Elias Thorne', collectRole: 'writer', mediaCache: {},
    discography: {
      today: '2026-09-27',
      releases: [],
      report: { rows: [{ id: 'rel-sept', week: { n: 851, day: '2026-09-20', partial: null }, prior: { n: 654, day: '2026-09-12', days: 8 } }] },
    },
    ...overrides,
  };
}

test('model: the lead is Spotify\'s own weekly change, week N counts from the release day to the data day', async () => {
  const { buildReleasePageModel } = await import(url('screens/music/release/page-model.js'));
  const m = buildReleasePageModel(vmFixture(), { report: ctxFixture().discography.report, today: '2026-09-27' });
  assert.equal(m.lead.key, 'spotify');
  assert.equal(m.lead.status, 'measured');
  assert.equal(m.lead.change.abs, 899);
  assert.equal(m.lead.change.from, '2026-09-12');
  assert.equal(m.lead.change.to, '2026-09-20');
  assert.equal(m.lead.change.days, 8);
  assert.equal(m.weekN, 20); // May 8 → Sep 20 = 135 days → week 20
  assert.equal(m.own.n, 851);
  assert.equal(m.own.prior.n, 654);
  assert.ok(m.lead.usual.ok, 'a usual week is computed from Spotify\'s own readings');
});

test('model: lanes are one per service and never summed; a dead lane is named, never +0', async () => {
  const { buildReleasePageModel } = await import(url('screens/music/release/page-model.js'));
  const m = buildReleasePageModel(vmFixture(), { today: '2026-09-27' });
  assert.deepEqual(m.others.map((l) => l.key), ['applemusic', 'soundcloud']);
  const sc = m.others.find((l) => l.key === 'soundcloud');
  assert.equal(sc.status, 'not_captured');
  assert.equal(sc.change, null);
  assert.equal(sc.lastDay, '2026-05-25');
});

test('page: leads with the combined streams, then the breakdown, and puts the lifetime table last', async () => {
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vmFixture(), ctxFixture());
  const lead = html.indexOf('data-testid="rp-combined-gain"');
  // 1.9 Plan D Releases, Task 8: the per-service rows are their own kit table.
  const table = html.indexOf('id="rp-services"');
  const life = html.indexOf('id="rp-at"');
  assert.ok(lead > 0 && table > lead && life > table, 'combined, then breakdown, then All time');
  assert.match(html, /\+958/, 'the combined gain is the sum of each service over its own window');
  assert.match(html, /across 2 of 3 services, over 7–8 days/, 'which services and the honest span range');
  assert.doesNotMatch(html, /Gained this week/, 'not "this week" when a span is 8 days');
  assert.match(html, /23,167/, 'the combined lifetime total is printed');
  assert.doesNotMatch(html, /\b970\b/, 'the old one-window sum is never printed');
  assert.match(html, /Left out of the gained figure: SoundCloud \(not read in the last week\)/);
  assert.match(html, /Spotify’s own 7-day figure to Sep 20: 851\. A cross-check only; it is not part of the sum/);
  assert.match(html, /Spotify’s own 7-day figure \(a cross-check, not part of the sum\) to Sep 20:/);
  assert.match(html, /streams on Spotify over 8 days/, '8 days is not "this week"');
  assert.match(html, /revised Sep 12: 519 → now 521/, 'Apple\'s restatement is flagged with the latest reading');
  assert.match(html, /No reading this week · last May 25/);
  assert.doesNotMatch(html, /campaign-start/);
});

test('page: a reader sees no create or repair doors', async () => {
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vmFixture(), ctxFixture({ collectRole: 'reader' }));
  for (const a of ['upload-release-cover', 'open-import', 'release-delete', 'goal-new']) {
    assert.ok(!html.includes(`data-action="${a}"`), `${a} is writer-only`);
  }
  assert.match(html, /data-action="release-pin-today"/, 'Pin stays (a per-Mac bookmark)');
});

// 2026-09-27 optimize-16: the ••• menu's automatic-cover-art affordances
// (electron/covers/auto-cover.js's manual > capture > lookup chain).
// PLAN-SYNC-1.7 U9 (2026-09-30): covers travel in editions, so a reader Mac now
// loses "Not this cover" too (the next edition would overwrite it); it still
// sees the "Cover found automatically" fact.
test('page: a lookup cover offers "Cover found automatically" to every Mac; "Not this cover" and Find/Use suggested to the writer only', async () => {
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const lookupVm = vmFixture({ artworkSource: 'lookup', artworkSuggestion: null });
  const writerHtml = renderReleasePage(lookupVm, ctxFixture());
  assert.match(writerHtml, /Cover found automatically/);
  assert.match(writerHtml, /data-action="release-cover-reject" data-release-id="rel-sept"/);
  assert.match(writerHtml, /data-action="release-cover-find-now" data-release-id="rel-sept"/);
  assert.doesNotMatch(writerHtml, /Use suggested cover/, 'no stored suggestion to apply yet');

  const readerHtml = renderReleasePage(lookupVm, ctxFixture({ collectRole: 'reader' }));
  assert.match(readerHtml, /Cover found automatically/, 'the fact is shown to every Mac');
  assert.doesNotMatch(readerHtml, /data-action="release-cover-reject"/, 'reject is an owner-data write (U9)');
  assert.doesNotMatch(readerHtml, /data-action="release-cover-find-now"/, 'find is writer-only');
  const editionReaderHtml = renderReleasePage(lookupVm, ctxFixture({ collectRole: 'writer', editionRole: 'reader' }));
  assert.doesNotMatch(editionReaderHtml, /data-action="release-cover-(reject|find-now)"/, 'an edition reader writes no cover');
});

test('page: a stored suggestion offers "Use suggested cover" to writers only, and is absent without artworkSource lookup', async () => {
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const suggestedVm = vmFixture({ artworkSource: 'capture', artworkSuggestion: { url: 'https://example.com/cover.jpg', source: 'lookup' } });
  const writerHtml = renderReleasePage(suggestedVm, ctxFixture());
  assert.match(writerHtml, /data-action="release-cover-apply-suggested" data-release-id="rel-sept"/);
  assert.doesNotMatch(writerHtml, /Cover found automatically/, 'the current cover is a capture, not a lookup');

  const readerHtml = renderReleasePage(suggestedVm, ctxFixture({ collectRole: 'reader' }));
  assert.doesNotMatch(readerHtml, /release-cover-apply-suggested/, 'applying a suggestion is writer-only');
});

test('page: no automatic-cover state on file → none of the cover-chain actions render', async () => {
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vmFixture(), ctxFixture());
  assert.doesNotMatch(html, /release-cover-reject/);
  assert.doesNotMatch(html, /release-cover-apply-suggested/);
  assert.match(html, /data-action="release-cover-find-now"/, 'Find cover is always offered to writers');
});

test('placements: deduplicated per (platform, curator, playlist) with accepted winning; followers never added up', async () => {
  const { buildPlacements } = await import(url('screens/music/release/page-model.js'));
  const p = buildPlacements([
    { playlistName: 'Soft Jazz', curatorName: 'Cultural Bridge\nStandard', platformKey: 'dailyplaylists', status: 'rejected', followers: 2350 },
    { playlistName: 'Soft Jazz ', curatorName: 'Cultural Bridge', platformKey: 'dailyplaylists', status: 'accepted', followers: 2350, datePitched: '2026-05-27', dateResolved: '2026-05-27' },
    { playlistName: 'New Music', curatorName: 'Matthew S', platformKey: 'dailyplaylists', status: 'accepted', followers: 1982 },
    { playlistName: 'Jazz Lounge', curatorName: 'Igor', platformKey: 'dailyplaylists', status: 'pending' },
  ]);
  assert.equal(p.approvals, 2);
  assert.equal(p.playlists, 2);
  assert.equal(p.awaiting, 1);
  assert.equal(p.declined, 0);
  assert.equal(p.top[0].playlist, 'Soft Jazz ');
  assert.equal(p.top[0].pitched, '2026-05-27');
  assert.ok(!('followersTotal' in p));
});

test('album: tracks print the track\'s combined gain and lifetime; a track with no reading is a dash', async () => {
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const vm = vmFixture({ id: 'alb', title: 'Winter Solace', isGroup: true, memberCount: 2, members: [], tracksCoverage: { n: 1, of: 2 } });
  const ctx = ctxFixture();
  ctx.discography.releases = [{ id: 'alb', isGroup: true, members: [
    { id: 't1', title: 'Yes Yes Yes', totalNum: 3325,
      combinedLifetime: { value: 3325, dataThroughTo: '2026-09-20' }, combinedGain: { gain: 41, fromDate: '2026-09-13', toDate: '2026-09-20', spanRange: { min: 7, max: 7 }, coverage: { n: 2, of: 2 } } },
    { id: 't2', title: 'No readings yet', totalNum: null, combinedLifetime: null, combinedGain: { gain: null } },
  ] }];
  const html = renderReleasePage(vm, ctx);
  assert.match(html, /data-action="open-release" data-release-id="t1"/);
  assert.match(html, /\+41/);
  assert.match(html, /3,325/);
  assert.match(html, /All services combined/);
  assert.match(html, /1 of 2 tracks have a reading/);
  assert.match(html, /Covers 1 of 2 tracks/, 'the hero says the album figure is partial');
});

test('album: a member without combined fields falls back to its Spotify figures', async () => {
  const { buildTracks } = await import(url('screens/music/release/page-model.js'));
  const t = buildTracks({ isGroup: true }, { members: [{ id: 't1', title: 'A', totalNum: 3325,
    weekly: { perPlatform: [{ platform: 'spotify', from: '2026-09-13', to: '2026-09-20', abs: 6, current: 2410, prior: 2404 }] } }] });
  assert.equal(t[0].combined, false);
  assert.equal(t[0].allTime.n, 2410);
  assert.equal(t[0].week.abs, 6);
});

test('upcoming: a release that is not out yet says when, and shows no weekly figures', async () => {
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(vmFixture({ releaseDate: '2026-11-13T00:00:00Z', sparkChart: null, lanesWeekly: null, lanesTable: [] }), ctxFixture());
  assert.match(html, /Comes out Nov 13 · in 47 days/);
  assert.doesNotMatch(html, /this week/);
});

test('the Campaign control and its actions are gone; the new actions are registered', async () => {
  const { actions } = await import(url('screens/music/release/handlers.js'));
  assert.equal(actions['campaign-start'], undefined);
  for (const a of ['release-pin-today', 'release-momentum-mode', 'release-more-toggle']) assert.equal(typeof actions[a], 'function');
});
