'use strict';

// opt-w2b1-u25-fixround.test.js — optimize-16 w2b1, unit u25 fix round
// (2026-09-25). The verifier's findings, pinned on REAL clone data
// (tests/fixtures/opt-w2b1-u25-pitching.json; `proposedReadModel` holds what
// the requested read-model snippets add, read from the same clone rows):
//   1. the Daily Playlists chart: full width, a dot per stored snapshot, the
//      step hint for the kernel, the lowest value always labelled;
//   2. SubmitHub relative ages: "about 4 months before Jun 16", and every
//      folded Awaiting line opens (Show) to its rows;
//   3. the freshness notice is an inline row, not a banner;
//   4. Pandora on Playlists reads "last 365 days to Aug 23 · top 6 of 8";
//   5. the original owner of a moved pitch is read from the row first;
//   6. "Remind me" in the Awaiting row context menu;
//   7. the Playlists ladder never prints an email-like curator handle;
//   8. Log row actions are never dimmed;
//   9. the matrix head names the artist without a ctx; writer-only markup
//      carries the role-layer marker.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const FX = require('./fixtures/opt-w2b1-u25-pitching.json');
const R = (...p) => pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', ...p)).href;
const CSS = (f) => fs.readFileSync(path.join(__dirname, '..', 'renderer', 'social', 'styles', f), 'utf8');
const NOW = '2026-09-25T15:00:00Z';
const WORKSPACE = [{ id: FX.max.id, name: 'Elias Thorne' }, { id: FX.kit.id, name: 'Delia Marsh' }];

async function vmFor(who, { ages = true, history = true } = {}) {
  const fx = FX[who];
  const pl = JSON.parse(JSON.stringify(fx.pl));
  if (history) {
    const dp = pl.platformBreakdown.find((p) => p.platformKey === 'dailyplaylists');
    if (dp && dp.stats) dp.stats.history = fx.dpHistory;
  }
  if (ages) {
    const rel = FX.proposedReadModel.relativeAge[who] || {};
    for (const r of pl.submissions) if (rel[String(r.id)]) r.relativeAge = rel[String(r.id)];
  }
  const disco = { [FX.max.id]: { releases: FX.max.releases }, [FX.kit.id]: { releases: FX.kit.releases } };
  globalThis.window = { api: { v2: { playlisting: { load: async () => pl }, discography: { load: async (id) => disco[id] } } } };
  try {
    const { loadPlaylistingVM } = await import(R('screens', 'music', 'pitching', 'adapter.js'));
    return await loadPlaylistingVM(fx.id, { workspaceArtists: WORKSPACE });
  } finally {
    delete globalThis.window;
  }
}

function cssRule(css, selector) {
  const i = css.indexOf(selector + ' {');
  assert.ok(i >= 0, `rule ${selector} exists`);
  return css.slice(i, css.indexOf('}', i) + 1);
}

// ── 1 · the Daily Playlists chart ──────────────────────────────────────────

test('DP chart: a full dot per stored snapshot, the step hint, full width, the lowest value labelled even when first', async () => {
  const M = await import(R('screens', 'music', 'pitching', 'followups-model.js'));
  const V = await import(R('screens', 'music', 'pitching', 'followups-view.js'));
  const card = M.truthModel(await vmFor('max'), { now: NOW }).find((c) => c.kind === 'dailyplaylists');
  const series = V.dpChartSeries(card);
  assert.equal(series.points.length, 9, 'Elias: nine stored dashboard snapshots');
  assert.ok(series.points.every((p) => p.special === true), 'every snapshot is a full dot');
  assert.equal(series.interpolation, 'step', 'the kernel is asked to hold each reading until the next capture');
  const html = V.renderTruth([card], NOW);
  assert.equal((html.match(/r="4\.2"/g) || []).length, 9, 'nine full dots drawn by the kernel');
  // 2026-09-27 optimize-16 W2 integrate: the lowest snapshot carries the
  // kernel point label ("Lowest: 46 · Jun 15", drawn ON the plot once the
  // kernel supports `callout`); until then the same value prints under it.
  assert.equal(series.points.filter((p) => p.callout).length, 1, 'exactly one point carries the callout');
  assert.equal(series.points.find((p) => p.callout).callout, 'Lowest: 46 · Jun 15');
  assert.equal(series.points.find((p) => p.callout).v, 46);
  assert.match(html, /Lowest: 46( approved on | · )Jun 15/, 'the lowest reading is the first (Jun 16 04:14Z = Jun 15 Central) and is still labelled');
  if (html.includes('ck-callout')) assert.ok(!html.includes('ptc-truth__low'), 'labelled once, on the plot');
  assert.ok(V.DP_CHART.width >= 860, 'drawn wide, so it fills the card');
  const css = CSS('22-music-pitch.css');
  assert.ok(!/\.ptc-truth__chart \.ck-plot \{[^}]*max-inline-size/.test(css), 'no 760px cap on the chart');
  // Delia: three snapshots, lowest 28 on Jun 26.
  const kit = M.truthModel(await vmFor('kit'), { now: NOW }).find((c) => c.kind === 'dailyplaylists');
  assert.equal(V.dpChartSeries(kit).points.length, 3);
  assert.match(V.renderTruth([kit], NOW), /Lowest: 28( approved on | · )Jun 26/);
});

