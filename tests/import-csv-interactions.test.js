'use strict';

// 3.5 rewire — Import-CSV overlay interactions test.
//
// Exercises overlays/import-csv.js `actions` against stubbed
// window.api.csvImport.* (pickAndPreview / previewPath / commit) + a fake shared
// state, asserting the MULTI-FILE staging behavior (D4):
//   - import-pick APPENDS a previewed file to the staging list (auto-detected)
//   - import-select-service updates the next-pick service hint
//   - import-preview-file (re)previews a staged file by PATH (no dialog)
//   - import-commit-file commits one file by its preview token; per-file status
//     flips to 'committed'
//   - import-commit-all commits every committable file, sequentially, leaving
//     already-imported / committed / errored files untouched
//   - import-remove-file drops a staged file
//   - import-close plays an exit choreography (A3, Phase 5): marks .closing
//     immediately (modal stays mounted + re-renders so .is-closing reaches
//     the DOM), then actually flips open:false after the exit-animation
//     delay; a second click while already closing is a no-op
//   - event-type gating: non-click is a no-op

const test = require('node:test');
// ── toast spy ────────────────────────────────────────────────────────────────
// The legacy `ctx.notice = { kind, text }` write channel migrated to direct
// core/toast.js showToast() calls; tests observe notifications through the
// __SA_TOAST_SPY__ test seam (see renderer/social/core/toast.js) instead of
// reading ctx.notice.
const _toasts = [];
globalThis.__SA_TOAST_SPY__ = (t) => { _toasts.push(t); };
require('node:test').beforeEach(() => { _toasts.length = 0; });
const lastToast = () => (_toasts.length ? _toasts[_toasts.length - 1] : null);

const assert = require('node:assert/strict');
const path = require('path');

async function loadActions() {
  const mod = await import(
    'file://' + path.resolve(__dirname, '..', 'renderer', 'social', 'overlays', 'import-csv.js')
  );
  return mod.actions;
}

// Stub window.api.csvImport. The renderer adapter (import-adapter.js) normalizes
// the RAW backend shape: { ok, detected:{service,format}, preview:{…}, token }.
function installApiStub() {
  const captured = { picks: [], previewPaths: [], commits: [] };
  let pickResult = {
    ok: true,
    detected: { service: 'spotify', format: 'audience-timeline' },
    preview: { newReleases: 0, newPoints: 0, newSnapshots: 812, noops: 0, errors: [], alreadyImported: false, totalRows: 812 },
    token: 'tok-aud',
  };
  globalThis.window = {
    api: {
      csvImport: {
        pickAndPreview: async (accountId, opts) => { captured.picks.push({ accountId, opts: opts || null }); return pickResult; },
        previewPath: async (accountId, filePath, opts) => {
          captured.previewPaths.push({ accountId, filePath, opts: opts || null });
          return { ok: true, detected: { service: 'spotify', format: 'songs' }, preview: { newReleases: 2, newPoints: 0, newSnapshots: 0, noops: 0, errors: [], alreadyImported: false, totalRows: 2 }, token: 'tok-songs' };
        },
        commit: async (accountId, token, opts) => { captured.commits.push({ accountId, token, opts: opts || null }); return { ok: true, imported: 100, skipped: 1, errors: [] }; },
      },
    },
  };
  captured.setPickResult = (r) => { pickResult = r; };
  return captured;
}

function baseState() {
  let reloaded = 0;
  const state = {
    activeArtistId: 'artist-1',
    route: 'discography',
    importState: { open: true, service: 'spotify', files: [] },
    _rerenderWithLoad: () => { reloaded += 1; },
  };
  Object.defineProperty(state, '_reloaded', { get: () => reloaded });
  return state;
}

test('import-pick: appends a previewed, auto-detected file to the staging list', async () => {
  const actions = await loadActions();
  installApiStub();
  const state = baseState();
  await actions['import-pick']({ dataset: {} }, state, 'click');

  assert.equal(state.importState.files.length, 1, 'one file staged');
  const f = state.importState.files[0];
  assert.equal(f.status, 'detected', 'enters as detected (preview already attached)');
  assert.equal(f.preview.token, 'tok-aud', 'preview token carried');
  assert.equal(f.detected.serviceLabel, 'Spotify', 'service auto-detected + labeled');
  assert.equal(f.detected.formatLabel, 'Audience timeline · daily', 'format auto-detected + labeled');
  assert.equal(state.importState.busy, false, 'no longer busy');

  // Picking again APPENDS (multi-file staging).
  await actions['import-pick']({ dataset: {} }, state, 'click');
  assert.equal(state.importState.files.length, 2, 'second pick appends, not replaces');
});

test('import-pick: requires an active artist', async () => {
  const actions = await loadActions();
  installApiStub();
  const state = baseState();
  state.activeArtistId = null;
  await actions['import-pick']({ dataset: {} }, state, 'click');
  assert.equal(state.importState.files.length, 0, 'no file staged without an artist');
  assert.ok(lastToast() && lastToast().kind === 'error', 'surfaces a select-an-artist notice');
});

