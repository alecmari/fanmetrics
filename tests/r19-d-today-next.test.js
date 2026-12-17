'use strict';

// tests/r19-d-today-next.test.js — 1.9 Plan D, Today Task 10: Next up.
// Three next items in date order (a show on its own day is still next), the
// show echo riding on its own show's row (or taking the third slot, with the
// displaced item counted in the head), the echo's text and held-here words
// as given, an owner-typed name as a quote, no echo line for a null answer,
// one line and one action when nothing is coming up, and a failed calendar
// read as the broken banner. The tile only reads; it never starts a capture.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);

async function mods() {
  await import(url('screens/today/widgets/index.js'));
  const next = await import(url('screens/today/widgets/desk-next.js'));
  const adapter = await import(url('adapters/today-next-adapter.js'));
  const board = await import(url('screens/today/board.js'));
  return { ...next, ...adapter, board };
}

const ev = (id, day, title, extra = {}) => ({
  id, groupId: id, title, calendarLayer: 'shows', centralDay: day, centralEndDay: day, accountId: 'a', allDay: true, city: '', ...extra,
});
const CAL_RAW = { days: {
  '2026-12-03': { events: [ev('ev-denver', '2026-12-03', 'Denver <Ogden>')] },
  '2026-12-05': { events: [ev('ev-b', '2026-12-05', 'Boulder')] },
  '2026-12-09': { events: [ev('ev-c', '2026-12-09', 'Radio interview', { calendarLayer: 'press' })] },
  '2026-12-20': { events: [ev('ev-later', '2026-12-20', 'Salt Lake City')] },
} };
const HELD = 'Comments, events and notes stay on this Mac, so this shows what this Mac holds.';
const ECHO = {
  eventId: 'ev-denver', day: '2026-12-03', name: 'Denver', platforms: [], fansAsking: 3,
  text: 'Denver, Dec 3 · 412 Spotify listeners, your 7th city, up 12% in 8 weeks · 3 fans asked for Denver',
  heldHere: { thisMacOnly: true, tables: ['events'], text: HELD }, sourceFacts: null,
};
const ARTISTS = [{ id: 'a', name: 'Juniper Vale' }];

test('three next items in date order, a show today counted as next', async () => {
  const { nextUpModel } = await mods();
  const vm = nextUpModel(CAL_RAW, null, { today: '2026-12-03', artists: ARTISTS });
  assert.deepEqual(vm.items.map((i) => i.day), ['2026-12-03', '2026-12-05', '2026-12-09']);
  assert.equal(vm.dropped, 0);
});

test('the standing line is the echo’s own text with its held-here words, on its show’s row', async () => {
  const { nextUpModel, deskNextBody } = await mods();
  const vm = nextUpModel(CAL_RAW, ECHO, { today: '2026-11-16', artists: ARTISTS });
  // M-N1: the echo rides on its own row; nothing gave way and nothing is drawn twice.
  assert.equal(vm.dropped, 0);
  const html = deskNextBody(vm);
  const evs = [...html.matchAll(/data-event="([^"]+)"/g)].map((m) => m[1]);
  assert.equal(new Set(evs).size, evs.length, 'each event is drawn once');
  assert.match(html, /data-row[^>]*data-event="ev-denver"[^>]*>[\s\S]*?412 Spotify listeners, your 7th city, up 12% in 8 weeks · 3 fans asked for Denver[\s\S]*?Comments, events and notes stay on this Mac[\s\S]*?<\/li>/);
  assert.equal((html.match(/data-row/g) || []).length, 3);
  assert.match(html, /kit-date/);
});

test('an owner-typed event name is a quote, escaped', async () => {
  const { nextUpModel, deskNextBody } = await mods();
  const html = deskNextBody(nextUpModel(CAL_RAW, null, { today: '2026-11-16', artists: ARTISTS }));
  assert.match(html, /“Denver &lt;Ogden&gt;”/);
  assert.doesNotMatch(html, /<Ogden>/);
});