// ── 2 · SubmitHub relative ages ────────────────────────────────────────────

test('relative ages: printed against the SubmitHub capture, never as a date', async () => {
  const M = await import(R('screens', 'music', 'pitching', 'followups-model.js'));
  assert.equal(M.relativeAgeWords('4 months ago', '2026-06-16', { now: NOW }), 'about 4 months before Jun 16');
  assert.equal(M.relativeAgeWords('a year ago', '2026-06-16', { now: NOW }), 'about a year before Jun 16');
  assert.equal(M.relativeAgeWords('an hour ago', '2026-06-16', { now: NOW }), 'about an hour before Jun 16');
  assert.equal(M.relativeAgeWords('4 months ago', null), 'about 4 months before a capture whose date is not on file');
  assert.equal(M.relativeAgeWords('Oct 03, 2025', '2026-06-16'), null, 'a date is not an age');
  const A = await import(R('screens', 'music', 'pitching', 'adapter.js'));
  assert.equal(A.relativeAgeOf({ status: 'pending', dateResolved: '4 months ago' }), '4 months ago', 'a pending row whose resolved slot holds an age');
  assert.equal(A.relativeAgeOf({ status: 'accepted', dateResolved: '4 months ago' }), null, 'a decided row’s resolved date is not a pitch age');
  assert.equal(A.relativeAgeOf({ status: 'pending', relativeAge: 'a year ago' }), 'a year ago');
});

test('Awaiting (Elias): the three aged SubmitHub pitches are rows; the song-only ones fold into one line that opens', async () => {
  const M = await import(R('screens', 'music', 'pitching', 'followups-model.js'));
  const V = await import(R('screens', 'music', 'pitching', 'followups-view.js'));
  const m = M.awaitingModel(await vmFor('max'), { now: NOW });
  assert.equal(m.badge, '13 · 3 Daily Playlists · 10 SubmitHub');
  const u = m.groups.find((g) => !g.dated);
  assert.equal(u.label, 'Pitched: date unknown · SubmitHub');
  const aged = [...u.rows, ...u.hiddenRows].filter((r) => r.ageText);
  assert.deepEqual(aged.map((r) => r.ageText).sort(), ['about 4 months before Jun 16', 'about a year before Jun 16', 'about a year before Jun 16']);
  assert.equal(u.noSong, null, 'no pitch is left as "song and date not recorded"');
  assert.deepEqual(u.folds.map((f) => f.text), ['7 SubmitHub pitches · curator and date not recorded']);
  const shut = V.renderAwaiting(m, { open: {} });
  assert.match(shut, /7 SubmitHub pitches · curator and date not recorded<\/span><button type="button" class="ptc-link" data-action="pitching-ui" data-key="await:u:submithub:bare" aria-expanded="false">Show<\/button>/);
  assert.match(shut, /about 4 months before Jun 16/);
  assert.match(shut, /curator name not shown/, 'the withheld handle row says so');
  assert.ok(!/@GreenDoorArtists/i.test(shut), 'the email-like handle is never printed');
  const open = V.renderAwaiting(m, { open: { 'await:u:submithub:bare': true } });
  assert.match(open, /aria-expanded="true">Hide<\/button>/);
  for (const song of ['Middle of Nowhere (Old Band Cover)', 'Amber Signal', 'Marlow', 'Rooms I Outgrew']) assert.ok(open.includes(song), `${song} reachable after Show`);
  // Without the read-model addition, the same rows fold with a true line.
  const plain = M.awaitingModel(await vmFor('max', { ages: false }), { now: NOW });
  const pu = plain.groups.find((g) => !g.dated);
  assert.deepEqual(pu.folds.map((f) => f.text), ['7 SubmitHub pitches · curator and date not recorded', '3 SubmitHub pitches · song and date not recorded']);
});

