// 2026-09-25 optimize-16 w1e (unit 1.5): the new channels (release windows,
// hidden spans, the account history summary, the Sheets first-sync dry run)
// and export fidelity (board.json + manifest.ownerObjects, read back on
// import with unknown keys dropped).
'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const ROOT = path.resolve(__dirname, '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

function handlerBody(src, channel) {
  const at = src.indexOf(`ipcMain.handle(CHANNELS.${channel}`);
  assert.ok(at >= 0, `${channel} handler registered`);
  const rest = src.slice(at);
  return rest.slice(0, rest.indexOf('\n  });'));
}

test('the new channels are declared, mirrored byte-for-byte in preload, bridged and handled with sender + account validation', () => {
  const { CHANNELS } = require('../electron/ipc-contract');
  const pre = read('electron/preload.js');
  const h = read('electron/ipc-handlers.js');
  const want = {
    'RELEASE_WINDOWS.LIST': 'release-windows:list', 'RELEASE_WINDOWS.GET': 'release-windows:get',
    'RELEASE_WINDOWS.SET': 'release-windows:set', 'RELEASE_WINDOWS.CLEAR': 'release-windows:clear',
    'HIDDEN_SPANS.LIST': 'hidden-spans:list', 'HIDDEN_SPANS.HIDE': 'hidden-spans:hide', 'HIDDEN_SPANS.SHOW': 'hidden-spans:show',
    'ACCOUNTS.HISTORY_SUMMARY': 'accounts:history-summary', 'SHEETS.PREVIEW': 'sheets:preview',
  };
  for (const [k, v] of Object.entries(want)) {
    const [ns, name] = k.split('.');
    assert.equal(CHANNELS[ns][name], v, k);
    assert.ok(pre.includes(`'${v}'`), `${v} mirrored in preload`);
    const body = handlerBody(h, k);
    assert.match(body, /validateSender\(event\)/, `${k} validates the sender`);
    if (ns !== 'SHEETS') assert.match(body, /validateAccountId\((accountId|id)\)/, `${k} validates the artist`);
  }
  assert.match(pre, /releaseWindows: \{/);
  assert.match(pre, /hiddenSpans: \{/);
  assert.match(pre, /historySummary: \(id\) => ipcRenderer\.invoke\(C\.ACCOUNTS\.HISTORY_SUMMARY, id\)/);
  assert.match(pre, /preview: +\(accountId\) => ipcRenderer\.invoke\(C\.SHEETS\.PREVIEW, accountId \|\| null\)/);
  // writes go through validators first and a per-artist lock
  assert.match(handlerBody(h, 'RELEASE_WINDOWS.SET'), /validateReleaseWindowSet[\s\S]*withLock/);
  assert.match(handlerBody(h, 'HIDDEN_SPANS.HIDE'), /validateHiddenSpanHide[\s\S]*copied_history[\s\S]*withLock/, 'a hide must match the detector');
  // read-only channels write nothing
  for (const k of ['ACCOUNTS.HISTORY_SUMMARY', 'SHEETS.PREVIEW', 'RELEASE_WINDOWS.LIST', 'RELEASE_WINDOWS.GET', 'HIDDEN_SPANS.LIST']) {
    assert.doesNotMatch(handlerBody(h, k), /withLock|\bset[A-Z]\w*\(|hideSpan|runSheetsSync|syncMirror/, `${k} is read-only`);
  }
  assert.match(handlerBody(h, 'SHEETS.PREVIEW'), /sampleRows: 0/, 'no sample rows cross the boundary');
});

test('sanitizeBoard: allow-listed keys only, unknown keys dropped, oversized refused', () => {
  const wt = require('../electron/workspace-transfer');
  assert.equal(wt.sanitizeBoard(null), null);
  const b = wt.sanitizeBoard({ storage: {
    'today.boards.v1': '{"v":1}', 'today.pins.v1': '{"v":1,"pins":[]}', 'today.tasks.v1.a622d8bb-ad69-45db-a80e-7bb7b7547ce7': '[]',
    'sa_route': 'today', 'settings.json': 'x', 'today.pins.v1.extra': 'x', 'today.workspace.v1': 7,
  } });
  assert.deepEqual(Object.keys(b.storage).sort(), ['today.boards.v1', 'today.pins.v1', 'today.tasks.v1.a622d8bb-ad69-45db-a80e-7bb7b7547ce7']);
  assert.throws(() => wt.sanitizeBoard({ storage: { 'today.boards.v1': 'x'.repeat(600 * 1024) } }), /too large/);
  assert.throws(() => wt.sanitizeBoard([1]), /could not be read/);
});

test('export writes board.json and names every owner object in the manifest; import hands the board back, ignoring unknown keys', () => {
  const wt = require('../electron/workspace-transfer');
  const src = fs.mkdtempSync(path.join(os.tmpdir(), 'u15-src-'));
  const dst = fs.mkdtempSync(path.join(os.tmpdir(), 'u15-dst-'));
  try {
    fs.writeFileSync(path.join(src, 'fanmetrics.sqlite'), Buffer.from('SQLite format 3\0placeholder'));
    const out = path.join(src, 'bundle.zip');
    const board = { storage: { 'today.pins.v1': '{"v":1,"pins":[{"id":"p"}]}', 'today.boards.v1': '{"v":1}' } };
    const res = wt.exportWorkspace(src, out, { board });
    assert.ok(res.manifest.includedSections.files.includes('board.json'));
    const oo = res.manifest.ownerObjects;
    assert.match(oo.journal, /journal_notes/);
    assert.match(oo.releaseWindows, /release_windows/);
    assert.match(oo.hiddenSpans, /chart_hidden_spans/);
    assert.match(oo.board, /board\.json/);
    const { entries } = wt.inspectBundle(out);
    const parsed = JSON.parse(entries.find((e) => e.name === 'board.json').data.toString('utf8'));
    assert.equal(parsed.schema, 'fanmetrics-board');
    // an injected unknown key in the bundle is ignored on the way back
    parsed.storage['sa_secret'] = 'x';
    const tampered = entries.map((e) => (e.name === 'board.json' ? { name: e.name, data: Buffer.from(JSON.stringify(parsed)) } : e));
    const back = wt.readBundleBoard(tampered);
    assert.deepEqual(Object.keys(back.storage).sort(), ['today.boards.v1', 'today.pins.v1']);
    // board.json is never written into the destination's userData
    const imp = wt.importWorkspace(out, dst, {});
    assert.equal(imp.ok, true);
    assert.deepEqual(Object.keys(imp.board.storage).sort(), ['today.boards.v1', 'today.pins.v1']);
    assert.equal(fs.existsSync(path.join(dst, 'board.json')), false);
    // no board → no board.json, manifest says null
    const res2 = wt.exportWorkspace(src, path.join(src, 'b2.zip'), {});
    assert.equal(res2.manifest.includedSections.files.includes('board.json'), false);
    assert.equal(res2.manifest.ownerObjects.board, null);
  } finally {
    fs.rmSync(src, { recursive: true, force: true });
    fs.rmSync(dst, { recursive: true, force: true });
  }
});

test('the renderer board allow-list is the same as main’s', async () => {
  const wt = read('electron/workspace-transfer.js');
  const mainRe = /const BOARD_KEY_RE = (\/.+\/);/.exec(wt)[1].replace(/\\\\/g, '\\');
  const { BOARD_KEY_RE } = await import(pathToFileURL(path.join(ROOT, 'renderer/social/adapters/pins-adapter.js')).href);
  assert.equal(String(BOARD_KEY_RE), mainRe);
});

test('Sheets preview: counts only from the dry run, and a refused mirror never reaches the writer', async () => {
  const { sheetsSyncConfirmCopy } = await import(pathToFileURL(path.join(ROOT, 'renderer/social/screens/settings/handlers.js')).href).catch(() => ({}));
  assert.equal(typeof sheetsSyncConfirmCopy, 'function');
  const ok = sheetsSyncConfirmCopy({ ok: true, tabs: [{ name: 'Audience', rowCount: 212, blankRows: 14 }, { name: 'Read me', rowCount: 9, blankRows: 0 }], postViews: [{ name: 'Elias Thorne · Posts', tables: 5, posts: 1282 }], problems: [], warnings: [] });
  assert.match(ok.message, /Audience: 212 rows \(14 blank, each with its reason\)/);
  assert.match(ok.message, /Elias Thorne · Posts: 1,282 posts in 5 tables/);
  assert.match(ok.message, /Nothing is written until you press Sync now/);
  const bad = sheetsSyncConfirmCopy({ ok: false, tabs: [], problems: ['Audience row 4: blank without a reason'] });
  assert.equal(bad.blocked, true);
  const none = sheetsSyncConfirmCopy({ error: 'db' });
  assert.equal(none.blocked, false);
  assert.match(none.message, /Couldn’t preview/);
});

test('Settings copy: Sync now says exactly what it rewrites, and the handler previews before any write', () => {
  const data = read('renderer/social/screens/settings/sections/data.js');
  assert.ok(data.includes('Rewrites the shared Audience and Streams tabs for every artist, and the selected artist’s Posts tab, whatever the switch below says.'));
  const h = read('renderer/social/screens/settings/handlers.js');
  const body = h.slice(h.indexOf("'sheets-sync-now'"));
  const iPreview = body.indexOf('window.api.sheets.preview');
  const iConfirm = body.indexOf('confirmModal(');
  const iSync = body.indexOf('window.api.sheets.sync(');
  assert.ok(iPreview > 0 && iConfirm > iPreview && iSync > iConfirm, 'preview → confirm → sync');
});
