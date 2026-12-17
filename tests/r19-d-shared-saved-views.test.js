'use strict';

// tests/r19-d-shared-saved-views.test.js — 1.9 Plan D, Group 0, Task 11 (HIGH
// RISK: a new stored key). One saved-views store, kept on this Mac:
// core/saved-views.js owns `views.saved.v1` in renderer localStorage. A view
// is a filter only (tokens and scope), per screen and per artist. The key is
// outside the export allow-list (BOARD_KEY_RE) on both sides, so it never
// leaves this Mac, and localStorage is never synced. A record that cannot be
// read is shown as no views and is never written by a read. Rename and delete
// are undone through the one undo stack.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.join(__dirname, '..');
const SOCIAL = path.join(ROOT, 'renderer', 'social');
const url = (...p) => pathToFileURL(path.join(SOCIAL, ...p)).href;
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

// The regex literal assigned to `name` in a source text.
function regexFrom(src, name) {
  const m = src.match(new RegExp(`${name}\\s*=\\s*\\/(.+)\\/([a-z]*);`));
  assert.ok(m, `no regex literal for ${name}`);
  return new RegExp(m[1], m[2]);
}

function memoryStorage() {
  const m = new Map();
  return {
    failWrites: false,
    failReads: false,
    quota: false,
    writes: 0,
    get length() { return m.size; },
    key(i) { return Array.from(m.keys())[i] ?? null; },
    getItem(k) { if (this.failReads) throw new Error('SecurityError'); return m.has(k) ? m.get(k) : null; },
    setItem(k, v) {
      if (this.quota) { const e = new Error('The quota has been exceeded.'); e.name = 'QuotaExceededError'; throw e; }
      if (this.failWrites) throw new Error('write failed');
      this.writes += 1;
      m.set(k, String(v));
    },
    removeItem(k) { this.writes += 1; m.delete(k); },
    clear() { m.clear(); },
  };
}

const toasts = [];
const warns = [];
let ls;
let SV;
let SS;
let U;
let FL;
let PA;
let KIT;
const realWarn = console.warn;

test.before(async () => {
  globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);
  console.warn = (...a) => { warns.push(a.join(' ')); };
  SV = await import(url('core', 'saved-views.js'));
  SS = await import(url('core', 'scope-state.js'));
  U = await import(url('core', 'undo-stack.js'));
  FL = await import(url('core', 'focus-layers.js'));
  PA = await import(url('adapters', 'pins-adapter.js'));
  KIT = await import(url('components', 'kit', 'index.js'));
});
test.after(() => { console.warn = realWarn; delete globalThis.localStorage; delete globalThis.__SA_TOAST_SPY__; });
test.beforeEach(() => {
  ls = memoryStorage();
  globalThis.localStorage = ls;
  toasts.length = 0;
  warns.length = 0;
  U.clearUndo();
  FL.__resetFocusLayersForTest();
  SV.__resetSavedViewsForTest();
});

const NOW = Date.parse('2026-11-16T15:00:00Z');
const LATER = Date.parse('2026-12-01T15:00:00Z');
const REELS = [{ key: 'type', value: 'reel', label: 'Reels' }];
const GOOD_VIEW = Object.freeze({
  id: 'view-good', screen: 'content', accountId: 'acc-mel', name: 'Good', tokens: REELS, scope: { preset: '28d' }, savedAt: NOW,
});
const stored = () => ls.getItem(SV.SAVED_VIEWS_KEY);
const save = (o, now = NOW) => SV.saveView({ screen: 'content', accountId: 'acc-mel', tokens: REELS, scope: null, ...o }, { now });
const DEAD = 'That change can’t be undone any more. Nothing changed.';

// ── the plan's tests ─────────────────────────────────────────────────────────

test('the key stays on this Mac: it is outside the export allow-list on both sides', () => {
  assert.equal(SV.SAVED_VIEWS_KEY, 'views.saved.v1');
  assert.equal(PA.BOARD_KEY_RE.test(SV.SAVED_VIEWS_KEY), false);
  assert.equal(regexFrom(read('electron/workspace-transfer.js'), 'BOARD_KEY_RE').test(SV.SAVED_VIEWS_KEY), false);
  // Nothing outside the one module names the key: no second reader or writer,
  // nothing in main reads it for sync.
  const hits = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) { if (ent.name !== 'node_modules') walk(p); } else if (/\.(c?js|mjs|html)$/.test(ent.name) && fs.readFileSync(p, 'utf8').includes('views.saved.v1')) hits.push(path.relative(ROOT, p));
    }
  };
  walk(path.join(ROOT, 'renderer'));
  walk(path.join(ROOT, 'electron'));
  assert.deepEqual(hits, [path.join('renderer', 'social', 'core', 'saved-views.js')]);
});

test('save, list, apply: per screen and per artist; a preset is re-anchored to the day it is applied', () => {
  const r = SV.saveView({ screen: 'content', accountId: 'acc-mel', name: 'Reels, last 28 days', tokens: REELS, scope: SS.scopeFor('28d', NOW) }, { now: NOW });
  assert.equal(r.ok, true);
  assert.deepEqual(SV.viewsForField('content', 'acc-mel'), [{ id: r.view.id, name: 'Reels, last 28 days' }]);
  assert.deepEqual(SV.listViews('releases', 'acc-mel'), []);
  assert.deepEqual(SV.listViews('content', 'acc-delia'), []);
  assert.deepEqual(SV.applyView('content', 'acc-mel', r.view.id, { now: LATER }), { tokens: REELS, scope: SS.scopeFor('28d', LATER) });
  assert.equal(SV.activeViewFor('content', 'acc-mel', { tokens: REELS.slice().reverse(), scope: SS.scopeFor('28d', LATER) }), r.view.id);
  assert.throws(() => SV.listViews('today', 'acc-mel'), TypeError);
});

test('a custom range is kept as its two days; no scope clears the scope', () => {
  const c = SV.saveView({ screen: 'releases', accountId: 'acc-mel', name: 'Fall', tokens: REELS, scope: SS.setScopeFromBrush('2026-09-01', '2026-10-31') }, { now: NOW });
  assert.deepEqual(c.view.scope, { from: '2026-09-01', to: '2026-10-31' });
  assert.deepEqual(SV.applyView('releases', 'acc-mel', c.view.id, { now: LATER }).scope, SS.setScopeFromBrush('2026-09-01', '2026-10-31'));
  const n = SV.saveView({ screen: 'releases', accountId: 'acc-mel', name: 'Any time', tokens: REELS, scope: null }, { now: NOW });
  assert.equal(SV.applyView('releases', 'acc-mel', n.view.id, { now: LATER }).scope, null);
});

