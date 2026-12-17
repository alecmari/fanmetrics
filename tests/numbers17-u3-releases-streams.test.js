'use strict';

// tests/numbers17-u3-releases-streams.test.js — numbers-17 U3: the Releases
// grid, table and rail show the COMBINED streams gained (each service over its
// own window) with the per-service breakdown, the combined lifetime total, and
// Spotify's own 7-day figure only as a labelled cross-check.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { streams } = require('./_numbers17-streams.cjs');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const attrs = (h) => Array.from(h.matchAll(/(?:data-pop|aria-label|title)="([^"]*)"/g)).map((m) => m[1].replace(/&amp;/g, '&').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')).join(' | ');
const strip = (h) => h.replace(/data-pp="[^"]*"/g, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

const REL = {
  nine: { id: 'nine', title: 'Nine Day', ...streams({ spotify: { lifetime: 1000, gain: 70, span: 7 }, applemusic: { lifetime: 500, gain: 45, span: 9, from: '2026-09-11', to: '2026-09-20' } }, { coverageOf: 2 }) },
  noprior: { id: 'noprior', title: 'No Prior', ...streams({ spotify: { lifetime: 800, gain: 30, span: 7, own7d: 12 }, pandora: { lifetime: 200, gain: null } }, { coverageOf: 2 }) },
  album: { id: 'album', title: 'The Album', isGroup: true, members: [{ id: 'm1' }, { id: 'm2' }, { id: 'm3' }],
    ...streams({ spotify: { lifetime: 3000, gain: 90, span: 7, tracks: { read: 3, fresh: 3, measured: 2, total: 3 } } }, { coverageOf: 1, tracksTotal: 3, tracksWithReading: 2, gainMeasured: 2 }) },
  bare: { id: 'bare', title: 'Bare' },
};

test('a platform with a 9-day span: the range is named, never "this week"', async () => {
  const { streamsFacts, factsText } = await import(url('screens/music/catalog/report-model.js'));
  const f = streamsFacts(REL.nine);
  assert.equal(f.gain, 115);
  assert.deepEqual(f.span, { min: 7, max: 9 });
  assert.equal(f.everySpanIsWindow, false);
  assert.match(f.gainLine, /^\+115 streams across 2 services, over 7–9 days/);
  const t = factsText(f);
  assert.ok(!/this week/i.test(JSON.stringify(t)), 'not every span is 7 days');
  const { breakdownChips } = await import(url('screens/music/catalog/report-model.js'));
  const chips = breakdownChips(f);
  assert.equal(chips.find((c) => c.label === 'Apple Music').span.startsWith('9 days'), true);
});

test('a platform with no prior reading is excluded and named, not counted as 0', async () => {
  const { streamsFacts, breakdownChips, factsText } = await import(url('screens/music/catalog/report-model.js'));
  const f = streamsFacts(REL.noprior);
  assert.equal(f.gain, 30, 'only Spotify has a gain');
  assert.deepEqual(f.excluded.map((x) => x.label), ['Pandora']);
  const chips = breakdownChips(f);
  const p = chips.find((c) => c.label === 'Pandora');
  assert.equal(p.included, false);
  assert.ok(p.reason, 'the reason is worded');
  assert.match(factsText(f).notIncluded || '', /Pandora/);
  assert.match(f.gainLine, /1 of 2 services/);
  // The combined lifetime still counts what Pandora has read.
  assert.equal(f.lifetime, 1000);
});

test('apple and applemusic are ONE service in the filter and the breakdown; youtube and youtubemusic are two', async () => {
  const { availablePlatforms, factsFor, streamsFacts } = await import(url('screens/music/catalog/report-model.js'));
  const a = { id: 'a', ...streams({ apple: { lifetime: 10, gain: 1 } }) };
  const b = { id: 'b', ...streams({ applemusic: { lifetime: 20, gain: 2 }, youtube: { lifetime: 5, gain: 1 }, youtubemusic: { lifetime: 6, gain: 1 } }) };
  const plats = availablePlatforms([a, b]).map((p) => p.platform);
  assert.equal(plats.filter((p) => p === 'applemusic').length, 1);
  assert.ok(!plats.includes('apple'));
  assert.ok(plats.includes('youtube') && plats.includes('youtubemusic'));
  assert.equal(factsFor(streamsFacts(a), 'applemusic').gain, 1, 'the alias finds the same service');
  assert.equal(factsFor(streamsFacts(b), 'apple').gain, 2);
});