test('the Log prints a stored relative age in the Pitched column', async () => {
  const { renderLog } = await import(R('screens', 'music', 'pitching', 'log-view.js'));
  const vm = await vmFor('max');
  const html = renderLog(vm, { activeArtistId: FX.max.id, playlistingFilter: { status: '', platform: 'submithub', track: '', search: '' }, playlistingRowsPerPage: 50 });
  // 1.9 Plan D Task 11a: the cell is the kit table's; the age keeps its own span.
  assert.match(html, /<td class="kit-table__c"><span class="ptc-log__d ptc-log__d--age">about 4 months before Jun 16<\/span><\/td>/);
});

// ── 3 · the freshness notice ───────────────────────────────────────────────

test('freshness is an inline row: no box, no tint, no radius; the capture buttons are writer-marked', async () => {
  const rule = cssRule(CSS('22-music-pitch.css'), '.ptc-fresh');
  for (const banned of ['background', 'border:', 'border-radius', 'box-shadow']) assert.ok(!rule.includes(banned), `.ptc-fresh has no ${banned}`);
  const M = await import(R('screens', 'music', 'pitching', 'followups-model.js'));
  const V = await import(R('screens', 'music', 'pitching', 'followups-view.js'));
  const html = V.renderFreshness(M.freshnessModel(await vmFor('max'), { now: NOW }), { activeArtistId: FX.max.id });
  assert.match(html, /Statuses can be no newer than your last captures: Daily Playlists Jul 16, SubmitHub Jun 16\./);
  assert.match(html, /<div class="ptc-fresh__acts" data-writer-only>/);
  assert.equal(V.renderFreshness(M.freshnessModel(await vmFor('max'), { now: NOW }), { collectRole: 'reader' }).includes('Capture'), false);
});

// ── 4 · Pandora on Playlists ───────────────────────────────────────────────

async function playlistsWithDetail(sources) {
  const PA = await import(R('adapters', 'playlists-adapter.js'));
  PA._resetPlaylistSnapshotsCell();
  const vmRead = await vmFor('max');
  globalThis.window = { api: { v2: { discography: { releaseDetail: async () => ({ insights: { available: false }, releaseSources: sources }) }, notifications: { list: async () => ({ events: [] }) } } } };
  try {
    await PA.loadPlaylistSnapshots(FX.max.id);
    await PA.loadPlaylistsSongDetail(FX.max.id, vmRead);
  } finally {
    delete globalThis.window;
  }
  return PA.buildPlaylistsVM(vmRead, PA.peekPlaylistSnapshots(FX.max.id));
}

