'use strict';

// opt-w2b1-u25-pitching-model.test.js — optimize-16 w2b1, unit u25 (2026-09-25).
// DESIGN-1.6 §5.4 Pitching, on REAL clone data (tests/fixtures/
// opt-w2b1-u25-pitching.json: the read models' own output for Elias Thorne and
// Delia Marsh, read-only). Pins:
//   · ONE approval rate everywhere: approved ÷ decided. Elias 71 / 258 = 27.5%,
//     Delia 45 / 109 = 41.3%, equal to the pitch-ROI funnel and the
//     playlisting summary (the report reads the funnel's rate).
//   · rows arrive deduped (D5): Elias 462 stored rows → 271 pitches, said once;
//   · the Awaiting badge is split by platform ("13 · 3 Daily Playlists · 10 SubmitHub");
//   · the email-like handle "Al@GreenDoorArtists" is never printed;
//   · the truth cards print the platforms' own figures beside our records and
//     never add them (SubmitHub 98 premium · 4 standard, never 102);
//   · the Daily Playlists reconcile (ours 216 / 61, dashboard 216 / 60, 5 songs
//     differ, the dashboard's own song list adds to 59);
//   · Pitch next: approvals with their denominator, declined-twice demoted.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const FX = require('./fixtures/opt-w2b1-u25-pitching.json');
const R = (...p) => pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', ...p)).href;
const NOW = '2026-09-25T15:00:00Z';
const WORKSPACE = [{ id: FX.max.id, name: 'Elias Thorne' }, { id: FX.kit.id, name: 'Delia Marsh' }];

