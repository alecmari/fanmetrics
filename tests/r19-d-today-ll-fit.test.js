'use strict';

// tests/r19-d-today-ll-fit.test.js — Today live-look fix wave, commit 1:
// every tile fits its frame; a tile says its job once.
//
// The board's rows are a fixed 168px (20-today.css `grid-auto-rows`), so a
// tile's room is set by its size, not the window: a one-row tile leaves about
// 112px inside its card, a two-row tile about 298px. Each tile draws only the
// rows that fit its size and ends with one door; a row that is not drawn is not
// in the markup, so it is never in the Tab order. The describing sentence
// leaves the tile body and stays as the tile's accessible description.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);
const css = (rel) => fs.readFileSync(path.join(ROOT, 'styles', rel), 'utf8');

async function mods() {
  await import(url('screens/today/widgets/index.js'));
  return {
    changed: await import(url('screens/today/widgets/desk-changed.js')),
    cov: await import(url('screens/today/widgets/desk-coverage.js')),
    since: await import(url('screens/today/widgets/desk-since.js')),
    sinceA: await import(url('adapters/today-since-adapter.js')),
    hero: await import(url('screens/today/widgets/desk-streams.js')),
    needs: await import(url('screens/today/widgets/desk-needs.js')),
    board: await import(url('screens/today/board.js')),
  };
}

const rowsIn = (html, cls) => (html.match(new RegExp('<li class="' + cls + '"', 'g')) || []).length;

// ── What changed ────────────────────────────────────────────────────────────

const rel = (id, title, gain) => ({ id, title, artworkUrl: null, total: 1000 + gain, combinedGain: { gain, fromDate: '2026-11-08', toDate: '2026-11-15' }, spark: [1, 2, 3] });
const CHANGED = { mode: 'one', accountId: 'a', artistName: 'Juniper Vale',
  releases: [rel('r1', 'Low Tide', 1200), rel('r2', 'Ember', 300), rel('r3', 'Quiet', 90), rel('r4', 'Fourth', 20)] };

test('What changed: two compact rows at 2x1, five at 2x2, then one "and N more" door', async () => {
  const { changed } = await mods();
  // Live look 2: compact rows (figure and name on one line), so two fit at 2x1.
  assert.deepEqual({ ...changed.CHANGED_ROW_CAPS }, { '2x1': 2, '2x2': 5 });
  const small = changed.deskChangedBody(CHANGED, { cfg: { tab: 'releases' }, size: '2x1' });
  assert.equal(rowsIn(small, 'dk-chg'), 2);
  assert.match(small, /Low Tide[\s\S]*Ember/);
  assert.doesNotMatch(small, /Quiet|Fourth/, 'a row not drawn is not in the markup, so not in the Tab order');
  assert.match(small, /class="dk-chgs__more"[\s\S]*data-action="[^"]+"[\s\S]*and 2 more/);
  const big = changed.deskChangedBody({ ...CHANGED, releases: CHANGED.releases.concat([rel('r5', 'Fifth', 10), rel('r6', 'Sixth', 5)]) }, { cfg: { tab: 'releases' }, size: '2x2' });
  assert.equal(rowsIn(big, 'dk-chg'), 5);
  assert.match(big, /and 1 more/);
  const four = changed.deskChangedBody(CHANGED, { cfg: { tab: 'releases' }, size: '2x2' });
  assert.doesNotMatch(four, /dk-chgs__more/, 'no door when every row is drawn');
});

test('What changed: the "and N more" door opens the tab’s own page', async () => {
  const { changed } = await mods();
  const small = changed.deskChangedBody(CHANGED, { cfg: { tab: 'releases' }, size: '2x1' });
  assert.match(small, /dk-chgs__more[\s\S]*data-action="route"[\s\S]*data-route="music"/);
});

// ── Coverage ────────────────────────────────────────────────────────────────

const chip = (platform, grade, extra = {}) => ({ platform, name: platform[0].toUpperCase() + platform.slice(1), grade, lane: 'auto', accounts: 1, ...extra });
const COV = { coverageByArtist: [
  { artistId: 'a', artistName: 'Juniper Vale', chips: [chip('instagram', 'current', { ageDays: 1 }), chip('spotify', 'missing')] },
  { artistId: 'b', artistName: 'Elias', chips: [chip('instagram', 'current', { ageDays: 1 })] },
  { artistId: 'c', artistName: 'Third', chips: [chip('instagram', 'current', { ageDays: 1 })] },
], missing: [] };

test('Coverage: one artist row at 2x1, five at 2x2; the legend, the count line and the map link stay', async () => {
  const { cov } = await mods();
  assert.deepEqual({ ...cov.COVERAGE_ROW_CAPS }, { '2x1': 1, '2x2': 5 });
  const html = cov.deskCoverageBody(cov.coverageGrid(COV), { size: '2x1' });
  assert.equal((html.match(/class="desk-cov-row"/g) || []).length, 1);
  assert.doesNotMatch(html, />Elias<|>Third</);
  assert.match(html, /desk-cov-legend/);
  assert.match(html, /desk-cov-missing[\s\S]*and 2 more artists[\s\S]*Coverage map ›/);
});

