'use strict';

// 3.5 rewire — Release detail interactions test (per-screen).
//
// Exercises screens/release-detail/adapter.js (loadReleaseDetailVM) against a
// stubbed window.api.v2.discography.releaseDetail, plus screens/release-detail/
// handlers.js actions + loader, asserting:
//   1. the adapter delegates to the discography read model and composes the page
//      VM (title, meta, summary, chart{hasData}, table[], total, history).
//   2. the "Total streams" summary card gets a REAL spark synthesized by summing
//      the per-platform series; the other cards stay sparkless (Q25).
//   3. a single-snapshot release (chart.hasData=false) yields NO spark (never a
//      fabricated flat line).
//   4. the TOTAL row's weekTone is derived from the sign (down week → 'neg').
//   5. 'open-release' sets currentReleaseId + route + triggers a reload-render,
//      and ignores a missing release id.
//   6. the route loader nulls the VM when there's no active artist / release id,
//      and is ARTIST-LEVEL (no personaId threaded into the read).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadAdapter() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'adapter.js')
  );
  return mod.loadReleaseDetailVM;
}
async function loadHandlers() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'handlers.js')
  );
}

// A read-model-shaped response (mirrors electron/v2/read-models/discography read
// model → releaseDetail(accountId, releaseId)). Numbers + structural keys; the
// discography adapter formats them and computes chart geometry.
function detailResponse(overrides = {}) {
  return {
    id: 'ambersignal',
    title: 'Ambersignal',
    releaseType: 'Single',
    releaseDate: '2024-03-03',
    summary: [
      { label: 'Total streams', value: '23,512', delta: '+372 this week (+1.6%)' },
      { label: 'Spotify saves', value: '372', delta: '+12 this week' },
      { label: 'Playlist adds', value: '478', delta: null },
      { label: 'Shazams', value: '18', delta: null },
    ],
    chart: {
      xLabels: ['2024-03-03', '2024-03-31', '2024-04-28', '2024-05-18'],
      series: [
        { platformKey: 'spotify', points: [6200, 12100, 16900, 20181] },
        { platformKey: 'applemusic', points: [1300, 1610, 1860, 1973] },
      ],
    },
    table: [
      { platformKey: 'spotify', total: 20181, week: 290, saves: 372, playlists: 478, shazams: null, purchases: null, source: 'CSV · 2d ago' },
      { platformKey: 'applemusic', total: 1973, week: 64, saves: null, playlists: null, shazams: 18, purchases: 13, source: 'CSV · 3d ago' },
    ],
    total: { total: 23512, week: 372, saves: 372, playlists: 478, shazams: 18, purchases: 13, source: '—' },
    history: [
      { week: 'As of May 18', value: 23512 },
      { week: 'May 11', value: 23140 },
    ],
    ...overrides,
  };
}

function installApiStub(response) {
  const captured = { calls: [] };
  globalThis.window = {
    api: {
      v2: {
        discography: {
          releaseDetail: async (...args) => {
            captured.calls.push({ accountId: args[0], releaseId: args[1], args });
            return response;
          },
        },
      },
    },
  };
  return captured;
}

test('release-detail adapter composes the page VM from the read model', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub(detailResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'ambersignal');

  assert.ok(vm, 'returns a VM');
  assert.equal(vm.id, 'ambersignal');
  assert.equal(vm.title, 'Ambersignal');
  assert.equal(vm.meta, 'Single · Mar 3, 2024', 'meta = type · formatted date');
  assert.equal(vm.summary.length, 4, 'four summary cards');
  assert.equal(vm.chart.hasData, true, 'chart has data with ≥2 captures');
  assert.equal(vm.chart.series.length, 2, 'two platform series');
  assert.equal(vm.table.length, 2, 'two platform rows');
  assert.ok(vm.total, 'TOTAL row present');
  assert.equal(vm.history.length, 2, 'weekly history present');
});

test('release-detail adapter: Total streams card gets a REAL spark, others sparkless (Q25)', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub(detailResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'ambersignal');

  const streamsCard = vm.summary.find((c) => c.label === 'Total streams');
  assert.ok(Array.isArray(streamsCard.spark), 'streams card carries a spark array');
  assert.equal(streamsCard.spark.length, 4, 'one point per capture');
  // Spark is the per-capture SUM across platforms (spotify + applemusic).
  assert.deepEqual(streamsCard.spark, [6200 + 1300, 12100 + 1610, 16900 + 1860, 20181 + 1973]);

  for (const c of vm.summary.filter((x) => x.label !== 'Total streams')) {
    assert.deepEqual(c.spark, [], `"${c.label}" is sparkless (no per-metric history)`);
  }
});

