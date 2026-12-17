'use strict';

// fix16 mop-up, renderer half:
//   xss-a-r1-4          bidi override/isolate controls never reach the screen
//   roles-welcome-r1-5  the collect role fails closed across orgs and accounts
//   edition-read-r1-5   a reader's rows replaced by a team update are said on Status
//   merge-move-r1-5     "Keep <B>'s readings for those days" exists as a button
//   ipc-surface-r1-5    the PDF page's CSP meta cannot be pushed behind markup
//                       by a comment that ends at '--!>' or '<!-->'

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const R = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

test('xss-a-r1-4: escapeHtml drops bidi embedding, override and isolate controls', async () => {
  const { escapeHtml } = await import(R('lib.js'));
  const out = escapeHtml('caption ‮gnp.exe‬ @handle ⁦x⁩ <b>');
  assert.doesNotMatch(out, /[‪-‮⁦-⁩]/);
  assert.equal(out, 'caption gnp.exe @handle x &lt;b&gt;');
  // Natural right-to-left text and the plain marks stay.
  assert.equal(escapeHtml('שלום ‏'), 'שלום ‏');
});

test('roles-welcome-r1-5: memberships in several orgs, or another account remembered, never give a writer', async () => {
  const { deriveCollectRole: d } = await import(R('state/collect-role.js'));
  assert.equal(d({ signedIn: true, memberships: [{ orgId: 'B', role: 'viewer' }, { orgId: 'A', role: 'owner' }] }).role, 'reader',
    'no org known: a viewer of one org who owns another stays a reader');
  assert.equal(d({ signedIn: true, memberships: [{ orgId: 'A', role: 'owner' }, { orgId: 'T', role: 'admin' }] }).role, 'writer');
  assert.equal(d({ signedIn: true, orgId: 'A', memberships: [{ orgId: 'B', role: 'viewer' }, { orgId: 'A', role: 'owner' }] }).role, 'writer');
  assert.deepEqual(d({ signedIn: true, memberships: null, lastConfirmed: { role: 'writer', account: 'alec', orgId: 'A' }, account: 'boss' }),
    { role: 'reader', source: 'default', confirmed: false }, 'another account\'s writer answer is not ours');
  assert.deepEqual(d({ signedIn: true, memberships: null, lastConfirmed: { role: 'writer', account: 'alec', orgId: 'A' }, orgId: 'B' }),
    { role: 'reader', source: 'default', confirmed: false }, 'nor another org\'s');
  assert.equal(d({ signedIn: true, memberships: null, lastConfirmed: { role: 'writer', account: 'alec', orgId: 'A' }, account: 'alec', orgId: 'A' }).role, 'writer',
    'offline still keeps the same account\'s writer answer');
  assert.deepEqual(d({}), { role: 'writer', source: 'default', confirmed: false }, 'a solo install is unchanged');
});

test('edition-read-r1-5: rows a team update replaced are said on Status for a week, then fade', async () => {
  const A = await import(R('adapters/edition-sync-adapter.js'));
  const SA = await import(R('adapters/status-adapter.js'));
  const at = '2026-10-01T10:00:00Z';
  const raw = {
    role: 'reader',
    publisher: { state: 'idle', partitions: {}, pending: [] },
    receiver: {
      cursor: null, lastCheckAt: at, lastError: null,
      partitions: { 'artist:u1': { localPartition: 'artist:a1', appliedSeq: 2, readerRowsReplaced: { posts: 1, post_snapshots: 2 }, readerRowsReplacedAt: at } },
    },
    heartbeat: { state: 'ok' },
    writerLabel: 'Alec',
    demotionHold: null,
  };
  const st = A.normalizeEditionStatus(raw);
  const att = A.editionAttentionFrom(st, { now: Date.parse('2026-10-02T00:00:00Z') });
  assert.deepEqual(att.replaced, [{ partition: 'artist:u1', localPartition: 'artist:a1', rows: 3, at }]);
  assert.deepEqual(A.editionAttentionFrom(st, { now: Date.parse('2026-10-09T00:00:00Z') }).replaced, [], 'gone after a week');
  const notices = SA.syncNoticesFrom({ edition: st, artists: [{ id: 'a1', name: 'Elias' }], now: Date.parse('2026-10-02T00:00:00Z') });
  const n = notices.find((x) => x.key === 'replaced:artist:u1');
  assert.ok(n, JSON.stringify(notices));
  assert.equal(n.figure, 'Elias');
  assert.match(n.line, /^3 rows made on this Mac were replaced by the team’s copy\.$/);
  // The receiver keeps the record across the next clean apply.
  const src = read('electron/v2/sync/edition-receiver.js');
  assert.match(src, /readerRowsReplaced: r\.readerOnly, readerRowsReplacedAt: iso\(\)/);
});