test('Coverage: the legend names the states drawn, so it stays one short line', async () => {
  const { cov } = await mods();
  const html = cov.deskCoverageBody(cov.coverageGrid(COV), { size: '2x1' });
  const legend = /<p class="desk-cov-legend">[\s\S]*?<\/p>/.exec(html)[0];
  assert.match(legend, /Current/);
  assert.match(legend, /Never captured/);
  assert.doesNotMatch(legend, /Late|Due|Not connected/, 'a state no cell draws needs no key');
});

// ── Since your last capture ─────────────────────────────────────────────────

test('Since at 1x1: one platform per stat, then "+N more"; the left-out line names the services in short words', async () => {
  const { since, sinceA } = await mods();
  const vm = sinceA.sinceModel({
    ok: true, accountId: 'a', since: '2026-11-05T18:00:00.000Z', sinceBasis: 'last-capture', fromDate: '2026-11-05', toDate: '2026-11-09', newCaptures: 2, text: '',
    stats: [
      { key: 'followers', from: 5000, to: 5400, change: 400, platforms: ['instagram', 'tiktok'], byPlatform: [{ platformKey: 'instagram', from: 3000, to: 3300, change: 300 }, { platformKey: 'tiktok', from: 2000, to: 2100, change: 100 }] },
      { key: 'streams', from: 80000, to: 81930, change: 1930, platforms: ['spotify'], byPlatform: [{ platformKey: 'spotify', from: 80000, to: 81930, change: 1930 }] },
      { key: 'listeners', from: null, to: null, change: null, platforms: [], byPlatform: [] },
    ],
    leftOut: [{ platformKey: 'applemusic', reason: 'one-side-only', stat: 'listeners' }, { platformKey: 'youtubemusic', reason: 'rounded-counts', stat: 'streams' }],
  });
  assert.equal(since.SINCE_COMPACT_CAP, 1);
  const html = since.deskSinceBody(vm, { size: '1x1', accountId: 'a', artistName: 'Juniper Vale' });
  assert.match(html, /\+300/);
  assert.doesNotMatch(html, /\+100/);
  assert.match(html, />\+1 more</);
  // Live look 2 follow-up: short true words, never cut; every reason is in the
  // source card behind "2 left out" on the window's line.
  const top = /<p class="dk-since__top">[\s\S]*?<\/p>/.exec(html)[0];
  assert.match(top, /Nov 5 → Nov 9/);
  assert.match(top, />2 left out</);
  assert.doesNotMatch(html, /title=/);
});

test('Since keeps its own width: the board does not stretch a desk tile across the last row', async () => {
  const { board } = await mods();
  const packed = { placed: [
    { iid: 'n', tpl: 'desk-next', size: '2x1', r: 0, c: 0, w: 2, h: 1 },
    { iid: 's', tpl: 'desk-since', size: '1x1', r: 0, c: 2, w: 1, h: 1 },
  ] };
  board.fillLastRow(packed, 6);
  assert.equal(packed.placed[1].w, 1);
});

// ── The hero ────────────────────────────────────────────────────────────────

const SUNDAYS = ['2026-08-23', '2026-08-30', '2026-09-06', '2026-09-13', '2026-09-20', '2026-09-27',
  '2026-10-04', '2026-10-11', '2026-10-18', '2026-10-25', '2026-11-01', '2026-11-08', '2026-11-15'];
const level = (i) => 1000000 + 1000 * i + 5 * i * (i + 1);
const HERO = {
  key: 'catalog', value: 3000000, delta: 1120,
  combinedGain: { gain: 1120, everySpanIsWindow: true, includedPlatforms: ['spotify'],
    excludedPlatforms: [{ platform: 'youtubemusic', label: 'YouTube Music', reason: 'rounded' }], fromDate: '2026-11-08', toDate: '2026-11-15' },
  spark: SUNDAYS.map((_, i) => 2000000 + i * 51000), sparkDates: SUNDAYS.slice(), sparkBasis: 'measured-gain',
  countedGainSpark: SUNDAYS.map((_, i) => level(i)), countedGainSparkLeftOut: ['YouTube Music'],
};

test('the hero says YouTube Music is left out once: no bars note when the fact line above says it', async () => {
  const { hero } = await mods();
  const html = hero.heroBodyHTML(HERO, { artistName: 'Juniper Vale', artistId: 'a', size: '2x2' });
  assert.match(html, /YouTube Music left out: its counts are rounded\./);
  assert.doesNotMatch(html, /Bars leave out/);
  assert.match(html, /ck-wk__bar/, 'the bars stay');
});