test('release-detail adapter: a single snapshot yields NO streams spark', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub(detailResponse({
    chart: { xLabels: ['2024-03-03'], series: [{ platformKey: 'spotify', points: [6200] }] },
  }));
  const vm = await loadReleaseDetailVM('artist-1', 'ambersignal');
  // The streams spark requires ≥ 2 captures: a single snapshot produces an empty
  // spark, never a fabricated flat line (Q25). The chart's own honest empty state
  // is enforced downstream by components/charts.js (a <2-point series renders the
  // .chart-empty placeholder) — covered by the fidelity test's hasData=false case.
  const streamsCard = vm.summary.find((c) => c.label === 'Total streams');
  assert.deepEqual(streamsCard.spark, [], 'no spark before a second snapshot (never a flat line)');
});

test('release-detail adapter: no captures at all yields an honest empty chart + no spark', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub(detailResponse({ chart: { xLabels: [], series: [] } }));
  const vm = await loadReleaseDetailVM('artist-1', 'ambersignal');
  assert.equal(vm.chart.hasData, false, 'no series → honest empty chart');
  const streamsCard = vm.summary.find((c) => c.label === 'Total streams');
  assert.deepEqual(streamsCard.spark, [], 'no spark with no captures');
});

test('release-detail adapter: TOTAL weekTone derives from the sign', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub(detailResponse());
  const up = await loadReleaseDetailVM('artist-1', 'ambersignal');
  assert.equal(up.total.weekTone, 'pos', 'up week → pos');

  installApiStub(detailResponse({ total: { total: 23512, week: -120, source: '—' } }));
  const down = await loadReleaseDetailVM('artist-1', 'ambersignal');
  assert.equal(down.total.weekTone, 'neg', 'down week → neg');
});

test('release-detail adapter: returns null on missing release / no account', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub({ id: null });
  assert.equal(await loadReleaseDetailVM('artist-1', 'nope'), null, 'missing release → null');
  installApiStub(detailResponse());
  assert.equal(await loadReleaseDetailVM(null, 'ambersignal'), null, 'no account → null (no IPC call)');
  assert.equal(await loadReleaseDetailVM('artist-1', null), null, 'no release id → null');
});

test('release-detail handlers: open-release sets currentReleaseId + route + musicSection + reloads', async () => {
  const { actions } = await loadHandlers();
  let reloaded = false;
  const state = { _rerenderWithLoad: () => { reloaded = true; } };
  actions['open-release']({ dataset: { releaseId: 'ambersignal' } }, state);
  assert.equal(state.currentReleaseId, 'ambersignal', 'currentReleaseId set');
  // S5-M4: Release detail is Music's conditional pill now, not its own route.
  assert.equal(state.route, 'music', 'routed to music');
  assert.equal(state.musicSection, 'release', 'musicSection set to the Release pill');
  assert.equal(state.notice, null, 'transient notice cleared');
  assert.equal(reloaded, true, 'reload-render triggered');
});

test('release-detail handlers: open-release ignores a missing release id', async () => {
  const { actions } = await loadHandlers();
  const state = { route: 'music', musicSection: 'catalog', _rerenderWithLoad: () => { throw new Error('should not reload'); } };
  actions['open-release']({ dataset: {} }, state);
  assert.equal(state.route, 'music', 'route unchanged with no release id');
  assert.equal(state.musicSection, 'catalog', 'musicSection unchanged with no release id');
  assert.equal(state.currentReleaseId, undefined, 'no currentReleaseId set');
});

test('release-detail handlers: route loader nulls the VM with no artist / no release', async () => {
  const { load } = await loadHandlers();
  installApiStub(detailResponse());

  const noArtist = { activeArtistId: null, currentReleaseId: 'ambersignal' };
  await load(noArtist);
  assert.equal(noArtist.releaseDetailPage, null, 'no artist → null VM');

  const noRelease = { activeArtistId: 'artist-1', currentReleaseId: null };
  await load(noRelease);
  assert.equal(noRelease.releaseDetailPage, null, 'no release id → null VM');

  const ok = { activeArtistId: 'artist-1', currentReleaseId: 'ambersignal' };
  await load(ok);
  assert.ok(ok.releaseDetailPage, 'loads the VM when both are present');
  assert.equal(ok.releaseDetailPage.id, 'ambersignal');
});

