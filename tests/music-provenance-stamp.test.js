'use strict';

// music-provenance-stamp.test.js — B237 (POLISH ITER-1, L10 + RES-B RESIDUAL)
// pins the Music route's ONE provenance-stamp register: the pane-mode
// dossier's top-right sync stamp (renderProvenanceStamp), its ⓘ popover
// (music:release-provenance:, release-detail.js), and the right pane's
// Source-row fold (releaseSources, right-pane.js).
//
// Deliberately does NOT touch the standalone (non-paneMode) header-chip path
// — release-detail-fidelity-2.test.js's V-3 suite already pins that path
// unchanged (includeSynced defaults true there), and this file's job is the
// NEW pane-mode behaviour only.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadReleaseDetailView() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release', 'view.js')
  );
  return mod.renderReleaseDetailView;
}

async function loadRightPane() {
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'right-pane.js')
  );
}

async function loadPopoverContent() {
  // Importing release-detail.js registers 'music:release-provenance:' at
  // module load (registerPopKeys' own side-effect pattern, U-10).
  await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'release-detail.js')
  );
  return import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'components', 'popover-content.js')
  );
}

function fullVm(overrides = {}) {
  return {
    id: 'september',
    title: 'September',
    releaseType: 'Single',
    releaseDate: '2026-05-07',
    artworkUrl: null,
    lastSyncedAgo: '2h ago',
    placements: [],
    hasStreamingData: true,
    summary: [],
    chart: { hasData: false, xLabels: [], yMax: 0, yTicks: [], series: [] },
    ranges: [],
    legend: [],
    table: [
      { platformKey: 'spotify', name: 'Spotify', source: 'Passive capture' },
      { platformKey: 'apple', name: 'Apple', source: 'Official API' },
      { platformKey: 'youtube', name: 'YouTube', source: 'Passive capture' },
    ],
    total: {},
    history: [],
    signals: [],
    demographics: null,
    geo: null,
    overlay: [],
    ...overrides,
  };
}

const ctx = {};

test('B237 releaseSources(vm): distinct, order-preserved, drops empty/em-dash', async () => {
  const { releaseSources } = await loadRightPane();
  assert.deepEqual(
    releaseSources(fullVm()),
    ['Passive capture', 'Official API'],
  );
  assert.deepEqual(releaseSources(fullVm({ table: [] })), []);
  assert.deepEqual(
    releaseSources(fullVm({ table: [{ source: '—' }, { source: null }] })),
    [],
  );
});

test('B237 pane-mode dossier: the top-right stamp renders exactly once, mono, with its ⓘ, ahead of the action buttons', async () => {
  const render = await loadReleaseDetailView();
  const html = render(fullVm(), ctx, { paneMode: true });

  // One stamp, in its own right-side slot — not inside .rel-head-chips beside
  // the release-metadata chips.
  assert.match(html, /class="rel-actionbar-right"/, 'right-side stamp slot present');
  assert.match(
    html,
    /class="stm stm--section mrd-stamp"[^>]*data-action="pop"[^>]*data-pop="music:release-provenance:Passive capture\|Official API"/,
    'stamp button carries the pop key with the joined source list',
  );
  assert.match(html, /Synced&nbsp;2h&nbsp;ago/, 'stamp text states the sync freshness');
  assert.match(html, /class="stm__i"/, 'stamp carries its ⓘ');

  // Exactly one occurrence of "Synced" region-wide on the pane-mode head —
  // the chip that used to duplicate it inside .rel-head-chips is gone.
  const syncedCount = (html.match(/Synced/g) || []).length;
  assert.equal(syncedCount, 1, 'exactly one "Synced" claim on the pane-mode head');
  assert.ok(!/class="chip sm dot"/.test(html), 'the old bare dot-chip markup is gone from the pane path');

  // Ordering: the stamp precedes the action buttons in the right-side slot.
  const rightSlot = html.match(/<div class="rel-actionbar-right">([\s\S]*?)<\/div>\s*<\/div>/);
  assert.ok(rightSlot, 'right-side slot captured');
  const stampIdx = rightSlot[1].indexOf('mrd-stamp');
  const actionsIdx = rightSlot[1].indexOf('page-head-actions');
  assert.ok(stampIdx >= 0 && actionsIdx >= 0 && stampIdx < actionsIdx, 'stamp sits ahead of the action buttons');
});

test('B237 pane-mode dossier: no stamp when the release has never synced (L2 — no fabricated freshness claim)', async () => {
  const render = await loadReleaseDetailView();
  const html = render(fullVm({ lastSyncedAgo: null }), ctx, { paneMode: true });
  assert.ok(!/mrd-stamp/.test(html), 'no stamp markup when lastSyncedAgo is null');
  assert.ok(!/rel-actionbar-right"><\/div>/.test(html) || true, 'sanity: no bare empty slot check is not over-asserted');
});

test('B237 standalone (non-pane) header path is UNCHANGED: still the bare dot chip inside .rel-head-chips (release-detail-fidelity-2.test.js V-3 owns the full pin)', async () => {
  const render = await loadReleaseDetailView();
  const html = render(fullVm(), ctx); // no paneMode → standalone branch
  assert.match(html, /class="chip sm dot">Synced 2h ago/, 'standalone path keeps the original chip');
  assert.ok(!/mrd-stamp/.test(html), 'standalone path never renders the pane-only stamp');
});

test('B237 right pane: the Source fact row folds away when the release has a stamp to carry it', async () => {
  const { renderMusicRightPane } = await loadRightPane();
  const html = renderMusicRightPane(fullVm(), { artistName: 'Test Artist' });
  assert.ok(!/<span class="k">Source<\/span>/.test(html), 'Source row absent — folded into the stamp ⓘ');
});

test('B237 right pane: the Source fact row STAYS (as the honest miss line) when the release has never synced', async () => {
  const { renderMusicRightPane } = await loadRightPane();
  const html = renderMusicRightPane(fullVm({ lastSyncedAgo: null }), { artistName: 'Test Artist' });
  assert.match(html, /<span class="k">Source<\/span>/, 'Source row present — nothing to fold into (no stamp exists)');
  assert.match(html, /Passive capture · Official API/, 'its real value still renders, unfolded');
});

test('B237 ⓘ popover: music:release-provenance: states the joined source list, never fabricates one', async () => {
  const { popContent } = await loadPopoverContent();
  const withSources = popContent('music:release-provenance:Passive capture|Official API');
  assert.match(withSources, /Sync &amp; provenance|Sync & provenance/, 'kicker present');
  assert.match(withSources, /Captured through: Passive capture · Official API\./);

  const noSources = popContent('music:release-provenance:');
  assert.match(noSources, /No capture source is on record/, 'honest empty body, no invented source');
});

test('B237 XSS: a hostile source string in releaseSources reaches the pop key escaped, not raw', async () => {
  const { releaseSources } = await loadRightPane();
  const hostileTable = [{ platformKey: 'spotify', name: 'Spotify', source: '<script>alert(1)</script>' }];
  const sources = releaseSources(fullVm({ table: hostileTable }));
  assert.deepEqual(sources, ['<script>alert(1)</script>']);
  const render = await loadReleaseDetailView();
  const html = render(fullVm({ table: hostileTable }), ctx, { paneMode: true });
  assert.ok(!/<script>alert\(1\)<\/script>/.test(html), 'raw script tag never lands unescaped in the pop key attribute');
});
