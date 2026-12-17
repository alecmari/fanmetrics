'use strict';

// optimize-16 w1a (2026-09-25) · unit 1.4 — the Journal Inspector dock
// (DESIGN-1.6 §5.11 / §1.7): notes AND tasks, scope chips prefilled from the
// screen, filters, the openJournalFor door, the chart marker feed, and the
// one-time move of the old Today task list.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');

let A; let V; let H; let P;
test.before(async () => {
  A = await import(url('screens/journal/adapter.js'));
  V = await import(url('screens/journal/view.js'));
  H = await import(url('screens/journal/handlers.js'));
  P = await import(url('screens/today/persistence.js'));
});

// Noon Central on Sep 25, 2026.
const NOW = Date.parse('2026-09-25T17:00:00.000Z');

function entry(over = {}) {
  return {
    id: over.id || 'e1', accountId: 'acct-1', kind: 'note', scopeType: 'artist', scopeRef: null, scopeLabel: '',
    scopeMissing: false, body: 'Words.', pinned: false, createdAt: '2026-09-24T15:00:00.000Z',
    updatedAt: '2026-09-24T15:00:00.000Z', due: null, doneAt: null, doneAtBasis: null, origin: null, legacyId: null,
    ...over,
  };
}

// ── list model ──────────────────────────────────────────────────────────────

test('sections: open tasks first (due first, overdue said in words), pinned, notes by day, done last', () => {
  const s = A.buildSections([
    entry({ id: 'n-old', createdAt: '2026-09-16T23:10:00.000Z' }),
    entry({ id: 'n-pin', pinned: true, createdAt: '2026-09-22T15:02:00.000Z' }),
    entry({ id: 'n-yday', createdAt: '2026-09-24T18:12:00.000Z' }),
    entry({ id: 't-late', kind: 'task', due: '2026-09-22' }),
    entry({ id: 't-today', kind: 'task', due: '2026-09-25' }),
    entry({ id: 't-next', kind: 'task', due: '2026-09-30' }),
    entry({ id: 't-none', kind: 'task' }),
    entry({ id: 't-done', kind: 'task', doneAt: '2026-09-25T09:00:00.000Z', doneAtBasis: 'marked' }),
    entry({ id: 't-moved', kind: 'task', doneAt: '2026-09-25T08:20:00.000Z', doneAtBasis: 'moved', origin: 'today-tasks' }),
  ], {}, NOW);
  assert.deepEqual(s.todo.map((n) => n.id), ['t-late', 't-today', 't-next', 't-none']);
  assert.deepEqual(s.todo.map((n) => n.dueState), ['overdue', 'today', 'upcoming', null]);
  assert.equal(s.todo[0].dueLabel, 'Overdue · was due Sep 22');
  assert.equal(s.todo[1].dueLabel, 'Due today');
  assert.equal(s.todo[2].dueLabel, 'Due Sep 30');
  assert.deepEqual(s.pinned.map((n) => n.id), ['n-pin']);
  assert.deepEqual(s.days.map((g) => [g.label, g.entries.map((n) => n.id)]), [['Yesterday', ['n-yday']], ['Sep 16', ['n-old']]]);
  assert.deepEqual(s.done.map((n) => n.id), ['t-done', 't-moved']);
  assert.equal(s.done[0].doneLabel, 'Done Sep 25');
  assert.equal(s.done[1].doneLabel, 'Done by Sep 25', 'a moved task never claims the moment it was done');
  assert.equal(s.done[1].originText, "Moved from Today's task list");
});

test('filters: kind and scope, and a filter that matches nothing is not "no notes"', () => {
  const notes = [
    entry({ id: 'a' }),
    entry({ id: 'r', scopeType: 'release', scopeRef: 'rel-1', scopeLabel: 'September' }),
    entry({ id: 't', kind: 'task', scopeType: 'post', scopeRef: '1650', scopeLabel: 'Instagram post · shows' }),
  ];
  assert.deepEqual(A.buildSections(notes, { kind: 'task' }, NOW).todo.map((n) => n.id), ['t']);
  const rel = A.buildSections(notes, { scope: 'release:rel-1' }, NOW);
  assert.equal(rel.shown, 1);
  assert.equal(rel.days[0].entries[0].scopeText, 'Release · September');
  const none = A.buildSections(notes, { kind: 'note', scope: 'post' }, NOW);
  assert.equal(none.total, 3);
  assert.equal(none.shown, 0);
  const html = V.renderJournalPanel({ state: 'ready', provenance: 'local', notes, sections: none, filter: { kind: 'note', scope: 'post' }, composer: { open: false } }, { covering: false });
  assert.match(html, /Nothing here matches this filter\./);
  assert.match(html, /data-action="journal-filter-reset"/);
  assert.doesNotMatch(html, /No notes yet/);
});

