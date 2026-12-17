'use strict';

// UNIT 9, bucket J — the docked Journal panel (screens/journal/**,
// core/dev-switch.js, and the shell wiring that mounts it).
//
// Coverage (rewritten 2026-09-24 optimize-16 U10 — the Journal keeps real
// notes now, migration 056; the U9 fixture-shape tests were retired with the
// stub they pinned):
//   - dev switch: honest defaults with no window/localStorage; opts leg.
//   - adapter: no-artist / loading / ready / error states; notes never cross
//     artists; a failed read is never "no notes"; composer scope defaults
//     (artist, or the open release); the chart-annotation range read.
//   - view: every state's grammar; the honest empty line; scope chips (live
//     release deep link vs removed-ref label); edit/confirm rows; XSS proof on
//     every user string; no inline on*; the NON-modal dock contract.
//   - handlers: drafts in memory without per-keystroke renders; create/pin/
//     edit/delete go through window.api.v2.journal and re-read the list;
//     two-click delete.
//   - shell: `.shell-body` always renders; the dock is a SIBLING of <main>
//     inside it; aria-expanded.
//   - source pins: applyRouteAndClearState must NOT clear journalOpen (U9-R2);
//     no Journal state is persisted; the CSS partial keeps the dock
//     hairline-not-elevated.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');

function rendererUrl(rel) {
  return 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
}
function readRenderer(rel) {
  return fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');
}

let devFlag, devScreen, DEV_SCREENS;
let loadJournalVM, EMPTY_VM, _resetJournalCache, _seedJournalCache, shapeListResult, normalizeNote,
  composerModel, scopeFromKey, fetchJournalNotesForRange, buildSections;
let renderJournalPanel;
let actions;
let renderShell;
let buildNavIndex, COMMAND_ENTRIES;

test.before(async () => {
  const devMod = await import(rendererUrl('core/dev-switch.js'));
  devFlag = devMod.devFlag;
  devScreen = devMod.devScreen;
  DEV_SCREENS = devMod.DEV_SCREENS;
  const adapterMod = await import(rendererUrl('screens/journal/adapter.js'));
  ({ loadJournalVM, EMPTY_VM, _resetJournalCache, _seedJournalCache, shapeListResult, normalizeNote,
    composerModel, scopeFromKey, fetchJournalNotesForRange, buildSections } = adapterMod);
  const viewMod = await import(rendererUrl('screens/journal/view.js'));
  renderJournalPanel = viewMod.renderJournalPanel;
  const handlersMod = await import(rendererUrl('screens/journal/handlers.js'));
  actions = handlersMod.actions;
  renderShell = (await import(rendererUrl('layout/shell.js'))).renderShell;
  const navMod = await import(rendererUrl('core/nav-index.js'));
  buildNavIndex = navMod.buildNavIndex;
  COMMAND_ENTRIES = navMod.COMMAND_ENTRIES;
});

// A pinned clock so every fixture timestamp (and therefore every relative
// label) is identical across runs. Noon UTC so the local-date default of the
// composer is 2026-07-24 in every timezone this suite runs in.
const NOW = Date.parse('2026-07-24T12:00:00.000Z');

// ── core/dev-switch.js ───────────────────────────────────────────────────────

test('devFlag: honest default under node:test — no window, no localStorage, no throw', () => {
  assert.equal(devFlag('fixtures'), false);
  assert.equal(devFlag('fixtures', {}), false);
  assert.equal(devFlag('', { '': true }), false, 'an empty name is never a flag');
});

test('devFlag: the explicit opts leg is the primary switch (byte-identical to the helper it generalizes)', () => {
  assert.equal(devFlag('fixtures', { fixtures: true }), true);
  assert.equal(devFlag('fixtures', { fixtures: false }), false);
  assert.equal(devFlag('other', { fixtures: true }), false, 'flags do not bleed into each other');
});

test('devScreen: returns null with no switch set, and can only ever name a dev screen', () => {
  assert.equal(devScreen(), null);
  assert.deepEqual(DEV_SCREENS, ['login', 'onboarding', 'kit']);
});

// ── adapter — v1 notes (optimize-16 U10, 2026-09-24) ────────────────────────
// 2026-09-24 optimize-16 U10: the U9 stub (never-configured VM + a fixture
// corpus of goals/monitors/comments/anchors) was replaced by real v1 notes
// backed by migration 056. The tests below pin the new shape; the U9 shape
// tests they replace pinned a store that never existed.

function sampleNote(over = {}) {
  return {
    id: '11111111-1111-4111-8111-111111111111',
    accountId: 'acct-1',
    scopeType: 'artist',
    scopeRef: null,
    scopeLabel: '',
    scopeMissing: false,
    body: 'Keep the Friday edit.',
    pinned: false,
    createdAt: '2026-07-24T10:00:00.000Z',
    updatedAt: '2026-07-24T10:00:00.000Z',
    ...over,
  };
}

test('loadJournalVM: no active artist → the no-artist state, no read, no badge', () => {
  _resetJournalCache();
  const vm = loadJournalVM({});
  assert.equal(vm.state, 'no-artist');
  assert.deepEqual(vm.notes, []);
  // 2026-09-25 optimize-16 w1a (unit 1.4, DESIGN-1.6 §5.11): the always-zero unread badge source is gone.
  assert.equal('unread' in vm, false, 'the Journal has no unread concept — no badge source at all');
});

test('loadJournalVM: never mutates the frozen EMPTY_VM (a caller can push onto vm.notes safely)', () => {
  const vm = loadJournalVM({});
  vm.notes.push({ id: 'x' });
  assert.deepEqual(EMPTY_VM.notes, [], 'the frozen default is untouched');
  assert.deepEqual(loadJournalVM({}).notes, [], 'the next call is still empty');
});

test('loadJournalVM: an open panel for an unread artist is loading, and a closed panel never reads', () => {
  _resetJournalCache();
  const closed = loadJournalVM({ activeArtistId: 'acct-1', journalOpen: false });
  assert.equal(closed.state, 'loading');
  const open = loadJournalVM({ activeArtistId: 'acct-1', journalOpen: true }, { noFetch: true });
  assert.equal(open.state, 'loading');
  assert.equal(open.provenance, 'local');
});

