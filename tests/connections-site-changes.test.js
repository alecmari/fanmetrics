'use strict';

// tests/connections-site-changes.test.js — the site-change detector, surfaced
// (2026-09-30; backend 016e09a9, plan docs/PLAN-SITE-CHANGE-DETECTOR.md item 4).
// Connections "Site changes" rows (open only; auto and dismissed draw nothing),
// the site-change vs login-expired distinction, Copy report, Dismiss through
// the health-event acknowledge, the capture-close line, the Status warn reason.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const rm = require('../electron/v2/read-models/status-read-model');

const ROOT = path.resolve(__dirname, '..');
const url = (rel) => 'file://' + path.join(ROOT, 'renderer', 'social', rel);
const FX = JSON.parse(fs.readFileSync(path.join(__dirname, 'fixtures', 'opt-w2a1-u29-collection.json'), 'utf8'));
const MAX = 'a622d8bb-ad69-45db-a80e-7bb7b7547ce7';
const CHANNELS = ['status', 'queue', 'coverage', 'ledger', 'schedule'];
const HOSTILE = '<img src=x onerror=alert(1)>"\'&';

globalThis.window = globalThis.window || {};

let A; let V; let H; let SA;
test.before(async () => {
  A = await import(url('adapters/collection-adapter.js'));
  V = await import(url('screens/connections/cx-view.js'));
  H = await import(url('screens/connections/cx-handlers.js'));
  SA = await import(url('adapters/status-adapter.js'));
});

const change = (over = {}) => ({
  id: 'he-1', day: '2026-09-30', at: '2026-09-30T17:00:00.000Z', platformKey: 'spotify', kind: 'unknown-window',
  message: 'Spotify changed how 7-day stats are requested — those numbers weren’t saved.',
  findings: [{ kind: 'unknown-window', role: 'audience', message: 'Spotify sent a time window we could not place.' }],
  runId: 'run-9', state: 'open', ...over,
});

function dataWith(changes, { signIns = null } = {}) {
  const d = JSON.parse(JSON.stringify(FX));
  const a = d.status.artists.find((x) => x.accountId === MAX);
  a.health.siteChanges = changes;
  if (signIns) d.ledger.signIns = signIns;
  return d;
}
function win(d, extra = {}) {
  const collection = {};
  for (const n of CHANNELS) collection[n] = async () => JSON.parse(JSON.stringify(d[n]));
  return { api: { collection, ...extra } };
}
const load = (d) => A.loadCollectionVM({ win: win(d) });
const ctxFor = (extra = {}) => ({ activeArtistId: MAX, collectRole: 'writer', connSeg: 'all', connHistSeg: 'all', ...extra });
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&amp;/g, '&').replace(/\s+/g, ' ');

test('an open site change draws one compact row: chip, message, info, Copy report, Dismiss', async () => {
  const html = V.renderConnections16(await load(dataWith([change()])), ctxFor());
  assert.match(html, /class="cx-plate cx-card cx-site"/);
  assert.match(html, /data-site-change="he-1"/);
  assert.match(html, /Site changed<\/span>/);
  assert.match(text(html), /Spotify changed how 7-day stats are requested/);
  assert.match(html, /class="fk-tip"[^>]*data-pop="[^"]*Spotify sent a time window we could not place/);
  assert.match(html, /data-action="cx:site-copy" data-id="he-1">Copy report</);
  assert.match(html, /data-action="cx:site-dismiss" data-id="he-1">Dismiss</);
});

test('auto-cleared and dismissed changes draw nothing', async () => {
  for (const state of ['auto', 'dismissed']) {
    const html = V.renderConnections16(await load(dataWith([change({ state })])), ctxFor());
    assert.doesNotMatch(html, /cx-site/, state);
    assert.doesNotMatch(html, /Site changed/, state);
  }
});

test('a hostile message is escaped everywhere it is drawn', async () => {
  const html = V.renderConnections16(await load(dataWith([change({ message: HOSTILE, findings: [{ kind: 'k', role: 'r', message: HOSTILE }] })])), ctxFor());
  assert.doesNotMatch(html, /<img src=x/);
  assert.ok(html.includes('&lt;img src=x onerror=alert(1)&gt;'));
});