// ── composer ────────────────────────────────────────────────────────────────

test('composer: Note | Task, and the scope chips are prefilled from the screen (post page → Post)', () => {
  const ctx = {
    activeArtistId: 'acct-1', route: 'post-detail', currentPostId: 1650,
    postDetailPage: { id: 1650, caption: 'we got some shows coming up', platformName: 'Instagram' },
    workspace: { artists: [{ id: 'acct-1', name: 'Elias Thorne' }] },
    discography: { releases: [{ id: 'rel-1', title: 'September' }] },
  };
  const c = A.composerModel(ctx, NOW);
  assert.equal(c.kind, 'note');
  assert.equal(c.scopeKey, 'post:1650');
  // 2026-09-25 optimize-16 w1a fix round: Post is a menu on every screen
  // (Artist · Release▾ · Post▾ · Date); the post page's post leads that menu.
  assert.deepEqual(c.chips.map((x) => [x.key, x.label, x.selected]), [
    ['artist', 'Elias Thorne', false], ['date', 'Date', false],
  ]);
  assert.equal(c.postKey, 'post:1650');
  assert.deepEqual(c.posts[0], { key: 'post:1650', label: 'we got some shows coming up' });
  assert.deepEqual(c.releases.map((r) => r.key), ['release:rel-1']);
  assert.equal(c.date, '2026-09-25', 'the date field defaults to today (Central)');
  const task = A.composerModel({ ...ctx, journalDraft: { accountId: 'acct-1', kind: 'task', due: '2026-10-02' } }, NOW);
  assert.equal(task.saveLabel, 'Add task');
  assert.equal(task.due, '2026-10-02');
  const html = V.renderJournalPanel({ state: 'ready', provenance: 'local', notes: [], sections: A.buildSections([], {}, NOW), composer: { ...task, open: true } }, { covering: false });
  assert.match(html, /role="radiogroup" aria-label="Kind"/);
  assert.match(html, /data-kind="task"[^>]*>Task</);
  assert.match(html, /id="jr-composer-due"/);
  assert.match(html, /data-action="journal-draft-release"/);
  // 2026-09-25 optimize-16 w1a fix round: the chosen post shows in the Post menu.
  assert.match(html, /<option value="post:1650" selected>we got some shows coming up<\/option>/);
});

test('handlers: create sends a task with its due day through the existing channel', async () => {
  const calls = [];
  const prev = globalThis.window;
  globalThis.window = { api: { v2: { journal: {
    create: async (id, p) => { calls.push(['create', id, p]); return { ok: true, note: {} }; },
    list: async () => ({ notes: [], generatedAt: 'x' }),
  } } } };
  try {
    A._resetJournalCache();
    const ctx = { activeArtistId: 'acct-1', journalOpen: true, _render() {},
      journalDraft: { accountId: 'acct-1', kind: 'task', body: ' Call the venue ', due: '2026-10-02', scopeKey: 'date', date: '2026-10-01' } };
    await H.actions['journal-create']({ dataset: {} }, ctx, 'click');
    assert.deepEqual(calls[0], ['create', 'acct-1', { body: 'Call the venue', scopeType: 'date', scopeRef: '2026-10-01', kind: 'task', due: '2026-10-02' }]);
    assert.equal(ctx.journalComposerOpen, false, 'the composer folds away after a save');
    assert.equal(ctx.journalDraft.kind, 'task', 'the kind stays for the next entry');
  } finally {
    globalThis.window = prev;
  }
});

test('handlers: the check circle flips done from its own aria-checked state', async () => {
  const calls = [];
  const prev = globalThis.window;
  globalThis.window = { api: { v2: { journal: {
    update: async (id, nid, patch) => { calls.push([nid, patch]); return { ok: true }; },
    list: async () => ({ notes: [], generatedAt: 'x' }),
  } } } };
  try {
    const ctx = { activeArtistId: 'acct-1', _render() {} };
    const btn = (checked) => ({ dataset: { noteId: 'n1' }, getAttribute: (k) => (k === 'aria-checked' ? String(checked) : null) });
    await H.actions['journal-task-toggle'](btn(false), ctx, 'click');
    await H.actions['journal-task-toggle'](btn(true), ctx, 'click');
    assert.deepEqual(calls, [['n1', { done: true }], ['n1', { done: false }]]);
  } finally {
    globalThis.window = prev;
  }
});

