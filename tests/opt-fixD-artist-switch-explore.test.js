// 2026-09-24 optimize-16 fix D — Explore (Report / Compare / Ask / chips) and
// Content must never show the PREVIOUS artist after an artist switch.
//
// Live finding: after switching Elias Thorne -> Delia Marsh, Explore › Report
// still showed "Elias Thorne · last 90 days" with Elias's figures, because the
// composed document was keyed on the composition alone (picks · persona ·
// period) and the unchanged preset matched its own key. Every test below
// fails on the pre-fix code.
import test from 'node:test';
import assert from 'node:assert/strict';

const NAMES = { max: 'Elias Thorne', delia: 'Delia Marsh' };
const pending = [];
let deferCompose = false;

function installApi() {
  globalThis.window = globalThis.window || {};
  globalThis.window.api = {
    v2: {
      reportCompositions: {
        compose: (accountId) => {
          const doc = { ok: true, cover: { artistName: NAMES[accountId] }, sections: [] };
          if (!deferCompose) return Promise.resolve(doc);
          return new Promise((resolve) => pending.push(() => resolve(doc)));
        },
        list: async (accountId) => ({ compositions: [{ id: accountId + '-saved', name: NAMES[accountId] }] }),
      },
    },
  };
}
installApi();

const { ensureReportPayload } = await import('../renderer/social/screens/explore/report/actions.js');
const { ensureComparePayload } = await import('../renderer/social/screens/explore/compare/actions.js');
const { resetExploreForArtist } = await import('../renderer/social/screens/explore/handlers.js');

function baseState(artist) {
  return { activeArtistId: artist, selectedPersonaId: null, exploreRpt: null, exploreReport: null };
}

test('Report: the composed document follows the artist after a switch', async () => {
  deferCompose = false;
  const state = baseState('max');
  await ensureReportPayload(state);
  assert.equal(state.exploreReport.doc.cover.artistName, 'Elias Thorne');
  state.activeArtistId = 'delia';
  await ensureReportPayload(state);
  assert.equal(state.exploreReport.doc.cover.artistName, 'Delia Marsh',
    'same preset + persona + period must still re-compose for a different artist');
  assert.equal(state.exploreReport.accountId, 'delia');
});

test('Report: the previous artist\'s document is dropped synchronously, before any read lands', async () => {
  deferCompose = false;
  const state = baseState('max');
  await ensureReportPayload(state);
  state.activeArtistId = 'delia';
  const p = ensureReportPayload(state);
  // No await yet — the first paint after the switch must not see Elias's doc.
  assert.equal(state.exploreReport.doc, null);
  assert.equal(state.exploreReport.saved, null, 'saved list is per artist');
  assert.equal(state.exploreReport.recent, null, 'export ledger is per artist');
  await p;
});

test('Report: a late compose for the previous artist is discarded', async () => {
  deferCompose = true;
  pending.length = 0;
  const state = baseState('max');
  const maxFlight = ensureReportPayload(state);
  state.activeArtistId = 'delia';
  const deliaFlight = ensureReportPayload(state);
  // Resolve Delia first, then Elias's stale flight.
  pending[1](); await deliaFlight;
  pending[0](); await maxFlight;
  assert.equal(state.exploreReport.doc.cover.artistName, 'Delia Marsh');
  deferCompose = false;
});

test('Report view never paints a payload stamped for another artist', async () => {
  const src = await import('node:fs').then((fs) => fs.readFileSync(
    new URL('../renderer/social/screens/explore/report/view.js', import.meta.url), 'utf8'));
  assert.match(src, /p\.accountId !== \(ctx\.activeArtistId \|\| null\)\) return null/);
});

test('Compare: the payload is stamped and replaced on a switch', async () => {
  const state = { activeArtistId: 'max', exploreCmp: null, exploreCompare: null };
  await ensureComparePayload(state);
  assert.equal(state.exploreCompare.accountId, 'max');
  state.exploreCompare = { ...state.exploreCompare, ledger: { marker: 'max-ledger' } };
  state.activeArtistId = 'delia';
  const p = ensureComparePayload(state);
  assert.equal(state.exploreCompare.accountId, 'delia');
  assert.notDeepEqual(state.exploreCompare.ledger, { marker: 'max-ledger' });
  await p;
});

test('resetExploreForArtist: first load keeps boot seeds; a switch drops artist-scoped choices', () => {
  const state = {
    activeArtistId: 'max',
    exploreLoadedFor: null,
    exploreParams: { lift: { release: 'max-rel-1', win: '14' }, geo: { song: 'max-song' }, growth: { win: '30' } },
    exploreCmp: { mode: 'releases', subjects: { posts: [], releases: ['max-rel-1', 'max-rel-2'], hashtags: [] } },
    exploreAsk: { view: 'answer', family: 'lift', focus: { title: 'The Daydreamer' },
      sel: { kind: 'releases', ids: ['max-rel-1', 'max-rel-2'], labels: {} } },
    exploreRpt: { preset: 'monthly', picks: [], windowDays: 30, savedId: 'max-saved' },
    exploreReport: { accountId: 'max', doc: { cover: { artistName: 'Elias Thorne' } } },
    exploreReleases: [{ id: 'max-rel-1', title: 'The Daydreamer' }],
    exploreAudPersona: 'max-persona',
  };
  assert.equal(resetExploreForArtist(state), false, 'first load is not a switch');
  assert.equal(state.exploreParams.lift.release, 'max-rel-1');

  state.activeArtistId = 'delia';
  assert.equal(resetExploreForArtist(state), true);
  assert.equal(state.exploreParams.lift.release, null);
  assert.equal(state.exploreParams.lift.win, '14', 'the window is a reading choice and survives');
  assert.equal(state.exploreParams.geo.song, null);
  assert.equal(state.exploreParams.growth.win, '30');
  assert.deepEqual(state.exploreCmp.subjects.releases, []);
  assert.equal(state.exploreCmp.mode, 'releases');
  assert.equal(state.exploreAsk.focus, null);
  assert.deepEqual(state.exploreAsk.sel.ids, []);
  assert.equal(state.exploreAsk.family, 'lift');
  assert.equal(state.exploreReport, null);
  assert.equal(state.exploreRpt.savedId, null);
  assert.equal(state.exploreRpt.windowDays, 30, 'the report period survives');
  assert.deepEqual(state.exploreReleases, []);
  assert.equal(state.exploreAudPersona, 'all');
  assert.equal(resetExploreForArtist(state), false, 'idempotent for the same artist');
});

test('Content: a universe read for another artist is never painted and filters reset', async () => {
  const fs = await import('node:fs');
  const idx = fs.readFileSync(new URL('../renderer/social/screens/content/index.js', import.meta.url), 'utf8');
  assert.match(idx, /state\.contentUniverse\.accountId !== \(state\.activeArtistId \|\| null\)/);
  const h = fs.readFileSync(new URL('../renderer/social/screens/content/handlers.js', import.meta.url), 'utf8');
  assert.match(h, /prev\.accountId !== artist\) \{\s*state\.contentUniverse = null;/);
  assert.match(h, /persona: 'all', plats: \[\], accts: \[\]/);
});