test('a duplicate name is suffixed on save and refused on rename', () => {
  SV.saveView({ screen: 'content', accountId: 'acc-mel', name: 'Reels', tokens: REELS, scope: null }, { now: NOW });
  const b = SV.saveView({ screen: 'content', accountId: 'acc-mel', name: ' reels ', tokens: REELS, scope: null }, { now: NOW });
  assert.equal(b.view.name, 'reels (2)');
  assert.deepEqual(SV.renameView('content', 'acc-mel', b.view.id, 'REELS'), { ok: false, reason: 'duplicate', text: 'A view with that name already exists.' });
  assert.deepEqual(SV.renameView('content', 'acc-mel', b.view.id, '   '), { ok: false, reason: 'name', text: 'A view needs a name.' });
  assert.equal(SV.renameView('content', 'acc-mel', b.view.id, 'TikTok reels').view.name, 'TikTok reels');
});

test('delete has Undo, which puts the view back where it was', async () => {
  const a = SV.saveView({ screen: 'files', accountId: null, name: 'Flyers', tokens: [{ key: 'type', value: 'flyer', label: 'Flyers' }], scope: null }, { now: NOW });
  SV.saveView({ screen: 'files', accountId: null, name: 'Logos', tokens: [{ key: 'type', value: 'logo', label: 'Logos' }], scope: null }, { now: NOW + 1 });
  SV.deleteView('files', null, a.view.id);
  assert.deepEqual(SV.listViews('files', null).map((v) => v.name), ['Logos']);
  assert.equal(toasts.at(-1).text, 'View deleted: Flyers.');
  assert.deepEqual(await U.undoLast(), { ok: true, label: 'Deleted the view “Flyers”.', reason: null });
  assert.deepEqual(SV.listViews('files', null).map((v) => v.name), ['Logos', 'Flyers']);
});

test('a corrupt or oversized value reads as no views and never throws; one bad entry is dropped, the rest kept', () => {
  ls.setItem(SV.SAVED_VIEWS_KEY, '{not json'); assert.deepEqual(SV.listViews('content', 'acc-mel'), []);
  ls.setItem(SV.SAVED_VIEWS_KEY, 'x'.repeat(SV.VIEW_LIMITS.raw + 1)); assert.deepEqual(SV.listViews('content', 'acc-mel'), []);
  ls.setItem(SV.SAVED_VIEWS_KEY, JSON.stringify({ v: 1, views: [GOOD_VIEW, { id: 'bad', screen: 'content' }] }));
  assert.deepEqual(SV.listViews('content', GOOD_VIEW.accountId).map((v) => v.id), [GOOD_VIEW.id]);
  assert.equal(SV.saveView({ screen: 'content', accountId: 'acc-mel', name: 'New', tokens: REELS, scope: null }, { now: NOW }).ok, true);
});

test('a full list, too many filters, or a failed write are refused in words, and nothing changes', () => {
  for (let i = 0; i < 24; i += 1) SV.saveView({ screen: 'content', accountId: 'acc-mel', name: `V${i}`, tokens: REELS, scope: null }, { now: NOW + i });
  const before = stored();
  assert.deepEqual(SV.saveView({ screen: 'content', accountId: 'acc-mel', name: 'One more', tokens: REELS, scope: null }, { now: NOW }),
    { ok: false, reason: 'full', text: 'This screen holds 24 saved views. Delete one to save another.' });
  assert.deepEqual(SV.saveView({ screen: 'releases', accountId: 'acc-mel', name: 'Many', tokens: Array.from({ length: 21 }, (_, i) => ({ key: 'k', value: String(i), label: String(i) })), scope: null }, { now: NOW }),
    { ok: false, reason: 'tokens', text: 'A view holds up to 20 filters.' });
  ls.failWrites = true;
  assert.deepEqual(SV.saveView({ screen: 'releases', accountId: 'acc-mel', name: 'X', tokens: REELS, scope: null }, { now: NOW }),
    { ok: false, reason: 'write', text: 'Could not save this view. Nothing changed.' });
  assert.equal(stored(), before);
  // Another artist's list is its own: acc-delia can still save.
  ls.failWrites = false;
  assert.equal(SV.saveView({ screen: 'content', accountId: 'acc-delia', name: 'K', tokens: REELS, scope: null }, { now: NOW }).ok, true);
});

test('views of a removed artist are never listed and are deleted by removeViewsFor', () => {
  SV.saveView({ screen: 'content', accountId: 'acc-gone', name: 'Old', tokens: REELS, scope: null }, { now: NOW });
  assert.deepEqual(SV.listViews('content', 'acc-mel').map((v) => v.name).includes('Old'), false);
  assert.equal(SV.removeViewsFor('acc-gone'), 1);
  assert.equal(JSON.parse(ls.getItem(SV.SAVED_VIEWS_KEY)).views.some((v) => v.accountId === 'acc-gone'), false);
});

test('the field gets exactly K4’s shape', () => {
  const r = SV.saveView({ screen: 'content', accountId: 'acc-mel', name: 'Reels', tokens: REELS, scope: null }, { now: NOW });
  const html = KIT.filterField({ id: 'cf', tokens: REELS, views: SV.viewsForField('content', 'acc-mel'), activeView: SV.activeViewFor('content', 'acc-mel', { tokens: REELS, scope: null }), actionPrefix: 'content-filter' });
  assert.match(html, new RegExp(`data-action="content-filter-apply-view"[^>]*data-view="${r.view.id}"[^>]*aria-pressed="true"`));
  assert.doesNotMatch(html, /content-filter-save-view/);
});

// ── the stored shape ─────────────────────────────────────────────────────────

test('the stored record is { v: 1, views } and a view holds the filter only: no data, no numbers, no sort or layout', () => {
  const r = save({ name: 'Reels', scope: SS.scopeFor('7d', NOW), sort: 'views-desc', layout: 'grid', rows: [{ views: 1200 }] });
  const rec = JSON.parse(stored());
  assert.deepEqual(Object.keys(rec).sort(), ['v', 'views']);
  assert.equal(rec.v, 1);
  assert.deepEqual(rec.views, [{ id: r.view.id, screen: 'content', accountId: 'acc-mel', name: 'Reels', tokens: REELS, scope: { preset: '7d' }, savedAt: NOW }]);
  assert.deepEqual(r.view, rec.views[0]);
});