test('a reader sees no Dismiss (writer-only control) and no screen at all on Connections', async () => {
  const html = V.renderConnections16(await load(dataWith([change()])), ctxFor({ collectRole: 'reader' }));
  assert.doesNotMatch(html, /cx:site-dismiss/);
});

test('site changed is not login expired: a sign-in tile keeps Sign in, the site card never says it', async () => {
  const d = dataWith([change()], { signIns: [{ accountId: MAX, connectionKey: 'team:spotify' }] });
  const vm = await load(d);
  const html = V.renderConnections16(vm, ctxFor());
  const card = html.split('class="cx-plate cx-card cx-site"')[1].split('</section>')[0];
  assert.doesNotMatch(text(card), /sign.?in/i, 'the site card is about the site');
  const tv = A.tilesView(d.status, { ledger: d.ledger, seg: MAX });
  const tile = tv.artists[0].lanes.flatMap((l) => l.tiles).find((t) => t.key === 'team:spotify');
  assert.equal(tile.status, 'signin');
  assert.deepEqual(tile.siteChanges, ['he-1']);
  assert.match(html, /data-action="route" data-route="settings" data-section="connections-keys">Sign in</, 'the login affordance stays');
  // A site change alone is not a sign-in and adds no Sign in action.
  const only = A.tilesView(dataWith([change()]).status, { ledger: FX.ledger, seg: MAX }).artists[0].lanes.flatMap((l) => l.tiles).find((t) => t.key === 'team:spotify');
  assert.notEqual(only.status, 'signin');
});

test('Copy report text: platform, when, findings, app version', () => {
  const rows = A.siteChangesView(dataWith([change()]).status).rows;
  const t = A.siteChangeReport(rows[0], { appVersion: '1.6.0' });
  assert.match(t, /^Site change report\n/);
  assert.match(t, /Platform: Spotify/);
  assert.match(t, /When: 2026-09-30T17:00:00\.000Z/);
  assert.match(t, /App version: 1\.6\.0/);
  assert.match(t, /- audience \/ unknown-window: Spotify sent a time window we could not place\./);
  assert.match(A.siteChangeReport(rows[0], {}), /App version: unknown/);
});

test('Copy report writes that text to the clipboard', async () => {
  const d = dataWith([change()]);
  const vm = await load(d);
  let written = null;
  Object.defineProperty(globalThis, 'navigator', { value: { clipboard: { writeText: async (s) => { written = s; } } }, configurable: true, writable: true });
  const toasts = []; globalThis.__SA_TOAST_SPY__ = (x) => toasts.push(x);
  await H.cxActions['cx:site-copy']({ dataset: { id: 'he-1' } }, { connVM: vm, appVersion: '1.6.0' });
  assert.match(written, /Site change report/);
  assert.match(written, /App version: 1\.6\.0/);
  assert.equal(toasts[0].kind, 'success');
  delete globalThis.__SA_TOAST_SPY__;
});

test('Dismiss calls the existing health-event acknowledge, then re-reads the status plate', async () => {
  const d = dataWith([change()]);
  const vm = await load(d);
  const calls = [];
  const after = dataWith([change({ state: 'dismissed' })]);
  globalThis.window.api = win(after, { v2: { health: { ackEvents: async (p) => { calls.push(p); return { ok: true, changed: 1 }; } } } }).api;
  let renders = 0;
  const st = { connVM: vm, _render() { renders += 1; } };
  await H.cxActions['cx:site-dismiss']({ dataset: { id: 'he-1' } }, st);
  assert.deepEqual(calls, [{ ids: ['he-1'] }]);
  assert.equal(A.siteChangesView(A.dataOf(st.connVM, 'status')).total, 0, 'the row is gone after the re-read');
  assert.ok(renders >= 1);
  // A failed acknowledge keeps the row and says so.
  const toasts = []; globalThis.__SA_TOAST_SPY__ = (x) => toasts.push(x);
  globalThis.window.api = win(d, { v2: { health: { ackEvents: async () => ({ error: 'nope' }) } } }).api;
  const st2 = { connVM: vm, _render() {} };
  await H.cxActions['cx:site-dismiss']({ dataset: { id: 'he-1' } }, st2);
  assert.equal(st2.connVM, vm);
  assert.equal(toasts[0].kind, 'warn');
  delete globalThis.__SA_TOAST_SPY__; delete globalThis.window.api;
});

