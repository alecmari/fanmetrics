'use strict';
// 1.7 U5 — the Calendar adapter (renderer/social/adapters/event-calendar-adapter.js).
// Pure rules: ranges, lanes (stable order, compacted per week), figures
// ("not connected" only when empty AND sourceless, holds never counted),
// nothing after today, layer memory (Personal never comes back on).
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const A = () => import(url('adapters/event-calendar-adapter.js'));

const ARTISTS = [{ id: 'kit', name: 'Delia Marsh' }, { id: 'max', name: 'Elias Thorne' }];
const TODAY = '2026-10-01';

function ev(id, day, over = {}) {
  return {
    id, groupId: id, accountId: 'kit', type: 'show', title: `Show ${id}`, venue: 'Knuckleheads', city: 'Kansas City',
    source: 'manual', layer: 'main', allDay: false, startsAt: `${day}T01:00:00Z`, endsAt: `${day}T03:00:00Z`,
    centralDay: day, centralEndDay: day, central: { day, time: '20:00', timeLabel: '8:00 PM CDT' }, local: null,
    neverInReports: false, tentative: false, calendarLayer: 'shows', ...over,
  };
}
function raw(over = {}) {
  return {
    available: true, from: '2026-09-27', to: '2026-10-31', countFrom: '2026-10-01', countTo: '2026-10-31',
    layers: [
      { key: 'shows', on: true, count: 2, connected: true, detail: { holds: 1 } },
      { key: 'press', on: true, count: 0, connected: false, detail: { holds: 0 } },
      { key: 'releases', on: true, count: 1, connected: true, detail: { windows: 1, milestones: 0 } },
      { key: 'posts', on: true, count: 5, connected: true },
    ],
    windows: [{ id: 'w1', accountId: 'kit', releaseRef: 'r1', title: 'Gilded Hour', startDay: '2026-09-25', endDay: '2026-10-23', releaseDay: '2026-10-09' }],
    days: {
      '2026-10-03': { events: [ev('e1', '2026-10-03')], releases: [], windows: [], posts: { count: 0, byAccount: {} } },
      '2026-10-09': { events: [], releases: [{ id: 'r1', accountId: 'kit', title: 'Gilded Hour', day: '2026-10-09' }], windows: [], posts: { count: 0, byAccount: {} } },
      '2026-09-30': { events: [], releases: [], windows: [], posts: { count: 4, byAccount: { kit: 4 } } },
      '2026-10-05': { events: [], releases: [], windows: [], posts: { count: 2, byAccount: { kit: 2 } } },
      '2026-10-23': { events: [ev('hold', '2026-10-23', { tentative: true, accountId: 'max' })], releases: [], windows: [], posts: { count: 0, byAccount: {} } },
      '2026-10-20': { events: [ev('org', '2026-10-20', { accountId: null, type: 'campaign', calendarLayer: 'other', allDay: true, central: { day: '2026-10-20', time: null, label: 'Tue, Oct 20 · All day' } })], releases: [], windows: [], posts: { count: 0, byAccount: {} } },
    },
    ...over,
  };
}

test('U5 adapter: month range is the Sunday-first grid; counts cover the month only', async () => {
  const { monthRange, weekRange, shiftCursor } = await A();
  const m = monthRange('2026-10-14');
  assert.equal(m.from, '2026-09-27');
  assert.equal(m.to, '2026-10-31');
  assert.equal(m.countFrom, '2026-10-01');
  assert.equal(m.countTo, '2026-10-31');
  assert.equal(m.weeks, 5);
  assert.equal(m.title, 'October');
  const w = weekRange('2026-10-01');
  assert.equal(w.from, '2026-09-27');
  assert.equal(w.to, '2026-10-03');
  assert.equal(w.title, 'Sep 27 – Oct 3');
  assert.equal(shiftCursor('month', '2026-10-31', 1), '2026-11-01');
  assert.equal(shiftCursor('week', '2026-10-01', -1), '2026-09-24');
});

test('U5 adapter: a window keeps one lane; the release day sits inside it; caps only on true ends', async () => {
  const { gridVM, monthRange } = await A();
  const g = gridVM(raw(), monthRange(TODAY), { today: TODAY, artists: ARTISTS });
  const lanes = g.weeks.map((w) => w.lanes);
  assert.equal(lanes.length, 5);
  for (const l of lanes.slice(0, 4)) assert.equal(l.length, 1, 'the window touches weeks 1-4 once each');
  assert.equal(lanes[4].length, 0, 'closed before the last week');
  const w1 = lanes[0][0];
  assert.equal(w1.contL, true, 'clipped at the grid start: no opening cap in this week');
  assert.equal(w1.win.capStart, false);
  assert.equal(w1.win.tick != null, true, "today's tick sits in this week");
  const w2 = lanes[1][0];
  assert.equal(w2.outCol, 5, 'Gilded Hour out on the Friday of week 2');
  assert.equal(w2.win.label, true);
  const w4 = lanes[3][0];
  assert.equal(w4.win.capEnd, true);
  assert.match(w1.win.state, /^day 7 of 29 · out in 8 days$/);
});

