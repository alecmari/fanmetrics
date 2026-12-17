'use strict';
// 2026-09-27 optimize-16 w2c perf — in-flight read dedupe (adapters/_shared/read-dedupe.js)
// and its use by loadTrendsVM: identical concurrent reads share ONE IPC call; a read
// issued after the first settles goes to the main process again (nothing is cached).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { pathToFileURL } = require('url');
const R = (...p) => pathToFileURL(path.join(__dirname, '..', 'renderer', 'social', ...p)).href;

test('sharedRead joins identical in-flight reads and forgets them once settled', async () => {
  const { sharedRead, _inflightCount } = await import(R('adapters', '_shared', 'read-dedupe.js'));
  let calls = 0;
  let release;
  const fn = () => { calls += 1; return new Promise((r) => { release = r; }); };
  const a = sharedRead('k', fn);
  const b = sharedRead('k', fn);
  assert.equal(calls, 1, 'second identical read joined the first');
  assert.equal(_inflightCount(), 1);
  release(42);
  assert.deepEqual(await Promise.all([a, b]), [42, 42]);
  assert.equal(_inflightCount(), 0, 'settled reads are not kept');
  await sharedRead('k', () => { calls += 1; return 7; });
  assert.equal(calls, 2, 'a later read goes out again — no cache');
  const other = sharedRead('k2', () => { calls += 1; return 1; });
  await other;
  assert.equal(calls, 3, 'a different key is a different read');
});

test('sharedRead propagates a rejection to every joined caller, then clears', async () => {
  const { sharedRead, _inflightCount } = await import(R('adapters', '_shared', 'read-dedupe.js'));
  const fn = () => Promise.reject(new Error('boom'));
  const a = sharedRead('bad', fn);
  const b = sharedRead('bad', fn);
  await assert.rejects(a, /boom/);
  await assert.rejects(b, /boom/);
  assert.equal(_inflightCount(), 0);
});

test('loadTrendsVM: five concurrent identical calls cost one data.history IPC, each gets its own VM', async () => {
  let ipc = 0;
  const raw = { artist: { id: 'a1', name: 'A' }, rangeStart: '2026-06-01', rangeEnd: '2026-09-01', snapshotCount: 2,
    platforms: [{ platformKey: 'instagram', followerSeries: { currentValue: 10, firstValue: 5, points: [{ date: '2026-06-01', value: 5 }, { date: '2026-09-01', value: 10 }] } }] };
  globalThis.window = { api: { data: { history: async () => { ipc += 1; await new Promise((r) => setTimeout(r, 5)); return raw; } } } };
  try {
    const { loadTrendsVM } = await import(R('adapters', 'trends-adapter.js'));
    const vms = await Promise.all([1, 2, 3, 4, 5].map(() => loadTrendsVM('a1', { rangeDays: 90 })));
    assert.equal(ipc, 1, 'one round-trip for five identical concurrent reads');
    assert.notEqual(vms[0], vms[1], 'every caller gets its own VM object');
    assert.notEqual(vms[0].platforms[0].points, vms[1].platforms[0].points, 'no shared mutable arrays');
    await loadTrendsVM('a1', { rangeDays: 30 });
    assert.equal(ipc, 2, 'a different window is a different read');
    await loadTrendsVM('a1', { rangeDays: 90 });
    assert.equal(ipc, 3, 'a settled read is never served again');
  } finally {
    delete globalThis.window;
  }
});
