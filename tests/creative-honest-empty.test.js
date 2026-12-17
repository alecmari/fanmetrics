'use strict';

// CREATIVE EDGE-CASE — category 4: honest empty / sparse states, end-to-end.
//
// Two layers:
//  (a) READ MODEL honesty (uncovered by the fidelity tests): a not-captured
//      metric is NULL (blank ≠ 0), and the capability matrix marks Amazon as
//      demographics-missing and Pandora as geo us-only/partial from a single
//      release's catalog platforms.
//  (b) VIEW honesty: the real views render sparse VMs WITHOUT throwing and show
//      the designed honest copy — no fabricated trend line, no fabricated bars,
//      no zeroed cells.
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'creative-honest-'));

require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertRelease, upsertReleaseMetricPoint } = require('../electron/v2/write-models/releases');
const { loadReleaseDetail } = require('../electron/v2/read-models/discography-read-model');

let _counter = 0;
function freshDb() {
  closeDatabase();
  _counter++;
  return bootstrap(path.join(TEST_BASE, `test-${_counter}.sqlite`));
}

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

async function loadDiscographyView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'catalog', 'view.js')
  );
  return mod.renderDiscographyView;
}
async function loadReleaseDetailView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'view.js')
  );
  return mod.renderReleaseDetailView;
}
async function loadPlaylistingView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'pitching', 'view.js')
  );
  return mod.renderPlaylistingView;
}

// ── (a) read-model honesty ───────────────────────────────────────────────────

test('read-model: a not-captured metric is NULL, never a fabricated 0 (blank ≠ 0)', () => {
  freshDb();
  upsertAccount({ id: 'acc-h1', name: 'Artist' });
  const rel = upsertRelease({ accountId: 'acc-h1', title: 'Aurora', isrc: 'USRC10000001' });
  // Streams captured, but saves/playlists/shazams/purchases were never read.
  upsertReleaseMetricPoint({ releaseId: rel.id, platformKey: 'spotify', capturedAt: '2026-06-08', streams: 1000, source: 'extension' });

  const vm = loadReleaseDetail('acc-h1', rel.id);
  const row = vm.table.find((r) => r.platformKey === 'spotify');
  assert.ok(row, 'spotify row present');
  assert.equal(row.total, 1000, 'streams are real');
  assert.equal(row.saves, null, 'uncaptured saves is NULL, not 0');
  assert.equal(row.playlists, null, 'uncaptured playlists is NULL, not 0');
  assert.equal(row.shazams, null, 'uncaptured shazams is NULL, not 0');
});

test('read-model: capability matrix flags Amazon demographics-missing from catalog', () => {
  freshDb();
  upsertAccount({ id: 'acc-h2', name: 'Artist' });
  const rel = upsertRelease({ accountId: 'acc-h2', title: 'Amz', isrc: 'USRC10000002' });
  upsertReleaseMetricPoint({ releaseId: rel.id, platformKey: 'amazon', capturedAt: '2026-06-08', streams: 27, source: 'extension' });

  const vm = loadReleaseDetail('acc-h2', rel.id);
  assert.ok(vm.availability.demographics.missing.includes('amazon'),
    'Amazon is marked demographics-missing (honest "not provided")');
});

test('read-model: capability matrix flags Pandora geo as us-only/partial', () => {
  freshDb();
  upsertAccount({ id: 'acc-h3', name: 'Artist' });
  const rel = upsertRelease({ accountId: 'acc-h3', title: 'Pan', isrc: 'USRC10000003' });
  upsertReleaseMetricPoint({ releaseId: rel.id, platformKey: 'pandora', capturedAt: '2026-06-08', streams: 734, source: 'extension' });

  const vm = loadReleaseDetail('acc-h3', rel.id);
  assert.ok(vm.availability.geoCountry.partial.includes('pandora'),
    'Pandora is flagged partial (US-only) for country geo');
});

test('read-model: a release with no metric points returns an honest empty body', () => {
  freshDb();
  upsertAccount({ id: 'acc-h4', name: 'Artist' });
  const rel = upsertRelease({ accountId: 'acc-h4', title: 'Empty', isrc: 'USRC10000004' });

  const vm = loadReleaseDetail('acc-h4', rel.id);
  assert.equal(vm.id, rel.id, 'release metadata still returned');
  assert.deepEqual(vm.table, [], 'no fabricated table rows');
  assert.deepEqual(vm.signals, [], 'no fabricated signals');
  assert.deepEqual(vm.chart.series, [], 'no fabricated chart series');
});

