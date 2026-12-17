'use strict';

// PLAN-TEAM-SYNC U7: the capture window under the team capture lock.
//
// capture-host.js driven with Electron stubbed (records show / moveTop / focus /
// center, views, sends) and the REAL U5 lease manager on fake timers with a
// fake lease transport. The local import is stubbed at the sync-import seam so
// a commit can be held open; U6's publisher is a fake.
//
// Pins: no capture starts without a lease; idle resets on input (focus is not
// input); the countdown shows at 4:00 and the window is raised; Submit from the
// overlay commits, publishes and closes; cap / idle during a commit defer; lost
// discards partials; flag off = today's path (sync return, no lease, no team
// fields).

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('module');
const fs = require('fs');
const os = require('os');
const path = require('path');
const EE = require('events');

process.env.ALLOW_LEGACY_COLLECTION = '1';
process.env.SA_ENABLE_COLLECTION = '1';
process.env.SA_UNATTENDED = '1'; // the raise must never steal focus in a test
delete process.env.SA_TEAM_CAPTURE;

const UD = fs.mkdtempSync(path.join(os.tmpdir(), 'team-sync-u7-'));
const SEC = 1000;
const MIN = 60 * SEC;

// ── Electron stub ────────────────────────────────────────────────────────────
const handlers = {};
const views = [];
const wins = [];
const broadcasts = [];
const dockBounces = [];
let wcId = 1;
class WC extends EE {
  constructor() { super(); this.id = wcId++; this.sent = []; this.closed = false; this.mainFrame = { url: '', framesInSubtree: [] }; }
  getURL() { return 'https://artists.spotify.com/'; }
  isDestroyed() { return this.closed; }
  close() { this.closed = true; }
  send(ch, data) { this.sent.push({ ch, data }); }
  focus() { this.focused = (this.focused || 0) + 1; }
  setAudioMuted() {}
  setWindowOpenHandler() {}
  loadFile(f) { this.file = f; return Promise.resolve(); }
  loadURL() { return Promise.resolve(); }
  executeJavaScript() { return Promise.resolve({ hasForm: false, hasUser: false, username: '', password: '' }); }
  get debugger() { return { attach() {}, detach() {}, on() {}, removeListener() {}, sendCommand() { return Promise.resolve(); }, isAttached() { return false; } }; }
}
class View {
  constructor(opts) { this.opts = opts; this.webContents = new WC(); this.visible = true; views.push(this); }
  setBounds(b) { this.bounds = b; }
  setVisible(v) { this.visible = v; }
  setBackgroundColor(c) { this.bg = c; }
}
class Win extends EE {
  constructor(opts) {
    super();
    this.opts = opts; this.calls = []; this.destroyed = false; this.children = [];
    this.contentView = {
      addChildView: (v) => { this.children = this.children.filter((x) => x !== v); this.children.push(v); },
      removeChildView: (v) => { this.children = this.children.filter((x) => x !== v); },
    };
    wins.push(this);
  }
  getContentSize() { return [1652, 900]; }
  show() { this.calls.push('show'); }
  moveTop() { this.calls.push('moveTop'); }
  focus() { this.calls.push('focus'); }
  center() { this.calls.push('center'); }
  isMinimized() { return false; }
  close() {}
  isDestroyed() { return this.destroyed; }
  destroy() { this.destroyed = true; this.emit('closed'); }
}
const ses = {
  setPermissionRequestHandler() {}, setPermissionCheckHandler() {}, getUserAgent: () => 'Mozilla Electron/41', setUserAgent() {},
  cookies: { flushStore: async () => {} },
};
const electron = {
  BaseWindow: Win, WebContentsView: View,
  BrowserWindow: { getAllWindows: () => [{ isDestroyed: () => false, webContents: { send: (ch, d) => broadcasts.push({ ch, d }) } }] },
  ipcMain: { on: (c, f) => { handlers[c] = f; }, handle: (c, f) => { handlers[c] = f; }, removeHandler() {} },
  session: { fromPartition: () => ses },
  app: {
    getPath: () => UD, getName: () => 'Fanmetrics', isPackaged: false, getVersion: () => '1.8.0',
    dock: { bounce: (k) => { dockBounces.push(k); return 1; } },
    focus: () => { throw new Error('a test must never steal focus'); },
  },
  safeStorage: {
    isEncryptionAvailable: () => true,
    encryptString: (s) => Buffer.from('ENC:' + s),
    decryptString: (b) => b.toString().slice(4),
    getSelectedStorageBackend: () => 'keychain',
  },
  shell: { openExternal: () => Promise.resolve() },
};

