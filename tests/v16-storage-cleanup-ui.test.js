'use strict';

// 1.6 B5 — the Status housekeeping card (Storage + Diagnostics) and its two
// sheets: figure-first, escaped, delegated actions only, missing never 0, the
// plan shown before anything moves, the bridge helpers never throw, and the
// IPC trio carries the four new channels.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const MB = 1024 * 1024;
const HOSTILE = '<img src=x onerror=alert(1)>"\'&';

let TA; let TV; let V; let A;
test.before(async () => {
  TA = await import(url('screens/status/tools-adapter.js'));
  TV = await import(url('screens/status/tools-view.js'));
  V = await import(url('screens/status/view.js'));
  A = await import(url('adapters/status-adapter.js'));
});

function scan(over = {}) {
  const cl = (count, bytes, items = []) => ({ count, bytes, items, more: 0 });
  return {
    ok: true,
    at: '2026-10-01T12:00:00Z',
    planId: 'a'.repeat(24),
    totalBytes: 2600 * MB,
    truncated: false,
    categories: [
      { key: 'database', bytes: 900 * MB, files: 3, cleanable: null },
      { key: 'backups', bytes: 1200 * MB, files: 16, cleanable: cl(2, 150 * MB, [{ name: 'backups/20260901-030000-nightly.sqlite', bytes: 75 * MB }]) },
      { key: 'covers', bytes: 300 * MB, files: 900, cleanable: { count: 900, bytes: 300 * MB, items: [{ name: `cover-cache/${HOSTILE}.jpg`, bytes: MB }], more: 860 } },
      { key: 'logs', bytes: 30 * MB, files: 4, cleanable: cl(0, 0) },
      { key: 'debug', bytes: 0, files: 0, cleanable: cl(0, 0) },
      { key: 'editions', bytes: 20 * MB, files: 1, cleanable: cl(1, 20 * MB) },
      { key: 'other', bytes: 150 * MB, files: 99, cleanable: null },
    ],
    ...over,
  };
}

test('storage row: total + one stacked bar + what can go; unknown is a dash, never 0', () => {
  const vm = TA.storageRowVM(scan());
  assert.equal(vm.known, true);
  assert.equal(vm.total, '2.5 GB');
  assert.equal(vm.freeable, '470 MB can go');
  assert.equal(vm.segs.length, 7);
  const html = TV.renderToolsCard(vm);
  assert.match(html, /data-tool="storage"/);
  assert.match(html, /data-tool="diagnostics"/);
  assert.doesNotMatch(html, /data-row=/, 'tools never pose as health rows');
  assert.match(html, />2\.5 GB</);
  assert.match(html, /data-action="status-storage-open"[^>]*>Clean up…</);
  assert.match(html, /data-action="status-diag-open"[^>]*>Export…</);
  const unknown = TV.renderToolsCard(TA.storageRowVM(null));
  assert.match(unknown, /sta-dash/);
  assert.doesNotMatch(unknown, /(^|[^\d.])0 (GB|MB)/);
  assert.equal(TA.storageRowVM(scan({ truncated: true })).total, '≈ 2.5 GB', 'an under-count says so');
  assert.equal(TA.storageRowVM(scan({ categories: scan().categories.map((c) => ({ ...c, cleanable: c.cleanable ? { ...c.cleanable, count: 0, bytes: 0 } : null })) })).freeable, 'Nothing to clean up');
});

test('storage sheet: kept kinds say Stays; cleanable kinds show count · size, a switch and the exact list', () => {
  const v = TA.storageSheetVM(scan(), { selected: ['covers', 'backups', 'database'], open: 'covers' });
  const html = TV.renderStorageSheet(v);
  assert.match(html, /role="dialog" aria-modal="true"/);
  assert.equal((html.match(/>Stays</g) || []).length, 1, 'U14: "Stays" is said once for the whole kept group');
  assert.equal((html.match(/sta-cat--kept/g) || []).length, 4, 'database, logs (nothing), debug (nothing), other');
  assert.match(html, /900 items · 300 MB/);
  assert.match(html, /and 860 items more/);
  assert.doesNotMatch(html, /<img src=x/, 'item names are escaped');
  assert.match(html, /Move 902 items to the Trash/);
  assert.match(html, /450 MB to the Trash/);
  assert.ok(!v.chosenKeys.includes('database'), 'a kept kind can never be chosen');
  assert.doesNotMatch(html, /data-action="status-storage-run"/, 'nothing moves before the confirm step');
  const confirm = TV.renderStorageSheet(TA.storageSheetVM(scan(), { selected: ['covers'], confirm: true }));
  assert.match(confirm, /data-action="status-storage-run"/);
  assert.match(confirm, /Move 900 items \(300 MB\) to the Trash\? Empty the Trash to free the space; Put Back in Finder restores them\./);
  const none = TA.storageSheetVM(scan(), { selected: [] });
  assert.equal(none.canRun, false);
  assert.match(TV.renderStorageSheet(none), /data-action="status-storage-confirm" disabled/);
});

