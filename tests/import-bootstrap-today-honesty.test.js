'use strict';

// ONB-12 — the "honest in-progress state" pin for the Today page-chrome VM.
//
// today-adapter.js is the one adapter touchpoint this unit is allowed to add
// a Today hook to (renderer/social/screens/today/widgets/** and the board
// policy files are mid-flight under another unit and explicitly off-limits).
// This file pins loadTodayBoardVM()'s new `backfill` field in isolation —
// same `stubApi`-style harness as tests/today-screen.test.js, kept as a
// separate file rather than edited into that shared/contested one.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

function rendererUrl(rel) {
  return 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
}
async function loadAdapter() { return import(rendererUrl('adapters/today-adapter.js')); }

function stubApi(over = {}) {
  globalThis.window = {
    api: {
      v2: {
        workspace: { load: over.workspace || (async () => ({ artists: [], activeArtistId: null })) },
        ...(over.import ? { import: { bootstrapStatus: over.import } } : {}),
      },
      team: over.team,
      activity: over.activity,
    },
  };
}

test.after(() => { delete globalThis.window; });

test('loadTodayBoardVM: no v2.import surface at all -> backfill.running is null, never coerced false', async () => {
  stubApi({}); // deliberately no `import` override
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.deepEqual(vm.backfill, { running: null, startedAt: null, finishedAt: null },
    'an unreadable channel must report UNKNOWN, not a coerced "not running"');
});

test('loadTodayBoardVM: bootstrapStatus() rejects -> backfill.running stays null (never throws)', async () => {
  stubApi({ import: async () => { throw new Error('boom'); } });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.deepEqual(vm.backfill, { running: null, startedAt: null, finishedAt: null });
});

test('loadTodayBoardVM: backfill running:true is surfaced verbatim, with timestamps', async () => {
  stubApi({
    import: async () => ({ running: true, startedAt: '2026-08-27T00:00:00.000Z', finishedAt: null }),
  });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.deepEqual(vm.backfill, { running: true, startedAt: '2026-08-27T00:00:00.000Z', finishedAt: null });
});

test('loadTodayBoardVM: a genuinely finished backfill reports running:false, not the honest-unknown null', async () => {
  stubApi({
    import: async () => ({ running: false, startedAt: '2026-08-27T00:00:00.000Z', finishedAt: '2026-08-27T00:00:05.000Z' }),
  });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.deepEqual(vm.backfill, { running: false, startedAt: '2026-08-27T00:00:00.000Z', finishedAt: '2026-08-27T00:00:05.000Z' });
});

test('loadTodayBoardVM: a malformed status payload (no boolean running) falls back to honest-unknown', async () => {
  stubApi({ import: async () => ({ weird: true }) });
  const { loadTodayBoardVM } = await loadAdapter();
  const vm = await loadTodayBoardVM();
  assert.deepEqual(vm.backfill, { running: null, startedAt: null, finishedAt: null });
});