// ── Import seam: held-open commits, a reader switch ─────────────────────────
const importer = {
  commits: 0,
  hold: null,         // a promise the next commit waits on
  reader: false,
  db: null,           // review F1: the commit writes a Spotify row here (rollback pins)
};
const noop = () => {};
const origLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'electron') return electron;
  if (request === 'electron-log') return { info: noop, warn: noop, error: noop, debug: noop, transports: { file: {} } };
  const fromHost = parent && /capture[\\/]capture-host\.js$/.test(parent.filename);
  if (fromHost) {
    if (request === '../ipc-handlers') return { _isAllowedExternalUrl: () => false };
    if (request === '../sync-import') {
      return {
        buildSyncPreview: () => ({ ok: true, token: 'tok' }),
        commitSyncImport: async () => {
          if (importer.hold) await importer.hold;
          importer.commits += 1;
          if (importer.db) importer.db.prepare("INSERT INTO daily_snapshots (account_id, platform_key, snapshot_date, followers) VALUES (?, 'spotify', ?, ?)").run(ACC, `2026-10-0${importer.commits}`, 100 + importer.commits);
          return { ok: true, imported: 1, updated: 0, skipped: 0, errors: [] };
        },
        tombstonedImportRefusal: () => null,
      };
    }
    if (request === '../shared/locks') return { withLock: (_k, fn) => fn(), LOCK_RELEASES: (id) => `releases:${id}` };
    if (request === '../shared/edition-confirmed-role') return { isConfirmedReader: () => importer.reader };
    if (request === '../scrape-gate') return { isDestructivePending: () => false, beginScrape: noop, endScrape: noop };
    if (request === '../v2/db/helpers/db-safe') return { getDbSafe: () => null };
    if (request === '../store/settings-store') return { loadSettings: () => ({}) };
    if (request === './capture-history-context') return { historyContext: () => null, nextCaptureFor: () => null };
    if (request === './drift-sentinel') return { createRunWatcher: () => null };
  }
  return origLoad.apply(this, arguments);
};

const { CaptureRun } = require('../electron/capture/capture-session');
// Every run has something captured; what it is does not matter at this seam.
CaptureRun.prototype.buildPayload = function () { return this._noPayload ? null : { platform: this.platform, kind: 'streaming' }; };

const host = require('../electron/capture/capture-host');
const teamCapture = require('../electron/capture/team-capture');
const { createCaptureLeaseManager } = require('../electron/team/capture-lease');

process.on('exit', () => {
  try { host.closeCapture(); } catch (_) {}
  Module._load = origLoad;
  try { fs.rmSync(UD, { recursive: true, force: true }); } catch (_) {}
});

// ── Fake time (the manager's clock + timers) ────────────────────────────────
function makeTime() {
  let wall = Date.UTC(2026, 9, 19, 10, 0, 0);
  let mono = 1000;
  let seq = 0;
  const queue = new Map();
  const flush = async () => { for (let i = 0; i < 10; i += 1) await new Promise((r) => setImmediate(r)); };
  const add = (fn, ms, interval) => { seq += 1; queue.set(seq, { id: seq, at: mono + Math.max(0, ms), fn, interval: interval ? Math.max(1, ms) : 0 }); return seq; };
  return {
    timers: {
      setTimeout: (fn, ms) => add(fn, ms, false), clearTimeout: (id) => { queue.delete(id); },
      setInterval: (fn, ms) => add(fn, ms, true), clearInterval: (id) => { queue.delete(id); },
    },
    clock: { now: () => wall, monotonic: () => mono },
    get wall() { return wall; },
    flush,
    async advance(ms) {
      const target = mono + ms;
      await flush();
      for (;;) {
        let next = null;
        for (const e of queue.values()) if (e.at <= target && (!next || e.at < next.at || (e.at === next.at && e.id < next.id))) next = e;
        if (!next) break;
        wall += next.at - mono; mono = next.at;
        if (next.interval) next.at += next.interval; else queue.delete(next.id);
        next.fn();
        await flush();
      }
      wall += target - mono; mono = target;
      await flush();
    },
  };
}

