'use strict';

// Integration Phase C — Pandora per-track Source Breakdown (migration 022
// release_sources) surfaced on the Release-detail page.
//
// Two seams:
//   (A) VIEW — renderReleaseDetailView shapes a "Source breakdown" card from
//       vm.releaseSources: the Algorithmic/Editorial/Organic split as honest
//       0–100 bars + a named top-sources list. A non-Pandora release (or one
//       with releaseSources.available:false) renders NOTHING (honest omission).
//   (B) READ MODEL — loadReleaseSources / loadReleaseDetail read the latest
//       captured_at window, pick the LIFETIME period, and shape categories +
//       topSources. Honest empty when there are no rows.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const fs = require('fs');
const os = require('os');

// ── (A) VIEW RENDER ─────────────────────────────────────────────────────────
async function loadView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'view.js')
  );
  return mod.renderReleaseDetailView;
}

function baseVm(extra = {}) {
  return {
    id: 'rel-1', title: 'Paper Lanterns', meta: 'Single · 2025',
    summary: [], chart: { hasData: false, xLabels: [], series: [], yMax: 0, yTicks: [] },
    ranges: [], legend: [], table: [], total: null, history: [], signals: [], placements: [],
    insights: { available: false, playlists: [], playlistPeriod: null, playlistTotal: null, sources: [], engagement: null },
    ...extra,
  };
}

function fullReleaseSources() {
  return {
    available: true,
    period: 'lifetime',
    categories: [
      { category: 'ORGANIC', pct: 64.1, streams: 216 },
      { category: 'ALGORITHMIC', pct: 35.6, streams: 120 },
      { category: 'EDITORIAL', pct: 0.3, streams: 1 },
    ],
    // The first source name carries <, & and an apostrophe to prove escaping.
    topSources: [
      { name: `Songs that are <actually> good & Don's picks`, sourceType: 'User Playlist', streams: 17, category: 'ORGANIC' },
      { name: 'Setting Sail', sourceType: 'Song Station', streams: 32, category: 'ALGORITHMIC' },
    ],
  };
}

test('release-detail view: Pandora Source breakdown card renders categories + named sources (escaped)', async () => {
  const render = await loadView();
  const html = render(baseVm({ releaseSources: fullReleaseSources() }));

  assert.match(html, /Source breakdown/, 'card title present');
  // Category labels title-cased from the upper-case stored tokens.
  assert.match(html, /Algorithmic/, 'Algorithmic category rendered');
  assert.match(html, /Organic/, 'Organic category rendered');
  assert.match(html, /64\.1%/, 'honest category percentage rendered');
  // Named top source persisted, with its play count and source type.
  assert.match(html, /Setting Sail/, 'named top source rendered');
  assert.match(html, /Song Station/, 'source type rendered');
  assert.match(html, /plays/, 'play count unit rendered');
  // Escaping at the render edge — raw < and & must not survive unescaped.
  assert.ok(!html.includes('<actually>'), 'angle brackets in source name are escaped');
  assert.match(html, /&lt;actually&gt;/, 'source name HTML-escaped');
});

test('release-detail view: non-Pandora release renders NO Source breakdown card', async () => {
  const render = await loadView();
  const html = render(baseVm()); // releaseSources defaults to unavailable
  assert.ok(!html.includes('Source breakdown'), 'card omitted when releaseSources unavailable');
});

test('release-detail view: empty categories+sources renders nothing even if available flag set', async () => {
  const render = await loadView();
  const html = render(baseVm({ releaseSources: { available: true, period: 'lifetime', categories: [], topSources: [] } }));
  assert.ok(!html.includes('Source breakdown'), 'no card when both lists empty');
});

// ── (B) READ MODEL ──────────────────────────────────────────────────────────
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'rel-sources-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'), filename: require.resolve('electron'), loaded: true,
  exports: { app: { getPath: () => TEST_BASE } },
};
const { bootstrap, getDb, closeDatabase } = require('../electron/v2/db/index');
const { upsertAccount } = require('../electron/v2/write-models/accounts');
const { upsertRelease, upsertReleaseSource } = require('../electron/v2/write-models/releases');
const rm = require('../electron/v2/read-models/discography-read-model');

let _c = 0;
function freshDb() { closeDatabase(); _c++; return bootstrap(path.join(TEST_BASE, `t-${_c}.sqlite`)); }
process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