// ── the door ────────────────────────────────────────────────────────────────

test('openJournalFor(scope): opens the dock composing for that scope; no artist → false', () => {
  let renders = 0;
  const ctx = { activeArtistId: 'acct-1', _render: () => { renders += 1; } };
  assert.equal(A.openJournalFor({ type: 'release', ref: 'rel-9', label: 'Aurora', kind: 'task' }, ctx), true);
  assert.equal(ctx.journalOpen, true);
  assert.equal(ctx.journalComposerOpen, true);
  assert.equal(renders, 1);
  const c = A.composerModel(ctx, NOW);
  assert.equal(c.kind, 'task');
  assert.equal(c.scopeKey, 'release:rel-9');
  assert.equal(c.releases[0].label, 'Aurora', 'a release the discography did not load is still offered with its label');
  A.openJournalFor({ type: 'date', ref: '2026-09-21' }, ctx);
  assert.deepEqual([A.composerModel(ctx, NOW).scopeKey, A.composerModel(ctx, NOW).date], ['date', '2026-09-21']);
  A.openJournalFor({ type: 'post', ref: 1650, label: 'Instagram post · shows' }, ctx);
  // 2026-09-25 optimize-16 w1a fix round: a post scope is chosen in the Post menu.
  const cp = A.composerModel(ctx, NOW);
  assert.equal(cp.postKey, 'post:1650');
  assert.equal(cp.posts.find((x) => x.key === cp.postKey).label, 'Instagram post · shows');
  assert.equal(A.openJournalFor({ type: 'artist' }, { _render() {} }), false);
  // The default ctx is the one the dock last rendered with.
  const app = { activeArtistId: 'acct-2', _render() {} };
  A.loadJournalVM(app, { noFetch: true, now: NOW });
  assert.equal(A.openJournalFor({ type: 'artist' }), true);
  assert.equal(app.journalOpen, true);
});

test('journalDoorAttrs: the same door as escaped button attributes, routed by journal-open-for', () => {
  const attrs = V.journalDoorAttrs({ type: 'release', ref: 'rel"9', label: '<b>Aurora</b>', kind: 'note' });
  assert.match(attrs, /data-action="journal-open-for" data-journal-scope="release"/);
  assert.match(attrs, /data-journal-ref="rel&quot;9"/);
  assert.match(attrs, /data-journal-label="&lt;b&gt;Aurora&lt;\/b&gt;"/);
  assert.equal(V.journalDoorAttrs({ type: 'nope' }).includes('data-journal-scope="artist"'), true);
  const ctx = { activeArtistId: 'acct-1', _render() {} };
  H.actions['journal-open-for']({ dataset: { journalScope: 'post', journalRef: '12', journalLabel: 'A post' } }, ctx, 'click');
  assert.equal(A.composerModel(ctx, NOW).scopeKey, 'post:12');
});

// ── the marker feed ─────────────────────────────────────────────────────────

test('marker feed: date notes everywhere, release/post notes only on their own chart, tasks and artist notes never', () => {
  const notes = [
    entry({ id: 'd', scopeType: 'date', scopeRef: '2026-09-16', body: 'facebook reaction went up\nsecond line' }),
    entry({ id: 'r', scopeType: 'release', scopeRef: 'rel-1', createdAt: '2026-09-24T18:12:00.000Z', body: 'Pitch in' }),
    entry({ id: 'p', scopeType: 'post', scopeRef: '1650', createdAt: '2026-09-20T03:00:00.000Z', body: 'Reply later' }),
    entry({ id: 'a', body: 'artist-wide thought' }),
    entry({ id: 't', kind: 'task', scopeType: 'date', scopeRef: '2026-09-18', body: 'a to-do' }),
    entry({ id: 'gone', scopeType: 'release', scopeRef: 'rel-0', scopeMissing: true }),
  ];
  const artist = A.journalMarkerNotes(notes);
  assert.deepEqual(artist.map((m) => [m.noteId, m.date, m.label, m.initial]), [['d', '2026-09-16', 'facebook reaction went up', 'F']]);
  assert.deepEqual(A.journalMarkerNotes(notes, { scope: { type: 'release', ref: 'rel-1' } }).map((m) => m.noteId), ['d', 'r']);
  // An instant is placed on its Central day (Sep 20 03:00Z is Sep 19 in Central).
  assert.deepEqual(A.journalMarkerNotes(notes, { scope: { type: 'post', ref: '1650' } }).map((m) => [m.noteId, m.date]), [['d', '2026-09-16'], ['p', '2026-09-19']]);
  assert.deepEqual(A.journalMarkerNotes(notes, { from: '2026-09-17' }), []);
  assert.ok(artist.every((m) => m.kind === 'note'));
});

