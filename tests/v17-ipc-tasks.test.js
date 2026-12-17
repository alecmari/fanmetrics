'use strict';

// U1 (UI-17-BUILD-PLAN §1.1): tasks:* IPC handlers over a real migrated DB.
const test = require('node:test');
const assert = require('node:assert/strict');
const { harness, NOW } = require('./fixtures/v17-ipc-calendar-harness');
const T = require('../electron/v2/write-models/tasks-recurrence');

function task(db, id, body = 'Do it', due = null) {
  db.prepare(`INSERT INTO journal_notes (id, account_id, scope_type, scope_ref, body, pinned, created_at, updated_at, payload_json, kind, due)
              VALUES (?, 'acc-mel', 'artist', NULL, ?, 0, ?, ?, '{}', 'task', ?)`).run(id, body, NOW, NOW, due);
}
const show = (day, extra = {}) => ({
  accountId: 'acc-mel', type: 'show', title: 'Elias at Knuckleheads', venue: 'Knuckleheads', tz: 'America/Chicago',
  localStart: `${day}T20:00`, ...extra,
});

test('U1 tasks: templates -> apply -> for-event -> open -> flagged after a cancel', async () => {
  const h = harness();
  const { EVENTS, TASKS } = h.CHANNELS;
  const ev = (await h.invoke(EVENTS.CREATE, show('2026-11-14'))).event;
  const tpl = T.createTemplate({ name: 'Send rider', scope: 'show', recurrence: { freq: 'event_offset', offsetDays: -14 } }, { db: h.db, now: NOW });
  const list = await h.invoke(TASKS.TEMPLATES, { scope: 'show', eventId: ev.id });
  assert.ok(Array.isArray(list), JSON.stringify(list));
  const mine = list.find((t) => t.id === tpl.id);
  assert.equal(mine.dueDay, '2026-10-31');
  assert.equal(mine.alreadyOn, null);

  const applied = await h.invoke(TASKS.APPLY_TEMPLATES, { eventId: ev.id, templateIds: [tpl.id] });
  assert.equal(applied.ok, true, JSON.stringify(applied));
  assert.equal(applied.created.length, 1);

  const forEvent = await h.invoke(TASKS.FOR_EVENT, { eventId: ev.id });
  assert.equal(forEvent.tasks.length, 1);
  assert.equal(forEvent.tasks[0].due, '2026-10-31');
  assert.equal((await h.invoke(TASKS.OPEN, { accountId: 'acc-mel' })).tasks.length, 1);
  assert.equal((await h.invoke(TASKS.FLAGGED, { accountId: 'acc-mel' })).tasks.length, 0);

  assert.equal((await h.invoke(EVENTS.CANCEL, { id: ev.id })).ok, true);
  const flagged = await h.invoke(TASKS.FLAGGED, { accountId: 'acc-mel' });
  assert.equal(flagged.tasks.length, 1, 'a cancelled show flags its task');
});

test('U1 tasks: an event with no artist cannot take tasks (MI7 wording)', async () => {
  const h = harness();
  const ev = (await h.invoke(h.CHANNELS.EVENTS.CREATE, show('2026-11-14', { accountId: null }))).event;
  const tpl = T.createTemplate({ name: 'Send rider', scope: 'show', recurrence: { freq: 'event_offset', offsetDays: -14 } }, { db: h.db, now: NOW });
  const out = await h.invoke(h.CHANNELS.TASKS.APPLY_TEMPLATES, { eventId: ev.id, templateIds: [tpl.id] });
  assert.deepEqual([out.ok, out.error], [false, 'Pick the artist for this event first.']);
});