test('limits: long names, keys, values and labels are clipped; a suffixed name still fits', () => {
  const long = 'N'.repeat(80);
  const r = save({ name: long, tokens: [{ key: 'k'.repeat(50), value: 'v'.repeat(250), label: 'l'.repeat(90) }] });
  assert.equal(r.view.name, 'N'.repeat(60));
  assert.deepEqual(r.view.tokens, [{ key: 'k'.repeat(40), value: 'v'.repeat(200), label: 'l'.repeat(80) }]);
  const again = save({ name: long });
  assert.equal(again.view.name.length <= 60, true);
  assert.match(again.view.name, / \(2\)$/);
  assert.deepEqual(SV.listViews('content', 'acc-mel').map((v) => v.id), [again.view.id, r.view.id], 'both still read back');
  assert.deepEqual(SV.VIEW_LIMITS, { perList: 24, tokens: 20, name: 60, key: 40, value: 200, label: 80, raw: 262144 });
});

test('suggestViewName joins the labels, clipped to 40; no tokens gives "Saved view"; a blank name on save takes the suggestion', () => {
  assert.equal(SV.suggestViewName(REELS), 'Reels');
  assert.equal(SV.suggestViewName([{ key: 'a', value: '1', label: 'TikTok' }, { key: 'b', value: '2', label: 'Since Nov 1' }]), 'TikTok, Since Nov 1');
  assert.equal(SV.suggestViewName([{ key: 'a', value: '1', label: 'x'.repeat(30) }, { key: 'b', value: '2', label: 'y'.repeat(30) }]).length, 40);
  assert.equal(SV.suggestViewName([]), 'Saved view');
  assert.equal(SV.suggestViewName(null), 'Saved view');
  assert.equal(save({ name: '   ' }).view.name, 'Reels');
  assert.equal(save({ name: '', tokens: [] }).view.name, 'Saved view');
});

test('a saved view never names a screen outside content, releases and files', () => {
  assert.deepEqual(SV.SAVED_VIEW_SCREENS, ['content', 'releases', 'files']);
  for (const fn of [() => SV.saveView({ screen: 'today', accountId: 'a', name: 'x', tokens: [], scope: null }, { now: NOW }),
    () => SV.viewsForField('explore', 'a'), () => SV.applyView(undefined, 'a', 'x', { now: NOW }),
    () => SV.renameView('reports', 'a', 'x', 'y'), () => SV.deleteView('', 'a', 'x'), () => SV.activeViewFor('x', 'a', { tokens: [], scope: null })]) {
    assert.throws(fn, TypeError);
  }
  assert.equal(stored(), null);
});

test('scopeToStored: a preset as its preset, a brush or a zoom as its two UTC days, no scope as null', () => {
  assert.equal(SV.scopeToStored(null), null);
  assert.deepEqual(SV.scopeToStored(SS.scopeFor('all', NOW)), { preset: 'all' });
  assert.deepEqual(SV.scopeToStored(SS.scopeFor('90d', NOW)), { preset: '90d' });
  assert.deepEqual(SV.scopeToStored(SS.setScopeFromBrush('2026-10-31', '2026-09-01')), { from: '2026-09-01', to: '2026-10-31' });
  const zoom = SS.setScopeFromZoom('M', { nowMs: NOW });
  const z = SV.scopeToStored(zoom);
  assert.deepEqual(z, { from: new Date(zoom.startMs).toISOString().slice(0, 10), to: new Date(zoom.endMs).toISOString().slice(0, 10) });
  assert.equal(SV.scopeToStored({ startMs: null, endMs: null, preset: null }), null);
});

test('activeViewFor: tokens as a set of key=value and the same scope; anything else is no active view', () => {
  const r = save({ name: 'Two', tokens: [...REELS, { key: 'platform', value: 'tiktok', label: 'TikTok' }], scope: SS.scopeFor('7d', NOW) });
  const both = [{ key: 'platform', value: 'tiktok', label: 'TikTok' }, ...REELS];
  assert.equal(SV.activeViewFor('content', 'acc-mel', { tokens: both, scope: SS.scopeFor('7d', LATER) }), r.view.id);
  assert.equal(SV.activeViewFor('content', 'acc-mel', { tokens: both, scope: SS.scopeFor('28d', NOW) }), null);
  assert.equal(SV.activeViewFor('content', 'acc-mel', { tokens: REELS, scope: SS.scopeFor('7d', NOW) }), null);
  assert.equal(SV.activeViewFor('content', 'acc-mel', { tokens: both, scope: null }), null);
  assert.equal(SV.activeViewFor('content', 'acc-delia', { tokens: both, scope: SS.scopeFor('7d', NOW) }), null);
  assert.equal(SV.applyView('content', 'acc-mel', 'no-such-id', { now: NOW }), null);
});

test('applyView hands back copies: changing them changes nothing stored', () => {
  const r = save({ name: 'Reels' });
  const a = SV.applyView('content', 'acc-mel', r.view.id, { now: NOW });
  a.tokens[0].value = 'story';
  SV.listViews('content', 'acc-mel')[0].tokens.push({ key: 'x', value: 'y', label: 'z' });
  assert.deepEqual(SV.applyView('content', 'acc-mel', r.view.id, { now: NOW }).tokens, REELS);
});

// ── rename and its undo ──────────────────────────────────────────────────────

test('rename has Undo: the old name comes back, and the screen is told', async () => {
  const r = save({ name: 'Reels' });
  let told = 0;
  const res = SV.renameView('content', 'acc-mel', r.view.id, '  Short reels  ', { onUndone: () => { told += 1; } });
  assert.equal(res.ok, true);
  assert.equal(res.view.name, 'Short reels');
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['success', 'View renamed: Short reels.']]);
  assert.equal(U.canUndo(), true);
  assert.deepEqual(await U.undoLast(), { ok: true, label: 'Renamed the view “Reels” to “Short reels”.', reason: null });
  assert.deepEqual(SV.viewsForField('content', 'acc-mel'), [{ id: r.view.id, name: 'Reels' }]);
  assert.equal(told, 1);
  assert.equal(toasts.at(-1).text, 'View renamed back: Reels.');
});

test('a rename to the same name changes nothing and adds no undo; a missing view is said in words', () => {
  const r = save({ name: 'Reels' });
  const writes = ls.writes;
  assert.deepEqual(SV.renameView('content', 'acc-mel', r.view.id, ' Reels '), { ok: true, view: SV.listViews('content', 'acc-mel')[0] });
  assert.equal(ls.writes, writes);
  assert.equal(U.canUndo(), false);
  assert.deepEqual(SV.renameView('content', 'acc-mel', 'gone', 'X'), { ok: false, reason: 'missing', text: 'That view is no longer saved. Nothing changed.' });
  assert.deepEqual(SV.renameView('content', 'acc-delia', r.view.id, 'X').reason, 'missing', 'another artist cannot rename it');
});

