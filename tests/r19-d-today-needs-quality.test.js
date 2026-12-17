'use strict';

// tests/r19-d-today-needs-quality.test.js — 1.9 Plan D, Today Task 6a: Needs
// you's data-quality rows. Held team sync is one row with the shell dot's own
// count (the same function, so the two never disagree), opening Status; it
// performs no sync. Posts hidden from totals are counted per artist from the
// dashboard read, never added across artists, and an unknown count is no row.
// Both read only what is already on this Mac.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);

const NAMES = { a: 'Juniper Vale', b: 'The Lanterns', c: 'Mara Oak' };
const BRIEF = { ok: true, masthead: null, coverage: { summary: { text: '' }, chips: [], all: [] }, missing: [], cards: [], alsoUnusual: [], needsYou: {} };
const EDITION_WRITER = { role: 'writer', publisher: { state: 'idle', lastPublishAt: new Date().toISOString() }, heartbeat: { state: 'idle' } };
const DRIFT = { ok: true, partitions: [{ partition: 'artist:a', agree: false, verdict: 'count_drift' }] };

let CALLS;
function stub({ artists = ['a'], edition = null, flags = null, crosscheck = null, dashboards = {} } = {}) {
  CALLS = { crosscheck: [], dashboard: [], other: [] };
  const forbid = (name) => async () => { CALLS.other.push(name); throw new Error('must not be called: ' + name); };
  globalThis.window = {
    api: {
      v2: {
        workspace: { load: async () => ({ roster: { now: '2026-11-17', artists: artists.map((id) => ({ id, name: NAMES[id] })) } }) },
        dashboard: { load: async (id) => { CALLS.dashboard.push(id); const d = dashboards[id]; if (d instanceof Error) throw d; return d || null; } },
      },
      briefing: { weekly: async () => BRIEF },
      sync: {
        editionStatus: async () => edition,
        flags: async () => flags,
        crosscheck: async (opts) => { CALLS.crosscheck.push(opts); return crosscheck; },
        publishNow: forbid('publishNow'), checkNow: forbid('checkNow'), shrinkKeep: forbid('shrinkKeep'),
        shrinkAccept: forbid('shrinkAccept'), publishAnyway: forbid('publishAnyway'), applyDeclined: forbid('applyDeclined'),
      },
    },
  };
}

async function mods() {
  await import(url('screens/today/widgets/index.js'));
  const adapter = await import(url('adapters/today-brief-adapter.js'));
  const needs = await import(url('screens/today/widgets/desk-needs.js'));
  const SA = await import(url('adapters/sync-safety-adapter.js'));
  const E = await import(url('adapters/edition-sync-adapter.js'));
  const vmc = await import(url('core/vm-cache.js'));
  return { ...adapter, ...needs, SA, E, vmc };
}

async function freshVM(m, opts = {}) {
  m.forgetTodayQualityReads();
  return m.loadTodayBriefVM(opts);
}

test('held team sync is one row with the shell dot’s own count', async () => {
  const m = await mods();
  stub({ edition: EDITION_WRITER, flags: { ok: true }, crosscheck: DRIFT });
  const vm = await freshVM(m);
  const ed = m.E.normalizeEditionStatus(EDITION_WRITER);
  const dot = m.SA.syncDotFrom({ sync: m.E.statusSyncFrom(ed), edition: ed, flags: { ok: true }, crosscheck: DRIFT });
  assert.equal(dot.tone, 'held');
  assert.deepEqual(vm.needsYou.syncHeld, { count: dot.count });
  const html = m.deskNeedsRender(vm.needsYou, { role: 'reader' });
  assert.match(html, /Team sync is held · 1 card on Status/);
  assert.match(html, /data-route="status"[^>]*>(?:<span[^>]*>)?Open</);
  // the cached cross-check only, and no sync, publish or device change
  assert.ok(CALLS.crosscheck.every((o) => o && o.force === false));
  assert.deepEqual(CALLS.other, []);
});