test('loadJournalVM: a seeded read is ready, sorted pinned-first then newest-first', () => {
  _resetJournalCache();
  _seedJournalCache('acct-1', {
    generatedAt: '2026-07-24T12:00:00.000Z',
    truncated: false,
    notes: [
      sampleNote({ id: 'a', createdAt: '2026-07-20T00:00:00.000Z' }),
      sampleNote({ id: 'b', createdAt: '2026-07-23T00:00:00.000Z' }),
      sampleNote({ id: 'c', createdAt: '2026-07-01T00:00:00.000Z', pinned: true }),
    ],
  });
  const vm = loadJournalVM({ activeArtistId: 'acct-1', journalOpen: true }, { noFetch: true });
  assert.equal(vm.state, 'ready');
  assert.deepEqual(vm.notes.map((n) => n.id), ['c', 'b', 'a']);
});

test('loadJournalVM: notes never cross artists — a cache for another artist is not shown', () => {
  _resetJournalCache();
  _seedJournalCache('acct-1', { generatedAt: 'x', notes: [sampleNote()] });
  const vm = loadJournalVM({ activeArtistId: 'acct-2', journalOpen: true }, { noFetch: true });
  assert.equal(vm.state, 'loading');
  assert.deepEqual(vm.notes, []);
});

test('shapeListResult: a failed read is an ERROR, never "no notes"', () => {
  assert.equal(shapeListResult(null).read, false);
  assert.equal(shapeListResult({ notes: [], generatedAt: null }).read, false, 'the frozen EMPTY (no DB) is not a real empty read');
  assert.equal(shapeListResult({ error: 'boom' }).error, 'boom');
  const ok = shapeListResult({ notes: [], generatedAt: '2026-07-24T00:00:00Z' });
  assert.equal(ok.read, true);
  assert.deepEqual(ok.notes, []);
  _resetJournalCache();
  _seedJournalCache('acct-1', null);
  assert.equal(loadJournalVM({ activeArtistId: 'acct-1' }, { noFetch: true }).state, 'error');
});

test('normalizeNote: drops rows with no id/body and never invents a scope ref', () => {
  assert.equal(normalizeNote(null), null);
  assert.equal(normalizeNote({ id: 'x' }), null);
  const n = normalizeNote({ id: 'x', body: 'hi', scopeType: 'weird', scopeRef: 'r' });
  assert.equal(n.scopeType, 'artist');
  assert.equal(n.scopeRef, null);
  assert.equal(n.pinned, false);
});

test('composerModel: defaults to the artist, or to the open release when the screen makes it obvious', () => {
  const plain = composerModel({}, NOW);
  assert.equal(plain.scopeKey, 'artist');
  assert.equal(plain.date, '2026-07-24');
  const onRelease = composerModel({
    route: 'music', musicSection: 'release', currentReleaseId: 'rel-9',
    discography: { releases: [{ id: 'rel-9', title: 'Aurora' }, { id: 'rel-2', title: 'Other' }] },
  }, NOW);
  assert.equal(onRelease.scopeKey, 'release:rel-9');
  // 2026-09-25 optimize-16 w1a (unit 1.4, DESIGN-1.6 §5.11): scope is chips (Artist · Post · Date) plus a Release menu.
  assert.deepEqual(onRelease.releases.map((o) => o.key), ['release:rel-9', 'release:rel-2']);
  assert.equal(onRelease.releases[0].label, 'Aurora');
  assert.deepEqual(onRelease.chips.map((c) => c.key), ['artist', 'date']);
  const chosen = composerModel({ journalDraft: { scopeKey: 'date', date: '2026-01-02', body: 'x' } }, NOW);
  assert.equal(chosen.scopeKey, 'date');
  assert.equal(chosen.date, '2026-01-02');
  const otherArtist = composerModel({ activeArtistId: 'acct-2', journalDraft: { accountId: 'acct-1', body: 'for A', scopeKey: 'date' } }, NOW);
  assert.equal(otherArtist.body, '', 'a draft typed for one artist never follows you to another');
  assert.equal(otherArtist.scopeKey, 'artist');
  const stale = composerModel({ journalDraft: { scopeKey: 'release:gone' } }, NOW);
  assert.equal(stale.scopeKey, 'artist', 'a draft scope that is no longer offered falls back to the artist');
});

test('scopeFromKey: maps composer keys onto the create payload', () => {
  assert.deepEqual(scopeFromKey('artist'), { scopeType: 'artist', scopeRef: null });
  assert.deepEqual(scopeFromKey('release:abc'), { scopeType: 'release', scopeRef: 'abc' });
  assert.deepEqual(scopeFromKey('date', '2026-02-03'), { scopeType: 'date', scopeRef: '2026-02-03' });
  assert.deepEqual(scopeFromKey('date', 'nope'), { scopeType: 'date', scopeRef: null });
});

test('fetchJournalNotesForRange: asks for the range and returns only dated notes inside it, in date order', async () => {
  const calls = [];
  const api = {
    list: async (accountId, opts) => {
      calls.push([accountId, opts]);
      return {
        generatedAt: '2026-07-24T00:00:00Z',
        notes: [
          sampleNote({ id: 'd2', scopeType: 'date', scopeRef: '2026-07-10', scopeLabel: '2026-07-10' }),
          sampleNote({ id: 'd1', scopeType: 'date', scopeRef: '2026-07-02', scopeLabel: '2026-07-02', pinned: true }),
          sampleNote({ id: 'out', scopeType: 'date', scopeRef: '2026-08-01' }),
          sampleNote({ id: 'art' }),
        ],
      };
    },
  };
  const res = await fetchJournalNotesForRange('acct-1', { from: '2026-07-01', to: '2026-07-31' }, api);
  // 2026-09-25 optimize-16 w1ai-b: the range reads the chart-marker feed
  // ({ feed: 'markers' }: dated notes, own order and cap), never the panel list.
  assert.deepEqual(calls, [['acct-1', { feed: 'markers', from: '2026-07-01', to: '2026-07-31' }]]);
  assert.equal(res.read, true);
  assert.deepEqual(res.notes.map((n) => n.id), ['d1', 'd2']);
  const bad = await fetchJournalNotesForRange('acct-1', { from: '2026-07-31', to: '2026-07-01' }, api);
  assert.equal(bad.read, false, 'a backwards range is refused, not silently read');
  const broken = await fetchJournalNotesForRange('acct-1', { from: '2026-07-01', to: '2026-07-31' }, { list: async () => { throw new Error('x'); } });
  assert.equal(broken.read, false);
});