test('the undo of a rename is refused in the stack’s one line when its old name was taken meanwhile', async () => {
  const r = save({ name: 'Short reels' });
  SV.renameView('content', 'acc-mel', r.view.id, 'Long reels');
  // A save pushes nothing on the stack, so the rename stays the newest entry.
  save({ name: 'short REELS' }, NOW + 1);
  const before = stored();
  toasts.length = 0;
  const refused = await U.undoLast();
  assert.deepEqual(refused, { ok: false, label: 'Renamed the view “Short reels” to “Long reels”.', reason: 'Not undone: another view is called “Short reels” now.' });
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Not undone: another view is called “Short reels” now.']]);
  assert.equal(stored(), before);
  assert.equal(SV.listViews('content', 'acc-mel').find((v) => v.id === r.view.id).name, 'Long reels');
});

test('the undo of a rename is dead once the view is deleted or renamed again: nothing runs, the stack says so once', async () => {
  const r = save({ name: 'Reels' });
  SV.renameView('content', 'acc-mel', r.view.id, 'Short reels');
  const entries = U.canUndo();
  assert.equal(entries, true);
  // Renamed again behind the stack's back (another window): the entry is dead.
  const rec = JSON.parse(stored());
  rec.views[0].name = 'Elsewhere';
  ls.setItem(SV.SAVED_VIEWS_KEY, JSON.stringify(rec));
  toasts.length = 0;
  assert.deepEqual(await U.undoLast(), { ok: false, label: 'Renamed the view “Reels” to “Short reels”.', reason: DEAD });
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['info', DEAD]]);
  assert.equal(SV.listViews('content', 'acc-mel')[0].name, 'Elsewhere');
});

test('a rename whose write fails is refused in words and adds no undo', () => {
  const r = save({ name: 'Reels' });
  const before = stored();
  ls.quota = true;
  assert.deepEqual(SV.renameView('content', 'acc-mel', r.view.id, 'Short'), { ok: false, reason: 'write', text: 'Could not save this view. Nothing changed.' });
  assert.equal(stored(), before);
  assert.equal(U.canUndo(), false);
  assert.deepEqual(toasts, []);
});

test('the undo of a rename whose write fails says the stack’s default line and leaves the new name', async () => {
  const r = save({ name: 'Reels' });
  SV.renameView('content', 'acc-mel', r.view.id, 'Short');
  ls.failWrites = true;
  toasts.length = 0;
  assert.deepEqual(await U.undoLast(), { ok: false, label: 'Renamed the view “Reels” to “Short”.', reason: null });
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Couldn’t undo. Nothing changed.']]);
  assert.equal(SV.listViews('content', 'acc-mel')[0].name, 'Short');
});

// ── delete and its undo ──────────────────────────────────────────────────────

test('delete: the toast’s own Undo and ⌘Z run the same entry; the undo is dead once the view is back', async () => {
  const r = save({ name: 'Reels' });
  let told = 0;
  const d = SV.deleteView('content', 'acc-mel', r.view.id, { onUndone: () => { told += 1; } });
  assert.equal(d.ok, true);
  assert.equal(d.view.name, 'Reels');
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['success', 'View deleted: Reels.']]);
  assert.deepEqual(await U.undoLast(), { ok: true, label: 'Deleted the view “Reels”.', reason: null });
  assert.equal(told, 1);
  assert.equal(toasts.at(-1).text, 'View restored: Reels.');
  assert.deepEqual(SV.listViews('content', 'acc-mel').map((v) => v.id), [r.view.id], 'same id, same view');
  assert.equal(await U.undoLast(), null, 'nothing left to undo');
});

test('a deleted view whose name was taken meanwhile comes back as "<name> (2)"', async () => {
  const r = save({ name: 'Reels' });
  SV.deleteView('content', 'acc-mel', r.view.id);
  const id = U.canUndo();
  assert.equal(id, true);
  // Save a new "Reels" without pushing anything on the stack.
  save({ name: 'Reels', tokens: [{ key: 'type', value: 'story', label: 'Stories' }] }, NOW + 5);
  assert.deepEqual((await U.undoLast()).ok, true);
  assert.deepEqual(SV.listViews('content', 'acc-mel').map((v) => v.name), ['Reels', 'Reels (2)']);
});

test('the undo of a delete is refused when the list filled up meanwhile', async () => {
  const r = save({ name: 'Old' });
  SV.deleteView('content', 'acc-mel', r.view.id);
  for (let i = 0; i < 24; i += 1) save({ name: `V${i}` }, NOW + 10 + i);
  const before = stored();
  toasts.length = 0;
  const res = await U.undoLast();
  assert.deepEqual(res, { ok: false, label: 'Deleted the view “Old”.', reason: 'Not undone: that list holds 24 saved views now.' });
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Not undone: that list holds 24 saved views now.']]);
  assert.equal(stored(), before);
});

test('the undo of a delete whose write fails says the stack’s default line', async () => {
  const r = save({ name: 'Reels' });
  SV.deleteView('content', 'acc-mel', r.view.id);
  ls.quota = true;
  toasts.length = 0;
  assert.deepEqual(await U.undoLast(), { ok: false, label: 'Deleted the view “Reels”.', reason: null });
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Couldn’t undo. Nothing changed.']]);
  ls.quota = false;
  assert.deepEqual(SV.listViews('content', 'acc-mel'), []);
});

test('a delete whose write fails says so in one error toast, keeps the view and adds no undo', () => {
  const r = save({ name: 'Reels' });
  const before = stored();
  ls.failWrites = true;
  const d = SV.deleteView('content', 'acc-mel', r.view.id);
  assert.equal(d.ok, false);
  assert.equal(d.reason, 'write');
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Could not delete this view. Nothing changed.']]);
  assert.equal(stored(), before);
  assert.equal(U.canUndo(), false);
});

test('deleting a view that is not in that list changes nothing and shows nothing', () => {
  const r = save({ name: 'Reels' });
  const writes = ls.writes;
  assert.deepEqual(SV.deleteView('content', 'acc-delia', r.view.id), { ok: false, view: null, reason: 'missing', text: 'That view is no longer saved. Nothing changed.' });
  assert.equal(ls.writes, writes);
  assert.deepEqual(toasts, []);
  assert.equal(U.canUndo(), false);
});

