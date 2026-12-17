'use strict';

// optimize-16 w1a (2026-09-25) · unit 1.4 fix round — the Journal dock.
// Regressions for the verifier's findings:
//   1 · §7 keyboard: the Note | Task switch and the All | Notes | Tasks filter
//       are roving radio groups the app's ONE roving listener drives
//       (core/roving-tabindex.js: [data-roving-group] > [data-inspect]); every
//       option is reachable (one Tab stop per group, arrows to the rest);
//   2 · §5.11 scope chips Artist · Release · Post · Date on EVERY screen: the
//       Post menu reads the artist's recent posts through the existing
//       v2:postHistory:load channel (a local read), once per artist, only
//       while the composer is open in an open dock;
//   3 · row actions sit in the row's last line, in the flow, never over the
//       words (no absolute strip);
//   4 · the source comments cite test files that exist.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, rel), 'utf8');

let A; let V; let H; let RT;
test.before(async () => {
  A = await import(url('screens/journal/adapter.js'));
  V = await import(url('screens/journal/view.js'));
  H = await import(url('screens/journal/handlers.js'));
  RT = await import(url('core/roving-tabindex.js'));
});

const NOW = Date.parse('2026-09-25T17:00:00.000Z');
const ARTIST = 'acct-1';
const baseCtx = (over = {}) => ({
  activeArtistId: ARTIST,
  route: 'today',
  workspace: { artists: [{ id: ARTIST, name: 'Elias Thorne' }] },
  discography: { releases: [{ id: 'rel-1', title: 'September' }] },
  ...over,
});
const POSTS = { posts: [
  { id: 1650, platform: 'instagram', caption: 'we got some shows coming up!!!', captionMissing: false, publishedAt: '2026-09-17T15:59:15.000Z' },
  { id: 1644, platform: 'tiktok', caption: 'Untitled post', captionMissing: true, publishedAt: '2026-09-19T19:27:06.000Z' },
  { id: 1650, platform: 'instagram', caption: 'dup', publishedAt: '2026-09-17T15:59:15.000Z' },
] };

function panel(vmOver = {}) {
  return V.renderJournalPanel({
    state: 'ready', provenance: 'local', notes: [],
    sections: A.buildSections([{ id: 'n1', kind: 'note', scopeType: 'artist', body: 'Words.', createdAt: '2026-09-24T15:00:00.000Z' }], {}, NOW),
    filter: { kind: 'all', scope: 'all' },
    ...vmOver,
  }, { covering: false });
}

// Every <div class="jr-seg" …>…</div> with its buttons.
function segGroups(html) {
  return [...html.matchAll(/<div class="jr-seg"([^>]*)>(.*?)<\/div>/g)].map((m) => ({
    attrs: m[1],
    buttons: [...m[2].matchAll(/<button([^>]*)>([^<]*)<\/button>/g)].map((b) => ({ attrs: b[1], label: b[2] })),
  }));
}

// ── 1 · keyboard ────────────────────────────────────────────────────────────

test('keyboard: both segmented groups opt into the roving listener; one Tab stop each', () => {
  A._resetJournalCache();
  const composer = A.composerModel(baseCtx({ journalComposerOpen: true }), NOW);
  const groups = segGroups(panel({ composer: { ...composer, open: true } }));
  assert.equal(groups.length, 2, 'Kind (composer) and Show (filters)');
  for (const g of groups) {
    assert.match(g.attrs, /role="radiogroup"/);
    assert.match(g.attrs, /\sdata-roving-group(\s|$)/, 'core/roving-tabindex.js engages only inside [data-roving-group]');
    assert.ok(g.buttons.length >= 2);
    for (const b of g.buttons) {
      assert.match(b.attrs, /\sdata-inspect(\s|$)/, `${b.label}: a roving member is [data-inspect]`);
      assert.match(b.attrs, /role="radio"/);
    }
    assert.equal(g.buttons.filter((b) => /tabindex="0"/.test(b.attrs)).length, 1, 'exactly one Tab stop per group');
  }
  const [kind, show] = groups;
  assert.deepEqual(kind.buttons.map((b) => b.label), ['Note', 'Task']);
  assert.deepEqual(show.buttons.map((b) => b.label), ['All', 'Notes', 'Tasks']);
});

