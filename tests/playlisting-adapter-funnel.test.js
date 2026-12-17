'use strict';

// 3.5 rewire — Playlisting adapter funnel test (D-02).
//
// Exercises screens/playlisting/adapter.js (loadPlaylistingVM) against a stubbed
// window.api.v2.playlisting.load, asserting that the adapter computes vm.funnel
// from raw submission status counts:
//   - Submitted = every submission row
//   - Responded = any non-pending response (accepted OR rejected = "resolved")
//   - Accepted  = status === 'accepted'
//   - Placed    = accepted (CONTRACT 2 — an accepted pitch IS a placement; the
//     read-model status vocabulary has no separate 'placed' status)
//   - cost cards are OMITTED (the read model carries no cost data)
//   - zero submissions → funnel === null so the view omits the section honestly
//
// The funnel is derived from the RAW status strings (before title-casing) so the
// counts match the read-model vocabulary exactly. The view-level rendering of
// vm.funnel is covered separately by tests/playlisting-fidelity.test.js.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

async function loadAdapter() {
  const mod = await import('file://' + path.join(ROOT, 'renderer', 'social', 'screens', 'music', 'pitching', 'adapter.js'));
  return mod.loadPlaylistingVM;
}

// Install a window.api stub that returns the given raw read-model payload.
function installApiStub(raw) {
  const captured = { calls: [] };
  globalThis.window = {
    api: {
      v2: {
        playlisting: {
          load: async (accountId) => { captured.calls.push(accountId); return raw; },
        },
      },
    },
  };
  return captured;
}

function teardown() {
  delete globalThis.window;
}

test('playlisting adapter (D-02): funnel computed from raw status counts', async () => {
  const loadPlaylistingVM = await loadAdapter();
  // 6 submissions: 2 accepted, 1 rejected, 3 pending.
  //   Submitted = 6, Responded = 3 (2 accepted + 1 rejected), Accepted = 2, Placed = 2.
  installApiStub({
    summary: [],
    submissions: [
      { id: '1', status: 'accepted', platformKey: 'spotify' },
      { id: '2', status: 'accepted', platformKey: 'spotify' },
      { id: '3', status: 'rejected', platformKey: 'applemusic' },
      { id: '4', status: 'pending', platformKey: 'spotify' },
      { id: '5', status: 'pending', platformKey: 'spotify' },
      { id: '6', status: null, platformKey: 'spotify' }, // treated as pending
    ],
    filters: { statuses: ['accepted', 'rejected', 'pending'], platforms: ['spotify', 'applemusic'] },
  });

  const vm = await loadPlaylistingVM('artist-1');
  teardown();

  assert.ok(vm && vm.funnel, 'funnel present');
  assert.equal(vm.funnel.submitted, 6, 'Submitted = total submissions');
  assert.equal(vm.funnel.responded, 3, 'Responded = accepted + rejected (non-pending)');
  assert.equal(vm.funnel.accepted, 2, 'Accepted = status accepted');
  assert.equal(vm.funnel.placed, 2, 'Placed = accepted (CONTRACT 2)');
  // No cost data in the read model → costs omitted honestly.
  assert.ok(!('costs' in vm.funnel), 'no fabricated cost cards');
});

test('playlisting adapter (D-02): zero submissions → funnel is null (honest omission)', async () => {
  const loadPlaylistingVM = await loadAdapter();
  installApiStub({
    summary: [],
    submissions: [],
    filters: { statuses: [], platforms: [] },
  });

  const vm = await loadPlaylistingVM('artist-1');
  teardown();

  assert.ok(vm, 'vm still returned (empty, not null)');
  assert.equal(vm.funnel, null, 'funnel null when no submissions so the view omits the section');
  assert.deepEqual(vm.submissions, [], 'submissions empty');
});

test('playlisting adapter (D-02): funnel never throws on a missing submissions array', async () => {
  const loadPlaylistingVM = await loadAdapter();
  installApiStub({ summary: [], filters: { statuses: [], platforms: [] } }); // no submissions key

  const vm = await loadPlaylistingVM('artist-1');
  teardown();

  assert.ok(vm, 'vm returned');
  assert.equal(vm.funnel, null, 'funnel null when submissions absent');
});

test('playlisting adapter: filters.tracks uses canonical keys as values and best display title as label', async () => {
  const loadPlaylistingVM = await loadAdapter();
  installApiStub({
    summary: [],
    submissions: [
      { id: '1', status: 'accepted', platformKey: 'groover', trackTitle: 'Neon Nights ' }, // trailing space → trimmed
      { id: '2', status: 'pending', platformKey: 'groover', trackTitle: 'Neon Nights' },   // dupe after trim → same canonical key
      { id: '3', status: 'pending', platformKey: 'groover', trackTitle: 'aurora' },        // lowercase sorts case-insensitively
      { id: '4', status: 'pending', platformKey: 'groover', trackTitle: '' },              // no track → no option
      { id: '5', status: 'pending', platformKey: 'groover' },                              // missing → no option
    ],
    filters: { statuses: ['accepted', 'pending'], platforms: ['groover'] },
  });

  const vm = await loadPlaylistingVM('artist-1');
  teardown();

  // `value` is the canonical key (lowercase, qualifier-stripped, collapsed) used
  // for filter matching. `label` is the best display title from the group.
  // 'Neon Nights' and 'Neon Nights ' both canonicalize to 'neon nights'; the most
  // common trimmed variant is 'Neon Nights' (appears twice).
  // 'aurora' canonicalizes to 'aurora'; label = 'aurora' (only variant).
  assert.deepEqual(
    vm.filters.tracks,
    [{ value: 'aurora', label: 'aurora' }, { value: 'neon nights', label: 'Neon Nights' }],
    'value is canonical key; label is best display title; empty/missing titles excluded',
  );
  // The mapped rows carry the TRIMMED display track title.
  assert.equal(vm.submissions[0].track, 'Neon Nights', 'row.track trimmed (display title)');
  // The mapped rows also carry the canonical key.
  assert.equal(vm.submissions[0].trackKey, 'neon nights', 'row.trackKey is the canonical key');
});