function makeTransport(time) {
  const t = { calls: [], acquireAnswer: null, beatAnswer: null };
  t.acquire = async (a) => {
    t.calls.push({ name: 'acquire', a });
    if (t.acquireAnswer) return t.acquireAnswer(a);
    return { lease_id: 'L1', fence: 7, server_now: new Date(time.wall).toISOString(), hard_expires_at: new Date(time.wall + 45 * MIN).toISOString(), head_seq: 3 };
  };
  t.heartbeat = async (a) => { t.calls.push({ name: 'heartbeat', a }); return t.beatAnswer ? t.beatAnswer(a) : { lease_id: 'L1', fence: 7, server_now: new Date(time.wall).toISOString() }; };
  t.release = async (a) => { t.calls.push({ name: 'release', a }); return { ok: true, end_reason: t.endReason || null }; };
  t.status = async () => [];
  t.released = () => t.calls.filter((c) => c.name === 'release').map((c) => c.a.reason);
  return t;
}

const ACC = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

function memDb() {
  const { DatabaseSync } = require('node:sqlite');
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE daily_snapshots (account_id TEXT NOT NULL, platform_key TEXT NOT NULL, snapshot_date TEXT NOT NULL, followers INTEGER)');
  db.prepare("INSERT INTO daily_snapshots VALUES (?, 'spotify', '2026-09-30', 90)").run(ACC);
  return db;
}
const spotifyRows = (db) => db.prepare("SELECT rowid, * FROM daily_snapshots WHERE platform_key = 'spotify' ORDER BY rowid").all();

function setup({ enabled = true, signedIn = true, publisher } = {}) {
  teamCapture._resetForTests();
  importer.commits = 0; importer.hold = null; importer.reader = false; importer.db = memDb();
  views.length = 0; wins.length = 0; broadcasts.length = 0; dockBounces.length = 0;
  const time = makeTime();
  const transport = makeTransport(time);
  const blocks = { started: 0, stopped: 0 };
  const lease = createCaptureLeaseManager({
    transport,
    getContext: async () => (signedIn ? { signedIn: true, orgId: 'org-1', installId: 'install-A' } : { signedIn: false }),
    clock: time.clock, timers: time.timers,
    powerSaveBlocker: { start: () => { blocks.started += 1; return 42; }, stop: () => { blocks.stopped += 1; } },
  });
  const published = [];
  const pub = publisher || { publishNow: async (partition, l) => { published.push({ partition, lease: l }); return { ok: true, seq: 4 }; } };
  const db = importer.db;
  teamCapture.configureTeamCapture({ enabled, lease, servicePublisher: pub, getDb: () => db, publishRetryMs: 0 });
  return { time, transport, lease, published, blocks, db };
}

const pageViewOf = () => views[0];
const panelViewOf = () => views[1];
const overlayViewOf = () => views[2] || null;
const lastOverlayState = () => {
  const o = overlayViewOf();
  const s = o ? o.webContents.sent.filter((m) => m.ch === host.OVERLAY.STATE) : [];
  return s.length ? s[s.length - 1].data : null;
};
const overlayReady = () => handlers[host.OVERLAY.READY]({ sender: overlayViewOf().webContents });
const closedBroadcast = () => broadcasts.map((b) => b.d).filter((d) => d && d.state === 'closed').pop() || null;

async function openSpotify(env) {
  const out = await host.openCapture(ACC, 'spotify', null);
  await env.time.flush();
  return out;
}

// ── Flag off: today's behaviour ─────────────────────────────────────────────

test('flag off: openCapture returns synchronously, takes no lease, and the DTO carries no team fields', async () => {
  const env = setup({ enabled: false });
  const out = host.openCapture(ACC, 'spotify', null);
  assert.equal(typeof (out && out.then), 'undefined', 'not a promise');
  assert.equal(out.ok, true);
  assert.equal(env.transport.calls.length, 0, 'no lease call');
  const dto = host.getCaptureStatus();
  assert.equal('team' in dto, false);
  assert.equal(views.length, 2, 'page + panel only, no overlay');
  host.closeCapture();
  const closed = closedBroadcast();
  assert.deepEqual(Object.keys(closed).sort(), ['platform', 'runId', 'state']);
  assert.equal(env.transport.released().length, 0);
});

