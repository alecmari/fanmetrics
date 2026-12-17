'use strict';

// tests/r19-d-today-since.test.js — 1.9 Plan D, Today Task 11: Since your last
// capture. Always Followers, Streams, Listeners; the change is the headline of
// every row and a level never takes that slot; Followers and Listeners are
// compared per platform from each stat's `byPlatform`, never the summed
// figure; Streams is one row; left-out reasons in words; "Nov 5 → Nov 9" from
// the answer's fromDate / toDate; no earlier capture is one line; an error is
// words, never the code; `load(accountId)` is called with no `since`.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);

async function mods() {
  await import(url('screens/today/widgets/index.js'));
  const since = await import(url('screens/today/widgets/desk-since.js'));
  const adapter = await import(url('adapters/today-since-adapter.js'));
  const board = await import(url('screens/today/board.js'));
  const ctx = await import(url('screens/today/desk-context.js'));
  return { ...since, ...adapter, board, ctx };
}

const ok = (stats, extra = {}) => ({
  ok: true, accountId: 'a', since: '2026-11-05T18:00:00.000Z', sinceBasis: 'last-capture',
  fromDate: '2026-11-05', toDate: '2026-11-09', newCaptures: 2, stats, leftOut: [], text: 'Since Nov 5: 2 new captures', ...extra,
});
const NONE = (key) => ({ key, from: null, to: null, change: null, platforms: [], byPlatform: [] });

test('a stat with no earlier reading is a gap and the reason is said in words', async () => {
  const { sinceModel, deskSinceBody } = await mods();
  const vm = sinceModel(ok([
    { key: 'followers', from: 1200, to: 1260, change: 60, platforms: ['instagram'], byPlatform: [{ platformKey: 'instagram', from: 1200, to: 1260, change: 60 }] },
    { key: 'streams', from: null, to: 84000, change: null, platforms: [], byPlatform: [] },
    NONE('listeners'),
  ], { leftOut: [{ platformKey: 'youtubemusic', reason: 'rounded-counts', stat: 'streams' }] }));
  const html = deskSinceBody(vm, { accountId: 'a', artistName: 'Juniper Vale' });
  assert.match(html, /\+60/);
  assert.doesNotMatch(html, /\+84,000/);
  assert.doesNotMatch(html, /data-roll="0"/);
  assert.doesNotMatch(html, /data-roll="84,000"/); // a level never takes the headline slot
  assert.match(html, /Now 84,000 · No earlier reading\./);
  // Live look 2 follow-up: at 1x1 the first line says "1 left out" (a trigger
  // for the source card, whose sentence gives the reason). A wide tile says it inline.
  assert.match(html, /dk-since__top[\s\S]*>1 left out</);
  const { ctx } = await mods();
  assert.match(JSON.stringify(ctx.deskSourceCards().get('today-since-a')), /YouTube Music left out: its counts are rounded\./);
  assert.match(deskSinceBody(vm, { accountId: 'a', size: '2x1' }), /YouTube Music left out: its counts are rounded\./);
  assert.match(html, /data-stat="listeners"[\s\S]*kit-gap/);
});

test('the three stats are always drawn, in the order Followers, Streams, Listeners', async () => {
  const { sinceModel, deskSinceBody } = await mods();
  const html = deskSinceBody(sinceModel(ok([NONE('listeners'), NONE('followers'), NONE('streams')])), { accountId: 'a' });
  const order = [...html.matchAll(/data-stat="([a-z]+)"/g)].map((m) => m[1]);
  assert.deepEqual(order, ['followers', 'streams', 'listeners']);
});

