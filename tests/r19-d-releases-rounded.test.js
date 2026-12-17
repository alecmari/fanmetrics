'use strict';

// Plan D Releases, Task 1 (rule D14, rounded counts) on every surface of the
// Releases screen: the hero, the breakdown, the isolated YouTube Music view,
// the grid card, the rail and the release page.
//
// Fixture "Paper Moons": Spotify +4,210, Apple Music +380, YouTube Music a
// rounded service with lifetime 52,000. Two shapes of the YouTube Music row:
//   - defensive: an older writer sent it `included: true` with `gain: 7777`,
//     and its combined gain 12,367 counts it;
//   - today: `gain: null, noGainReason: 'rounded-counts', included: false`.
// For both, the combined gain is 4,590, no 7,777 is printed anywhere, and
// YouTube Music's lifetime carries "≈".

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const ACC = 'acc-paper';

function paperMoons(shape) {
  const base = streams({
    spotify: { lifetime: 120400, gain: 4210 },
    applemusic: { lifetime: 9100, gain: 380 },
    youtubemusic: { lifetime: 52000, gain: shape === 'defensive' ? 7777 : null },
  });
  const ytm = base.lifetimeByPlatform.find((p) => p.platform === 'youtubemusic');
  ytm.platformKey = 'youtubemusic';
  if (shape === 'defensive') {
    ytm.rounded = true;
    assert.equal(base.combinedGain.gain, 12367, 'the older writer counted YouTube Music');
  } else {
    ytm.included = false;
    ytm.noGainReason = 'rounded-counts';
    ytm.excludedReason = 'rounded-counts';
    base.combinedGain.excludedPlatforms = [{ platform: 'youtubemusic', label: 'YouTube Music', reason: 'rounded-counts' }];
    assert.equal(base.combinedGain.gain, 4590);
  }
  return {
    id: 'rel-1', releaseId: 'rel-1', title: 'Paper Moons', line2: 'Single', meta: 'Single · 2026',
    releaseDate: '2026-10-01T00:00:00Z', ...base,
  };
}

const NO_YTM_WEEKLY = /7,777|7\.8K|≈\s*\+\s*7|\+7,7|12,367|12\.4K/;