test('import-pick: a canceled dialog leaves the list unchanged', async () => {
  const actions = await loadActions();
  const captured = installApiStub();
  captured.setPickResult({ ok: false, canceled: true });
  const state = baseState();
  await actions['import-pick']({ dataset: {} }, state, 'click');
  assert.equal(state.importState.files.length, 0, 'cancel adds nothing');
  assert.equal(state.importState.busy, false, 'busy cleared after cancel');
});

test('import-select-service: updates the next-pick service hint, forwarded to pick', async () => {
  const actions = await loadActions();
  const captured = installApiStub();
  const state = baseState();
  actions['import-select-service']({ dataset: { service: 'apple' } }, state, 'click');
  assert.equal(state.importState.service, 'apple', 'service hint updated');
  await actions['import-pick']({ dataset: {} }, state, 'click');
  assert.equal(captured.picks[0].opts.service, 'apple', 'service hint forwarded to pickAndPreview');
});

test('import-preview-file: re-previews a staged file by PATH (no dialog)', async () => {
  const actions = await loadActions();
  const captured = installApiStub();
  const state = baseState();
  state.importState.files = [{ name: 'songs.csv', path: '/tmp/songs.csv', service: 'spotify', detected: {}, preview: null, status: 'error', error: 'boom' }];
  await actions['import-preview-file']({ dataset: { index: '0' } }, state, 'click');

  assert.equal(captured.previewPaths.length, 1, 'previewPath called (not the dialog)');
  assert.equal(captured.previewPaths[0].filePath, '/tmp/songs.csv', 'previewed by the staged path');
  assert.equal(captured.picks.length, 0, 'no dialog opened');
  const f = state.importState.files[0];
  assert.equal(f.status, 'previewed', 'status flips to previewed');
  assert.equal(f.preview.token, 'tok-songs', 'new preview token attached');
  assert.equal(f.error, null, 'prior error cleared');
});

test('import-commit-file: commits one file by token; status → committed', async () => {
  const actions = await loadActions();
  const captured = installApiStub();
  const state = baseState();
  state.importState.files = [
    { name: 'a.csv', path: '/a.csv', service: 'spotify', detected: { serviceLabel: 'Spotify', formatLabel: 'x' }, preview: { ok: true, token: 'tok-a', counts: {} }, status: 'previewed', error: null },
  ];
  await actions['import-commit-file']({ dataset: { index: '0' } }, state, 'click');

  assert.deepEqual(captured.commits.map((c) => c.token), ['tok-a'], 'committed by the file token');
  const f = state.importState.files[0];
  assert.equal(f.status, 'committed', 'status flips to committed');
  assert.equal(f.result.imported, 100, 'imported count recorded');
  assert.equal(f.result.skipped, 1, 'skipped count recorded');
});

// IMP-22: a rolled-back commit (a transaction failure inside commitImport)
// comes back as { ok:false, imported, ..., errors:[...] } with NO singular
// `.error` string — the adapter's commitImport() passes that shape straight
// through unless raw.error is set. Checking `result.error` alone let the
// overlay fall into the "committed" branch and render a green tick with the
// stale pre-rollback counts. It must render as an error instead.
test('IMP-22: a rolled-back commit (ok:false, no .error, only .errors[]) renders as an error, not a fabricated success', async () => {
  const actions = await loadActions();
  installApiStub();
  globalThis.window.api.csvImport.commit = async () => (
    { ok: false, imported: 3, updated: 0, skipped: 0, tombstoneSkipped: 0, errors: ['Transaction failed: disk I/O error'] }
  );
  const state = baseState();
  state.importState.files = [
    { name: 'a.csv', path: '/a.csv', service: 'spotify', detected: { serviceLabel: 'Spotify', formatLabel: 'x' }, preview: { ok: true, token: 'tok-a', counts: {} }, status: 'previewed', error: null },
  ];
  await actions['import-commit-file']({ dataset: { index: '0' } }, state, 'click');

  const f = state.importState.files[0];
  assert.equal(f.status, 'error', 'a rolled-back transaction must never render as committed');
  assert.equal(f.error, 'Transaction failed: disk I/O error', 'the .errors[] message surfaces even with no singular .error');
});

test('IMP-22: a rolled-back commit with NO errors[] message still renders as an error (never falls through to committed)', async () => {
  const actions = await loadActions();
  installApiStub();
  globalThis.window.api.csvImport.commit = async () => ({ ok: false, imported: 0, skipped: 0, errors: [] });
  const state = baseState();
  state.importState.files = [
    { name: 'a.csv', path: '/a.csv', service: 'spotify', detected: {}, preview: { ok: true, token: 'tok-a', counts: {} }, status: 'previewed', error: null },
  ];
  await actions['import-commit-file']({ dataset: { index: '0' } }, state, 'click');

  const f = state.importState.files[0];
  assert.equal(f.status, 'error', 'ok:false must always render as error, even with an empty errors[]');
  assert.ok(f.error, 'a fallback message is shown rather than a blank error');
});