test('release-detail handlers: loader is ARTIST-LEVEL (no personaId threaded)', async () => {
  const { load } = await loadHandlers();
  const captured = installApiStub(detailResponse());
  const state = { activeArtistId: 'artist-1', currentReleaseId: 'ambersignal', activePersonaId: 'persona-9' };
  await load(state);
  assert.equal(captured.calls.length, 1, 'one read');
  assert.equal(captured.calls[0].accountId, 'artist-1', 'account-scoped');
  assert.equal(captured.calls[0].releaseId, 'ambersignal', 'release-scoped');
  // The read model is called with exactly (accountId, releaseId) — no persona arg,
  // even though the screen adapter takes a 3rd opts arg (it never forwards it).
  assert.equal(captured.calls[0].args.length, 2, 'releaseDetail called with exactly two args (no personaId)');
});

// A dense-capture response (ISO dates) for exercising the windowing + label
// thinning. 10 weekly captures across ~9 weeks.
function denseResponse() {
  const dates = [];
  const spotify = [];
  const apple = [];
  const start = Date.UTC(2026, 0, 1); // 2026-01-01
  for (let i = 0; i < 10; i += 1) {
    dates.push(new Date(start + i * 7 * 24 * 3600 * 1000).toISOString());
    spotify.push(1000 + i * 500);
    apple.push(200 + i * 80);
  }
  return detailResponse({
    chart: {
      xLabels: dates,
      series: [
        { platformKey: 'spotify', points: spotify },
        { platformKey: 'applemusic', points: apple },
      ],
    },
    history: dates.slice().reverse().map((iso, i) => ({ week: iso, value: 1200 - i * 50 })),
  });
}

test('release-detail adapter: All (rangeDays 0) shows the full series with thinned labels', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub(denseResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'ambersignal', { rangeDays: 0 });
  assert.equal(vm.chart.series[0].points.length, 10, 'full 10 captures kept under All');
  // Label thinning caps to ≤ 7 ticks even with 10 captures (never one-per-point).
  assert.ok(vm.chart.xLabels.length <= 7, 'x labels capped to ≤ 7');
  assert.ok(vm.chart.xLabels.length >= 2, 'still labels the endpoints');
  // Long window → month framing.
  // 2026-09-25 optimize-16 w0bi (u06 format kernel, axisDateLabels): month
  // ticks, the year ONLY at a year boundary (on the first tick when it is not
  // the current year, then where the year changes) — never on every tick. The
  // "Jan ’26" dialect is retired.
  assert.match(vm.chart.xLabels[0], /^[A-Z][a-z]{2}( \d{4})?$/, 'long window uses month framing');
  const yearTicks = vm.chart.xLabels.slice(1).filter((l) => /\d{4}$/.test(l));
  assert.ok(yearTicks.length <= 1, `the year is not printed on every tick: ${vm.chart.xLabels.join(' | ')}`);
  assert.equal(vm.rangeDays, 0, 'rangeDays echoed for the view');
  assert.equal(vm.ranges.find((r) => r.value === 0).active, true, 'All pill flagged active');
});

test('release-detail adapter: a 30d window slices the series + history to the recent captures', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub(denseResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'ambersignal', { rangeDays: 30 });
  // 30 days back from the last weekly capture keeps ~5 captures (weeks within 30d).
  assert.ok(vm.chart.series[0].points.length < 10, 'window drops older captures');
  assert.ok(vm.chart.series[0].points.length >= 2, 'window still has ≥ 2 points (chart draws)');
  assert.equal(vm.chart.hasData, true, 'windowed chart still has data');
  // History is windowed to the same range.
  assert.ok(vm.history.length < 10, 'weekly history windowed too');
  // Axis re-fits to the windowed (recent, higher) values.
  assert.ok(Number.isFinite(vm.chart.yMax), 'windowed axis present');
});

