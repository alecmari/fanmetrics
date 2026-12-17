'use strict';
// 1.7 U5 Calendar, revision 1: each critic repro (U5-critic1) pinned here.
//   C1-01  release marks open the release ('open-release', registered)
//   C1-02  a posts-popover row opens the post ('open-post-detail', registered)
//          + every data-action the page emits is a registered action
//   C1-04  a month without today still has one keyboard stop (its 1st)
//   C1-05  a date-only post shows no made-up "12:00 AM"; no platform-name label
//   C1-06  event popover: start – end in CT (never CDT), Edit, contact, Google · calendar
//   C1-07  week block keeps its time ("CT") and clamps the title
//   C1-10  the connect picture carries its date numeral
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);

const ARTISTS = [
  { id: 'kit', name: 'Delia Marsh', enabledPlatforms: ['instagram'] },
  { id: 'max', name: 'Elias Thorne', enabledPlatforms: ['instagram', 'tiktok'],
    audience: [{ platformKey: 'instagram', basePlatform: 'instagram' }, { platformKey: 'instagram_2', basePlatform: 'instagram' }] },
];
const NOW = Date.parse('2026-10-01T19:40:00Z');

function ev(id, day, over = {}) {
  return {
    id, groupId: id, accountId: 'kit', type: 'show', title: `Show ${id}`, venue: 'Knuckleheads', city: 'KC', source: 'google', layer: 'main',
    allDay: false, startsAt: `${day}T01:00:00Z`, endsAt: `${day}T04:00:00Z`, centralDay: day, centralEndDay: day,
    central: { day, time: '20:00', timeLabel: '8:00 PM CDT' }, local: null, neverInReports: false, tentative: false, calendarLayer: 'shows', ...over,
  };
}
function raw(from = '2026-09-27', to = '2026-10-31') {
  return {
    available: true, from, to,
    layers: [{ key: 'shows', count: 1, connected: true }, { key: 'press', count: 0, connected: true }, { key: 'releases', count: 1, connected: true }],
    windows: [{ id: 'w1', accountId: 'kit', releaseRef: 'r1', title: 'Gilded Hour', startDay: '2026-09-25', endDay: '2026-10-23', releaseDay: '2026-10-09' }],
    days: {
      '2026-10-03': { events: [ev('e1', '2026-10-03')], releases: [], windows: [], posts: { count: 0, byAccount: {} } },
      '2026-10-09': { events: [], releases: [{ id: 'r1', accountId: 'kit', title: 'Gilded Hour', day: '2026-10-09' }], windows: [], posts: { count: 0, byAccount: {} } },
      '2026-09-30': { events: [], releases: [], windows: [], posts: { count: 3, byAccount: { kit: 3 } } },
    },
  };
}
function state(over = {}) {
  return {
    route: 'event-calendar', workspace: { artists: ARTISTS }, organization: { name: 'Green Door Artists' },
    calView: 'month', calCursor: '2026-10-01', calLayers: null, _calRestored: true,
    calData: { loading: false, status: { connected: true, configured: true, lastReadAt: '2026-10-01T18:00:00Z', kindsTicked: ['shows'] }, raw: raw(), dupes: [] },
    ...over,
  };
}
async function mods() {
  const idx = await import(url('screens/event-calendar/index.js'));
  const { renderCalendar } = await import(url('screens/event-calendar/view.js'));
  const adapter = await import(url('adapters/event-calendar-adapter.js'));
  const popover = await import(url('screens/event-calendar/popover.js'));
  return { ...idx, renderCalendar, adapter, popover };
}
const actionsIn = (html) => [...new Set([...html.matchAll(/data-action="([^"]+)"/g)].map((m) => m[1]))];

test('C1-01: every release mark (window, release-day pill, day list, countdown) dispatches open-release with its id', async () => {
  const { buildCalendarVM, renderCalendar, adapter, popover } = await mods();
  const html = renderCalendar(buildCalendarVM(state(), { nowMs: NOW }));
  assert.doesNotMatch(html, /cal-release/);
  assert.match(html, /class="rel-win[^"]*" data-action="open-release"\s+data-release-id="r1"/);
  assert.match(html, /class="rel-out" data-action="open-release" data-release-id="r1"/);
  assert.match(html, /class="ag-next" data-action="open-release" data-release-id="r1"/);
  const dl = adapter.dayListVM(raw(), '2026-10-09', { today: '2026-10-01', artists: ARTISTS });
  assert.match(popover.dayPopover(dl), /data-action="open-release" data-release-id="r1"/);
});

test('C1-02: a posts-popover row dispatches open-post-detail with the post id', async () => {
  const { popover, adapter } = await mods();
  const list = adapter.postsListVM({ day: '2026-09-30', posts: [{ id: 42, accountId: 'kit', platform: 'instagram', publishedAt: '2026-09-30T19:30:00Z', centralTime: '2:30 PM', firstLine: 'Hi' }] }, { artists: ARTISTS });
  const html = popover.postsPopover(list, '2026-09-30');
  assert.doesNotMatch(html, /post-open"/);
  assert.match(html, /class="pp-row" data-action="open-post-detail" data-post-id="42"/);
});

test('C1-01/02: every data-action the Calendar emits is registered (globally or for event-calendar)', async () => {
  const { buildCalendarVM, renderCalendar, adapter, popover } = await mods();
  await import(url('screens/event-calendar/handlers.js'));
  await import(url('screens/content/handlers.js')); // registers the global open-post-detail
  // open-release is registered by screens/music/index.js from release/handlers.js's map.
  const { actions: releaseActions } = await import(url('screens/music/release/handlers.js'));
  const musicIndex = require('node:fs').readFileSync(path.resolve(ROOT, 'renderer/social/screens/music/index.js'), 'utf8');
  assert.match(musicIndex, /import \{ actions as releaseActions \} from '\.\/release\/handlers\.js'/);
  assert.match(musicIndex, /registerActions\(releaseActions\)/);
  const { getRegisteredAction } = await import(url('core/events.js'));
  const s = state();
  const chip = adapter.chipVM(ev('e1', '2026-10-03'), { byId: adapter.artistIndex(ARTISTS), today: '2026-10-01' });
  const htmls = [
    renderCalendar(buildCalendarVM(s, { nowMs: NOW })),
    renderCalendar(buildCalendarVM(state({ calView: 'week', calCursor: '2026-10-09' }), { nowMs: NOW })),
    renderCalendar(buildCalendarVM(state({ calData: { ...s.calData, status: { connected: false, configured: false } } }), { nowMs: NOW })),
    renderCalendar(buildCalendarVM(state({ calData: { ...s.calData, status: { connected: true, configured: true, needsReauth: true } } }), { nowMs: NOW })),
    popover.eventPopover(chip, { today: '2026-10-01', detail: { files: 2, tasks: { done: 1, total: 2 }, contact: 'Dana', calendar: 'Shows' } }),
    popover.postsPopover(adapter.postsListVM({ day: '2026-09-30', posts: [{ id: 1, accountId: 'kit', platform: 'instagram' }] }, { artists: ARTISTS }), '2026-09-30'),
    popover.dayPopover(adapter.dayListVM(raw(), '2026-10-09', { today: '2026-10-01', artists: ARTISTS })),
  ];
  const all = [...new Set(htmls.flatMap(actionsIn))];
  assert.ok(all.includes('open-release') && all.includes('open-post-detail'));
  const missing = all.filter((a) => !getRegisteredAction(a, 'event-calendar') && !(a in releaseActions));
  assert.equal(typeof releaseActions['open-release'], 'function');
  assert.equal(typeof getRegisteredAction('open-post-detail', 'event-calendar'), 'function');
  assert.deepEqual(missing, []);
});

test('C1-04: a month without today keeps one keyboard stop, on its 1st', async () => {
  const { buildCalendarVM, renderCalendar } = await mods();
  const nov = state({ calCursor: '2026-11-01', calData: { ...state().calData, raw: { ...raw('2026-11-01', '2026-12-05'), windows: [], days: {} } } });
  const html = renderCalendar(buildCalendarVM(nov, { nowMs: NOW }));
  const stops = [...html.matchAll(/class="cal-cell[^"]*"[^>]*tabindex="0" data-day="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(stops, ['2026-11-01']);
  const oct = renderCalendar(buildCalendarVM(state(), { nowMs: NOW }));
  const octStops = [...oct.matchAll(/tabindex="0" data-day="([^"]+)"/g)].map((m) => m[1]);
  assert.deepEqual(octStops, ['2026-10-01']);
});

test('C1-05: a date-only post shows no clock; no platform-name label; a handle only for a 2+ account platform', async () => {
  const { adapter, popover } = await mods();
  assert.equal(adapter.isDateOnlyStamp('2026-09-04'), true);
  assert.equal(adapter.isDateOnlyStamp('2026-09-04T00:00:00'), true);
  // How date-only posts are stored: Central midnight to the millisecond (live repro, Sep 4).
  assert.equal(adapter.isDateOnlyStamp('2026-09-04T05:00:00.000Z'), true);
  assert.equal(adapter.isDateOnlyStamp('2026-01-04T06:00:00.000Z'), true);
  assert.equal(adapter.isDateOnlyStamp('2026-09-04T05:00:07.000Z'), false);
  assert.equal(adapter.isDateOnlyStamp('2026-09-04T19:30:00Z'), false);
  const labels = adapter.accountLabelsFrom(ARTISTS, () => true);
  const list = adapter.postsListVM({ day: '2026-09-04', posts: [
    { id: 1, accountId: 'kit', platform: 'facebook', publishedAt: '2026-09-04T05:00:00.000Z', centralTime: '12:00 AM' },
    { id: 2, accountId: 'max', platform: 'instagram', publishedAt: '2026-09-04T19:30:00Z', centralTime: '2:30 PM' },
    { id: 3, accountId: 'max', platform: 'instagram_2', publishedAt: '2026-09-04T14:12:00Z', centralTime: '9:12 AM', handle: 'mrsynthman' },
  ] }, { artists: ARTISTS, accountLabels: labels });
  assert.equal(list.rows[0].time, '');
  assert.equal(list.rows[1].handle, '', 'no handle in the read: no label at all, never the platform name');
  assert.equal(list.rows[2].handle, '@mrsynthman');
  const html = popover.postsPopover(list, '2026-09-04');
  assert.doesNotMatch(html, /12:00 AM/);
  assert.doesNotMatch(html, /Facebook ·|Instagram ·/);
  assert.match(html, /@mrsynthman<\/span> · 9:12 AM/);
});

test('C1-06: event popover reads start – end CT, offers Edit, shows the contact and the Google calendar', async () => {
  const { adapter, popover } = await mods();
  const chip = adapter.chipVM(ev('e1', '2026-10-03'), { byId: adapter.artistIndex(ARTISTS), today: '2026-10-01' });
  assert.equal(chip.whenCT, '8:00 PM – 11:00 PM CT');
  const more = adapter.eventDetailVM({ ok: true, event: { contacts: [{ name: 'Dana Ruiz', org: 'Knuckleheads' }], provider: { calendarName: 'Shows' } } });
  assert.deepEqual(more, { contact: 'Dana Ruiz · Knuckleheads', calendar: 'Shows' });
  assert.deepEqual(adapter.eventDetailVM(null), { contact: '', calendar: '' });
  const html = popover.eventPopover(chip, { today: '2026-10-01', detail: { files: null, tasks: null, ...more } });
  assert.match(html, /Sat Oct 3 · 8:00 PM – 11:00 PM CT/);
  assert.doesNotMatch(html, /CDT/);
  assert.match(html, /data-action="event-open" data-id="e1" data-edit="1">Edit…</);
  assert.match(html, /Dana Ruiz · Knuckleheads/);
  assert.match(html, /Google · Shows/);
  // Before events:get answers: no contact line, plain source.
  const bare = popover.eventPopover(chip, { today: '2026-10-01' });
  assert.match(bare, /From Google Calendar/);
  assert.doesNotMatch(bare, /Dana/);
});

test('C1-06: Edit sets the event sheet in edit mode (U6 hand-off)', async () => {
  const { routeActions } = await import(url('screens/event-calendar/handlers.js'));
  const ctx = { calPop: { kind: 'event' } };
  routeActions['event-open']({ dataset: { id: 'e1', edit: '1' } }, ctx, 'click');
  assert.deepEqual(ctx.eventSheet, { mode: 'existing', id: 'e1', tab: null, edit: true, from: 'event-calendar' });
  assert.equal(ctx.calPop, null);
});

test('C1-07: the week block keeps its time in CT; short blocks are marked to clamp to one line', async () => {
  const { buildCalendarVM, renderCalendar } = await mods();
  const s = state({ calView: 'week' });
  s.calData.raw.days['2026-10-01'] = { events: [ev('p1', '2026-10-01', { title: 'Podcast taping with a very long title that wraps', startsAt: '2026-10-01T18:00:00Z', endsAt: '2026-10-01T18:45:00Z', central: { day: '2026-10-01', time: '13:00', timeLabel: '1:00 PM CDT' } })], releases: [], windows: [], posts: { count: 0, byAccount: {} } };
  const html = renderCalendar(buildCalendarVM(s, { nowMs: NOW }));
  assert.match(html, /<small>8:00 PM CT<\/small>/);
  assert.match(html, /class="wk-evm is-short"><b>Podcast taping[^<]*<\/b><small>1:00 PM CT<\/small>/);
});

test('C1-10 (U9 revise): the connect banner is a compact action row, no picture', async () => {
  const { buildCalendarVM, renderCalendar } = await mods();
  const html = renderCalendar(buildCalendarVM(state({ calData: { ...state().calData, status: { connected: false, configured: false } } }), { nowMs: NOW }));
  // U9: the chips are the one statement of connection state; the banner is a single Connect action.
  assert.doesNotMatch(html, /cn-art/);
  assert.match(html, /Add shows and press from Google Calendar/);
  assert.equal((html.match(/data-action="calendar-connect"/g) || []).length, 1);
});