// ── view ────────────────────────────────────────────────────────────────────

function readyVm(notes, over = {}) {
  return {
    state: 'ready', provenance: 'local', accountId: 'acct-1', notes, truncated: false,
    generatedAt: '2026-07-24T12:00:00.000Z', error: null,
    composer: composerModel({}, NOW), editingId: null, editDraft: null, confirmDeleteId: null, busy: false, notice: null,
    // 2026-09-25 optimize-16 w1a: the view renders the adapter's sections.
    sections: buildSections(notes, {}, NOW),
    filter: { kind: 'all', scope: 'all' },
    ...over,
  };
}

test('renderJournalPanel: the honest empty state names where notes are kept', () => {
  const html = renderJournalPanel(readyVm([]), { covering: false });
  // 2026-09-25 optimize-16 w1a (unit 1.4, DESIGN-1.6 §5.11): one-line empty state with New note;
  // the composer opens on demand, and where notes live is said once, in the head.
  assert.match(html, /No notes yet\. Notes you add on a post, release or date show here and as markers on charts\./);
  assert.match(html, /On this Mac · not shared with your team/);
  assert.match(html, /data-action="journal-new"[^>]*>New note…</);
  const open = renderJournalPanel(readyVm([], { composer: composerModel({ journalComposerOpen: true }, NOW) }), { covering: false });
  assert.match(open, /id="jr-composer-input"/);
  assert.match(open, /data-action="journal-create"/);
});

test('renderJournalPanel: no-artist, loading and error each render their own grammar', () => {
  assert.match(renderJournalPanel(loadJournalVM({}), { covering: false }), /Pick an artist first/);
  assert.doesNotMatch(renderJournalPanel(loadJournalVM({}), { covering: false }), /jr-composer-input/,
    'no composer without an artist — a note must belong to someone');
  assert.match(renderJournalPanel(readyVm([], { state: 'loading' }), { covering: false }), /sg-sk-rows/);
  const err = renderJournalPanel(readyVm([], { state: 'error', error: 'The Journal could not be read.' }), { covering: false });
  assert.match(err, /role="alert"/);
  assert.match(err, /data-action="journal-retry"/);
  assert.doesNotMatch(err, /No notes yet/, 'a failed read never prints as an empty one');
});