test('an album with one track missing says "N of M tracks" and still prints the gain it has', async () => {
  const { streamsFacts, factsText } = await import(url('screens/music/catalog/report-model.js'));
  const f = streamsFacts(REL.album);
  assert.equal(f.gain, 90);
  assert.deepEqual(f.gainTracks, { min: 2, max: 2, of: 3 });
  assert.deepEqual(f.lifeTracks, { n: 2, of: 3 });
  const t = factsText(f);
  assert.match(t.tracks, /2 of 3 tracks/);
  assert.match(t.lifeTracks, /2 of 3 tracks/);
});

test('a release with no streaming facts is "not loaded", never zero', async () => {
  const { streamsFacts, factsText } = await import(url('screens/music/catalog/report-model.js'));
  assert.equal(streamsFacts(REL.bare), null);
  assert.equal(factsText(null), null);
});

test('sort by combined gain; a missing gain sinks; Total streams sorts the combined lifetime; Spotify week is not a key', async () => {
  const { sortReleases, SORTS, resolveSort } = await import(url('screens/music/catalog/adapter.js'));
  const list = [REL.bare, REL.noprior, REL.nine, REL.album];
  assert.deepEqual(sortReleases(list, 'week').map((r) => r.id), ['nine', 'album', 'noprior', 'bare']);
  assert.deepEqual(sortReleases(list, 'total').map((r) => r.id), ['album', 'nine', 'noprior', 'bare']);
  assert.equal(resolveSort('streams'), 'week', 'the legacy key resolves to the combined gain');
  assert.ok(!SORTS.some((s) => /7|spotify/i.test(s.label)));
});

test('the platform filter scopes figures and ordering to one service', async () => {
  const { sortReleases, platformFilterOptions } = await import(url('screens/music/catalog/adapter.js'));
  const list = [REL.nine, REL.noprior, REL.album];
  const values = platformFilterOptions(list).map((o) => o.value);
  assert.deepEqual(values.slice(0, 1), ['all']);
  assert.ok(values.includes('spotify') && values.includes('applemusic') && values.includes('pandora'));
  // Apple Music only: Nine Day's own +45 is the only gain; others have no Apple Music reading and sink.
  assert.equal(sortReleases(list, 'week', 'applemusic')[0].id, 'nine');
  // Spotify only: Album (+90) leads Nine Day (+70).
  assert.deepEqual(sortReleases(list, 'week', 'spotify').map((r) => r.id).slice(0, 2), ['album', 'nine']);
});

test('grid: combined gain, always-visible breakdown, combined total, Spotify 7-day only as a labelled cross-check', async () => {
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  const vm = { releases: [REL.nine, REL.noprior, REL.album], report: null, reportState: 'unavailable', serviceDates: [] };
  const html = renderDiscographyView(vm, { artistName: 'Elias Thorne', collectRole: 'writer', mediaCache: {}, catalogViewMode: 'compact' });
  const text = strip(html);
  assert.match(html, /<span class="gx-gain-n n(?: catgr-raise)?"[^>]*>\+115<\/span><span class="gx-gain-u">streams gained<\/span>/);
  // VISUAL-FIRST-17: the coverage sentence is the card's accessible name (1.9 Plan D
  // Releases Task 5: no hover title on a grid card), the services are a drawn bar +
  // logo legend, the total is one quiet line.
  assert.match(attrs(html), /across 2 services, over 7–9 days/);
  assert.doesNotMatch(text, /across 2 services/, 'no visible coverage sub-line');
  assert.match(html, /<span class="sv-bar-seg" data-svc="spotify"/);
  assert.match(html, /<span class="sv-bar-seg" data-svc="applemusic"/);
  assert.match(html, /<span class="sv-chip-v n">\+70<\/span>/);
  assert.match(html, /<span class="sv-chip-v n">\+45<\/span>/);
  assert.match(attrs(html), /Spotify \+70 over 7 days/);
  assert.match(text, /1,500 total/);
  assert.match(attrs(html), /1,500 streams in total/);
  // Task 5: the tracks-reported ring says it (its label, and 2/3 beside it).
  assert.match(attrs(html), /2 of 3 tracks reported/);
  assert.match(html, /<span class="catgr-ringn" aria-hidden="true">2\/3<\/span>/);
  assert.match(html, /Spotify’s own 7-day figure: 12, to Sep 20\. A cross-check only/);
  assert.ok(!/Spotify 7 days to/.test(text), 'the toolbar no longer leads with Spotify’s week');
});