test('cleanup result line names what moved, what stayed and what failed', () => {
  assert.equal(TA.cleanupResultLine({ ok: true, trashed: { count: 3, bytes: 5 * MB }, skipped: 1, failed: 0 }),
    'Moved 3 items (5 MB) to the Trash. Empty the Trash to free the space; Put Back in Finder restores them. 1 item changed since the preview and stayed.');
  assert.equal(TA.cleanupResultLine({ ok: false }), '');
});

test('diagnostics sheet: what is inside before saving, the never-inside line, save disabled when not clean', () => {
  const preview = {
    ok: true, fileName: `sa-diag-${HOSTILE}-20261001-090000.zip`, totalBytes: 2 * MB, clean: true,
    sections: [
      { key: 'app', label: 'App, OS and version', count: 1, detail: 'Version 1.6.0', ok: true },
      { key: 'log', label: 'Last 2,000 log lines', count: 2000, detail: 'Redacted', ok: true },
      { key: 'sync', label: 'Sync role and heads', count: null, detail: 'Not running', ok: false },
    ],
  };
  const html = TV.renderDiagSheet(TA.diagSheetVM({ preview }));
  assert.match(html, /Never inside: your database/);
  assert.match(html, />2,000</);
  assert.match(html, /is-missing/);
  assert.match(html, />—</, 'a missing section is a dash');
  assert.doesNotMatch(html, /<img src=x/);
  assert.match(html, /data-action="status-diag-save">Save…</);
  const dirty = TV.renderDiagSheet(TA.diagSheetVM({ preview: { ...preview, clean: false } }));
  assert.match(dirty, /data-action="status-diag-save" disabled/);
  assert.match(TV.renderDiagSheet(TA.diagSheetVM({ preview: { ...preview, clean: false, leaks: ['cookie header', '<b>'] } })), /can’t be saved\. Found: cookie header, &lt;b&gt;\./, 'the gate names its rules, escaped');
  assert.doesNotMatch(dirty, /nothing was saved/, 'nothing was attempted, so it never says it failed to save');
  assert.match(TV.renderDiagSheet(TA.diagSheetVM({ loading: true })), /Gathering/);
});