test('the acknowledge is wired: contract, preload, handler', () => {
  const rd = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');
  assert.match(rd('electron/ipc-contract.js'), /HEALTH_ACK_EVENTS:\s+'v2:health:ackEvents'/);
  assert.match(rd('electron/preload.js'), /HEALTH_ACK_EVENTS:\s+'v2:health:ackEvents'/);
  assert.match(rd('electron/preload.js'), /ackEvents: \(payload\) => ipcRenderer\.invoke\(C\.V2\.HEALTH_ACK_EVENTS, payload\)/);
  assert.match(rd('electron/ipc-handlers.js'), /ipcMain\.handle\(CHANNELS\.V2\.HEALTH_ACK_EVENTS/);
});

test('capture close: the run that just closed recorded a site change, one plain line', async () => {
  H._resetConnections16();
  const d = dataWith([change({ runId: 'run-9' })]);
  globalThis.window.api = win(d).api;
  const vm = await load(dataWith([]));
  const st = { route: 'connections', connVM: vm, _render() {} };
  assert.equal(H.onCaptureStatus({ state: 'closed', platform: 'spotify', runId: 'run-9' }, st), true);
  await new Promise((r) => setTimeout(r, 30));
  assert.match(st.connDrift.line, /Spotify changed how 7-day stats are requested/);
  const html = V.renderConnections16(st.connVM, ctxFor({ connDrift: st.connDrift }));
  assert.match(html, /class="cx-done cx-done--drift"/);
  assert.match(text(html), /Site changed Spotify changed how 7-day stats/);
  // A run with no recorded change says nothing.
  const st2 = { route: 'connections', connVM: vm, _render() {} };
  H.onCaptureStatus({ state: 'closed', platform: 'spotify', runId: 'run-other' }, st2);
  await new Promise((r) => setTimeout(r, 30));
  assert.equal(st2.connDrift, undefined);
  delete globalThis.window.api;
});

test('the capture-close line is escaped', () => {
  const html = V.renderConnections16(null, ctxFor());
  assert.ok(html);
  return A.loadCollectionVM({ win: win(dataWith([])) }).then((vm) => {
    const out = V.renderConnections16(vm, ctxFor({ connDrift: { line: HOSTILE, platformKey: 'spotify' } }));
    assert.doesNotMatch(out, /<img src=x/);
  });
});

// ── Status ──────────────────────────────────────────────────────────────────

const conn = (over = {}) => ({
  key: 'auto:instagram', platformKey: 'instagram', base: 'instagram', lane: 'auto', enabled: true,
  handle: '@max', persona: null, grade: 'current', latestRun: { outcome: 'full', cause: null },
  lastCollected: { at: '2026-09-30T16:00:00Z' }, ...over,
});
const collector = (siteChanges) => ({ artists: [{ accountId: 'a1', name: 'Elias Thorne', connections: [conn()], health: { siteChanges } }] });

test('Status: an open site change is a warn reason on Captures; cleared ones are not', () => {
  const r = rm.buildCapturesRow(collector([change()]));
  assert.equal(r.state, 'warn');
  assert.equal(r.reason, 'site_changed');
  assert.equal(r.siteChangeCount, 1);
  assert.equal(rm.buildCapturesRow(collector([change({ state: 'auto' }), change({ id: 'x', state: 'dismissed' })])).state, 'ok');
  assert.equal(rm.buildCapturesRow(collector([])).siteChangeCount, 0);
});

test('Status: the Captures row says "1 site changed" and keeps its one Open Connections button', () => {
  const raw = { rows: [rm.buildCapturesRow(collector([change()]))], notify: {} };
  const vm = SA.buildStatusVM({ raw, nowMs: Date.parse('2026-09-30T18:00:00Z') });
  const row = vm.rows.find((r) => r.key === 'captures');
  assert.equal(row.note, '1 site changed');
  assert.equal(row.fix.label, 'Open Connections');
  const two = SA.buildStatusVM({ raw: { rows: [rm.buildCapturesRow(collector([change(), change({ id: 'he-2' })]))], notify: {} } });
  assert.equal(two.rows.find((r) => r.key === 'captures').note, '2 sites changed');
});
