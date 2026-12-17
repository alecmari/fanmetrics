'use strict';

// 3.5 rewire — Discography interactions test (per-screen adapter + handlers).
//
// Exercises screens/discography/adapter.js (loadDiscographyVM) against stubbed
// IPC and screens/discography/handlers.js (the sort action + route loader),
// asserting:
//   1. the adapter composes the discography VM (summary[], sourceMix[],
//      releases[]) from the existing read path, preserving releaseId on the
//      Top/Fastest summary cards (Q23 drill-in target).
//   2. discography reads are ARTIST-LEVEL — the loader passes ONLY the accountId
//      and NEVER threads a personaId (REWIRE-ARCHITECTURE rule 6).
//   3. the sort handler gates on eventType==='change', validates the key,
//      mutates state.discographySort, and triggers the shared reload-render.
//   4. the route loader populates state.discography (and nulls it with no
//      active artist).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

async function loadAdapter() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'catalog', 'adapter.js')
  );
  return mod;
}

async function loadHandlers() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'catalog', 'handlers.js')
  );
  return mod;
}

function installApiStub() {
  const captured = { discographyArgs: [] };
  globalThis.window = {
    api: {
      v2: {
        discography: {
          load: async (accountId, ...rest) => {
            captured.discographyArgs.push({ accountId, rest });
            return {
              summary: [
                { label: 'Catalog streams', value: 275927, delta: 5594, deltaPct: 2.1, spark: [255, 259, 262, 266, 270, 276] },
                { label: 'Releases', value: 6, spark: [] },
                { label: 'Top release', value: 106698, title: 'EP', spark: [], releaseId: 'ep' },
                { label: 'Fastest this week', value: 1271, title: 'September', spark: [], releaseId: 'september' },
              ],
              sourceMix: [
                { platformKey: 'spotify', total: 200000 },
                { platformKey: 'apple', total: 50000 },
                { platformKey: 'amazon', total: 25927 },
              ],
              releases: [
                { id: 'ep', title: 'EP', releaseType: 'EP', releaseDate: '2025-09-01', total: 106698, weekDelta: 1.3, sources: ['spotify', 'apple'], spark: [100, 102, 104, 106] },
                { id: 'september', title: 'September', releaseType: 'Single', releaseDate: '2026-05-01', total: 1955, weekDelta: 65, fastest: true, sources: ['spotify'], spark: [1, 2, 3, 4] },
              ],
            };
          },
        },
      },
    },
  };
  return captured;
}

test('discography adapter composes the VM (summary/sourceMix/releases)', async () => {
  const { loadDiscographyVM } = await loadAdapter();
  installApiStub();
  const vm = await loadDiscographyVM('artist-1');

  assert.ok(vm, 'returns a VM');
  assert.equal(vm.summary.length, 4, 'four summary cards');
  assert.deepEqual(
    vm.summary.map((c) => c.label),
    ['Catalog streams', 'Releases', 'Top release', 'Fastest this week'],
  );
  assert.equal(vm.releases.length, 2, 'two releases');
  // sourceMix pct sums to exactly 100 (largest-remainder rounding in the adapter).
  const pctSum = vm.sourceMix.reduce((s, m) => s + m.pct, 0);
  assert.equal(pctSum, 100, 'source-mix percentages sum to 100');
});

test('discography adapter Q23: Top/Fastest summary cards keep their releaseId', async () => {
  const { loadDiscographyVM } = await loadAdapter();
  installApiStub();
  const vm = await loadDiscographyVM('artist-1');
  const top = vm.summary.find((c) => c.label === 'Top release');
  const fast = vm.summary.find((c) => c.label === 'Fastest this week');
  assert.equal(top.releaseId, 'ep', 'Top release card carries its releaseId (drill-in target)');
  assert.equal(fast.releaseId, 'september', 'Fastest card carries its releaseId (drill-in target)');
  // The numeric cards carry no releaseId, so the view renders them static.
  assert.equal(vm.summary.find((c) => c.label === 'Catalog streams').releaseId, null);
});

