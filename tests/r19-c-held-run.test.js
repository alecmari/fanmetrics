'use strict';

// 1.9 Plan C Task 8 (C7): nothing is lost. An unsaved capture run is held in a
// local file (<userData>/capture-held/<accountId>--<platform>.json) until it is
// saved or discarded.
//
// The host is driven with Electron stubbed (same pattern as
// team-sync-u7-capture-lock), the REAL sync-import and database (the replay
// helper's fresh test databases), and the recorded replay corpus. The clock is
// one settable value for the whole file: the global Date (the shapers read it)
// and the host's held clock both read NOW, so a test can move the day.
//
// Rulings: R6 (no kit: no review step, no panel drawing), R46 (Save as is
// follows the Save button: a held run that is not complete is refused and
// kept), R56/R59 (a held save takes the team lease through
// runUnderServiceLease; a plain reader is refused), R57 (the file holds the
// shaped state and the session only).

delete process.env.SA_TEAM_CAPTURE; delete process.env.SA_SERVICE_EDITIONS;
process.env.SA_UNATTENDED = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EE = require('events');

// ── One clock for the file ──────────────────────────────────────────────────
const RealDate = global.Date;
const FIXED_NOW = RealDate.parse('2026-08-17T12:00:00.000Z');
let NOW = FIXED_NOW;
class TestDate extends RealDate {
  constructor(...args) { if (args.length === 0) super(NOW); else super(...args); }
  static now() { return NOW; }
}
global.Date = TestDate;
const DAY = 24 * 60 * 60 * 1000;
const setNow = (ms) => { NOW = ms; };

// ── Electron stub ───────────────────────────────────────────────────────────
const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-held-'));
const handlers = {};
const wins = [];
let wcId = 1;
class WC extends EE {
  constructor() { super(); this.id = wcId++; this.sent = []; this.closed = false; this.mainFrame = { url: '', framesInSubtree: [] }; }
  getURL() { return ''; }
  isDestroyed() { return this.closed; }
  close() { this.closed = true; }
  send(ch, data) { this.sent.push({ ch, data }); }
  focus() {}
  setAudioMuted() {}
  setWindowOpenHandler() {}
  loadFile() { return Promise.resolve(); }
  loadURL() { return Promise.resolve(); }
  executeJavaScript() { return Promise.resolve(null); }
  get debugger() { return { attach() {}, detach() {}, on() {}, removeListener() {}, sendCommand() { return Promise.resolve(); }, isAttached() { return false; } }; }
}
class View { constructor() { this.webContents = new WC(); } setBounds() {} setVisible() {} setBackgroundColor() {} }
class Win extends EE {
  constructor() { super(); this.destroyed = false; this.contentView = { addChildView() {}, removeChildView() {} }; wins.push(this); }
  getContentSize() { return [1652, 900]; }
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; this.emit('closed'); }
  show() {} moveTop() {} focus() {} center() {} isMinimized() { return false; }
}
const ses = { setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, getUserAgent: () => 'Mozilla Electron/41', setUserAgent() {}, cookies: { flushStore: async () => {} } };
const electron = {
  BaseWindow: Win, WebContentsView: View,
  BrowserWindow: { getAllWindows: () => [], fromWebContents: () => null },
  ipcMain: { on: (c, f) => { handlers[c] = f; }, handle: (c, f) => { handlers[c] = f; }, removeHandler() {}, removeAllListeners() {} },
  session: { fromPartition: () => ses },
  app: { getPath: () => UD, getName: () => 'Fanmetrics', isPackaged: false, getVersion: () => '1.9.0', getAppPath: () => UD, on() {}, whenReady: () => Promise.resolve() },
  safeStorage: { isEncryptionAvailable: () => true, encryptString: (s) => Buffer.from('ENC:' + s), decryptString: (b) => b.toString().slice(4), getSelectedStorageBackend: () => 'keychain' },
  shell: { openExternal: () => Promise.resolve(), openPath: async () => '' },
  dialog: { showOpenDialog: async () => ({ canceled: true }), showSaveDialog: async () => ({ canceled: true }) },
  contextBridge: { exposeInMainWorld() {} },
  ipcRenderer: { invoke() {}, on() {} },
  powerSaveBlocker: null,
};

const warns = [];
const quietLog = { info() {}, warn: (...a) => warns.push(a.map(String).join(' ')), error() {}, debug() {}, transports: { file: {} } };
const env = { reader: false, observer: null };
const origLoad = Module._load;
Module._load = function (request, parent, _isMain) {
  if (request === 'electron') return electron;
  if (request === 'electron-log') return quietLog;
  const fromHost = parent && /capture[\\/]capture-host\.js$/.test(parent.filename);
  if (fromHost) {
    if (request === '../ipc-handlers') return { _isAllowedExternalUrl: () => false };
    if (request === './cdp-observer') return { createCdpObserver: (o) => { env.observer = o; return { attach() {}, detach() {} }; } };
    if (request === './capture-history-context') return { historyContext: () => null, nextCaptureFor: () => null };
    if (request === './drift-sentinel') return { createRunWatcher: () => null };
    if (request === '../shared/edition-confirmed-role') return { isConfirmedReader: () => env.reader };
    // Artist scope: the window opens unpaused (the shared-login pause has its
    // own tests in capture-pause-gate); a test that needs the pause sets it.
    if (request === '../store/settings-store') return { loadSettings: () => ({ captureSessionScopes: new Proxy({}, { get: () => env.scope || 'artist' }) }) };
  }
  return origLoad.apply(this, arguments);
};

const { replayRun, importReplay, tableRows, normalisedRows, ACCOUNT_ID } = require('./helpers/capture-replay-run.js');
const { replayFixtures, toShaperEvent, PLATFORMS } = require('./helpers/capture-replay-fixtures.js');
const { DOM_INPUTS } = require('./helpers/gate-parity.js');
const { getDb } = require('../electron/v2/db/index');
const { CaptureRun } = require('../electron/capture/capture-session');
const { CaptureSession } = require('../electron/internal-tier/observer/capture-session');
const held = require('../electron/capture/held-run');
const { encodeHeld, decodeHeld } = held;
/** R77: a test that edits a held file on purpose re-signs it, so the check under test is the one reached. */
const resum = (h) => { h.sum = held.heldSum(h); return h; };
// R80: `let`, so a simulated crash (restart(), fix round 4) can load them afresh.
let host = require('../electron/capture/capture-host');
let teamCapture = require('../electron/capture/team-capture');
const syncImport = require('../electron/sync-import');

host._setHeldClockForTests(() => NOW);
process.on('exit', () => {
  try { host.closeCapture(); } catch (_) { /* nothing open */ }
  global.Date = RealDate;
  Module._load = origLoad;
  try { fs.rmSync(UD, { recursive: true, force: true }); } catch (_) { /* already gone */ }
});

const ACC = ACCOUNT_ID;
const HELD_UNAVAILABLE = 'The unsaved run for this artist and site can\u2019t be read right now. Try again in a moment, or discard it.';
const HELD_DIR = path.join(UD, 'capture-held');
const fileOf = (accountId, platform) => path.join(HELD_DIR, `${accountId}--${platform}.json`);
const readHeldRaw = (accountId = ACC, platform = 'spotify') => fs.readFileSync(fileOf(accountId, platform), 'utf8');
const heldFiles = () => { try { return fs.readdirSync(HELD_DIR).sort(); } catch (_) { return []; } };
const domOf = (platform) => JSON.parse(JSON.stringify(DOM_INPUTS[platform] || []));
const rowCount = (table) => getDb().prepare(`SELECT COUNT(*) AS n FROM "${table}"`).get().n;

/** A fresh database holding the test account (named for `platform`'s corpus). */
function freshDb(platform) {
  importReplay(platform, { onlyRoles: [], now: NOW });
  return getDb();
}

function resetHost() {
  try { host.closeCapture(); } catch (_) { /* nothing open */ }
  fs.rmSync(HELD_DIR, { recursive: true, force: true });
  env.reader = false; env.scope = null; env.observer = null;
  warns.length = 0;
  setNow(FIXED_NOW);
}

/** Feed the recorded answers (all, or the first `upTo`) and page reads to the open window. */
function feed(platform, { upTo = Infinity, from = 0, dom = true } = {}) {
  const c = host._currentForTests();
  const fixtures = replayFixtures(platform).slice(from, upTo);
  for (const entry of fixtures) {
    const evt = toShaperEvent(entry.envelope);
    if (env.observer) env.observer.onEvent(evt);
    else { c.run.handleResponse(evt); host._checkIdentityBackstop(); }
  }
  if (dom) for (const d of domOf(platform)) { c.run.handleDom(d); host._checkIdentityBackstop(); }
}

function openWindow(platform, opts) {
  const out = host.openCapture(ACC, platform, null, opts);
  return out;
}

/** Open, capture the whole recorded run, close: the run is held. */
function holdFullRun(platform) {
  const out = openWindow(platform);
  assert.equal(out.ok, true, JSON.stringify(out));
  feed(platform);
  host.closeCapture();
  assert.ok(fs.existsSync(fileOf(ACC, platform)), `${platform}: closing the window holds the run`);
  return out.runId;
}

function frozenPayload(run, at = NOW) {
  const keep = NOW; setNow(at);
  try { return run.buildPayload(); } finally { setNow(keep); }
}

// ── The held run itself ─────────────────────────────────────────────────────

test('what is held is exactly what the run held in memory', async () => {
  const run = (await replayRun('spotify')).run;
  const back = CaptureRun.fromHeld(decodeHeld(encodeHeld(run.toHeld())));
  assert.deepEqual(frozenPayload(back), frozenPayload(run));
  assert.deepEqual(back.getStatus().parts, run.getStatus().parts);
});

for (const platform of PLATFORMS) {
  test(`${platform}: a held run survives the round trip`, () => {
    const dom = domOf(platform);
    const fixtures = replayFixtures(platform);
    const half = Math.floor(fixtures.length / 2);
    const { run } = replayRun(platform, { fixtures, domResults: dom });
    const back = CaptureRun.fromHeld(decodeHeld(encodeHeld(run.toHeld())));
    assert.equal(back.runId, run.runId);
    assert.equal(back.accountId, run.accountId);
    assert.equal(back.startedAt, run.startedAt);
    assert.deepEqual(frozenPayload(back), frozenPayload(run), 'same payload');
    const a = run.getStatus(); const b = back.getStatus();
    for (const k of ['parts', 'save', 'canSave', 'steps', 'counts', 'degraded', 'complete', 'percent', 'updatedAt', 'startedAt']) {
      assert.deepEqual(b[k], a[k], `status.${k}`);
    }
    assert.deepEqual(back._session.getState(), run._session.getState(), 'same checklist');
    // A resumed run goes on exactly as the window it came from would have.
    if (half > 0) {
      const first = replayRun(platform, { fixtures: fixtures.slice(0, half) }).run;
      const resumed = CaptureRun.fromHeld(decodeHeld(encodeHeld(first.toHeld())));
      for (const r of [first, resumed]) {
        for (const e of fixtures.slice(half)) r.handleResponse(toShaperEvent(e.envelope));
        for (const d of domOf(platform)) r.handleDom(d);
      }
      assert.deepEqual(frozenPayload(resumed), frozenPayload(first), 'resumed run collects the same as the window would have');
      assert.deepEqual(resumed.getStatus().parts, first.getStatus().parts);
    }
  });
}

test('encodeHeld / decodeHeld round-trip Map, Set, Date and the values JSON drops', () => {
  const v = {
    m: new Map([['a', new Set([1, 2])], ['b', { d: new Date(1700000000000) }]]),
    u: undefined, n: [NaN, Infinity, -Infinity, -0, 1], s: new Set(['x']),
    tagged: { $t: 'Map', v: [] }, nested: [new Map([[1, new Map([[2, 3]])]])],
    bad: new Date(NaN),
  };
  const back = decodeHeld(encodeHeld(v));
  assert.deepEqual(back, v);
  assert.throws(() => encodeHeld({ f() {} }), /E_HELD_UNENCODABLE/);
  assert.throws(() => encodeHeld({ x: new (class Foo {})() }), /E_HELD_UNENCODABLE/);
  // A key named __proto__ stays a plain key; nothing reaches a prototype.
  const evil = decodeHeld('{"__proto__":{"polluted":1},"a":1}');
  assert.equal(({}).polluted, undefined);
  assert.equal(Object.getPrototypeOf(evil), Object.prototype);
  assert.equal(Object.prototype.hasOwnProperty.call(evil, '__proto__'), true);
});

test('the held file holds no cookie, token or password', async () => {
  for (const platform of PLATFORMS) {
    resetHost();
    freshDb(platform);
    holdFullRun(platform);
    assert.doesNotMatch(readHeldRaw(ACC, platform), /cookie|authorization|password|set-cookie|bearer /i, platform);
    const h = decodeHeld(readHeldRaw(ACC, platform));
    assert.deepEqual(Object.keys(h).sort(), ['accountId', 'localDay', 'only', 'platform', 'run', 'runId', 'session', 'startedAt', 'sum', 'updatedAt', 'v']);
    assert.equal(h.only, null);
    assert.equal(h.v, 2);
    assert.equal(h.sum, held.heldSum(h), 'R77: the file carries the checksum of its body');
    // R57: the open run's diagnostics stay out of the file.
    assert.equal('importResult' in h.run, false);
    assert.equal('inputs' in h.run, false);
    if (platform === 'spotify') assert.equal('aevInfoData' in h.run.state, false, 'the unread raw /info body is not held');
    // Every fragment the session holds is a presence flag, never an answer.
    for (const v of h.session.fragments.values()) assert.equal(v, true);
    const mode = fs.statSync(fileOf(ACC, platform)).mode & 0o777;
    assert.equal(mode, 0o600, `${platform}: owner-only file`);
    // R66: every string in the file (keys and values, Map keys too) is
    // looked at: no secret word, and no URL query parameter named like a
    // secret.
    const strings = allStrings(h);
    assert.ok(strings.length > 10, `${platform}: the walk reached the state`);
    for (const str of strings) {
      assert.doesNotMatch(str, /cookie|authorization|password|bearer\s/i, `${platform}: ${str.slice(0, 120)}`);
      for (const name of urlParamNames(str)) {
        assert.doesNotMatch(name, SECRET_PARAM, `${platform}: a URL carries a parameter named ${name}`);
      }
    }
  }
});

// R66: the walk and the URL check.
const SECRET_PARAM = /token|key|sig|signature|auth|session|password|^code$|_code$|code_/i;
function allStrings(v, out = [], seen = new Set()) {
  if (typeof v === 'string') { out.push(v); return out; }
  if (!v || typeof v !== 'object' || seen.has(v)) return out;
  seen.add(v);
  if (v instanceof Map) { for (const [k, x] of v) { allStrings(k, out, seen); allStrings(x, out, seen); } return out; }
  if (v instanceof Set || Array.isArray(v)) { for (const x of v) allStrings(x, out, seen); return out; }
  for (const k of Object.keys(v)) { out.push(k); allStrings(v[k], out, seen); }
  return out;
}
function urlParamNames(str) {
  const names = [];
  for (const m of str.matchAll(/https?:\/\/[^\s"'<>]+/g)) {
    let u;
    try { u = new URL(m[0]); } catch (_) { continue; }
    for (const k of u.searchParams.keys()) names.push(k);
    if (u.hash.includes('=')) for (const k of new URLSearchParams(u.hash.slice(1)).keys()) names.push(k);
  }
  return names;
}

test('R66: the URL check finds a secret-named parameter (the check itself works)', () => {
  assert.deepEqual(urlParamNames('see https://x.example/a?id=1&access_token=abc#sig=2'), ['id', 'access_token', 'sig']);
  assert.ok(urlParamNames('https://x.example/a?api_key=1').some((n) => SECRET_PARAM.test(n)));
  assert.ok(!urlParamNames('https://x.example/a?time_filter=28day&sort=desc').some((n) => SECRET_PARAM.test(n)));
  assert.deepEqual(allStrings({ a: new Map([['k', new Set(['v'])]]) }), ['a', 'k', 'v']);
});

test('an open run stops taking parts when the day changes', () => {
  const fixtures = replayFixtures('spotify');
  const half = Math.floor(fixtures.length / 2);
  const lateEvening = new RealDate(2026, 7, 17, 23, 58, 0).getTime();
  let clock = lateEvening;
  const run = new CaptureRun('spotify', { accountId: ACC, runId: 'r-day', clock: () => clock });
  for (const e of fixtures.slice(0, half)) run.handleResponse(toShaperEvent(e.envelope));
  assert.equal(run.getStatus().dayClosed, false);
  assert.equal(run.getStatus().dayClosedMessage, null);
  const before = frozenPayload(run);
  const partsBefore = run.getStatus().parts;
  clock = lateEvening + 5 * 60 * 1000; // past local midnight
  const st = run.getStatus();
  assert.equal(st.dayClosed, true);
  assert.equal(st.dayClosedMessage, 'This run started yesterday. Save it or discard it; start a new one for today.');
  let took = 0;
  for (const e of fixtures.slice(half)) if (run.handleResponse(toShaperEvent(e.envelope))) took += 1;
  assert.equal(took, 0, 'no answer is taken after midnight');
  assert.equal(run.handleDom({ route: 'submissions', songs: [] }), false);
  assert.equal(run.handleWsFrame('{"msg":"added"}'), false);
  assert.deepEqual(frozenPayload(run), before, 'it only ever collects less');
  assert.deepEqual(run.getStatus().parts, partsBefore);
});

// ── The window holds it ─────────────────────────────────────────────────────

test('closing the window keeps the run; saving or discarding removes the file', async () => {
  resetHost();
  freshDb('spotify');
  const runId = holdFullRun('spotify');
  const list = host.listHeld();
  assert.equal(list.length, 1);
  assert.deepEqual(Object.keys(list[0]).sort(), ['accountId', 'busy', 'canResume', 'canSave', 'localDay', 'maybeSaved', 'open', 'platform', 'problem', 'reason', 'save', 'updatedAt']);
  assert.equal(list[0].busy, false);
  assert.equal(list[0].maybeSaved, false);
  assert.equal(list[0].problem, null);
  assert.equal(list[0].reason, null);
  assert.equal(list[0].accountId, ACC);
  assert.equal(list[0].platform, 'spotify');
  assert.equal(list[0].canResume, true);
  assert.equal(list[0].canSave, true);
  assert.equal(list[0].open, false);
  const session = new CaptureSession('spotify', ACC);
  session.restore(decodeHeld(readHeldRaw()).session);
  assert.deepEqual(list[0].save, session.getState().saveCount, 'the observer session\'s one count');
  assert.equal(decodeHeld(readHeldRaw()).runId, runId);

  const before = rowCount('stream_imports');
  const saved = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
  assert.equal(saved.ok, true, JSON.stringify(saved));
  assert.equal(rowCount('stream_imports'), before + 1);
  assert.equal(fs.existsSync(fileOf(ACC, 'spotify')), false, 'saved: the file is gone');
  assert.deepEqual(host.listHeld(), []);

  // Discard.
  holdFullRun('spotify');
  const gone = host.discardHeld({ accountId: ACC, platform: 'spotify' });
  assert.equal(gone.ok, true);
  assert.equal(gone.removed, true);
  assert.equal(fs.existsSync(fileOf(ACC, 'spotify')), false, 'discarded: the file is gone');
  assert.equal(rowCount('stream_imports'), before + 1, 'a discard writes nothing');

  // A save from the window removes it too.
  const out = openWindow('spotify');
  feed('spotify');
  host._flushHeldForTests();
  assert.ok(fs.existsSync(fileOf(ACC, 'spotify')), 'held while the window is open');
  const r = await host.importCurrentRun(out.runId);
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(fs.existsSync(fileOf(ACC, 'spotify')), false, 'saved from the window: the file is gone');
  host.closeCapture();
  assert.equal(fs.existsSync(fileOf(ACC, 'spotify')), false, 'an imported run is not held again on close');
});

test('nothing captured, nothing held; the hold is written at most once every 2000 ms', () => {
  resetHost();
  freshDb('spotify');
  openWindow('spotify');
  host.closeCapture();
  assert.deepEqual(heldFiles(), [], 'an empty window leaves no file');

  openWindow('spotify');
  feed('spotify', { upTo: 1, dom: false });
  assert.ok(fs.existsSync(fileOf(ACC, 'spotify')), 'the first change is held at once');
  const first = decodeHeld(readHeldRaw());
  setNow(NOW + 500);
  feed('spotify', { from: 1, upTo: 3, dom: false });
  assert.deepEqual(decodeHeld(readHeldRaw()).run.counts, first.run.counts, 'not again within 2000 ms');
  setNow(NOW + 2000);
  host._flushHeldForTests();
  assert.notDeepEqual(decodeHeld(readHeldRaw()).run.counts, first.run.counts, 'the pending change lands');
  feed('spotify', { from: 3, dom: false });
  const inMemory = host._currentForTests().run.toHeld().run.counts;
  host.closeCapture();
  const last = decodeHeld(readHeldRaw());
  assert.deepEqual(last.run.counts, inMemory, 'and once on close, with everything');
  assert.ok(last.run.counts.responses > first.run.counts.responses);
});

test('a run from another day can be saved or discarded but not resumed', async () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  setNow(FIXED_NOW + DAY);
  assert.equal(host.listHeld()[0].canResume, false);
  const opened = openWindow('spotify', { resume: true });
  assert.equal(opened.code, 'E_HELD_OTHER_DAY');
  assert.equal(opened.held.platform, 'spotify');
  assert.equal(host.getCaptureStatus(), null, 'nothing opened');
  assert.equal((await host.saveHeldRun({ accountId: ACC, platform: 'spotify' })).ok, true);

  setNow(FIXED_NOW + 1000); // another run: its own startedAt (R69 keys a save by it)
  holdFullRun('spotify');
  setNow(FIXED_NOW + DAY);
  assert.equal(openWindow('spotify', { resume: true }).code, 'E_HELD_OTHER_DAY');
  assert.equal(host.discardHeld({ accountId: ACC, platform: 'spotify' }).ok, true);
  assert.deepEqual(heldFiles(), []);
});

test('R46: a held run that is not complete is refused, writes nothing and is kept', async () => {
  resetHost();
  freshDb('spotify');
  openWindow('spotify');
  feed('spotify', { upTo: 2, dom: false });
  host.closeCapture();
  const raw = readHeldRaw();
  assert.equal(host.listHeld()[0].canSave, false);
  const before = rowCount('stream_imports');
  const r = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_HELD_NOT_COMPLETE');
  assert.equal(rowCount('stream_imports'), before, 'no row');
  assert.equal(readHeldRaw(), raw, 'the file stays as it was');
  // Resumed the same day, it can be finished in the window.
  const out = openWindow('spotify', { resume: true });
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.runId, decodeHeld(raw).runId, 'the same run');
  assert.equal(host.getCaptureStatus().counts.responses, 2, 'loaded with what was held');
  feed('spotify', { from: 2 });
  assert.equal(host.getCaptureStatus().canSave, true);
  host.closeCapture();
  assert.equal((await host.saveHeldRun({ accountId: ACC, platform: 'spotify' })).ok, true);
  assert.equal(rowCount('stream_imports'), before + 1);
});