test('release-detail adapter: hiding a platform flags its series hidden and keeps it in the legend', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub(denseResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'ambersignal', {
    rangeDays: 0,
    hiddenPlatforms: new Set(['applemusic']),
  });
  // Visibility is a VIEW-LAYER concern: ALL series stay in chart.series with a
  // `hidden` flag; the view skips hidden ones (instant toggle, no adapter reload).
  assert.equal(vm.chart.series.length, 2, 'every series kept (hidden filtered by the view)');
  assert.equal(vm.chart.series.find((s) => s.platformKey === 'applemusic').hidden, true, 'hidden series flagged');
  assert.equal(vm.chart.series.find((s) => s.platformKey === 'spotify').hidden, false, 'visible series unflagged');
  // Legend still lists BOTH, applemusic flagged hidden so the toggle is reversible.
  assert.equal(vm.legend.length, 2, 'legend lists every platform');
  assert.equal(vm.legend.find((l) => l.platformKey === 'applemusic').hidden, true, 'hidden flag set');
});

test('release-detail adapter: hiding EVERY platform falls back to the honest empty chart', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub(denseResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'ambersignal', {
    rangeDays: 0,
    hiddenPlatforms: new Set(['spotify', 'applemusic']),
  });
  assert.equal(vm.chart.hasData, false, 'no visible series → honest empty state (never a faked line)');
  assert.equal(vm.chart.emptyReason, 'no-platforms', 'empty cause names the toggled-off platforms');
  assert.ok(vm.chart.series.every((s) => s.hidden), 'every kept series carries the hidden flag');
  assert.equal(vm.legend.length, 2, 'both platforms still in the legend to toggle back');
});

test('release-detail handlers: release-detail-set-range mutates UI state + reloads', async () => {
  const { actions } = await loadHandlers();
  let reloaded = false;
  const state = { _rerenderWithLoad: () => { reloaded = true; } };
  actions['release-detail-set-range']({ dataset: { range: '90' } }, state, 'click');
  assert.equal(state.releaseDetail.rangeDays, 90, 'rangeDays set');
  assert.equal(reloaded, true, 'reload triggered');
  // An unknown range is ignored.
  reloaded = false;
  actions['release-detail-set-range']({ dataset: { range: '7' } }, state, 'click');
  assert.equal(state.releaseDetail.rangeDays, 90, 'unknown range ignored');
  assert.equal(reloaded, false, 'no reload on a no-op');
});

test('release-detail handlers: release-detail-toggle-platform toggles the hidden Set (immutably)', async () => {
  const { actions } = await loadHandlers();
  let reloaded = 0;
  const state = { _rerenderWithLoad: () => { reloaded += 1; } };
  actions['release-detail-toggle-platform']({ dataset: { platform: 'spotify' } }, state, 'click');
  assert.ok(state.releaseDetail.hiddenPlatforms.has('spotify'), 'platform hidden');
  const firstSet = state.releaseDetail.hiddenPlatforms;
  actions['release-detail-toggle-platform']({ dataset: { platform: 'spotify' } }, state, 'click');
  assert.ok(!state.releaseDetail.hiddenPlatforms.has('spotify'), 'platform un-hidden on second toggle');
  assert.notEqual(state.releaseDetail.hiddenPlatforms, firstSet, 'Set is reassigned, not mutated in place');
  assert.equal(reloaded, 2, 'each toggle reloads');
  // A missing platform is a no-op.
  actions['release-detail-toggle-platform']({ dataset: {} }, state, 'click');
  assert.equal(reloaded, 2, 'no reload without a platform');
});

test('release-detail handlers: release-history-expand toggles UI state (render-only)', async () => {
  const { actions } = await loadHandlers();
  let rendered = 0;
  let reloaded = 0;
  const state = { _render: () => { rendered += 1; }, _rerenderWithLoad: () => { reloaded += 1; } };
  actions['release-history-expand']({ dataset: {} }, state, 'click');
  assert.equal(state.releaseDetail.historyExpanded, true, 'expanded after first toggle');
  actions['release-history-expand']({ dataset: {} }, state, 'click');
  assert.equal(state.releaseDetail.historyExpanded, false, 'collapsed after second toggle');
  assert.equal(rendered, 2, 'render-only path used each toggle');
  assert.equal(reloaded, 0, 'no VM reload for a cosmetic cap change');
});

