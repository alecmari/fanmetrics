'use strict';

// 1.7 U9 rev1 · the drop flow against a fake files/history bridge. Each test is
// one of the critic's repros (U9-critic1 F1–F9) turned into a check:
//   F2 Belongs-to names the artist; F3 a lone spreadsheet never dead-ends;
//   F4 "Add anyway" comes back ticked; F5 a partial Add failure keeps every
//   staged row and every spreadsheet; F6 Cancel while checking discards the
//   staged rows; F8 "Add" (not "Add 0") and named system files; F1 dark scrim.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.resolve(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.resolve(ROOT, 'renderer', 'social', rel), 'utf8');

const toasts = [];
globalThis.__SA_TOAST_SPY__ = (t) => toasts.push(t);

const calls = [];
const bridge = { files: {}, history: {} };
const win = new EventTarget();
win.api = { v2: bridge };
globalThis.window = win;

function reset(files = {}, history = {}) {
  calls.length = 0;
  toasts.length = 0;
  const wrap = (ns, impl) => Object.fromEntries(Object.entries(impl).map(([k, fn]) => [k, async (p) => { calls.push(`${ns}.${k}`); return fn(p); }]));
  bridge.files = wrap('files', { discard: () => ({ ok: true }), ...files });
  bridge.history = wrap('history', { list: () => ({ ok: true, canImport: true }), ...history });
}

const guess = (acct) => ({ type: { value: 'cover', source: 'drop' }, account: { value: acct, source: 'drop' }, release: { value: null }, event: { value: null } });
const staged = (id, acct = 'a1') => ({ ok: true, queueId: id, path: `/x/${id}.png`, name: `${id}.png`, sniff: { mime: 'image/png' }, guess: guess(acct), existing: [], facts: {} });

async function load() {
  const h = await import(url('overlays/drop/handlers.js'));
  const ctx = { workspace: { artists: [{ id: 'a1', name: 'Elias Thorne' }, { id: 'a2', name: 'Delia' }] }, _render() {} };
  h.bindCtx(ctx);
  return { h, ctx };
}
const row = (id) => ({ dataset: { row: id } });

test('F2: release and event targets carry the artist; avatar name for the menu', async () => {
  const a = await import(url('adapters/drop-adapter.js'));
  const L = { artists: [{ id: 'a1', name: 'Elias Thorne' }], releases: { r1: { title: 'Blue Fields' } }, events: { e1: { title: 'Fabric', day: '2026-10-10' } } };
  assert.equal(a.belongsLabel({ accountId: 'a1', releaseId: 'r1' }, L), 'Blue Fields · Elias Thorne');
  assert.equal(a.belongsLabel({ accountId: 'a1', eventId: 'e1' }, L), 'Fabric · Oct 10 · Elias Thorne');
  assert.equal(a.belongsArtist({ accountId: 'a1', releaseId: 'r1' }, L), 'Elias Thorne');
  assert.equal(a.belongsArtist({ ownerScope: 'org' }, { orgName: 'Org' }), 'Org');
  const { addRow } = await import(url('overlays/drop/rows.js'));
  const html = addRow({ id: 'q', kind: 'add', name: 'x.png', type: 'cover', accountId: 'a1', releaseId: 'r1', ticked: true, badge: { label: 'PNG' } }, { labels: L });
  assert.match(html, /class="dp-cell dp-cell-b"><span class="fk-av" title="Elias Thorne">/);
});

test('F3: a lone spreadsheet with no history door says so (no silent dead end)', async () => {
  const { h, ctx } = await load();
  reset({}, { inspect: () => ({ ok: true, cols: ['a'] }) });
  const d = await h.openImportDoor('/x/history.csv');
  assert.equal(d.door, 'unavailable');
  assert.equal(ctx.importHistory, null);
  assert.equal(toasts.length, 1);
  assert.match(toasts[0].text, /history\.csv can’t be imported in this build yet/);
});

