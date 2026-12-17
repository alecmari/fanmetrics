'use strict';

// opt-w2b1-u25-handlers.test.js — optimize-16 w2b1, unit u25 (2026-09-25).
// The Pitching / Playlists write side (DESIGN-1.6 §5.4):
//   · delete, move and hand status act on EVERY twin id of a deduped pitch (D5);
//   · a move asks first, is reversible from its notice, and this Mac records
//     the original artist ("moved from Delia Marsh on Sep 25");
//   · "Mark all seen" hides the outcomes at once and writes the acknowledgement
//     only when the 10-second Undo window closes; Undo writes nothing;
//   · "Remind me" adds a Journal task; the tabs, the curator focus and the
//     Playlists song switch are render-state only (plus local reads).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const R = (...p) => pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', ...p)).href;

const toasts = [];
globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);

function memoryStorage() {
  const m = new Map();
  return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), removeItem: (k) => m.delete(k) };
}

async function load() {
  const toast = await import(R('core', 'toast.js'));
  return { actions: (await import(R('screens', 'music', 'pitching', 'handlers.js'))).actions, toast };
}

function ctxBase(extra = {}) {
  let renders = 0;
  const ctx = {
    activeArtistId: 'kit', artistName: 'Delia Marsh', playlisting: { submissions: [] },
    _render: () => { renders += 1; }, _rerenderWithLoad: () => { renders += 1; },
    ...extra,
  };
  Object.defineProperty(ctx, 'renders', { get: () => renders });
  return ctx;
}