test('a save from a held run keeps the date the run was captured, not the date it was saved', async () => {
  // R61: columns read as "when the capture ran" (daily_snapshots.scraped_at,
  // stream_imports.created_at, connection_freshness.last_captured_synced_at)
  // carry the capture instant; each is checked against it below. Columns that
  // mean "when the row was written" keep the save time: created_at /
  // updated_at on the other tables. pitch_status_events.occurred_at is written
  // by the pitches write model with its own clock and takes no time argument
  // (open item; report).
  const WRITE_STAMPS = ['created_at', 'updated_at'];
  const OPEN_ITEM = { pitch_status_events: ['occurred_at'] };
  const strip = (norm) => {
    const out = {};
    for (const [t, rows] of Object.entries(norm)) {
      out[t] = rows.map((s) => { const o = JSON.parse(s); for (const c of [...WRITE_STAMPS, ...(OPEN_ITEM[t] || [])]) delete o[c]; return JSON.stringify(o); }).sort();
    }
    return out;
  };
  const capturedIso = new RealDate(FIXED_NOW).toISOString();
  for (const platform of PLATFORMS.filter((p) => p !== 'apple')) { // apple's recorded run is not complete (R46); see the Apple test below
    resetHost();
    // The run saved from the window on the day it was captured.
    freshDb(platform);
    const out = openWindow(platform);
    feed(platform);
    const r = await host.importCurrentRun(out.runId);
    assert.equal(r.ok, true, `${platform}: ${JSON.stringify(r)}`);
    host.closeCapture();
    const sameDay = strip(normalisedRows(tableRows(getDb()), { withLedger: true }));
    // The same run held, then saved two days later.
    resetHost();
    freshDb(platform);
    holdFullRun(platform);
    setNow(FIXED_NOW + 2 * DAY);
    const saved = await host.saveHeldRun({ accountId: ACC, platform });
    assert.equal(saved.ok, true, `${platform}: ${JSON.stringify(saved)}`);
    const later = strip(normalisedRows(tableRows(getDb()), { withLedger: true }));
    assert.deepEqual(later, sameDay, `${platform}: rows dated as captured (stream_imports kept)`);
    for (const row of getDb().prepare('SELECT scraped_at FROM daily_snapshots').all()) {
      assert.equal(row.scraped_at, capturedIso, `${platform}: scraped_at is when the capture ran`);
    }
    const ledger = getDb().prepare('SELECT created_at FROM stream_imports').all();
    assert.equal(ledger.length, 1);
    assert.equal(ledger[0].created_at, capturedIso, `${platform}: the ledger row is dated by the capture`);
    const fresh = getDb().prepare('SELECT last_captured_synced_at AS at FROM connection_freshness WHERE account_id = ? AND platform_key = ?').all(ACC, platform);
    assert.equal(fresh.length, 1, `${platform}: one freshness beat`);
    assert.equal(fresh[0].at, capturedIso, `${platform}: last captured is when the capture ran`);
  }
});

test('spotify: a reading saved two days later from a held run says it was read when the run was captured', async () => {
  // Plan E stamps readAt on each release_metric_points payload; a held save
  // passes the capture instant, so readAt is the capture, never the save.
  const capturedIso = new RealDate(FIXED_NOW).toISOString();
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  setNow(FIXED_NOW + 2 * DAY);
  try {
    const saved = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
    assert.equal(saved.ok, true, JSON.stringify(saved));
    const points = getDb().prepare("SELECT payload_json FROM release_metric_points WHERE platform_key LIKE 'spotify%'").all();
    assert.ok(points.length > 0, 'the run wrote readings');
    for (const row of points) {
      assert.equal(JSON.parse(row.payload_json).readAt, capturedIso, 'readAt is when the capture ran');
    }
  } finally { setNow(FIXED_NOW); }
});

test('Apple: a payload with no data-through date is dated by the capture instant, not the save', () => {
  resetHost();
  const run = new CaptureRun('apple', { accountId: ACC, runId: 'apple-asof' });
  for (const e of replayFixtures('apple')) run.handleResponse(toShaperEvent(e.envelope));
  run._state.capturedAt = null; run._state.capturedAtSource = null; // the shaper's fallback path
  const asOf = FIXED_NOW;
  setNow(FIXED_NOW + 2 * DAY);
  try {
    const p = run.buildPayload({ asOf });
    assert.equal(p.capturedAt, new RealDate(asOf).toISOString().slice(0, 10));
    assert.notEqual(p.capturedAt, new RealDate(FIXED_NOW + 2 * DAY).toISOString().slice(0, 10));
  } finally { setNow(FIXED_NOW); }
});

test('a crash between review and save leaves the held file and no rows', async () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  const raw = readHeldRaw();
  const before = normalisedRows(tableRows(getDb()));
  const real = syncImport.commitSyncImport;
  syncImport.commitSyncImport = () => { throw new Error('power cut'); };
  let r;
  try { r = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' }); } finally { syncImport.commitSyncImport = real; }
  assert.equal(r.ok, false);
  // R78: the import threw (not the file): plain words, never the exception's text.
  assert.equal(r.code, 'E_HELD_SAVE_FAILED');
  assert.equal(r.error, 'This run couldn\u2019t be saved right now. Nothing was saved. Try again.');
  assert.deepEqual(normalisedRows(tableRows(getDb())), before, 'no rows');
  assert.equal(readHeldRaw(), raw, 'the held file is untouched');
  // The file is removed only once the import has committed.
  let seenDuringCommit = null;
  syncImport.commitSyncImport = (...a) => { seenDuringCommit = fs.existsSync(fileOf(ACC, 'spotify')); return real(...a); };
  try { r = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' }); } finally { syncImport.commitSyncImport = real; }
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(seenDuringCommit, true, 'still on disk while the import commits');
  assert.equal(fs.existsSync(fileOf(ACC, 'spotify')), false);
});

test('a damaged held file is set aside and the app carries on', async () => {
  resetHost();
  freshDb('spotify');
  fs.mkdirSync(HELD_DIR, { recursive: true });
  fs.writeFileSync(fileOf(ACC, 'spotify'), '{ not json');
  fs.writeFileSync(fileOf(ACC, 'amazon'), encodeHeld({ v: 99, accountId: ACC, platform: 'amazon' }));
  assert.deepEqual(host.listHeld(), []);
  assert.deepEqual(heldFiles(), [`${ACC}--amazon.json.unreadable`, `${ACC}--spotify.json.unreadable`]);
  assert.equal(warns.filter((w) => /set aside/.test(w)).length, 2, 'reported once each');
  assert.deepEqual(host.listHeld(), []);
  assert.equal(warns.filter((w) => /set aside/.test(w)).length, 2, 'and only once');
  // The app carries on: a new window opens and holds as usual.
  const out = openWindow('spotify');
  assert.equal(out.ok, true, JSON.stringify(out));
  feed('spotify', { upTo: 1, dom: false });
  host.closeCapture();
  assert.equal(host.listHeld().length, 1);
  // A damaged file met by a save or a resume is set aside too, never thrown.
  fs.writeFileSync(fileOf(ACC, 'spotify'), 'garbage');
  const s = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
  assert.equal(s.code, 'E_HELD_MISMATCH');
  assert.equal(fs.existsSync(fileOf(ACC, 'spotify')), false);
  fs.writeFileSync(fileOf(ACC, 'spotify'), 'garbage');
  // R72: the person is told it was set aside; nothing opens.
  const g = openWindow('spotify', { resume: true });
  assert.equal(g.code, 'E_HELD_MISMATCH');
  assert.equal(g.error, 'This unsaved run could not be read, so it was set aside and nothing was saved or opened. You can start a new run.');
  assert.equal(host._currentForTests(), null);
});

test('opening a new run for the same artist and site asks about the held one first', () => {
  resetHost();
  freshDb('spotify');
  const runId = holdFullRun('spotify');
  const winsBefore = wins.length;
  const asked = openWindow('spotify');
  assert.equal(asked.ok, false);
  assert.equal(asked.code, 'E_HELD_EXISTS');
  assert.equal(asked.held.accountId, ACC);
  assert.equal(asked.held.platform, 'spotify');
  assert.equal(asked.held.canResume, true);
  assert.equal(wins.length, winsBefore, 'nothing opened');
  // Another site for the same artist opens as usual.
  assert.equal(openWindow('amazon').ok, true);
  host.closeCapture();
  // Resume: the window opens with the held run loaded.
  const heldCounts = decodeHeld(readHeldRaw()).run.counts;
  const resumed = openWindow('spotify', { resume: true });
  assert.equal(resumed.ok, true, JSON.stringify(resumed));
  assert.equal(resumed.runId, runId);
  assert.equal(host.getCaptureStatus().counts.responses, heldCounts.responses);
  assert.equal(host.getCaptureStatus().canSave, true);
  host.closeCapture();
  // A window open for the same artist and site with something captured counts as held.
  const out = openWindow('spotify', { resume: true });
  assert.equal(out.ok, true);
  assert.equal(openWindow('spotify').code, 'E_HELD_EXISTS');
  assert.equal(host._currentForTests().run.runId, runId, 'the open window was left alone');
  // resume with nothing held
  host.closeCapture();
  host.discardHeld({ accountId: ACC, platform: 'spotify' });
  assert.equal(openWindow('spotify', { resume: true }).code, 'E_HELD_NONE');
  assert.equal(openWindow('spotify').ok, true, 'nothing held: opens as today');
  host.closeCapture();
});

// ── Guards ──────────────────────────────────────────────────────────────────

test('a held file is only loaded for the artist and site it names', async () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  const raw = readHeldRaw();
  const OTHER = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
  fs.writeFileSync(fileOf(OTHER, 'spotify'), raw);   // another artist's name
  fs.writeFileSync(fileOf(ACC, 'amazon'), raw);      // another site's name
  const list = host.listHeld();
  assert.deepEqual(list.map((h) => `${h.accountId}/${h.platform}`), [`${ACC}/spotify`]);
  assert.ok(heldFiles().includes(`${OTHER}--spotify.json.unreadable`));
  assert.ok(heldFiles().includes(`${ACC}--amazon.json.unreadable`));
  fs.writeFileSync(fileOf(OTHER, 'spotify'), raw);
  const out = host.openCapture(OTHER, 'spotify', null, { resume: true });
  assert.equal(out.code, 'E_HELD_MISMATCH', 'never resumed into another artist (set aside, said so)');
  assert.equal(host._currentForTests(), null);
  fs.writeFileSync(fileOf(ACC, 'amazon'), raw);
  const s = await host.saveHeldRun({ accountId: ACC, platform: 'amazon' });
  assert.equal(s.code, 'E_HELD_MISMATCH', 'never saved as another site');
  // The run inside must name the same artist and site as the file's header.
  const h = decodeHeld(raw);
  h.run.accountId = OTHER;
  fs.writeFileSync(fileOf(ACC, 'spotify'), encodeHeld(h));
  assert.deepEqual(host.listHeld(), []);
});

test('one held run can never produce two saves', async () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  const before = rowCount('stream_imports');
  const [a, b] = await Promise.all([
    host.saveHeldRun({ accountId: ACC, platform: 'spotify' }),
    host.saveHeldRun({ accountId: ACC, platform: 'spotify' }),
  ]);
  const codes = [a, b].map((r) => (r.ok ? 'ok' : r.code)).sort();
  assert.deepEqual(codes, ['E_HELD_BUSY', 'ok']);
  assert.equal(rowCount('stream_imports'), before + 1);
  const again = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
  assert.equal(again.code, 'E_HELD_NONE');
  assert.equal(rowCount('stream_imports'), before + 1);

  // While a window has the run open: no save, no discard.
  setNow(NOW + 1000); // another run: its own startedAt (R69 keys a save by it)
  holdFullRun('spotify');
  assert.equal(openWindow('spotify', { resume: true }).ok, true);
  assert.equal((await host.saveHeldRun({ accountId: ACC, platform: 'spotify' })).code, 'E_HELD_BUSY');
  assert.equal(host.discardHeld({ accountId: ACC, platform: 'spotify' }).code, 'E_HELD_BUSY');
  host.closeCapture();
  // While a save is in flight: no resume, no discard.
  // A fresh database, so this save commits (the same rows again would be
  // already imported and never reach the lock). Hold the save open at the
  // release lock so the in-flight window is observable.
  freshDb('spotify');
  const base = rowCount('stream_imports');
  assert.ok(fs.existsSync(fileOf(ACC, 'spotify')), 'closing the resumed window held the run again');
  let release;
  const gate = new Promise((r) => { release = r; });
  const locks = require('../electron/shared/locks');
  const realWith = locks.withLock;
  locks.withLock = async (k, fn) => { await gate; return realWith(k, fn); };
  let done;
  try {
    const savePromise = host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
    await new Promise((r) => setImmediate(r));
    assert.equal(openWindow('spotify', { resume: true }).code, 'E_HELD_BUSY');
    assert.equal(openWindow('spotify').code, 'E_HELD_BUSY');
    assert.equal(host.discardHeld({ accountId: ACC, platform: 'spotify' }).code, 'E_HELD_BUSY');
    assert.equal((await host.saveHeldRun({ accountId: ACC, platform: 'spotify' })).code, 'E_HELD_BUSY');
    release();
    done = await savePromise;
  } finally { locks.withLock = realWith; }
  assert.equal(done.ok, true, JSON.stringify(done));
  assert.equal(done.alreadyImported, undefined, 'the in-flight save committed');
  assert.equal(rowCount('stream_imports'), base + 1);
  assert.equal(fs.existsSync(fileOf(ACC, 'spotify')), false);
});

test('a discard or save for one artist and site never touches another\'s file', async () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  holdFullRun('amazon');
  const OTHER = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const h = decodeHeld(readHeldRaw(ACC, 'spotify'));
  h.accountId = OTHER; h.run.accountId = OTHER; h.session.accountId = OTHER;
  fs.writeFileSync(fileOf(OTHER, 'spotify'), encodeHeld(resum(h)));
  const snap = () => Object.fromEntries(heldFiles().map((f) => [f, fs.readFileSync(path.join(HELD_DIR, f), 'utf8')]));
  const before = snap();
  assert.equal(host.discardHeld({ accountId: ACC, platform: 'spotify' }).ok, true);
  const after = snap();
  delete before[`${ACC}--spotify.json`];
  assert.deepEqual(after, before);
  assert.equal((await host.saveHeldRun({ accountId: ACC, platform: 'amazon' })).ok, true);
  assert.deepEqual(Object.keys(snap()), [`${OTHER}--spotify.json`]);
  assert.equal(snap()[`${OTHER}--spotify.json`], before[`${OTHER}--spotify.json`]);
  // Ids that cannot name one file are refused before any file is touched.
  for (const bad of [{ accountId: '../x', platform: 'spotify' }, { accountId: ACC, platform: 'myspace' }, { accountId: 'a--b', platform: 'spotify' }, {}]) {
    assert.equal(host.discardHeld(bad).ok, false, JSON.stringify(bad));
    assert.equal((await host.saveHeldRun(bad)).ok, false, JSON.stringify(bad));
  }
  assert.deepEqual(Object.keys(snap()), [`${OTHER}--spotify.json`]);
});

test('a wrong-artist pause removes the held file and writes none while it stands', () => {
  resetHost();
  freshDb('spotify');
  openWindow('spotify');
  feed('spotify', { upTo: 3, dom: false });
  host._flushHeldForTests();
  assert.ok(fs.existsSync(fileOf(ACC, 'spotify')));
  const c = host._currentForTests();
  c.targetRefNames = ['Somebody Else Entirely'];
  // The recorded spotify run names its artist at response 24.
  setNow(NOW + 5000);
  feed('spotify', { from: 3, upTo: 30, dom: false });
  assert.equal(c.pauseReason, 'mismatch');
  assert.equal(fs.existsSync(fileOf(ACC, 'spotify')), false, 'removed on the wrong-artist pause');
  feed('spotify', { from: 30, dom: false });
  setNow(NOW + 5000);
  host._flushHeldForTests();
  host.closeCapture();
  assert.equal(fs.existsSync(fileOf(ACC, 'spotify')), false, 'nothing held while the pause stands');
});

test('the shared-login pause: a run that has captured nothing behind the pause holds nothing', () => {
  resetHost();
  freshDb('spotify');
  env.scope = 'shared';
  openWindow('spotify');
  assert.equal(host.getCaptureStatus().pauseReason, 'confirm');
  feed('spotify', { dom: false }); // the observer drops every answer while paused
  host.closeCapture();
  assert.deepEqual(heldFiles(), []);
});

test('a held save goes through the same import checks as the window', async () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  const raw = readHeldRaw();
  // The reader's read-only refusal.
  env.reader = true;
  let r = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
  env.reader = false;
  assert.equal(r.code, 'E_READER_READ_ONLY');
  assert.equal(readHeldRaw(), raw);
  // The removed-release guard.
  const sync = require('../electron/sync-import');
  const realTomb = sync.tombstonedImportRefusal;
  sync.tombstonedImportRefusal = () => 'This artist was removed.';
  try { r = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' }); } finally { sync.tombstonedImportRefusal = realTomb; }
  assert.equal(r.code, 'E_IMPORT_TOMBSTONED');
  assert.equal(readHeldRaw(), raw);
  // The wrong-artist check: a held run whose page showed another artist is refused.
  getDb().prepare('UPDATE accounts SET name = ? WHERE id = ?').run('Somebody Else Entirely', ACC);
  r = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
  assert.equal(r.code, 'E_HELD_MISMATCH');
  assert.equal(readHeldRaw(), raw);
});

// ── R59: the team lease ─────────────────────────────────────────────────────

function makeTime() {
  let wall = FIXED_NOW; let mono = 1000; let seq = 0;
  const queue = new Map();
  const add = (fn, ms, interval) => { seq += 1; queue.set(seq, { id: seq, at: mono + Math.max(0, ms), fn, interval: interval ? Math.max(1, ms) : 0 }); return seq; };
  return {
    timers: { setTimeout: (fn, ms) => add(fn, ms, false), clearTimeout: (id) => { queue.delete(id); }, setInterval: (fn, ms) => add(fn, ms, true), clearInterval: (id) => { queue.delete(id); } },
    clock: { now: () => wall, monotonic: () => mono },
    get wall() { return wall; },
  };
}
function makeTransport(time) {
  const t = { calls: [], acquireAnswer: null };
  t.acquire = async (a) => { t.calls.push({ name: 'acquire', a }); if (t.acquireAnswer) return t.acquireAnswer(a); return { lease_id: 'L1', fence: 7, server_now: new RealDate(time.wall).toISOString(), hard_expires_at: new RealDate(time.wall + 45 * 60000).toISOString(), head_seq: 3 }; };
  t.heartbeat = async () => ({ lease_id: 'L1', fence: 7, server_now: new RealDate(time.wall).toISOString() });
  t.release = async (a) => { t.calls.push({ name: 'release', a }); return { ok: true }; };
  t.status = async () => [];
  return t;
}
function teamOn({ publish = null, catchUp = undefined } = {}) {
  const { createCaptureLeaseManager } = require('../electron/team/capture-lease');
  teamCapture._resetForTests();
  const time = makeTime();
  const transport = makeTransport(time);
  const lease = createCaptureLeaseManager({
    transport, getContext: async () => ({ signedIn: true, orgId: 'org-1', installId: 'install-A' }),
    clock: time.clock, timers: time.timers, powerSaveBlocker: { start: () => 1, stop() {} },
  });
  const published = [];
  teamCapture.configureTeamCapture({
    enabled: true, lease, getDb: () => getDb(), publishRetryMs: 0,
    servicePublisher: { publishNow: async (partition) => { published.push(partition); return publish ? publish(partition) : { ok: true, seq: 4 }; } },
    ...(catchUp !== undefined ? { catchUp } : {}),
  });
  return { transport, published, lease };
}
function teamOff() { teamCapture._resetForTests(); }