// ── §3 wiring fixes — realistic NUMERIC read-model values ────────────────────
// The base read model returns numbers (not pre-formatted strings) for summary
// values/deltas and ISO instants for history weeks. These cover the §3.2–3.8
// formatting/forwarding fixes the discography adapter now performs.
function numericResponse(overrides = {}) {
  return {
    id: 'ambersignal',
    title: 'Ambersignal',
    releaseType: 'Single',
    releaseDate: '2026-05-07',
    summary: [
      { label: 'Total streams', value: 74217, delta: 1883, deltaPct: 0.6 },
      { label: 'Spotify saves', value: 372, delta: null },
      { label: 'Playlist adds', value: null, delta: null },
      { label: 'Shazams', value: null, delta: null },
    ],
    chart: {
      xLabels: ['2026-03-01T00:00:00.000Z', '2026-05-07T00:00:00.000Z'],
      series: [{ platformKey: 'spotify', points: [60000, 74217] }],
    },
    table: [
      { platformKey: 'spotify', total: 74217, week: 1883, saves: 372, playlists: null, shazams: null, purchases: null, source: 'imported' },
    ],
    total: { total: 74217, week: 1883, saves: 372, playlists: null, shazams: null, purchases: null, source: 'imported' },
    history: [
      { week: '2026-06-10T00:00:00.000Z', value: 74217 },
      { week: '2026-06-03T00:00:00.000Z', value: 72334 },
    ],
    ...overrides,
  };
}

test('release-detail §3.3: numeric summary value is formatted + delta is signed with pct + tone', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub(numericResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'ambersignal', { rangeDays: 0 });
  const total = vm.summary.find((c) => c.label === 'Total streams');
  assert.equal(total.value, '74,217', 'value formatted with thousands separators (not raw 74217)');
  assert.equal(total.delta, '+1,883 since the earlier reading (+0.6%)', 'signed delta string with pct (no anchor date → never called a week)');
  assert.equal(total.deltaTone, 'pos', 'positive delta tone');
});

test('release-detail §3.2: releaseType + releaseDate are forwarded to the VM', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub(numericResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'ambersignal');
  assert.equal(vm.releaseType, 'Single', 'releaseType forwarded');
  assert.equal(vm.releaseDate, '2026-05-07', 'releaseDate forwarded');
});

test('release-detail §3.4: ISO history weeks are formatted to short labels (raw kept on weekDate)', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub(numericResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'ambersignal', { rangeDays: 0 });
  assert.equal(vm.history[0].week, 'Jun 10', 'ISO week formatted "Jun 10" (current year → no year)');
  assert.equal(vm.history[0].weekDate, '2026-06-10T00:00:00.000Z', 'raw ISO preserved for windowing');
});

test('release-detail §3.7: table source provenance token is humanized', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub(numericResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'ambersignal');
  assert.equal(vm.table[0].source, 'Imported CSV', 'bare "imported" token humanized');
  assert.equal(vm.total.source, 'Imported CSV', 'TOTAL source humanized');
});

test('release-detail §3.8: anomaly guard suppresses an impossible weekly drop', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  // total=0 with a negative week is impossible (a recount) → suppressed with title.
  installApiStub(numericResponse({
    total: { total: 0, week: -500, source: 'imported' },
    table: [{ platformKey: 'spotify', total: 0, week: -500, source: 'imported' }],
  }));
  const vm = await loadReleaseDetailVM('artist-1', 'ambersignal');
  assert.equal(vm.total.week, '—', 'impossible drop suppressed to a dash');
  assert.equal(vm.total.weekTitle, 'Recount correction in latest sync', 'honest explanation in title');
  assert.equal(vm.table[0].week, '—', 'per-row anomaly suppressed too');
});

test('release-detail §2: columns map flags all-null metric columns false', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub(numericResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'ambersignal');
  // saves has a value (372) on spotify + total → shown; playlists/shazams/purchases
  // are null everywhere → hidden.
  assert.equal(vm.columns.saves, true, 'saves column shown (has data)');
  assert.equal(vm.columns.playlists, false, 'playlists column hidden (all null)');
  assert.equal(vm.columns.shazams, false, 'shazams column hidden (all null)');
  assert.equal(vm.columns.purchases, false, 'purchases column hidden (all null)');
});

test('release-detail §2: a value-absent summary card is flagged isEmpty', async () => {
  const loadReleaseDetailVM = await loadAdapter();
  installApiStub(numericResponse());
  const vm = await loadReleaseDetailVM('artist-1', 'ambersignal');
  const playlistAdds = vm.summary.find((c) => c.label === 'Playlist adds');
  assert.equal(playlistAdds.isEmpty, true, 'null-value card flagged hideable');
  const total = vm.summary.find((c) => c.label === 'Total streams');
  assert.equal(total.isEmpty, false, 'real-value card not hideable');
});
