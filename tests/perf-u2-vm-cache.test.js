'use strict';

// tests/perf-u2-vm-cache.test.js — perf U2: the retained-VM store, the data
// epoch and the single-flight memo (renderer/social/core/vm-cache.js), plus the
// three memoized reads built on it (findings per account, the bell's capture
// queue, the shared weekly brief).

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');

const url = (rel) => 'file://' + path.resolve(__dirname, '..', 'renderer', 'social', rel);
const load = () => import(url('core/vm-cache.js'));

test('a retained entry is only read back under its own key AND its own artist', async () => {
  const m = await load();
  m._resetVmCacheForTests();
  const c = m.createVmCache();
  const kA = m.vmKey({ route: 'explore', artistId: 'A' });
  const kB = m.vmKey({ route: 'explore', artistId: 'B' });
  assert.ok(c.put(kA, 'A', { explore: { who: 'A' } }));
  assert.equal(c.get(kA, 'B'), null, 'artist B never reads artist A\'s entry, even by A\'s key');
  assert.equal(c.get(kB, 'B'), null, 'no nearest-match fallback');
  assert.deepEqual(c.get(kA, 'A').fields, { explore: { who: 'A' } });
  assert.equal(m.vmKey({ route: 'explore', artistId: null }), null, 'no artist → never cached');
});

test('secret-bearing and shell fields are never stored, whatever wrote them', async () => {
  const m = await load();
  const c = m.createVmCache();
  c.put('k', 'A', {
    explore: { ok: 1 }, teamPair: { code: '123-456' }, cloudTeamModal: { token: 't' },
    sync: { x: 1 }, inviteToken: { t: 1 }, activity: { open: true }, notice: { text: 'n' },
    rosterTotal: 4, teamCount: 2,
  }, null, { primitives: true });
  assert.deepEqual(Object.keys(c.get('k', 'A').fields).sort(), ['explore', 'rosterTotal']);
  assert.equal(m.isSecretField('cloudTeamModal'), true);
  assert.equal(m.isSecretField('teamPair'), true);
});

test('memory is capped: LRU by estimated bytes and by entry count', async () => {
  const m = await load();
  const c = m.createVmCache({ maxBytes: 4000, maxEntries: 3 });
  const blob = () => ({ rows: 'x'.repeat(600) });
  c.put('a', 'A', { v: blob() });
  c.put('b', 'A', { v: blob() });
  c.get('a', 'A'); // a is now most recent
  c.put('c', 'A', { v: blob() });
  c.put('d', 'A', { v: blob() });
  assert.ok(c.bytes <= 4000, `bytes ${c.bytes} under the cap`);
  assert.ok(c.size <= 3);
  assert.equal(c.get('b', 'A'), null, 'the least recently used entry went first');
  assert.ok(c.get('d', 'A'), 'the newest entry stays');
  assert.equal(c.put('huge', 'A', { v: { s: 'y'.repeat(5000) } }), false, 'an entry over the whole cap is refused');
});

test('freshness: the epoch moving or the TTL passing makes an entry stale', async () => {
  const m = await load();
  m._resetVmCacheForTests();
  const stamp = { epoch: m.dataEpoch(), readAt: 1000 };
  assert.equal(m.isFresh(stamp, { now: 1500, ttl: 1000 }), true);
  assert.equal(m.isFresh(stamp, { now: 2500, ttl: 1000 }), false, 'TTL');
  m.bumpDataEpoch('test');
  assert.equal(m.isFresh(stamp, { now: 1500, ttl: 1000 }), false, 'epoch moved');
  assert.equal(m.actionBumpsEpoch('route'), false, 'pure navigation does not');
  assert.equal(m.actionBumpsEpoch('persona-set'), true, 'anything else does');
});

test('createMemo: single-flight, fresh hit, epoch re-read, failures never kept', async () => {
  const m = await load();
  m._resetVmCacheForTests();
  let calls = 0;
  const memo = m.createMemo({ accept: (r) => r && r.ok });
  const fn = () => { calls += 1; return Promise.resolve({ ok: true, n: calls }); };
  const [a, b] = await Promise.all([memo.get('k', fn), memo.get('k', fn)]);
  assert.equal(calls, 1, 'one read for two concurrent asks');
  assert.equal(a, b);
  await memo.get('k', fn);
  assert.equal(calls, 1, 'answered from the memo while fresh');
  m.bumpDataEpoch('capture');
  const c = await memo.get('k', fn);
  assert.equal(calls, 2, 'a data-epoch move re-reads');
  assert.equal(c.n, 2);
  let bad = 0;
  const fail = () => { bad += 1; return Promise.resolve({ ok: false }); };
  await memo.get('f', fail);
  await memo.get('f', fail);
  assert.equal(bad, 2, 'a failed read is never cached');
  const rej = () => Promise.reject(new Error('boom'));
  await assert.rejects(memo.get('r', rej));
  let ok = 0;
  await memo.get('r', () => { ok += 1; return { ok: true }; });
  assert.equal(ok, 1, 'a rejected read leaves nothing behind');
});