// ── revision 1: critic repros as permanent tests ────────────────────────────

test('passport: a gain over mixed spans names the 7–9 day range and calls itself our sum, never "last 9 days" or "the platform reported"', async () => {
  const { streamsFacts, factsFor } = await import(url('screens/music/catalog/report-model.js'));
  const { gainPassport } = await import(url('screens/music/catalog/passports.js'));
  const { sentencePassport, aboutLede } = await import(url('adapters/_shared/passport.js'));
  const f = streamsFacts(REL.nine);
  const p = gainPassport(f);
  const sentence = sentencePassport(p);
  assert.match(sentence, /^115 streams gained over 7–9 days \(our sum of each service\), exact, through /);
  assert.doesNotMatch(sentence, /last \d+ days/);
  const lede = aboutLede(p);
  assert.match(lede, /over 7–9 days/);
  assert.doesNotMatch(lede, /for the last 9 days|reported 115/);
  // One service alone is that service's own reading difference over its own span.
  const one = sentencePassport(gainPassport(factsFor(f, 'applemusic')));
  assert.match(one, /^45 Apple Music streams gained over 9 days, /);
  assert.doesNotMatch(one, /our sum/);
  // Every span 7 days: it may say "this week".
  const sevens = sentencePassport(gainPassport(streamsFacts(REL.noprior)));
  assert.match(sevens, /streams gained this week/);
});

test('the service filter is registered with the music screen and round-trips: change -> stored -> render shows the scoped figure', async () => {
  const store = new Map();
  const prev = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  try {
    const { actions } = await import(url('screens/music/catalog/handlers.js'));
    assert.equal(typeof actions['catalog-platform-filter'], 'function', 'handlers.js registers the filter action');
    const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
    const { PLATFORM_FILTER_ALL, catalogPlatformFilter } = await import(url('screens/music/catalog/adapter.js'));
    const vm = { releases: [REL.nine, REL.noprior], report: null, reportState: 'unavailable', serviceDates: [] };
    const ctx = { artistName: 'Elias Thorne', collectRole: 'writer', mediaCache: {}, catalogViewMode: 'compact' };
    assert.equal(catalogPlatformFilter(), PLATFORM_FILTER_ALL);
    assert.match(renderDiscographyView(vm, ctx), /<span class="gx-gain-n n(?: catgr-raise)?"[^>]*>\+115<\/span>/, 'combined before the filter');
    let rendered = 0;
    actions['catalog-platform-filter']({ value: 'applemusic' }, { ...ctx, _render: () => { rendered += 1; } }, 'change');
    assert.equal(rendered, 1, 'the shared re-render ran');
    assert.equal(catalogPlatformFilter(), 'applemusic');
    const html = renderDiscographyView(vm, ctx);
    assert.match(html, /<span class="gx-gain-n n(?: catgr-raise)?"[^>]*>\+45<\/span>/, 'the card now shows Apple Music alone');
    assert.doesNotMatch(html, /<span class="gx-gain-n n(?: catgr-raise)?"[^>]*>\+115<\/span>/);
    actions['catalog-platform-filter']({ value: 'all' }, { ...ctx, _render: () => {} }, 'change');
    assert.equal(catalogPlatformFilter(), PLATFORM_FILTER_ALL);
  } finally {
    if (prev === undefined) delete globalThis.localStorage; else globalThis.localStorage = prev;
  }
});