test('⌘Z behind an open sheet runs no saved-view undo (the stack’s modal rule)', async () => {
  const r = save({ name: 'Reels' });
  SV.deleteView('content', 'acc-mel', r.view.id);
  const sheet = { tagName: 'DIV', isContentEditable: false, contains: () => false };
  FL.pushLayer({ root: sheet, opener: null, modal: true });
  assert.equal(await U.menuUndo(), null);
  assert.deepEqual(SV.listViews('content', 'acc-mel'), []);
});

// ── a record that cannot be read ────────────────────────────────────────────

test('a record that cannot be read is never written by a read', () => {
  const cases = ['{not json', 'null', '[]', '"text"', JSON.stringify({ v: 1 }), JSON.stringify({ v: 1, views: {} }), JSON.stringify({ views: [] }),
    'x'.repeat(SV.VIEW_LIMITS.raw + 1), JSON.stringify({ v: 2, views: [GOOD_VIEW] })];
  for (const raw of cases) {
    ls.setItem(SV.SAVED_VIEWS_KEY, raw);
    const writes = ls.writes;
    assert.deepEqual(SV.listViews('content', 'acc-mel'), [], raw.slice(0, 40));
    assert.deepEqual(SV.viewsForField('content', 'acc-mel'), []);
    assert.equal(SV.activeViewFor('content', 'acc-mel', { tokens: REELS, scope: { preset: '28d' } }), null);
    assert.equal(SV.applyView('content', 'acc-mel', GOOD_VIEW.id, { now: NOW }), null);
    assert.equal(SV.renameView('content', 'acc-mel', GOOD_VIEW.id, 'X').reason, 'missing');
    assert.equal(SV.deleteView('content', 'acc-mel', GOOD_VIEW.id).reason, 'missing');
    assert.equal(SV.removeViewsFor('acc-mel'), 0);
    assert.equal(ls.writes, writes, 'no write');
    assert.equal(stored(), raw, 'left byte for byte');
  }
});

test('a bad record warns once per session, never per read', () => {
  ls.setItem(SV.SAVED_VIEWS_KEY, '{not json');
  SV.listViews('content', 'acc-mel'); SV.listViews('releases', 'acc-mel'); SV.viewsForField('files', null);
  assert.deepEqual(warns, ['[saved-views] unreadable store; starting empty']);
});

test('only a value that does not parse, or a v1 record with no views array, is replaced by a save', () => {
  for (const raw of ['{not json', JSON.stringify({ v: 1, views: 'x' }), JSON.stringify({ v: 1 }), 'x'.repeat(SV.VIEW_LIMITS.raw + 1)]) {
    ls.setItem(SV.SAVED_VIEWS_KEY, raw);
    const r = save({ name: 'New' });
    assert.equal(r.ok, true, raw.slice(0, 30));
    assert.deepEqual(JSON.parse(stored()), { v: 1, views: [r.view] });
  }
});

// S5-F (I2): any `v` other than the number 1 is another version's record.
test('a record written by another version refuses every write and stays byte for byte', async () => {
  const others = [
    JSON.stringify({ v: 2, views: [GOOD_VIEW], extra: { kept: true } }),
    JSON.stringify({ v: '2', views: [GOOD_VIEW] }),
    JSON.stringify({ v: 0, views: [] }),
    JSON.stringify({ v: '1', views: [GOOD_VIEW] }),
    JSON.stringify({ v: 1.5, views: [GOOD_VIEW] }),
    JSON.stringify({ views: [GOOD_VIEW] }),
    'null', '[]', '"text"', '42',
  ];
  for (const raw of others) {
    // A delete made before the record was replaced: its undo must not write either.
    ls.setItem(SV.SAVED_VIEWS_KEY, '');
    const d = save({ name: 'Undo me' });
    SV.deleteView('content', 'acc-mel', d.view.id);
    ls.setItem(SV.SAVED_VIEWS_KEY, raw);
    const writes = ls.writes;
    assert.deepEqual(save({ name: 'New' }), { ok: false, reason: 'write', text: 'Could not save this view. Nothing changed.' }, raw);
    assert.deepEqual(SV.listViews('content', 'acc-mel'), [], raw);
    assert.equal(SV.renameView('content', 'acc-mel', GOOD_VIEW.id, 'X').reason, 'missing', raw);
    assert.equal(SV.deleteView('content', 'acc-mel', GOOD_VIEW.id).reason, 'missing', raw);
    assert.equal(SV.removeViewsFor('acc-mel'), 0, raw);
    assert.equal((await U.undoLast()).ok, false, raw);
    assert.equal(ls.writes, writes, raw);
    assert.equal(stored(), raw, raw);
  }
  assert.deepEqual(warns, ['[saved-views] store written by another version; showing no views and leaving it as it is']);
});

// S5-F (I1): no write ever drops an entry a person could still recover.
test('the next write keeps the entries it cannot read, unlisted and uncounted, verbatim', () => {
  const held = [{ id: 'bad', screen: 'content' }, { ...GOOD_VIEW, id: 'b2', screen: 'today' }, { ...GOOD_VIEW, id: 'b3', name: '' },
    { ...GOOD_VIEW, id: 'b4', scope: { preset: '14d' } }, { ...GOOD_VIEW, id: 'b5', scope: { from: '2026-13-01', to: '2026-12-01' } },
    { ...GOOD_VIEW, id: 'b6', tokens: Array.from({ length: 21 }, () => REELS[0]) }, { ...GOOD_VIEW, id: 'b7', name: 'n'.repeat(61) },
    { ...GOOD_VIEW, id: 'b8', savedAt: 'yesterday' }, { ...GOOD_VIEW, id: 'b9', tokens: [{ key: '', value: 'x', label: 'y' }] }];
  ls.setItem(SV.SAVED_VIEWS_KEY, JSON.stringify({ v: 1, views: [GOOD_VIEW, ...held, null, 7, ['x']] }));
  assert.deepEqual(SV.listViews('content', 'acc-mel'), [GOOD_VIEW]);
  const r = save({ name: 'New' }, NOW + 1);
  assert.deepEqual(JSON.parse(stored()).views, [r.view, GOOD_VIEW, ...held], 'held kept verbatim; null, 7 and an array are not views');
  // Held entries are never counted against a list's limit: 23 more fit beside GOOD_VIEW and New... and no more.
  for (let i = 0; i < 22; i += 1) assert.equal(save({ name: `V${i}` }, NOW + 2 + i).ok, true, `V${i}`);
  assert.equal(save({ name: 'One more' }).reason, 'full');
  assert.deepEqual(JSON.parse(stored()).views.slice(-held.length), held);
});

