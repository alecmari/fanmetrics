// 1.7 U6 — the event sheet's pure shaping (renderer/social/adapters/event-sheet-adapter.js).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const load = () => import(pathToFileURL(path.join(__dirname, '..', 'renderer/social/adapters/event-sheet-adapter.js')).href);

const google = (over = {}) => ({
  id: 'g1', groupId: 'g1', source: 'google', accountId: 'k', type: 'show', title: 'Dazzle', venue: 'Dazzle', city: 'Denver, CO',
  tz: 'America/Denver', startsAt: '2026-10-09T01:00:00.000Z', localDay: '2026-10-08', centralDay: '2026-10-08', layer: 'main',
  status: 'confirmed', members: [], listings: [], contacts: [],
  provider: { eventId: 'g1', title: 'Delia Marsh @ Dazzle', renamed: true, calendarName: 'Shows', kind: 'shows', htmlLink: 'https://calendar.google.com/x' },
  ...over,
});

test('clockVM: Central is the figure; the local zone is a second track with the difference', async () => {
  const A = await load();
  const c = A.clockVM({ day: '2026-10-16', time: '21:00', tz: 'Europe/Dublin', city: 'Dublin, Ireland', today: '2026-10-04' });
  assert.equal(c.central, '3:00 PM');
  assert.equal(c.local, '9:00 PM');
  assert.equal(c.side, 'Dublin is 6 hours ahead');
  assert.equal(c.count.label, 'in 12 days');
  assert.equal(c.tracks.length, 2);
  const locked = A.clockVM({ day: '2026-10-08', time: '19:00', tz: 'America/Denver', city: 'Denver, CO', today: '2026-10-06', locked: true });
  assert.equal(locked.central, '8:00 PM');
  assert.equal(locked.side, '7:00 PM in Denver · 1 hour behind');
  const central = A.clockVM({ day: '2026-10-08', time: '19:00', tz: 'America/Chicago', today: '2026-10-08' });
  assert.equal(central.side, '');
  assert.equal(central.tracks.length, 1);
  assert.equal(central.count.label, 'today');
  assert.equal(A.clockVM({ day: '2026-10-08', time: '', tz: 'America/Chicago' }), null, 'all day: no clock');
});

test('wallToUtcMs settles across a DST change', async () => {
  const A = await load();
  // Nov 1 2026 is the US fall-back day; 9 PM Central that night is CST (UTC-6).
  assert.equal(new Date(A.wallToUtcMs('2026-11-01', '21:00', 'America/Chicago')).toISOString(), '2026-11-02T03:00:00.000Z');
  assert.equal(new Date(A.wallToUtcMs('2026-10-31', '21:00', 'America/Chicago')).toISOString(), '2026-11-01T02:00:00.000Z');
});

test('dueVM: relative to today; late only when open', async () => {
  const A = await load();
  assert.deepEqual(A.dueVM('2026-10-05', '2026-10-04'), { label: 'Oct 5 · tomorrow', tone: 'soon' });
  assert.deepEqual(A.dueVM('2026-10-03', '2026-10-04'), { label: 'Oct 3 · yesterday', tone: 'late' });
  assert.equal(A.dueVM('2026-09-29', '2026-10-04').label, 'Sep 29 · 5 days late');
  assert.equal(A.dueVM('2026-09-29', '2026-10-04', { done: true }).label, 'Sep 29');
  assert.equal(A.dueVM(null, '2026-10-04').label, 'No date');
});

test('locked parts come from the source, never from the mode (MI1)', async () => {
  const A = await load();
  assert.equal(A.isLocked(google()), true);
  assert.equal(A.isLocked({ source: 'manual', providers: [] }), false);
  // A kept email row with a Google member is still Google-timed.
  assert.equal(A.isLocked({ source: 'email', providers: [{ eventId: 'x' }] }), true);
  const ev = google();
  const d = A.draftFromEvent(ev);
  assert.equal(d.day, '2026-10-08');
  assert.equal(d.time, '19:00');
  const p = A.draftPayload({ ...d, title: 'New title' }, { locked: true });
  for (const k of ['tz', 'allDay', 'startDay', 'endDay', 'localStart', 'localEnd']) assert.equal(k in p, false, `${k} never sent on a Google row`);
  assert.equal(p.title, 'New title');
  const vm = A.sheetVM({ mode: 'existing', data: { event: ev }, draft: d }, { artists: [{ id: 'k', name: 'Delia Marsh' }], today: '2026-10-06' });
  assert.equal(vm.locked, true);
  assert.equal(vm.counts.locked, true);
  assert.equal(vm.counts.note, 'Set by the Shows calendar');
  assert.equal(vm.titleNote, 'Edited here · Google says “Delia Marsh @ Dazzle”');
});