test('merge-move-r1-5: the refusal\'s "Keep <B>\'s readings" choice is a real button that merges with keepTarget', async () => {
  const T = await import(R('overlays/artist-tools.js'));
  assert.equal(T.keepTargetOffer({ ok: false, canKeepTarget: true, keepTargetLabel: 'Keep Real Artist\'s readings for those days' }).label,
    'Keep Real Artist\'s readings for those days');
  assert.equal(T.keepTargetOffer({ ok: false, canKeepTarget: false, keepTargetLabel: null }), null);
  const calls = [];
  globalThis.window = { api: { v2: { tools: {
    previewMerge: async (p) => { calls.push(['preview', p]); return p.keepTarget ? { ok: true, planKey: 'k2', from: { name: 'A' }, to: { name: 'B' } } : { ok: false, code: 'collision', error: 'x', canKeepTarget: true, keepTargetLabel: 'Keep B\'s readings for those days' }; },
    mergeArtists: async (p) => { calls.push(['merge', p]); return { ok: true, undoToken: 'abcdef12' }; },
  } } } };
  try {
    const first = await T.previewMerge('a', 'b');
    assert.equal(first.ok, false);
    assert.equal(first.canKeepTarget, true);
    assert.equal(first.keepTargetLabel, 'Keep B\'s readings for those days');
    const second = await T.previewMerge('a', 'b', { keepTarget: true });
    assert.equal(second.planKey, 'k2');
    await T.runMerge('a', 'b', 'k2', { keepTarget: true });
    assert.deepEqual(calls, [
      ['preview', { fromId: 'a', toId: 'b' }],
      ['preview', { fromId: 'a', toId: 'b', keepTarget: true }],
      ['merge', { fromId: 'a', toId: 'b', planKey: 'k2', keepTarget: true }],
    ]);
  } finally {
    delete globalThis.window;
  }
  const actions = read('renderer/social/overlays/artist-window-actions.js');
  assert.match(actions, /confirmLabel: pv\.keepTargetLabel/, 'the button renders the label the refusal sentence quotes');
  assert.match(actions, /runMerge\(fromId, toId, pv\.planKey, \{ keepTarget \}\)/);
});

test('ipc-surface-r1-5: a comment ended by "--!>" or "<!-->" cannot put markup before the CSP meta', () => {
  const BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'fix16-mopup-pdf-'));
  const stub = (spec, exports) => { const r = require.resolve(spec); require.cache[r] = { id: r, filename: r, loaded: true, exports }; };
  stub('electron-log', { info() {}, warn() {}, error() {}, debug() {} });
  stub('electron', {
    ipcMain: { handle() {}, on() {}, removeAllListeners() {} },
    BrowserWindow: class {},
    shell: { openExternal: async () => {} },
    app: { getPath: () => BASE, getName: () => 'test', getVersion: () => '0.0.0', isPackaged: false },
    dialog: {},
  });
  try {
    const H = require('../electron/ipc-handlers');
    const leaks = [
      '<!-- x --!> <img src="https://evil.test/leak?d=1"> --> <!doctype html><html><body></body></html>',
      '<!--> <link rel=stylesheet href=https://evil.test/x.css> --> <!doctype html><p>r</p>',
      '<!---> <img src="https://evil.test/b"> --> <!doctype html><p>r</p>',
      '<!-- a --> <img src="https://evil.test/c"> <!-- b --> <!doctype html><p>r</p>',
    ];
    for (const html of leaks) {
      const out = H._withPdfCsp(html);
      const meta = out.indexOf('<meta http-equiv="Content-Security-Policy"');
      const evil = out.indexOf('evil.test');
      assert.ok(meta >= 0 && meta < evil, `the CSP precedes the fetch: ${out.slice(0, 160)}`);
    }
    // A real leading comment still keeps the doctype first (no quirks mode).
    assert.match(H._withPdfCsp('<!-- built by report.js --><!doctype html><p>x</p>'), /^<!-- built by report\.js --><!doctype html><meta /);
    assert.match(H._withPdfCsp('<!----><!doctype html><p>x</p>'), /^<!----><!doctype html><meta /);
  } finally {
    fs.rmSync(BASE, { recursive: true, force: true });
  }
});
