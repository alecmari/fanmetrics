'use strict';

// tests/r19-d-today-t11-honest.test.js — 1.9 Plan D, Today T11 commit 2.
// Next up says how far it looked (I-N1) and reads the Central day (M-N2); a
// name the owner never typed is not drawn as a quote (M-N4); a rounded
// service under any spelling never shows a change in Since your last capture
// or What changed (I-S1); Unusual's figure keeps its source card and its
// number menu carries the figure the eye sees (M-U2); the page head's day is
// re-read on every render and when the window regains focus.

const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..', 'renderer', 'social');
const url = (rel) => 'file://' + path.join(ROOT, rel);

const ROUNDED_SPELLINGS = ['youtubemusic', 'youtubeMusic', 'youtube_music', 'youtube_music_2'];
const ARTISTS = [{ id: 'a', name: 'Juniper Vale' }];
const ev = (id, day, title, extra = {}) => ({
  id, groupId: id, title, calendarLayer: 'shows', centralDay: day, centralEndDay: day, accountId: 'a', allDay: true, city: '', ...extra,
});

async function mods() {
  await import(url('screens/today/widgets/index.js'));
  return {
    next: await import(url('screens/today/widgets/desk-next.js')),
    nextA: await import(url('adapters/today-next-adapter.js')),
    since: await import(url('screens/today/widgets/desk-since.js')),
    sinceA: await import(url('adapters/today-since-adapter.js')),
    changed: await import(url('screens/today/widgets/desk-changed.js')),
    unusual: await import(url('screens/today/widgets/desk-unusual.js')),
    reg: await import(url('adapters/_shared/platform-registry.js')),
    ctx: await import(url('screens/today/desk-context.js')),
  };
}

// ── Next up ─────────────────────────────────────────────────────────────────

test('nothing listed says how far it looked: through the end of next month (probe B3)', async () => {
  const { next, nextA } = await mods();
  // Nov 30: a press day on Jan 5 is 36 days out but past the end of December.
  const raw = { days: { '2027-01-05': { events: [ev('ev-press', '2027-01-05', 'Press day', { calendarLayer: 'press' })] } } };
  const vm = nextA.nextUpModel(raw, null, { today: '2026-11-30', artists: ARTISTS });
  assert.equal(vm.items.length, 0);
  assert.equal(vm.through, '2026-12-31');
  const html = next.deskNextBody(vm);
  assert.match(html, /Nothing on the calendar through December\./);
  assert.doesNotMatch(html, /six weeks/);
  // the middle of a month: through the end of the next one
  assert.equal(nextA.nextUpModel({ days: {} }, null, { today: '2026-11-01', artists: ARTISTS }).through, '2026-12-31');
  assert.equal(nextA.nextUpModel({ days: {} }, null, { today: '2026-12-15', artists: ARTISTS }).through, '2027-01-31');
});

test('the calendar read covers exactly the days the empty line names', async () => {
  const { nextA } = await mods();
  let payload = null;
  globalThis.window = { api: { v2: { calendar: { load: async (p) => { payload = p; return { days: {} }; } }, crossData: { showEcho: { nextUp: async () => null } } } } };
  try {
    const vm = await nextA.loadNextUp('a', { today: '2026-11-01', artists: ARTISTS });
    assert.equal(payload.from, '2026-11-01');
    assert.equal(payload.to, '2026-12-31');
    assert.equal(vm.through, '2026-12-31');
  } finally { delete globalThis.window; }
});

test('Next up reads the Central day, not the UTC one (M-N2)', async (t) => {
  const { nextA } = await mods();
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-17T03:00:00Z') });
  let payload = null;
  globalThis.window = { api: { v2: { calendar: { load: async (p) => { payload = p; return { days: {} }; } }, crossData: { showEcho: { nextUp: async () => null } } } } };
  try {
    await nextA.loadNextUp('a', { artists: ARTISTS });
    assert.equal(payload.from, '2026-11-16', 'Nov 16 in Chicago at 03:00 UTC on Nov 17');
  } finally { delete globalThis.window; }
});