test('followers are compared per platform, never one figure across platforms', async () => {
  const { sinceModel, deskSinceBody } = await mods();
  const vm = sinceModel(ok([
    { key: 'followers', from: 5000, to: 5412, change: 412, platforms: ['instagram', 'tiktok', 'youtube'],
      byPlatform: [{ platformKey: 'youtube', from: 500, to: 516, change: 16 }, { platformKey: 'tiktok', from: 1500, to: 1596, change: 96 }, { platformKey: 'instagram', from: 3000, to: 3300, change: 300 }] },
    { key: 'streams', from: 80000, to: 81930, change: 1930, platforms: ['spotify'], byPlatform: [{ platformKey: 'spotify', from: 80000, to: 81930, change: 1930 }] },
    { key: 'listeners', from: 900, to: 950, change: 50, platforms: ['spotify', 'applemusic'],
      byPlatform: [{ platformKey: 'spotify', from: 600, to: 640, change: 40 }, { platformKey: 'applemusic', from: 300, to: 310, change: 10 }] },
  ], { newCaptures: 3 }));
  const html = deskSinceBody(vm, { size: '1x1', accountId: 'a', artistName: 'Juniper Vale' });
  assert.doesNotMatch(html, /\+412/);
  assert.doesNotMatch(html, /\+950|\+50\b/);
  // Live look fix wave: at 1x1 one platform change per stat, then "+N more".
  assert.match(html, /data-platform="instagram"[\s\S]*\+300/);
  assert.doesNotMatch(html, /data-platform="tiktok"/);
  assert.match(html, />\+2 more</);
  assert.doesNotMatch(html, /data-platform="youtube"/);
  assert.match(html, /\+1,930/);
  const wide = deskSinceBody(vm, { size: '2x1', accountId: 'a' });
  assert.match(wide, /data-platform="youtube"[\s\S]*\+16/);
  assert.doesNotMatch(wide, />\+1 more</);
  // every number says which artist and which window
  assert.match(html, /data-num-account="a"/);
  assert.match(html, /data-num-label="Followers, Instagram, Juniper Vale, Nov 5 → Nov 9"/);
});

test('without per-platform sides the followers line is a gap, never the sum', async () => {
  const { sinceModel, deskSinceBody } = await mods();
  const vm = sinceModel(ok([
    { key: 'followers', from: 5000, to: 5412, change: 412, platforms: ['instagram', 'tiktok'] },
    { key: 'streams', from: null, to: null, change: null, platforms: [] },
    { key: 'listeners', from: null, to: null, change: null, platforms: [] },
  ]));
  const html = deskSinceBody(vm, { accountId: 'a' });
  assert.doesNotMatch(html, /412/);
  assert.match(html, /Per-account figures are not in this answer yet\./);
});

test('left-out reasons are said through the fixed table; one line, the rest behind the source card', async () => {
  const { sinceModel, deskSinceBody, LEFT_OUT_WORDS } = await mods();
  assert.equal(LEFT_OUT_WORDS['one-side-only']('Instagram'), 'Instagram left out: read on one side only.');
  assert.equal(LEFT_OUT_WORDS['counter-reset']('Spotify'), 'Spotify left out: its count started over between the two readings.');
  const vm = sinceModel(ok([NONE('followers'), NONE('streams'), NONE('listeners')], { leftOut: [
    { platformKey: 'spotify', reason: 'counter-reset', stat: 'streams', songs: 2 },
    { platformKey: 'instagram', reason: 'one-side-only', stat: 'followers' },
  ] }));
  assert.deepEqual(vm.leftOutWords, ['Spotify left out: its count started over between the two readings.', 'Instagram left out: read on one side only.']);
  const html = deskSinceBody(vm, { accountId: 'a' });
  // 1x1: short true words, every reason behind "2 left out" (live look 2 follow-up).
  assert.match(html, /dk-since__top[\s\S]*>2 left out</);
  assert.doesNotMatch(html, /left out:/);
  assert.doesNotMatch(html, /dk-since__left/);
  const wide = deskSinceBody(vm, { accountId: 'a', size: '2x1' });
  assert.match(wide, /Spotify left out: its count started over between the two readings\./);
  assert.doesNotMatch(wide, /Instagram left out/);
  assert.match(wide, /dk-since__left[\s\S]*>\+1 more</);
});

test('the window is "Nov 5 → Nov 9" from the answer’s dates, "Since Nov 5" with no newer side', async () => {
  const { sinceModel, deskSinceHead } = await mods();
  const stats = [NONE('followers'), NONE('streams'), NONE('listeners')];
  assert.match(deskSinceHead(sinceModel(ok(stats))), />Nov 5 → Nov 9</);
  assert.match(deskSinceHead(sinceModel(ok(stats, { toDate: null, newCaptures: 0 }))), />Since Nov 5</);
  assert.match(deskSinceHead(sinceModel(ok(stats))), /mono/);
});