test('U1 tasks: set-meta and end-series; E_TASK_REPEATS is answered with its message', async () => {
  const h = harness();
  const { TASKS, EVENTS } = h.CHANNELS;
  task(h.db, 'n1', 'Post the weekly recap', '2026-10-05');
  const m = await h.invoke(TASKS.SET_META, { noteId: 'n1', assigneeRole: 'assistant', recurrence: { freq: 'weekly', byDay: 1 } });
  assert.equal(m.ok, true, JSON.stringify(m));
  const ev = (await h.invoke(EVENTS.CREATE, show('2026-11-14'))).event;
  const bad = await h.invoke(TASKS.SET_META, { noteId: 'n1', eventId: ev.id, offsetDays: -3 });
  assert.equal(bad.ok, false);
  assert.equal(bad.code, 'E_TASK_REPEATS');
  assert.equal(typeof bad.error, 'string');
  const end = await h.invoke(TASKS.END_SERIES, { seriesNoteId: 'n1', untilDay: '2026-12-31' });
  assert.equal(end.ok, true);
  assert.equal(end.untilDay, '2026-12-31');
});

test('U1 tasks: bad arguments answer E_INVALID', async () => {
  const h = harness();
  const { TASKS } = h.CHANNELS;
  for (const [ch, p] of [
    [TASKS.APPLY_TEMPLATES, { eventId: 'e', templateIds: [] }],
    [TASKS.APPLY_TEMPLATES, { eventId: 'e', templateIds: 'x' }],
    [TASKS.OPEN, { fromDay: '2026-13-01' }],
    [TASKS.OPEN, { fromDay: '2026-10-05', throughDay: '2026-10-01' }],
    [TASKS.SET_META, { noteId: 'n1', offsetDays: 9999 }],
    [TASKS.FOR_EVENT, {}],
    [TASKS.TEMPLATES, { scope: 'DROP TABLE' }],
  ]) {
    const out = await h.invoke(ch, p);
    assert.equal(out.code, 'E_INVALID', `${ch} ${JSON.stringify(p)}`);
  }
});

// Critic U1-C1-M1 repro: a Google hold takes no tasks until confirmed (G3 default no).
test('U1 tasks (rev2): a hold gets no template suggestions and refuses apply-templates', async () => {
  const cal = require('../electron/v2/write-models/calendar-sync');
  const h = harness();
  const { EVENTS, TASKS } = h.CHANNELS;
  const ctx = { db: h.db, now: NOW };
  const src = cal.upsertSource({ accountEmail: 'boss@example.com', calendarId: 'shows@group', kind: 'shows', accountId: 'acc-mel' }, ctx).source;
  const item = (status) => ({
    id: 'hold-1', status, etag: `"${status}"`, summary: 'HOLD Knuckleheads',
    start: { dateTime: '2026-11-14T20:00:00-06:00' }, end: { dateTime: '2026-11-14T22:00:00-06:00' },
  });
  cal.applyProviderEvents({ sourceId: src.id, items: [item('tentative')] }, ctx);
  const hold = (await h.invoke(EVENTS.LIST, { from: '2026-11-01', to: '2026-11-30' })).events[0];
  assert.equal(hold.tentative, true);
  const tpl = T.createTemplate({ name: 'Send rider', scope: 'show', recurrence: { freq: 'event_offset', offsetDays: -14 } }, ctx);
  assert.deepEqual(await h.invoke(TASKS.TEMPLATES, { scope: 'show', eventId: hold.id }), []);
  const out = await h.invoke(TASKS.APPLY_TEMPLATES, { eventId: hold.id, templateIds: [tpl.id] });
  assert.deepEqual(out, { ok: false, code: 'E_INVALID', error: 'A hold takes tasks once it is confirmed.' });
  assert.equal((await h.invoke(TASKS.FOR_EVENT, { eventId: hold.id })).tasks.length, 0);
  assert.equal((await h.invoke(TASKS.OPEN, { accountId: 'acc-mel' })).tasks.length, 0, 'no Needs-you work from a hold');
  // Confirmed in Google: the same event takes tasks.
  cal.applyProviderEvents({ sourceId: src.id, items: [item('confirmed')] }, ctx);
  assert.ok((await h.invoke(TASKS.TEMPLATES, { scope: 'show', eventId: hold.id })).some((t) => t.id === tpl.id));
  assert.equal((await h.invoke(TASKS.APPLY_TEMPLATES, { eventId: hold.id, templateIds: [tpl.id] })).ok, true);
});