test('flag on, pitching platform: takes the ONE pitches lease, publishes the pitches partition (owner 2026-10-19)', async () => {
  const env = setup();
  const out = await host.openCapture(ACC, 'groover', null);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.equal(out.lease.service, 'pitches');
  assert.equal(env.transport.calls.find((c) => c.name === 'acquire').a.service, 'pitches');
  assert.equal(host.getCaptureStatus().platform, 'groover');
  assert.equal(host.getCaptureStatus().team.service, 'pitches');
  host.closeCapture();
  await env.time.flush();
  assert.deepEqual(env.transport.released(), ['released']);
});

test('flag on, pitching platform held by a teammate: no window, the refusal words pitching', async () => {
  const env = setup();
  env.transport.acquireAnswer = () => ({ ok: false, code: 'E_LEASE_HELD', holder: { user: 'Zoe', artist: 'Delia', since: null } });
  const out = await host.openCapture(ACC, 'submithub', null);
  assert.equal(out.code, 'E_LEASE_HELD');
  assert.match(out.error, /Zoe is working on pitches for Delia/);
  assert.match(out.error, /the pitching logins/);
  assert.equal(wins.length, 0, 'no window');
});

// ── No lease, no capture ────────────────────────────────────────────────────

test('held lease: no window opens, and the refusal names who holds it', async () => {
  const env = setup();
  env.transport.acquireAnswer = () => ({ ok: false, code: 'E_LEASE_HELD', holder: { user: 'Zoe', artist: 'Delia', since: null } });
  const out = await openSpotify(env);
  assert.equal(out.code, 'E_LEASE_HELD');
  assert.match(out.error, /Zoe is capturing Spotify for Delia/);
  assert.equal(wins.length, 0, 'no window');
  assert.equal(host.getCaptureStatus(), null);
});

test('offline / signed out: no window, plain reason', async () => {
  const env = setup({ signedIn: false });
  const out = await openSpotify(env);
  assert.equal(out.code, 'E_LEASE_OFFLINE');
  assert.match(out.error, /Sign in to your team/);
  assert.equal(wins.length, 0);
  assert.equal(env.transport.calls.length, 0, 'acquire never reached the relay');
});

// ── Idle: input resets, focus does not, 4:00 raises + countdown ─────────────

test('idle clock: input resets it, focusing the window does not; 4:00 raises the window and shows the countdown', async () => {
  const env = setup();
  const out = await openSpotify(env);
  assert.equal(out.ok, true);
  assert.equal(out.lease.service, 'spotify');
  assert.equal(env.blocks.started, 1, 'powerSaveBlocker on');
  const win = wins[0];

  await env.time.advance(3 * MIN);
  pageViewOf().webContents.emit('input-event', {}, { type: 'mouseWheel' });
  await env.time.advance(3 * MIN + 30 * SEC); // 3:30 since the wheel: no warning yet
  assert.equal(overlayViewOf(), null, 'no overlay before 4:00 idle');
  assert.deepEqual(win.calls, []);

  win.emit('focus'); // focus is not activity
  panelViewOf().webContents.emit('input-event', {}, { type: 'mouseMove', movementX: 0, movementY: 0 }); // no movement
  await env.time.advance(31 * SEC); // 4:01 since the wheel
  assert.ok(overlayViewOf(), 'overlay view created');
  assert.deepEqual(win.calls.slice(0, 4), ['show', 'moveTop', 'focus', 'center'], 'raised and centred');
  assert.deepEqual(dockBounces, ['critical']);
  assert.equal(win.children[win.children.length - 1], overlayViewOf(), 'overlay is the top view');
  assert.match(overlayViewOf().webContents.file, /overlay[\\/]overlay\.html$/);
  assert.equal(overlayViewOf().opts.webPreferences.sandbox, true);
  assert.match(overlayViewOf().opts.webPreferences.preload, /overlay-preload\.js$/);

  overlayReady();
  const st = lastOverlayState();
  assert.equal(st.visible, true);
  assert.equal(st.mode, 'idle');
  assert.ok(st.endsAt - Date.now() > 50 * SEC && st.endsAt - Date.now() <= 60 * SEC);
  assert.equal(host.getCaptureStatus().team.warning, 'idle');

  // Real input in the page dismisses and resets.
  pageViewOf().webContents.emit('input-event', {}, { type: 'keyDown' });
  await env.time.flush();
  assert.equal(host.getCaptureStatus().team.warning, null);
  assert.equal(lastOverlayState().visible, false);
  assert.equal(overlayViewOf().visible, false);
  await env.time.advance(3 * MIN + 50 * SEC);
  assert.equal(host.getCaptureStatus().team.warning, null, 'clock was reset by the key');
  host.closeCapture();
  await env.time.flush();
  assert.deepEqual(env.transport.released(), ['released']);
  assert.equal(env.blocks.stopped, 1);
});