test('marker feed: a failed read is "not read" (null for markersFor), a cached read peeks synchronously', async () => {
  // 2026-09-25 optimize-16 w1ai-b: the feed also reports `truncated`.
  assert.deepEqual(await A.loadJournalMarkerFeed('acct-1', {}, { list: async () => { throw new Error('down'); } }), { read: false, notes: [], truncated: false });
  const ok = await A.loadJournalMarkerFeed('acct-1', {}, { list: async () => ({ generatedAt: 'x', notes: [entry({ scopeType: 'date', scopeRef: '2026-09-01' })] }) });
  assert.equal(ok.read, true);
  assert.equal(ok.notes.length, 1);
  A._resetJournalCache();
  assert.equal(A.peekJournalMarkerFeed('acct-1'), null);
  A._seedJournalCache('acct-1', { generatedAt: 'x', notes: [entry({ scopeType: 'date', scopeRef: '2026-09-02' })] });
  assert.deepEqual(A.peekJournalMarkerFeed('acct-1').map((m) => m.date), ['2026-09-02']);
  assert.equal(A.peekJournalMarkerFeed('acct-2'), null);
});

// ── the one-time move of the Today task list ───────────────────────────────

function memStorage(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: (k) => { m.delete(k); },
    _m: m,
  };
}
function storeApi({ failOn = null } = {}) {
  const rows = new Map(); // legacyId → row (the write model's own dedupe)
  return {
    rows,
    create: async (accountId, p) => {
      if (failOn && p.body === failOn) return { error: 'boom' };
      if (!rows.has(p.legacyId)) rows.set(p.legacyId, { accountId, ...p });
      return { ok: true };
    },
  };
}

test('move: the Today key base is mirrored exactly', () => {
  assert.equal(A.TODAY_TASK_KEY_BASE, P.TASK_KEY_BASE);
});

test('move: every task becomes a journal task once; the old key is cleared only after a verbatim copy is kept', async () => {
  const raw = JSON.stringify([{ id: 't1', text: 'Call venue', done: false }, { id: 't2', text: 'Send stems', done: true }, { id: 't3', text: '   ', done: false }]);
  const storage = memStorage({ 'today.tasks.v1.acct-1': raw });
  const api = storeApi();
  const r = await A.moveTodayTasks('acct-1', { storage, api, now: NOW });
  assert.deepEqual(r, { status: 'moved', moved: 2, skipped: 1, failed: 0 });
  assert.deepEqual([...api.rows.values()].map((x) => [x.body, x.kind, x.done, x.origin]), [
    ['Call venue', 'task', false, 'today-tasks'], ['Send stems', 'task', true, 'today-tasks'],
  ]);
  assert.equal(storage.getItem('today.tasks.v1.acct-1'), null);
  const copy = JSON.parse(storage.getItem('journal.todayTasksMoved.v1.acct-1'));
  assert.equal(copy.lists[0].raw, raw, 'the owner\'s list is kept byte for byte');
  // Idempotent: the board re-writes the same list (an open Today screen) → no duplicates.
  storage.setItem('today.tasks.v1.acct-1', raw);
  await A.moveTodayTasks('acct-1', { storage, api, now: NOW });
  assert.equal(api.rows.size, 2);
  // A reused id with different words is a different task.
  storage.setItem('today.tasks.v1.acct-1', JSON.stringify([{ id: 't1', text: 'A new first task', done: false }]));
  await A.moveTodayTasks('acct-1', { storage, api, now: NOW });
  assert.equal(api.rows.size, 3);
  assert.equal(JSON.parse(storage.getItem('journal.todayTasksMoved.v1.acct-1')).lists.length, 3);
});