test('U5 adapter: nothing after today: no post dots on future days', async () => {
  const { gridVM, monthRange } = await A();
  const g = gridVM(raw(), monthRange(TODAY), { today: TODAY, artists: ARTISTS });
  const cell = (d) => g.weeks.flatMap((w) => w.cells).find((c) => c.day === d);
  assert.equal(cell('2026-09-30').posts, 3, 'at most 3 dots');
  assert.equal(cell('2026-09-30').postCount, 4);
  assert.equal(cell('2026-10-05').posts, 0, 'a post stamped in the future draws no dot');
  assert.equal(cell('2026-10-05').future, true);
});

test('U5 adapter: figures say "not connected" only when empty and sourceless; holds are noted, not counted', async () => {
  const { figuresVM } = await A();
  const [rel, shows, press] = figuresVM(raw(), { calendarConnected: true });
  assert.equal(rel.n, 1);
  assert.equal(rel.label, 'release out');
  assert.equal(shows.n, 2);
  assert.equal(shows.holds, 1);
  assert.equal(press.nc, true);
  const withPress = figuresVM(raw({ layers: [{ key: 'press', count: 3, connected: false }] }), { calendarConnected: false });
  assert.equal(withPress[2].nc, false, 'hand-entered press counts with no calendar');
  assert.equal(withPress[2].n, 3);
  assert.equal(withPress[2].handOnly, true);
  assert.equal(withPress[1].n, null, 'a missing layer is unknown, never 0');
});

test('U5 adapter: chips: hold flagged, org events carry no artist, time reads 12-hour', async () => {
  const { gridVM, monthRange } = await A();
  const g = gridVM(raw(), monthRange(TODAY), { today: TODAY, artists: ARTISTS });
  const all = g.weeks.flatMap((w) => w.cells).flatMap((c) => c.chips);
  const hold = all.find((c) => c.id === 'hold');
  assert.equal(hold.hold, true);
  const org = all.find((c) => c.id === 'org');
  assert.equal(org.org, true);
  assert.equal(org.artist, null);
  assert.equal(org.allDay, true);
  const show = all.find((c) => c.id === 'e1');
  assert.equal(show.time, '8:00 PM');
  assert.equal(show.minutes, 20 * 60);
  assert.equal(show.durMin, 120);
});

test('U5 adapter: layers: Personal never remembered on; solo; load args keep org events', async () => {
  const { normalizeLayers, layersToRemember, toggleLayer, loadArgs, monthRange } = await A();
  const stored = { personal: true, show: false, artists: { max: false } };
  const L = normalizeLayers(stored, ARTISTS, { remembered: true });
  assert.equal(L.personal, false);
  assert.equal(L.show, false);
  assert.deepEqual(L.artists, { kit: true, max: false });
  assert.equal(layersToRemember({ ...L, personal: true }).personal, false);
  const solo = toggleLayer(L, 'press', { solo: true });
  assert.deepEqual([solo.show, solo.press, solo.releases, solo.posts, solo.personal], [false, true, false, false, false]);
  const args = loadArgs(L, monthRange(TODAY), ARTISTS);
  assert.deepEqual(args.accountIds, ['kit']);
  assert.ok(args.layers.includes('other'), 'campaign / other always on');
  assert.ok(!args.layers.includes('shows'));
  assert.ok(!args.layers.includes('personal'));
  const all = loadArgs(normalizeLayers(null, ARTISTS), monthRange(TODAY), ARTISTS);
  assert.equal(all.accountIds, undefined, 'every artist on = no filter');
  const kitOnly = toggleLayer(normalizeLayers(null, ARTISTS), 'artist:kit', { solo: true });
  assert.deepEqual(kitOnly.artists, { kit: true, max: false });
});

test('U5 adapter: read status: none / reauth / ok wording', async () => {
  const { readStatusVM } = await A();
  const now = Date.parse('2026-10-01T19:40:00Z');
  assert.equal(readStatusVM({ connected: false }, { nowMs: now }).state, 'none');
  assert.equal(readStatusVM({ connected: true, lastReadAt: '2026-10-01T16:40:00Z' }, { nowMs: now }).label, 'Read 3 hours ago');
  const re = readStatusVM({ connected: true, needsReauth: true, lastReadAt: '2026-09-30T14:12:00Z' }, { nowMs: now });
  assert.equal(re.state, 'reauth');
  assert.equal(re.label, 'Last read yesterday, 9:12 AM');
  assert.equal(readStatusVM({ connected: true }, { nowMs: now, reading: true }).label, 'Reading · showing last known');
});

test('U5 adapter: day list puts releases first; coming up groups from today; per artist never sums', async () => {
  const { dayListVM, comingUpVM, perArtistVM, monthRange } = await A();
  const d = dayListVM(raw(), '2026-10-09', { today: TODAY, artists: ARTISTS });
  assert.equal(d.rels.length, 1);
  assert.equal(d.rels[0].state, 'Release day');
  const cu = comingUpVM(raw(), { today: TODAY, artists: ARTISTS });
  assert.equal(cu.groups[0].label, 'This week');
  assert.equal(cu.groups[0].rows[0].id, 'e1');
  const pa = perArtistVM(raw(), monthRange(TODAY), { artists: ARTISTS });
  assert.equal(pa.length, 2);
  assert.deepEqual([pa[0].releases, pa[0].shows], [1, 1]);
  assert.equal(pa[1].shows, 0, 'a hold is not a show');
});