test('"Keep going" from the overlay resets the idle clock; network data does not dismiss a shown countdown', async () => {
  const env = setup();
  await openSpotify(env);
  await env.time.advance(4 * MIN + SEC);
  overlayReady();
  assert.equal(host.getCaptureStatus().team.warning, 'idle');
  host._teamActivity(undefined, 'network');
  host._teamActivity(undefined, 'nav');
  assert.equal(host.getCaptureStatus().team.warning, 'idle', 'only input dismisses');
  handlers[host.OVERLAY.KEEP]({ sender: overlayViewOf().webContents });
  await env.time.flush();
  assert.equal(host.getCaptureStatus().team.warning, null);
  await env.time.advance(3 * MIN + 59 * SEC);
  assert.equal(host.getCaptureStatus().team.warning, null);
  // A sender that is not the overlay is ignored.
  await env.time.advance(2 * SEC);
  assert.equal(host.getCaptureStatus().team.warning, 'idle');
  handlers[host.OVERLAY.KEEP]({ sender: pageViewOf().webContents });
  assert.equal(host.getCaptureStatus().team.warning, 'idle');
  host.closeCapture();
  await env.time.flush();
});

test('idle 5:00: the run ends, nothing is imported, the window closes and the lease is released as idle', async () => {
  const env = setup();
  await openSpotify(env);
  await env.time.advance(5 * MIN + SEC);
  assert.equal(host.getCaptureStatus(), null, 'window torn down');
  assert.equal(wins[0].destroyed, true);
  assert.equal(importer.commits, 0, 'partials discarded');
  assert.deepEqual(env.transport.released(), ['idle']);
  const closed = closedBroadcast();
  assert.equal(closed.team.endReason, 'idle');
  assert.match(closed.team.message, /5 minutes without activity/);
  assert.equal(env.blocks.stopped, 1);
  assert.equal(overlayViewOf().webContents.closed, true, 'overlay view closed with the window');
});

// ── Submit from the overlay ─────────────────────────────────────────────────

test('Submit capture from the overlay commits under the lease, publishes the service partition, then closes and releases', async () => {
  const env = setup();
  await openSpotify(env);
  await env.time.advance(4 * MIN + SEC);
  overlayReady();
  handlers[host.OVERLAY.SUBMIT]({ sender: overlayViewOf().webContents });
  await env.time.flush();
  await env.time.flush();
  assert.equal(importer.commits, 1, 'local commit');
  assert.equal(env.published.length, 1);
  assert.equal(env.published[0].partition, `artist:${ACC}:spotify`);
  assert.equal(env.published[0].lease.leaseId, 'L1');
  assert.equal(env.published[0].lease.fence, 7);
  assert.equal(host.getCaptureStatus(), null, 'window closed after the submit');
  assert.deepEqual(env.transport.released(), ['released']);
  assert.equal(closedBroadcast().team.shareState, 'shared');
});

test('review F1: a publish that never lands undoes the local import, says nothing was saved, and the run stays open for a retry', async () => {
  let fail = true;
  const calls = [];
  const env = setup({ publisher: { publishNow: async (partition) => {
    calls.push(partition);
    if (fail) { const e = new Error('relay unreachable'); e.code = 'E_RELAY_OFFLINE'; throw e; }
    return { ok: true, seq: 2 };
  } } });
  const before = spotifyRows(env.db);
  await openSpotify(env);
  const res = await host.importCurrentRun();
  assert.equal(res.ok, false);
  assert.equal(importer.commits, 1, 'the local commit ran');
  assert.equal(res.error, 'Couldn\u2019t reach the team server \u2014 nothing was saved. Try again.');
  assert.doesNotMatch(JSON.stringify(res), /not shared yet/);
  assert.deepEqual(spotifyRows(env.db), before, 'the import is undone byte for byte');
  const st = host.getCaptureStatus();
  assert.ok(st, 'the window stays open');
  assert.equal(st.team.shareState, 'failed');
  assert.equal(st.team.shareError, res.error);
  assert.deepEqual(env.transport.released(), [], 'the lease is kept while the window is open');
  // Try again: this time the team answers -> the import lands and is shared.
  fail = false;
  const again = await host.importCurrentRun();
  assert.equal(again.ok, true, JSON.stringify(again));
  assert.equal(again.shared, true);
  assert.equal(spotifyRows(env.db).length, before.length + 1, 'the retried import is kept');
  host.closeCapture();
  await env.time.flush();
});