async function vmFor(who, { history = true } = {}) {
  const fx = FX[who];
  const pl = JSON.parse(JSON.stringify(fx.pl));
  if (history) {
    const dp = pl.platformBreakdown.find((p) => p.platformKey === 'dailyplaylists');
    if (dp && dp.stats) dp.stats.history = fx.dpHistory;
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

test('one approval rate: Elias 71 of 258 = 27.5%, Delia 45 of 109 = 41.3% — the funnel, the summary and the screen agree', async () => {
  const M = await import(R('screens', 'music', 'pitching', 'followups-model.js'));
  for (const [who, a, d, pct] of [['max', 71, 258, 27.5], ['kit', 45, 109, 41.3]]) {
    const vm = await vmFor(who);
    const perf = M.performanceModel(vm);
    assert.deepEqual([perf.rate.approved, perf.rate.decided, perf.rate.pct], [a, d, pct], `${who}: approved ÷ decided`);
    assert.equal(FX[who].roiFunnel.acceptRatePct, pct, `${who}: the pitch-ROI funnel (the report's source) prints the same rate`);
    const summary = FX[who].pl.summary.find((s) => s.label === 'Acceptance rate');
    assert.equal(summary.value, pct, `${who}: the playlisting summary prints the same rate`);
    assert.equal(summary.sub, `${a} of ${d} resolved`);
    const { renderPlaylistingView } = await import(R('screens', 'music', 'pitching', 'view.js'));
    const html = renderPlaylistingView(vm, { artistName: who, activeArtistId: FX[who].id }, { now: NOW });
    assert.ok(html.includes(`${pct}% of decided pitches were approved (${a} of ${d} decided)`), `${who}: Performance states rate and denominator`);
  }
});

test('D5: rows arrive one per pitch with twinIds; the fold is said once, quietly', async () => {
  const vm = await vmFor('max');
  assert.equal(vm.submissions.length, 271);
  assert.deepEqual(vm.pitchDedupe, { rawRows: 462, uniqueRows: 271, twinsFolded: 191 });
  assert.ok(vm.submissions.every((r) => Array.isArray(r.twinIds) && r.twinIds.length >= 1 && r.twinIds.includes(String(r.id))));
  assert.deepEqual(vm.submissions.find((r) => String(r.id) === '337').twinIds, ['39', '336', '337']);
  const { renderPlaylistingView } = await import(R('screens', 'music', 'pitching', 'view.js'));
  const log = renderPlaylistingView(vm, { artistName: 'Elias Thorne', playlistingViewMode: 'log' }, { now: NOW });
  assert.equal((log.match(/191 duplicate rows from re-captures counted once/g) || []).length, 1, 'said once in the Log');
});

test('Awaiting: badge split by platform, groups dated by age and by the capture that last checked them', async () => {
  const M = await import(R('screens', 'music', 'pitching', 'followups-model.js'));
  const max = M.awaitingModel(await vmFor('max'), { now: NOW });
  assert.equal(max.badge, '13 · 3 Daily Playlists · 10 SubmitHub');
  assert.equal(max.groups[0].label, 'Pitched 11 weeks ago');
  assert.equal(max.groups[0].checked, 'Jul 16 (71 days ago)');
  const undated = max.groups.find((g) => !g.dated);
  assert.equal(undated.label, 'Pitched: date unknown · SubmitHub');
  assert.equal(undated.checked, 'Jun 16 (101 days ago)');
  assert.equal(undated.noSong.n, 3, 'the three curator-only SubmitHub rows fold into one line');
  const pantomime = max.groups[0].rows.find((r) => r.song === 'Pantomime');
  assert.equal(pantomime.album, 'The Daydreamer', 'an album track names its album');
  const kit = M.awaitingModel(await vmFor('kit'), { now: NOW });
  assert.equal(kit.badge, '10 · 10 Daily Playlists');
  assert.ok(!kit.groups.some((g) => g.rows.some((r) => r.album === r.song)), 'a title track never names itself as its album');
});

test('the email-like handle is never printed, on any tab', async () => {
  const vm = await vmFor('max');
  assert.ok(vm.submissions.some((r) => /Al@GreenDoorArtists/.test(r.curator)), 'fixture sanity: the handle is in the data');
  const { renderPlaylistingView } = await import(R('screens', 'music', 'pitching', 'view.js'));
  for (const tab of ['followups', 'curators', 'log']) {
    const html = renderPlaylistingView(vm, { artistName: 'Elias Thorne', playlistingViewMode: tab, playlistingRowsPerPage: 50, pitchCallouts: FX.max.callouts }, { now: NOW });
    assert.ok(!/@GreenDoorArtists/i.test(html), `${tab}: withheld`);
  }
  // Every Log page too.
  for (let page = 0; page < 6; page += 1) {
    const html = renderPlaylistingView(vm, { artistName: 'Elias Thorne', playlistingViewMode: 'log', playlistingRowsPerPage: 50, playlistingPage: page }, { now: NOW });
    assert.ok(!/@GreenDoorArtists/i.test(html), `log page ${page + 1}: withheld`);
  }
});

test('truth cards: the platforms’ own figures beside our records, never added together', async () => {
  const M = await import(R('screens', 'music', 'pitching', 'followups-model.js'));
  const cards = M.truthModel(await vmFor('max'), { now: NOW });
  const dp = cards.find((c) => c.kind === 'dailyplaylists');
  assert.deepEqual(dp.figures.map((f) => f.n), [216, 60, 2], 'the dashboard: 216 submitted · 60 approved · 2 awaiting');
  assert.deepEqual([dp.reconcile.ourTotal, dp.reconcile.ourApproved, dp.reconcile.dashTotal, dp.reconcile.dashApproved, dp.reconcile.differ, dp.reconcile.songListApproved], [216, 61, 216, 60, 5, 59]);
  assert.equal(dp.history.length, 9, 'a dot per stored dashboard snapshot');
  assert.deepEqual([dp.low.approved, dp.low.at.slice(0, 10)], [46, '2026-06-16']);
  const sh = cards.find((c) => c.kind === 'submithub');
  assert.deepEqual([sh.figures[0].n, sh.figures[1].n, sh.approvalPct], [7, 5, 15]);
  assert.deepEqual(sh.credits, [{ n: 98, kind: 'premium' }, { n: 4, kind: 'standard' }]);
  const { renderTruth } = await import(R('screens', 'music', 'pitching', 'followups-view.js'));
  const html = renderTruth(cards, NOW);
  assert.ok(!/\b102\b/.test(html), 'premium and standard credits are never summed');
  assert.match(html, /15%<\/span><span class="ptc-fig__l">of pitches approved/, 'SubmitHub’s own figure, as SubmitHub gave it');
  assert.match(html, /Our records: 216 · 61 approved; the dashboard says 216 · 60 approved · 5 songs differ/);
  assert.match(html, /role="img"/, 'the step chart is a kernel chart with an accessible name');
  const kcards = M.truthModel(await vmFor('kit'), { now: NOW });
  assert.match(renderTruth(kcards, NOW), /Our records hold 3 of the 73 responses/);
});

test('truth card without the history read: no chart and no claim about one', async () => {
  const M = await import(R('screens', 'music', 'pitching', 'followups-model.js'));
  const { renderTruth } = await import(R('screens', 'music', 'pitching', 'followups-view.js'));
  const html = renderTruth(M.truthModel(await vmFor('max', { history: false }), { now: NOW }), NOW);
  assert.ok(!/ptc-truth__chart/.test(html));
  assert.match(html, /Daily Playlists says/);
});

test('Pitch next: ranked by approvals with the denominator; the next release is named; declined-twice is demoted', async () => {
  const M = await import(R('screens', 'music', 'pitching', 'followups-model.js'));
  const next = M.pitchNextModel(await vmFor('max'), { now: NOW, artistName: 'Elias Thorne' });
  assert.deepEqual([next.target.title, next.target.releaseDate], ['Blue Fields', '2026-11-13']);
  assert.equal(next.items[0].playlist, 'Pop Underground 2026');
  assert.equal(next.items[0].reason, 'approved 6 of the 6 Elias songs pitched to them');
  for (let i = 1; i < next.items.length; i += 1) {
    const a = next.items[i - 1]; const b = next.items[i];
    assert.ok(a.demoted <= b.demoted && (a.demoted !== b.demoted || a.approvedSongs >= b.approvedSongs), 'approvals descending, demoted last');
  }
  // Synthetic: a playlist whose last two answers were declines sinks below a weaker one.
  const row = (id, track, statusKey, playlist, day) => ({ id, twinIds: [String(id)], curator: 'C ' + playlist, playlist, platformKey: 'dailyplaylists', statusKey, track, trackKey: track.toLowerCase(), datePitched: day, playlistSaves: 100 });
  const vm = { submissions: [
    row(1, 'A', 'accepted', 'Strong', '2026-01-01'), row(2, 'B', 'accepted', 'Strong', '2026-02-01'),
    row(3, 'C', 'rejected', 'Strong', '2026-03-01'), row(4, 'D', 'rejected', 'Strong', '2026-04-01'),
    row(5, 'A', 'accepted', 'Weak', '2026-01-01'),
  ] };
  const m = M.pitchNextModel(vm, { now: NOW, artistName: 'Elias', target: null });
  assert.deepEqual(m.items.map((x) => [x.playlist, x.demoted]), [['Weak', false], ['Strong', true]]);
  assert.equal(m.items[1].reason, 'approved 2 of the 4 Elias songs pitched to them');
});

test('outcomes: Elias’s 144 unread status changes; approvals one by one, same-day declines grouped', async () => {
  const M = await import(R('screens', 'music', 'pitching', 'followups-model.js'));
  const m = M.outcomesModel(FX.max.callouts, { now: NOW });
  assert.equal(m.unread, 144);
  const shown = m.rows.concat(m.hiddenRows);
  const approvals = FX.max.callouts.filter((e) => e.newStatus === 'accepted').length;
  assert.equal(shown.filter((r) => r.kind === 'approved').length, approvals, 'each approval its own row');
  assert.equal(shown.reduce((n, r) => n + r.n, 0), 144, 'every event lands in exactly one row');
  assert.ok(shown.filter((r) => r.kind === 'declined').every((r) => r.eventIds.length === r.n));
});

test('Log: every row action carries every twin id; a DP pitch date is never printed as a decision date', async () => {
  const vm = await vmFor('max');
  const { renderPlaylistingView } = await import(R('screens', 'music', 'pitching', 'view.js'));
  const html = renderPlaylistingView(vm, {
    artistName: 'Elias Thorne', activeArtistId: FX.max.id, playlistingViewMode: 'log', playlistingRowsPerPage: 50,
    playlistingFilter: { status: '', platform: '', track: '', window: 'all', search: 'Paper Lanterns' },
    workspace: { artists: WORKSPACE },
  }, { now: NOW });
  assert.match(html, /data-action="pitch-row-delete" data-pitch-id="337" data-pitch-ids="39,336,337"/);
  assert.match(html, /data-action="pitch-row-reassign" data-pitch-id="337" data-pitch-ids="39,336,337"/);
  assert.match(html, /not given by Daily Playlists/, 'DP stores the pitch date in the resolved slot; it is not a decision date');
  assert.match(html, /<div class="kit-table" id="ptc-log"[^>]*data-list-keys[^>]*><table class="kit-table__t">/);
});

test('misattribution: Delia’s three Groover rows for Elias’s song offer a reversible move with every id', async () => {
  const vm = await vmFor('kit');
  const { renderPlaylistingView } = await import(R('screens', 'music', 'pitching', 'view.js'));
  const html = renderPlaylistingView(vm, { artistName: 'Delia Marsh', activeArtistId: FX.kit.id }, { now: NOW });
  assert.match(html, /3 pitches look like Elias Thorne’s “Middle of Nowhere”/);
  const m = html.match(/data-action="pitch-rows-reassign" data-pitch-ids="([^"]+)" data-to-account-id="([^"]+)"/);
  assert.ok(m, 'the move control');
  assert.equal(m[1].split(',').length, 3);
  assert.equal(m[2], FX.max.id);
});