test('List view: rows are ordered by the combined gain the first column prints; Spotify 7-day is a labelled cross-check column', async () => {
  const { renderCatalogCompact } = await import(url('screens/music/catalog-compact.js'));
  const A = { id: 'A', title: 'Aaa', ...streams({ spotify: { lifetime: 5000, gain: 10, own7d: 1000 } }) };
  const B = { id: 'B', title: 'Bbb', ...streams({ spotify: { lifetime: 900, gain: 400, own7d: 5 }, applemusic: { lifetime: 100, gain: 100, span: 9 } }) };
  const report = { ok: true, endDay: '2026-09-20', baseDay: null, rows: [
    { id: 'A', week: { n: 1000, day: '2026-09-20' }, usual: { ok: false } },
    { id: 'B', week: { n: 5, day: '2026-09-20' }, usual: { ok: false } },
  ] };
  const html = renderCatalogCompact([A, B], 'week', {}, {}, report);
  assert.ok(html.indexOf('data-release-id="B"') < html.indexOf('data-release-id="A"'), 'B (+500) is listed above A (+10)');
  // 1.9 Plan D Task 7: List is the sortable kit table. Each row says its own
  // window under the gain; Spotify's own 7-day figure is its own labelled
  // column (a cross-check, named so in its number-menu label), never in the gain.
  const row = (id) => new RegExp(`<tr class="kit-table__row" data-row="${id}"[\\s\\S]*?</tr>`).exec(html)[0];
  assert.match(row('B'), /data-num-value="\+500"[^>]*>\+500<\/span><span class="mus-lt-why">over 7–9 days<\/span>/);
  assert.match(row('A'), /data-num-value="\+10"[^>]*>\+10<\/span><span class="mus-lt-why">this week<\/span>/);
  assert.deepEqual([...html.matchAll(/<span class="kit-table__lbl">([^<]*)<\/span>/g)].map((m) => m[1]),
    ['Release', 'Gained', 'Total so far', 'Tracks reported', 'Spotify 7-day', 'Usual week']);
  assert.match(row('B'), /data-num-label="Bbb: Spotify’s own 7-day figure, to Sep 20, a cross-check only"[^>]*>5<\/span>/);
  assert.match(row('B'), /data-num="release:B:combined:total"[^>]*>1,000<\/span>/, 'the combined total');
  const byTotal = renderCatalogCompact([A, B], 'total', {}, {}, report);
  assert.ok(byTotal.indexOf('data-release-id="A"') < byTotal.indexOf('data-release-id="B"'), 'Total streams puts A (5,000) first');
});

test('rail: the "no gain" divider belongs to the gain sort only; Total streams is one list in total order', async () => {
  const { renderMusicRail } = await import(url('screens/music/rail.js'));
  const { streamsFacts } = await import(url('screens/music/catalog/report-model.js'));
  const mk = (id, title, per) => { const r = { id, title, line2: 'Single', ...streams(per) }; return { ...r, streams: streamsFacts(r) }; };
  const X = mk('X', 'Big Total', { spotify: { lifetime: 1000000, gain: null } });
  const Y = mk('Y', 'Small Gain', { spotify: { lifetime: 10, gain: 5 } });
  const vm = { all: [Y, X], reportState: 'ok', platforms: [] };
  const rows = (html) => Array.from(html.matchAll(/data-release-id="([A-Z])"/g)).map((m) => m[1]);
  const total = renderMusicRail(vm, { discographySort: 'total', mediaCache: {} });
  assert.deepEqual(rows(total), ['X', 'Y'], 'the larger total is first even without a gain');
  assert.doesNotMatch(total, /no gain to show yet/);
  const week = renderMusicRail(vm, { discographySort: 'week', mediaCache: {} });
  assert.deepEqual(rows(week), ['Y', 'X']);
  assert.match(week, /no gain to show yet/);
  const az = renderMusicRail(vm, { discographySort: 'az', mediaCache: {} });
  assert.deepEqual(rows(az), ['X', 'Y'].sort((a, b) => ({ X: 'Big Total', Y: 'Small Gain' }[a]).localeCompare({ X: 'Big Total', Y: 'Small Gain' }[b])));
  assert.doesNotMatch(az, /no gain to show yet/);
});