test('R59: on a team Mac a held save takes the lease with no window, publishes, and releases it', async () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  const team = teamOn();
  try {
    // A reader that may capture streaming saves under the lease, like CAPTURE.IMPORT.
    env.reader = true;
    const before = rowCount('stream_imports');
    const r = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.shared, true);
    assert.equal(rowCount('stream_imports'), before + 1);
    assert.deepEqual(team.transport.calls.map((c) => c.name), ['acquire', 'release']);
    assert.equal(team.transport.calls[0].a.service, 'spotify');
    assert.equal(team.published.length, 1);
    assert.equal(team.lease.current(), null, 'released');
    assert.equal(fs.existsSync(fileOf(ACC, 'spotify')), false);
    assert.equal(wins.filter((w) => !w.destroyed).length, 0, 'no window was opened');
  } finally { env.reader = false; teamOff(); }
});

test('R59: a teammate holding the lease refuses the held save; nothing written, the file stays', async () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  const raw = readHeldRaw();
  const team = teamOn();
  try {
    team.transport.acquireAnswer = () => ({ ok: false, code: 'E_LEASE_HELD', holder: { user: 'Zoe', artist: 'Delia', since: null } });
    const before = rowCount('stream_imports');
    const r = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
    assert.equal(r.ok, false);
    assert.equal(r.code, 'E_LEASE_HELD');
    assert.equal(rowCount('stream_imports'), before);
    assert.equal(readHeldRaw(), raw);
  } finally { teamOff(); }
});

test('R59: a plain reader (no team lock) is refused E_READER_READ_ONLY', async () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  env.reader = true;
  try {
    const r = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
    assert.equal(r.code, 'E_READER_READ_ONLY');
    assert.ok(fs.existsSync(fileOf(ACC, 'spotify')));
  } finally { env.reader = false; }
});

// ── The renderer bridge ─────────────────────────────────────────────────────

test('the CAPTURE contract and the preload carry the three held channels and open({ resume })', () => {
  const { CHANNELS } = require('../electron/ipc-contract');
  assert.equal(CHANNELS.CAPTURE.HELD_LIST, 'capture:held:list');
  assert.equal(CHANNELS.CAPTURE.HELD_SAVE, 'capture:held:save');
  assert.equal(CHANNELS.CAPTURE.HELD_DISCARD, 'capture:held:discard');
  const preload = fs.readFileSync(path.join(__dirname, '..', 'electron', 'preload.js'), 'utf8');
  assert.match(preload, /HELD_LIST:\s*'capture:held:list'/);
  assert.match(preload, /heldList:\s*\(\)\s*=>\s*ipcRenderer\.invoke\(C\.CAPTURE\.HELD_LIST\)/);
  assert.match(preload, /heldSave:\s*\(accountId, platform\)\s*=>\s*ipcRenderer\.invoke\(C\.CAPTURE\.HELD_SAVE, \{ accountId, platform \}\)/);
  assert.match(preload, /heldDiscard:\s*\(accountId, platform\)\s*=>\s*ipcRenderer\.invoke\(C\.CAPTURE\.HELD_DISCARD, \{ accountId, platform \}\)/);
  assert.match(preload, /open:\s*\(accountId, platform, themeVars, opts\)\s*=>\s*ipcRenderer\.invoke\(C\.CAPTURE\.OPEN, accountId, platform, themeVars \|\| null, opts && opts\.resume === true \? \{ resume: true \} : null\)/);
});

// ── Fix round 1 (R60-R65) ───────────────────────────────────────────────────

// R60: the verifier's crash case. A window save commits, the app dies before
// the held file is removed, and the last changes had come within the 2000 ms
// throttle. The held file must be exactly the saved run, so a later held save
// is the same capture and changes no row.
for (const platform of ['amazon', 'spotify']) {
  test(`R60 ${platform}: a crash after a window save commits leaves nothing a later held save can import twice`, async () => {
    resetHost();
    freshDb(platform);
    const o = openWindow(platform);
    const fx = replayFixtures(platform);
    let k = 0;
    for (; k < fx.length; k++) { feed(platform, { from: k, upTo: k + 1, dom: false }); if (host.getCaptureStatus().canSave) break; }
    setNow(NOW + 2500); host._flushHeldForTests();
    setNow(NOW + 100);
    feed(platform, { from: k + 1, dom: true }); // within the throttle: not yet on disk
    const real = held.removeHeld;
    held.removeHeld = () => false; // the app dies before the file goes
    let r1;
    try { r1 = await host.importCurrentRun(o.runId); } finally { held.removeHeld = real; }
    assert.equal(r1.ok, true, JSON.stringify(r1));
    host.closeCapture();
    assert.ok(fs.existsSync(fileOf(ACC, platform)), 'the file outlived the save');
    const afterWindow = normalisedRows(tableRows(getDb()), { withLedger: true });
    setNow(NOW + 2 * DAY);
    const r2 = await host.saveHeldRun({ accountId: ACC, platform });
    assert.equal(r2.ok, true, JSON.stringify(r2));
    assert.equal(r2.alreadyImported, true, 'the same capture');
    assert.deepEqual(normalisedRows(tableRows(getDb()), { withLedger: true }), afterWindow, 'no row changed');
    assert.equal(fs.existsSync(fileOf(ACC, platform)), false);
  });
}

test('R60: when the hold before a window save cannot be written, the file is removed before the commit', async () => {
  resetHost();
  freshDb('spotify');
  const o = openWindow('spotify');
  feed('spotify', { upTo: 3, dom: false });
  host._flushHeldForTests();
  assert.ok(fs.existsSync(fileOf(ACC, 'spotify')));
  feed('spotify', { from: 3, dom: true });
  const realSave = held.saveHeld;
  held.saveHeld = () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
  let seenAtCommit = null;
  const realCommit = syncImport.commitSyncImport;
  syncImport.commitSyncImport = (...a) => { seenAtCommit = fs.existsSync(fileOf(ACC, 'spotify')); return realCommit(...a); };
  let r;
  try { r = await host.importCurrentRun(o.runId); } finally { held.saveHeld = realSave; syncImport.commitSyncImport = realCommit; }
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(seenAtCommit, false, 'an older hold never sits beside a commit');
  host.closeCapture();
});

// R62: the day comes from startedAt in the present zone; the header's
// localDay is information only.
test('R62: a header localDay rewritten to today does not make yesterday\'s run resumable', () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  setNow(FIXED_NOW + DAY);
  const h = decodeHeld(readHeldRaw());
  h.localDay = held.localDayOf(FIXED_NOW + DAY);
  fs.writeFileSync(fileOf(ACC, 'spotify'), encodeHeld(h));
  const [row] = host.listHeld();
  assert.equal(row.canResume, false);
  assert.equal(row.localDay, held.localDayOf(FIXED_NOW));
  assert.equal(openWindow('spotify', { resume: true }).code, 'E_HELD_OTHER_DAY');
  assert.ok(fs.existsSync(fileOf(ACC, 'spotify')), 'not set aside: it can still be saved or discarded');
});

test('R62: a time-zone change between hold and resume never loses the run', async () => {
  const origTz = process.env.TZ;
  const restore = () => { if (origTz === undefined) delete process.env.TZ; else process.env.TZ = origTz; };
  try {
    process.env.TZ = 'UTC';
    resetHost();
    freshDb('spotify');
    const runId = holdFullRun('spotify');
    assert.equal(decodeHeld(readHeldRaw()).localDay, '2026-08-17');
    // Twelve hours east: the same instant is the next calendar day there.
    process.env.TZ = 'Pacific/Kiritimati';
    assert.equal(held.localDayOf(FIXED_NOW), '2026-08-18');
    const [row] = host.listHeld();
    assert.equal(row.localDay, '2026-08-18', 'the day from startedAt in the present zone');
    assert.equal(row.canResume, true);
    const r = openWindow('spotify', { resume: true });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.runId, runId);
    assert.equal(host.getCaptureStatus().dayClosed, false);
    host.closeCapture();
    // Back west across the date line while the clock moves on a day: no
    // longer resumable, still listed, and it saves.
    process.env.TZ = 'Pacific/Pago_Pago';
    setNow(FIXED_NOW + DAY);
    const [later] = host.listHeld();
    assert.equal(later.canResume, false);
    assert.equal(heldFiles().length, 1, 'nothing set aside');
    const saved = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
    assert.equal(saved.ok, true, JSON.stringify(saved));
  } finally { restore(); setNow(FIXED_NOW); }
});

// R63: a state that is not the shape this build's shaper makes is set aside.
test('R63: a held state of the wrong shape, an oversize file, a folder or a FIFO is set aside', async () => {
  const cases = {
    'every state key set to 7': (h) => { for (const k of Object.keys(h.run.state)) h.run.state[k] = 7; },
    'every state key set to null': (h) => { for (const k of Object.keys(h.run.state)) h.run.state[k] = null; },
    'a state key this build does not make': (h) => { h.run.state.somethingNew = 1; },
    'a state key missing': (h) => { delete h.run.state.homeMetrics; },
    'the left-out raw body put back': (h) => { h.run.state.aevInfoData = { raw: 1 }; },
    'a fragment that is an answer, not a flag': (h) => { const [k] = [...h.session.fragments.keys()]; h.session.fragments.set(k, { body: 'x' }); },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    resetHost();
    freshDb('spotify');
    holdFullRun('spotify');
    const h = decodeHeld(readHeldRaw());
    mutate(h);
    fs.writeFileSync(fileOf(ACC, 'spotify'), encodeHeld(resum(h)));
    assert.deepEqual(host.listHeld(), [], name);
    assert.deepEqual(heldFiles(), [`${ACC}--spotify.json.unreadable`], name);
    assert.equal(warns.filter((w) => /set aside \(not the shape/.test(w)).length, 1, `${name}: reported once`);
    assert.equal(openWindow('spotify', { resume: true }).code, 'E_HELD_NONE', name);
  }
  // Larger than the cap: set aside without being read.
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  const raw = readHeldRaw();
  assert.ok(Buffer.byteLength(raw) < held.HELD_MAX_BYTES);
  fs.writeFileSync(fileOf(ACC, 'spotify'), raw.replace('"state":{', `"state":{"pad":"${'A'.repeat(50 * 1024 * 1024)}",`));
  const realRead = fs.readFileSync;
  let readBig = false;
  fs.readFileSync = function (f, ...rest) { if (String(f) === fileOf(ACC, 'spotify')) readBig = true; return realRead.call(this, f, ...rest); };
  let s;
  try { s = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' }); } finally { fs.readFileSync = realRead; }
  assert.equal(s.code, 'E_HELD_MISMATCH');
  assert.equal(readBig, false, 'never read');
  assert.deepEqual(heldFiles(), [`${ACC}--spotify.json.unreadable`]);
  assert.ok(warns.some((w) => w.includes(`larger than ${held.HELD_MAX_BYTES} bytes`)));
  // A folder, and a FIFO, where the file should be: set aside, nothing blocks.
  for (const make of [(f) => fs.mkdirSync(f), (f) => require('child_process').execFileSync('mkfifo', [f])]) {
    resetHost();
    fs.mkdirSync(HELD_DIR, { recursive: true });
    make(fileOf(ACC, 'spotify'));
    assert.deepEqual(host.listHeld(), []);
    assert.deepEqual(heldFiles(), [`${ACC}--spotify.json.unreadable`]);
    assert.ok(warns.some((w) => /not a regular file/.test(w)));
  }
  // The writer never writes a file the reader would refuse.
  assert.throws(() => held.writeHeld({ v: 1, accountId: ACC, platform: 'spotify', pad: 'A'.repeat(held.HELD_MAX_BYTES) }, { dir: HELD_DIR }), /E_HELD_TOO_LARGE/);
});

// R64: a passing read error never moves or deletes a file; a failed write backs off.
test('R64: a file that cannot be read right now stays where it is', () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  const f = fileOf(ACC, 'spotify');
  const raw = readHeldRaw();
  fs.chmodSync(f, 0o000);
  try {
    // R71: listed from the file name, nothing it can do but be discarded.
    const row = { accountId: ACC, platform: 'spotify', localDay: null, updatedAt: null, save: null, canSave: false, canResume: false, problem: 'unavailable', reason: HELD_UNAVAILABLE, busy: false, maybeSaved: false, open: false };
    assert.deepEqual(host.listHeld(), [row]);
    assert.deepEqual(host.listHeld(), [row]);
    assert.equal(openWindow('spotify', { resume: true }).code, 'E_HELD_BUSY');
    assert.deepEqual(heldFiles(), [`${ACC}--spotify.json`], 'not moved');
    assert.equal(warns.filter((w) => /cannot be read right now/.test(w)).length, 1, 'reported once');
  } finally { fs.chmodSync(f, 0o600); }
  assert.equal(readHeldRaw(), raw);
  assert.equal(host.listHeld().length, 1, 'readable again: held as before');
  // A damaged file whose move fails is left where it is, never deleted.
  fs.writeFileSync(f, 'garbage');
  fs.chmodSync(HELD_DIR, 0o500);
  try {
    // R78: the move failed, so it is not called set aside: it is listed as
    // a file that cannot be read right now, and an open or a save says so.
    const row = { accountId: ACC, platform: 'spotify', localDay: null, updatedAt: null, save: null, canSave: false, canResume: false, problem: 'unavailable', reason: HELD_UNAVAILABLE, busy: false, maybeSaved: false, open: false };
    assert.deepEqual(host.listHeld(), [row]);
    assert.deepEqual(host.listHeld(), [row]);
    const o = openWindow('spotify', { resume: true });
    assert.equal(o.code, 'E_HELD_BUSY');
    assert.equal(o.error, HELD_UNAVAILABLE);
    assert.equal(openWindow('spotify').code, 'E_HELD_BUSY');
    assert.equal(host._currentForTests(), null);
    assert.equal(fs.readFileSync(f, 'utf8'), 'garbage', 'still there');
    assert.equal(warns.filter((w) => /could not be set aside/.test(w)).length, 1, 'reported once');
  } finally { fs.chmodSync(HELD_DIR, 0o700); }
});

test('R64: a hold that keeps failing is tried at most once every 2000 ms', () => {
  resetHost();
  freshDb('spotify');
  openWindow('spotify');
  const realSave = held.saveHeld;
  let tries = 0;
  held.saveHeld = () => { tries += 1; throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
  try {
    feed('spotify', { upTo: 10, dom: false });
    assert.equal(tries, 1, 'one try, then the throttle');
    setNow(NOW + 2000);
    host._flushHeldForTests();
    assert.equal(tries, 2);
    assert.equal(warns.filter((w) => /could not be held/.test(w)).length, 2);
  } finally { held.saveHeld = realSave; }
  host.closeCapture();
});

// R65: the pauses mean the same for a resumed run.
test('R65: a resume runs the wrong-artist check first and opens nothing on a mismatch', () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  const raw = readHeldRaw();
  getDb().prepare('UPDATE accounts SET name = ? WHERE id = ?').run('Somebody Else Entirely', ACC);
  const before = wins.length;
  const r = openWindow('spotify', { resume: true });
  assert.equal(r.code, 'E_HELD_MISMATCH');
  assert.match(r.error, /not resumed/);
  assert.equal(wins.length, before, 'nothing opened');
  assert.equal(host._currentForTests(), null);
  assert.equal(readHeldRaw(), raw, 'the file stays');
});

test('R65: a run resumed into the shared-login pause cannot be saved from the window and is not held while paused', async () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  const raw = readHeldRaw();
  env.scope = 'shared';
  const o = openWindow('spotify', { resume: true });
  assert.equal(o.ok, true, JSON.stringify(o));
  const st = host.getCaptureStatus();
  assert.equal(st.paused, true);
  assert.equal(st.pauseReason, 'confirm');
  const before = rowCount('stream_imports');
  const r = await host.importCurrentRun(o.runId);
  assert.notEqual(r.ok, true);
  assert.match(r.error, /^Paused\. Select .+ artist switcher, then resume\. Nothing was saved\.$/);
  assert.equal(rowCount('stream_imports'), before, 'no import');
  setNow(NOW + 5000);
  host._flushHeldForTests();
  host.closeCapture();
  assert.equal(readHeldRaw(), raw, 'nothing written while the pause stood; the held run is kept');
  env.scope = null;
  const s = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
  assert.equal(s.ok, true, JSON.stringify(s));
});

// ── Fix round 2 (R69-R74) ───────────────────────────────────────────────────

const ledgerCount = () => rowCount('stream_imports');
const rowsNow = () => normalisedRows(tableRows(getDb()), { withLedger: true });
const localAt = (y, mo, d, h, mi) => new RealDate(y, mo, d, h, mi, 0).getTime();

/** Feed answers one by one until the run can be saved; the index reached. */
function feedToCanSave(platform) {
  const fx = replayFixtures(platform);
  let k = 0;
  for (; k < fx.length; k++) { feed(platform, { from: k, upTo: k + 1, dom: false }); if (host.getCaptureStatus().canSave) break; }
  return k;
}

/**
 * After a window save the held file outlived: the run is saved by the
 * database's account. A held save changes no row, adds no ledger row, takes
 * no lease; the list no longer shows the run; the file goes.
 */
async function assertAlreadySaved(platform, label, { listFirst = false } = {}) {
  assert.ok(fs.existsSync(fileOf(ACC, platform)), `${label}: the file outlived the window save`);
  const rows = rowsNow();
  const ledger = ledgerCount();
  setNow(NOW + 2 * DAY);
  if (listFirst) {
    assert.deepEqual(host.listHeld(), [], `${label}: the list does not show a saved run`);
    assert.equal(fs.existsSync(fileOf(ACC, platform)), false, `${label}: its file is removed`);
    assert.equal((await host.saveHeldRun({ accountId: ACC, platform })).code, 'E_HELD_NONE', label);
  } else {
    // No team lease on this Mac (R75): R69 answers before any lease is asked for.
    const leaseRun = require('../electron/team/service-lease-run');
    const realRun = leaseRun.runUnderServiceLease;
    let leaseCalls = 0;
    leaseRun.runUnderServiceLease = (...a) => { leaseCalls += 1; return realRun(...a); };
    let r;
    try { r = await host.saveHeldRun({ accountId: ACC, platform }); } finally { leaseRun.runUnderServiceLease = realRun; }
    assert.deepEqual(r, { ok: true, alreadyImported: true, imported: 0, updated: 0, skipped: 0, errors: [] }, label);
    assert.equal(leaseCalls, 0, `${label}: no lease, no publish`);
    assert.equal(fs.existsSync(fileOf(ACC, platform)), false, `${label}: its file is removed`);
    assert.deepEqual(host.listHeld(), [], `${label}: not listed`);
  }
  assert.deepEqual(rowsNow(), rows, `${label}: no row changed`);
  assert.equal(ledgerCount(), ledger, `${label}: no ledger row added`);
}

