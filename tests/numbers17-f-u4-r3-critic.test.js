'use strict';

// numbers-17 F-U4 r3: every critic repro from revision 2, as a permanent test.
//  - lifetimeLineRead keeps a scrape-day service's track lag (SoundCloud 5 of 10)
//    and reads "read" consistently in the all-scrape lag clause
//  - the summary card says "N of M tracks" and prints ≈ on its value
//  - the list-card badge and the detail table agree ("From capture")
//  - rendered HTML: the hero ≈ has "approximately" beside it; a 1-day lag
//    prints no "(some tracks through …)"

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);

test('lifetimeLineRead · mixed set keeps the scrape service\'s track lag', async () => {
  const R = await import(url('adapters/_shared/platform-registry.js'));
  const lt = { value: 120000, coverage: { n: 2, of: 2 }, platforms: ['spotify', 'soundcloud'], dataThroughFrom: '2026-10-05', dataThroughTo: '2026-10-08',
    dataThroughByPlatform: [
      { platform: 'spotify', label: 'Spotify', dataThrough: '2026-10-05' },
      { platform: 'soundcloud', label: 'SoundCloud', dataThrough: '2026-10-08', lifetimeFrom: '2026-05-25', tracksBehind: 5, tracksRead: 10 }] };
  const line = R.lifetimeLineRead(lt);
  assert.match(line, /SoundCloud read Oct 8; 5 of 10 tracks last read May 25/);
  assert.match(line, /through Oct 5/);
});

test('lifetimeLineRead · all-scrape set says "read" in the lag clause too', async () => {
  const R = await import(url('adapters/_shared/platform-registry.js'));
  const lt = { value: 5000, coverage: { n: 2, of: 2 }, platforms: ['soundcloud', 'youtubemusic'], dataThroughFrom: '2026-05-25', dataThroughTo: '2026-10-08',
    dataThroughByPlatform: [
      { platform: 'soundcloud', label: 'SoundCloud', dataThrough: '2026-05-25' },
      { platform: 'youtubemusic', label: 'YouTube Music', dataThrough: '2026-10-08' }] };
  const line = R.lifetimeLineRead(lt);
  assert.match(line, /read Oct 8/);
  assert.match(line, /SoundCloud read May 25/);
  assert.doesNotMatch(line, /through/);
});

async function summary(card) {
  globalThis.window = { api: { v2: { discography: { load: async () => ({ summary: [card], releases: [], sourceMix: [] }) } } } };
  const { loadDiscographyVM } = await import(url('adapters/discography-adapter.js'));
  return (await loadDiscographyVM('acct')).summary[0];
}

test('card · "N of M tracks" in the delta and ≈ on the value when YouTube Music is in the sum', async () => {
  const c = await summary({ label: 'Total streams', value: 5000, delta: 120,
    combinedGain: { gain: 120, coverage: { n: 2, of: 2 }, spanRange: { min: 7, max: 7 }, everySpanIsWindow: true,
      includedPlatforms: ['spotify', 'youtubemusic'], tracks: { total: 4, withReading: 3 } },
    combinedLifetime: { platforms: ['spotify', 'youtubemusic'] } });
  assert.match(c.delta, /3 of 4 tracks/);
  assert.match(c.value, /^≈/);
  const plain = await summary({ label: 'Total streams', value: 5000, delta: 120,
    combinedGain: { gain: 120, coverage: { n: 1, of: 1 }, spanRange: { min: 7, max: 7 }, everySpanIsWindow: true, includedPlatforms: ['spotify'], tracks: { total: 4, withReading: 4, complete: true } },
    combinedLifetime: { platforms: ['spotify'] } });
  assert.doesNotMatch(plain.delta, /tracks/);
  assert.equal(plain.value, '5,000');
});

test('list badge · YouTube Music under the bare youtube key reads "From capture", like the detail table', async () => {
  globalThis.window = { api: { v2: { discography: { load: async () => ({ summary: [], sourceMix: [], releases: [{ id: 'r', title: 'R', latestSources: { youtube: 'api', spotify: 'api' } }] }) } } } };
  const { loadDiscographyVM } = await import(url('adapters/discography-adapter.js'));
  const r = (await loadDiscographyVM('acct')).releases[0];
  assert.equal(r.sourceBadges.youtube, 'From capture');
  assert.equal(r.sourceBadges.spotify, 'From API');
});

async function renderCatalog(platforms, lagFrom) {
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  const { catalogStreams, streamsFacts } = await import(url('screens/music/catalog/report-model.js'));
  const svc = (platform, label, lifetime, extra = {}) => ({ platform, label, lifetime, dataThrough: '2026-10-08', lifetimeFrom: lagFrom || '2026-10-08', gain: 100, spanDays: 7, perWeek: 100, fromDate: '2026-10-01', toDate: '2026-10-08', included: true, tracks: { read: 1, measured: 1, total: 1 }, ...extra });
  const rel = { id: 'ep', title: 'EP', releaseType: 'EP', releaseDate: '2025-09-01', meta: 'EP · 2025', total: '0', totalNum: 0, sources: [], spark: [],
    lifetimeByPlatform: platforms.map(([k, l, v]) => svc(k, l, v)),
    combinedLifetime: { value: platforms.reduce((a, p) => a + p[2], 0), coverage: { n: platforms.length, of: platforms.length }, platforms: platforms.map((p) => p[0]), dataThroughFrom: '2026-10-08', dataThroughTo: '2026-10-08', dataThroughByPlatform: platforms.map((p) => ({ platform: p[0], label: p[1], dataThrough: '2026-10-08', lifetimeFrom: lagFrom || '2026-10-08' })), tracks: { total: 1, withReading: 1 } },
    combinedGain: { gain: 100 * platforms.length, coverage: { n: platforms.length, of: platforms.length }, spanRange: { min: 7, max: 7 }, everySpanIsWindow: true, includedPlatforms: platforms.map((p) => p[0]), tracks: { total: 1, withReading: 1, complete: true } } };
  rel.streams = streamsFacts(rel);
  const vm = { summary: [], sourceMix: [], releases: [rel], report: { ok: true, endDay: '2026-10-08', baseDay: '2026-10-01', rows: [{ id: 'ep', title: 'EP', upcoming: false, streams: rel.streams }], columns: [], catalog: null, upcoming: [], moved: [] } };
  void catalogStreams;
  return renderDiscographyView(vm, { discographySort: 'streams', artistName: 'A', catalogViewMode: 'cards' });
}

test('rendered · the hero ≈ has "approximately" beside it when YouTube Music is in the sum', async () => {
  const html = await renderCatalog([['spotify', 'Spotify', 10000], ['youtubemusic', 'YouTube Music', 500]]);
  assert.match(html, /<span class="pp-vh">approximately <\/span>/);
  assert.match(html, /aria-hidden="true">≈/);
  const none = await renderCatalog([['spotify', 'Spotify', 10000], ['amazon', 'Amazon Music', 500]]);
  assert.doesNotMatch(none, /approximately /);
});

test('rendered · a 1-day track lag prints no "(some tracks through …)"', async () => {
  const html = await renderCatalog([['spotify', 'Spotify', 10000]], '2026-10-07');
  assert.doesNotMatch(html, /some tracks/);
  const lagged = await renderCatalog([['spotify', 'Spotify', 10000]], '2026-09-20');
  assert.match(lagged, /some tracks|tracks through/);
});