function seedPandoraRelease() {
  freshDb();
  upsertAccount({ id: 'acc-pd', name: 'Elias Thorne III' });
  const rel = upsertRelease({ accountId: 'acc-pd', title: 'Paper Lanterns', canonicalKey: 'pandora-track:TR:134260073', releaseType: 'Single' });
  const relId = rel.id;
  const capturedAt = '2026-06-15';
  const common = { accountId: 'acc-pd', releaseId: relId, platformKey: 'pandora', capturedAt, period: 'lifetime', source: 'extension', payload: {} };
  // 3 category rows + 2 named source rows, lifetime window.
  upsertReleaseSource({ ...common, kind: 'category', ref: 'cat:ORGANIC', name: 'ORGANIC', category: 'ORGANIC', pct: 64.1, streams: 216 });
  upsertReleaseSource({ ...common, kind: 'category', ref: 'cat:ALGORITHMIC', name: 'ALGORITHMIC', category: 'ALGORITHMIC', pct: 35.6, streams: 120 });
  upsertReleaseSource({ ...common, kind: 'category', ref: 'cat:EDITORIAL', name: 'EDITORIAL', category: 'EDITORIAL', pct: 0.3, streams: 1 });
  upsertReleaseSource({ ...common, kind: 'source', ref: 'src:PL:1|User Playlist|ORGANIC', name: 'Songs that are actually good', sourceType: 'User Playlist', category: 'ORGANIC', streams: 17, pandoraId: 'PL:1' });
  upsertReleaseSource({ ...common, kind: 'source', ref: 'src:TR:82156082|Song Station|ALGORITHMIC', name: 'Setting Sail', sourceType: 'Song Station', category: 'ALGORITHMIC', streams: 32, pandoraId: 'TR:82156082' });
  return relId;
}

test('read model: loadReleaseSources shapes categories (pct desc) + topSources (streams desc)', () => {
  const relId = seedPandoraRelease();
  const rs = rm.loadReleaseSources('acc-pd', relId);
  assert.equal(rs.available, true);
  assert.equal(rs.period, 'lifetime');
  assert.equal(rs.categories.length, 3);
  assert.deepEqual(rs.categories.map((c) => c.category), ['ORGANIC', 'ALGORITHMIC', 'EDITORIAL']); // pct desc
  assert.equal(rs.categories[0].pct, 64.1);
  assert.equal(rs.topSources.length, 2);
  assert.deepEqual(rs.topSources.map((s) => s.name), ['Setting Sail', 'Songs that are actually good']); // streams desc
  assert.equal(rs.topSources[0].streams, 32);
});

test('read model: loadReleaseDetail carries releaseSources for a Pandora release', () => {
  const relId = seedPandoraRelease();
  const vm = rm.loadReleaseDetail('acc-pd', relId);
  assert.ok(vm.releaseSources, 'releaseSources present on detail VM');
  assert.equal(vm.releaseSources.available, true);
  assert.equal(vm.releaseSources.categories.length, 3);
});

test('read model: a release with no source rows returns honest-empty releaseSources', () => {
  freshDb();
  upsertAccount({ id: 'acc-pd', name: 'Elias Thorne III' });
  const rel = upsertRelease({ accountId: 'acc-pd', title: 'No Sources', canonicalKey: 'title:no sources' });
  const rs = rm.loadReleaseSources('acc-pd', rel.id);
  assert.equal(rs.available, false);
  assert.deepEqual(rs.categories, []);
  assert.deepEqual(rs.topSources, []);
});

// ── (C) READ MODEL — loadReleaseSourceWindows (multi-window, additive) ─────
// Seeds THREE dated capture windows for the same release (2026-06-01,
// 2026-06-08, 2026-06-15) so the read model can be checked for correct
// newest-first ordering, per-window shaping, and honest single-window
// behavior when only one date exists.
function seedPandoraReleaseMultiWindow() {
  freshDb();
  upsertAccount({ id: 'acc-pd', name: 'Elias Thorne III' });
  const rel = upsertRelease({ accountId: 'acc-pd', title: 'Paper Lanterns', canonicalKey: 'pandora-track:TR:134260073', releaseType: 'Single' });
  const relId = rel.id;
  const dates = ['2026-06-01', '2026-06-08', '2026-06-15'];
  // Each window carries a distinct pct/streams mix so windows are
  // distinguishable and not accidentally deduped/collapsed.
  const mix = {
    '2026-06-01': [64.1, 216, 35.6, 120, 0.3, 1],
    '2026-06-08': [60.0, 240, 39.5, 158, 0.5, 2],
    '2026-06-15': [55.2, 300, 44.0, 239, 0.8, 4],
  };
  for (const capturedAt of dates) {
    const [orgPct, orgStreams, algPct, algStreams, editPct, editStreams] = mix[capturedAt];
    const common = { accountId: 'acc-pd', releaseId: relId, platformKey: 'pandora', capturedAt, period: 'lifetime', source: 'extension', payload: {} };
    upsertReleaseSource({ ...common, kind: 'category', ref: 'cat:ORGANIC', name: 'ORGANIC', category: 'ORGANIC', pct: orgPct, streams: orgStreams });
    upsertReleaseSource({ ...common, kind: 'category', ref: 'cat:ALGORITHMIC', name: 'ALGORITHMIC', category: 'ALGORITHMIC', pct: algPct, streams: algStreams });
    upsertReleaseSource({ ...common, kind: 'category', ref: 'cat:EDITORIAL', name: 'EDITORIAL', category: 'EDITORIAL', pct: editPct, streams: editStreams });
    upsertReleaseSource({ ...common, kind: 'source', ref: 'src:PL:1|User Playlist|ORGANIC', name: 'Songs that are actually good', sourceType: 'User Playlist', category: 'ORGANIC', streams: orgStreams, pandoraId: 'PL:1' });
    upsertReleaseSource({ ...common, kind: 'source', ref: 'src:TR:82156082|Song Station|ALGORITHMIC', name: 'Setting Sail', sourceType: 'Song Station', category: 'ALGORITHMIC', streams: algStreams, pandoraId: 'TR:82156082' });
  }
  return relId;
}