test('an echoed show outside the first three takes the third slot and the dropped item is counted', async () => {
  const { nextUpModel, deskNextBody, deskNextHead } = await mods();
  const vm = nextUpModel(CAL_RAW, { ...ECHO, eventId: 'ev-later', day: '2026-12-20', text: 'Salt Lake City, Dec 20 · 90 Spotify listeners' }, { today: '2026-11-16', artists: ARTISTS });
  assert.deepEqual(vm.items.map((i) => i.eventId), ['ev-denver', 'ev-b', 'ev-later']);
  assert.equal(vm.dropped, 1);
  assert.match(deskNextHead(vm), />Calendar · 1 more ›</);
  assert.match(deskNextHead(vm), /data-action="route"[^>]*data-route="event-calendar"|data-route="event-calendar"[^>]*/);
  assert.match(deskNextBody(vm), /data-event="ev-later"[^>]*>[\s\S]*?90 Spotify listeners/);
});

test('no echo answer draws no echo line', async () => {
  const { nextUpModel, deskNextBody, deskNextHead } = await mods();
  const vm = nextUpModel(CAL_RAW, null, { today: '2026-11-16', artists: ARTISTS });
  const html = deskNextBody(vm);
  assert.doesNotMatch(html, /dk-next__echo/);
  assert.doesNotMatch(html, /stay on this Mac/);
  assert.match(deskNextHead(vm), />Calendar ›</);
});

test('nothing coming up is one line, naming how far it looked, and one action to Calendar', async () => {
  const { nextUpModel, deskNextBody } = await mods();
  const html = deskNextBody(nextUpModel({ days: {} }, null, { today: '2026-11-16', artists: ARTISTS }));
  assert.match(html, /Nothing on the calendar through December\./);
  assert.equal((html.match(/data-action="route"/g) || []).length, 1);
  assert.match(html, /data-route="event-calendar"/);
});

test('a failed calendar read is the broken banner; a failed echo drops only the echo line', async () => {
  const { loadNextUp, deskNextBody } = await mods();
  const calls = [];
  globalThis.window = { api: {
    v2: { calendar: { load: async (p) => { calls.push(['calendar', p]); throw new Error('E_DB'); } }, crossData: { showEcho: { nextUp: async (id) => { calls.push(['echo', id]); return ECHO; } } } },
  } };
  let vm = await loadNextUp('a', { today: '2026-11-16', artists: ARTISTS });
  assert.equal(vm.error, 'calendar');
  let html = deskNextBody(vm);
  assert.match(html, /Couldn’t read the calendar\./);
  assert.doesNotMatch(html, /E_DB/);
  assert.deepEqual(calls.map((c) => c[0]).sort(), ['calendar', 'echo']);

  globalThis.window = { api: {
    v2: { calendar: { load: async () => CAL_RAW }, crossData: { showEcho: { nextUp: async () => { throw new Error('x'); } } } },
  } };
  vm = await loadNextUp('a', { today: '2026-11-16', artists: ARTISTS });
  assert.equal(vm.error, null);
  assert.equal(vm.echo, null);
  html = deskNextBody(vm);
  assert.equal((html.match(/data-row/g) || []).length, 3);
  delete globalThis.window;
});

test('the calendar read asks for the board’s artist only, today to the end of next month', async () => {
  const { loadNextUp } = await mods();
  let payload = null;
  globalThis.window = { api: {
    v2: { calendar: { load: async (p) => { payload = p; return CAL_RAW; } }, crossData: { showEcho: { nextUp: async () => null } } },
  } };
  await loadNextUp('a', { today: '2026-11-16', artists: [{ id: 'a', name: 'Juniper Vale' }, { id: 'b', name: 'Other' }] });
  assert.equal(payload.from, '2026-11-16');
  assert.equal(payload.to, '2026-12-31');
  assert.deepEqual(payload.accountIds, ['a']);
  delete globalThis.window;
});

test('the registered tile', async () => {
  const { board } = await mods();
  const def = board.getWidget('desk-next');
  assert.deepEqual(def.sizes, ['1x1', '1x2', '2x1']);
  assert.equal(def.defaultSize, '2x1');
  assert.equal(def.quiet, false);
  assert.equal(def.multi, false);
});