test('renderJournalPanel: notes render with scope chips, pin/edit/delete, and a live release deep link', () => {
  const html = renderJournalPanel(readyVm([
    sampleNote({ id: 'n1', pinned: true }),
    sampleNote({ id: 'n2', scopeType: 'release', scopeRef: 'rel-9', scopeLabel: 'Aurora', createdAt: '2026-07-24T09:00:00.000Z' }),
    sampleNote({ id: 'n3', scopeType: 'release', scopeRef: 'rel-0', scopeLabel: 'A removed release', scopeMissing: true, createdAt: '2026-07-24T08:00:00.000Z' }),
    sampleNote({ id: 'n4', scopeType: 'date', scopeRef: '2026-07-01', scopeLabel: '2026-07-01', createdAt: '2026-07-24T07:00:00.000Z' }),
  ]), { covering: false });
  // 2026-09-24 optimize-16 U27: were counts (4 items, 1 link); now names them.
  assert.deepEqual([...html.matchAll(/<li class="jr-item[^"]*" data-note-id="([^"]+)"/g)].map((m) => m[1]),
    ['n1', 'n2', 'n3', 'n4'], 'one item per note, in the order the VM gave them');
  assert.deepEqual([...html.matchAll(/data-action="open-release" data-release-id="([^"]+)"/g)].map((m) => m[1]),
    ['rel-9'], 'only the live release links; a removed release is a label, not a dead link');
  assert.match(html, /jr-scope jr-scope--missing">Release · A removed release</);
  // 2026-09-25 optimize-16 w1a (unit 1.4, DESIGN-1.6 §5.11): a date scope reads "About Jul 1".
  assert.match(html, /<span class="jr-scope">About Jul 1<\/span>/);
  assert.match(html, /data-action="journal-pin" data-note-id="n1" aria-pressed="true"/);
  assert.match(html, /data-action="journal-edit" data-note-id="n2"/);
  assert.match(html, /data-action="journal-delete" data-note-id="n3"/);
});

test('renderJournalPanel: edit mode and delete confirmation replace the note\'s own row', () => {
  const editing = renderJournalPanel(readyVm([sampleNote({ id: 'n1' })], { editingId: 'n1' }), { covering: false });
  assert.match(editing, /id="jr-edit-input"[^>]*data-action="journal-edit-input"[^>]*>Keep the Friday edit\.<\/textarea>/);
  assert.match(editing, /data-action="journal-edit-save" data-note-id="n1"/);
  const confirm = renderJournalPanel(readyVm([sampleNote({ id: 'n1' })], { confirmDeleteId: 'n1' }), { covering: false });
  assert.match(confirm, /Delete this note\?/);
  assert.match(confirm, /data-action="journal-delete-confirm" data-note-id="n1"/);
  assert.doesNotMatch(confirm, /data-action="journal-delete" /);
});

test('renderJournalPanel: every user-authored string is escaped (body, release title, draft, notice)', () => {
  const evil = '<img src=x onerror=alert(1)>"\'&';
  const html = renderJournalPanel(readyVm([
    sampleNote({ id: 'n1', body: evil }),
    sampleNote({ id: 'n2', scopeType: 'release', scopeRef: 'rel-1', scopeLabel: evil }),
  ], {
    notice: evil,
    // 2026-09-25 optimize-16 w1a: the composer's chips and release menu carry labels.
    composer: { open: true, body: evil, scopeKey: 'artist', date: '', chips: [{ key: 'artist', type: 'artist', label: evil, selected: true }], releases: [{ key: 'release:x', label: evil }] },
  }), { covering: false });
  assert.doesNotMatch(html, /<img/);
  assert.doesNotMatch(html, /onerror=alert\(1\)>/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;/);
  const editing = renderJournalPanel(readyVm([sampleNote({ id: 'n1' })], { editingId: 'n1', editDraft: '</textarea><script>x</script>' }), { covering: false });
  assert.doesNotMatch(editing, /<script>/);
});

test('renderJournalPanel: no inline on* handlers anywhere (delegated data-action only)', () => {
  const html = renderJournalPanel(readyVm([sampleNote()]), { covering: false })
    + renderJournalPanel(loadJournalVM({}, { fixtures: true, now: NOW }), { covering: false });
  assert.doesNotMatch(html, /\son[a-z]+=/i);
});

test('renderJournalPanel: fixture notes are labelled as fixtures and offer no write controls', () => {
  const html = renderJournalPanel(loadJournalVM({}, { fixtures: true, now: NOW }), { covering: false });
  assert.match(html, /Illustrative fixture notes/);
  assert.doesNotMatch(html, /data-action="journal-(pin|edit|delete)"/);
});

test('renderJournalPanel: the dock is complementary, NOT a dialog — no backdrop, no aria-modal, no trap', () => {
  const html = renderJournalPanel(readyVm([sampleNote()]), { covering: false });
  // 2026-09-25 optimize-16 w1a (unit 1.4, DESIGN-1.6 §5.11): the dock body is opaque --sf-overlay, never glass (§2.1).
  assert.match(html, /<aside class="jr-panel" role="complementary" aria-label="Journal"/);
  assert.doesNotMatch(html, /\blg\b|data-glass|lg__content/, 'no glass classes on the dock');
  assert.doesNotMatch(html, /aria-modal/, 'a docked shell column is not a modal');
  assert.doesNotMatch(html, /role="dialog"/);
  // B2d: exactly one scrim element, and CSS gives it no box outside the
  // covering breakpoint (see the B2d test below for the full contract).
  assert.equal((html.match(/jr-backdrop/g) || []).length, 1, 'exactly one scrim element, never two');
  const jrCss = readRenderer('styles/30-journal.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.match(jrCss, /\.jr-backdrop \{ display: none; \}/);
  const displayNoneAt = jrCss.indexOf('.jr-backdrop { display: none; }');
  const mediaAt = jrCss.indexOf('@media (max-width: 900px)', displayNoneAt);
  assert.ok(mediaAt > displayNoneAt, 'and only a covering breakpoint after it may give it one');
});

test('renderJournalPanel: the heading is the focus target the open edge moves to', () => {
  const html = renderJournalPanel(loadJournalVM({}), { covering: false });
  assert.match(html, /<h2 class="jr-title" id="jr-title" tabindex="-1">Journal<\/h2>/);
});

// ── handlers ────────────────────────────────────────────────────────────────

function fakeCtx(over = {}) {
  let renders = 0;
  const ctx = { activeArtistId: 'acct-1', journalOpen: true, _render: () => { renders += 1; }, ...over };
  return { ctx, renders: () => renders };
}

test('handlers: journal-close closes the dock', () => {
  const { ctx } = fakeCtx();
  actions['journal-close']({ dataset: {} }, ctx);
  assert.equal(ctx.journalOpen, false);
});

test('handlers: typing records the draft without re-rendering; the scope picker re-renders', () => {
  const { ctx, renders } = fakeCtx();
  actions['journal-draft-input']({ value: 'hello' }, ctx, 'input');
  assert.equal(ctx.journalDraft.body, 'hello');
  assert.equal(renders(), 0, 'no render per keystroke');
  actions['journal-draft-input']({ value: 'ignored' }, ctx, 'click');
  assert.equal(ctx.journalDraft.body, 'hello', 'click events on the textarea are not typing');
  // 2026-09-25 optimize-16 w1a (unit 1.4, DESIGN-1.6 §5.11): scope is a chip click, not a select change.
  actions['journal-draft-scope']({ dataset: { scopeKey: 'date' } }, ctx, 'click');
  assert.equal(ctx.journalDraft.scopeKey, 'date');
  assert.equal(ctx.journalDraft.body, 'hello', 'switching scope keeps the text');
  assert.equal(renders(), 1);
});

test('handlers: journal-create sends a validated payload through window.api.v2.journal and clears only the text', async () => {
  const calls = [];
  const prev = globalThis.window;
  globalThis.window = { api: { v2: { journal: {
    create: async (accountId, payload) => { calls.push(['create', accountId, payload]); return { ok: true, note: sampleNote() }; },
    list: async (accountId) => { calls.push(['list', accountId]); return { generatedAt: 'x', notes: [sampleNote()] }; },
  } } } };
  try {
    _resetJournalCache();
    const { ctx } = fakeCtx({ journalDraft: { body: '  first note  ', scopeKey: 'date', date: '2026-07-01' } });
    await actions['journal-create']({ dataset: {} }, ctx, 'click');
    assert.deepEqual(calls[0], ['create', 'acct-1', { body: 'first note', scopeType: 'date', scopeRef: '2026-07-01' }]);
    assert.equal(calls[1][0], 'list', 'the list is re-read from the store after a write');
    assert.equal(ctx.journalDraft.body, '');
    assert.equal(ctx.journalDraft.scopeKey, 'date', 'the chosen scope stays for the next note');
    assert.equal(ctx.journalBusy, false);
  } finally {
    globalThis.window = prev;
    _resetJournalCache();
  }
});

test('handlers: an empty draft is refused in the panel, and a store refusal is surfaced as the notice', async () => {
  const { ctx } = fakeCtx({ journalDraft: { body: '   ' } });
  await actions['journal-create']({ dataset: {} }, ctx, 'click');
  assert.equal(ctx.journalNotice, 'Write something first.');
  const prev = globalThis.window;
  globalThis.window = { api: { v2: { journal: { create: async () => ({ error: 'That release does not belong to this artist, so the note was not saved.' }) } } } };
  try {
    const { ctx: c2 } = fakeCtx({ journalDraft: { body: 'x' } });
    await actions['journal-create']({ dataset: {} }, c2, 'click');
    assert.match(c2.journalNotice, /does not belong to this artist/);
    assert.equal(c2.journalDraft.body, 'x', 'a refused note keeps its text');
  } finally {
    globalThis.window = prev;
  }
});

test('handlers: delete is two clicks, and only the confirmed note is deleted', async () => {
  const calls = [];
  const prev = globalThis.window;
  globalThis.window = { api: { v2: { journal: {
    delete: async (a, id) => { calls.push(id); return { ok: true, removed: 1 }; },
    list: async () => ({ generatedAt: 'x', notes: [] }),
  } } } };
  try {
    const { ctx } = fakeCtx();
    actions['journal-delete']({ dataset: { noteId: 'n1' } }, ctx, 'click');
    assert.equal(ctx.journalConfirmDeleteId, 'n1');
    assert.deepEqual(calls, [], 'the first click only asks');
    await actions['journal-delete-confirm']({ dataset: { noteId: 'n2' } }, ctx, 'click');
    assert.deepEqual(calls, [], 'a confirm for a different note does nothing');
    await actions['journal-delete-confirm']({ dataset: { noteId: 'n1' } }, ctx, 'click');
    assert.deepEqual(calls, ['n1']);
    assert.equal(ctx.journalConfirmDeleteId, null);
  } finally {
    globalThis.window = prev;
    _resetJournalCache();
  }
});

test('handlers: pin toggles from the button\'s own pressed state; edit-save writes only a changed body', async () => {
  const calls = [];
  const prev = globalThis.window;
  globalThis.window = { api: { v2: { journal: {
    update: async (a, id, patch) => { calls.push([id, patch]); return { ok: true, note: sampleNote() }; },
    list: async () => ({ generatedAt: 'x', notes: [] }),
  } } } };
  try {
    const { ctx } = fakeCtx();
    await actions['journal-pin']({ dataset: { noteId: 'n1' }, getAttribute: () => 'true' }, ctx, 'click');
    assert.deepEqual(calls[0], ['n1', { pinned: false }]);
    actions['journal-edit']({ dataset: { noteId: 'n1' } }, ctx, 'click');
    assert.equal(ctx.journalEditingId, 'n1');
    await actions['journal-edit-save']({ dataset: { noteId: 'n1' } }, ctx, 'click');
    assert.equal(calls.length, 1, 'an untouched edit writes nothing');
    actions['journal-edit']({ dataset: { noteId: 'n1' } }, ctx, 'click');
    actions['journal-edit-input']({ value: ' changed ' }, ctx, 'input');
    await actions['journal-edit-save']({ dataset: { noteId: 'n1' } }, ctx, 'click');
    assert.deepEqual(calls[1], ['n1', { body: 'changed' }]);
    assert.equal(ctx.journalEditingId, null);
  } finally {
    globalThis.window = prev;
    _resetJournalCache();
  }
});

test('handlers: the action map registers exactly the Journal v1 actions', () => {
  assert.deepEqual(
    Object.keys(actions).sort(),
    // 2026-09-25 optimize-16 w1a (unit 1.4): tasks, kind/scope/due drafts, filters, and the door.
    // 2026-09-25 optimize-16 w1a fix round: + journal-draft-post (the Post menu on every screen).
    [
      'journal-close', 'journal-composer-cancel', 'journal-create', 'journal-delete', 'journal-delete-cancel', 'journal-delete-confirm',
      'journal-draft-date', 'journal-draft-due', 'journal-draft-input', 'journal-draft-kind', 'journal-draft-post', 'journal-draft-release', 'journal-draft-scope',
      'journal-edit', 'journal-edit-cancel', 'journal-edit-due', 'journal-edit-input', 'journal-edit-save',
      'journal-filter-kind', 'journal-filter-reset', 'journal-filter-scope', 'journal-new', 'journal-open-for',
      'journal-pin', 'journal-retry', 'journal-task-toggle', 'journal-toggle-done',
    ],
  );
});

// ── shell mount ─────────────────────────────────────────────────────────────

function baseShellArgs(overrides = {}) {
  return {
    workspace: { artists: [], user: { name: 'A' } },
    route: 'today',
    activeArtistId: null,
    bodyHtml: '<div class="marker-xyz">body</div>',
    themeMode: 'light',
    theme: { mode: 'light', preset: 'indigo', cardStyle: 'outlined' },
    notice: null,
    activity: { inFlight: [], platformsInFlight: [], commentsInFlight: [], failedLast24h: 0 },
    ...overrides,
  };
}

test('renderShell: `.shell-body` wraps <main> whether the Journal is open or closed (stable geometry)', () => {
  const closed = renderShell(baseShellArgs());
  assert.match(closed, /<div class="shell-body">\s*<main id="main-content"/);
  assert.doesNotMatch(closed, /jr-panel/, 'closed renders no panel markup at all');
  const open = renderShell(baseShellArgs({ journal: { open: true, html: '<aside class="jr-panel"></aside>' } }));
  assert.match(open, /<div class="shell-body">\s*<main id="main-content"/);
  assert.match(open, /<\/main>\s*<aside class="jr-panel">/, 'the dock is a SIBLING of <main>, inside .shell-body');
});

test('renderShell: an absent/closed journal prop renders nothing (zero churn for every existing caller)', () => {
  assert.doesNotMatch(renderShell(baseShellArgs({ journal: null })), /jr-panel/);
  assert.doesNotMatch(renderShell(baseShellArgs({ journal: { open: false, html: '<aside class="jr-panel"></aside>' } })), /jr-panel/);
});

test('renderShell: the topbar Journal button reports the dock state with aria-expanded', () => {
  // 2026-09-24 optimize-16 U10: the store landed and JOURNAL_ENABLED is true,
  // so the closed shell renders the button again (aria-expanded="false").
  const closed = renderShell(baseShellArgs()).match(/<button class="tb-journal-btn[^>]*>/)[0];
  assert.match(closed, /aria-expanded="false"/);
  const open = renderShell(baseShellArgs({ journal: { open: true, html: '' } })).match(/<button class="tb-journal-btn[^>]*>/)[0];
  assert.match(open, /aria-expanded="true"/);
  assert.doesNotMatch(open, /aria-haspopup/, 'a non-modal complementary column is not a popup');
});

test('02-shell-topbar.css: the min-height discipline is re-pointed onto the new wrapper', () => {
  const css = readRenderer('styles/02-shell-topbar.css');
  assert.match(css, /\.app--topbar > \.shell-body \{[^}]*min-height:\s*0/);
  assert.match(css, /\.app--topbar \.shell-body > \.content \{[^}]*min-height:\s*0/);
});

// ── source pins ─────────────────────────────────────────────────────────────

test('router/index.js: applyRouteAndClearState must NOT clear journalOpen (the panel is shell-level, U9-R2)', () => {
  const src = readRenderer('router/index.js');
  const clearBlock = src.match(/state\.drillStack = \[\];[\s\S]*?state\.shortcutSheetOpen = false;\n\}/);
  assert.ok(clearBlock, 'the clear block still exists');
  // Strip `//` comments first — the block deliberately CONTAINS the string
  // `state.journalOpen = false;` inside the comment that explains why the
  // real statement must never be added.
  const code = clearBlock[0].replace(/^\s*\/\/.*$/gm, '');
  assert.ok(!/state\.journalOpen\s*=/.test(code), 'journalOpen survives navigation');
  assert.match(clearBlock[0], /journalOpen/, 'and the block says why, so a refactor cannot re-break it silently');
});

test('state/index.js: no Journal state is ever persisted to localStorage', () => {
  const src = readRenderer('state/index.js');
  assert.ok(!/setItem\([^)]*journal/i.test(src), 'journalOpen/journalSelectedNoteId/journalAnchorDrafts stay in memory');
  assert.match(src, /const DEV_ONLY_ROUTES = new Set\(\['login', 'onboarding', 'kit'\]\)/);
  // A293 reshaped persistState's route branch from a single guarded statement
  // into an if/else-if that ALSO withholds a mode-driven landing redirect. The
  // two facts this line pinned are re-pinned here separately, at equal
  // strength: the DEV_ONLY_ROUTES guard still gates the write, and ROUTE_KEY
  // is still the only thing written for the route.
  assert.match(src, /!DEV_ONLY_ROUTES\.has\(state\.route\)/, 'the dev-only-route guard still gates the sa_route write');
  assert.match(src, /localStorage\.setItem\(ROUTE_KEY, state\.route\)/, 'the route write is still exactly ROUTE_KEY ← state.route');
  const persist = src.match(/export function persistState\(\) \{[\s\S]*?\n\}/);
  assert.ok(persist, 'persistState must exist');
  assert.ok(!/journal/i.test(persist[0]), 'and persistState itself still touches no Journal state');
});

test('app.js: no topbar badge prop, and the dock mounts through the shell prop', () => {
  const src = readRenderer('app.js');
  // 2026-09-25 optimize-16 w1ai-b: DESIGN-1.6 §5.11 — the always-zero unread
  // badge and its stale TODO are removed; nothing feeds a badge any more.
  assert.doesNotMatch(src, /journalUnread/);
  assert.match(src, /journal: \{\s*\n\s*open: !!state\.journalOpen,/);
  assert.match(src, /if \(event\.key === 'Escape' && state\.journalOpen\)/, 'Escape is the third exit');
});

test('30-journal.css: the dock is a stationary chrome-material shell zone, never an overlay', () => {
  const css = readRenderer('styles/30-journal.css');
  const panelRule = css.match(/\.jr-panel \{[^}]*\}/)[0];
  assert.match(panelRule, /flex: 0 0 380px/);
  assert.match(panelRule, /max-width: 90vw/);
  // 2026-09-25 optimize-16 w1a (unit 1.4, DESIGN-1.6 §5.11): an Inspector flush to the window edge:
  // radius 0, opaque --sf-overlay, its own column (no glass content layer).
  assert.match(panelRule, /border-radius: 0/);
  assert.match(panelRule, /background: var\(--sf-overlay\)/);
  assert.match(panelRule, /flex-direction: column[\s\S]*?overflow: hidden/);
  assert.match(css, /\.jr-body \{[\s\S]*?overflow-y: auto/);
  assert.ok(!/#[0-9a-fA-F]{3,8}\b/.test(css.replace(/\/\*[\s\S]*?\*\//g, '')), 'no raw hex');
  assert.ok(!/--font-display/.test(css), 'the Journal spends no Fraunces anchor');
});

// ── ⌘K ──────────────────────────────────────────────────────────────────────

// AUDIT F-41: "Present report" is withdrawn from the palette until a real
// report source exists — see tests/nav-index.test.js for the absence proof.
test('nav-index: the palette indexes "Open journal" as a command entry', () => {
  const ids = COMMAND_ENTRIES.map((e) => e.id);
  // 'cmd-export-open' joined (live-QA send-back): Export is a registered route
  // with NO nav seat, and ⌘K's ROUTE entries are derived from NAV_ITEMS — so
  // its palette door has to be a command entry, exactly as the Journal's is
  // (for the mirror-image reason: the Journal is not a route at all).
  // 2026-09-24 optimize-16 U16: Compare folded into Ask (no sidebar row), so
  // its keyboard door is a command entry on the same route+seg mechanism.
  // 2026-09-25 optimize-16 w2b2 (u28): Present replaces Meeting Mode and has
  // a real source (it composes the Weekly document), so ⌘K "Present this
  // week" is indexed on the same route mechanism.
  // 2026-09-27 optimize-16 nav: Ask and Roster retire from the sidebar mirror
  // (buildSidebarRouteEntries), so each gets the same command-entry door —
  // cmd-ask-open (route+seg, Compare's own mechanism) and cmd-roster-open
  // (a bare route, the Journal's own mechanism).
  // 2026-09-27 optimize-16 held-writes: Pitching folds back into Releases and
  // loses its own sidebar row (opt-railQ-icon-rail), so it gets the same
  // no-seat-but-reachable command door as Roster/Ask above — cmd-pitching-open,
  // inserted after cmd-roster-open in nav-index.js's own declared order.
  assert.deepEqual(ids, [
    'cmd-journal-open', 'cmd-export-open', 'cmd-compare-open', 'cmd-ask-open', 'cmd-roster-open',
    'cmd-pitching-open', 'cmd-present',
  ]);
  const idx = buildNavIndex({ navItems: [], discography: null });
  // 2026-09-24 optimize-16 U10: the Journal store landed, so the built index
  // carries the command again (JOURNAL_ENABLED true).
  assert.ok(idx.some((e) => e.kind === 'command' && e.label === 'Open journal'));
  assert.ok(idx.some((e) => e.kind === 'command' && e.label === 'Open report' && e.route === 'explore'));
});

test('command-palette: the command entries execute through shell state, not a parallel path', () => {
  const src = readRenderer('components/command-palette.js');
  assert.match(src, /if \(entry\.id === 'cmd-journal-open'\) \{\s*[\s\S]*?ctx\.journalOpen = true;/);
  assert.ok(
    !/entry\.id === 'cmd-meeting-present'/.test(src),
    'the withdrawn entry must not keep an executor branch nothing can reach',
  );
});

// 2026-09-25 optimize-16 w2b2 (u28): Meeting Mode is RETIRED into Present
// (screens/present/**, the 'present' route). Present is reached by its own
// delegated action from Reports and by ⌘K, and leaves with Escape.
test('Present is reachable by its own action and by the palette', () => {
  const src = readRenderer('screens/present/handlers.js');
  assert.match(src, /'present-enter':/);
  assert.match(src, /'present-exit':/);
  // 2026-09-25 optimize-16 w2b2 (u28 fix round): screens/meeting/** holds only
  // compatibility stubs until app.js:79-81 and screens/index.js:208 stop
  // importing it — no Meeting Mode code survives, and its index registers Present.
  const dir = path.join(__dirname, '..', 'renderer', 'social', 'screens', 'meeting');
  if (fs.existsSync(dir)) {
    for (const f of fs.readdirSync(dir)) {
      const body = fs.readFileSync(path.join(dir, f), 'utf8');
      assert.match(body, /COMPATIBILITY STUB/, f + ' is a stub');
      assert.ok(body.split('\n').length <= 20, f + ' carries no Meeting Mode code');
    }
    assert.match(fs.readFileSync(path.join(dir, 'index.js'), 'utf8'), /import '\.\.\/present\/index\.js';/);
  }
});

// ───────────────────────────────────────────────────────────────────────────
// B2c — aria-modal has to be TRUE, not just declared
// ───────────────────────────────────────────────────────────────────────────
// Above 900px the Journal is a docked column and correctly non-modal (pinned
// by the tests above). At or below 900px the CSS turns it into a sheet that
// COVERS the route body, and core/overlay-modality.js stamps role="dialog"
// aria-modal="true" plus a focus trap on it. That made the panel modal for
// keyboard and screen-reader users and NOT for mouse users: the covered body
// was still a live, hit-testable layer, so a click outside the panel operated
// the very content the panel claimed had been made inert.
//
// The guard is one CSS rule keyed on the modality engine's OWN output, so
// there is no second predicate that can drift away from the first.

test('B2c: the covering Journal sheet actually blocks the body it covers', () => {
  const css = fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', 'styles', '30-journal.css'), 'utf8');
  const body = css.replace(/\/\*[\s\S]*?\*\//g, '');

  const guard = /\.shell-body:has\(>\s*\.jr-panel\[aria-modal="true"\]\)\s*>\s*main\s*\{([^}]*)\}/.exec(body);
  assert.ok(guard, 'a guard rule exists, keyed on the panel\'s own aria-modal attribute');
  assert.match(guard[1], /pointer-events:\s*none/,
    'and what it does is make the covered route body uninteractive');

  // It must be INSIDE the covering breakpoint: at docked width the body sits
  // BESIDE the panel, not under it, and must stay fully interactive. Checked by
  // walking braces from the media rule's own opening brace, so this measures
  // containment rather than proximity — a guard that merely appeared somewhere
  // after the `@media` line would pass a text search and fail a browser.
  // There is more than one `@media (max-width: 900px)` block in this partial
  // (the sheet-geometry fallback is the other), so every one of them is walked
  // rather than just the first.
  const spans = [];
  for (let at = body.indexOf('@media (max-width: 900px)'); at >= 0;
    at = body.indexOf('@media (max-width: 900px)', at + 1)) {
    let depth = 0;
    for (let i = body.indexOf('{', at); i < body.length; i += 1) {
      if (body[i] === '{') depth += 1;
      else if (body[i] === '}') { depth -= 1; if (depth === 0) { spans.push([at, i]); break; } }
    }
  }
  assert.ok(spans.length >= 1, 'the 900px breakpoint block exists and closes');

  const GUARD_SEL = '.shell-body:has(> .jr-panel[aria-modal="true"]) > main';
  assert.ok(spans.some(([a, b]) => body.slice(a, b).includes(GUARD_SEL)),
    'the guard is INSIDE a covering breakpoint block, not merely written after one');

  // …and nowhere outside one. At dock width the route body takes clicks.
  let outside = body;
  for (const [a, b] of [...spans].reverse()) outside = outside.slice(0, a) + outside.slice(b + 1);
  assert.equal(outside.includes(':has(> .jr-panel[aria-modal="true"]) > main'), false,
    'and it is not also declared unconditionally, which would block the body at dock width too');

  // The topbar is deliberately NOT blocked — its Journal toggle is how the
  // sheet is closed, and removing it would leave Escape as the only exit.
  assert.equal(/pointer-events:\s*none[^}]*\}\s*[^{]*header\.tb/.test(body), false,
    'the topbar keeps its pointer events: the toggle is the sheet\'s close affordance');
});

test('B2c: the guard reads the modality engine\'s output — it does not restate the predicate', () => {
  const css = fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', 'styles', '30-journal.css'), 'utf8');
  const modality = readRenderer('core/overlay-modality.js');

  // The engine writes aria-modal="true" for the covering case…
  assert.match(modality, /setAttribute\('aria-modal',\s*'true'\)/,
    'overlay-modality.js is still what decides the panel is modal');
  // …and the stylesheet keys off exactly that, rather than inventing a class
  // or data-attribute that could be set in one place and not the other.
  assert.match(css, /\.jr-panel\[aria-modal="true"\]/,
    'the CSS guard selects on the attribute the engine writes');
  assert.equal(/data-journal-covering|\.jr--covering|\.jr-modal\b/.test(css + modality), false,
    'no parallel covering flag was introduced — one source of truth, and it is the ARIA attribute');
});

// ───────────────────────────────────────────────────────────────────────────
// B2d — the covering sheet OCCLUDES and OUTRANKS the chrome (2026-08-25)
// ───────────────────────────────────────────────────────────────────────────
// Live QA at 900px found the sheet correctly stamped role="dialog"
// aria-modal="true" and owed the rest of the contract nothing:
//   (a) no occlusion — a `.lg` host is transparent by construction and the
//       chrome tier's plate is floor-clamped, so the board's text composited
//       through the sheet's text in both themes;
//   (b) the topbar (#chrome, z-index 60) stacked ABOVE the sheet (z-index 40)
//       and stayed clickable — a click where a tab is navigated the app
//       underneath the open modal, because B2c's pointer-events guard scopes
//       to `.shell-body > main` and the chrome is not inside `.shell-body`.
// The fix is the house answer, not a new one: a real scrim element above the
// chrome with the surface above that, exactly as `.activity-backdrop`/
// `.activity-panel` (190/200) and `.pal-overlay` (950) already do.

test('B2d: the covering sheet outranks the topbar, and its scrim is what makes it modal for a mouse', () => {
  const css = readRenderer('styles/30-journal.css').replace(/\/\*[\s\S]*?\*\//g, '');
  const topbar = readRenderer('styles/02-shell-topbar.css').replace(/\/\*[\s\S]*?\*\//g, '');

  // The rank the sheet has to beat, read from the chrome's own file rather
  // than restated here — if the topbar is ever re-ranked this test moves with
  // it instead of silently pinning a stale number.
  const chromeZ = Number(/#chrome\s*\{[^}]*?z-index:\s*(\d+)/.exec(topbar)[1]);

  // Walk into the covering breakpoint blocks; both the scrim and the sheet's
  // rank must be declared INSIDE one, never unconditionally (the dock is a
  // flex sibling of <main> and owns no stacking rank at all).
  const spans = [];
  for (let at = css.indexOf('@media (max-width: 900px)'); at >= 0;
    at = css.indexOf('@media (max-width: 900px)', at + 1)) {
    let depth = 0;
    for (let i = css.indexOf('{', at); i < css.length; i += 1) {
      if (css[i] === '{') depth += 1;
      else if (css[i] === '}') { depth -= 1; if (depth === 0) { spans.push(css.slice(at, i)); break; } }
    }
  }
  const covering = spans.join('\n');

  const scrimRule = /\.jr-backdrop\s*\{([^}]*)\}/.exec(covering);
  assert.ok(scrimRule, 'the scrim gets its box inside the covering breakpoint');
  assert.match(scrimRule[1], /position:\s*fixed/);
  assert.match(scrimRule[1], /inset:\s*0/, 'it owns the WHOLE viewport — the topbar is what it has to cover');
  assert.match(scrimRule[1], /background:\s*var\(--scrim\)/, 'tokens only');
  const scrimZ = Number(/z-index:\s*(\d+)/.exec(scrimRule[1])[1]);

  const sheetRule = /\.jr-panel\.jr-panel\s*\{([^}]*)\}/.exec(covering);
  assert.ok(sheetRule, 'the sheet keeps its own doubled-class geometry rule');
  const sheetZ = Number(/z-index:\s*(\d+)/.exec(sheetRule[1])[1]);

  assert.ok(scrimZ > chromeZ,
    `the scrim must outrank the topbar (${scrimZ} > ${chromeZ}) — that is the whole of the click-through fix`);
  assert.ok(sheetZ > scrimZ, `and the sheet sits above its own scrim (${sheetZ} > ${scrimZ})`);

  // OCCLUSION. The opaque ground has to be BEHIND the panel: `.lg__lens`
  // carries a backdrop-filter, and a filter samples what is painted behind
  // the element's own stacking context — an opaque layer added INSIDE the
  // panel would be sampled past and the lens would go on blurring the board's
  // glyphs into the sheet. So it hangs off the scrim, on the sheet's own
  // footprint, and it is a token rather than a colour.
  const groundRule = /\.jr-backdrop::after\s*\{([^}]*)\}/.exec(covering);
  assert.ok(groundRule, 'the scrim carries an opaque ground under the sheet\'s footprint');
  assert.match(groundRule[1], /background:\s*var\(--bg\)/, 'the app\'s own ground, which is what the glass is tuned to sample');
  assert.match(groundRule[1], /top:\s*var\(--topbar-h\)/, 'the same one term the sheet\'s own box uses');
  // 2026-09-25 optimize-16 w1a (unit 1.4, DESIGN-1.6 §5.11): the panel is no longer glass, so its own
  // opaque ground (--sf-overlay) is allowed and required; there is no lens to sample past it.
  assert.match(css, /\.jr-panel \{[^}]*background: var\(--sf-overlay\)/);

  // The scrim is a real exit, not a wall: the click that used to close the
  // sheet by hitting the topbar toggle still closes it.
  const view = readRenderer('screens/journal/view.js');
  assert.match(view, /<div class="jr-backdrop" data-action="journal-close"><\/div>/,
    'clicking the scrim lands on the same flag Escape and the toggle land on');
  assert.ok('journal-close' in actions, 'and that action is really registered');
});