test('review F1: the Submit overlay keeps the window open when the import was undone', async () => {
  const env = setup({ publisher: { publishNow: async () => ({ ok: false, code: 'E_SERVICE_BASE_STALE', error: 'someone shared newer numbers' }) } });
  const before = spotifyRows(env.db);
  await openSpotify(env);
  const res = await host.importCurrentRun();
  assert.equal(res.ok, false);
  assert.deepEqual(spotifyRows(env.db), before);
  assert.ok(host.getCaptureStatus(), 'still open');
  host.closeCapture();
  await env.time.flush();
  assert.deepEqual(env.transport.released(), ['released']);
});

// ── Never cut a commit ──────────────────────────────────────────────────────

test('cap at 40:00 while a commit is in flight: the end waits, the commit lands, then the run ends as cap', async () => {
  const env = setup();
  await openSpotify(env);
  // Keep the run active so only the cap matters.
  for (let m = 0; m < 39; m += 1) { await env.time.advance(MIN); pageViewOf().webContents.emit('input-event', {}, { type: 'mouseDown' }); }
  await env.time.flush();
  assert.equal(host.getCaptureStatus().team.warning, 'cap', 'cap warning at 39:00');
  assert.ok(wins[0].calls.includes('center'));
  let release;
  importer.hold = new Promise((r) => { release = r; });
  const importing = host.importCurrentRun();
  await env.time.flush();
  await env.time.advance(2 * MIN); // past 40:00
  assert.ok(host.getCaptureStatus(), 'window still open during the commit');
  assert.deepEqual(env.transport.released(), [], 'no release mid-commit');
  release();
  const res = await importing;
  await env.time.advance(1); // the manager re-checks the cap the moment the commit settles
  assert.equal(res.ok, true);
  assert.equal(importer.commits, 1, 'the commit landed');
  assert.equal(env.published.length, 1, 'and was published');
  assert.equal(host.getCaptureStatus(), null, 'then the run ended');
  assert.deepEqual(env.transport.released(), ['cap']);
  assert.equal(closedBroadcast().team.endReason, 'cap');
});

test('idle 5:00 while a commit is in flight is deferred; the commit counts as activity and the run goes on', async () => {
  const env = setup();
  await openSpotify(env);
  await env.time.advance(4 * MIN + 30 * SEC);
  let release;
  importer.hold = new Promise((r) => { release = r; });
  const importing = host.importCurrentRun();
  await env.time.flush();
  await env.time.advance(2 * MIN); // 6:30 idle
  assert.ok(host.getCaptureStatus(), 'not ended mid-commit');
  release();
  assert.equal((await importing).ok, true);
  await env.time.flush();
  assert.ok(host.getCaptureStatus(), 'still open after the commit');
  assert.equal(host.getCaptureStatus().team.warning, null);
  assert.deepEqual(env.transport.released(), []);
  host.closeCapture();
  await env.time.flush();
});

test('closing the window from the panel mid-commit waits for the commit before tearing down', async () => {
  const env = setup();
  await openSpotify(env);
  let release;
  importer.hold = new Promise((r) => { release = r; });
  const importing = host.importCurrentRun();
  await env.time.flush();
  host.closeCapture();
  await env.time.flush();
  assert.ok(host.getCaptureStatus(), 'still open while the commit runs');
  release();
  await importing;
  await env.time.flush();
  assert.equal(host.getCaptureStatus(), null);
  assert.equal(importer.commits, 1);
  assert.deepEqual(env.transport.released(), ['released']);
});

// ── Lost ────────────────────────────────────────────────────────────────────