for (const shape of ['defensive', 'today']) {
  test(`${shape} shape: streamsFacts and catalogStreams never count YouTube Music`, async () => {
    const { streamsFacts, catalogStreams, factsFor, noGainShort } = await import(url('screens/music/catalog/report-model.js'));
    const rel = paperMoons(shape);
    const f = streamsFacts(rel);
    assert.equal(f.gain, 4590);
    assert.equal(f.gainApprox, false, 'no rounded service is in the sum');
    assert.match(f.gainLine, /^\+4,590 streams/);
    assert.deepEqual(f.services, { n: 2, of: 3 });
    assert.ok(f.excluded.some((x) => x.platform === 'youtubemusic' && x.reason === 'rounded-counts'));
    const y = f.platforms.find((p) => p.platform === 'youtubemusic');
    assert.equal(y.included, false);
    assert.equal(y.gain, null);
    assert.equal(y.reason, 'rounded-counts');
    assert.equal(y.lifetime, 52000);

    const c = catalogStreams([{ ...rel, streams: f }]);
    assert.equal(c.gain, 4590);
    const cy = c.byService.find((s) => s.platform === 'youtubemusic');
    assert.equal(cy.gain, null, 'the per-service list has no YouTube Music gain');
    assert.equal(cy.lifetime, 52000);

    const iso = factsFor(f, 'youtubemusic');
    assert.equal(iso.gain, null);
    assert.equal(iso.gainReason, 'rounded-counts');
    assert.equal(noGainShort(iso.gainReason), 'rounded counts');
    assert.notEqual(noGainShort(iso.gainReason), 'rounded-counts');
    assert.equal(iso.lifeApprox, true);
  });

  test(`${shape} shape: the Releases page prints no YouTube Music weekly figure; its lifetime carries ≈`, async () => {
    const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
    const vm = { releases: [paperMoons(shape)], report: null, reportState: 'unavailable', serviceDates: [] };
    for (const mode of ['grid', 'compact']) {
      const html = renderDiscographyView(vm, { activeArtistId: ACC, artistName: 'Paper', collectRole: 'writer', mediaCache: {}, catalogViewMode: mode });
      assert.doesNotMatch(html, NO_YTM_WEEKLY, `${mode}: no YouTube Music weekly figure, no sum that counts it`);
      assert.match(html, /4,590/, `${mode}: the combined gain`);
      assert.match(html, /≈(?:\s|&thinsp;|&#8201;)?52(?:,000|K)/, `${mode}: YouTube Music lifetime with ≈`);
      assert.doesNotMatch(html, />[^<]*rounded-counts[^<]*</, `${mode}: the reason code never reaches the page`);
    }
  });

  test(`${shape} shape: the release page prints 4,590 and no 7,777`, async () => {
    const PM = await import(url('screens/music/release/page-model.js'));
    const rel = paperMoons(shape);
    const c = PM.buildCombined(rel);
    assert.equal(c.gain, 4590);
    assert.equal(c.gainApprox, false);
    assert.equal(c.gain, c.rows.filter((r) => r.included).reduce((a, r) => a + r.gain, 0));
    const yr = c.rows.find((r) => r.key === 'youtubemusic');
    assert.equal(yr.included, false);
    assert.equal(yr.gain, null);
    assert.match(yr.why, /rounded/);
    const { renderReleasePage } = await import(url('screens/music/release/page.js'));
    const html = renderReleasePage(rel, { activeArtistId: ACC, artistName: 'Paper', collectRole: 'writer', mediaCache: {}, discography: { today: '2026-11-17', releases: [], report: null, syncPlatforms: [] } });
    assert.match(html, /4,590/);
    assert.doesNotMatch(html, NO_YTM_WEEKLY);
  });

  test(`${shape} shape: the rail row prints +4,590, never 7,777`, async () => {
    const { streamsFacts } = await import(url('screens/music/catalog/report-model.js'));
    const { renderMusicRail } = await import(url('screens/music/rail.js'));
    const rel = paperMoons(shape);
    const row = { ...rel, streams: streamsFacts(rel) };
    for (const sort of ['week', 'total']) {
      const html = renderMusicRail({ all: [row], reportState: 'ok', platforms: [] }, { discographySort: sort, mediaCache: {} });
      assert.doesNotMatch(html, NO_YTM_WEEKLY, sort);
      if (sort === 'week') assert.match(html, /\+4,590|\+4\.6K/);
    }
  });
}

test('a track row whose combined gain counted YouTube Music is guarded too', async () => {
  const PM = await import(url('screens/music/release/page-model.js'));
  const { guardRoundedGain } = await import(url('screens/music/catalog/report-model.js'));
  const rel = paperMoons('defensive');
  const g = guardRoundedGain(rel.combinedGain, rel.lifetimeByPlatform);
  assert.equal(g.gain, 4590);
  assert.deepEqual(g.coverage, { n: 2, of: 3 });
  assert.ok(!g.includedPlatforms.includes('youtubemusic'));
  assert.ok(g.excludedPlatforms.some((x) => x.platform === 'youtubemusic' && x.reason === 'rounded-counts'));
  assert.equal(rel.combinedGain.gain, 12367, 'the VM itself is not mutated');
  const today = paperMoons('today');
  assert.equal(guardRoundedGain(today.combinedGain, today.lifetimeByPlatform), today.combinedGain, 'today\'s shape passes through untouched');
  const album = { id: 'alb', isGroup: true, members: [{ ...paperMoons('defensive'), id: 't1', title: 'Paper Moons' }] };
  const [t1] = PM.buildTracks(album, null);
  assert.equal(t1.week.abs, 4590);
  assert.equal(t1.week.approx, false);
  assert.doesNotMatch(t1.week.line, NO_YTM_WEEKLY);
});

// R1 review I1: the release page's "Against a usual week" lanes read
// vm.lanesWeekly.perPlatform. An older writer sends YouTube Music there with
// a gain; the lane must say "rounded", draw no change figure and no menu.
test('older-writer lanesWeekly: the usual-week lane gives YouTube Music no change and no number menu', async () => {
  const PM = await import(url('screens/music/release/page-model.js'));
  const rel = paperMoons('defensive');
  rel.lanesTable = [
    { platformKey: 'spotify', total: 120400 },
    { platformKey: 'applemusic', total: 9100 },
    { platformKey: 'youtubemusic', total: 52000 },
  ];
  const win = { fromDate: '2026-09-13', toDate: '2026-09-20', spanDays: 7 };
  rel.lanesWeekly = {
    perPlatform: [
      { platform: 'spotify', label: 'Spotify', gain: 4210, lifetime: 120400, ...win },
      { platform: 'applemusic', label: 'Apple Music', gain: 380, lifetime: 9100, ...win },
      { platform: 'youtubemusic', label: 'YouTube Music', gain: 7777, lifetime: 52000, included: true, ...win },
    ],
    notCaptured: [], joined: [], basisChanged: [], unconfirmed: [],
  };
  const lanes = PM.buildLanes(rel);
  const y = lanes.find((r) => r.key === 'youtubemusic');
  assert.equal(y.status, 'rounded');
  assert.equal(y.change, null);
  assert.equal(lanes.find((r) => r.key === 'spotify').status, 'measured');
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(rel, { activeArtistId: ACC, artistName: 'Paper', collectRole: 'writer', mediaCache: {}, discography: { today: '2026-11-17', releases: [], report: null, syncPlatforms: [] } });
  assert.doesNotMatch(html, NO_YTM_WEEKLY);
  assert.doesNotMatch(html, /youtubemusic:change/);
});

// R1 review M1: the combined gain's tracks phrase leaves out tracks a rounded
// service measured (it counts in nothing weekly on this screen).
test('older-writer combinedGain.tracks: a rounded service\'s tracks are left out', async () => {
  const { guardRoundedGain } = await import(url('screens/music/catalog/report-model.js'));
  const rel = paperMoons('defensive');
  rel.combinedGain = { ...rel.combinedGain, tracks: { measured: 12, total: 12, complete: true, perService: { min: 9, max: 12 } } };
  const measured = { spotify: 9, applemusic: 10, youtubemusic: 12 };
  for (const p of rel.lifetimeByPlatform) p.tracks = { read: 12, fresh: 12, measured: measured[p.platform], total: 12 };
  const g = guardRoundedGain(rel.combinedGain, rel.lifetimeByPlatform);
  assert.ok(g.tracks, 'a tracks phrase remains for the kept services');
  assert.deepEqual(g.tracks.perService, { min: 9, max: 10 });
  assert.equal(g.tracks.measured, null, 'the union of the kept services is not recoverable');
  assert.equal(g.tracks.complete, false);
});

// R1 review M5: a whitespace-only stored title is treated as empty, never a crash.
test('a whitespace-only title reads "Untitled release" on the release page and the detail view', async () => {
  const rel = paperMoons('today');
  rel.title = '   ';
  const { renderReleasePage } = await import(url('screens/music/release/page.js'));
  const html = renderReleasePage(rel, { activeArtistId: ACC, artistName: 'Paper', collectRole: 'writer', mediaCache: {}, discography: { today: '2026-11-17', releases: [], report: null, syncPlatforms: [] } });
  assert.match(html, /<h1 class="pa-title"[^>]*>Untitled release<\/h1>/);
  const { renderReleaseDetailView } = await import(url('screens/music/release/view.js'));
  const vm = { id: 'rel-1', title: ' \t ', meta: 'Single', summary: [], chart: { hasData: false, series: [], xLabels: [] }, table: [], total: null, history: [], legend: [], ranges: [], overlay: [], attribution: null };
  const dv = renderReleaseDetailView(vm, {});
  assert.match(dv, /<h1 class="pa-title"[^>]*>Untitled release<\/h1>/);
});

// R3 review M4: the lane guard does not depend on the key's spelling.
test('a lane keyed youtube_music is rounded too: no change, no number menu', async () => {
  const PM = await import(url('screens/music/release/page-model.js'));
  const rel = paperMoons('defensive');
  rel.lanesTable = [{ platformKey: 'spotify', total: 120400 }, { platformKey: 'youtube_music', total: 52000 }];
  const win = { fromDate: '2026-09-13', toDate: '2026-09-20', spanDays: 7 };
  rel.lanesWeekly = {
    perPlatform: [
      { platform: 'spotify', label: 'Spotify', gain: 4210, lifetime: 120400, ...win },
      { platform: 'youtube_music', gain: 7777, lifetime: 52000, included: true, ...win },
    ],
    notCaptured: [], joined: [], basisChanged: [], unconfirmed: [],
  };
  const y = PM.buildLanes(rel).find((r) => r.key === 'youtube_music');
  assert.ok(y, 'the lane is drawn');
  assert.equal(y.status, 'rounded');
  assert.equal(y.change, null);
});