test('draftPayload: a timed new event sends its wall time and zone; no time means all day', async () => {
  const A = await load();
  const d = { ...A.newDraft({ day: '2026-10-16', accountId: 'm' }), title: 'Frost and Feathers · Dublin', time: '21:00', tz: 'Europe/Dublin', venue: '', billedAs: 'Frost and Feathers' };
  const p = A.draftPayload(d);
  assert.equal(p.localStart, '2026-10-16T21:00');
  assert.equal(p.tz, 'Europe/Dublin');
  assert.equal(p.allDay, false);
  assert.equal(p.venue, null, 'empty is null, never ""');
  assert.equal(p.layer, 'main');
  const off = A.draftPayload({ ...d, time: '', allDay: true, counts: false });
  assert.equal(off.allDay, true);
  assert.equal(off.startDay, '2026-10-16');
  assert.equal(off.layer, 'personal');
  assert.equal(A.draftProblem({ ...d, title: '  ' }), 'Give the event a title.');
});

test('tasksVM: suggestions need a click, past ones are not offered, no artist blocks them', async () => {
  const A = await load();
  const templates = [
    { id: 'r', name: 'Send rider', dueDay: '2026-10-02', recurrence: { freq: 'event_offset', offsetDays: -14 } },
    { id: 's', name: 'Confirm set time', dueDay: '2026-10-09', recurrence: { freq: 'event_offset', offsetDays: -7 } },
    { id: 'f', name: 'Post the flyer', dueDay: '2026-10-13', alreadyOn: 'e1', recurrence: { freq: 'event_offset', offsetDays: -3 } },
  ];
  const vm = A.tasksVM({ tasks: [], templates, type: 'show', today: '2026-10-04' });
  assert.deepEqual(vm.suggestions.map((s) => s.id), ['s']);
  assert.equal(vm.suggestions[0].added, false);
  assert.equal(vm.suggestions[0].offset, '1 week before the show');
  assert.equal(vm.list.length, 0, 'nothing added without a click');
  const picked = A.tasksVM({ tasks: [], templates, type: 'show', today: '2026-10-04', isNew: true, picked: ['s'] });
  assert.equal(picked.list.length, 1);
  assert.equal(picked.suggestions[0].added, true);
  assert.equal(A.tasksVM({ templates, type: 'show', today: '2026-10-04', hasArtist: false }).blocked, 'Pick the artist for this event first');
  assert.deepEqual(A.tasksVM({ templates, type: 'press', today: '2026-10-04' }).suggestions, [], 'press takes no show suggestions');
  assert.deepEqual(A.tasksVM({ templates, type: 'show', today: '2026-10-04', hold: true }).suggestions, [], 'a hold takes no suggestions (G3)');
});

test('listingsVM: billed-as names use their artist’s pages; unlisted sort first', async () => {
  const A = await load();
  const pages = { pages: { m: { songkick: 'https://www.songkick.com/artists/1', bandsintown: 'http://bad.example' } }, billedAs: { 'Frost and Feathers': 'm' } };
  const vm = A.listingsVM({ ev: { listings: [{ site: 'songkick', doneAt: '2026-09-25T10:00:00Z' }] }, draft: { accountId: 'k', billedAs: 'Frost and Feathers', listings: {} }, pages });
  assert.deepEqual(vm.rows.map((r) => r.site), ['bandsintown', 'allevents', 'songkick']);
  assert.equal(vm.done, 1);
  const sk = vm.rows.find((r) => r.site === 'songkick');
  assert.equal(sk.meta, 'Listed Sep 25');
  assert.equal(vm.rows.find((r) => r.site === 'bandsintown').url, '', 'a non-https page is never offered');
  const fresh = A.listingsVM({ draft: { accountId: 'k', billedAs: 'Frost and Feathers', listings: {} }, pages });
  assert.equal(fresh.rows.find((r) => r.site === 'songkick').meta, 'Frost and Feathers page · songkick.com');
});