test('lost lease: partials discarded, window closed, plain reason; no new import is possible', async () => {
  const env = setup();
  await openSpotify(env);
  env.transport.beatAnswer = () => ({ ok: false, code: 'E_LEASE_LOST', reason: 'expired' });
  env.transport.endReason = 'force_expired';
  await env.time.advance(MIN + SEC); // first beat answers lost
  await env.time.flush();
  assert.equal(host.getCaptureStatus(), null);
  assert.equal(importer.commits, 0);
  const closed = closedBroadcast();
  assert.equal(closed.team.endReason, 'force_expired');
  assert.match(closed.team.message, /A team admin ended this Spotify capture/);
  assert.equal(env.blocks.stopped, 1);
  const again = await host.importCurrentRun();
  assert.match(again.error, /No capture session/);
});

test('lost while an import is in flight: the local import finishes, then the window closes', async () => {
  const env = setup();
  await openSpotify(env);
  let release;
  importer.hold = new Promise((r) => { release = r; });
  const importing = host.importCurrentRun();
  await env.time.flush();
  env.transport.beatAnswer = () => ({ ok: false, code: 'E_LEASE_LOST', reason: 'fence' });
  await env.time.advance(MIN + SEC);
  assert.ok(host.getCaptureStatus(), 'waits for the in-flight import');
  release();
  await importing;
  await env.time.flush();
  assert.equal(host.getCaptureStatus(), null);
  assert.equal(importer.commits, 1);
});

// ── Reader exception (PLAN §5.2) ────────────────────────────────────────────

test('a confirmed reader imports a streaming capture only under a live lease', async () => {
  let env = setup({ enabled: false });
  importer.reader = true;
  host.openCapture(ACC, 'spotify', null);
  const refused = await host.importCurrentRun();
  assert.equal(refused.code, 'E_READER_READ_ONLY', 'flag off: refused as today');
  host.closeCapture();

  env = setup();
  importer.reader = true;
  await openSpotify(env);
  const ok = await host.importCurrentRun();
  assert.equal(ok.ok, true);
  assert.equal(importer.commits, 1);
  host.closeCapture();
  await env.time.flush();
});

// ── Quit ────────────────────────────────────────────────────────────────────

test('releaseForQuit drives U5 attachQuitRelease: the lease is released and quit is not held after', async () => {
  const env = setup();
  const { attachQuitRelease } = require('../electron/team/capture-lease');
  teamCapture.installQuitRelease(attachQuitRelease, { setTimeout: env.time.timers.setTimeout });
  assert.equal(await teamCapture.releaseForQuit(), false, 'no lease: resolves at once');
  await openSpotify(env);
  const quitting = teamCapture.releaseForQuit();
  await env.time.flush();
  assert.equal(await quitting, true);
  assert.deepEqual(env.transport.released(), ['released']);
  host.closeCapture();
});

// ── Pure helpers ────────────────────────────────────────────────────────────

test('activity classification: input counts, focus/enter/leave and a still pointer do not', () => {
  const { isActivityInput } = teamCapture;
  for (const type of ['mouseDown', 'keyDown', 'mouseWheel', 'gestureScrollUpdate', 'char']) assert.equal(isActivityInput({ type }), true, type);
  for (const type of ['mouseEnter', 'mouseLeave', 'focus', 'blur', '']) assert.equal(isActivityInput({ type }), false, type);
  assert.equal(isActivityInput({ type: 'mouseMove', movementX: 0, movementY: 0 }), false);
  assert.equal(isActivityInput({ type: 'mouseMove', movementX: 3, movementY: 0 }), true);
  assert.equal(isActivityInput(null), false);
});

test('installTeamCapture and connectLeaseRelay are no-ops with the flag off', () => {
  teamCapture._resetForTests();
  teamCapture.configureTeamCapture({ enabled: false });
  assert.equal(teamCapture.installTeamCapture({}), false);
  assert.equal(teamCapture.connectLeaseRelay({ manager: {} }), null);
  assert.equal(teamCapture.teamLockApplies('spotify'), false);
});

test('protected files are untouched by U7', () => {
  const { execFileSync } = require('child_process');
  const root = path.join(__dirname, '..');
  const diff = execFileSync('git', ['diff', '--name-only', 'HEAD', '--', 'electron/tos-guard.js', 'electron/capture/contract.js'], { cwd: root }).toString().trim();
  assert.equal(diff, '');
});