test('an entry from another build keeps its unknown fields; a calendar entry survives a save on Files and goes with its artist', async () => {
  // A newer build's fields, at the top of the entry and inside a token and the scope.
  const pinnedGood = { ...GOOD_VIEW, pinned: true, tokens: [{ ...REELS[0], label: 'Not reels', op: 'not' }], scope: { preset: '28d', anchor: 'release' } };
  const storedGood = () => JSON.parse(stored()).views.find((v) => v.id === GOOD_VIEW.id);
  const cal = { id: 'cal-1', screen: 'calendar', accountId: 'acc-mel', name: 'Shows', tokens: [], scope: { preset: '14d' }, savedAt: NOW, color: 'red' };
  ls.setItem(SV.SAVED_VIEWS_KEY, JSON.stringify({ v: 1, views: [pinnedGood, cal], note: 'kept' }));
  const f = SV.saveView({ screen: 'files', accountId: null, name: 'Flyers', tokens: REELS, scope: null }, { now: NOW + 1 });
  assert.equal(f.ok, true);
  const rec = JSON.parse(stored());
  assert.equal(rec.note, 'kept', 'unknown fields of the record survive');
  assert.deepEqual(rec.views, [f.view, pinnedGood, cal]);
  assert.deepEqual(storedGood(), pinnedGood, 'an untouched view is written back as stored, token and scope fields included');
  // Nothing handed out carries the stored entry's extra fields.
  const shown = { ...GOOD_VIEW, tokens: [{ ...REELS[0], label: 'Not reels' }], scope: { preset: '28d' } };
  assert.deepEqual(SV.listViews('content', 'acc-mel'), [shown]);
  const renamed = SV.renameView('content', 'acc-mel', GOOD_VIEW.id, 'Better');
  assert.deepEqual(Object.keys(renamed.view).sort(), ['accountId', 'id', 'name', 'savedAt', 'scope', 'screen', 'tokens']);
  assert.deepEqual(storedGood(), { ...pinnedGood, name: 'Better' }, 'a rename changes only the name');
  const del = SV.deleteView('content', 'acc-mel', GOOD_VIEW.id);
  assert.equal('pinned' in del.view, false);
  assert.deepEqual((await U.undoLast()).ok, true);
  assert.deepEqual(storedGood(), { ...pinnedGood, name: 'Better' }, 'an undone delete brings back the stored entry');
  assert.deepEqual((await U.undoLast()).ok, true);
  assert.deepEqual(storedGood(), pinnedGood, 'an undone rename brings back the stored entry');
  assert.equal(SV.applyView('content', 'acc-mel', GOOD_VIEW.id, { now: NOW }).pinned, undefined);
  // Artist removal takes the held calendar entry with it and counts it.
  assert.equal(SV.removeViewsFor('acc-mel'), 2);
  assert.deepEqual(JSON.parse(stored()).views, [f.view]);
});

test('a duplicate id is kept in storage and listed once; deleting one keeps its undo, and both views stay', async () => {
  const twin = { ...GOOD_VIEW, name: 'Twin' };
  ls.setItem(SV.SAVED_VIEWS_KEY, JSON.stringify({ v: 1, views: [GOOD_VIEW, twin] }));
  assert.deepEqual(SV.viewsForField('content', 'acc-mel'), [{ id: GOOD_VIEW.id, name: 'Good' }]);
  const r = save({ name: 'New' }, NOW + 1);
  assert.deepEqual(JSON.parse(stored()).views, [r.view, GOOD_VIEW, twin]);
  assert.deepEqual(SV.viewsForField('content', 'acc-mel').map((v) => v.name), ['New', 'Good']);
  // Delete "Good": its held twin now reads. The undo is still done, and brings "Good" back under a fresh id.
  SV.deleteView('content', 'acc-mel', GOOD_VIEW.id);
  assert.deepEqual(SV.viewsForField('content', 'acc-mel').map((v) => v.name), ['New', 'Twin']);
  assert.deepEqual(await U.undoLast(), { ok: true, label: 'Deleted the view “Good”.', reason: null });
  const after = JSON.parse(stored()).views;
  assert.deepEqual(after.map((v) => v.name).sort(), ['Good', 'New', 'Twin']);
  const back = after.find((v) => v.name === 'Good');
  assert.notEqual(back.id, GOOD_VIEW.id);
  assert.deepEqual({ ...back, id: GOOD_VIEW.id }, GOOD_VIEW);
  assert.deepEqual(after.find((v) => v.name === 'Twin'), twin);
  assert.deepEqual(SV.viewsForField('content', 'acc-mel').map((v) => v.name), ['New', 'Good', 'Twin'], 'back at its old place');
});

test('the undo of a delete brings the view back under its old id when that id is free', async () => {
  const twin = { ...GOOD_VIEW, name: 'Twin' };
  ls.setItem(SV.SAVED_VIEWS_KEY, JSON.stringify({ v: 1, views: [GOOD_VIEW, twin] }));
  SV.deleteView('content', 'acc-mel', GOOD_VIEW.id); // the twin now reads under that id
  SV.deleteView('content', 'acc-mel', GOOD_VIEW.id); // and is deleted too: the id is free
  assert.deepEqual(JSON.parse(stored()).views, []);
  assert.equal((await U.undoLast()).ok, true); // Twin back, under its own id
  assert.deepEqual(JSON.parse(stored()).views, [twin]);
  assert.equal((await U.undoLast()).ok, true); // Good back: the id is taken by Twin, so a fresh one
  const names = JSON.parse(stored()).views.map((v) => [v.name, v.id === GOOD_VIEW.id]).sort();
  assert.deepEqual(names, [['Good', false], ['Twin', true]]);
});

test('a new id never takes the id of an entry it cannot read', () => {
  const realRandom = Math.random;
  Math.random = () => 0.5;
  try {
    SV.__resetSavedViewsForTest();
    const first = save({ name: 'Probe' }).view.id;
    ls.setItem(SV.SAVED_VIEWS_KEY, JSON.stringify({ v: 1, views: [{ id: first, screen: 'calendar', note: 'held' }] }));
    SV.__resetSavedViewsForTest();
    const r = save({ name: 'New' });
    assert.notEqual(r.view.id, first);
    assert.deepEqual(JSON.parse(stored()).views.map((v) => v.id), [r.view.id, first]);
  } finally { Math.random = realRandom; }
});