test('discography adapter is ARTIST-LEVEL: never threads a personaId', async () => {
  const { loadDiscographyVM } = await loadAdapter();
  const captured = installApiStub();
  await loadDiscographyVM('artist-1');
  const call = captured.discographyArgs[captured.discographyArgs.length - 1];
  assert.equal(call.accountId, 'artist-1', 'load called with the account id');
  assert.deepEqual(call.rest, [], 'no persona/extra args leaked to the discography read');
});

test('discography adapter: returns null with no accountId', async () => {
  const { loadDiscographyVM } = await loadAdapter();
  installApiStub();
  assert.equal(await loadDiscographyVM(null), null);
});

test('discography handler: sort gates on change, validates key, mutates + rerenders', async () => {
  const { actions } = await loadHandlers();
  let rerendered = 0;
  const ctx = { discographySort: 'streams', _rerenderWithLoad: () => { rerendered += 1; } };

  // Ignores non-change events (no input/click churn).
  actions['discography-set-sort']({ value: 'az' }, ctx, 'input');
  assert.equal(ctx.discographySort, 'streams', 'input event is ignored');
  assert.equal(rerendered, 0, 'no rerender on input');

  // A valid change mutates state + rerenders.
  actions['discography-set-sort']({ value: 'az' }, ctx, 'change');
  assert.equal(ctx.discographySort, 'az', 'sort key updated');
  assert.equal(rerendered, 1, 'rerendered once on change');

  // An unknown key is rejected.
  actions['discography-set-sort']({ value: 'bogus' }, ctx, 'change');
  assert.equal(ctx.discographySort, 'az', 'unknown sort key rejected');
  assert.equal(rerendered, 1, 'no rerender for an invalid key');

  // A no-op change (same key) does not rerender.
  actions['discography-set-sort']({ value: 'az' }, ctx, 'change');
  assert.equal(rerendered, 1, 'no rerender when the sort is unchanged');
});

test('discography loader: populates state.discography (artist-level), nulls with no artist', async () => {
  const { load } = await loadHandlers();
  installApiStub();

  const withArtist = { activeArtistId: 'artist-1', discography: undefined };
  await load(withArtist);
  assert.ok(withArtist.discography, 'discography VM populated for an active artist');
  assert.equal(withArtist.discography.releases.length, 2);

  const noArtist = { activeArtistId: null, discography: { stale: true } };
  await load(noArtist);
  assert.equal(noArtist.discography, null, 'discography nulled when there is no active artist');
});

test('discography adapter W-5: fastest flag passes through mapRelease (true and false)', async () => {
  // The adapter must pass fastest:!!r.fastest through mapRelease so the view can
  // render the "↑ fastest" badge. Condition (c) of the W-5 fix spec.
  const { loadDiscographyVM } = await loadAdapter();
  installApiStub(); // stub returns fastest:true on 'september', none on 'ep'
  const vm = await loadDiscographyVM('artist-1');

  const fastest = vm.releases.find((r) => r.id === 'september');
  const notFastest = vm.releases.find((r) => r.id === 'ep');
  assert.equal(fastest.fastest, true, 'fastest=true passes through the adapter (boolean, not truthy raw)');
  assert.equal(notFastest.fastest, false, 'fastest=false (missing on raw) becomes false after !!r.fastest');
});

// S7-A3: the 'geo-search' handler (the retired account-scoped Discovery/
// Demographics/Geo UI-selector's search box) is retired along with the
// Discovery/Demographics/Geo sections it filtered — see
// docs/v5-redesign/S7-AUDIENCE-DECISIONS.md D3 and screens/music/catalog/
// view.js's own retirement note. No repoint target exists (that data now
// lives on the real Audience surface, which has no equivalent free-text geo
// search — screens/audience/**'s own country/city drill is a click-to-expand
// row, not a search box).