test('menuVM: a Google row never offers Cancel; a member that cannot split yet says which first', async () => {
  const A = await load();
  const ev = google({ members: [
    { id: 'e1', source: 'email', title: 'Re: Oct 3 hold confirmed', mergedAt: '2026-09-18T15:00:00Z', undoable: false, undoFirst: 'e2' },
    { id: 'e2', source: 'manual', title: 'Knuckleheads', mergedAt: '2026-09-20T15:00:00Z', undoable: true, undoFirst: null },
  ] });
  const items = A.menuVM(ev);
  assert.ok(items.some((m) => m.action === 'event-open-google'));
  assert.ok(items.some((m) => m.action === 'event-hide'));
  assert.ok(!items.some((m) => m.action === 'event-cancel'), 'no Cancel on a Google row');
  const e1 = items.find((m) => m.id === 'e1');
  assert.equal(e1.disabled, true);
  assert.equal(e1.meta, 'Split off “Knuckleheads” first');
  assert.equal(items.find((m) => m.id === 'e2').disabled, false);
  const app = A.menuVM({ id: 'a', source: 'manual', status: 'confirmed', members: [] });
  assert.ok(app.some((m) => m.action === 'event-cancel'));
});

test('dupeVM: Google is kept; time is fixed From Google; radios only where the sides differ', async () => {
  const A = await load();
  const g = { id: 'g', groupId: 'g', source: 'google', accountId: 'k', type: 'show', title: 'Delia Marsh @ Knuckleheads', venue: 'Knuckleheads Saloon', city: 'Kansas City, MO', centralDay: '2026-10-03', central: { timeLabel: '8:00 PM CDT' }, notes: 'Doors 7:00.' };
  const m = { id: 'm', groupId: 'm', source: 'email', accountId: 'k', type: 'show', title: 'Knuckleheads Saloon', venue: 'Knuckleheads', city: 'Kansas City, MO', centralDay: '2026-10-03', central: { timeLabel: '7:30 PM CDT' }, notes: 'Rider attached' };
  const vm = A.dupeVM({ mine: m, other: g }, { picks: { title: 'drop' }, extras: { files: { keep: 0, drop: 2, names: 'Rider, Email' }, tasks: { keep: 0, drop: 3 }, contacts: { keep: [], drop: [{ name: 'Dana Ruiz' }] } } });
  assert.equal(vm.keepId, 'g');
  assert.equal(vm.dropId, 'm');
  const row = (f) => vm.rows.find((r) => r.field === f);
  assert.equal(row('time').kind, 'fixed');
  assert.equal(row('time').tag, 'From Google');
  assert.equal(row('time').value, '8:00 PM CT');
  assert.equal(row('title').kind, 'pick');
  assert.equal(row('venue').kind, 'pick');
  assert.equal(row('city').kind, 'fixed', 'same on both sides: no choice');
  assert.equal(row('date').tag, 'Same');
  assert.deepEqual(vm.picks, { title: 'drop' });
  assert.equal(vm.preview.title, 'Knuckleheads Saloon');
  assert.match(vm.preview.line, /2 files · 3 tasks$/);
  assert.ok(vm.combined.some((c) => c.label === 'Files' && c.value === '+2 files'));
});

test('errorCopy maps the engine codes to the sheet’s words', async () => {
  const A = await load();
  assert.equal(A.errorCopy({ ok: false, code: 'E_UNDO_ORDER', undoFirstTitle: '“Knuckleheads”' }), 'Undo “Knuckleheads” first');
  assert.equal(A.errorCopy({ ok: false, code: 'E_PROVIDER_STATUS', error: 'Cancel it in Google Calendar.' }), 'Cancel it in Google Calendar.');
  assert.equal(A.errorCopy({ ok: false, code: 'E_TASK_EXISTS', error: 'That task is already on this event.' }), 'That task is already on this event.');
  assert.equal(A.errorCopy(null), 'That did not save.');
});

test('aroundVM: 15 days, the event ringed, holds never listed', async () => {
  const A = await load();
  const raw = { days: {
    '2026-10-03': { events: [{ id: 'g', groupId: 'g', title: 'Knuckleheads', calendarLayer: 'shows', accountId: 'k' }] },
    '2026-10-06': { events: [{ id: 'h', groupId: 'h', title: 'Hold', calendarLayer: 'shows', tentative: true }] },
    '2026-10-09': { events: [{ id: 'p', groupId: 'p', title: 'KCUR', calendarLayer: 'press', accountId: 'k' }] },
  }, windows: [{ title: 'Gilded Hour', startDay: '2026-09-20', endDay: '2026-10-01' }] };
  const vm = A.aroundVM(raw, { day: '2026-10-03', today: '2026-10-01', eventId: 'g', artists: [{ id: 'k', name: 'Delia Marsh' }] });
  assert.equal(vm.cells.length, 15);
  assert.equal(vm.cells.find((c) => c.self).day, '2026-10-03');
  assert.deepEqual(vm.list.map((r) => r.title), ['This event', 'KCUR']);
  assert.equal(vm.windows[0].start, 0);
  assert.equal(vm.windows[0].span, 6);
});