test('keyboard: the roving listener reaches Task from Note, and Notes → Tasks from All', () => {
  // A stand-in DOM exercising the module's own focus math and tabindex write.
  const mk = (label, tab) => {
    const el = { label, tabindex: tab, setAttribute(k, v) { if (k === 'tabindex') this.tabindex = v; }, hasAttribute: (k) => k === 'data-inspect' };
    return el;
  };
  const note = mk('Note', '0'); const task = mk('Task', '-1');
  const group = { querySelectorAll: () => [note, task] };
  const next = RT.nextRovingIndex(2, 0, +1);
  assert.equal(next, 1);
  RT.applyRovingTabindex(group, [note, task][next]);
  assert.deepEqual([note.tabindex, task.tabindex], ['-1', '0'], 'Task becomes the Tab stop once reached');
  const all = mk('All', '0'); const notes = mk('Notes', '-1'); const tasks = mk('Tasks', '-1');
  let i = RT.nextRovingIndex(3, 0, +1);
  i = RT.nextRovingIndex(3, i, +1);
  RT.applyRovingTabindex({ querySelectorAll: () => [all, notes, tasks] }, [all, notes, tasks][i]);
  assert.equal(tasks.tabindex, '0');
});

test('keyboard: a group with nothing selected still has a Tab stop (never skipped)', () => {
  const groups = segGroups(panel({ filter: { kind: 'bogus', scope: 'all' } }));
  const show = groups[0];
  assert.equal(show.buttons.filter((b) => /tabindex="0"/.test(b.attrs)).length, 1);
  assert.match(show.buttons[0].attrs, /tabindex="0"/);
});

test('keyboard: the app boots the roving listener (app.js calls initRovingTabindex)', () => {
  assert.match(read('renderer/social/app.js'), /initRovingTabindex\(\);/);
});

// ── 2 · Post menu on every screen ──────────────────────────────────────────

test('post menu: Artist · Release · Post · Date on a screen with no post (Today)', () => {
  A._resetJournalCache();
  A._seedJournalPostMenu(ARTIST, POSTS, NOW);
  const c = A.composerModel(baseCtx({ journalComposerOpen: true }), NOW);
  assert.equal(c.postsState, 'ready');
  assert.deepEqual(c.posts.map((p) => p.key), ['post:1650', 'post:1644'], 'de-duplicated, newest-first order kept');
  assert.equal(c.posts[0].label, 'we got some shows coming up!!! · Instagram · Sep 17');
  assert.equal(c.posts[1].label, 'TikTok post · Sep 19', 'no words of its own: named by platform and day, never "Untitled post"');
  const html = V.renderJournalPanel({ state: 'ready', provenance: 'local', notes: [], sections: A.buildSections([], {}, NOW), composer: { ...c, open: true } }, { covering: false });
  const about = html.match(/<div class="jr-about-chips">(.*?)<\/div><\/div>/s)[1];
  const order = [...about.matchAll(/data-scope-key="(artist|date)"|data-action="(journal-draft-release|journal-draft-post)"/g)]
    .map((m) => m[1] || m[2]);
  assert.deepEqual(order, ['artist', 'journal-draft-release', 'journal-draft-post', 'date']);
  assert.match(about, /<option value="" selected>Post<\/option>/);
  assert.match(about, />Date</);
});

test('post menu: three states, never merged — loading and error say so; an empty list is not an error', () => {
  A._resetJournalCache();
  const loading = A.composerModel(baseCtx(), NOW);
  assert.equal(loading.postsState, 'loading');
  const h1 = V.renderJournalPanel({ state: 'ready', provenance: 'local', notes: [], sections: A.buildSections([], {}, NOW), composer: { ...loading, open: true } }, { covering: false });
  assert.match(h1, /<option value="" disabled>Loading posts…<\/option>/);
  A._seedJournalPostMenu(ARTIST, { error: 'nope' }, NOW);
  const err = A.composerModel(baseCtx(), NOW);
  assert.equal(err.postsState, 'error');
  const h2 = V.renderJournalPanel({ state: 'ready', provenance: 'local', notes: [], sections: A.buildSections([], {}, NOW), composer: { ...err, open: true } }, { covering: false });
  assert.match(h2, /Posts could not be read/);
  A._seedJournalPostMenu(ARTIST, { posts: [] }, NOW);
  const none = A.composerModel(baseCtx(), NOW);
  assert.equal(none.postsState, 'ready');
  const h3 = V.renderJournalPanel({ state: 'ready', provenance: 'local', notes: [], sections: A.buildSections([], {}, NOW), composer: { ...none, open: true } }, { covering: false });
  assert.match(h3, /No posts yet/);
  assert.doesNotMatch(h3, /could not be read/);
});

test('post menu: another artist\'s list is never offered', () => {
  A._resetJournalCache();
  A._seedJournalPostMenu('someone-else', POSTS, NOW);
  const c = A.composerModel(baseCtx(), NOW);
  assert.deepEqual(c.posts, []);
  assert.equal(c.postsState, 'loading');
});