// S5-F (I2): over the size limit is not unreadable.
test('a v1 record over VIEW_LIMITS.raw is read and listed; a save that grows it is refused; a delete, a rename and their undos work', async () => {
  const fat = Array.from({ length: 15 }, (_, i) => ({ key: `k${i}`.padEnd(40, 'k'), value: 'v'.repeat(200), label: 'l'.repeat(80) }));
  // 22 on Content and 22 on Releases, so neither list is full and only the size can refuse.
  const views = Array.from({ length: 44 }, (_, i) => ({ id: `fat-${i}`, screen: i % 2 ? 'releases' : 'content', accountId: 'acc-mel', name: `Fat ${i}`, tokens: fat, scope: null, savedAt: NOW - i }));
  const all = () => [...SV.listViews('content', 'acc-mel'), ...SV.listViews('releases', 'acc-mel')].map((v) => v.id).sort();
  const base = JSON.stringify({ v: 1, views, pad: '' });
  const big = JSON.stringify({ v: 1, views, pad: 'p'.repeat(283000 - base.length) });
  assert.equal(big.length, 283000);
  ls.setItem(SV.SAVED_VIEWS_KEY, big);
  assert.equal(all().length, 44);
  assert.deepEqual(SV.saveView({ screen: 'files', accountId: null, name: 'Grow', tokens: REELS, scope: null }, { now: NOW }),
    { ok: false, reason: 'write', text: 'Could not save this view. Nothing changed.' });
  assert.equal(stored(), big);
  // A shorter rename, then its undo: the old name is back and the record is as it was.
  assert.equal(SV.renameView('releases', 'acc-mel', 'fat-3', 'F3').ok, true, 'a rename to a shorter name shrinks it');
  assert.deepEqual(await U.undoLast(), { ok: true, label: 'Renamed the view “Fat 3” to “F3”.', reason: null });
  assert.equal(SV.listViews('releases', 'acc-mel').find((v) => v.id === 'fat-3').name, 'Fat 3');
  assert.equal(stored(), big);
  // Typing the longer old name back by hand stays under the normal rule: it would grow the record, so it is refused.
  SV.renameView('releases', 'acc-mel', 'fat-5', 'F5');
  assert.deepEqual(SV.renameView('releases', 'acc-mel', 'fat-5', 'Fat 5'), { ok: false, reason: 'write', text: 'Could not save this view. Nothing changed.' });
  assert.equal((await U.undoLast()).ok, true, 'the undo still brings it back');
  assert.equal(stored(), big);
  // A delete, then its undo: all 44 are listed again.
  const d = SV.deleteView('content', 'acc-mel', 'fat-0');
  assert.equal(d.ok, true);
  assert.equal(all().length, 43);
  assert.deepEqual(await U.undoLast(), { ok: true, label: 'Deleted the view “Fat 0”.', reason: null });
  assert.deepEqual(all(), views.map((v) => v.id).sort());
  assert.equal(stored(), big);
  // And a save that grows it is still refused.
  assert.equal(SV.saveView({ screen: 'files', accountId: null, name: 'Grow', tokens: REELS, scope: null }, { now: NOW }).reason, 'write');
  assert.equal(SV.removeViewsFor('acc-mel'), 44);
});

test('the undo of a delete never writes over a record that turned unparseable in between', async () => {
  const a = save({ name: 'A' });
  save({ name: 'B' }, NOW + 1);
  SV.deleteView('content', 'acc-mel', a.view.id);
  ls.setItem(SV.SAVED_VIEWS_KEY, '{broken');
  const writes = ls.writes;
  toasts.length = 0;
  assert.deepEqual(await U.undoLast(), { ok: false, label: 'Deleted the view “A”.', reason: null });
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Couldn’t undo. Nothing changed.']]);
  assert.equal(ls.writes, writes);
  assert.equal(stored(), '{broken');
});

// S5-F (M1).
test('the undo of a delete is refused once, in words, when that artist’s views were removed since', async () => {
  const x = SV.saveView({ screen: 'content', accountId: 'acc-gone', name: 'X', tokens: REELS, scope: null }, { now: NOW });
  SV.deleteView('content', 'acc-gone', x.view.id);
  assert.equal(SV.removeViewsFor('acc-gone'), 0);
  const writes = ls.writes;
  toasts.length = 0;
  assert.deepEqual(await U.undoLast(), { ok: false, label: 'Deleted the view “X”.', reason: 'Not undone: that artist’s saved views were removed.' });
  assert.deepEqual(toasts.map((t) => [t.kind, t.text]), [['error', 'Not undone: that artist’s saved views were removed.']]);
  assert.equal(ls.writes, writes);
  assert.equal(JSON.parse(stored()).views.some((v) => v.accountId === 'acc-gone'), false);
  // Another artist's delete is unaffected.
  const y = save({ name: 'Y' });
  SV.deleteView('content', 'acc-mel', y.view.id);
  assert.equal((await U.undoLast()).ok, true);
});