for (const platform of ['amazon', 'pandora', 'spotify']) {
  // (a) the window save lands just after local midnight; the removal fails.
  test(`R69 ${platform} (a): a window save just after midnight, then a crash, is never saved twice`, async () => {
    resetHost();
    setNow(localAt(2026, 7, 17, 23, 50));
    freshDb(platform);
    const o = openWindow(platform);
    feed(platform);
    setNow(localAt(2026, 7, 18, 0, 5));
    const real = held.removeHeld;
    held.removeHeld = () => false; // the app dies before the file goes
    let r1;
    try { r1 = await host.importCurrentRun(o.runId); } finally { held.removeHeld = real; }
    assert.equal(r1.ok, true, JSON.stringify(r1));
    host.closeCapture();
    await assertAlreadySaved(platform, `${platform} (a)`, { listFirst: true });
  });

  // (b) the held folder is read-only during the window save: neither the
  // pre-commit write nor the removal can be made, so an older hold stays.
  test(`R69 ${platform} (b): a read-only held folder during the window save leaves nothing to save twice`, async () => {
    resetHost();
    freshDb(platform);
    const o = openWindow(platform);
    const k = feedToCanSave(platform);
    setNow(NOW + 2500); host._flushHeldForTests(); setNow(NOW + 100);
    feed(platform, { from: k + 1, dom: true });
    fs.chmodSync(HELD_DIR, 0o500);
    let r1;
    try { r1 = await host.importCurrentRun(o.runId); } finally { fs.chmodSync(HELD_DIR, 0o700); }
    assert.equal(r1.ok, true, JSON.stringify(r1));
    host.closeCapture();
    await assertAlreadySaved(platform, `${platform} (b)`);
  });

  // (c) answers arrive while the save waits for the release lock, then a crash.
  test(`R69/R74 ${platform} (c): answers during the save are not held mid-save; a crash after it saves nothing twice`, async () => {
    resetHost();
    freshDb(platform);
    const o = openWindow(platform);
    const k = feedToCanSave(platform);
    const { withLock, LOCK_RELEASES } = require('../electron/shared/locks');
    let release;
    const gate = new Promise((r) => { release = r; });
    const blocker = withLock(LOCK_RELEASES(ACC), () => gate);
    const real = held.removeHeld;
    held.removeHeld = () => false;
    let r1;
    try {
      const p = host.importCurrentRun(o.runId);
      await new Promise((r) => setImmediate(r));
      const raw0 = readHeldRaw(ACC, platform);
      setNow(NOW + 2500);
      feed(platform, { from: k + 1, dom: true });
      setNow(NOW + 2500);
      host._flushHeldForTests();
      assert.equal(readHeldRaw(ACC, platform), raw0, 'R74: no held write while the save is in progress');
      release(); await blocker;
      r1 = await p;
    } finally { held.removeHeld = real; }
    assert.equal(r1.ok, true, JSON.stringify(r1));
    host.closeCapture();
    await assertAlreadySaved(platform, `${platform} (c)`);
  });
}

test('R69: a saved run met at the open gate: a plain open goes ahead, a resume answers E_HELD_NONE', async () => {
  for (const resume of [false, true]) {
    resetHost();
    freshDb('spotify');
    const o = openWindow('spotify');
    feed('spotify');
    const real = held.removeHeld;
    held.removeHeld = () => false;
    try { assert.equal((await host.importCurrentRun(o.runId)).ok, true); } finally { held.removeHeld = real; }
    host.closeCapture();
    assert.ok(fs.existsSync(fileOf(ACC, 'spotify')));
    const ledger = ledgerCount();
    const r = openWindow('spotify', resume ? { resume: true } : undefined);
    if (resume) {
      assert.equal(r.code, 'E_HELD_NONE');
      assert.equal(host._currentForTests(), null, 'nothing opened');
    } else {
      assert.equal(r.ok, true, JSON.stringify(r));
      assert.notEqual(r.runId, o.runId, 'a fresh run, as with no held file');
      host.closeCapture();
    }
    assert.equal(fs.existsSync(fileOf(ACC, 'spotify')), false, 'the saved run\'s file is removed');
    assert.equal(ledgerCount(), ledger);
  }
});

test('R69: the partial case: an import with errors is not a save; the file stays and the run can be saved again', async () => {
  resetHost();
  freshDb('spotify');
  const o = openWindow('spotify');
  feed('spotify');
  const real = syncImport.commitSyncImport;
  // An import that commits with errors: its ledger row carries file_hash NULL.
  syncImport.commitSyncImport = (...a) => {
    const out = real(...a);
    getDb().prepare('UPDATE stream_imports SET file_hash = NULL').run();
    return { ...out, errors: ['one row could not be written'] };
  };
  let r1;
  try { r1 = await host.importCurrentRun(o.runId); } finally { syncImport.commitSyncImport = real; }
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.errors, ['one row could not be written']);
  const { isRunSaved } = require('../electron/v2/read-models/run-quality-read-model');
  const h = decodeHeld(readHeldRaw());
  assert.equal(h.runId, o.runId, 'the window save kept the held file: the run as it was saved');
  assert.equal(isRunSaved(ACC, 'spotify', h.startedAt), false, 'a NULL-hash row is not a save');
  host.closeCapture();
  assert.equal(decodeHeld(readHeldRaw()).runId, o.runId, 'closing does not remove it');
  const [row] = host.listHeld();
  assert.equal(row.canSave, true, 'listed and saveable');
  const ledger = ledgerCount();
  const s = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
  assert.equal(s.ok, true, JSON.stringify(s));
  assert.equal(s.alreadyImported, undefined, 'saved again, like an identical retry on 1.8.3');
  assert.equal(ledgerCount(), ledger + 1);
  assert.equal(isRunSaved(ACC, 'spotify', h.startedAt), true);
  assert.equal(fs.existsSync(fileOf(ACC, 'spotify')), false);
});

test('R70: a held file with times out of range is listed, refused to save and resume, and can be discarded; bad times are set aside', async () => {
  const HELD_BAD_TIME = 'This run’s times are out of range for this Mac’s clock, so it cannot be saved or resumed. Check the date and time, or discard it.';
  const setTimes = (h, { started, updated }) => {
    if (started !== undefined) { h.startedAt = started; h.run.startedAt = started; }
    if (updated !== undefined) { h.updatedAt = updated; h.run.updatedAt = updated; }
  };
  const outOfRange = {
    '1970 both': { started: '1970-01-02T00:00:00.000Z', updated: '1970-01-02T00:00:00.000Z' },
    '2099 both': { started: '2099-06-01T12:00:00.000Z', updated: '2099-06-01T12:00:00.000Z' },
    'updatedAt 1970 with a good startedAt': { updated: '1970-01-02T00:00:00.000Z' },
  };
  for (const [name, times] of Object.entries(outOfRange)) {
    resetHost();
    freshDb('spotify');
    holdFullRun('spotify');
    const h = decodeHeld(readHeldRaw());
    setTimes(h, times);
    fs.writeFileSync(fileOf(ACC, 'spotify'), encodeHeld(resum(h)));
    const raw = readHeldRaw();
    const rows = rowsNow();
    const [row] = host.listHeld();
    assert.equal(row.canSave, false, name);
    assert.equal(row.canResume, false, name);
    assert.equal(row.problem, 'bad-time', name);
    assert.equal(row.reason, HELD_BAD_TIME, name);
    const s = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
    assert.equal(s.code, 'E_HELD_BAD_TIME', name);
    assert.equal(s.error, HELD_BAD_TIME, name);
    const o = openWindow('spotify', { resume: true });
    assert.equal(o.code, 'E_HELD_BAD_TIME', name);
    assert.equal(host._currentForTests(), null, `${name}: nothing opened`);
    assert.equal(openWindow('spotify').code, 'E_HELD_EXISTS', `${name}: a plain open asks first`);
    assert.equal(readHeldRaw(), raw, `${name}: not set aside`);
    assert.deepEqual(rowsNow(), rows, `${name}: no row`);
    assert.equal(host.discardHeld({ accountId: ACC, platform: 'spotify' }).removed, true, `${name}: discard works`);
  }
  const damaged = {
    'updatedAt = 7': (h) => { h.updatedAt = 7; h.run.updatedAt = 7; },
    'startedAt "hello"': (h) => { h.startedAt = 'hello'; h.run.startedAt = 'hello'; },
    'a header that disagrees with the run': (h) => { h.updatedAt = new RealDate(Date.parse(h.updatedAt) + 1000).toISOString(); },
  };
  for (const [name, mutate] of Object.entries(damaged)) {
    resetHost();
    freshDb('spotify');
    holdFullRun('spotify');
    const h = decodeHeld(readHeldRaw());
    mutate(h);
    fs.writeFileSync(fileOf(ACC, 'spotify'), encodeHeld(resum(h)));
    const rows = rowsNow();
    assert.deepEqual(host.listHeld(), [], name);
    assert.deepEqual(heldFiles(), [`${ACC}--spotify.json.unreadable`], `${name}: set aside`);
    assert.equal((await host.saveHeldRun({ accountId: ACC, platform: 'spotify' })).code, 'E_HELD_NONE', name);
    assert.deepEqual(rowsNow(), rows, `${name}: no row`);
  }
});

test('R70: commitSyncImport treats a capture instant later than now + 5 minutes as no instant', async () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  const real = syncImport.commitSyncImport;
  syncImport.commitSyncImport = (acc, tok) => real(acc, tok, { capturedAt: RealDate.parse('2099-06-01T12:00:00.000Z') });
  let s;
  try { s = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' }); } finally { syncImport.commitSyncImport = real; }
  assert.equal(s.ok, true, JSON.stringify(s));
  const nowIso = new RealDate(NOW).toISOString();
  for (const row of getDb().prepare('SELECT scraped_at FROM daily_snapshots').all()) assert.equal(row.scraped_at, nowIso);
  assert.equal(getDb().prepare('SELECT created_at FROM stream_imports').get().created_at, nowIso);
});

test('R71: a held file that cannot be read right now refuses the open, plain or resume, and is never written over', async () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  const f = fileOf(ACC, 'spotify');
  const raw = fs.readFileSync(f);
  const before = wins.length;
  fs.chmodSync(f, 0o000);
  try {
    for (const opts of [undefined, { resume: true }]) {
      const r = openWindow('spotify', opts);
      assert.equal(r.code, 'E_HELD_BUSY', JSON.stringify(opts));
      assert.equal(r.error, HELD_UNAVAILABLE);
      assert.equal(host._currentForTests(), null, 'nothing opened');
    }
    const s = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
    assert.equal(s.code, 'E_HELD_BUSY');
    assert.equal(s.error, HELD_UNAVAILABLE);
    assert.equal(wins.length, before);
  } finally { fs.chmodSync(f, 0o600); }
  assert.ok(fs.readFileSync(f).equals(raw), 'byte-identical');
  // Discard removes it even while it cannot be read.
  fs.chmodSync(f, 0o000);
  try { assert.equal(host.discardHeld({ accountId: ACC, platform: 'spotify' }).removed, true); } finally { try { fs.chmodSync(f, 0o600); } catch (_) { /* gone */ } }
  assert.deepEqual(heldFiles(), []);
});

test('R71 (N4): a throw at the resume gate never opens a fresh window; the file stays byte-identical', () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  const f = fileOf(ACC, 'spotify');
  const raw = fs.readFileSync(f);
  const before = wins.length;
  const real = CaptureRun.fromHeld;
  let n = 0;
  // readHeld loads the file once (R72); the gate's own load is the one that throws.
  CaptureRun.fromHeld = function (...a) { n += 1; if (n === 2) throw new Error('boom'); return real.apply(this, a); };
  let r;
  try { r = openWindow('spotify', { resume: true }); } finally { CaptureRun.fromHeld = real; }
  assert.equal(n, 2, 'the gate\'s load threw');
  assert.equal(r.ok, false);
  assert.equal(r.code, 'E_HELD_BUSY');
  assert.doesNotMatch(String(r.error), /boom/);
  assert.equal(host._currentForTests(), null, 'nothing opened');
  assert.equal(wins.length, before);
  assert.ok(fs.readFileSync(f).equals(raw), 'byte-identical');
  assert.deepEqual(heldFiles(), [`${ACC}--spotify.json`]);
});

test('R71/R73: a run\'s first held write never replaces another run\'s file; its status says in-the-way', () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  const other = readHeldRaw();
  host.discardHeld({ accountId: ACC, platform: 'spotify' });
  openWindow('spotify');
  assert.equal(host.getCaptureStatus().heldProblem, null);
  fs.writeFileSync(fileOf(ACC, 'spotify'), other, { mode: 0o600 }); // another run's file appears
  feed('spotify', { upTo: 3, dom: false });
  assert.equal(host.getCaptureStatus().heldProblem, 'in-the-way');
  setNow(NOW + 5000); host._flushHeldForTests();
  host.closeCapture();
  assert.equal(readHeldRaw(), other, 'the other run\'s file is untouched');
  assert.ok(warns.some((w) => /another held file is in the way/.test(w)));
  // A resumed run writes over the file it was resumed from.
  const o = openWindow('spotify', { resume: true });
  assert.equal(o.ok, true, JSON.stringify(o));
  setNow(NOW + 5000);
  feed('spotify', { from: 0, upTo: 1, dom: false });
  host._flushHeldForTests();
  assert.equal(host.getCaptureStatus().heldProblem, null);
  host.closeCapture();
});

test('R73: a hold that is too large or cannot be written says so on the run\'s status', () => {
  for (const [code, problem] of [['E_HELD_TOO_LARGE', 'too-large'], ['ENOSPC', 'write-failed']]) {
    resetHost();
    freshDb('spotify');
    openWindow('spotify');
    const realSave = held.saveHeld;
    held.saveHeld = () => { throw Object.assign(new Error(code), { code }); };
    try { feed('spotify', { upTo: 2, dom: false }); } finally { held.saveHeld = realSave; }
    const st = host.getCaptureStatus();
    assert.equal(st.heldProblem, problem, code);
    setNow(NOW + 5000);
    feed('spotify', { from: 2, upTo: 12, dom: false });
    setNow(NOW + 5000);
    host._flushHeldForTests();
    assert.equal(host.getCaptureStatus().heldProblem, null, `${code}: cleared once held`);
    host.closeCapture();
  }
  assert.equal(held.HELD_MAX_BYTES, 32 * 1024 * 1024);
});

test('R72: a held state that throws when restored or when its payload is built is set aside on every site, with the set-aside words', async () => {
  const SET_ASIDE = 'This unsaved run could not be read, so it was set aside and nothing was saved or opened. You can start a new run.';
  const throwers = {
    restore: () => { const real = CaptureRun.fromHeld; CaptureRun.fromHeld = () => { throw new TypeError('number 7 is not iterable'); }; return () => { CaptureRun.fromHeld = real; }; },
    build: () => { const real = CaptureRun.prototype.buildPayload; CaptureRun.prototype.buildPayload = function () { throw new TypeError('number 7 is not iterable'); }; return () => { CaptureRun.prototype.buildPayload = real; }; },
  };
  for (const platform of PLATFORMS) {
    for (const [what, arm] of Object.entries(throwers)) {
      for (const via of ['list', 'save', 'resume']) {
        const label = `${platform} ${what} ${via}`;
        resetHost();
        freshDb(platform);
        holdFullRun(platform);
        const rows = rowsNow();
        const disarm = arm();
        let out;
        try {
          if (via === 'list') out = host.listHeld();
          else if (via === 'save') out = await host.saveHeldRun({ accountId: ACC, platform });
          else out = openWindow(platform, { resume: true });
        } finally { disarm(); }
        if (via === 'list') assert.deepEqual(out, [], label);
        else {
          assert.equal(out.code, 'E_HELD_MISMATCH', `${label}: ${JSON.stringify(out)}`);
          assert.equal(out.error, SET_ASIDE, label);
        }
        assert.equal(host._currentForTests(), null, `${label}: nothing opened`);
        assert.deepEqual(heldFiles(), [`${ACC}--${platform}.json.unreadable`], `${label}: set aside`);
        assert.ok(warns.some((w) => /set aside/.test(w)), `${label}: the log says why`);
        assert.deepEqual(rowsNow(), rows, `${label}: no row`);
      }
    }
  }
});

// R77: the verifier's two edit variants (p6.test.js), on every site and at
// every door: a file that is not byte-for-byte what the app wrote is set aside.
const VARIANTS = {
  junk: (v) => { if (v instanceof Map) return new Map([['x', 7], [7, null]]); if (Array.isArray(v)) return [7, null, 'x']; if (v && typeof v === 'object' && !(v instanceof Set) && Object.prototype.toString.call(v) !== '[object Date]') return { junk: 7 }; return v; },
  deep: (v) => { if (v instanceof Map) return new Map([...v.entries()].map(([k, x]) => [k, (x && typeof x === 'object') ? { ...x, ...Object.fromEntries(Object.keys(x).map((kk) => [kk, 7])) } : 7])); if (Array.isArray(v)) return v.map((x) => (x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).map((kk) => [kk, { $bad: 1 }])) : 'zz')); if (v && typeof v === 'object' && !(v instanceof Set) && Object.prototype.toString.call(v) !== '[object Date]') return Object.fromEntries(Object.keys(v).map((kk) => [kk, [7]])); return v; },
};
test('R77: the verifier\'s "deep" and "junk" edits on every site are set aside at list, resume and held save; no row, no exception text', async () => {
  const SET_ASIDE = 'This unsaved run could not be read, so it was set aside and nothing was saved or opened. You can start a new run.';
  for (const platform of PLATFORMS) {
    for (const [variant, edit] of Object.entries(VARIANTS)) {
      for (const via of ['list', 'resume', 'save']) {
        const label = `${platform} ${variant} ${via}`;
        resetHost();
        freshDb(platform);
        holdFullRun(platform);
        const h = decodeHeld(readHeldRaw(ACC, platform));
        for (const k of Object.keys(h.run.state)) h.run.state[k] = edit(h.run.state[k]);
        const text = encodeHeld(h);
        fs.writeFileSync(fileOf(ACC, platform), text);
        const rows = rowsNow();
        if (via === 'list') assert.deepEqual(host.listHeld(), [], label);
        else {
          const out = via === 'resume' ? openWindow(platform, { resume: true }) : await host.saveHeldRun({ accountId: ACC, platform });
          assert.equal(out.code, 'E_HELD_MISMATCH', `${label}: ${JSON.stringify(out).slice(0, 200)}`);
          assert.equal(out.error, SET_ASIDE, label);
          assert.equal(host._currentForTests(), null, `${label}: nothing opened`);
        }
        assert.deepEqual(heldFiles(), [`${ACC}--${platform}.json.unreadable`], `${label}: set aside`);
        assert.equal(fs.readFileSync(fileOf(ACC, platform) + '.unreadable', 'utf8'), text, `${label}: its bytes are kept`);
        assert.ok(warns.some((w) => /checksum does not match/.test(w)), `${label}: the log says why`);
        assert.deepEqual(rowsNow(), rows, `${label}: no row`);
      }
    }
  }
});

test('R77: a v1 file, a file with no sum and a file whose sum was edited are set aside', () => {
  const cases = {
    'v: 1': (h) => { h.v = 1; resum(h); },
    'no sum': (h) => { delete h.sum; },
    'a sum that is not its own': (h) => { h.sum = '0'.repeat(64); },
    'a header time edited, sum left': (h) => { h.updatedAt = new RealDate(Date.parse(h.updatedAt) - 1000).toISOString(); h.run.updatedAt = h.updatedAt; },
  };
  for (const [name, mutate] of Object.entries(cases)) {
    resetHost();
    freshDb('spotify');
    holdFullRun('spotify');
    const h = decodeHeld(readHeldRaw());
    mutate(h);
    fs.writeFileSync(fileOf(ACC, 'spotify'), encodeHeld(h));
    assert.deepEqual(host.listHeld(), [], name);
    assert.deepEqual(heldFiles(), [`${ACC}--spotify.json.unreadable`], name);
  }
  assert.equal(held.HELD_VERSION, 2);
});