test('import-commit-all: commits every committable file, skips already-imported/committed/errored', async () => {
  const actions = await loadActions();
  const captured = installApiStub();
  const state = baseState();
  state.importState.files = [
    { name: 'go1.csv', path: '/1', service: 'spotify', detected: {}, preview: { ok: true, token: 'tok-1', counts: {} }, status: 'previewed' },
    { name: 'already.csv', path: '/2', service: 'spotify', detected: { alreadyImported: true }, preview: { ok: true, token: null, counts: {} }, status: 'detected' },
    { name: 'go2.csv', path: '/3', service: 'spotify', detected: {}, preview: { ok: true, token: 'tok-2', counts: {} }, status: 'detected' },
    { name: 'done.csv', path: '/4', service: 'spotify', detected: {}, preview: { ok: true, token: 'tok-x', counts: {} }, status: 'committed', result: { imported: 9, skipped: 0 } },
    { name: 'bad.csv', path: '/5', service: 'spotify', detected: {}, preview: null, status: 'error', error: 'nope' },
  ];
  await actions['import-commit-all']({ dataset: {} }, state, 'click');

  // Only the two committable files (tok-1, tok-2) were committed.
  assert.deepEqual(captured.commits.map((c) => c.token).sort(), ['tok-1', 'tok-2'], 'only committable tokens committed');
  assert.equal(state.importState.files[0].status, 'committed', 'go1 committed');
  assert.equal(state.importState.files[1].status, 'detected', 'already-imported untouched');
  assert.equal(state.importState.files[2].status, 'committed', 'go2 committed');
  assert.equal(state.importState.files[3].status, 'committed', 'already-committed untouched');
  assert.equal(state.importState.files[4].status, 'error', 'errored file untouched');
});

test('import-remove-file: drops a staged file', async () => {
  const actions = await loadActions();
  installApiStub();
  const state = baseState();
  state.importState.files = [
    { name: 'keep.csv', path: '/k', detected: {}, preview: null, status: 'detected' },
    { name: 'drop.csv', path: '/d', detected: {}, preview: null, status: 'detected' },
  ];
  actions['import-remove-file']({ dataset: { index: '1' } }, state, 'click');
  assert.equal(state.importState.files.length, 1, 'one file removed');
  assert.equal(state.importState.files[0].name, 'keep.csv', 'the right file remains');
});

// A3 (Phase 5, LANE A): import-close now plays an exit choreography (mirrors
// core/toast.js's confirmModal() close()) — it marks .closing (open stays
// true so the modal keeps rendering with the exit animation) and re-renders
// immediately, THEN flips open:false on a short delay. Assert both phases.
test('import-close: marks closing (modal still open) on the immediate call, then actually closes after the exit delay', async () => {
  const actions = await loadActions();
  installApiStub();
  const state = baseState();
  state.importState.files = [{ name: 'committed.csv', path: '/c', detected: {}, preview: null, status: 'committed', result: { imported: 1, skipped: 0 } }];
  await actions['import-close']({ dataset: {} }, state, 'click');

  // Immediate phase: still open, but marked closing so the view renders
  // .is-closing and the CSS exit animation has a real node to play against.
  assert.equal(state.importState.open, true, 'modal stays mounted through the exit animation');
  assert.equal(state.importState.closing, true, 'marked closing so renderImportModal adds .is-closing');
  assert.ok(state._reloaded >= 1, 're-rendered immediately so the .is-closing class reaches the DOM');

  const reloadedAfterMark = state._reloaded;

  // Wait past the exit-choreography delay (CLOSE_ANIM_MS in import-csv.js).
  // 280 not 220: the playfulness pass moved the modal exit onto §4.2's
  // `overlay.close` row and raised CLOSE_ANIM_MS 150 → 200 so the Lively
  // profile's 180ms exit is not clipped. This wait keeps the same intent —
  // comfortably past the delay — with real margin rather than 20ms of it.
  await new Promise((resolve) => setTimeout(resolve, 280));

  assert.equal(state.importState.open, false, 'modal actually closed after the exit animation');
  assert.equal(state.importState.closing, false, 'closing flag cleared on the final close');
  assert.ok(state._reloaded > reloadedAfterMark, 're-rendered again after the delay to remove the modal');
});

test('import-close: a second click while already closing is a no-op (no double re-render, no re-entrant timers)', async () => {
  const actions = await loadActions();
  installApiStub();
  const state = baseState();
  state.importState.files = [];
  await actions['import-close']({ dataset: {} }, state, 'click');
  const reloadedAfterFirst = state._reloaded;
  await actions['import-close']({ dataset: {} }, state, 'click');
  assert.equal(state._reloaded, reloadedAfterFirst, 'closing already-closing modal does not re-render again');

  await new Promise((resolve) => setTimeout(resolve, 220));
  assert.equal(state.importState.open, false, 'modal still closes cleanly after the no-op second click');
});

test('import handlers: event-type gating — non-click is a no-op', async () => {
  const actions = await loadActions();
  const captured = installApiStub();
  const state = baseState();
  await actions['import-pick']({ dataset: {} }, state, 'input');
  assert.equal(captured.picks.length, 0, 'pick ignores non-click');
  actions['import-select-service']({ dataset: { service: 'apple' } }, state, 'change');
  assert.equal(state.importState.service, 'spotify', 'service select ignores non-click');
});