test('catalog totals: signed hero, singular grammar, each excluded service worded by its own reason', async () => {
  const { buildCatalogReport } = await import(url('screens/music/catalog/report-model.js'));
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  const one = { id: 'one', title: 'Only', releaseDate: '2025-01-01T00:00:00Z', meta: 'Single · 2025',
    ...streams({ spotify: { lifetime: 800, gain: 123 }, pandora: { lifetime: 200, gain: null } }, { coverageOf: 2 }) };
  const pand = one.lifetimeByPlatform.find((p) => p.platform === 'pandora');
  pand.noGainReason = 'not-read-recently'; pand.excludedReason = 'not-read-recently';
  const readings = [{ releaseId: 'one', at: '2026-09-13', streams: 100, own7d: 10 }, { releaseId: 'one', at: '2026-09-20', streams: 120, own7d: 12 }];
  const report = buildCatalogReport({ releases: [one], readings, today: '2026-09-25' });
  const vm = { releases: [one], report, reportState: 'ok', serviceDates: [{ key: 'spotify', name: 'Spotify', day: '2026-09-20' }] };
  const html = renderDiscographyView(vm, { artistName: 'Elias Thorne', collectRole: 'writer', discographySort: 'week', mediaCache: {}, catalogViewMode: 'cards' });
  const text = strip(html);
  assert.match(html, /<span class="gx-sign n" aria-hidden="true">\+<\/span>/, 'the hero gain carries its plus');
  // 1.9 Plan D Releases Task 4: the release coverage is the hero's visible fact line.
  assert.match(text, /1 of 1 release gained/);
  assert.doesNotMatch(attrs(html) + text, /1 of 1 releases have/);
  assert.doesNotMatch(text, /no earlier reading yet/);
  assert.match(attrs(html), /Pandora[^·;|]*(not read recently|not read lately|read too long ago|no recent reading)/i, 'the real reason, not a hard-wired one');
  assert.match(html, /sv-logo--stale|sv-logo--dim/, 'the left-out service is a dimmed / ringed logo');
});

test('grid card with no facts prints its meta once; a lifetime read on part of the services says "N of M"; empty facts are null', async () => {
  const { renderDiscographyView } = await import(url('screens/music/catalog/view.js'));
  const { streamsFacts, factsText } = await import(url('screens/music/catalog/report-model.js'));
  const bare = { id: 'b1', title: 'Bare', meta: 'Single · 2025', combinedGain: null, lifetimeByPlatform: [] };
  const html = renderDiscographyView({ releases: [bare], report: null, reportState: 'unavailable', serviceDates: [] },
    { artistName: 'Elias Thorne', collectRole: 'writer', mediaCache: {}, catalogViewMode: 'compact' });
  assert.equal((html.match(/Single · 2025/g) || []).length, 1, 'the meta is not repeated');
  assert.equal(streamsFacts(bare), null, 'the adapter shape for "nothing read" is null, not empty facts');
  const part = streamsFacts({ id: 'p', ...streams({ spotify: { lifetime: 800, gain: 30 }, pandora: { lifetime: 200, gain: null } }, { coverageOf: 3 }) });
  part.lifeServices = { n: 2, of: 3 };
  assert.equal(factsText(part).lifeServices, 'across 2 of 3 services');
});

// The real read model's output (U2, loadDiscography on fixture-20261012, "September (feat. Ava Lindqvist)")
// pinned as a shape check: the fixture helper above and the real read model agree.
// That read model still counted YouTube Music (+4) in the gain; since Plan D
// Releases Task 1 the renderer takes a rounded service back out (D14), so the
// same shape renders +575 across 4 of 6 services.
test('the real read-model shape (fixture-20261012) renders: +575 across 4 of 6 services, 7–14 days, SoundCloud and YouTube Music named', async () => {
  const real = JSON.parse(require('node:fs').readFileSync(path.join(__dirname, '_numbers17-real-shape.json'), 'utf8'));
  const { streamsFacts, factsText, breakdownChips } = await import(url('screens/music/catalog/report-model.js'));
  const { gainPassport } = await import(url('screens/music/catalog/passports.js'));
  const { sentencePassport } = await import(url('adapters/_shared/passport.js'));
  const f = streamsFacts({ id: 'sep', title: 'September', ...real });
  assert.equal(f.gain, 575);
  assert.deepEqual(f.span, { min: 7, max: 14 });
  const t = factsText(f);
  assert.equal(t.services, 'across 4 of 6 services');
  assert.match(t.notIncluded, /SoundCloud \(not read recently\)/);
  assert.match(t.notIncluded, /YouTube Music \(rounded counts\)/);
  const chips = breakdownChips(f);
  assert.equal(chips.length, 6);
  assert.equal(chips.find((c) => c.label === 'Apple Music').span, '14 days');
  assert.match(sentencePassport(gainPassport(f)), /^575 streams gained over 7–14 days \(our sum of each service\)/);
});