test('inputs fingerprint: a changed filter mismatches; outputs, nav identity and null/absent do not', async () => {
  const m = await load();
  const before = m.inputFingerprint({ postsFilter: { kind: 'all' }, sortDir: 'desc', explore: { big: 'x'.repeat(9000) }, exploreSeg: 'audience', lens: null });
  const same = m.inputFingerprint({ postsFilter: { kind: 'all' }, sortDir: 'desc', explore: null, exploreSeg: 'report' });
  assert.deepEqual(m.inputsMismatch(before, same), []);
  const changed = m.inputFingerprint({ postsFilter: { kind: 'reels' }, sortDir: 'desc' });
  assert.deepEqual(m.inputsMismatch(before, changed), ['postsFilter']);
  assert.deepEqual(m.inputsMismatch(before, changed, new Set(['postsFilter'])), [], 'a known output is ignored');
});

test('findings: one read per account while fresh, re-read after a data change, failures not kept', async () => {
  const m = await load();
  m._resetVmCacheForTests();
  const fa = await import(url('adapters/findings-adapter.js'));
  fa.resetFindingsCache();
  const calls = [];
  let fail = false;
  globalThis.window = { api: { v2: { findings: { load: async (id) => {
    calls.push(id);
    if (fail) throw new Error('down');
    return { read: true, accountId: id, generation: 1, findings: [], passRan: true };
  } } } } };
  try {
    await Promise.all([fa.loadFindingsVM('A'), fa.loadFindingsVM('B'), fa.loadFindingsVM('A')]);
    await fa.loadFindingsVM('A');
    await fa.loadFindingsVM('B');
    assert.deepEqual(calls.sort(), ['A', 'B'], 'one read per account across the bell\'s all-artists refresh');
    assert.equal(fa.peekFindingsVM('B').accountId, 'B');
    m.bumpDataEpoch('capture');
    fail = true;
    const vm = await fa.loadFindingsVM('A');
    assert.equal(vm.read, false);
    fail = false;
    const vm2 = await fa.loadFindingsVM('A');
    assert.equal(vm2.read, true, 'the failed read was not cached');
    assert.equal(calls.filter((x) => x === 'A').length, 3);
  } finally {
    delete globalThis.window;
    fa.resetFindingsCache();
  }
});

test('bell capture queue: a 30 s minimum gap, broken at once by a data change', async () => {
  const m = await load();
  m._resetVmCacheForTests();
  const bell = await import(url('layout/bell-model.js'));
  assert.equal(bell.QUEUE_MIN_GAP_MS, 30000);
  let n = 0;
  const api = { v2: { collection: { queue: async () => { n += 1; return { items: [{ n }] }; } } } };
  const q1 = await bell.readCaptureQueue(api);
  const q2 = await bell.readCaptureQueue(api);
  assert.equal(n, 1);
  assert.deepEqual(q1, q2);
  m.bumpDataEpoch('capture');
  const q3 = await bell.readCaptureQueue(api);
  assert.equal(n, 2);
  assert.deepEqual(q3.items, [{ n: 2 }]);
  const api2 = { v2: { collection: { queue: async () => { throw new Error('x'); } } } };
  assert.equal(await bell.readCaptureQueue(api2), null);
});

test('weekly brief: Today, its widgets and the writer bell share one read', async () => {
  const m = await load();
  m._resetVmCacheForTests();
  const wb = await import(url('adapters/today-widget-brief.js'));
  const bell = await import(url('layout/bell-model.js'));
  wb.resetWidgetBrief();
  const seen = [];
  const api = { briefing: { weekly: async (id, opts) => { seen.push([id, opts]); return { ok: true, cards: [], accountId: id }; } } };
  globalThis.window = { api };
  try {
    const [a, b, c] = await Promise.all([
      wb.readWeeklyBriefShared(api, 'A', null),
      wb.loadWidgetBrief('A'),
      bell.readWeeklyBrief(api, 'A', 'writer'),
    ]);
    assert.equal(seen.length, 1, 'one briefing:weekly for three callers');
    assert.deepEqual(seen[0], ['A', null], 'the writer call shape is unchanged');
    assert.equal(a, b); assert.equal(b, c);
    await bell.readWeeklyBrief(api, 'A', 'reader');
    assert.equal(seen.length, 2, 'a reader brief is a different question');
    assert.deepEqual(seen[1], ['A', { role: 'reader' }]);
  } finally {
    delete globalThis.window;
    wb.resetWidgetBrief();
  }
});