test('F3: a registered history door (U10) is called with the inspect result', async () => {
  const { h, ctx } = await load();
  reset({}, { inspect: () => ({ ok: true, cols: ['a'] }) });
  const seen = [];
  const off = h.registerHistoryDoor((x) => { seen.push(x); return true; });
  const d = await h.openImportDoor('/x/history.csv');
  off();
  assert.equal(d.door, 'history');
  assert.equal(seen[0].path, '/x/history.csv');
  assert.equal(ctx.importHistory.path, '/x/history.csv');
  assert.equal(toasts.length, 0);
  assert.equal(h.historyDoorReady(), false);
});

test('F3: claiming the cancelable sa:import-history-open event counts as opened', async () => {
  const { h } = await load();
  reset({}, { inspect: () => ({ ok: true }) });
  const claim = (e) => e.preventDefault();
  win.addEventListener('sa:import-history-open', claim);
  const d = await h.openImportDoor('/x/h.csv');
  win.removeEventListener('sa:import-history-open', claim);
  assert.equal(d.door, 'history');
  assert.equal(toasts.length, 0);
});

test('F4: Add anyway on a contract comes back ticked and counted', async () => {
  const { h, ctx } = await load();
  reset({ stage: (p) => ({ ...staged('k1', null), contractOk: p.contractOk }) });
  const rows = [{ id: 'no:0:k.pdf', kind: 'no', code: 'contract-suspected', path: '/x/k.pdf', name: 'k.pdf', depth: 0 }];
  ctx.dropSheet = { phase: 'ready', rows, dropTarget: null };
  await h.actions['drop-add-anyway'](row('no:0:k.pdf'), ctx, 'click');
  const r = ctx.dropSheet.rows[0];
  assert.equal(r.kind, 'add');
  assert.equal(r.ticked, true);
  assert.equal(r.note, 'Will be added');
  const { counts } = await import(url('adapters/drop-adapter.js'));
  assert.equal(counts(ctx.dropSheet.rows).toAdd, 1);
  ctx.dropSheet = null;
});

test('F5: a partial Add failure keeps the unticked rows and the spreadsheets; Cancel discards them', async () => {
  const { h, ctx } = await load();
  reset({ addAll: () => ({ ok: true, added: [{ queueId: 'q1', undo: 'u1' }], failed: [{ queueId: 'q2', reason: 'disk' }] }) });
  const { buildRows } = await import(url('adapters/drop-adapter.js'));
  const rows = buildRows({ staged: { staged: [staged('q1'), staged('q2'), staged('q3', null)] }, spreadsheets: ['/x/a.csv', '/x/b.csv'], canImport: true });
  ctx.dropSheet = { phase: 'ready', rows, dropTarget: null };
  await h.actions['drop-add-all'](null, ctx, 'click');
  const ids = ctx.dropSheet.rows.map((r) => r.id);
  assert.deepEqual(ids, ['q2', 'q3', 'csv:/x/a.csv', 'csv:/x/b.csv']);
  assert.equal(ctx.dropSheet.rows[0].status, 'failed');
  assert.ok(!calls.includes('files.discard'), 'nothing discarded yet');
  calls.length = 0;
  await h.actions['drop-cancel'](null, ctx, 'click');
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(calls.filter((c) => c === 'files.discard').length, 2, 'q2 and q3 discarded');
});

test('F5: two ticked spreadsheets both reach a door (none dropped)', async () => {
  const { h, ctx } = await load();
  reset({}, { inspect: () => ({ ok: true }) });
  const seen = [];
  const off = h.registerHistoryDoor((x) => { seen.push(x); return true; });
  const out = await h.openImportDoors(['/x/a.csv', '/x/b.csv']);
  off();
  assert.equal(out.length, 2);
  assert.equal(seen.length, 1);
  assert.equal(seen[0].path, '/x/a.csv');
  assert.deepEqual(seen[0].queue, ['/x/b.csv']);
  ctx.importHistory = null;
});