// S5-F (item 5): nothing is ever stored as "[object Object]".
test('a token whose key, value or label is not text, a finite number or a boolean refuses the save', () => {
  const bad = [{ key: 'type', value: { a: 1 }, label: 'x' }, { key: 'type', value: ['reel'], label: 'x' }, { key: 'type', value: 'reel', label: { t: 1 } },
    { key: { k: 1 }, value: 'reel', label: 'x' }, { key: 'type', value: NaN, label: 'x' }, { key: 'type', value: Infinity, label: 'x' },
    { key: 'type', value: () => 1, label: 'x' }, { key: 'type', value: 1n, label: 'x' }];
  for (const t of bad) {
    assert.deepEqual(save({ name: 'Bad', tokens: [t] }), { ok: false, reason: 'write', text: 'Could not save this view. Nothing changed.' }, String(t.key));
  }
  assert.equal(stored(), null, 'nothing written');
  const ok = save({ name: 'Ok', tokens: [{ key: 'min', value: 12, label: 'At least 12' }, { key: 'pinned', value: true, label: 'Pinned' }, { key: 'has', value: null, label: 'Caption' }] });
  assert.deepEqual(ok.view.tokens, [{ key: 'min', value: '12', label: 'At least 12' }, { key: 'pinned', value: 'true', label: 'Pinned' }, { key: 'has', value: null, label: 'Caption' }]);
  assert.doesNotMatch(stored(), /\[object /);
  assert.equal(SV.activeViewFor('content', 'acc-mel', { tokens: [{ key: 'min', value: { a: 1 }, label: 'x' }], scope: null }), null);
  // A name that is not text is no name: a save takes the suggestion, a rename is refused.
  assert.equal(save({ name: { n: 1 } }).view.name, 'Reels');
  assert.equal(SV.renameView('content', 'acc-mel', ok.view.id, { n: 1 }).reason, 'name');
  assert.doesNotMatch(stored(), /\[object /);
});

// ── storage that throws or is missing ───────────────────────────────────────

test('storage that throws on read: no views, nothing throws, and no write over what could not be seen', () => {
  ls.setItem(SV.SAVED_VIEWS_KEY, JSON.stringify({ v: 1, views: [GOOD_VIEW] }));
  const before = stored();
  ls.failReads = true;
  const writes = ls.writes;
  assert.deepEqual(SV.listViews('content', 'acc-mel'), []);
  assert.deepEqual(save({ name: 'New' }), { ok: false, reason: 'write', text: 'Could not save this view. Nothing changed.' });
  assert.equal(SV.removeViewsFor('acc-mel'), 0);
  assert.equal(ls.writes, writes);
  ls.failReads = false;
  assert.equal(stored(), before);
});

test('storage that throws on write, or is full (the quota error): refused in words, the old record stays', () => {
  const r = save({ name: 'Reels' });
  const before = stored();
  for (const flag of ['failWrites', 'quota']) {
    ls[flag] = true;
    assert.deepEqual(save({ name: 'Two' }), { ok: false, reason: 'write', text: 'Could not save this view. Nothing changed.' }, flag);
    assert.equal(SV.removeViewsFor('acc-mel'), 0, flag);
    ls[flag] = false;
    assert.equal(stored(), before, flag);
  }
  assert.deepEqual(SV.listViews('content', 'acc-mel').map((v) => v.id), [r.view.id]);
});

test('no storage at all: no views, a save is refused, nothing throws', () => {
  delete globalThis.localStorage;
  assert.deepEqual(SV.listViews('content', 'acc-mel'), []);
  assert.equal(save({ name: 'X' }).reason, 'write');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, get() { throw new Error('SecurityError'); } });
  assert.deepEqual(SV.listViews('content', 'acc-mel'), []);
  assert.equal(save({ name: 'X' }).reason, 'write');
  delete globalThis.localStorage;
});

test('a save that would grow the record past VIEW_LIMITS.raw is refused, not written', () => {
  // Many artists' full lists of long filters: refused before the record passes the limit.
  const fat = Array.from({ length: 20 }, (_, i) => ({ key: `k${i}`.padEnd(40, 'k'), value: 'v'.repeat(200), label: 'l'.repeat(80) }));
  let refused = null;
  for (let a = 0; a < 10 && !refused; a += 1) {
    for (let i = 0; i < 24; i += 1) {
      const r = SV.saveView({ screen: 'content', accountId: `acc-${a}`, name: `V${i}`, tokens: fat, scope: null }, { now: NOW + i });
      if (!r.ok) { refused = r; break; }
    }
  }
  assert.deepEqual(refused, { ok: false, reason: 'write', text: 'Could not save this view. Nothing changed.' });
  assert.equal(stored().length <= SV.VIEW_LIMITS.raw, true);
  assert.notDeepEqual(SV.listViews('content', 'acc-0'), [], 'what was written still reads');
});

test('removeViewsFor removes only that artist, refuses no artist, and leaves Files’ shared views', () => {
  save({ name: 'A' });
  SV.saveView({ screen: 'releases', accountId: 'acc-mel', name: 'B', tokens: REELS, scope: null }, { now: NOW });
  SV.saveView({ screen: 'content', accountId: 'acc-delia', name: 'C', tokens: REELS, scope: null }, { now: NOW });
  SV.saveView({ screen: 'files', accountId: null, name: 'D', tokens: REELS, scope: null }, { now: NOW });
  assert.equal(SV.removeViewsFor(null), 0);
  assert.equal(SV.removeViewsFor(''), 0);
  assert.equal(SV.removeViewsFor('acc-none'), 0);
  assert.equal(SV.removeViewsFor('acc-mel'), 2);
  assert.deepEqual(JSON.parse(stored()).views.map((v) => v.name).sort(), ['C', 'D']);
});

// ── names with markup ────────────────────────────────────────────────────────

test('a name with HTML in it is kept as typed and escaped wherever it is drawn', () => {
  const evil = '<img src=x onerror=alert(1)>"&\'';
  const r = save({ name: evil });
  assert.equal(r.view.name, evil, 'stored as typed, never pre-escaped');
  const html = KIT.filterField({ id: 'cf', tokens: REELS, views: SV.viewsForField('content', 'acc-mel'), activeView: null, actionPrefix: 'content-filter' });
  assert.doesNotMatch(html, /<img/);
  assert.match(html, /&lt;img src=x onerror=alert\(1\)&gt;&quot;&amp;/);
  SV.deleteView('content', 'acc-mel', r.view.id);
  const t = toasts.at(-1);
  assert.equal(t.text, `View deleted: ${evil}.`, 'the toast gets the raw words once (no double escape)');
  const face = KIT.toast({ kind: t.kind, text: t.text });
  assert.doesNotMatch(face, /<img/);
  assert.match(face, /View deleted: &lt;img src=x onerror=alert\(1\)&gt;/);
  const renamed = save({ name: 'Plain' });
  SV.renameView('content', 'acc-mel', renamed.view.id, '<b>bold</b>');
  assert.doesNotMatch(KIT.toast({ kind: 'success', text: toasts.at(-1).text }), /<b>/);
});

// ── the module's own rules ──────────────────────────────────────────────────

test('the module imports only the undo stack, the toast and the scope, and writes no other key', () => {
  const src = read('renderer/social/core/saved-views.js');
  const code = src.replace(/^\s*\/\/.*$/gm, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const imports = Array.from(code.matchAll(/^import .* from '([^']+)';$/gm), (m) => m[1]).sort();
  assert.deepEqual(imports, ['./scope-state.js', './toast.js', './undo-stack.js']);
  assert.doesNotMatch(code, /ipc|window\.api|electron|fetch\(|sessionStorage|indexedDB/i);
  const keys = Array.from(code.matchAll(/(?:getItem|setItem|removeItem)\(([^,)]+)/g), (m) => m[1].trim());
  assert.deepEqual([...new Set(keys)], ['SAVED_VIEWS_KEY']);
  assert.doesNotMatch(code, /'[^'\n]*—[^'\n]*'/, 'no em dash in words the app shows');
});