// ── (b) view honesty (renders sparse VMs without throwing) ────────────────────

test('view: single-snapshot chart (hasData:false) shows "second snapshot", no SVG', async () => {
  const render = await loadReleaseDetailView();
  const vm = {
    id: 'r', title: 'Sparse', meta: 'Single · 2026',
    summary: [{ label: 'Total streams', value: '1,000', delta: null, spark: [] }],
    chart: { hasData: false },
    table: [], total: null, history: [],
    signals: [], demographics: null, geo: null,
  };
  let html;
  assert.doesNotThrow(() => { html = render(vm, {}); }, 'sparse VM renders without throwing');
  // 2026-09-24 optimize-16 U2b: legacy card/card-title/dtable shells retired for the 1.5 flat section grammar (.rdx-*).
  // The combined no-series state is the compact absence band now, not the 180px chart tile.
  assert.match(html, /class="rel-absence-band rel-combined-empty"/, 'honest compact empty state');
  assert.match(html, /second snapshot/, 'copy mentions a second snapshot');
  assert.ok(!/class="trend-svg"/.test(html), 'no fabricated trend line drawn');
});

test('view: null demographics + null geo + absent discovery → honest copy, no throw', async () => {
  // The artist-level audience sections moved to the DISCOGRAPHY overview —
  // the honest-empty coverage moved with them.
  const render = await loadDiscographyView();
  const vm = {
    releases: [], summary: [],
    demographics: null, geo: null,
    // no discovery key
  };
  let html;
  assert.doesNotThrow(() => { html = render(vm, {}); }, 'fully-empty audience VM renders');
  // The discography view gates the WHOLE audience zone when discovery,
  // demographics, and geo are all absent — honest: no stack of "no data yet"
  // cards under an empty catalog, and nothing fabricated.
  assert.ok(!/demo-section/.test(html), 'no demographics card when all audience data absent');
  assert.ok(!/discovery-section/.test(html), 'no discovery card when all audience data absent');
  assert.ok(!/class="geo-svg"/.test(html), 'no map fabricated');
  // Per-section honest empties (one section present, others absent) are covered
  // by the two tests below.
});

// S7-A3: the discography geo "No country data yet" and discovery
// "not-available platform honest note" tests are RETIRED — those sections no
// longer render on this screen at all (see the retirement note in the test
// above and screens/music/catalog/view.js's own comment). The SAME honesty
// rules (a geo section with zero countries shows honest copy rather than an
// empty map; a platform that can't report a dimension names itself rather
// than showing a fabricated 0%) are re-proven fresh on the real Audience
// surface: tests/audience-screen.test.js covers "No country data yet." for
// the pooled geo section and the exclusion-note rendering for platforms the
// D5 capability map marks not-provided-by-platform — the live equivalent,
// not a gap.

test('view: playlisting states an empty record as unread, never a zero; the retired funnel never renders', async () => {
  // 2026-09-25 optimize-16 w2b1 (u25): the funnel is retired with the Pitch Desk (DESIGN-1.6
  // §5.4). An empty record says it is unread; one pending pitch shows no
  // approval rate at all (nothing decided), never 0% and never a cost.
  const render = await loadPlaylistingView();
  const base = { filters: { statuses: [], platforms: [] }, submissions: [] };
  let html = render(base, {});
  assert.ok(!/class="fstep/.test(html), 'no funnel');
  // 1.9 Plan D Task 11 (S16): the empty line names no figure, so an unread
  // record never reads as a count of zero.
  assert.match(html, /<p class="kit-empty__line">No pitches logged yet\.<\/p>/, 'honest no-pitches state');
  assert.ok(!/\b0 pitches\b/.test(html), 'never a zero count');
  html = render({ ...base, submissions: [{ id: 's1', curator: 'C', playlist: 'P', playlistUrl: '', platformKey: 'submithub', platformName: 'SubmitHub', statusKey: 'pending', statusLabel: 'Pending', datePitched: '2026-01-01', feedback: '', track: 'X', trackKey: 'x' }] }, {});
  assert.match(html, /No pitch has been decided yet, so there is no approval rate\./);
  assert.ok(!/0(\.0)?% of decided/.test(html), 'never a 0% rate');
  assert.ok(!/Cost per placement/.test(html), 'no fabricated cost-per-placement');
});