test('the held-sync row only navigates', async () => {
  const m = await mods();
  const html = m.deskNeedsRender({ syncHeld: { count: 2 } }, { role: 'writer' });
  const row = /<li[^>]*data-row[\s\S]*?<\/li>/.exec(html)[0];
  assert.match(row, /2 cards on Status/);
  assert.deepEqual([...row.matchAll(/data-action="([^"]+)"/g)].map((x) => x[1]), ['route']);
});

test('sync working or not set up draws no sync row', async () => {
  const m = await mods();
  stub({ edition: null, flags: null, crosscheck: null });
  assert.equal((await freshVM(m)).needsYou.syncHeld, null);
  stub({ edition: EDITION_WRITER, flags: { ok: true }, crosscheck: null });
  assert.equal((await freshVM(m)).needsYou.syncHeld, null);
  assert.doesNotMatch(m.deskNeedsRender({ syncHeld: null }, { role: 'writer' }), /Team sync/);
});

test('hidden posts are counted per artist, never added, and unknown is no row', async () => {
  const m = await mods();
  stub({ artists: ['a', 'b', 'c'], dashboards: {
    a: { platformCards: [{ platform: 'instagram', removedPostCount: 9 }, { platform: 'tiktok', removedPostCount: 3 }] },
    b: { platformCards: [{ platform: 'instagram', removedPostCount: 2 }] },
    c: { platformCards: [{ platform: 'instagram' }] } } });
  const vm = await freshVM(m);
  assert.deepEqual(vm.needsYou.hiddenPosts.map((h) => [h.artistId, h.n]), [['a', 12], ['b', 2]]);
  const html = m.deskNeedsRender(vm.needsYou, { role: 'writer' });
  assert.match(html, /Juniper Vale: 12 posts hidden from totals/);
  assert.match(html, /The Lanterns: 2 posts hidden from totals/);
  assert.doesNotMatch(html, /14 posts/);
  assert.doesNotMatch(html, /Mara Oak/);
  assert.match(html, /data-route="content"[^>]*>(?:<span[^>]*>)?Review</);
  // with one artist chosen: that artist's row, no name repeated
  const one = m.deskNeedsRender(vm.needsYou, { role: 'writer', artistId: 'a' });
  assert.match(one, /12 posts hidden from totals/);
  assert.doesNotMatch(one, /Juniper Vale:|The Lanterns/);
});

test('a failed dashboard read draws no hidden-posts row and no zero', async () => {
  const m = await mods();
  stub({ artists: ['a', 'b'], dashboards: { a: new Error('boom'), b: { platformCards: [{ platform: 'instagram', removedPostCount: 0 }] } } });
  const vm = await freshVM(m);
  assert.deepEqual(vm.needsYou.hiddenPosts, []);
  const html = m.deskNeedsRender(vm.needsYou, { role: 'writer' });
  assert.doesNotMatch(html, /0 posts/);
  assert.match(html, /Nothing needs you right now\./);
});

test('the quality rows come after the four groups and take part in the list', async () => {
  const m = await mods();
  const rows = m.needsRowsModel({ openTasks: [{ title: 't' }], syncHeld: { count: 1 }, hiddenPosts: [{ artistId: 'a', artistName: 'Juniper Vale', n: 3 }] });
  assert.deepEqual(rows.map((r) => r.key), ['tasks', 'sync', 'hidden:a']);
  const html = m.deskNeedsRender({ openTasks: [{ title: 't' }], syncHeld: { count: 1 } }, { role: 'writer' });
  assert.match(html, /data-list-keys[\s\S]*Team sync is held/);
});

test('at 1x2 at most six rows are drawn and the rest are counted in words', async () => {
  const { deskNeedsRender } = await mods();
  const many = { openTasks: [{ title: 't' }],
    hiddenPosts: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((id) => ({ artistId: id, artistName: 'Artist ' + id, n: 2 })) };
  const tall = deskNeedsRender(many, { role: 'writer', size: '1x2', artistId: null });
  assert.equal((tall.match(/<li[^>]*data-row/g) || []).length, 6);
  assert.match(tall, /and 2 more/);
  const large = deskNeedsRender(many, { role: 'writer', size: '2x2', artistId: null });
  assert.equal((large.match(/<li[^>]*data-row/g) || []).length, 8);
});