test('Pandora stations: last 365 days to Aug 23, top 6 of 8, equal spins in name order', async () => {
  const [rid] = Object.keys(FX.proposedReadModel.pandora.max);
  const p = FX.proposedReadModel.pandora.max[rid];
  const life = p.byPeriod.lifetime;
  const vm = await playlistsWithDetail({ available: true, period: 'lifetime', categories: life.categories, topSources: life.topSources, capturedAt: p.capturedAt, byPeriod: p.byPeriod });
  assert.equal(vm.song.releaseId, rid, 'September');
  assert.deepEqual([vm.chosen.pandora.period, vm.chosen.pandora.total, vm.chosen.pandora.stations.length], ['last 365 days', 8, 6]);
  assert.deepEqual(vm.chosen.pandora.stations.map((s) => s.name), ['Jonah Mitchell Hale & ZRX', 'All My Life', 'At My Worst', 'Middle of Nowhere', 'Quentin Marlowe', 'Remi 114']);
  const { renderMusicPlaylists } = await import(R('screens', 'music', 'playlists', 'view.js'));
  const html = renderMusicPlaylists(vm, { ctx: { collectRole: 'writer' } });
  assert.match(html, /Pandora stations <span class="mpl2-h3__s">last 365 days to Aug 23 · top 6 of 8<\/span>/);
  assert.match(html, /Most spins first; equal spins in name order\./);
  assert.ok(!/Capture date not on file/.test(html));
  // Today's read (no byPeriod, no date): the window it picked, named as it is.
  const old = await playlistsWithDetail({ available: true, period: 'lifetime', categories: life.categories, topSources: life.topSources });
  const oldHtml = renderMusicPlaylists(old, { ctx: { collectRole: 'writer' } });
  assert.match(oldHtml, /all time · top 6 of 8/);
  assert.match(oldHtml, /Capture date not on file for this breakdown\./);
});

// ── 5 · the original owner of a moved pitch ────────────────────────────────

test('moved pitches: the owner recorded on the row wins over this Mac’s record', async () => {
  const { movedFor } = await import(R('screens', 'music', 'pitching', 'log-view.js'));
  const artists = WORKSPACE;
  const row = { id: 7, twinIds: ['7', '8'], movedFrom: { accountId: FX.kit.id, at: '2026-09-25T12:00:00Z' } };
  assert.deepEqual(movedFor(row, { 7: { from: 'x', fromName: 'Someone', at: '2026-01-01' } }, artists), { from: FX.kit.id, fromName: 'Delia Marsh', at: '2026-09-25T12:00:00Z' });
  assert.deepEqual(movedFor({ id: 9, twinIds: ['9', '10'] }, { 10: { from: FX.kit.id, fromName: 'Delia Marsh', at: '2026-09-24' } }, artists).fromName, 'Delia Marsh', 'a twin id finds this Mac’s record');
  assert.equal(movedFor({ id: 11, twinIds: ['11'] }, {}, artists), null);
  const A = await import(R('screens', 'music', 'pitching', 'adapter.js'));
  assert.ok(typeof A.mapTruth === 'function');
  const vm = await vmFor('max');
  assert.ok(vm.submissions.every((r) => r.movedFrom === null), 'no clone row carries a recorded move today');
});

// ── 6 · the row context menu ──────────────────────────────────────────────

test('Remind me is in the Awaiting row context menu, opened by contextmenu only, and closes', async () => {
  const { actions } = await import(R('screens', 'music', 'pitching', 'handlers.js'));
  const V = await import(R('screens', 'music', 'pitching', 'followups-view.js'));
  const M = await import(R('screens', 'music', 'pitching', 'followups-model.js'));
  const m = M.awaitingModel(await vmFor('max'), { now: NOW });
  const plain = V.renderAwaiting(m, {});
  // 1.9 Plan D Task 11 (S14): rows also carry data-row for list keys; the first
  // row of the lane holds the tab stop.
  assert.match(plain, /<li class="ptc-row" tabindex="(0|-1)" data-row="await:\d+" data-context-action="pitching-row-menu" data-row-key="await:\d+"/);
  const ctx = { activeArtistId: FX.max.id, musicPitchUi: { artistId: FX.max.id }, _render() { this.painted = (this.painted || 0) + 1; } };
  const row = { dataset: { rowKey: 'await:303' } };
  await actions['pitching-row-menu'](row, ctx, 'click');
  assert.equal(ctx.musicPitchUi.menu, undefined, 'a plain click opens nothing');
  let prevented = false;
  await actions['pitching-row-menu'](row, ctx, 'contextmenu', { clientX: 400, clientY: 300, preventDefault() { prevented = true; } });
  assert.ok(prevented, 'the system menu is replaced');
  assert.deepEqual(ctx.musicPitchUi.menu, { key: 'await:303', x: 400, y: 300 });
  const withMenu = V.renderAwaiting(m, { menu: ctx.musicPitchUi.menu });
  assert.match(withMenu, /<div class="ptc-menu" role="menu" aria-label="Pitch actions" style="inset-inline-start:400px;inset-block-start:300px"><button type="button" class="ptc-menu__i" role="menuitem" data-action="pitching-remind" data-text="Follow up on a pitch \(SubmitHub, pitched about 4 months before Jun 16\)" data-menu-item>Remind me<\/button><\/div>/);
  assert.match(withMenu, /class="ptc-menu__scrim" data-action="pitching-row-menu-close"/);
  await actions['pitching-row-menu-close']({ dataset: {} }, ctx, 'click');
  assert.equal(ctx.musicPitchUi.menu, null, 'the scrim closes it');
  const css = CSS('22-music-pitch.css');
  assert.match(cssRule(css, '.ptc-menu'), /animation: ddin var\(--dur-fast\) var\(--ease-enter\) both/ /* 1.9 B Task 5: menu-open -> --dur-fast */);
});