test('read model: loadReleaseSourceWindows returns all dated windows newest-first', () => {
  const relId = seedPandoraReleaseMultiWindow();
  const rsw = rm.loadReleaseSourceWindows('acc-pd', relId);
  assert.equal(rsw.available, true);
  assert.equal(rsw.windows.length, 3);
  // newest first
  assert.deepEqual(rsw.windows.map((w) => w.capturedAt), ['2026-06-15', '2026-06-08', '2026-06-01']);
  // Each window shaped with the same categories/topSources contract as
  // loadReleaseSources' single-window output.
  for (const w of rsw.windows) {
    assert.equal(w.period, 'lifetime');
    assert.equal(w.categories.length, 3);
    assert.equal(w.topSources.length, 2);
    assert.deepEqual(w.categories.map((c) => c.category), ['ORGANIC', 'ALGORITHMIC', 'EDITORIAL']); // pct desc
    // In this seed mix, organic streams > algorithmic streams in every window,
    // so the organic-sourced "Songs..." entry sorts before "Setting Sail".
    assert.deepEqual(w.topSources.map((s) => s.name), ['Songs that are actually good', 'Setting Sail']); // streams desc
  }
  // The newest window's numbers match the latest-seeded mix — no
  // cross-window arithmetic or fabricated deltas happened here.
  const newest = rsw.windows[0];
  assert.equal(newest.categories[0].pct, 55.2);
  assert.equal(newest.categories[0].streams, 300);
  const oldest = rsw.windows[2];
  assert.equal(oldest.categories[0].pct, 64.1);
  assert.equal(oldest.categories[0].streams, 216);
});

test('read model: loadReleaseSourceWindows single-capture release gets a one-entry array (no fabricated delta)', () => {
  const relId = seedPandoraRelease(); // single capture date, 2026-06-15
  const rsw = rm.loadReleaseSourceWindows('acc-pd', relId);
  assert.equal(rsw.available, true);
  assert.equal(rsw.windows.length, 1);
  assert.equal(rsw.windows[0].capturedAt, '2026-06-15');
  assert.equal(rsw.windows[0].categories.length, 3);
});

test('read model: loadReleaseSourceWindows on an empty release returns typed empty', () => {
  freshDb();
  upsertAccount({ id: 'acc-pd', name: 'Elias Thorne III' });
  const rel = upsertRelease({ accountId: 'acc-pd', title: 'No Sources', canonicalKey: 'title:no sources' });
  const rsw = rm.loadReleaseSourceWindows('acc-pd', rel.id);
  assert.equal(rsw.available, false);
  assert.deepEqual(rsw.windows, []);

  // Nonexistent account/release ids also return the typed empty shape.
  const rsw2 = rm.loadReleaseSourceWindows('nope', 'nope');
  assert.equal(rsw2.available, false);
  assert.deepEqual(rsw2.windows, []);
});

test('read model: loadReleaseSources (existing single-latest contract) is unchanged by multi-window data', () => {
  const relId = seedPandoraReleaseMultiWindow();
  const rs = rm.loadReleaseSources('acc-pd', relId);
  // Still exactly the shape it always was: available/period/categories/topSources,
  // scoped to only the LATEST captured_at (2026-06-15), with no `windows` field.
  assert.equal(rs.available, true);
  assert.equal(rs.period, 'lifetime');
  // 2026-09-27 optimize-16 W2 integration (u25 D): additive `capturedAt` and
  // `byPeriod` sit alongside; the single-latest fields below are unchanged.
  assert.deepEqual(Object.keys(rs).sort(), ['available', 'byPeriod', 'capturedAt', 'categories', 'period', 'topSources']);
  assert.equal(rs.capturedAt, '2026-06-15');
  assert.equal(rs.categories.length, 3);
  assert.equal(rs.categories[0].pct, 55.2); // newest window's ORGANIC pct
  assert.equal(rs.categories[0].streams, 300);
});