// R77: a build that changes the nested shape of a site's held state must bump
// HELD_VERSION. Each site's state after its complete recorded run is reduced to
// a kind signature (key names and kinds to full depth; Map and Set members by
// kind) and compared with the committed one.
//
// R86: the signature never shows a recorded key, and a recording with other
// ids never trips it. The rule (isDataKey): a key is a property name, shown
// by name, only when the code for that site names it literally (siteWords:
// the identifiers and string literals of the site's shaper and every capture
// module it requires, the payload contract among them; comments left out).
// Every other key is data, digits or not (a Spotify id such as
// KDCoyLHxCQmHRQxBcpkVIS, an ASIN, an Apple id, a day, a track name): such
// keys are shown once as `[data]`, with the kinds of their values merged, the
// way Map members are. Every value under a data key is still reduced to its
// full-depth signature, so a field the code names, added, removed or retyped
// inside any one value, adds a signature to that set and trips the pin.
// What it can still hide: which ids or days are present (the data), and a
// field no code names (a key built at run time, or a field of the site's own
// answer kept as it came) beside other such fields of the same kind in one
// object: it falls into the same `[data]` bucket.
const CAPTURE_CODE = /electron[\\/](capture|internal-tier)[\\/]/;
function siteCodeFiles(platform) {
  const seen = new Set();
  const todo = [path.join(__dirname, '..', 'electron', 'capture', 'shapers', `${platform}.js`)];
  while (todo.length) {
    const f = todo.pop();
    if (seen.has(f)) continue;
    seen.add(f);
    for (const m of fs.readFileSync(f, 'utf8').matchAll(/require\(\s*['"](\.{1,2}\/[^'"]+)['"]\s*\)/g)) {
      let t = path.resolve(path.dirname(f), m[1]);
      if (!t.endsWith('.js')) t += '.js';
      if (CAPTURE_CODE.test(t) && fs.existsSync(t)) todo.push(t);
    }
  }
  return [...seen].sort();
}
/** The identifiers and string literals of `src`, comments left out, added to `words`. */
function wordsOf(src, words = new Set()) {
  const code = src.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:'"\\])\/\/.*$/gm, '$1');
  for (const m of code.matchAll(/(['"`])((?:\\.|(?!\1)[^\\\n])*)\1/g)) words.add(m[2]);
  for (const m of code.matchAll(/[A-Za-z_$][A-Za-z0-9_$]*/g)) words.add(m[0]);
  return words;
}
const SITE_WORDS = Object.fromEntries(PLATFORMS.map((p) => [p, siteCodeFiles(p).reduce((w, f) => wordsOf(fs.readFileSync(f, 'utf8'), w), new Set())]));
/** The site's words, as if its shaper also had `extraSrc` (a shaper that names a new key). */
const siteWords = (platform, extraSrc = '') => (extraSrc ? wordsOf(extraSrc, new Set(SITE_WORDS[platform])) : SITE_WORDS[platform]);
const isDataKey = (k, words) => !words.has(k);
function kindSig(v, words) {
  if (v === null) return 'null';
  if (v === undefined) return 'undefined';
  if (Array.isArray(v)) return `array<${[...new Set(v.map((x) => kindSig(x, words)))].sort().join('|')}>`;
  if (v instanceof Map) {
    const ks = [...new Set([...v.keys()].map((x) => kindSig(x, words)))].sort().join('|');
    const vs = [...new Set([...v.values()].map((x) => kindSig(x, words)))].sort().join('|');
    return `map<${ks}=>${vs}>`;
  }
  if (v instanceof Set) return `set<${[...new Set([...v].map((x) => kindSig(x, words)))].sort().join('|')}>`;
  if (Object.prototype.toString.call(v) === '[object Date]') return 'date';
  if (typeof v === 'object') {
    const keys = Object.keys(v).sort();
    const parts = keys.filter((k) => !isDataKey(k, words)).map((k) => `${k}:${kindSig(v[k], words)}`);
    const data = keys.filter((k) => isDataKey(k, words));
    if (data.length) parts.push(`[data]:${[...new Set(data.map((k) => kindSig(v[k], words)))].sort().join('|')}`);
    return `{${parts.join(',')}}`;
  }
  return typeof v;
}
const HELD_SIG_FILE = path.join(__dirname, 'fixtures', 'r19-held-state-signatures.json');
const SIG_BUMP = 'a shaper\'s held state changed shape: bump HELD_VERSION in held-run.js and update this signature';
const recordedState = (platform) => decodeHeld(encodeHeld(replayRun(platform, { fixtures: replayFixtures(platform), domResults: domOf(platform) }).run.toHeld())).run.state;
function assertHeldSig(platform, state, want, words = siteWords(platform)) {
  assert.equal(kindSig(state, words), want.sites[platform], `${platform}: ${SIG_BUMP}`);
}
// Every plain object in a held state, with its depth and path (Maps, Sets and arrays walked).
function plainObjects(v, depth = 0, out = [], at = '') {
  if (!v || typeof v !== 'object' || Object.prototype.toString.call(v) === '[object Date]') return out;
  if (Array.isArray(v)) { for (const x of v) plainObjects(x, depth + 1, out, `${at}[]`); return out; }
  if (v instanceof Map) { for (const x of v.values()) plainObjects(x, depth + 1, out, `${at}<>`); return out; }
  if (v instanceof Set) { for (const x of v) plainObjects(x, depth + 1, out, `${at}{}`); return out; }
  out.push({ obj: v, depth, at });
  for (const k of Object.keys(v)) plainObjects(v[k], depth + 1, out, `${at}.${k}`);
  return out;
}
/** Every data key of a site's held state. */
function dataKeys(platform, state) {
  const words = siteWords(platform);
  const keys = new Set();
  for (const { obj } of plainObjects(state)) for (const k of Object.keys(obj)) if (isDataKey(k, words)) keys.add(k);
  return keys;
}
/** The plain object at a path of named keys (null when absent). */
const objAt = (state, ...names) => names.reduce((o, k) => (o && typeof o === 'object' ? o[k] : null), state);

test('R77: each site\'s held state has the committed shape (else bump HELD_VERSION)', () => {
  // To refresh after a deliberate change: R19_HELD_SIG_WRITE=1 (and bump HELD_VERSION).
  if (process.env.R19_HELD_SIG_WRITE === '1') {
    const sites = Object.fromEntries(PLATFORMS.map((p) => [p, kindSig(recordedState(p), siteWords(p))]));
    fs.writeFileSync(HELD_SIG_FILE, `${JSON.stringify({ heldVersion: held.HELD_VERSION, sites }, null, 2)}\n`);
  }
  const want = JSON.parse(fs.readFileSync(HELD_SIG_FILE, 'utf8'));
  assert.equal(want.heldVersion, held.HELD_VERSION, SIG_BUMP);
  for (const platform of PLATFORMS) assertHeldSig(platform, recordedState(platform), want);
});

test('R86 (2): no key of an id-keyed object, nor any other recorded key, appears in the committed signature', () => {
  const text = fs.readFileSync(HELD_SIG_FILE, 'utf8');
  // The names each site's signature shows.
  const namesOf = (sig) => new Set([...sig.matchAll(/[{,]([^{},:<>|\][]+):/g)].map((m) => m[1]).filter((k) => k !== '[data]'));
  const sites = JSON.parse(text).sites;
  assert.doesNotMatch(text, /\d{4}-\d{2}-\d{2}/, 'no date');
  assert.doesNotMatch(text, /\bB0[A-Z0-9]{8}\b/, 'no ASIN');
  assert.doesNotMatch(text, /\d{6,}/, 'no Apple id');
  assert.ok(!text.includes('1DCoy2HxC0mH80xBcpkVI9') && !text.includes('KDCoyLHxCQmHRQxBcpkVIS'), 'no Spotify id');
  const seen = {};
  for (const platform of PLATFORMS) {
    seen[platform] = dataKeys(platform, recordedState(platform));
    const names = namesOf(sites[platform]);
    assert.ok(names.size > 5, `${platform}: the signature shows names`);
    for (const k of seen[platform]) assert.ok(!names.has(k), `${platform}: the data key ${JSON.stringify(k)} is not a name in the signature`);
    // Every name the signature shows is one the site's code names.
    for (const k of names) assert.ok(SITE_WORDS[platform].has(k), `${platform}: ${k} is named by its code`);
  }
  // Not vacuous: the recordings' own ids, days and names are data keys.
  assert.ok([...seen.amazon].some((k) => /B0[A-Z0-9]{8}/.test(k)), 'amazon ASINs are data');
  assert.ok([...seen.apple].some((k) => /^\d{9,}$/.test(k)), 'apple ids are data');
  assert.ok([...seen.pandora].some((k) => /^\d{4}-\d{2}-\d{2}$/.test(k)), 'pandora days are data');
  assert.ok(seen.spotify.has('1DCoy2HxC0mH80xBcpkVI9'), 'the recorded Spotify id is data');
  assert.ok(seen.spotify.has('isVerifiedV2'), 'a field of the site\'s answer no code names is data');
  // A recorded id or day (digits in it, or a 22-character Spotify id) appears
  // nowhere in the file; a field name of a site's answer may still be a name
  // another site's code writes.
  let ids = 0;
  for (const [platform, keys] of Object.entries(seen)) {
    for (const k of keys) {
      if (!((k.length >= 6 && /\d/.test(k)) || /^[0-9A-Za-z]{22}$/.test(k))) continue;
      ids += 1;
      assert.ok(!text.includes(k), `${platform}: ${k} appears nowhere in the signature`);
    }
  }
  assert.ok(ids > 100, `recorded ids checked (${ids})`);
});

test('R86 (1): re-keying every id-keyed object with made-up ids of the same form gives the same signature', () => {
  const want = JSON.parse(fs.readFileSync(HELD_SIG_FILE, 'utf8'));
  // Other ids of the same form: each digit, capital and small letter of a
  // data key is rotated within its class (a bijection, so no two keys meet),
  // wherever the key sits; ids with digits keep digits, ids without get none.
  const rotator = (n) => (k) => k.replace(/[0-9]/g, (c) => String((Number(c) + n) % 10))
    .replace(/[A-Z]/g, (c) => String.fromCharCode(65 + ((c.charCodeAt(0) - 65 + n * 3) % 26)))
    .replace(/[a-z]/g, (c) => String.fromCharCode(97 + ((c.charCodeAt(0) - 97 + n * 5) % 26)));
  // The verifier's re-recording: every digit of a data key becomes a capital
  // (0 -> Q, 4 -> T, ...), so ids with digits become ids without:
  // 1DCoy2HxC0mH80xBcpkVI9 -> KDCoyLHxCQmHRQxBcpkVIS.
  const DIGIT_LETTER = 'QKLMTNOPRS';
  const noDigits = (k) => k.replace(/[0-9]/g, (c) => DIGIT_LETTER[Number(c)]);
  assert.equal(noDigits('1DCoy2HxC0mH80xBcpkVI9'), 'KDCoyLHxCQmHRQxBcpkVIS');
  const rekey = (v, words, rotate) => {
    if (!v || typeof v !== 'object' || Object.prototype.toString.call(v) === '[object Date]') return v;
    if (Array.isArray(v)) return v.map((x) => rekey(x, words, rotate));
    if (v instanceof Map) return new Map([...v].map(([k, x]) => [k, rekey(x, words, rotate)]));
    if (v instanceof Set) return new Set([...v].map((x) => rekey(x, words, rotate)));
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [isDataKey(k, words) ? rotate(k) : k, rekey(x, words, rotate)]));
  };
  // The objects the verifier named are id-keyed (all their keys are data).
  const spotify = recordedState('spotify');
  const idKeyed = (platform, state, name) => {
    const o = objAt(state, name);
    assert.ok(o && typeof o === 'object' && Object.keys(o).length, `${platform}: ${name} holds entries`);
    for (const k of Object.keys(o)) assert.ok(isDataKey(k, siteWords(platform)), `${platform}: ${name}.${k} is data`);
    return o;
  };
  for (const name of ['songStats', 'songPlaylists', 'songGeo', 'songInfo', 'trackIsrc']) idKeyed('spotify', spotify, name);
  assert.ok(Object.keys(objAt(spotify, 'songStats')).includes('1DCoy2HxC0mH80xBcpkVI9'), 'songStats is keyed by the recorded Spotify id');
  idKeyed('amazon', recordedState('amazon'), 'trackNames');
  {
    const other = rekey(spotify, siteWords('spotify'), noDigits);
    for (const name of ['songStats', 'songPlaylists', 'songGeo', 'songInfo', 'trackIsrc']) {
      assert.ok(Object.keys(other[name]).includes('KDCoyLHxCQmHRQxBcpkVIS'), `the verifier's id on spotify ${name}`);
    }
    assertHeldSig('spotify', other, want);
  }
  let renamed = 0; let digitless = 0;
  for (const [how, rotate] of [['rotated by 1', rotator(1)], ['rotated by 4', rotator(4)], ['digits to capitals', noDigits]]) {
    for (const platform of PLATFORMS) {
      const words = siteWords(platform);
      const state = recordedState(platform);
      for (const { obj } of plainObjects(state)) {
        const keys = Object.keys(obj).filter((x) => isDataKey(x, words));
        // No two keys of one object meet after the renaming.
        assert.equal(new Set(Object.keys(obj).map((x) => (keys.includes(x) ? rotate(x) : x))).size, Object.keys(obj).length, `${platform} ${how}`);
        for (const k of keys) {
          renamed += 1;
          if (!/\d/.test(k)) digitless += 1;
          if (how !== 'digits to capitals') assert.notEqual(rotate(k), k, `${platform}: ${k} is renamed`);
        }
      }
      assertHeldSig(platform, rekey(state, words, rotate), want);
    }
  }
  assert.ok(renamed > 1000, `the recordings' ids, days and names were renamed (${renamed})`);
  assert.ok(digitless > 100, `ids with no digit among them (${digitless})`);
});

test('R86 (3) and (4): a field the shaper names, added inside a value of an id-keyed object or anywhere else, trips the pin', () => {
  const want = JSON.parse(fs.readFileSync(HELD_SIG_FILE, 'utf8'));
  const valueObj = (x) => x && typeof x === 'object' && !Array.isArray(x) && !(x instanceof Map) && !(x instanceof Set) && Object.prototype.toString.call(x) !== '[object Date]';
  let inValues = 0; let named = 0;
  for (const platform of PLATFORMS) {
    for (const key of ['heldShapeProbe', 'isVerifiedV3']) {
      // The shaper now writes `key` by name (a shaper change): its words have it.
      const words = siteWords(platform, `state.x.${key} = true;`);
      assert.ok(!SITE_WORDS[platform].has(key), `${key} is new to ${platform}'s code`);
      // The recorded state itself, read with those words, is unchanged.
      assertHeldSig(platform, recordedState(platform), want, words);
      // (3) inside one value of an id-keyed object.
      {
        const state = recordedState(platform);
        const dict = plainObjects(state).find(({ obj }) => Object.keys(obj).some((k) => isDataKey(k, words) && valueObj(obj[k])));
        if (dict) {
          const k = Object.keys(dict.obj).find((x) => isDataKey(x, words) && valueObj(dict.obj[x]));
          dict.obj[k] = { ...dict.obj[k], [key]: true };
          assert.throws(() => assertHeldSig(platform, state, want, words), new RegExp(`${platform}: a shaper's held state changed shape: bump HELD_VERSION`), `${platform}: ${key} inside ${dict.at}.<id>`);
          inValues += 1;
        }
      }
      // (4) in a nested object of named keys, and at the top of the state.
      for (const where of ['nested', 'top']) {
        const state = recordedState(platform);
        const target = where === 'top' ? state
          : (plainObjects(state).find(({ obj, depth }) => depth >= 2 && Object.keys(obj).length && !Object.keys(obj).some((k) => isDataKey(k, words))) || {}).obj;
        assert.ok(target, `${platform}: a nested object of named keys`);
        target[key] = true;
        assert.throws(() => assertHeldSig(platform, state, want, words), new RegExp(`${platform}: a shaper's held state changed shape: bump HELD_VERSION`), `${platform}: ${key} ${where}`);
        named += 1;
      }
    }
  }
  assert.ok(inValues >= 2 * 4, `a value under an id key was probed on most sites (${inValues})`);
  assert.equal(named, PLATFORMS.length * 4);
});

test('R74: Spotify\'s candidate lists are held without their url (only `parsed` is read: spotify.js:1031, :1049-1056)', () => {
  const run = new CaptureRun('spotify', { accountId: ACC, runId: 'r-url' });
  run._state.streamSourceCandidates = [{ url: 'https://generic.example/stream-sources?id=1', parsed: [{ source: 'a', streams: 1 }] }];
  run._state.nextDataCandidates = [{ url: 'https://generic.example/_next/data/x.json?q=2', parsed: { segments: null } }];
  const h = run.toHeld();
  assert.deepEqual(h.run.state.streamSourceCandidates, [{ parsed: [{ source: 'a', streams: 1 }] }]);
  assert.deepEqual(h.run.state.nextDataCandidates, [{ parsed: { segments: null } }]);
  assert.equal(run._state.streamSourceCandidates[0].url, 'https://generic.example/stream-sources?id=1', 'the live run keeps its own');
  assert.doesNotMatch(encodeHeld(h), /generic\.example/);
  const back = CaptureRun.fromHeld(decodeHeld(encodeHeld(h)));
  assert.deepEqual(frozenPayload(back).streamSources, frozenPayload(run).streamSources, 'the payload reads the same');
});

test('R74: changes during a save that fails are held once, after it ends', async () => {
  resetHost();
  freshDb('spotify');
  const o = openWindow('spotify');
  const k = feedToCanSave('spotify');
  setNow(NOW + 2500); host._flushHeldForTests();
  const writes = [];
  const realSave = held.saveHeld;
  held.saveHeld = (...a) => { writes.push(a[0].toHeld().run.counts.responses); return realSave(...a); };
  const realCommit = syncImport.commitSyncImport;
  syncImport.commitSyncImport = () => {
    setNow(NOW + 2500);
    feed('spotify', { from: k + 1, dom: false }); // answers arrive mid-save
    throw new Error('power cut');
  };
  let r;
  try { r = await host.importCurrentRun(o.runId); } finally { syncImport.commitSyncImport = realCommit; held.saveHeld = realSave; }
  assert.notEqual(r.ok, true);
  const all = host._currentForTests().run.toHeld().run.counts.responses;
  assert.equal(writes.length, 2, 'the pre-commit write, then one after the save');
  assert.ok(writes[0] < all);
  assert.equal(writes[1], all, 'the write after the save holds what came during it');
  assert.equal(decodeHeld(readHeldRaw()).run.counts.responses, all);
  host.closeCapture();
});

// ── Fix round 3 (R75-R79) ───────────────────────────────────────────────────

const SAVE_FAILED = 'This run couldn’t be saved right now. Nothing was saved. Try again.';
const MAYBE_SAVED = 'This run looks saved already. Choose Save to check with the team, or discard it.';
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

/**
 * A team on this Mac with a stand-in team server: a publish that is answered
 * ok records the partition as the server's head; the catch-up force-applies
 * that head (rows the server never received are deleted), as
 * partition-rollback.js:3-10 describes.
 */
function teamWithServer(platform = 'spotify') {
  const rollback = require('../electron/team/partition-rollback');
  // A pitch portal's lease (and partition) is 'pitches' (team-capture).
  const service = teamCapture.leaseServiceFor(platform) || platform;
  const take = () => rollback.snapshotServicePartition(getDb(), { accountId: ACC, service });
  const server = { head: take(), answer: () => ({ ok: true, seq: 4 }), during: null, catchUps: 0 };
  const team = teamOn({
    publish: async () => {
      if (server.during) await server.during();
      const a = server.answer();
      if (a && a.ok) server.head = take();
      return a;
    },
    catchUp: async () => { server.catchUps += 1; rollback.restoreServicePartition(getDb(), server.head); },
  });
  return { ...team, server, take };
}

async function openTeamWindow(platform) {
  const o = await host.openCapture(ACC, platform, null, null);
  assert.equal(o.ok, true, JSON.stringify(o));
  return o;
}

async function closeTeamWindow() { host.closeCapture(); await tick(30); }

/** A later held save under a lease whose catch-up removed the unshared row: imports once and publishes. */
async function assertSavesOnceUnderLease(team, label, platform = 'spotify') {
  const ledger = ledgerCount();
  const published = team.published.length;
  team.server.answer = () => ({ ok: true, seq: 9 });
  team.server.during = null;
  const s = await host.saveHeldRun({ accountId: ACC, platform });
  assert.equal(s.ok, true, `${label}: ${JSON.stringify(s)}`);
  assert.equal(s.alreadyImported, undefined, `${label}: imported, not already saved`);
  assert.equal(s.shared, true, label);
  assert.ok(team.server.catchUps > 0, `${label}: the lease caught up first`);
  assert.equal(team.published.length, published + 1, `${label}: published once`);
  assert.equal(getDb().prepare('SELECT COUNT(*) AS n FROM stream_imports WHERE file_hash IS NOT NULL').get().n, 1, `${label}: one clean ledger row`);
  assert.ok(ledgerCount() <= ledger + 1, label);
  assert.equal(fs.existsSync(fileOf(ACC, platform)), false, `${label}: the file goes once the team has it`);
}

test('R75 (path 1): a list made while a held save is publishing shows the run busy and never removes it', async () => {
  resetHost();
  freshDb('spotify');
  holdFullRun('spotify');
  const raw = readHeldRaw();
  const team = teamWithServer();
  try {
    let listed = null; let rowsDuring = null; let during = {};
    team.server.answer = () => ({ ok: false, code: 'E_NET', error: 'offline' });
    team.server.during = async () => {
      rowsDuring = ledgerCount();
      listed = host.listHeld();
      during = {
        open: openWindow('spotify'), resume: openWindow('spotify', { resume: true }),
        save: await host.saveHeldRun({ accountId: ACC, platform: 'spotify' }),
        discard: host.discardHeld({ accountId: ACC, platform: 'spotify' }),
      };
    };
    const r = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
    assert.equal(r.ok, false);
    assert.equal(rowsDuring, 1, 'the clean local row existed during the publish');
    assert.equal(listed.length, 1);
    assert.equal(listed[0].busy, true);
    assert.equal(listed[0].canSave, false);
    assert.equal(listed[0].canResume, false);
    for (const [k, v] of Object.entries(during)) assert.equal(v.code, 'E_HELD_BUSY', `${k} during the save`);
    assert.equal(ledgerCount(), 0, 'the unshared write was undone');
    assert.equal(readHeldRaw(), raw, 'the file is there, byte-identical');
    await assertSavesOnceUnderLease(team, 'path 1');
  } finally { teamOff(); }
});

test('R75 (path 2): an open during a window\'s team save is busy and never ends the saving window; a second Save keeps it busy', async () => {
  resetHost();
  freshDb('spotify');
  const team = teamWithServer();
  try {
    const o = await openTeamWindow('spotify');
    feed('spotify');
    const c = host._currentForTests();
    let during = {};
    let second = null;
    team.server.answer = () => ({ ok: false, code: 'E_NET', error: 'offline' });
    team.server.during = async () => {
      second = await host.importCurrentRun(o.runId); // a second Save click during the publish
      during = {
        open: await host.openCapture(ACC, 'spotify', null, null),
        resume: await host.openCapture(ACC, 'spotify', null, { resume: true }),
        save: await host.saveHeldRun({ accountId: ACC, platform: 'spotify' }),
        discard: host.discardHeld({ accountId: ACC, platform: 'spotify' }),
      };
      during.list = host.listHeld();
    };
    const r1 = await host.importCurrentRun(o.runId);
    assert.notEqual(r1.ok, true, JSON.stringify(r1));
    assert.ok(second && second.error, 'the second Save was refused while the first ran');
    for (const k of ['open', 'resume', 'save', 'discard']) assert.equal(during[k].code, 'E_HELD_BUSY', `${k} during the window save`);
    assert.equal(during.list.length, 1);
    assert.equal(during.list[0].busy, true);
    assert.equal(host._currentForTests(), c, 'the saving window was not ended');
    assert.equal(ledgerCount(), 0, 'the unshared write was undone');
    await closeTeamWindow();
    assert.equal(decodeHeld(readHeldRaw()).runId, o.runId, 'the run is held');
    await assertSavesOnceUnderLease(team, 'path 2');
  } finally { teamOff(); }
});

test('R75 (team-undo-failed): a clean row the team never got makes the run maybe saved, never removed; the save under the lease imports it once', async () => {
  resetHost();
  freshDb('spotify');
  const team = teamWithServer();
  const rb = require('../electron/team/partition-rollback');
  const realRestore = rb.restoreServicePartition;
  try {
    const o = await openTeamWindow('spotify');
    feed('spotify');
    team.server.answer = () => ({ ok: false, code: 'E_NET', error: 'offline' });
    rb.restoreServicePartition = () => { throw new Error('disk'); };
    let r1;
    try { r1 = await host.importCurrentRun(o.runId); } finally { rb.restoreServicePartition = realRestore; }
    assert.equal(r1.code, 'E_SERVICE_ROLLBACK', JSON.stringify(r1));
    assert.equal(ledgerCount(), 1, 'the unshared row stayed on this Mac');
    await closeTeamWindow();
    const raw = readHeldRaw();
    const [row] = host.listHeld();
    assert.equal(row.maybeSaved, true);
    assert.equal(row.canResume, false);
    assert.equal(row.canSave, true);
    assert.equal(row.reason, MAYBE_SAVED);
    const res = openWindow('spotify', { resume: true });
    assert.equal(res.code, 'E_HELD_MAYBE_SAVED');
    assert.equal(res.error, MAYBE_SAVED);
    const plain = await host.openCapture(ACC, 'spotify', null, null);
    assert.equal(plain.code, 'E_HELD_EXISTS');
    assert.equal(plain.held.maybeSaved, true);
    assert.equal(readHeldRaw(), raw, 'the list and the gate never remove it');
    await assertSavesOnceUnderLease(team, 'team-undo-failed');
  } finally { rb.restoreServicePartition = realRestore; teamOff(); }
});

test('R75 (still saved): a crash after a team save that reached the team: the held save answers alreadyImported and writes nothing', async () => {
  resetHost();
  freshDb('spotify');
  const team = teamWithServer();
  try {
    const o = await openTeamWindow('spotify');
    feed('spotify');
    const real = held.removeHeld;
    held.removeHeld = () => false; // the app dies before the file goes
    let r1;
    try { r1 = await host.importCurrentRun(o.runId); } finally { held.removeHeld = real; }
    assert.equal(r1.ok, true, JSON.stringify(r1));
    assert.equal(r1.shared, true);
    await closeTeamWindow();
    assert.ok(fs.existsSync(fileOf(ACC, 'spotify')));
    assert.equal(host.listHeld()[0].maybeSaved, true);
    assert.ok(fs.existsSync(fileOf(ACC, 'spotify')), 'the list does not remove it');
    const rows = rowsNow();
    const catchUps = team.server.catchUps;
    const s = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
    assert.equal(s.ok, true, JSON.stringify(s));
    assert.equal(team.server.catchUps, catchUps + 1, 'decided inside the lease, after the catch-up');
    assert.equal(s.alreadyImported, true);
    assert.equal(s.imported, 0);
    assert.deepEqual(rowsNow(), rows, 'no row written');
    assert.equal(fs.existsSync(fileOf(ACC, 'spotify')), false, 'the file goes');
    assert.deepEqual(host.listHeld(), []);
  } finally { teamOff(); }
});

test('R75: a maybe-saved run the team never got, not complete: refused E_HELD_NOT_COMPLETE inside the lease, then resumable', async () => {
  resetHost();
  freshDb('spotify');
  const team = teamWithServer();
  try {
    teamOff();
    openWindow('spotify');
    feed('spotify', { upTo: 2, dom: false });
    host.closeCapture();
    // A clean ledger row naming this run that the team never received.
    const h = decodeHeld(readHeldRaw());
    getDb().prepare('INSERT INTO stream_imports (id, account_id, service, file_hash, row_count, error_count, payload_json, created_at) VALUES (?,?,?,?,?,?,?,?)')
      .run('unshared-1', ACC, 'spotify', 'h-unshared', 1, 0, JSON.stringify({ quality: { v: 1, outcome: 'complete', startedAt: h.startedAt, savedAt: h.startedAt, parts: [{ role: 'x', state: 'got', required: true }], warnings: [] } }), h.startedAt);
    const t2 = teamWithServer();
    t2.server.head = team.server.head; // the server never had that row
    const [row] = host.listHeld();
    assert.equal(row.maybeSaved, true, JSON.stringify(row));
    assert.equal(row.canSave, true, 'Save checks with the team even when not complete');
    const s = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
    assert.equal(s.code, 'E_HELD_NOT_COMPLETE', JSON.stringify(s));
    assert.ok(t2.server.catchUps > 0);
    assert.equal(ledgerCount(), 0, 'the catch-up removed the unshared row');
    assert.ok(fs.existsSync(fileOf(ACC, 'spotify')), 'kept');
    const [after] = host.listHeld();
    assert.equal(after.maybeSaved, false);
    assert.equal(after.canResume, true, 'an ordinary held run again');
  } finally { teamOff(); }
});

test('R76: a clock stepped back never leaves a run dated before its start (clockback2-resume, clockback-midrun)', async () => {
  for (const platform of ['spotify', 'amazon']) {
    for (const how of ['clockback2-resume', 'clockback-midrun']) {
      const label = `${platform} ${how}`;
      resetHost();
      freshDb(platform);
      openWindow(platform);
      feed(platform, { upTo: 3, dom: false });
      if (how === 'clockback2-resume') {
        host.closeCapture();
        setNow(NOW - 2 * 60000);
        const o2 = openWindow(platform, { resume: true });
        assert.equal(o2.ok, true, `${label}: ${JSON.stringify(o2)}`);
      } else {
        setNow(NOW - 2 * 60000);
      }
      feed(platform, { from: 3 });
      host.closeCapture();
      const h = decodeHeld(readHeldRaw(ACC, platform));
      assert.ok(Date.parse(h.updatedAt) >= Date.parse(h.startedAt), `${label}: updatedAt ${h.updatedAt} >= startedAt ${h.startedAt}`);
      const [row] = host.listHeld();
      assert.equal(row.problem, null, `${label}: ${JSON.stringify(row)}`);
      assert.equal(row.canResume, true, label);
      assert.equal(row.canSave, true, label);
      const s = await host.saveHeldRun({ accountId: ACC, platform });
      assert.equal(s.ok, true, `${label}: ${JSON.stringify(s)}`);
    }
  }
  // A held run whose own times are out of order is lifted to its start on load.
  const run = new CaptureRun('spotify', { accountId: ACC, runId: 'r-floor' });
  const h = run.toHeld();
  h.run.updatedAt = new RealDate(Date.parse(h.run.startedAt) - 60000).toISOString();
  assert.equal(CaptureRun.fromHeld(h).getStatus().updatedAt, h.run.startedAt);
});

test('R78: a throw from the database or the import keeps the file and says try again; never the exception\'s text', async () => {
  for (const what of ['preview', 'saved check']) {
    resetHost();
    freshDb('spotify');
    holdFullRun('spotify');
    const raw = readHeldRaw();
    const rows = rowsNow();
    let restore;
    if (what === 'preview') {
      const real = syncImport.buildSyncPreview;
      syncImport.buildSyncPreview = () => { throw new Error('SQLITE_BUSY: database is locked'); };
      restore = () => { syncImport.buildSyncPreview = real; };
    } else {
      const rq = require('../electron/v2/read-models/run-quality-read-model');
      const real = rq.isRunSaved;
      rq.isRunSaved = () => null;
      restore = () => { rq.isRunSaved = real; };
    }
    let s;
    try { s = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' }); } finally { restore(); }
    assert.equal(s.code, 'E_HELD_SAVE_FAILED', `${what}: ${JSON.stringify(s)}`);
    assert.equal(s.error, SAVE_FAILED, what);
    assert.equal(readHeldRaw(), raw, `${what}: the file is kept`);
    assert.deepEqual(heldFiles(), [`${ACC}--spotify.json`], `${what}: not set aside`);
    assert.deepEqual(rowsNow(), rows, `${what}: no row`);
    assert.equal((await host.saveHeldRun({ accountId: ACC, platform: 'spotify' })).ok, true, `${what}: it saves once the cause is gone`);
  }
});

test('R79 (M3): heldProblem clears when a save commits clean', async () => {
  resetHost();
  freshDb('spotify');
  const o = openWindow('spotify');
  feed('spotify');
  const realSave = held.saveHeld;
  held.saveHeld = () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); };
  let r;
  try { r = await host.importCurrentRun(o.runId); } finally { held.saveHeld = realSave; }
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(host.getCaptureStatus().heldProblem, null);
  host.closeCapture();
});

test('R79 (M2): a window closed during a save that then fails is held once more, with what came during the save', async () => {
  resetHost();
  freshDb('spotify');
  const o = openWindow('spotify');
  const k = feedToCanSave('spotify');
  const run = host._currentForTests().run;
  const realCommit = syncImport.commitSyncImport;
  const realRemove = held.removeHeld;
  syncImport.commitSyncImport = () => {
    feed('spotify', { from: k + 1, dom: false }); // answers arrive mid-save
    host.closeCapture();                          // the window closes mid-save
    throw new Error('power cut');
  };
  let r;
  try { r = await host.importCurrentRun(o.runId); } finally { syncImport.commitSyncImport = realCommit; held.removeHeld = realRemove; }
  assert.notEqual(r.ok, true);
  assert.equal(host._currentForTests(), null);
  const h = decodeHeld(readHeldRaw());
  assert.equal(h.runId, o.runId);
  assert.equal(h.run.counts.responses, run.toHeld().run.counts.responses, 'held with everything, after the save');
  assert.equal((await host.saveHeldRun({ accountId: ACC, platform: 'spotify' })).ok, true);
});

// ── Fix round 4 (R80-R83) ───────────────────────────────────────────────────

// R85 (c): the same words for the list reason, the resume refusal and the held-save refusal.
const CANT_CONFIRM = 'This computer can’t confirm the team has this run. If its numbers already show in the app, discard it. If they don’t, capture the site again after something on it has changed.';
const CANT_CONFIRM_NO_LEASE = 'This run may already be saved. If its numbers already show in the app, discard it. If they don’t, capture the site again after something on it has changed.';
const PORTALS = ['groover', 'submithub', 'dailyplaylists'];
const PITCH_TABLES = ['pitch_submissions', 'pitch_status_events', 'pitch_song_stats', 'pitch_artist_stats', 'pitch_band_stats', 'playlist_follower_snapshots'];
const pitchRows = () => PITCH_TABLES.reduce((n, t) => n + rowCount(t), 0);
const freshnessRows = (platform) => getDb().prepare('SELECT COUNT(*) AS n FROM connection_freshness WHERE account_id = ? AND platform_key = ?').get(ACC, platform).n;
const ledgerRows = (platform) => getDb().prepare('SELECT COUNT(*) AS n FROM stream_imports WHERE account_id = ? AND service = ?').get(ACC, platform).n;
/** Rows of the pitch tables the stand-in team server holds as its head. */
const serverPitchRows = (head) => head.scopes.filter((s) => PITCH_TABLES.includes(s.table)).reduce((n, s) => n + s.rows.size, 0);

/**
 * A simulated crash: the host's and the team modules' memory is gone; the
 * database and the held folder stay (the verifier's restart()).
 */
function restart() {
  // The dead instance's page polls stop with it (a real crash ends the process).
  const old = host._currentForTests();
  if (old) { for (const t of [old.domTimer, old.credTimer]) if (t) clearInterval(t); }
  for (const k of Object.keys(require.cache)) {
    if (/electron[\\/](capture[\\/](capture-host|team-capture)\.js|team[\\/])/.test(k)) delete require.cache[k];
  }
  host = require('../electron/capture/capture-host');
  teamCapture = require('../electron/capture/team-capture');
  host._setHeldClockForTests(() => NOW);
  env.observer = null;
}

async function waitFor(fn, ms = 3000) {
  const t0 = RealDate.now();
  while (!fn()) { if (RealDate.now() - t0 > ms) throw new Error('timed out'); await tick(2); }
}

/** R85 (a): the one list row is maybe saved, not resumable, with the can't-confirm words. */
function assertListedCantConfirm(platform, words, label) {
  const rows = host.listHeld();
  assert.equal(rows.length, 1, `${label}: ${JSON.stringify(rows)}`);
  const [row] = rows;
  assert.equal(row.platform, platform, label);
  assert.equal(row.maybeSaved, true, `${label}: ${JSON.stringify(row)}`);
  assert.equal(row.canResume, false, label);
  assert.equal(row.reason, words, label);
  assert.equal(fs.existsSync(fileOf(ACC, platform)), true, `${label}: listed, not removed`);
  return row;
}

/**
 * R80 (b) / R84 / R85: a portal run that may already be saved (its ledger row,
 * or the import's content hash) but cannot be confirmed: a list, a plain
 * open, a resume and a held save leave the file byte-identical; the resume
 * and the save answer E_HELD_CANT_CONFIRM with the list's own words; the save
 * imports nothing; discard works. `team` null: no lease on this Mac (the
 * words without the team). restartAfterSave: a crash after the save; the
 * list still says the same.
 */
async function assertCantConfirm(platform, team, label, { restartAfterSave = false } = {}) {
  const words = team ? CANT_CONFIRM : CANT_CONFIRM_NO_LEASE;
  const raw = readHeldRaw(ACC, platform);
  assertListedCantConfirm(platform, words, `${label} (list)`);
  assert.equal(readHeldRaw(ACC, platform), raw, `${label}: the list keeps the file`);
  const plain = await host.openCapture(ACC, platform, null, null);
  assert.equal(plain.code, 'E_HELD_EXISTS', label);
  assert.equal(plain.held && plain.held.maybeSaved, true, label);
  assert.equal(plain.held && plain.held.reason, words, label);
  const res = await host.openCapture(ACC, platform, null, { resume: true });
  assert.equal(res.code, 'E_HELD_CANT_CONFIRM', `${label}: ${JSON.stringify(res)}`);
  assert.equal(res.error, words, label);
  assert.equal(res.held && res.held.canResume, false, label);
  assert.equal(host._currentForTests(), null, `${label}: nothing opened`);
  assert.equal(readHeldRaw(ACC, platform), raw, `${label}: the gate keeps the file`);
  const ledger = ledgerCount();
  const rows = team ? null : rowsNow();
  const catchUps = team ? team.server.catchUps : 0;
  if (team) {
    team.server.answer = () => ({ ok: true, seq: 9 });
    team.server.during = null;
  }
  let commits = 0;
  const realCommit = syncImport.commitSyncImport;
  syncImport.commitSyncImport = (...a) => { commits += 1; return realCommit(...a); };
  let s;
  try { s = await host.saveHeldRun({ accountId: ACC, platform }); } finally { syncImport.commitSyncImport = realCommit; }
  assert.equal(s.ok, false, `${label}: ${JSON.stringify(s)}`);
  assert.equal(s.code, 'E_HELD_CANT_CONFIRM', `${label}: ${JSON.stringify(s)}`);
  assert.equal(s.error, words, label);
  assert.equal(s.held && s.held.maybeSaved, true, label);
  assert.equal(s.held && s.held.canResume, false, label);
  assert.equal(s.held && s.held.reason, words, label);
  if (team) assert.equal(team.server.catchUps, catchUps + 1, `${label}: decided inside the lease, after the catch-up`);
  assert.equal(commits, 0, `${label}: no import committed`);
  assert.equal(ledgerCount(), ledger, `${label}: nothing imported`);
  if (rows) assert.deepEqual(rowsNow(), rows, `${label}: no row changed`);
  assert.equal(readHeldRaw(ACC, platform), raw, `${label}: the file is kept, byte-identical`);
  if (restartAfterSave) {
    restart();
    if (team) { const t2 = teamWithServer(platform); t2.server.head = team.server.head; }
  }
  assertListedCantConfirm(platform, words, `${label} (list after the save${restartAfterSave ? ' and a restart' : ''})`);
  assert.equal(readHeldRaw(ACC, platform), raw, label);
  assert.equal((await host.openCapture(ACC, platform, null, { resume: true })).code, 'E_HELD_CANT_CONFIRM', `${label}: resume still refused`);
  const d = host.discardHeld({ accountId: ACC, platform });
  assert.equal(d.ok, true, label);
  assert.equal(d.removed, true, label);
  assert.equal(fs.existsSync(fileOf(ACC, platform)), false, `${label}: discard works`);
}

test('R80: the ledger row lives outside the leased partition for exactly the three pitch portals', () => {
  for (const platform of PLATFORMS) {
    const scopes = host._ledgerScopesForTests(ACC, platform);
    if (PORTALS.includes(platform)) {
      assert.deepEqual(scopes.map((s) => s.table), ['stream_imports', 'connection_freshness'], platform);
      for (const s of scopes) assert.deepEqual(s.params, [ACC, platform], platform);
    } else {
      assert.deepEqual(scopes, [], `${platform}: no extra scope`);
    }
  }
});

test('R80: on spotify an undone team save restores its ledger and freshness rows (they are inside its partition)', async () => {
  resetHost();
  freshDb('spotify');
  const team = teamWithServer('spotify');
  try {
    const fresh = freshnessRows('spotify');
    const o = await openTeamWindow('spotify');
    feed('spotify');
    let during = null;
    team.server.answer = () => ({ ok: false, code: 'E_NET', error: 'offline' });
    team.server.during = async () => { during = { ledger: ledgerRows('spotify'), fresh: freshnessRows('spotify') }; };
    const r = await host.importCurrentRun(o.runId);
    assert.notEqual(r.ok, true, JSON.stringify(r));
    assert.deepEqual(during, { ledger: 1, fresh: fresh + 1 }, 'the commit wrote both');
    assert.equal(ledgerRows('spotify'), 0);
    assert.equal(freshnessRows('spotify'), fresh, 'the freshness row is undone with the partition');
    await closeTeamWindow();
  } finally { teamOff(); }
});

for (const platform of PORTALS) {
  test(`R80 ${platform}: a team window save whose publish fails is undone with its ledger row; the held save later imports once and publishes`, async () => {
    resetHost();
    freshDb(platform);
    const team = teamWithServer(platform);
    try {
      const fresh = freshnessRows(platform);
      const o = await openTeamWindow(platform);
      feed(platform);
      let during = null;
      team.server.answer = () => ({ ok: false, code: 'E_NET', error: 'offline' });
      team.server.during = async () => { during = { ledger: ledgerRows(platform), fresh: freshnessRows(platform), pitch: pitchRows() }; };
      const r1 = await host.importCurrentRun(o.runId);
      assert.notEqual(r1.ok, true, JSON.stringify(r1));
      assert.equal(r1.code, 'E_NET', JSON.stringify(r1));
      assert.equal(during.ledger, 1, 'the local commit wrote the ledger row');
      assert.ok(during.pitch > 0, 'and the pitch rows');
      assert.equal(ledgerCount(), 0, 'the undo removed the ledger row');
      assert.equal(freshnessRows(platform), fresh, 'and the freshness row');
      assert.equal(pitchRows(), 0, 'and the pitch rows');
      await closeTeamWindow();
      const [row] = host.listHeld();
      assert.equal(row.maybeSaved, false, `an ordinary held run: ${JSON.stringify(row)}`);
      assert.equal(row.canResume, true);
      assert.equal(row.canSave, true);
      await assertSavesOnceUnderLease(team, platform, platform);
      assert.ok(pitchRows() > 0, 'the run is imported');
      assert.equal(serverPitchRows(team.server.head), pitchRows(), 'the team server has the pitch rows');
    } finally { teamOff(); }
  });

  test(`R80 ${platform}: a held team save whose publish fails is undone with its ledger row; the file is kept`, async () => {
    resetHost();
    freshDb(platform);
    holdFullRun(platform);
    const raw = readHeldRaw(ACC, platform);
    const team = teamWithServer(platform);
    try {
      const fresh = freshnessRows(platform);
      team.server.answer = () => ({ ok: false, code: 'E_NET', error: 'offline' });
      let during = null;
      team.server.during = async () => { during = ledgerRows(platform); };
      const s = await host.saveHeldRun({ accountId: ACC, platform });
      assert.equal(s.ok, false, JSON.stringify(s));
      assert.equal(during, 1, 'the commit wrote the ledger row');
      assert.equal(ledgerCount(), 0, 'no ledger row left');
      assert.equal(freshnessRows(platform), fresh);
      assert.equal(pitchRows(), 0);
      assert.equal(readHeldRaw(ACC, platform), raw, 'the file is kept');
      assert.equal(host.listHeld()[0].maybeSaved, false);
    } finally { teamOff(); }
  });

  test(`R80 ${platform}: a failed undo leaves the ledger row: the file stays and a held save answers E_HELD_CANT_CONFIRM`, async () => {
    resetHost();
    freshDb(platform);
    const team = teamWithServer(platform);
    const rb = require('../electron/team/partition-rollback');
    const realRestore = rb.restoreServicePartition;
    try {
      const o = await openTeamWindow(platform);
      feed(platform);
      team.server.answer = () => ({ ok: false, code: 'E_NET', error: 'offline' });
      rb.restoreServicePartition = () => { throw new Error('disk'); };
      let r1;
      try { r1 = await host.importCurrentRun(o.runId); } finally { rb.restoreServicePartition = realRestore; }
      assert.equal(r1.code, 'E_SERVICE_ROLLBACK', JSON.stringify(r1));
      assert.equal(ledgerRows(platform), 1, 'the row stayed on this Mac');
      await closeTeamWindow();
      await assertCantConfirm(platform, team, `${platform} undo failed`);
    } finally { rb.restoreServicePartition = realRestore; teamOff(); }
  });

  for (const where of ['window', 'held']) {
    test(`R80 ${platform}: a crash mid-publish of a ${where} save: the file stays and a held save answers E_HELD_CANT_CONFIRM`, async () => {
      resetHost();
      freshDb(platform);
      if (where === 'held') holdFullRun(platform);
      const team = teamWithServer(platform);
      const head0 = team.server.head;
      try {
        let reached = false;
        team.server.during = () => { reached = true; return new Promise(() => {}); }; // the app dies here
        if (where === 'window') {
          const o = await openTeamWindow(platform);
          feed(platform);
          host.importCurrentRun(o.runId);
        } else {
          host.saveHeldRun({ accountId: ACC, platform });
        }
        await waitFor(() => reached);
        assert.equal(ledgerRows(platform), 1, 'the local commit had landed');
        restart();
        const t2 = teamWithServer(platform);
        t2.server.head = head0; // the team never got it
        await assertCantConfirm(platform, t2, `${platform} ${where} crash`);
      } finally { teamOff(); }
    });
  }

  test(`R80 ${platform}: shared, then a crash before the file goes: the held save answers E_HELD_CANT_CONFIRM and keeps the file`, async () => {
    resetHost();
    freshDb(platform);
    const team = teamWithServer(platform);
    try {
      const o = await openTeamWindow(platform);
      feed(platform);
      let reached = false;
      // The publish lands on the server; the app dies before its answer returns.
      team.server.during = () => { reached = true; team.server.head = team.take(); return new Promise(() => {}); };
      host.importCurrentRun(o.runId);
      await waitFor(() => reached);
      const shared = team.server.head;
      restart();
      const t2 = teamWithServer(platform);
      t2.server.head = shared;
      await assertCantConfirm(platform, t2, `${platform} shared then crash`);
    } finally { teamOff(); }
  });
}

// ── Fix round 5 (R84-R87) ───────────────────────────────────────────────────

test('R84: with no team, a window save whose file removal failed: no saved signal removes a portal\'s file; the list and Save as is say can\'t confirm and import nothing', async () => {
  for (const platform of PORTALS) {
    for (const first of ['list', 'held save']) {
      const label = `${platform} unleased, ${first} first`;
      resetHost();
      freshDb(platform);
      const o = openWindow(platform);
      feed(platform);
      const real = held.removeHeld;
      held.removeHeld = () => false; // the app dies before the file goes (once)
      let r;
      try { r = await host.importCurrentRun(o.runId); } finally { held.removeHeld = real; }
      assert.equal(r.ok, true, JSON.stringify(r));
      host.closeCapture();
      assert.equal(ledgerRows(platform), 1, `${label}: the window save committed`);
      const raw = readHeldRaw(ACC, platform);
      if (first === 'held save') {
        const ledger = ledgerCount();
        const s = await host.saveHeldRun({ accountId: ACC, platform });
        assert.equal(s.code, 'E_HELD_CANT_CONFIRM', `${label}: ${JSON.stringify(s)}`);
        assert.equal(s.error, CANT_CONFIRM_NO_LEASE, label);
        assert.equal(ledgerCount(), ledger, `${label}: no second import`);
        assert.equal(readHeldRaw(ACC, platform), raw, `${label}: the file is kept`);
      }
      await assertCantConfirm(platform, null, label);
    }
  }
});

test('R84: on spotify, amazon, pandora and apple a saved run with no team is still removed by R69 (nothing changes there)', async () => {
  for (const platform of ['spotify', 'amazon', 'pandora', 'apple']) {
    resetHost();
    freshDb(platform);
    const o = openWindow(platform);
    feed(platform);
    const real = held.removeHeld;
    held.removeHeld = () => false;
    let r;
    try { r = await host.importCurrentRun(o.runId); } finally { held.removeHeld = real; }
    assert.equal(r.ok, true, JSON.stringify(r));
    host.closeCapture();
    await assertAlreadySaved(platform, `${platform} unleased`);
  }
});

for (const platform of PORTALS) {
  for (const how of ['a crash mid-publish', 'a failed undo']) {
    test(`R84 ${platform}: ${how} of a team window save, then the team is turned off: the file is never removed`, async () => {
      resetHost();
      freshDb(platform);
      const team = teamWithServer(platform);
      const rb = require('../electron/team/partition-rollback');
      const realRestore = rb.restoreServicePartition;
      try {
        const o = await openTeamWindow(platform);
        feed(platform);
        if (how === 'a crash mid-publish') {
          let reached = false;
          team.server.during = () => { reached = true; return new Promise(() => {}); }; // the app dies here
          host.importCurrentRun(o.runId);
          await waitFor(() => reached);
          restart();
        } else {
          team.server.answer = () => ({ ok: false, code: 'E_NET', error: 'offline' });
          rb.restoreServicePartition = () => { throw new Error('disk'); };
          let r1;
          try { r1 = await host.importCurrentRun(o.runId); } finally { rb.restoreServicePartition = realRestore; }
          assert.equal(r1.code, 'E_SERVICE_ROLLBACK', JSON.stringify(r1));
          await closeTeamWindow();
        }
        teamOff(); // the team is turned off on this Mac: no lease is needed any more
        assert.equal(ledgerRows(platform), 1, 'the ledger row stayed on this Mac');
        assert.ok(pitchRows() > 0, 'with its rows');
        await assertCantConfirm(platform, null, `${platform} ${how}, team off`, { restartAfterSave: true });
      } finally { rb.restoreServicePartition = realRestore; teamOff(); }
    });
  }
}

/**
 * The verifier's p3: run A is saved from the window with no team; ten minutes
 * later run B captures the same content and is held. B's start differs, so the
 * R69 row does not match; the import would answer "already imported" by
 * content alone.
 */
async function holdContentDuplicate(platform) {
  const o = openWindow(platform);
  assert.equal(o.ok, true, JSON.stringify(o));
  feed(platform);
  const ra = await host.importCurrentRun(o.runId);
  assert.equal(ra.ok, true, JSON.stringify(ra));
  host.closeCapture();
  await tick(20);
  assert.equal(fs.existsSync(fileOf(ACC, platform)), false, 'run A saved, its file gone');
  setNow(NOW + 10 * 60000);
  holdFullRun(platform);
  const h = decodeHeld(readHeldRaw(ACC, platform));
  const { isRunSaved } = require('../electron/v2/read-models/run-quality-read-model');
  assert.equal(isRunSaved(ACC, platform, h.startedAt), false, 'the R69 row does not match run B');
  return h;
}

for (const platform of PORTALS) {
  for (const mode of ['no team', 'team, server seeded', 'team, server unseeded']) {
    test(`R85 ${platform} (${mode}): a run the import would answer "already imported" is listed maybe saved before and after Save as is and across a restart`, async () => {
      resetHost();
      freshDb(platform);
      await holdContentDuplicate(platform);
      let team = null;
      if (mode !== 'no team') {
        team = teamWithServer(platform);
        if (mode === 'team, server unseeded') {
          const head = team.take();
          for (const sc of head.scopes) if (PITCH_TABLES.includes(sc.table)) sc.rows = new Map();
          team.server.head = head; // the team never had run A's rows
        }
      }
      try {
        const words = team ? CANT_CONFIRM : CANT_CONFIRM_NO_LEASE;
        const raw = readHeldRaw(ACC, platform);
        // The list's check is read-only: no preview (no token staged), no write.
        const realPreview = syncImport.buildSyncPreview;
        let previews = 0;
        syncImport.buildSyncPreview = (...a) => { previews += 1; return realPreview(...a); };
        const changes0 = getDb().prepare('SELECT total_changes() AS n').get().n;
        try {
          for (let i = 0; i < 3; i += 1) assertListedCantConfirm(platform, words, `${platform} ${mode} list ${i}`);
        } finally { syncImport.buildSyncPreview = realPreview; }
        assert.equal(previews, 0, 'the list stages no preview');
        assert.equal(getDb().prepare('SELECT total_changes() AS n').get().n, changes0, 'the list writes nothing');
        assert.equal(readHeldRaw(ACC, platform), raw, 'the list keeps the file byte-identical');
        restart();
        if (team) { const t2 = teamWithServer(platform); t2.server.head = team.server.head; team = t2; }
        assertListedCantConfirm(platform, words, `${platform} ${mode} list after a restart`);
        await assertCantConfirm(platform, team, `${platform} ${mode}`, { restartAfterSave: true });
      } finally { teamOff(); }
    });
  }
}

test('R85: the import\'s own "already imported" branch, reached on its own (no R69 row), says can\'t confirm and keeps the file', async () => {
  for (const platform of PORTALS) {
    resetHost();
    freshDb(platform);
    await holdContentDuplicate(platform);
    const raw = readHeldRaw(ACC, platform);
    // The list's content check is turned off here, so only the import answers.
    const realHash = syncImport.payloadFileHash;
    const realPreview = syncImport.buildSyncPreview;
    const previews = [];
    syncImport.payloadFileHash = () => { throw new Error('off for this test'); };
    syncImport.buildSyncPreview = (...a) => { const p = realPreview(...a); previews.push(p); return p; };
    let s; let row;
    try {
      [row] = host.listHeld();
      s = await host.saveHeldRun({ accountId: ACC, platform });
    } finally { syncImport.payloadFileHash = realHash; syncImport.buildSyncPreview = realPreview; }
    assert.equal(row.maybeSaved, false, `${platform}: a check that throws lists the run as it is: ${JSON.stringify(row)}`);
    assert.equal(row.canResume, true, platform);
    assert.equal(previews.length, 1, `${platform}: the held save reached the import`);
    assert.equal(previews[0].token, null, platform);
    assert.equal(previews[0].preview && previews[0].preview.alreadyImported, true, `${platform}: the import answered already imported`);
    assert.equal(s.code, 'E_HELD_CANT_CONFIRM', `${platform}: ${JSON.stringify(s)}`);
    assert.equal(s.error, CANT_CONFIRM_NO_LEASE, platform);
    assert.equal(s.held && s.held.maybeSaved, true, platform);
    assert.equal(readHeldRaw(ACC, platform), raw, `${platform}: the file is kept`);
    // With the check back, the list says what Save said.
    assertListedCantConfirm(platform, CANT_CONFIRM_NO_LEASE, `${platform} list`);
  }
});

test('R85: when the list\'s content check throws, the run is listed as it is and nothing is removed', async () => {
  for (const platform of PORTALS) {
    for (const what of ['the hash', 'the ledger']) {
      resetHost();
      freshDb(platform);
      await holdContentDuplicate(platform);
      const raw = readHeldRaw(ACC, platform);
      const releases = require('../electron/v2/write-models/releases');
      const realHash = syncImport.payloadFileHash;
      const realFind = releases.findStreamImportByHash;
      if (what === 'the hash') syncImport.payloadFileHash = () => { throw new Error('boom'); };
      else releases.findStreamImportByHash = () => { throw new Error('SQLITE_BUSY'); };
      let rows;
      try { rows = host.listHeld(); } finally { syncImport.payloadFileHash = realHash; releases.findStreamImportByHash = realFind; }
      assert.equal(rows.length, 1, `${platform} ${what}`);
      assert.equal(rows[0].maybeSaved, false, `${platform} ${what}: ${JSON.stringify(rows[0])}`);
      assert.equal(rows[0].canResume, true, `${platform} ${what}`);
      assert.equal(readHeldRaw(ACC, platform), raw, `${platform} ${what}: the file is kept`);
    }
  }
});

for (const platform of PORTALS) {
  test(`R85 ${platform} (p3b): a crash, can't confirm, discard, capture the same again: the new run is listed maybe saved and cannot be resumed`, async () => {
    resetHost();
    freshDb(platform);
    const team = teamWithServer(platform);
    const head0 = team.server.head;
    try {
      const o = await openTeamWindow(platform);
      feed(platform);
      let reached = false;
      team.server.during = () => { reached = true; return new Promise(() => {}); }; // the app dies here
      host.importCurrentRun(o.runId);
      await waitFor(() => reached);
      restart();
      const t2 = teamWithServer(platform);
      t2.server.head = head0; // the team never got it
      const s1 = await host.saveHeldRun({ accountId: ACC, platform });
      assert.equal(s1.code, 'E_HELD_CANT_CONFIRM', JSON.stringify(s1));
      assert.equal(host.discardHeld({ accountId: ACC, platform }).ok, true);
      setNow(NOW + 15 * 60000);
      // Capture again (nothing on the site has changed); the window closes before Save.
      await openTeamWindow(platform);
      feed(platform);
      await closeTeamWindow();
      assert.ok(fs.existsSync(fileOf(ACC, platform)), 'run B is held');
      await assertCantConfirm(platform, t2, `${platform} p3b`, { restartAfterSave: true });
    } finally { teamOff(); }
  });
}

test('R84/R85: the list check is not run on spotify, amazon, pandora or apple (a content duplicate there is listed as it was)', async () => {
  for (const platform of ['spotify', 'amazon', 'pandora', 'apple']) {
    resetHost();
    freshDb(platform);
    await holdContentDuplicate(platform);
    const realHash = syncImport.payloadFileHash;
    let hashes = 0;
    syncImport.payloadFileHash = (...a) => { hashes += 1; return realHash(...a); };
    let rows;
    try { rows = host.listHeld(); } finally { syncImport.payloadFileHash = realHash; }
    assert.equal(hashes, 0, platform);
    assert.equal(rows.length, 1, platform);
    assert.equal(rows[0].maybeSaved, false, platform);
    assert.equal(rows[0].canResume, true, platform);
  }
});

const R87_SECRET = 'SECRET_TEXT /Users/someone/Library/db.sqlite table stream_imports';
for (const platform of ['spotify', 'groover']) {
  for (const leased of [false, true]) {
    test(`R87 ${platform} (${leased ? 'leased' : 'no lease'}): a commit or a preview that answers ok: false is E_HELD_SAVE_FAILED in plain words; the file is kept`, async () => {
      for (const how of ['a trigger that raises inside the commit', 'a preview that answers an error']) {
        const label = `${platform} ${leased ? 'leased' : 'no lease'} ${how}`;
        resetHost();
        freshDb(platform);
        holdFullRun(platform);
        const raw = readHeldRaw(ACC, platform);
        const team = leased ? teamWithServer(platform) : null;
        const realPreview = syncImport.buildSyncPreview;
        if (how === 'a preview that answers an error') syncImport.buildSyncPreview = () => ({ error: R87_SECRET });
        else getDb().exec(`CREATE TRIGGER r87_fault BEFORE INSERT ON stream_imports BEGIN SELECT RAISE(ABORT, '${R87_SECRET}'); END;`);
        let s;
        try { s = await host.saveHeldRun({ accountId: ACC, platform }); } finally {
          syncImport.buildSyncPreview = realPreview;
          if (how !== 'a preview that answers an error') getDb().exec('DROP TRIGGER r87_fault');
          teamOff();
        }
        assert.deepEqual(s, { ok: false, code: 'E_HELD_SAVE_FAILED', error: SAVE_FAILED }, `${label}: ${JSON.stringify(s)}`);
        assert.doesNotMatch(JSON.stringify(s), /SECRET_TEXT|sqlite|stream_imports|Transaction/, label);
        assert.equal(ledgerCount(), 0, `${label}: nothing saved`);
        assert.equal(readHeldRaw(ACC, platform), raw, `${label}: the file is kept, byte-identical`);
        if (team) assert.ok(team.transport.calls.some((c) => c.name === 'release'), `${label}: the lease was released`);
      }
    });
  }
}

test('R87: the window\'s own save answer does not change (a commit that answers ok: false keeps its errors there)', async () => {
  resetHost();
  freshDb('spotify');
  const o = openWindow('spotify');
  feed('spotify');
  getDb().exec(`CREATE TRIGGER r87_fault BEFORE INSERT ON stream_imports BEGIN SELECT RAISE(ABORT, 'r87 window'); END;`);
  let r;
  try { r = await host.importCurrentRun(o.runId); } finally { getDb().exec('DROP TRIGGER r87_fault'); }
  assert.equal(r.ok, false, JSON.stringify(r));
  assert.ok(Array.isArray(r.errors) && r.errors.some((e) => /r87 window/.test(e)), JSON.stringify(r));
  host.closeCapture();
});

test('R81: a clock that steps back never closes a run\'s day (east and west of UTC)', async () => {
  const zone = process.env.TZ;
  try {
    for (const tz of ['Asia/Tokyo', 'America/Los_Angeles']) {
      process.env.TZ = tz;
      for (const how of ['back 2 minutes mid-run', 'hold, back 2 minutes, resume']) {
        const label = `${tz} ${how}`;
        resetHost();
        setNow(localAt(2026, 7, 18, 0, 1));
        freshDb('spotify');
        const o = openWindow('spotify');
        assert.equal(o.ok, true, label);
        feed('spotify', { upTo: 3, dom: false });
        if (how === 'hold, back 2 minutes, resume') {
          host.closeCapture();
          setNow(localAt(2026, 7, 17, 23, 59) + 30000);
          const [row] = host.listHeld();
          assert.equal(row.canResume, true, `${label}: ${JSON.stringify(row)}`);
          const o2 = openWindow('spotify', { resume: true });
          assert.equal(o2.ok, true, `${label}: ${JSON.stringify(o2)}`);
        } else {
          setNow(localAt(2026, 7, 17, 23, 59));
        }
        const before = host._currentForTests().run.toHeld().run.counts.responses;
        feed('spotify', { from: 3 });
        const st = host.getCaptureStatus();
        assert.equal(st.dayClosed, false, label);
        assert.equal(st.dayClosedMessage, null, label);
        assert.ok(host._currentForTests().run.toHeld().run.counts.responses > before, `${label}: the run still takes parts`);
        host.closeCapture();
        const [row] = host.listHeld();
        assert.equal(row.canResume, true, `${label}: ${JSON.stringify(row)}`);
        const o3 = openWindow('spotify', { resume: true });
        assert.equal(o3.ok, true, `${label}: ${JSON.stringify(o3)}`);
        host.closeCapture();
        // The real next day still closes it.
        setNow(localAt(2026, 7, 19, 0, 1));
        assert.equal(host.listHeld()[0].canResume, false, `${label}: the next day`);
        assert.equal(openWindow('spotify', { resume: true }).code, 'E_HELD_OTHER_DAY', label);
      }
    }
  } finally {
    if (zone === undefined) delete process.env.TZ; else process.env.TZ = zone;
    setNow(FIXED_NOW);
  }
});

test('R83 (N1): a throw inside a leased held save\'s commit is E_HELD_SAVE_FAILED whatever code it carries; the file is kept', async () => {
  for (const code of ['ERR_SQLITE_ERROR', 'ENOSPC', 'E_SERVICE_SOMETHING']) {
    resetHost();
    freshDb('spotify');
    holdFullRun('spotify');
    const raw = readHeldRaw();
    const team = teamWithServer('spotify');
    const real = syncImport.commitSyncImport;
    syncImport.commitSyncImport = () => { throw Object.assign(new Error(`${code}: no such table: internal_detail`), { code }); };
    let s;
    try { s = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' }); } finally { syncImport.commitSyncImport = real; teamOff(); }
    assert.equal(s.code, 'E_HELD_SAVE_FAILED', `${code}: ${JSON.stringify(s)}`);
    assert.equal(s.error, SAVE_FAILED, code);
    assert.doesNotMatch(JSON.stringify(s), /internal_detail|ERR_SQLITE|ENOSPC|E_SERVICE_SOMETHING/, code);
    assert.equal(ledgerCount(), 0, code);
    assert.equal(readHeldRaw(), raw, `${code}: the file is kept`);
    assert.ok(team.transport.calls.some((c) => c.name === 'release'), `${code}: the lease was released`);
  }
});

// ── 1.9 C Task 10, R88: a held run is judged by its window's rule ───────────
//
// A slow part (spotify locations / top-cities, pandora zip3) that was not due
// when the run started is optional in the window; held, it stays optional on
// the list, in a resume and in a held save, the same day or days later. Due
// (28 days) or of unknown age, it is asked for, as before.

const { fixtureRoleMap } = require('./helpers/capture-replay-run.js');
const { latestRunQuality } = require('../electron/v2/read-models/run-quality-read-model.js');
const SLOW = { spotify: ['locations', 'top-cities'], pandora: ['zip3'] };

/** A database whose earlier full run of `platform` was saved `daysAgo` before NOW (null: no earlier run). */
function historyDb(platform, daysAgo) {
  if (daysAgo === null) return freshDb(platform);
  importReplay(platform, { now: NOW - daysAgo * DAY });
  return getDb();
}

/** Open, capture every recorded part but the slow ones, and say what the window says. */
function openWithoutSlow(platform) {
  const out = openWindow(platform);
  assert.equal(out.ok, true, JSON.stringify(out));
  const all = replayFixtures(platform);
  const map = fixtureRoleMap(platform, all);
  const c = host._currentForTests();
  for (const [i, entry] of all.entries()) {
    if (map[i].some((r) => SLOW[platform].includes(r))) continue;
    const evt = toShaperEvent(entry.envelope);
    if (env.observer) env.observer.onEvent(evt);
    else { c.run.handleResponse(evt); host._checkIdentityBackstop(); }
  }
  for (const d of domOf(platform)) { c.run.handleDom(d); host._checkIdentityBackstop(); }
  for (const role of SLOW[platform]) assert.equal(c.run._session.getFragments().has(role), false, `${platform}: ${role} left out`);
  return c.run.getStatus();
}

for (const platform of ['spotify', 'pandora']) {
  for (const later of [0, 3]) {
    test(`R88 ${platform}: a run without its slow parts, not due, held and saved ${later ? `${later} days later` : 'the same day'}`, async () => {
      try {
        resetHost();
        historyDb(platform, 10);
        const st = openWithoutSlow(platform);
        assert.equal(st.canSave, true, 'the window allows Save');
        assert.equal(st.complete, true);
        const ages = held.slowPartAgesAtStart({ accountId: ACC, platform, startedAt: st.startedAt });
        for (const role of SLOW[platform]) {
          // The earlier run's reading is about 10 days old (Pandora dates its map a day before the save).
          assert.ok(ages[role] >= 10 && ages[role] <= 11, `${role}: ${ages[role]}`);
          assert.equal(st.parts.find((p) => p.role === role).dueInDays, 28 - ages[role], role);
        }
        host.closeCapture();
        const h = decodeHeld(readHeldRaw(ACC, platform));
        // What the file stores agrees with what the restored run says.
        const back = held.restoreHeldRun(h);
        assert.equal(back.getStatus().canSave, true);
        assert.equal(back.getStatus().complete, true);
        assert.equal(h.session.state, back._session.getState().session);
        assert.equal(h.session.state, 'complete');

        setNow(FIXED_NOW + later * DAY);
        const [row] = host.listHeld();
        assert.equal(row.canSave, true, JSON.stringify(row));
        assert.equal(row.problem, null);
        assert.equal(row.canResume, later === 0);
        if (later === 0) {
          // A resume the same day reads as the window it came from.
          assert.equal(openWindow(platform, { resume: true }).ok, true);
          const again = host._currentForTests().run.getStatus();
          for (const k of ['canSave', 'complete', 'parts', 'save']) assert.deepEqual(again[k], st[k], `resumed status.${k}`);
          host.closeCapture();
        }
        const saved = await host.saveHeldRun({ accountId: ACC, platform });
        assert.equal(saved.ok, true, JSON.stringify(saved));
        assert.equal(fs.existsSync(fileOf(ACC, platform)), false, 'saved: the file is gone');
        const q = latestRunQuality(ACC, platform, { db: getDb() });
        assert.equal(q.outcome, 'complete');
        for (const role of SLOW[platform]) {
          const p = q.parts.find((x) => x.role === role);
          assert.equal(p.required, false, `${role}: no gap is named for it`);
        }
      } finally { setNow(FIXED_NOW); }
    });
  }

  test(`R88 ${platform}: slow parts due (28 days) or of unknown age keep a held run not complete, as before`, async () => {
    try {
      for (const daysAgo of [28, 40, null]) {
        const label = `${platform} ${daysAgo === null ? 'no history' : `${daysAgo} days`}`;
        resetHost();
        historyDb(platform, daysAgo);
        const st = openWithoutSlow(platform);
        assert.equal(st.canSave, false, label);
        host.closeCapture();
        const h = decodeHeld(readHeldRaw(ACC, platform));
        assert.equal(h.session.state, 'active', label);
        assert.equal(held.restoreHeldRun(h).getStatus().canSave, false, label);
        for (const later of [0, 3]) {
          setNow(FIXED_NOW + later * DAY);
          assert.equal(host.listHeld()[0].canSave, false, `${label} +${later}`);
          const r = await host.saveHeldRun({ accountId: ACC, platform });
          assert.equal(r.code, 'E_HELD_NOT_COMPLETE', `${label} +${later}: ${JSON.stringify(r)}`);
          assert.ok(fs.existsSync(fileOf(ACC, platform)), `${label}: the file is kept`);
        }
        setNow(FIXED_NOW);
      }
    } finally { setNow(FIXED_NOW); }
  });
}

test('R88: a reading newer than the held run does not make its slow parts not due', () => {
  try {
    resetHost();
    freshDb('spotify');
    openWithoutSlow('spotify');
    host.closeCapture();
    const h = decodeHeld(readHeldRaw());
    // Another full run saved the next day: its reading is newer than this run.
    importReplay('spotify', { now: NOW + DAY });
    setNow(FIXED_NOW + DAY + 3600000);
    assert.deepEqual(held.heldSlowPartAges(h), { locations: null, 'top-cities': null });
    assert.deepEqual(held.heldNotDue(h), []);
    assert.equal(held.restoreHeldRun(h).getStatus().canSave, false);
  } finally { setNow(FIXED_NOW); }
});

// ── Final fix wave (R95) ────────────────────────────────────────────────────
// A save that commits with errors (a partial commit) writes its ledger row with
// file_hash NULL and keeps the held file. On a pitch portal, importing that file
// again records the same status flips twice (R95b), so such a run is never saved
// again from its held file there (R95a). A held save never passes the import's
// error text on, also when it commits with errors (R95c).

const SAVED_WITH_ERRORS = 'This run was saved, but some of it could not be written. If its numbers show in the app, discard it. If they don’t, capture the site again.';
const SAVED_PARTLY = 'Saved, but some of it could not be written.';
const R95_FAULT = 'R95_INJECTED_FAULT sqlite pitch_submissions';
const R95_LEAK = /R95_INJECTED_FAULT|sqlite|pitch_submissions|Failed to upsert|curator/i;

/**
 * A real partial commit: the database refuses the pitch row of one curator of
 * this run; sync-import catches the throw, reports it in `errors` and commits
 * the rest (sync-import/index.js, the pitch upsert's catch). Returns the undo.
 */
function failOnePitchRow(platform) {
  const { payload } = replayRun(platform, { domResults: domOf(platform), now: NOW });
  const sub = (payload.submissions || []).find((s) => s.curatorName);
  assert.ok(sub, `${platform}: the recorded run has a pitch row with a curator`);
  const name = String(sub.curatorName).replace(/'/g, "''");
  getDb().exec(`CREATE TRIGGER r95_fault BEFORE INSERT ON pitch_submissions WHEN NEW.curator_name = '${name}' BEGIN SELECT RAISE(ABORT, '${R95_FAULT}'); END;`);
  return () => getDb().exec('DROP TRIGGER IF EXISTS r95_fault');
}

/** The ledger rows of this site whose file_hash is NULL (what a partial commit leaves). */
const partialLedgerRows = (platform) => getDb().prepare('SELECT COUNT(*) AS n FROM stream_imports WHERE account_id = ? AND service = ? AND file_hash IS NULL').get(ACC, platform).n;

/** R95a: the one list row is saved with errors: not saveable, not resumable, its own words. */
function assertListedSavedWithErrors(platform, label) {
  const rows = host.listHeld();
  assert.equal(rows.length, 1, `${label}: ${JSON.stringify(rows)}`);
  const [row] = rows;
  assert.equal(row.platform, platform, label);
  assert.equal(row.maybeSaved, true, `${label}: ${JSON.stringify(row)}`);
  assert.equal(row.canResume, false, label);
  assert.equal(row.canSave, false, `${label}: Save as is is off`);
  assert.equal(row.reason, SAVED_WITH_ERRORS, label);
  assert.equal(fs.existsSync(fileOf(ACC, platform)), true, `${label}: listed, not removed`);
}

/**
 * R95a: a portal run that was saved with errors: a list, a plain open, a
 * resume, a held save, a list again and a restart-and-list leave the file
 * byte-identical and add no row; the resume and the save answer
 * E_HELD_SAVED_WITH_ERRORS; discard removes the file.
 */
async function assertSavedWithErrors(platform, label) {
  const raw = readHeldRaw(ACC, platform);
  const rows = rowsNow();
  const ledger = ledgerCount();
  assertListedSavedWithErrors(platform, `${label} (list)`);
  assert.equal(readHeldRaw(ACC, platform), raw, `${label}: the list keeps the file`);
  const plain = await host.openCapture(ACC, platform, null, null);
  assert.equal(plain.code, 'E_HELD_EXISTS', `${label}: ${JSON.stringify(plain)}`);
  assert.equal(plain.held && plain.held.maybeSaved, true, label);
  assert.equal(plain.held && plain.held.canSave, false, label);
  assert.equal(plain.held && plain.held.reason, SAVED_WITH_ERRORS, label);
  assert.equal(host._currentForTests(), null, `${label}: a plain open opens nothing`);
  const res = await host.openCapture(ACC, platform, null, { resume: true });
  assert.equal(res.code, 'E_HELD_SAVED_WITH_ERRORS', `${label}: ${JSON.stringify(res)}`);
  assert.equal(res.error, SAVED_WITH_ERRORS, label);
  assert.equal(res.held && res.held.canResume, false, label);
  assert.equal(host._currentForTests(), null, `${label}: a resume opens nothing`);
  assert.equal(readHeldRaw(ACC, platform), raw, `${label}: the gate keeps the file`);
  let commits = 0;
  const realCommit = syncImport.commitSyncImport;
  syncImport.commitSyncImport = (...a) => { commits += 1; return realCommit(...a); };
  let s;
  try { s = await host.saveHeldRun({ accountId: ACC, platform }); } finally { syncImport.commitSyncImport = realCommit; }
  assert.equal(s.ok, false, `${label}: ${JSON.stringify(s)}`);
  assert.equal(s.code, 'E_HELD_SAVED_WITH_ERRORS', `${label}: ${JSON.stringify(s)}`);
  assert.equal(s.error, SAVED_WITH_ERRORS, label);
  assert.equal(s.held && s.held.maybeSaved, true, label);
  assert.equal(s.held && s.held.canSave, false, label);
  assert.equal(s.held && s.held.canResume, false, label);
  assert.equal(commits, 0, `${label}: no import committed`);
  assert.equal(readHeldRaw(ACC, platform), raw, `${label}: the held save keeps the file, byte-identical`);
  assertListedSavedWithErrors(platform, `${label} (list after the save)`);
  restart();
  assertListedSavedWithErrors(platform, `${label} (list after a restart)`);
  assert.equal((await host.openCapture(ACC, platform, null, { resume: true })).code, 'E_HELD_SAVED_WITH_ERRORS', `${label}: resume still refused`);
  assert.equal(readHeldRaw(ACC, platform), raw, `${label}: byte-identical throughout`);
  assert.deepEqual(rowsNow(), rows, `${label}: no row changed`);
  assert.equal(ledgerCount(), ledger, `${label}: no ledger row added`);
  const d = host.discardHeld({ accountId: ACC, platform });
  assert.equal(d.ok, true, label);
  assert.equal(d.removed, true, label);
  assert.equal(fs.existsSync(fileOf(ACC, platform)), false, `${label}: discard removes it`);
}

for (const platform of PORTALS) {
  test(`R95a ${platform}: a window save that commits with errors: the run is never saved again from its held file`, async () => {
    resetHost();
    freshDb(platform);
    const o = openWindow(platform);
    feed(platform);
    const undo = failOnePitchRow(platform);
    let r;
    try { r = await host.importCurrentRun(o.runId); } finally { undo(); }
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.ok(Array.isArray(r.errors) && r.errors.length > 0, `a real partial commit: ${JSON.stringify(r)}`);
    assert.equal(partialLedgerRows(platform), 1, 'its ledger row has file_hash NULL');
    host.closeCapture();
    assert.ok(fs.existsSync(fileOf(ACC, platform)), 'the window save kept the held file');
    await assertSavedWithErrors(platform, `${platform} window save with errors`);
  });

  test(`R95a/R95c ${platform}: a held save that commits with errors says so in plain words; the run is then never saved again`, async () => {
    resetHost();
    freshDb(platform);
    holdFullRun(platform);
    const raw = readHeldRaw(ACC, platform);
    const ledger = ledgerCount();
    const undo = failOnePitchRow(platform);
    let s;
    try { s = await host.saveHeldRun({ accountId: ACC, platform }); } finally { undo(); }
    assert.deepEqual(s, { ok: true, savedWithErrors: true, message: SAVED_PARTLY }, JSON.stringify(s));
    assert.doesNotMatch(JSON.stringify(s), R95_LEAK, 'no import or database text');
    assert.equal(ledgerCount(), ledger + 1, 'the commit landed');
    assert.equal(partialLedgerRows(platform), 1, 'with file_hash NULL');
    assert.equal(readHeldRaw(ACC, platform), raw, 'the file is kept, byte-identical');
    await assertSavedWithErrors(platform, `${platform} held save with errors`);
  });
}

test('R95a: under the team lease a portal run saved with errors is refused before the lease is taken; nothing is imported', async () => {
  resetHost();
  freshDb('groover');
  const o = openWindow('groover');
  feed('groover');
  const undo = failOnePitchRow('groover');
  try { assert.equal((await host.importCurrentRun(o.runId)).ok, true); } finally { undo(); }
  host.closeCapture();
  const raw = readHeldRaw(ACC, 'groover');
  const ledger = ledgerCount();
  const team = teamWithServer('groover');
  try {
    const res = await host.openCapture(ACC, 'groover', null, { resume: true });
    assert.equal(res.code, 'E_HELD_SAVED_WITH_ERRORS', JSON.stringify(res));
    const s = await host.saveHeldRun({ accountId: ACC, platform: 'groover' });
    assert.equal(s.code, 'E_HELD_SAVED_WITH_ERRORS', JSON.stringify(s));
    assert.equal(s.error, SAVED_WITH_ERRORS);
    assert.equal(team.server.catchUps, 0, 'no lease taken, no catch-up');
    assert.equal(team.published.length, 0, 'nothing published');
    assert.equal(ledgerCount(), ledger);
    assert.equal(readHeldRaw(ACC, 'groover'), raw);
    assertListedSavedWithErrors('groover', 'groover leased');
  } finally { teamOff(); }
});

test('R95d: when the saved-with-errors check throws, the run is listed as an ordinary run, nothing is removed and nothing is imported', async () => {
  resetHost();
  freshDb('groover');
  const o = openWindow('groover');
  feed('groover');
  const undo = failOnePitchRow('groover');
  try { assert.equal((await host.importCurrentRun(o.runId)).ok, true); } finally { undo(); }
  host.closeCapture();
  const raw = readHeldRaw(ACC, 'groover');
  const ledger = ledgerCount();
  const rq = require('../electron/v2/read-models/run-quality-read-model');
  const real = rq.isRunSavedWithErrors;
  rq.isRunSavedWithErrors = () => { throw new Error('R95_INJECTED_FAULT sqlite'); };
  try {
    const [row] = host.listHeld();
    assert.equal(row.maybeSaved, false, JSON.stringify(row));
    assert.equal(row.canSave, true, 'listed as an ordinary run');
    assert.equal(row.reason, null);
    const s = await host.saveHeldRun({ accountId: ACC, platform: 'groover' });
    assert.deepEqual(s, { ok: false, code: 'E_HELD_SAVE_FAILED', error: SAVE_FAILED }, 'the save cannot tell, so it imports nothing');
  } finally { rq.isRunSavedWithErrors = real; }
  assert.equal(ledgerCount(), ledger, 'nothing imported');
  assert.equal(readHeldRaw(ACC, 'groover'), raw, 'nothing removed or changed');
  assertListedSavedWithErrors('groover', 'groover once the check works again');
});

test('R95b/R95c spotify: a run saved with errors stays an ordinary run; a retry that is partial again says so in plain words, a clean retry removes the file', async () => {
  resetHost();
  freshDb('spotify');
  const o = openWindow('spotify');
  feed('spotify');
  // Spotify has no per-row write error the import catches (a release that
  // fails to write throws and fails the whole commit), so the partial commit
  // is simulated as the reviewer's probe does: file_hash NULL plus an error.
  const real = syncImport.commitSyncImport;
  const partly = (...a) => {
    const out = real(...a);
    getDb().prepare('UPDATE stream_imports SET file_hash = NULL').run();
    return { ...out, errors: [R95_FAULT] };
  };
  syncImport.commitSyncImport = partly;
  let r1;
  try { r1 = await host.importCurrentRun(o.runId); } finally { syncImport.commitSyncImport = real; }
  assert.equal(r1.ok, true);
  assert.deepEqual(r1.errors, [R95_FAULT], 'the window\'s own save answer does not change');
  host.closeCapture();
  const raw = readHeldRaw();
  let [row] = host.listHeld();
  assert.equal(row.maybeSaved, false, JSON.stringify(row));
  assert.equal(row.canSave, true, 'listed as an unsaved run, Save on');
  assert.equal(row.canResume, true);
  assert.equal(row.reason, null);
  const ledger = ledgerCount();
  syncImport.commitSyncImport = partly;
  let s1;
  try { s1 = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' }); } finally { syncImport.commitSyncImport = real; }
  assert.deepEqual(s1, { ok: true, savedWithErrors: true, message: SAVED_PARTLY }, JSON.stringify(s1));
  assert.doesNotMatch(JSON.stringify(s1), R95_LEAK);
  assert.equal(ledgerCount(), ledger + 1, 'the retry ran');
  assert.equal(readHeldRaw(), raw, 'the file is kept, byte-identical');
  [row] = host.listHeld();
  assert.equal(row.canSave, true, 'still an unsaved run');
  assert.equal(row.maybeSaved, false);
  const s2 = await host.saveHeldRun({ accountId: ACC, platform: 'spotify' });
  assert.equal(s2.ok, true, JSON.stringify(s2));
  assert.equal(s2.savedWithErrors, undefined, 'a clean save says nothing of errors');
  assert.deepEqual(s2.errors, []);
  assert.equal(ledgerCount(), ledger + 2);
  assert.equal(fs.existsSync(fileOf(ACC, 'spotify')), false, 'a clean save removes the file');
  assert.deepEqual(host.listHeld(), []);
});

test('R95b: after a partial commit, a second import of the same capture adds only a ledger row on the streaming sites, and status events on Groover', () => {
  const { tableCounts } = require('./helpers/capture-replay-run.js');
  // What the identical second import adds besides its ledger row, measured on
  // the recorded corpus (partial simulated as file_hash NULL on the whole run).
  // The second import runs an hour later, as a retry does: status events of
  // the same instant are folded, of a later one they are recorded again.
  const want = {
    spotify: {}, amazon: {}, pandora: {}, apple: {},
    groover: { pitch_status_events: 2 }, submithub: {}, dailyplaylists: {},
  };
  try {
  for (const platform of Object.keys(want)) {
    setNow(FIXED_NOW);
    const first = importReplay(platform, { domResults: domOf(platform), now: NOW });
    assert.equal(first.result && first.result.ok, true, `${platform}: the first import commits`);
    getDb().prepare('UPDATE stream_imports SET file_hash = NULL').run();
    const before = tableCounts(getDb());
    const { payload } = replayRun(platform, { domResults: domOf(platform), now: NOW });
    setNow(FIXED_NOW + 3600000);
    const pv = syncImport.buildSyncPreview(ACC, payload);
    assert.ok(pv.token, `${platform}: the identical payload is not short-circuited: ${pv.error || ''}`);
    const res = syncImport.commitSyncImport(ACC, pv.token);
    assert.equal(res.ok, true, platform);
    const after = tableCounts(getDb());
    const delta = {};
    for (const k of Object.keys(after)) if (after[k] !== before[k] && k !== 'stream_imports') delta[k] = after[k] - before[k];
    assert.equal(after.stream_imports - before.stream_imports, 1, `${platform}: one more ledger row`);
    assert.deepEqual(delta, want[platform], `${platform}: ${JSON.stringify(delta)}`);
  }
  } finally { setNow(FIXED_NOW); }
});