test('a bars note that is drawn sits above the chart, never over it', async () => {
  const { hero } = await mods();
  const card = { ...HERO, combinedGain: { ...HERO.combinedGain, excludedPlatforms: [] }, countedGainSparkLeftOut: ['YouTube Music'] };
  const html = hero.heroBodyHTML(card, { artistName: 'Juniper Vale', artistId: 'a', size: '2x2' });
  assert.match(html, /Bars leave out YouTube Music/);
  assert.ok(html.indexOf('Bars leave out') < html.indexOf('dk-hero__bars'), 'the note comes before the plane');
});

test('the hero chart scales into the room its plane has, so its zero line and labels stay inside', () => {
  const s = css('22-today-desk.css');
  assert.match(s, /\.dk-hero__bars\s*\{[^}]*flex:\s*1 1 0[^}]*min-height:\s*0/);
  // Live look 2: drawn again at the plane's own size after a paint, so the
  // svg is 1:1 (height auto) and the plane clips nothing it did not size.
  assert.match(s, /\.dk-hero__bars \.ck-svg\s*\{[^}]*height:\s*auto/);
});

// ── The describing sentence ─────────────────────────────────────────────────

test('the describing sentence leaves the tile body and stays as its accessible description', async () => {
  const { changed, board } = await mods();
  const html = changed.deskChangedRender(CHANGED, { cfg: { tab: 'releases' } }, { size: '2x1' });
  assert.doesNotMatch(html, /class="wsub"/);
  assert.match(html, /<section class="kit-tray wtray" id="w-desk-changed#1"[^>]*aria-describedby="w-desk-changed#1-desc"/);
  assert.match(html, /<p class="kit-vh" id="w-desk-changed#1-desc">Releases, posts and followers that moved this week, one row each\.<\/p>/);
  // The add-widget dock keeps the sentence.
  const copy = await import(url('screens/today/widget-copy.js'));
  assert.equal(copy.subtitleOf('desk-changed'), 'Releases, posts and followers that moved this week, one row each.');
  assert.equal(typeof board.widgetHTML, 'function');
});

test('the hero names itself once: the tile title, then its figure with the artist', async () => {
  const { hero } = await mods();
  const html = hero.deskStreamsRender(HERO, { artistName: 'Juniper Vale', artistId: 'a' });
  const visible = html.replace(/<p class="kit-vh"[\s\S]*?<\/p>/g, '');
  assert.equal(visible.split('Streams gained across services').length - 1, 0);
  // Live look 2: the stat label is the artist only; the title says the rest.
  assert.match(visible, /kit-stat__label">Juniper Vale</);
  assert.doesNotMatch(visible, /Streams gained · Juniper Vale/);
});

// ── Needs you ───────────────────────────────────────────────────────────────

const pitch = (basis) => ({ pitchesWaiting: [{ key: 'pitches', total: 1, artistId: 'a', artistName: 'Juniper Vale',
  bands: [{ key: 'under_30', label: 'Under 30 days', count: 1 }], basis }], results: [], goalsOffPace: [], openTasks: [{ title: 't', artistId: 'a' }] });

test('Needs you: the pitch basis is one quiet short line; the full sentence stays on the row', async () => {
  const { needs } = await mods();
  const never = 'Statuses last checked: never · ages from the pitch date to Nov 17';
  const html = needs.deskNeedsBody(pitch(never), { artistId: 'a', size: '1x2' });
  const row = /<li class="dk-need"[^>]*>[\s\S]*?1 pitch waiting[\s\S]*?<\/li>/.exec(html)[0];
  assert.match(row, /<li class="dk-need"[^>]*title="Statuses last checked: never · ages from the pitch date to Nov 17"/);
  assert.match(row, /<span class="dk-need__sub dk-need__basis" aria-hidden="true">Statuses never checked<\/span>/);
  assert.match(row, /<span class="kit-vh">Statuses last checked: never · ages from the pitch date to Nov 17<\/span>/);
  const on = needs.deskNeedsBody(pitch('Statuses last checked: Groover Nov 12 · ages from the pitch date to Nov 17'), { artistId: 'a', size: '1x2' });
  assert.match(on, />Statuses checked Groover Nov 12</);
  const s = css('22-today-desk.css');
  // Live look 2: the short basis line wraps instead of being cut.
  assert.doesNotMatch(s, /\.dk-need__basis\s*\{[^}]*(?:nowrap|ellipsis)/);
});

test('Needs you at 1x1: one row, the rest counted, nothing cut', async () => {
  const { needs } = await mods();
  assert.deepEqual({ ...needs.NEEDS_ROW_CAPS }, { '1x1': 1, '1x2': 6, '2x2': Infinity });
  const html = needs.deskNeedsBody(pitch('Statuses last checked: never · ages from the pitch date to Nov 17'), { artistId: 'a', size: '1x1' });
  assert.equal((html.match(/<li class="dk-need"/g) || []).length, 1);
  assert.match(html, /and 1 more/);
});