test('no inline handlers anywhere in the tools markup', () => {
  const all = TV.renderToolsCard(TA.storageRowVM(scan()))
    + TV.renderStorageSheet(TA.storageSheetVM(scan(), { selected: ['covers'], open: 'covers', confirm: true }))
    + TV.renderDiagSheet(TA.diagSheetVM({ preview: { ok: true, sections: [], clean: true } }));
  assert.doesNotMatch(all.replace(/"[^"]*"/g, '""').replace(/>[^<]*</g, '><'), /\son[a-z]+\s*=/i);
  assert.doesNotMatch(all, /<form/i);
});

test('the Status page carries the card below the health rows, and the health rows are unchanged', () => {
  const raw = { generatedAt: '2026-10-01T12:00:00Z', rows: [], notify: { enabled: true, nextReminderAt: null } };
  const vm = A.buildStatusVM({ raw, sync: { state: 'not_set_up' }, role: 'reader', nowMs: Date.parse('2026-10-01T12:00:00Z'), orgName: '', keep: null });
  const html = V.renderStatus(vm, { tools: { storage: TA.storageRowVM(scan()), storageSheet: null, diagSheet: null } });
  assert.match(html, /aria-label="Housekeeping"/);
  assert.ok(html.indexOf('aria-label="Areas"') < html.indexOf('aria-label="Housekeeping"'));
  assert.ok(html.indexOf('aria-label="Housekeeping"') < html.indexOf('<aside'), 'in the main column, not the rail');
  assert.doesNotMatch(V.renderStatus(vm), /Housekeeping/, 'no tools VM, no card');
});

test('bridge helpers never throw without a bridge and pass only a plan id + category keys', async () => {
  delete globalThis.window;
  assert.deepEqual(await TA.scanStorage(), { ok: false, code: 'no-bridge' });
  assert.equal((await TA.runCleanup('x', ['covers'])).ok, false);
  assert.deepEqual(await TA.previewDiagnostics(), { ok: false, code: 'no-bridge' });
  assert.equal((await TA.exportDiagnostics()).ok, false);
  const calls = [];
  globalThis.window = { api: {
    cleanup: { scan: async (o) => { calls.push(['scan', o]); return scan(); }, run: async (o) => { calls.push(['run', o]); return { ok: true, trashed: { count: 1, bytes: MB }, skipped: 0, failed: 0 }; } },
    diagnostics: { preview: async () => { throw new Error('x'); }, export: async () => ({ ok: false, canceled: true }) },
  } };
  try {
    assert.equal((await TA.scanStorage({ fresh: true })).ok, true);
    const r = await TA.runCleanup('a'.repeat(24), ['covers', 7]);
    assert.equal(r.ok, true);
    assert.deepEqual(calls, [['scan', { fresh: true }], ['run', { planId: 'a'.repeat(24), categories: ['covers'] }]]);
    assert.deepEqual(await TA.previewDiagnostics(), { ok: false, code: 'collect-failed' });
    assert.deepEqual(await TA.exportDiagnostics(), { ok: false, canceled: true });
    globalThis.window.api.cleanup.run = async () => ({ ok: false, code: 'stale-plan' });
    assert.match((await TA.runCleanup('a'.repeat(24), ['covers'])).message, /out of date/);
  } finally { delete globalThis.window; }
});

test('IPC trio: four channels in the contract, mirrored in preload, handled in main with validation', () => {
  const { CHANNELS } = require('../electron/ipc-contract');
  assert.equal(CHANNELS.DIAGNOSTICS.PREVIEW, 'diagnostics:preview');
  assert.equal(CHANNELS.DIAGNOSTICS.EXPORT, 'diagnostics:export');
  assert.equal(CHANNELS.CLEANUP.SCAN, 'cleanup:scan');
  assert.equal(CHANNELS.CLEANUP.RUN, 'cleanup:run');
  const pre = read('electron/preload.js');
  for (const ch of ['diagnostics:preview', 'diagnostics:export', 'cleanup:scan', 'cleanup:run']) assert.ok(pre.includes(`'${ch}'`), ch);
  assert.match(pre, /diagnostics: \{[\s\S]*?preview: \(\) => ipcRenderer\.invoke\(C\.DIAGNOSTICS\.PREVIEW\)/);
  assert.match(pre, /cleanup: \{[\s\S]*?run: {2}\(opts\) => ipcRenderer\.invoke\(C\.CLEANUP\.RUN, opts\)/);
  const h = read('electron/ipc-handlers.js');
  const runBlock = h.split('CHANNELS.CLEANUP.RUN')[1].split('ipcMain.handle')[0];
  assert.match(runBlock, /validateSender\(event\)/);
  assert.match(runBlock, /validateRunRequest\(opts\)/, 'the payload goes through the pure validator');
  assert.match(read('electron/storage-cleanup.js'), /\^\[0-9a-f\]\{24\}\$/, 'plan id shape is validated');
  assert.doesNotMatch(runBlock, /opts\.path|opts\.paths/, 'no path crosses the bridge');
  assert.match(h.split('CHANNELS.DIAGNOSTICS.EXPORT')[1].split('ipcMain.handle')[0], /_showSaveDialogVisible/);
});

test('handlers register every tools action; styles use tokens only with a 12px floor', () => {
  const h = read('renderer/social/screens/status/handlers.js');
  for (const a of ['status-storage-open', 'status-storage-pick', 'status-storage-peek', 'status-storage-confirm', 'status-storage-cancel', 'status-storage-run', 'status-storage-rescan', 'status-diag-open', 'status-diag-excerpt', 'status-diag-save', 'status-tools-close']) {
    assert.match(h, new RegExp(`'${a}'`), a);
  }
  const css = read('renderer/social/styles/20-status.css').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /#[0-9a-fA-F]{3,8}\b/);
  assert.doesNotMatch(css, /rgba?\(/);
  for (const m of css.matchAll(/font-size\s*:\s*(\d+(?:\.\d+)?)px/g)) assert.ok(Number(m[1]) >= 12);
  assert.match(read('renderer/social/styles.css'), /\.sta-sbar/, 'the bundle carries the new rules');
});

// ── critic round 1 (2026-10-01): permanent repros ───────────────────────────

test('F4: sizes are honest — 0 bytes, KB under 1 MB, never a 1 MB floor', () => {
  assert.equal(TA.bytesLabel(0), '0 bytes');
  assert.equal(TA.bytesLabel(1), '1 byte');
  assert.equal(TA.bytesLabel(2048), '2 KB');
  assert.equal(TA.bytesLabel(5 * MB), '5 MB');
  assert.equal(TA.bytesLabel(2600 * MB), '2.5 GB');
  assert.equal(TA.bytesLabel(null), '—');
  assert.equal(TA.bytesLabel(-1), '—');
  const tiny = scan({ categories: scan().categories.map((c) => (c.key === 'covers'
    ? { ...c, bytes: 858 * MB, cleanable: { count: 3, bytes: 2048, items: [{ name: 'cover-cache/x', bytes: 2048 }], more: 0 } }
    : c.key === 'database' || c.key === 'other' ? c : { ...c, bytes: 0, cleanable: c.cleanable ? { ...c.cleanable, count: 0, bytes: 0 } : null })) });
  const v = TA.storageSheetVM(tiny, { selected: ['covers'] });
  assert.equal(v.cats.find((c) => c.key === 'backups').size, '0 bytes');
  assert.equal(v.cats.find((c) => c.key === 'covers').cleanable.line, '3 items · 2 KB');
  assert.equal(v.frees, '2 KB to the Trash');
  assert.equal(TA.storageRowVM(tiny).freeable, '2 KB can go');
  assert.doesNotMatch(TV.renderStorageSheet(v), />1 MB</);
});

test('F4: a run that moved nothing says so and warns; it never claims bytes freed', () => {
  const allFailed = { ok: true, trashed: { count: 0, bytes: 0 }, skipped: 0, failed: 3 };
  assert.equal(TA.cleanupResultLine(allFailed), 'Nothing was moved. 3 items could not be moved.');
  assert.equal(TA.cleanupResultTone(allFailed), 'warn');
  assert.equal(TA.cleanupResultTone({ ok: true, trashed: { count: 2, bytes: 10 }, skipped: 0, failed: 0 }), 'success');
  assert.equal(TA.cleanupResultTone({ ok: true, trashed: { count: 2, bytes: 10 }, skipped: 0, failed: 1 }), 'warn');
  const h = read('renderer/social/screens/status/handlers.js');
  assert.match(h, /showToast\(res\.tone \|\| 'success', res\.message\)/);
});

test('F1: nothing is switched on by default; the covers tip says what is actually lost', () => {
  const h = read('renderer/social/screens/status/handlers.js');
  const open = h.split("'status-storage-open'")[1].split("'status-storage-rescan'")[0];
  assert.match(open, /selected: \[\]/);
  assert.doesNotMatch(open, /_cleanableKeys\(r\)/, 'no default selection');
  assert.doesNotMatch(TA.STORAGE_CATS.covers.tip, /comes back by itself/);
  assert.match(TA.STORAGE_CATS.covers.tip, /screen-size copy stays/);
  const v = TA.storageSheetVM(scan(), {});
  assert.deepEqual(v.chosenKeys, []);
  assert.equal(v.canRun, false);
});

test('F5: the Status load never walks — it reads the last answer; Measure… asks for a walk', async () => {
  const h = read('renderer/social/screens/status/handlers.js');
  const load = h.split('export async function load')[1].split('\n}')[0];
  assert.match(load, /_scan\(state, 'cached'\)/);
  assert.doesNotMatch(load, /_scan\(state, (true|false|'fresh')\)/);
  const calls = [];
  globalThis.window = { api: { cleanup: { scan: async (o) => { calls.push(o); return { ok: false, code: 'not-measured' }; } } } };
  try {
    assert.deepEqual(await TA.scanStorage({ cached: true }), { ok: false, code: 'not-measured' });
    assert.deepEqual(calls, [{ cached: true }]);
  } finally { delete globalThis.window; }
  const row = TA.storageRowVM({ ok: false, code: 'not-measured' });
  assert.equal(row.known, false);
  assert.match(TV.renderToolsCard(row), /data-action="status-storage-open"[^>]*>Measure…</);
  assert.match(TA.storageRowVM({ ok: false, code: 'busy' }).reason, /cleanup is running/);
  // The Disk row's app-data size is this same walk.
  const svc = read('electron/status-service.js');
  assert.match(svc, /require\('\.\/storage-cleanup'\)\.getStorageCleanup\(\)\.scan\(\)/);
  assert.match(svc, /lastAppBytes/);
});

test('excellence: the preview shows the redacted log excerpt (escaped) and the removed setting names', () => {
  const preview = { ok: true, fileName: 'sa-diag-mini.zip', totalBytes: 10, clean: true, sections: [],
    excerpt: ['[info] boot', `token=[redacted] ${HOSTILE}`], removedKeys: ['metaAccessToken', HOSTILE] };
  const closed = TV.renderDiagSheet(TA.diagSheetVM({ preview }));
  assert.match(closed, /data-action="status-diag-excerpt" aria-expanded="false">Show log excerpt</);
  assert.doesNotMatch(closed, /sta-dexcerpt/);
  assert.match(closed, /Settings removed: metaAccessToken, &lt;img/);
  const open = TV.renderDiagSheet(TA.diagSheetVM({ preview, excerptOpen: true }));
  assert.match(open, /<pre class="sta-dexcerpt"[^>]*>\[info\] boot\ntoken=\[redacted\] &lt;img/);
  assert.doesNotMatch(open, /<img src=x/);
});

// ── critic round 2 (2026-10-01): permanent repros ───────────────────────────

test('G1: moving to the Trash never claims space was freed (it is freed only when the Trash is emptied)', () => {
  const sheets = [
    TV.renderStorageSheet(TA.storageSheetVM(scan(), { selected: ['covers', 'backups'] })),
    TV.renderStorageSheet(TA.storageSheetVM(scan(), { selected: ['covers'], confirm: true })),
    TV.renderStorageSheet(TA.storageSheetVM(scan(), { selected: [], result: { ok: true, trashed: { count: 4, bytes: 9 * MB }, skipped: 0, failed: 0 } })),
  ];
  // Visible text only (class names such as sta-frees are not copy).
  for (const html of sheets) assert.doesNotMatch(html.replace(/<[^>]*>/g, ' '), /\bfree(d|s)\b/i, 'no "frees"/"freed" before the Trash is emptied');
  assert.match(sheets[2], /Moved 4 items \(9 MB\) to the Trash\. Empty the Trash to free the space/);
  assert.doesNotMatch(TA.cleanupResultLine({ ok: true, trashed: { count: 1, bytes: 1 }, skipped: 2, failed: 1 }), /freed/);
  // The renderer source never says "freed" (the row's "can go" is fine).
  for (const f of ['tools-adapter.js', 'tools-view.js', 'handlers.js']) {
    assert.doesNotMatch(read(`renderer/social/screens/status/${f}`).replace(/\/\/[^\n]*/g, ''), /\bfreed\b|`Frees /);
  }
});

test('G6: the row tip says expendable, not re-creatable; a warn result shows the alert icon', () => {
  const card = TV.renderToolsCard(TA.storageRowVM(scan()));
  assert.doesNotMatch(card, /re-creatable/);
  assert.match(card, /files the app can do without/);
  const warn = TV.renderStorageSheet(TA.storageSheetVM(scan(), { result: { ok: true, trashed: { count: 0, bytes: 0 }, skipped: 0, failed: 3 } }));
  assert.match(warn, /class="sta-sheet-msg is-warn" role="status"/);
  assert.doesNotMatch(warn, /M20 6 9 17l-5-5/, 'not the check icon');
  const ok = TA.storageSheetVM(scan(), { result: { ok: true, trashed: { count: 2, bytes: 10 }, skipped: 0, failed: 0 } });
  assert.equal(ok.resultTone, 'success');
  assert.match(TV.renderStorageSheet(ok), /class="sta-sheet-msg" role="status"/);
});

test('excellence: an old measurement says how old it is; a fresh one does not', () => {
  const at = Date.parse('2026-10-01T09:00:00Z');
  const s = scan({ at: new Date(at).toISOString() });
  assert.equal(TA.measuredAgo(s.at, at + 5 * 60000), '');
  assert.equal(TA.measuredAgo(s.at, at + 25 * 60000), 'Measured 25 minutes ago');
  assert.equal(TA.measuredAgo(s.at, at + 3 * 3600000), 'Measured 3 hours ago');
  assert.equal(TA.measuredAgo(s.at, at + 72 * 3600000), 'Measured 3 days ago');
  assert.equal(TA.measuredAgo('nope', at), '');
  const old = TA.storageRowVM(s, { nowMs: at + 3 * 3600000 });
  assert.match(TV.renderToolsCard(old), /can go · Measured 3 hours ago/);
  assert.doesNotMatch(TV.renderToolsCard(TA.storageRowVM(s, { nowMs: at + 60000 })), /Measured/);
  assert.match(read('renderer/social/screens/status/index.js'), /storageRowVM\(scan, \{ loading: tools\.scanning === true, nowMs: Date\.now\(\) \}\)/);
});