// ── follower numbers: popover + week strips (one account, never summed) ──
function trend(points, extra = []) {
  return { metrics: { followers: { perPlatform: [
    { platformKey: 'spotify', basePlatform: 'spotify', username: 'K', points: [{ date: '2026-09-30', value: 1 }] },
    { platformKey: 'instagram_2', basePlatform: 'instagram', username: 'second', points: [{ date: '2026-09-30', value: 9 }] },
    { platformKey: 'instagram', basePlatform: 'instagram', username: 'first', points },
    ...extra,
  ] } } };
}

test('v17 U5 numbers: social accounts only, Instagram primary first, handle only with 2+ on a platform', async () => {
  const a = await A();
  const list = a.followerAccounts(trend([]));
  assert.deepEqual(list.map((x) => x.platformKey), ['instagram', 'instagram_2']);
  assert.equal(list[0].handle, '@first');
  const one = a.followerAccounts({ metrics: { followers: { perPlatform: [{ platformKey: 'tiktok', basePlatform: 'tiktok', username: 'solo', points: [] }] } } });
  assert.equal(one[0].handle, '');
  assert.deepEqual(a.followerAccounts(null), []);
});

test('v17 U5 numbers: a missing day stays null, nothing after today, the line breaks at the gap', async () => {
  const a = await A();
  const pts = [{ date: '2026-09-26', value: 1000 }, { date: '2026-09-27', value: 1004 }, { date: '2026-09-29', value: 1010 }, { date: '2026-10-05', value: 99999 }];
  const acct = a.followerAccounts(trend(pts))[0];
  const days = a.dailyValues(acct, '2026-09-26', '2026-10-03', TODAY);
  assert.equal(days.find((d) => d.day === '2026-09-28').v, null);
  assert.ok(days.filter((d) => d.day > TODAY).every((d) => d.future && d.v === null));
  const chip = { artist: { id: 'kit', name: 'Delia Marsh' }, day: '2026-10-03', layer: 'shows' };
  const n = a.popoverNumbersVM(trend(pts), chip, { today: TODAY });
  assert.equal(n.value, '1,010');
  assert.equal(n.valueDay, 'Sep 29');
  assert.match(n.change, /^\+10 since Sep 26$/);
  assert.match(n.pct, /^≈ \+1%$/);
  assert.equal(n.segs.length, 2); // Sep 26-27 joined; Sep 29 alone (a dot), never bridged over Sep 28
  assert.equal(n.segs.filter((sg) => sg.length > 1).length, 1);
  assert.equal(n.dots.length, 1);
  assert.equal(n.missing, 3); // Sep 28, Sep 30, Oct 1
  assert.equal(n.ahead, true);
  assert.equal(n.markLegend, 'Show date');
  // An org event (no artist) shows no numbers.
  assert.equal(a.popoverNumbersVM(trend(pts), { ...chip, artist: null }, { today: TODAY }), null);
});

test('v17 U5 numbers: the y domain spans at least 12.5% of the start value', async () => {
  const a = await A();
  const d = a.honestDomain([2406, 2460], 2406);
  assert.ok(d.hi - d.lo >= 2406 * 0.125 - 1e-9);
  const big = a.honestDomain([100, 300], 100);
  assert.equal(big.lo, 100); assert.equal(big.hi, 300);
});

test('v17 U5 numbers: popover window is the event ±7, or the last 14 days for a far event', async () => {
  const a = await A();
  assert.deepEqual(a.popoverWindow('2026-10-03', TODAY), { from: '2026-09-26', to: '2026-10-10', mark: '2026-10-03' });
  assert.deepEqual(a.popoverWindow('2026-11-20', TODAY), { from: '2026-09-18', to: TODAY, mark: null });
});

test('v17 U5 week strip: value once at the last capture, changes span gaps, future blank', async () => {
  const a = await A();
  const acct = a.followerAccounts(trend([{ date: '2026-09-27', value: 2400 }, { date: '2026-09-29', value: 2402 }, { date: '2026-09-30', value: 2403 }]))[0];
  const days = a.dailyValues(acct, '2026-09-27', '2026-10-03', TODAY);
  const s = a.weekStripVM(acct, days, { today: TODAY });
  const st = s.cells.map((c) => c.state);
  // Today (Oct 1) without a capture yet is 'pending', not a lapse (U5-critic F9).
  assert.deepEqual(st, ['cap', 'gap', 'cap', 'cap', 'pending', 'future', 'future']);
  assert.equal(s.cells[2].change, '+2 · 2 days');
  assert.equal(s.cells[3].value, '2,403');
  assert.equal(s.cells[0].value, '');
  assert.equal(s.since, '+3');
});