test('delete and move act on every twin id (the ids the row carries), behind a confirmation', async () => {
  const { pitchIdsOf } = await import(R('screens', 'music', 'pitching', 'handlers.js'));
  assert.deepEqual(pitchIdsOf({ dataset: { pitchId: '337', pitchIds: '39,336,337' } }), ['39', '336', '337']);
  assert.deepEqual(pitchIdsOf({ dataset: { pitchId: '12' } }), ['12'], 'older markup: one id');
  assert.deepEqual(pitchIdsOf({ dataset: { pitchIds: '5,5,6' } }), ['5', '6'], 'never the same id twice');
  // The write calls pass that whole list (the dialog is a DOM overlay, so the
  // wiring is pinned at the source).
  const src = require('node:fs').readFileSync(path.join(__dirname, '..', 'renderer', 'social', 'screens', 'music', 'pitching', 'handlers.js'), 'utf8');
  assert.match(src, /deletePitchRows\(\{\s*accountId: ctx\.activeArtistId,\s*pitchIds,\s*\}\)/);
  assert.match(src, /reassignPitchRows\(\{\s*fromAccountId,\s*toAccountId,\s*pitchIds,\s*\}\)/);
  assert.match(src, /reassignPitchRows\(\{ fromAccountId: toAccountId, toAccountId: fromAccountId, pitchIds \}\)/, 'Undo moves the same ids back');
  assert.match(src, /recordMove\(\{ ids: pitchIds, from: fromAccountId, fromName: fromArtistName/, 'the original artist is recorded');
  assert.match(src, /const confirmed = await confirmModal\(\{\s*title: `Move \$\{what\} to \$\{toArtistName\}\?`/, 'a move asks first');
});

test('hand status change is written to every twin, then the record reloads', async () => {
  const calls = [];
  globalThis.window = { api: { v2: { playlisting: { updateStatus: async (p) => { calls.push(p.pitchId); return { ok: true }; } } } } };
  try {
    const { actions } = await load();
    const ctx = ctxBase();
    await actions['pitch-status-update']({ value: 'accepted', dataset: { pitchId: '337', pitchIds: '39,336,337' } }, ctx, 'change');
    assert.deepEqual(calls, ['39', '336', '337']);
    assert.equal(ctx.playlisting, null, 'the pitch record is invalidated so it re-reads');
    assert.match(toasts.at(-1).text, /Status set to approved\./);
  } finally {
    delete globalThis.window;
  }
});

test('moves: the record keeps the original artist; forgetting it after an undo', async () => {
  globalThis.localStorage = memoryStorage();
  try {
    const mv = await import(R('screens', 'music', 'pitching', 'moves.js'));
    assert.equal(mv.recordMove({ ids: ['620', '621', '622'], from: 'kit', fromName: 'Delia Marsh', to: 'max', toName: 'Elias Thorne', at: '2026-09-25T15:00:00Z' }), true);
    assert.deepEqual(mv.movedInfo('max')['621'], { from: 'kit', fromName: 'Delia Marsh', at: '2026-09-25T15:00:00Z' });
    assert.deepEqual(mv.movedInfo('kit'), {}, 'only the receiving artist shows the note');
    mv.forgetMove(['620'], 'max');
    assert.deepEqual(mv.movedInfo('max'), {});
  } finally {
    delete globalThis.localStorage;
  }
  const mv = await import(R('screens', 'music', 'pitching', 'moves.js'));
  assert.deepEqual(mv.readMoves(), [], 'no storage → no record, never a throw');
  assert.equal(mv.recordMove({ ids: ['1'], from: 'a', to: 'b' }), false);
});

test('the Log prints "moved from … on …" on a moved pitch', async () => {
  globalThis.localStorage = memoryStorage();
  try {
    const mv = await import(R('screens', 'music', 'pitching', 'moves.js'));
    mv.recordMove({ ids: ['9'], from: 'kit', fromName: 'Delia Marsh', to: 'max', toName: 'Elias Thorne', at: '2026-09-25T15:00:00Z' });
    const { renderPlaylistingView } = await import(R('screens', 'music', 'pitching', 'view.js'));
    const html = renderPlaylistingView({ filters: { statuses: [], platforms: [] }, submissions: [
      { id: '9', twinIds: ['9'], curator: 'C', playlist: 'P', platformKey: 'groover', platformName: 'Groover', statusKey: 'accepted', track: 'Middle of Nowhere', trackKey: 'middle of nowhere', datePitched: '', source: 'extension' },
    ] }, { activeArtistId: 'max', artistName: 'Elias Thorne', playlistingViewMode: 'log' });
    assert.match(html, /moved from Delia Marsh on Sep 25/);
  } finally {
    delete globalThis.localStorage;
  }
});

test('Mark all seen: hidden at once, acknowledged only after the Undo window, in batches of 200', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const acks = [];
  globalThis.window = { api: { v2: { notifications: { ack: async (p) => { acks.push(p.ids.length); return { ok: true }; } } } } };
  try {
    const { actions } = await load();
    const events = Array.from({ length: 250 }, (_, i) => ({ id: `e${i}` }));
    const ctx = ctxBase({ pitchCallouts: events.slice(), musicPitchUi: { lane: 'all', page: 0, sel: 0 } });
    actions['pitching-mark-seen']({}, ctx, 'click');
    assert.equal(ctx.musicPitchUi.seenPending.length, 250, 'hidden at once');
    assert.equal(ctx.musicPitchUi.artistId, 'kit');
    assert.deepEqual(acks, [], 'nothing written inside the Undo window');
    assert.match(toasts.at(-1).text, /250 outcomes marked seen\./);
    t.mock.timers.tick(10000);
    for (let i = 0; i < 10; i += 1) await Promise.resolve();
    assert.deepEqual(acks, [200, 50]);
    assert.equal(ctx.pitchCallouts.length, 0);
    assert.equal(ctx.notificationsUnseen, 0, 'the bell counts the same events');
    assert.equal(ctx.musicPitchUi.seenPending, null);
  } finally {
    delete globalThis.window;
  }
});

test('Remind me adds a Journal task for this artist', async () => {
  const created = [];
  globalThis.window = { api: { v2: { journal: { create: async (id, data) => { created.push([id, data]); return { ok: true }; } } } } };
  try {
    const { actions } = await load();
    await actions['pitching-remind']({ dataset: { text: 'Follow up on “Pantomime” to “New Found Sound” (Daily Playlists, pitched Jul 10)' } }, ctxBase(), 'click');
    assert.deepEqual(created, [['kit', { body: 'Follow up on “Pantomime” to “New Found Sound” (Daily Playlists, pitched Jul 10)', kind: 'task', scopeType: 'artist' }]]);
    assert.match(toasts.at(-1).text, /Journal tasks/);
  } finally {
    delete globalThis.window;
  }
});

test('tabs, curator focus, fold toggles and the Pitch next prefill are render state only', async () => {
  const { actions } = await load();
  const ctx = ctxBase({ playlistingViewMode: 'rows', musicPitchUi: { lane: 'all', page: 0, sel: 0, artistId: 'max', open: { outcomes: true } } });
  actions['playlisting-set-view']({ dataset: { view: 'log' } }, ctx, 'click');
  assert.equal(ctx.playlistingViewMode, 'log');
  actions['playlisting-set-view']({ dataset: { view: 'bogus' } }, ctx, 'click');
  assert.equal(ctx.playlistingViewMode, 'followups');
  actions['pitching-ui']({ dataset: { key: 'await:d:Pitched 11 weeks ago' } }, ctx, 'click');
  assert.deepEqual(ctx.musicPitchUi.open, { 'await:d:Pitched 11 weeks ago': true }, 'another artist’s bag is not carried over');
  actions['pitchdesk-focus-curator']({ dataset: { curator: 'Monnison' } }, ctx, 'click');
  assert.equal(ctx.playlistingViewMode, 'curators');
  assert.equal(ctx.musicPitchUi.curatorQuery, 'Monnison');
  actions['pitching-log-prefill']({ dataset: { platformKey: 'dailyplaylists', playlist: 'Pop Underground 2026', curator: 'Velvet Arcade Music', track: 'Blue Fields' } }, ctx, 'click');
  assert.equal(ctx.playlistingLogPitchOpen, true);
  assert.deepEqual(ctx.playlistingLogPitchDraft, { platformKey: 'dailyplaylists', playlistName: 'Pop Underground 2026', curatorName: 'Velvet Arcade Music', trackTitleFree: 'Blue Fields' });
});

test('Playlists song switch reads that song’s release detail (a local read) and repaints', async () => {
  const reads = [];
  globalThis.window = { api: { v2: {
    discography: { releaseDetail: async (acc, rid) => { reads.push(rid); return { insights: { available: false }, releaseSources: { available: true, period: 'lifetime', topSources: [{ name: 'Setting Sail', sourceType: 'Song Station', streams: 32, category: 'ALGORITHMIC' }] } }; } },
    notifications: { list: async () => ({ events: [] }) },
  } } };
  try {
    const PA = await import(R('adapters', 'playlists-adapter.js'));
    PA._resetPlaylistSnapshotsCell();
    await PA.loadPlaylistSnapshots('max');
    const { actions } = await load();
    const ctx = ctxBase({ activeArtistId: 'max', playlisting: { submissions: [
      { id: 1, statusKey: 'accepted', track: 'Paper Lanterns', trackKey: 'paper lanterns', playlist: 'P', curator: 'C', platformKey: 'dailyplaylists', platformName: 'Daily Playlists' },
    ], releases: [{ id: 'r-ctm', title: 'Paper Lanterns', releaseDate: '2025-12-05', members: [] }] } });
    await actions['playlists-song']({ dataset: { song: 'paper lanterns' } }, ctx, 'click');
    assert.deepEqual(reads, ['r-ctm']);
    const vm = PA.buildPlaylistsVM(ctx.playlisting, PA.peekPlaylistSnapshots('max'));
    assert.equal(vm.chosen.status, 'ok');
    assert.deepEqual(vm.chosen.pandora.stations.map((s) => [s.name, s.spins, s.category]), [['Setting Sail', 32, 'algorithmic']]);
    assert.ok(ctx.renders >= 2, 'a loading paint, then the result');
  } finally {
    delete globalThis.window;
  }
});