test('no capture since then is still drawn as figures, plus one timing line', async () => {
  const { sinceModel, deskSinceBody } = await mods();
  const html = deskSinceBody(sinceModel(ok([NONE('followers'), NONE('streams'), NONE('listeners')], { newCaptures: 0, toDate: null })), { accountId: 'a' });
  assert.match(html, /No capture since then\./);
  assert.match(html, /data-stat="followers"/);
});

test('no earlier capture is one line, no zeros', async () => {
  const { sinceModel, deskSinceBody, deskSinceHead } = await mods();
  const vm = sinceModel({ ok: false, reason: 'no-earlier-capture' });
  assert.equal(vm.state, 'first');
  const html = deskSinceBody(vm, { accountId: 'a' });
  assert.match(html, /Your next capture starts this comparison\./);
  assert.doesNotMatch(html, /data-roll/);
  assert.equal(deskSinceHead(vm), '');
});

test('an error answer draws the broken banner in words, never the code', async () => {
  const { sinceModel, deskSinceBody } = await mods();
  const vm = sinceModel({ error: 'x', code: 'E_DB' });
  assert.equal(vm.state, 'error');
  const html = deskSinceBody(vm, { accountId: 'a' });
  assert.doesNotMatch(html, /E_DB/);
  assert.match(html, /kit-banner/);
  assert.match(html, /Couldn’t read what changed since your last capture\./);
});

test('loadSinceLast calls load(accountId) with no since, and a thrown read is an error state', async () => {
  const { loadSinceLast } = await mods();
  const calls = [];
  globalThis.window = { api: { v2: { sinceLast: { load: async (...args) => { calls.push(args); return ok([NONE('followers'), NONE('streams'), NONE('listeners')]); } } } } };
  const vm = await loadSinceLast('a');
  assert.deepEqual(calls, [['a']]);
  assert.equal(vm.state, 'ok');
  globalThis.window = { api: { v2: { sinceLast: { load: async () => { throw new Error('boom'); } } } } };
  assert.equal((await loadSinceLast('a')).state, 'error');
  delete globalThis.window;
});

test('the registered tile', async () => {
  const { board } = await mods();
  const def = board.getWidget('desk-since');
  assert.deepEqual(def.sizes, ['1x1', '2x1', '1x2']);
  assert.equal(def.defaultSize, '1x1');
  assert.equal(def.quiet, false);
  assert.equal(def.multi, false);
  assert.equal(typeof def.afterPaint, 'function');
});

const { KitDocument, mount, install } = require('./helpers/kit-dom');

function paintIn(doc, html) {
  for (const n of [...doc.body.childNodes]) doc.body.removeChild(n);
  return mount(doc, html).then(() => doc.querySelector('section.wcard'));
}

test('a new answer that differs rolls the number while looking; a first paint, the same answer or Reduce Motion do not', async () => {
  const { sinceModel, deskSinceRender, sinceAfterPaint, resetSincePaintForTest } = await mods();
  const answer = (n) => sinceModel(ok([
    { key: 'followers', from: 1200, to: 1200 + n, change: n, platforms: ['instagram'], byPlatform: [{ platformKey: 'instagram', from: 1200, to: 1200 + n, change: n }] },
    NONE('streams'), NONE('listeners'),
  ]));
  const doc = new KitDocument();
  const restore = install(doc);
  try {
    doc.visibilityState = 'visible';
    resetSincePaintForTest();
    assert.equal(sinceAfterPaint(await paintIn(doc, deskSinceRender(answer(60), { accountId: 'a' })), { patched: true }), 0, 'first paint never rolls');
    assert.equal(sinceAfterPaint(await paintIn(doc, deskSinceRender(answer(60), { accountId: 'a' })), { patched: true }), 0);
    assert.equal(sinceAfterPaint(await paintIn(doc, deskSinceRender(answer(75), { accountId: 'a' })), { patched: true }), 1);
    const root = doc.querySelector('[data-since-key="followers:instagram"] .kit-roll');
    assert.equal(root.getAttribute('data-roll'), '+75');
    assert.equal(sinceAfterPaint(await paintIn(doc, deskSinceRender(answer(90), { accountId: 'b' })), { patched: true }), 0, 'another artist is not a change');
    doc.documentElement.setAttribute('data-motion', 'reduced');
    assert.equal(sinceAfterPaint(await paintIn(doc, deskSinceRender(answer(99), { accountId: 'b' })), { patched: true }), 0);
  } finally { restore(); }
});