test('opening a pitching capture over a leased one ends the leased run (lease released) before the new window opens', async () => {
  const env = setup();
  await openSpotify(env);
  const out = await host.openCapture(ACC, 'groover', null);
  await env.time.flush();
  assert.equal(out.ok, true);
  assert.deepEqual(env.transport.released(), ['released']);
  assert.equal(wins[0].destroyed, true);
  assert.equal(host.getCaptureStatus().platform, 'groover');
  // Owner 2026-10-19: the pitching run holds the pitches lease (never two at once).
  assert.equal(host.getCaptureStatus().team.service, 'pitches');
  host.closeCapture();
  await env.time.flush();
});

// ── Integration: server artist id, catch-up order, refusals ─────────────────

const AID = '11111111-2222-4333-8444-555555555555';

test('acquire takes the SERVER artist (resolveArtistId); catch-up runs after acquire and before the window, with that lease', async () => {
  const env = setup();
  const order = [];
  const origAcquire = env.transport.acquire;
  env.transport.acquire = async (a) => { order.push('acquire'); return origAcquire(a); };
  teamCapture.configureTeamCapture({
    resolveArtistId: async (acc) => { order.push(`resolve:${acc}`); return AID; },
    catchUp: async (partition, l) => { order.push(`catchUp:${partition}:${l.artistId}:${l.leaseId}:${l.fence}:windows=${wins.length}`); },
  });
  const out = await openSpotify(env);
  assert.equal(out.ok, true, JSON.stringify(out));
  assert.deepEqual(order, [`resolve:${ACC}`, 'acquire', `catchUp:artist:${ACC}:spotify:${AID}:L1:7:windows=0`]);
  assert.equal(env.transport.calls.find((c) => c.name === 'acquire').a.artistId, AID);
  assert.equal(wins.length, 1, 'the window opened after the catch-up');
  // The publish after the capture runs inside runCommit with the server artist.
  const res = await host.importCurrentRun();
  assert.equal(res.ok, true);
  assert.equal(env.published.length, 1);
  assert.equal(env.published[0].partition, `artist:${ACC}:spotify`);
  assert.equal(env.published[0].lease.artistId, AID);
  assert.equal(env.published[0].lease.accountId, ACC);
  host.closeCapture();
  await env.time.flush();
});

test('an artist with no team id: no acquire, no window, plain words', async () => {
  const env = setup();
  teamCapture.configureTeamCapture({ resolveArtistId: async () => null });
  const out = await openSpotify(env);
  assert.equal(out.code, 'E_SERVICE_NO_ARTIST');
  assert.match(out.error, /isn't shared with your team yet/);
  assert.equal(env.transport.calls.length, 0);
  assert.equal(wins.length, 0);
});

test('a refused catch-up releases the lease, opens nothing and says why in words', async () => {
  const env = setup();
  teamCapture.configureTeamCapture({
    resolveArtistId: async () => AID,
    catchUp: async () => { const e = new Error('E_SERVICE_REF_CLASH'); e.code = 'E_SERVICE_REF_CLASH'; throw e; },
  });
  const out = await openSpotify(env);
  await env.time.flush();
  assert.equal(out.code, 'E_SERVICE_REF_CLASH');
  assert.match(out.error, /could not catch up with the team's latest Spotify numbers first/);
  assert.doesNotMatch(out.error, /E_SERVICE/);
  assert.equal(wins.length, 0, 'no window');
  assert.deepEqual(env.transport.released(), ['released']);
  assert.equal(env.lease.current(), null);
  // A rebuilt server gets its own sentence.
  teamCapture.configureTeamCapture({ catchUp: async () => { const e = new Error('x'); e.code = 'E_SERVICE_SERVER_RESET'; throw e; } });
  const out2 = await openSpotify(env);
  assert.equal(out2.code, 'E_SERVICE_SERVER_RESET');
  assert.match(out2.error, /needs a reset on this computer first/);
});

test('a role that cannot capture streaming gets plain words (E_LEASE_NOT_PERMITTED)', () => {
  assert.match(teamCapture.leaseRefusalMessage('apple', { code: 'E_LEASE_NOT_PERMITTED' }), /Your role in this team can't capture Apple Music/);
});

test('endTeamCapture ends a leased run (lease released) and is a no-op without one', async () => {
  const env = setup();
  assert.equal(await host.endTeamCapture(), false);
  await openSpotify(env);
  assert.equal(await host.endTeamCapture(), true);
  assert.equal(host.getCaptureStatus(), null);
  assert.deepEqual(env.transport.released(), ['released']);
});