test('move: non-destructive — a failed write, an unreadable list or no store leaves the old key as it was', async () => {
  const raw = JSON.stringify([{ id: 't1', text: 'ok', done: false }, { id: 't2', text: 'bad', done: false }]);
  const storage = memStorage({ 'today.tasks.v1.acct-1': raw, 'today.tasks.v1.acct-2': '{not json', 'today.tasks.v1.acct-3': raw });
  assert.equal((await A.moveTodayTasks('acct-1', { storage, api: storeApi({ failOn: 'bad' }) })).status, 'partial');
  assert.equal(storage.getItem('today.tasks.v1.acct-1'), raw);
  assert.equal(storage.getItem('journal.todayTasksMoved.v1.acct-1'), null);
  assert.equal((await A.moveTodayTasks('acct-2', { storage, api: storeApi() })).status, 'unreadable');
  assert.equal(storage.getItem('today.tasks.v1.acct-2'), '{not json');
  assert.equal((await A.moveTodayTasks('acct-3', { storage, api: null })).status, 'unavailable');
  assert.equal(storage.getItem('today.tasks.v1.acct-3'), raw);
  assert.equal((await A.moveTodayTasks('acct-9', { storage, api: storeApi() })).status, 'none');
  assert.equal(A.taskFingerprint('Call venue'), A.taskFingerprint('Call venue'));
  assert.notEqual(A.taskFingerprint('Call venue'), A.taskFingerprint('Call venue!'));
});

test('move: runs after the first good read of an artist, once per session, and re-reads when it moved something', async () => {
  const prevW = globalThis.window;
  const prevLs = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const storage = memStorage({ 'today.tasks.v1.acct-1': JSON.stringify([{ id: 't1', text: 'Call venue', done: false }]) });
  Object.defineProperty(globalThis, 'localStorage', { value: storage, configurable: true, writable: true });
  let lists = 0; let creates = 0;
  globalThis.window = { api: { v2: { journal: {
    list: async () => { lists += 1; return { generatedAt: 'x', notes: [] }; },
    create: async () => { creates += 1; return { ok: true }; },
  } } } };
  try {
    A._resetJournalCache();
    const ctx = { activeArtistId: 'acct-1', _render() {} };
    await A.refreshJournal(ctx);
    assert.equal(creates, 1);
    assert.equal(lists, 2, 'one read, the move, one re-read');
    storage.setItem('today.tasks.v1.acct-1', JSON.stringify([{ id: 't2', text: 'Later', done: false }]));
    await A.refreshJournal(ctx);
    assert.equal(creates, 1, 'once per artist per session');
  } finally {
    globalThis.window = prevW;
    if (prevLs) Object.defineProperty(globalThis, 'localStorage', prevLs); else delete globalThis.localStorage;
  }
});

// ── view and CSS contracts ─────────────────────────────────────────────────

test('view: said once, no badge source, tasks are checkboxes with words, every string escaped, no inline handlers', () => {
  A._resetJournalCache();
  A._seedJournalCache('acct-1', { generatedAt: 'x', notes: [
    entry({ id: 't1', kind: 'task', due: '2026-09-22', body: '<img src=x onerror=alert(1)>' }),
    entry({ id: 'n1', scopeType: 'release', scopeRef: 'rel-1', scopeLabel: '"Aurora"&' }),
  ] });
  const vm = A.loadJournalVM({ activeArtistId: 'acct-1', journalOpen: true }, { noFetch: true, now: NOW });
  assert.equal('unread' in vm, false);
  const html = V.renderJournalPanel(vm, { covering: false });
  assert.equal((html.match(/On this Mac · not shared with your team/g) || []).length, 1);
  assert.match(html, /role="checkbox" aria-checked="false" data-action="journal-task-toggle" data-note-id="t1"/);
  assert.match(html, /Overdue · was due Sep 22/);
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /Release · &quot;Aurora&quot;&amp;/);
  // Escaped body text may contain "onerror=" inside an aria-label; an emitted
  // handler attribute would be quoted.
  assert.doesNotMatch(html, /\son[a-z]+="/i, 'no inline handler attribute');
  assert.doesNotMatch(html, /TODO\(|unread/i, "no stale TODO, no unread badge");
});

test('30-journal.css: opaque inspector, push ≥1600 and overlay below, 12px floor, no uppercase, no glass', () => {
  const css = read('styles/30-journal.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(css, /\.jr-panel \{[^}]*background: var\(--sf-overlay\)/);
  assert.match(css, /@media \(min-width: 901px\) and \(max-width: 1599\.98px\) \{[\s\S]*?\.jr-panel \{[^}]*position: absolute/);
  assert.doesNotMatch(css, /backdrop-filter|\.lg\b|lg__content/);
  assert.doesNotMatch(css, /text-transform:\s*uppercase/);
  assert.doesNotMatch(css, /--fs-meta|--fs-stamp|--fs-kicker|--font-mono|--font-display/, 'no sub-12px type, no mono, no Fraunces');
  for (const m of css.matchAll(/font-size:\s*(\d+(?:\.\d+)?)px/g)) assert.ok(Number(m[1]) >= 12, `font-size ${m[1]}px is below the 12px floor`);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css), 'no raw hex');
});