// ── 7 · the email-like handle on the Playlists ladder ─────────────────────

test('Playlists ladder: an approved pitch with no playlist never prints an email-like curator', async () => {
  const PA = await import(R('adapters', 'playlists-adapter.js'));
  PA._resetPlaylistSnapshotsCell();
  const vm = await vmFor('max');
  const synthetic = { ...vm, submissions: vm.submissions.concat([{
    id: 'syn-1', twinIds: ['syn-1'], platformKey: 'submithub', platformName: 'SubmitHub', statusKey: 'accepted',
    track: 'September', trackKey: 'september', playlist: '—', playlistUrl: '', curator: 'Al@GreenDoorArtists', datePitched: '—',
  }]) };
  const pvm = PA.buildPlaylistsVM(synthetic, null, { song: 'september' });
  const row = pvm.pitched.ladder.find((l) => l.name === 'Playlist not recorded');
  assert.ok(row, 'the synthetic approval is on the ladder');
  assert.equal(row.curator, '', 'withheld');
  const { renderMusicPlaylists } = await import(R('screens', 'music', 'playlists', 'view.js'));
  assert.ok(!/@GreenDoorArtists/i.test(renderMusicPlaylists(pvm, { ctx: { collectRole: 'writer' } })));
  assert.equal(PA.shownCurator('Al@GreenDoorArtists'), '');
  assert.equal(PA.shownCurator('Velvet Arcade Music'), 'Velvet Arcade Music');
});

// ── 8 · Log row actions are never dimmed ──────────────────────────────────

test('Log row actions rest at full opacity (quiet ink, never a disabled look)', () => {
  const css = CSS('22-music-pitch.css');
  const rule = cssRule(css, '.ptc-log__actw');
  assert.ok(!/opacity/.test(rule), 'no resting opacity');
  assert.match(css, /\.ptc-log__actw \.btn\.ghost, \.ptc-log__actw \.sa-dd-btn \{ color: var\(--text-2\)/);
});

// ── 9 · no ctx: the artist is still named; writer-only still marked ───────

test('Playlists without a ctx: the matrix names the artist from the roster; the how-to is writer-marked', async () => {
  const PA = await import(R('adapters', 'playlists-adapter.js'));
  PA._resetPlaylistSnapshotsCell();
  const vm = await vmFor('max');
  assert.equal(vm.artistName, 'Elias Thorne');
  const { renderMusicPlaylists } = await import(R('screens', 'music', 'playlists', 'view.js'));
  const html = renderMusicPlaylists(PA.buildPlaylistsVM(vm, null, {}), { pitchesFailed: false });
  assert.match(html, /playlists that approved 3 or more of Elias’s songs/);
  const vm2 = await playlistsWithDetail({ available: false });
  const bare = renderMusicPlaylists(vm2, {});
  assert.match(bare, /<p class="mpl2-how" data-writer-only>/);
  assert.match(bare, /<p class="mpl2-quiet mpl2-reader-only">Your team captures these\.<\/p>/);
  assert.match(CSS('22-music-playlists.css'), /html\[data-collect-role="reader"\] \.mpl2-reader-only \{ display: block; \}/);
});
