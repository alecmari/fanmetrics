'use strict';
// 1.7 U5 — the Calendar page renders (screens/event-calendar/*): escaping,
// the connect / sign-in banners, week view, popovers, honest figures.
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);

const ARTISTS = [{ id: 'kit', name: 'Delia Marsh', enabledPlatforms: ['instagram'] }, { id: 'max', name: 'Elias Thorne', enabledPlatforms: ['instagram', 'tiktok'] }];
const EVIL = '<img src=x onerror=alert(1)>';
const NOW = Date.parse('2026-10-01T19:40:00Z');

function view(id, day, over = {}) {
  return {
    id, groupId: id, accountId: 'kit', type: 'show', title: EVIL, venue: EVIL, city: 'KC', source: 'google', layer: 'main',
    allDay: false, startsAt: `${day}T01:00:00Z`, endsAt: `${day}T03:00:00Z`, centralDay: day, centralEndDay: day,
    central: { day, time: '20:00', timeLabel: '8:00 PM CDT' }, local: null, neverInReports: false, tentative: false, calendarLayer: 'shows', ...over,
  };
}
function state(over = {}) {
  return {
    route: 'event-calendar', workspace: { artists: ARTISTS }, organization: { name: 'Green Door Artists' },
    calView: 'month', calCursor: '2026-10-01', calLayers: null, _calRestored: true,
    calData: {
      loading: false,
      status: { connected: false, configured: false, kindsTicked: [] },
      raw: {
        available: true, from: '2026-09-27', to: '2026-10-31',
        layers: [{ key: 'shows', count: 1, connected: true }, { key: 'press', count: 0, connected: false }, { key: 'releases', count: 0, connected: true }],
        windows: [],
        days: { '2026-10-03': { events: [view('e1', '2026-10-03')], releases: [], windows: [], posts: { count: 0, byAccount: {} } } },
      },
      dupes: [],
    },
    ...over,
  };
}
const load = async () => {
  const idx = await import(url('screens/event-calendar/index.js'));
  const { renderCalendar } = await import(url('screens/event-calendar/view.js'));
  return { ...idx, renderCalendar };
};

test('U5 view: month page escapes event text and draws the serif title once', async () => {
  const { buildCalendarVM, renderCalendar } = await load();
  const html = renderCalendar(buildCalendarVM(state(), { nowMs: NOW }));
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  assert.equal((html.match(/<h1 /g) || []).length, 1);
  assert.match(html, /<h1 class="cal-h1">October<\/h1>/);
  assert.match(html, /data-action="cal-event" data-id="e1"/);
  assert.match(html, /role="grid"/);
});

test('U5 view: not connected: connect banner, press says "not connected" (never 0), no read line', async () => {
  const { buildCalendarVM, renderCalendar } = await load();
  const html = renderCalendar(buildCalendarVM(state(), { nowMs: NOW }));
  // U9: banner keeps one Connect action (no restated state); the layer chips alone say 'not connected'.
  assert.doesNotMatch(html, /No calendars connected yet/);
  assert.match(html, /data-action="calendar-connect"/);
  assert.match(html, /Press, radio, TV[^<]*<[^>]*>[^<]*not connected/);
  assert.doesNotMatch(html, /cal-fig-nc/);
  assert.doesNotMatch(html, /class="cal-read/);
});

test('U5 view: sign-in lapsed: one warn banner, the header says how old the data is', async () => {
  const { buildCalendarVM, renderCalendar } = await load();
  const s = state();
  s.calData.status = { connected: true, configured: true, needsReauth: true, lastReadAt: '2026-09-30T14:12:00Z', kindsTicked: ['shows'] };
  const html = renderCalendar(buildCalendarVM(s, { nowMs: NOW }));
  assert.match(html, /Google Calendar needs you to sign in again/);
  assert.match(html, /Last read yesterday, 9:12 AM/);
  assert.doesNotMatch(html, /No calendars connected yet/);
});

test('U5 view: week view has the hour grid, the timed block and Central time', async () => {
  const { buildCalendarVM, renderCalendar } = await load();
  const html = renderCalendar(buildCalendarVM(state({ calView: 'week' }), { nowMs: NOW }));
  assert.match(html, /<h1 class="cal-h1">Sep 27 – Oct 3<\/h1>/);
  assert.match(html, /class="wk-tz">CT</);
  assert.match(html, /class="wk-ev ev-show"/);
  assert.match(html, /8 AM – noon · nothing this week/);
  assert.match(html, /class="wk-now"/);
});

test('U5 view: event popover lists files / tasks only when read; personal toggle carries the lock', async () => {
  const { buildCalendarVM, renderCalendar } = await load();
  const { chipVM, artistIndex } = await import(url('adapters/event-calendar-adapter.js'));
  const s = state();
  const chip = chipVM({ ...view('e1', '2026-10-03') }, { byId: artistIndex(ARTISTS), today: '2026-10-01' });
  s.calPop = { kind: 'event', id: 'e1', day: '2026-10-03', chip, detail: null };
  let html = renderCalendar(buildCalendarVM(s, { nowMs: NOW }));
  assert.match(html, /class="cal-pop cal-pop--event/);
  assert.match(html, /in 2 days/);
  assert.doesNotMatch(html, /files<\/button>/);
  s.calPop = { ...s.calPop, detail: { files: 2, tasks: { done: 1, total: 3 } } };
  html = renderCalendar(buildCalendarVM(s, { nowMs: NOW }));
  assert.match(html, /2 files/);
  assert.match(html, /x-pill--warn[^>]*>[\s\S]*1 of 3 tasks done/);
  assert.match(html, /data-layer="personal"[^>]*>[\s\S]*?Personal<span class="lay-lock">/);
});

test('v17 U5 view: popover numbers and week strips escape handles and keep "not captured"', async () => {
  const a = await import(url('adapters/event-calendar-adapter.js'));
  const pop = await import(url('screens/event-calendar/popover.js'));
  const wk = await import(url('screens/event-calendar/week.js'));
  const t = { metrics: { followers: { perPlatform: [
    { platformKey: 'instagram', basePlatform: 'instagram', username: 'x"><b>', points: [{ date: '2026-09-26', value: 100 }, { date: '2026-09-28', value: 104 }] },
    { platformKey: 'instagram_2', basePlatform: 'instagram', username: 'two', points: [] },
  ] } } };
  const chip = { artist: { id: 'kit', name: 'Delia Marsh', first: 'Delia', hue: 10 }, day: '2026-10-03', layer: 'shows' };
  const n = a.popoverNumbersVM(t, chip, { today: '2026-10-01' });
  const html = pop.popoverNumbers(n);
  assert.ok(!html.includes('"><b>'));
  assert.match(html, /days not captured/);
  assert.match(html, /Not captured yet/);
  assert.match(html, /not caused by it/);
  assert.equal(pop.popoverNumbers(null), '');
  const acct = a.followerAccounts(t)[0];
  const row = { ...a.weekStripVM(acct, a.dailyValues(acct, '2026-09-27', '2026-10-03', '2026-10-01'), { today: '2026-10-01' }), artist: chip.artist };
  const w = wk.weekStrips({ main: [row], all: [row] });
  assert.ok(!w.includes('"><b>'));
  // Sep 29-30 are a lapse; today (Oct 1) is not over yet (U5-critic F9).
  assert.match(w, /Not captured · 2 days/);
  assert.match(w, /is-pending[^>]*title="Not captured yet"/);
  assert.equal(wk.weekStrips(null), '');
});