test('an event with no name is not drawn as a quote; a typed name is (M-N4)', async () => {
  const { next, nextA } = await mods();
  const raw = { days: {
    '2026-12-03': { events: [ev('ev-1', '2026-12-03', '')] },
    '2026-12-04': { events: [ev('ev-2', '2026-12-04', 'Untitled event')] },
  } };
  const html = next.deskNextBody(nextA.nextUpModel(raw, null, { today: '2026-11-16', artists: ARTISTS }));
  const rows = html.split('data-row').slice(1);
  assert.match(rows[0], /dk-next__name">Untitled event</);
  assert.doesNotMatch(rows[0], /“Untitled event”/);
  assert.match(rows[1], /“Untitled event”/, 'the owner’s own words stay a quote');
});

// ── a rounded service, every spelling ───────────────────────────────────────

test('isRoundedServiceKey folds every spelling of YouTube Music, and nothing else', async () => {
  const { reg } = await mods();
  for (const k of ROUNDED_SPELLINGS) assert.equal(reg.isRoundedServiceKey(k), true, k);
  for (const k of ['youtube', 'spotify', 'apple_music', '', null, undefined]) assert.equal(reg.isRoundedServiceKey(k), false, String(k));
});

test('Since your last capture: a rounded service under any spelling draws no change, and says why (I-S1)', async () => {
  const { since, sinceA } = await mods();
  for (const key of ROUNDED_SPELLINGS) {
    const vm = sinceA.sinceModel({
      ok: true, accountId: 'a', since: '2026-11-05T18:00:00.000Z', sinceBasis: 'last-capture', fromDate: '2026-11-05', toDate: '2026-11-09',
      newCaptures: 2, leftOut: [], text: '',
      stats: [
        { key: 'followers', from: 100, to: 160, change: 60, platforms: [key], byPlatform: [{ platformKey: key, from: 100, to: 160, change: 60 }] },
        { key: 'streams', from: null, to: null, change: null, platforms: [], byPlatform: [] },
        { key: 'listeners', from: null, to: null, change: null, platforms: [], byPlatform: [] },
      ],
    });
    const html = since.deskSinceBody(vm, { size: '2x1', accountId: 'a', artistName: 'Juniper Vale' });
    assert.doesNotMatch(html, /\+60/, key);
    assert.match(html, /Its counts are rounded\./, key);
  }
});

test('What changed › Audience: a rounded service under any spelling shows no change chip (I-S1)', async () => {
  const { changed } = await mods();
  const series = (pairs) => ({ points: pairs.map(([date, value]) => ({ date, value })) });
  for (const key of ROUNDED_SPELLINGS) {
    const rows = changed.audienceRowsModel({ platforms: [{
      platformKey: key, basePlatform: key, label: 'Juniper Vale (YouTube Music)',
      followerSeries: series([['2026-11-01', 40995], ['2026-11-08', 41000], ['2026-11-15', 42000]]),
    }] }, { unusual: [] });
    assert.equal(rows.length, 1, key);
    assert.equal(rows[0].rounded, true, key);
    assert.equal(rows[0].change, null, key);
  }
});

// ── Unusual: the figure and its menu ─────────────────────────────────────────

test('Unusual’s figure has a source card, and its number menu carries the figure the eye sees (M-U2)', async () => {
  const { unusual, ctx } = await mods();
  ctx.resetDeskContextForTest();
  const card = {
    id: 'release:spotify:9', kind: 'release', distance: 4.2, releaseTitle: 'Paper Boats',
    headline: 'Paper Boats: between the Nov 8 and Nov 15 readings it gained +318 Spotify plays.',
    change: { value: 318, pct: '+318%', rounded: false },
    readings: { base: { date: '2026-11-08', value: 100 }, new: { date: '2026-11-15', value: 418 } },
  };
  const brief = { briefs: [{ artistId: 'a', artistName: 'Juniper Vale', brief: { ok: true, cards: [card], alsoUnusual: [], moreUnusual: 0,
    week: { from: '2026-11-09', to: '2026-11-15' }, whatChanged: { total: 1 } } }], whatChanged: { top: card, more: [], also: [] }, errors: [] };
  const html = unusual.deskUnusualBody(unusual.unusualModel(brief, { artistId: 'a', artistName: 'Juniper Vale' }));
  const chip = /<span class="dk-um__chip"[^>]*>/.exec(html)[0];
  assert.match(chip, /data-num-value="418"/, 'the menu carries the level the figure shows');
  const src = /data-num-src="([^"]+)"/.exec(chip);
  assert.ok(src, 'the figure names its source card');
  const registered = ctx.deskSourceCards().get(src[1]);
  assert.ok(registered, 'the card is registered for the screen');
  assert.match(html, new RegExp('data-source-id="' + src[1] + '"|data-src="' + src[1] + '"|' + src[1]));
  assert.match(chip, /data-num-account="a"/);
  assert.match(chip, /Juniper Vale/);
  ctx.resetDeskContextForTest();
});

// ── the page head's day ──────────────────────────────────────────────────────

test('the page head’s day is re-read on render and when the window regains focus', async (t) => {
  const listeners = {};
  let renders = 0;
  globalThis.window = { api: null, addEventListener(type, fn) { (listeners[type] = listeners[type] || []).push(fn); } };
  t.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-11-17T05:59:00Z') }); // Nov 16, 11:59 PM in Chicago
  try {
    await import(url('screens/today/index.js'));
    const { getScreen } = await import(url('core/screens.js'));
    const screen = getScreen('today');
    const state = { todayBoard: null, _render() { renders += 1; } };
    const first = screen.render(state, {});
    assert.match(first, /Mon, Nov 16 · week 47/);
    t.mock.timers.setTime(Date.parse('2026-11-17T06:01:00Z')); // past midnight in Chicago
    const again = screen.render(state, {});
    assert.match(again, /Tue, Nov 17 · week 47/, 'a render past midnight says the new day');
    assert.ok((listeners.focus || []).length >= 1, 'a focus listener is attached');
    const before = renders;
    for (const fn of listeners.focus) fn();
    assert.equal(renders, before, 'the same day on focus draws nothing');
    t.mock.timers.setTime(Date.parse('2026-11-18T06:01:00Z'));
    for (const fn of listeners.focus) fn();
    assert.equal(renders, before + 1, 'a new day on focus redraws the page once');
  } finally { delete globalThis.window; }
});