test('post menu: read once per artist via postHistory.load, only with the composer open in an open dock', async () => {
  A._resetJournalCache();
  const calls = [];
  const prev = globalThis.window;
  globalThis.window = { api: { v2: {
    postHistory: { load: async (id, opts) => { calls.push([id, opts]); return POSTS; } },
  } } };
  try {
    let renders = 0;
    const closed = baseCtx({ journalOpen: false, journalComposerOpen: true, _render() { renders += 1; } });
    A.loadJournalVM(closed, { now: NOW });
    const noComposer = baseCtx({ journalOpen: true, _render() { renders += 1; } });
    A._seedJournalCache(ARTIST, { generatedAt: 'x', notes: [] });
    A.loadJournalVM(noComposer, { now: NOW });
    assert.equal(calls.length, 0, 'a closed dock or a closed composer never reads posts');
    const open = baseCtx({ journalOpen: true, journalComposerOpen: true, _render() { renders += 1; } });
    A.loadJournalVM(open, { now: NOW });
    A.loadJournalVM(open, { now: NOW });
    await new Promise((r) => setTimeout(r, 0));
    assert.deepEqual(calls, [[ARTIST, { limit: A.POST_MENU_MAX, offset: 0, sort: 'recent' }]]);
    assert.equal(renders, 1, 'the landing read re-renders once');
    assert.equal(A.composerModel(open, NOW).posts.length, 2);
    A.loadJournalVM(open, { now: NOW });
    await new Promise((r) => setTimeout(r, 0));
    assert.equal(calls.length, 1, 'once per artist');
  } finally {
    globalThis.window = prev;
    A._resetJournalCache();
  }
});

test('post menu: choosing a post keeps its label on the draft; the empty choice falls back to the artist', () => {
  A._resetJournalCache();
  A._seedJournalPostMenu(ARTIST, POSTS, NOW);
  const ctx = baseCtx({ journalComposerOpen: true, _render() {} });
  H.actions['journal-draft-post']({ value: 'post:1644' }, ctx, 'change');
  assert.equal(ctx.journalDraft.scopeKey, 'post:1644');
  assert.equal(ctx.journalDraft.scopeLabel, 'TikTok post · Sep 19');
  assert.equal(A.composerModel(ctx, NOW).postKey, 'post:1644');
  assert.deepEqual(A.scopeFromKey('post:1644'), { scopeType: 'post', scopeRef: '1644' });
  H.actions['journal-draft-post']({ value: '' }, ctx, 'change');
  assert.equal(ctx.journalDraft.scopeKey, 'artist');
  assert.equal(H.actions['journal-draft-post']({ value: 'post:1' }, ctx, 'click'), undefined, 'change events only');
});

test('post menu: every interpolation is escaped', () => {
  A._resetJournalCache();
  A._seedJournalPostMenu(ARTIST, { posts: [{ id: '9"><b>', platform: 'instagram', caption: '<script>x</script>', publishedAt: '2026-09-17' }] }, NOW);
  const c = A.composerModel(baseCtx(), NOW);
  const html = V.renderJournalPanel({ state: 'ready', provenance: 'local', notes: [], sections: A.buildSections([], {}, NOW), composer: { ...c, open: true } }, { covering: false });
  assert.doesNotMatch(html, /<script>|<b>/);
  assert.match(html, /&lt;script&gt;/);
});

// ── 3 · row actions in the flow ────────────────────────────────────────────

test('row actions sit in the row\'s last line, beside the facts, never absolutely over the words', () => {
  const html = panel();
  assert.match(html, /<div class="jr-item-foot"><p class="jr-item-meta">.*?<\/p>\s*<div class="jr-item-actions">/s);
  const css = read('renderer/social/styles/30-journal.css');
  const rule = css.match(/\n\.jr-item-actions \{([^}]*)\}/);
  assert.ok(rule, '.jr-item-actions has its own rule');
  assert.doesNotMatch(rule[1], /position:\s*absolute/);
  assert.match(css, /\.jr-item-foot \{[^}]*grid-template-columns: minmax\(0, 1fr\) auto;/);
  // Revealed on hover AND on keyboard focus (§7).
  assert.match(css, /\.jr-item:focus-within \.jr-item-actions \{ opacity: 1; \}/);
  // The About row is one line (menus ellipsize) — no wrap.
  assert.match(css, /\.jr-about-chips \{[^}]*flex-wrap: nowrap;/);
});

// ── 4 · source comments cite files that exist ──────────────────────────────

test('source comments cite test files that exist', () => {
  for (const rel of [
    'electron/v2/db/schema/058_journal_tasks.sql',
    'renderer/social/screens/journal/adapter.js',
    'renderer/social/screens/journal/view.js',
    'renderer/social/screens/journal/handlers.js',
    'electron/v2/write-models/journal.js',
  ]) {
    for (const m of read(rel).matchAll(/tests\/([\w.-]+\.test\.js)/g)) {
      assert.ok(fs.existsSync(path.join(ROOT, 'tests', m[1])), `${rel} cites tests/${m[1]}, which does not exist`);
    }
  }
});
