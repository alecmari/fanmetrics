// 1.7 U6 — the event sheet renderer (renderer/social/overlays/event-sheet/**).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const root = path.join(__dirname, '..', 'renderer/social');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const ARTISTS = [{ id: 'm', name: 'Elias Thorne' }, { id: 'k', name: 'Delia Marsh' }];
const EVIL = '<img src=x onerror=alert(1)>';

function googleEvent(over = {}) {
  const provider = { eventId: 'g1', title: EVIL, rawTitle: EVIL, notes: EVIL, renamed: true, calendarName: `Shows ${EVIL}`, kind: 'shows', htmlLink: 'https://calendar.google.com/x', guessed: true };
  return {
    id: 'g1', groupId: 'g1', source: 'google', accountId: 'k', type: 'show', title: `Dazzle ${EVIL}`, venue: EVIL, city: 'Denver, CO',
    notes: EVIL, tz: 'America/Denver', startsAt: '2026-10-09T01:00:00.000Z', localDay: '2026-10-08', centralDay: '2026-10-08',
    layer: 'main', status: 'confirmed', members: [{ id: 'e1', source: 'email', title: EVIL, undoable: true, undoFirst: null }],
    listings: [], contacts: [{ id: 'c1', name: EVIL, email: 'a@b.co', org: EVIL }], mergedNotes: [],
    provider, providers: [provider], ...over,
  };
}

async function render(es, state = {}) {
  const A = await imp('adapters/event-sheet-adapter.js');
  const { renderEventSheetOverlay } = await imp('overlays/event-sheet/index.js');
  if (es && es.data && es.data.event && !es.draft) es.draft = A.draftFromEvent(es.data.event);
  return renderEventSheetOverlay({ workspace: { artists: ARTISTS }, eventSheet: es, ...state });
}

test('closed: nothing is drawn', async () => {
  const { renderEventSheetOverlay } = await imp('overlays/event-sheet/index.js');
  assert.equal(renderEventSheetOverlay({ eventSheet: null }), '');
});

test('Google titles, notes, contacts and calendar names render inert (escaped)', async () => {
  const html = await render({ mode: 'existing', id: 'g1', eventId: 'g1', status: 'ready', menuOpen: true, data: { event: googleEvent(), tasks: [], templates: [], pairs: [] } });
  assert.ok(!html.includes('<img'), 'no raw tag from Google text');
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('a Google row: locked summary, no time inputs, no Cancel', async () => {
  const html = await render({ mode: 'existing', id: 'g1', eventId: 'g1', status: 'ready', menuOpen: true, data: { event: googleEvent({ title: 'Dazzle', members: [] }), tasks: [], templates: [], pairs: [] } });
  assert.match(html, /class="evs-sum"/);
  assert.match(html, /Date, time and cancelling follow Google/);
  assert.ok(!html.includes('id="evs-time"'), 'time is not editable');
  assert.ok(!html.includes('id="evs-tz"'), 'zone is not editable');
  assert.ok(!html.includes('data-action="event-cancel"'), 'never a Cancel on a Google row');
  assert.match(html, /data-action="event-open-google"/);
  assert.match(html, /data-action="event-count"[^>]*disabled/);
  assert.match(html, /8:00 PM/);
  assert.match(html, /7:00 PM in Denver · 1 hour behind/);
});

test('the same mode on an app row is editable (lock follows the source, not the mode)', async () => {
  const ev = googleEvent({ source: 'manual', provider: null, providers: [], members: [], title: 'House show' });
  const html = await render({ mode: 'existing', id: 'g1', eventId: 'g1', status: 'ready', menuOpen: true, data: { event: ev, tasks: [], templates: [], pairs: [] } });
  assert.ok(html.includes('id="evs-time"'));
  assert.ok(!html.includes('class="evs-sum"'));
  assert.match(html, /data-action="event-cancel"/);
});

test('new sheet: type tiles, suggestions as buttons, nothing added without a click', async () => {
  const A = await imp('adapters/event-sheet-adapter.js');
  const draft = { ...A.newDraft({ day: '2099-12-16', accountId: 'm' }), title: 'Frost and Feathers · Dublin' };
  const html = await render({ mode: 'new', status: 'ready', draft, data: { templates: [{ id: 's', name: 'Confirm set time', dueDay: '2099-12-09', recurrence: { freq: 'event_offset', offsetDays: -7 } }] } });
  assert.match(html, /New event/);
  assert.equal((html.match(/data-action="event-type"/g) || []).length, 6);
  assert.match(html, /data-action="event-task-suggest" data-template-id="s"/);
  assert.ok(!html.includes('class="evs-tasks"'), 'no task row until clicked');
  assert.match(html, /Add event/);
  assert.match(html, /Only on this Mac/);
});

test('pending pair: banner with Not the same / Compare; the merge sheet only offers real choices', async () => {
  const ev = googleEvent({ title: 'Knuckleheads Saloon', venue: 'Knuckleheads Saloon', central: { timeLabel: '8:00 PM CDT' }, members: [] });
  const other = { id: 'm1', groupId: 'm1', source: 'email', accountId: 'k', type: 'show', title: 'Re: Oct 3 hold confirmed', venue: 'Knuckleheads', city: 'Denver, CO', centralDay: '2026-10-08', central: { timeLabel: '8:00 PM CDT' } };
  const pairs = [{ day: '2026-10-08', a: { ...ev }, b: other }];
  const es = { mode: 'existing', id: 'g1', eventId: 'g1', status: 'ready', data: { event: ev, tasks: [], templates: [], pairs } };
  const html = await render(es);
  assert.match(html, /Same show as a booking email\?/);
  assert.match(html, /data-action="event-dupe-not"/);
  assert.match(html, /data-action="event-dupe-compare"/);
  es.view = 'dupe';
  es.dupeExtras = { files: { keep: 0, drop: 2 }, tasks: { keep: 0, drop: 3 }, contacts: { keep: [], drop: [] } };
  const dupe = await render(es);
  assert.match(dupe, /Same show twice\?/);
  assert.match(dupe, /From Google/);
  assert.match(dupe, /data-field="title"/);
  assert.match(dupe, /data-field="venue"/);
  assert.ok(!dupe.includes('data-field="city"'), 'same city: no radio');
  assert.ok(!dupe.includes('data-field="time"'), 'time is never picked against Google');
  assert.match(dupe, /Merge into one/);
  assert.match(dupe, /Decide later/);
});