test('F6: Cancel while checking discards what stage-all staged, and no sheet opens', async () => {
  const { h, ctx } = await load();
  let release;
  const gate = new Promise((r) => { release = r; });
  reset({
    expand: () => ({ ok: true, files: ['/x/q1.png', '/x/q2.png'], refused: [] }),
    stageAll: async () => { await gate; return { ok: true, staged: [staged('q1'), staged('q2')], refused: [] }; },
  });
  const run = h.startDrop({ paths: ['/x/q1.png', '/x/q2.png'] });
  await new Promise((r) => setTimeout(r, 5));
  assert.equal(ctx.dropSheet.phase, 'staging');
  const { renderSheet } = await import(url('overlays/drop/sheet.js'));
  assert.match(renderSheet(ctx.dropSheet), /data-action="drop-cancel">Cancel</, 'the checking sheet has a Cancel');
  await h.actions['drop-cancel'](null, ctx, 'click');
  assert.equal(ctx.dropSheet, null);
  release();
  await run;
  assert.equal(ctx.dropSheet, null, 'no sheet after a cancelled check');
  assert.equal(calls.filter((c) => c === 'files.discard').length, 2);
});

test('F6: Escape is honoured while checking (only Adding ignores it)', () => {
  const src = read('overlays/drop/index.js');
  assert.match(src, /phase === 'adding'\) return;/);
  assert.ok(!/phase === 'staging'\) return/.test(src));
});

test('F8: nothing ticked reads "Add" (disabled, with a reason); system files are named', async () => {
  const { buildRows } = await import(url('adapters/drop-adapter.js'));
  const { renderSheet } = await import(url('overlays/drop/sheet.js'));
  const rows = buildRows({ staged: { staged: [staged('q1', null), staged('q2', null)], refused: [{ path: '/x/.DS_Store', code: 'junk' }] } });
  const html = renderSheet({ phase: 'ready', rows, filter: '' }, { artists: [] });
  assert.match(html, /data-action="drop-add-all" disabled title="Tick a file to add it">Add</);
  assert.ok(!html.includes('Add 0'));
  assert.match(html, /1 system file skipped \(\.DS_Store\)/);
});

test('F1/F7: dark themes get a real scrim + raised sheet; the target ring is outset', () => {
  const css = read('styles/23-drop.css');
  assert.match(css, /html\[data-mode="dark"\] \.dp-scrim \{ background: color-mix\(in oklab, var\(--sf-sunken-2\) 80%, transparent\); \}/);
  assert.match(css, /html\[data-mode="dark"\] \.dp-sheet \{ background: var\(--sf-raised-2\)/);
  assert.match(css, /\.dp-hot \{[^}]*margin: calc\(var\(--space-2\) \* -1\)/);
  assert.match(css, /\.dp-target-on > \*/);
});

test('F9: focus returns to where it was when the sheet closes', () => {
  const src = read('overlays/drop/handlers.js');
  assert.match(src, /_returnFocus = a && a !== document\.body/);
  assert.match(src, /if \(!patch && wasOpen\) _restoreFocus\(\);/);
});

test('live repro: byte-identical files under two names make one row (one queue id)', async () => {
  const { buildRows, counts } = await import(url('adapters/drop-adapter.js'));
  const rows = buildRows({ staged: { staged: [staged('q1'), { ...staged('q1'), name: 'copy.png' }, staged('q2')] } });
  assert.deepEqual(rows.map((r) => r.id), ['q1', 'q2']);
  assert.equal(counts(rows).toAdd, 2);
});

test('live repro: Add anyway that stages to a row already in the drop folds into it', async () => {
  const { h, ctx } = await load();
  reset({ stage: () => staged('q1') });
  const rows = [{ ...staged('q1'), id: 'q1', kind: 'add', ticked: true }, { id: 'no:0:k.pdf', kind: 'no', code: 'contract-suspected', path: '/x/k.pdf', name: 'k.pdf', depth: 0 }];
  ctx.dropSheet = { phase: 'ready', rows, dropTarget: null };
  await h.actions['drop-add-anyway'](row('no:0:k.pdf'), ctx, 'click');
  assert.deepEqual(ctx.dropSheet.rows.map((r) => r.id), ['q1']);
  ctx.dropSheet = null;
});
