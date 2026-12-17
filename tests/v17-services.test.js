'use strict';

// 1.7 U4 (UI-17-BUILD-PLAN §2): the engine lifecycle in main
// (electron/v17-services.js) and its main.js wiring. Fake clock, fake
// powerMonitor and a fetch spy; a real Files engine on a synthetic DB from the
// real migration runner for the pause and the quit-mid-copy cases. No Electron.

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'v17-services-'));
require.cache[require.resolve('electron')] = {
  id: require.resolve('electron'),
  filename: require.resolve('electron'),
  loaded: true,
  exports: { app: { getPath: () => TEST_BASE, getName: () => 'test', getVersion: () => '0.0.0' } },
};
try {
  const resolved = require.resolve('electron-log');
  require.cache[resolved] = { id: resolved, filename: resolved, loaded: true, exports: { info() {}, warn() {}, error() {}, debug() {} } };
} catch (_) { /* ok */ }

const { bootstrap, closeDatabase } = require('../electron/v2/db/index');
const S = require('../electron/v17-services');
const B = require('./fixtures/files/builders');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) {}
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {}
});

const db = bootstrap(path.join(TEST_BASE, 'fanmetrics.sqlite'));
const T0 = '2026-10-01T12:00:00.000Z';
db.prepare(`INSERT INTO accounts (id, name, created_at, updated_at) VALUES ('acc-mel', 'Elias Fry', ?, ?)`).run(T0, T0);

let dirN = 0;
const freshUserData = () => { dirN += 1; const d = path.join(TEST_BASE, `ud-${dirN}`); fs.mkdirSync(d, { recursive: true }); return d; };

// ── fakes ────────────────────────────────────────────────────────────────────

function fakeClock(start = Date.parse(T0)) {
  const c = { t: start, intervals: [] };
  c.now = () => c.t;
  c.setInterval = (fn, ms) => { const h = { fn, ms, unrefed: false, cleared: false, unref() { this.unrefed = true; } }; c.intervals.push(h); return h; };
  c.clearInterval = (h) => { if (h) h.cleared = true; };
  return c;
}

function fakePowerMonitor(idleSec = 0) {
  const pm = new EventEmitter();
  pm.idle = idleSec;
  pm.getSystemIdleTime = () => pm.idle;
  return pm;
}

/** A Files engine double that records what the lifecycle asked of it. */
function fakeIntakeFactory() {
  const calls = [];
  let lastOpts = null;
  const createIntake = (o) => {
    lastOpts = o;
    const rec = (name, out) => async (...a) => { calls.push(name); return typeof out === 'function' ? out(...a) : out; };
    return {
      filesRoot: path.join(o.userData, 'files'),
      start: rec('start', { cleanedTemp: 0, waiting: [{ queueId: 'q1' }, { queueId: 'q2' }] }),
      purgeAtIdle: rec('purgeAtIdle', (x) => ({ ok: true, idle: x && x.idle })),
      sweepOrphans: rec('sweepOrphans', { ok: true }),
      diskIntegrity: rec('diskIntegrity', { ok: true }),
      waiting: () => [{ queueId: 'q1' }],
      idle: async () => { calls.push('idle'); },
      pause: async () => { calls.push('pause'); },
      resume: () => { calls.push('resume'); },
    };
  };
  return { createIntake, calls, opts: () => lastOpts };
}

/** fetch spy: any call is a network request the test did not allow. */
function fetchSpy() {
  const calls = [];
  const f = async (url) => { calls.push(String(url)); return { ok: false, status: 599, error: 'blocked-by-test' }; };
  f.calls = calls;
  return f;
}

function memSecretStore(initial = {}) {
  const blob = JSON.parse(JSON.stringify(initial));
  return {
    blob,
    getEntry: (ns, key) => (blob[ns] && blob[ns][key] ? JSON.parse(JSON.stringify(blob[ns][key])) : null),
    setEntry: async (ns, key, v) => { blob[ns] = blob[ns] || {}; blob[ns][key] = JSON.parse(JSON.stringify(v)); },
  };
}

const flush = () => new Promise((r) => setImmediate(r));

// ── files lifecycle (fake engine, fake clock) ────────────────────────────────

test('files engine: contracts ask, never role-guarded (owner override: files on reader Macs)', () => {
  const fi = fakeIntakeFactory();
  const s = S.createV17Services({
    userData: freshUserData(),
    deps: { createIntake: fi.createIntake, powerMonitor: fakePowerMonitor() },
  });
  const o = fi.opts();
  assert.deepEqual(o.policy, { contracts: 'ask' });
  assert.equal(o.isWriter, undefined, 'no isWriter: a reader Mac adds its own files');
  assert.equal(s.isWriter, undefined, 'no role answer here: history-handlers owns the writer-only check');
  assert.equal(s.previewFor, undefined, 'Quick Look has one owner: files-handlers binds the sender window');
});

test('quit during an idle purge: no daily sweep starts after stop()', async () => {
  const fi = fakeIntakeFactory();
  let release;
  const gate = new Promise((r) => { release = r; });
  const order = [];
  const createIntake = (o) => {
    const e = fi.createIntake(o);
    e.purgeAtIdle = async () => { order.push('purge'); await gate; return { ok: true }; };
    e.sweepOrphans = async () => { order.push('sweep'); return { ok: true }; };
    e.diskIntegrity = async () => { order.push('integrity'); return { ok: true }; };
    return e;
  };
  const s = S.createV17Services({ userData: freshUserData(), deps: { createIntake, powerMonitor: fakePowerMonitor(900), ...fakeClock() } });
  await s.startFiles();
  const tick = s.idleTick('interval');
  while (!order.includes('purge')) await flush();
  const stopping = s.stop({ timeoutMs: 1000 });
  order.push('stop-called');
  release();
  const out = await tick;
  await stopping;
  assert.deepEqual(order, ['purge', 'stop-called'], 'the sweep never starts once quit began');
  assert.equal(out.swept, undefined);
});

test('no idle work while a collection sweep runs; the daily sweep stays due (critic U4-R1-1)', async () => {
  const fi = fakeIntakeFactory();
  const clock = fakeClock();
  const s = S.createV17Services({
    userData: freshUserData(),
    deps: { createIntake: fi.createIntake, powerMonitor: fakePowerMonitor(900), getDb: () => db, ...clock },
  });
  await s.startFiles();
  const iso = (ms) => new Date(ms).toISOString();
  db.prepare(`INSERT INTO scrape_runs (id, run_type, status, started_at) VALUES ('u4-live', 'scheduled', 'running', ?)`).run(iso(clock.t - 60e3));
  try {
    assert.equal(s.collectionRunning(), true);
    assert.deepEqual(await s.idleTick('interval'), { ran: false, why: 'sweep' });
    assert.deepEqual(await s.idleTick('lock'), { ran: false, why: 'sweep' }, 'a lock during a sweep waits too');
    assert.deepEqual(fi.calls.filter((c) => c !== 'start'), [], 'no purge, no orphan sweep, no integrity pass');

    // A leftover 'running' row older than 6 h is a crash remnant, not a sweep.
    db.prepare(`UPDATE scrape_runs SET started_at = ? WHERE id = 'u4-live'`).run(iso(clock.t - 7 * 3600e3));
    assert.equal(s.collectionRunning(), false);
    db.prepare(`UPDATE scrape_runs SET started_at = ? WHERE id = 'u4-live'`).run(iso(clock.t - 60e3));
  } finally {
    db.prepare(`DELETE FROM scrape_runs WHERE id = 'u4-live'`).run();
  }
  const t = await s.idleTick('interval');
  assert.equal(t.ran, true);
  assert.ok(t.swept && t.integrity, 'the daily sweep was still due after the deferral');
  assert.deepEqual(fi.calls.filter((c) => c !== 'start'), ['purgeAtIdle', 'sweepOrphans', 'diskIntegrity']);
});

test('a sweep that starts during the purge: purge only, daily sweep retried next tick', async () => {
  const fi = fakeIntakeFactory();
  let running = false;
  let purges = 0;
  const base = fi.createIntake;
  // The first purge is overtaken by a collection sweep starting.
  const createIntake = (o) => { const e = base(o); e.purgeAtIdle = async () => { fi.calls.push('purgeAtIdle'); purges += 1; if (purges === 1) running = true; return { ok: true }; }; return e; };
  const s = S.createV17Services({
    userData: freshUserData(),
    deps: { createIntake, powerMonitor: fakePowerMonitor(900), collectionRunning: () => running, ...fakeClock() },
  });
  await s.startFiles();
  const t1 = await s.idleTick();
  assert.equal(t1.ran, true);
  assert.equal(t1.swept, undefined);
  assert.ok(!fi.calls.includes('sweepOrphans'));
  running = false;
  const t2 = await s.idleTick();
  assert.ok(t2.swept && t2.integrity);
});

test('quit during the orphan sweep: no integrity pass after stop() (critic U4-R1-2)', async () => {
  const fi = fakeIntakeFactory();
  let release;
  const gate = new Promise((r) => { release = r; });
  const order = [];
  const createIntake = (o) => {
    const e = fi.createIntake(o);
    e.purgeAtIdle = async () => { order.push('purge'); return { ok: true }; };
    e.sweepOrphans = async () => { order.push('sweep'); await gate; return { ok: true }; };
    e.diskIntegrity = async () => { order.push('integrity'); return { ok: true }; };
    return e;
  };
  const s = S.createV17Services({ userData: freshUserData(), deps: { createIntake, powerMonitor: fakePowerMonitor(900), collectionRunning: () => false, ...fakeClock() } });
  await s.startFiles();
  const tick = s.idleTick('interval');
  while (!order.includes('sweep')) await flush();
  const stopping = s.stop({ timeoutMs: 1000 });
  order.push('stop-called');
  release();
  const out = await tick;
  await stopping;
  assert.deepEqual(order, ['purge', 'sweep', 'stop-called']);
  assert.equal(out.integrity, undefined);
});

test('the daily sweep time survives a relaunch (critic U4-R1-3)', async () => {
  const ud = freshUserData();
  const clock = fakeClock();
  const mk = () => {
    const fi = fakeIntakeFactory();
    const s = S.createV17Services({ userData: ud, deps: { createIntake: fi.createIntake, powerMonitor: fakePowerMonitor(900), collectionRunning: () => false, ...clock } });
    return { s, fi };
  };
  const a = mk();
  await a.s.startFiles();
  assert.ok((await a.s.idleTick()).swept, 'first launch ever: sweep');
  assert.equal(JSON.parse(fs.readFileSync(path.join(ud, 'files-lifecycle.json'), 'utf8')).lastSweepAt, clock.t);

  clock.t += 3 * 3600e3;
  const b = mk();
  await b.s.startFiles();
  const tb = await b.s.idleTick();
  assert.equal(tb.ran, true);
  assert.equal(tb.swept, undefined, 'relaunched 3 h later: purge only');

  clock.t += 21 * 3600e3;
  const c = mk();
  await c.s.startFiles();
  assert.ok((await c.s.idleTick()).swept, '24 h after the last sweep: sweep again');

  fs.writeFileSync(path.join(ud, 'files-lifecycle.json'), '{not json');
  const d = mk();
  await d.s.startFiles();
  assert.ok((await d.s.idleTick()).swept, 'an unreadable state file means sweep (never throw)');
});

test('read-only database: the engine is a reader and no idle work or timer runs', async () => {
  const fi = fakeIntakeFactory();
  const clock = fakeClock();
  const pm = fakePowerMonitor(9999);
  const s = S.createV17Services({
    userData: freshUserData(), readOnly: true,
    deps: { createIntake: fi.createIntake, powerMonitor: pm, ...clock },
  });
  assert.equal(fi.opts().policy.readOnly, true);
  s.startTimers();
  assert.equal(clock.intervals.length, 0);
  assert.deepEqual(await s.idleTick('lock'), { ran: false, why: 'read-only' });
  assert.ok(!fi.calls.includes('purgeAtIdle'));
});

test('start + idle + daily sweep on a fake clock', async () => {
  const fi = fakeIntakeFactory();
  const clock = fakeClock();
  const pm = fakePowerMonitor(0);
  const s = S.createV17Services({
    userData: freshUserData(),
    deps: { createIntake: fi.createIntake, powerMonitor: pm, ...clock },
  });
  const r = await s.startFiles();
  assert.equal(r.waiting.length, 2);
  assert.equal(s.waitingAtStart.length, 2, 'the "N files waiting" chip reads this; nothing opens by itself');
  assert.equal(fi.calls.filter((c) => c === 'start').length, 1);
  await s.startFiles();
  assert.equal(fi.calls.filter((c) => c === 'start').length, 1, 'start runs once');

  s.startTimers();
  assert.equal(clock.intervals.length, 1);
  const h = clock.intervals[0];
  assert.equal(h.ms, 10 * 60 * 1000);
  assert.equal(h.unrefed, true, 'the idle timer never keeps the app alive');
  assert.equal(pm.listenerCount('lock-screen'), 1);

  // Not idle long enough: nothing.
  pm.idle = 299;
  h.fn(); await flush(); await flush();
  assert.ok(!fi.calls.includes('purgeAtIdle'));

  // Idle 5 minutes: purge, and the first sweep + integrity of the day.
  pm.idle = 300;
  const t1 = await s.idleTick();
  assert.equal(t1.ran, true);
  assert.equal(t1.purged.idle, true);
  assert.ok(t1.swept && t1.integrity);
  assert.deepEqual(fi.calls.filter((c) => c !== 'start'), ['purgeAtIdle', 'sweepOrphans', 'diskIntegrity']);

  // Ten minutes later: purge only.
  clock.t += 10 * 60 * 1000;
  const t2 = await s.idleTick();
  assert.equal(t2.ran, true);
  assert.equal(t2.swept, undefined);

  // A day after the last sweep: sweep again.
  clock.t += 24 * 3600e3;
  const t3 = await s.idleTick();
  assert.ok(t3.swept && t3.integrity);
  assert.equal(fi.calls.filter((c) => c === 'sweepOrphans').length, 2);

  // The screen locks while the Mac is busy: purge anyway.
  pm.idle = 0;
  const before = fi.calls.filter((c) => c === 'purgeAtIdle').length;
  pm.emit('lock-screen');
  await flush(); await flush(); await flush();
  assert.equal(fi.calls.filter((c) => c === 'purgeAtIdle').length, before + 1);

  // Quit: timer cleared, listener gone, queue drained.
  const st = await s.stop({ timeoutMs: 1000 });
  assert.equal(st.drained, true);
  assert.equal(h.cleared, true);
  assert.equal(pm.listenerCount('lock-screen'), 0);
  assert.ok(fi.calls.includes('idle'));
  assert.deepEqual(await s.idleTick('lock'), { ran: false, why: 'stopped' });
});

test('one idle run at a time', async () => {
  const fi = fakeIntakeFactory();
  let release;
  const slow = new Promise((r) => { release = r; });
  const base = fi.createIntake;
  const createIntake = (o) => { const e = base(o); e.purgeAtIdle = async () => { fi.calls.push('purgeAtIdle'); await slow; return { ok: true }; }; return e; };
  const s = S.createV17Services({
    userData: freshUserData(),
    deps: { createIntake, powerMonitor: fakePowerMonitor(900), ...fakeClock() },
  });
  await s.startFiles();
  const a = s.idleTick();
  const b = s.idleTick();
  assert.equal(a, b, 'a second tick joins the running one');
  release();
  await a;
  assert.equal(fi.calls.filter((c) => c === 'purgeAtIdle').length, 1);
});

test('stop is bounded when the queue never drains', async () => {
  const fi = fakeIntakeFactory();
  const createIntake = (o) => { const e = fi.createIntake(o); e.idle = () => new Promise(() => {}); return e; };
  const s = S.createV17Services({ userData: freshUserData(), deps: { createIntake, powerMonitor: fakePowerMonitor(), ...fakeClock() } });
  const t = Date.now();
  const r = await s.stop({ timeoutMs: 30 });
  assert.equal(r.drained, false);
  assert.ok(Date.now() - t < 2000);
});

test('module instance: init once; getters; pause/resume pass through', async () => {
  S._resetV17ServicesForTests();
  assert.equal(S.getFilesEngine(), null);
  assert.equal(S.getCalendarService(), null);
  await S.pauseFiles(); S.resumeFiles(); // no instance: harmless
  const fi = fakeIntakeFactory();
  const clock = fakeClock();
  const opts = { userData: freshUserData(), deps: { createIntake: fi.createIntake, powerMonitor: fakePowerMonitor(), ...clock } };
  const a = S.initV17Services(opts);
  const b = S.initV17Services(opts);
  assert.equal(a, b);
  assert.equal(S.getV17Services(), a);
  assert.equal(S.getFilesEngine(), a.files);
  assert.equal(S.getCalendarService(), a.calendar);
  await S.pauseFiles(); S.resumeFiles();
  assert.ok(fi.calls.includes('pause') && fi.calls.includes('resume'));
  assert.equal(clock.intervals.length, 1, 'init arms the idle timer');
  await S.stopV17Services({ timeoutMs: 100 });
  S._resetV17ServicesForTests();
});

// ── real Files engine ────────────────────────────────────────────────────────

const realOpts = (userData) => ({
  userData,
  deps: {
    powerMonitor: fakePowerMonitor(), ...fakeClock(),
    intakeOpts: { db, now: () => T0, freeBytes: async () => Infinity },
  },
});

test('a backup pause blocks a stage until resume (real engine)', async () => {
  db.exec('DELETE FROM file_items; DELETE FROM files; DELETE FROM intake_queue;');
  const ud = freshUserData();
  const s = S.createV17Services(realOpts(ud));
  await s.startFiles();
  const srcDir = path.join(TEST_BASE, 'desktop');
  fs.mkdirSync(srcDir, { recursive: true });
  const p = path.join(srcDir, `notes-${crypto.randomUUID()}.pdf`);
  fs.writeFileSync(p, B.pdf(`Tour notes ${crypto.randomUUID()}`));

  await s.pauseFiles();
  let done = false;
  const staged = s.files.stage(p).then((r) => { done = true; return r; });
  await new Promise((r) => setTimeout(r, 60));
  assert.equal(done, false, 'a stage waits while Backup holds the pause');
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM intake_queue').get().n, 0);
  s.resumeFiles();
  const r = await staged;
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM intake_queue').get().n, 1);
  await s.stop({ timeoutMs: 2000 });
});

test('quitting mid-copy leaves only a .part, and the next start deletes it (real engine)', async () => {
  const ud = freshUserData();
  // What a quit mid-copy leaves: an in-flight copy and nothing in the library.
  const tmp = path.join(ud, 'files-intake', 'tmp');
  fs.mkdirSync(tmp, { recursive: true });
  fs.writeFileSync(path.join(tmp, `${crypto.randomUUID()}.part`), Buffer.alloc(1024, 7));
  const s = S.createV17Services(realOpts(ud));
  const r = await s.startFiles();
  assert.ok(r && r.cleanedTemp >= 1, JSON.stringify(r));
  assert.deepEqual(fs.readdirSync(tmp), []);
  await s.stop({ timeoutMs: 2000 });
});

// ── calendar service ─────────────────────────────────────────────────────────

const CAL_TABLES = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'calendar_sources'").get();

function seedSource(email, { enabled = 1, lastSync = null } = {}) {
  const id = `src-${crypto.randomUUID()}`;
  const cols = db.prepare('PRAGMA table_info(calendar_sources)').all().map((c) => c.name);
  const row = { id, provider: 'google', account_email: email, calendar_id: `${id}@group`, display_name: 'Shows', kind: 'shows', enabled, created_at: T0, updated_at: T0 };
  const use = Object.keys(row).filter((k) => cols.includes(k));
  db.prepare(`INSERT INTO calendar_sources (${use.join(',')}) VALUES (${use.map(() => '?').join(',')})`).run(...use.map((k) => row[k]));
  if (lastSync) {
    const sc = db.prepare('PRAGMA table_info(calendar_sync_state)').all().map((c) => c.name);
    const st = { source_id: id, last_sync_at: lastSync, updated_at: lastSync };
    const u = Object.keys(st).filter((k) => sc.includes(k));
    db.prepare(`INSERT INTO calendar_sync_state (${u.join(',')}) VALUES (${u.map(() => '?').join(',')})`).run(...u.map((k) => st[k]));
  }
  return id;
}

test('no calendar request without a call: init, not configured, connect, not connected', async () => {
  const f = fetchSpy();
  const store = memSecretStore();
  const s = S.createV17Services({
    userData: freshUserData(),
    deps: { createIntake: fakeIntakeFactory().createIntake, powerMonitor: fakePowerMonitor(), ...fakeClock(), fetchImpl: f, secretStore: store, getDb: () => db },
  });
  const cal = s.calendar;
  assert.equal(cal.configured(), false);
  assert.deepEqual(await cal.readIfStale({ force: true }), { ok: true, skipped: 'not-configured', results: [], candidates: [] });
  assert.deepEqual(await cal.connect({ openBrowser: () => { throw new Error('no browser'); } }), { ok: false, code: 'gcal_not_configured' });
  assert.equal(cal.clientForAccount('max@example.com'), null);

  store.blob.google = { calendar: { clientId: 'client-123.apps.googleusercontent.com' } };
  assert.equal(cal.configured(), true);
  const nc = await cal.readIfStale({ force: true });
  assert.equal(nc.skipped, 'not-connected');
  assert.deepEqual(f.calls, [], 'no request was made');
});

test('readIfStale: at most once per 15 minutes per account unless forced; tokens keyed by account email', { skip: !CAL_TABLES && 'no calendar tables' }, async () => {
  db.exec('DELETE FROM calendar_sources');
  const clock = fakeClock();
  const f = fetchSpy();
  const store = memSecretStore({ google: { client: { clientId: 'youtube' }, channels: { c1: { refreshToken: 'yt' } }, calendar: { clientId: 'cid' } } });
  const reads = [];
  const syncEngine = {
    syncAccount: async ({ accountEmail }, deps) => {
      reads.push({ accountEmail, hasClient: !!deps.client, db: deps.db === db });
      return { ok: true, results: [{ sourceId: 's', ok: true, candidates: [{ a: 1 }] }] };
    },
  };
  const s = S.createV17Services({
    userData: freshUserData(),
    deps: { createIntake: fakeIntakeFactory().createIntake, powerMonitor: fakePowerMonitor(), ...clock, fetchImpl: f, secretStore: store, getDb: () => db, syncEngine, loadSettings: () => ({}) },
  });
  const cal = s.calendar;
  seedSource('max@example.com');
  seedSource('delia@example.com', { enabled: 0 });
  assert.equal((await cal.readIfStale()).skipped, 'not-connected', 'a calendar with no kept token is not read');

  assert.equal((await cal.saveRefreshToken('Max@Example.com', 'rt-1')).ok, true);
  assert.equal(cal.getRefreshToken('max@example.com'), 'rt-1');
  assert.deepEqual(store.blob.google.channels, { c1: { refreshToken: 'yt' } }, 'YouTube channels untouched');
  assert.deepEqual(store.blob.google.client, { clientId: 'youtube' }, 'YouTube client untouched');
  assert.deepEqual(cal.connectedAccounts(), ['max@example.com']);

  const r1 = await cal.readIfStale();
  assert.equal(r1.ok, true);
  assert.equal(r1.results.length, 1);
  assert.equal(r1.results[0].accountEmail, 'max@example.com');
  assert.deepEqual(r1.candidates, [{ a: 1 }]);
  assert.deepEqual(reads, [{ accountEmail: 'max@example.com', hasClient: true, db: true }]);

  clock.t += 14 * 60 * 1000;
  assert.equal((await cal.readIfStale()).skipped, 'fresh');
  assert.equal(reads.length, 1);
  assert.equal((await cal.readIfStale({ force: true })).results.length, 1, 'Read now');
  assert.equal(reads.length, 2);
  // A second "Read now" inside 30 s is not a new request (critic U4-R1-6).
  clock.t += 10 * 1000;
  assert.equal((await cal.readIfStale({ force: true })).skipped, 'fresh', 'force has a 30 s floor');
  assert.equal(reads.length, 2);
  clock.t += 25 * 1000;
  assert.equal((await cal.readIfStale({ force: true })).results.length, 1, 'past the floor, Read now reads');
  assert.equal(reads.length, 3);
  clock.t += 15 * 60 * 1000;
  await cal.readIfStale();
  assert.equal(reads.length, 4);

  // Two calls at once share one read.
  clock.t += 16 * 60 * 1000;
  await Promise.all([cal.readIfStale(), cal.readIfStale({ force: true })]);
  assert.equal(reads.length, 5);

  // A recent last_sync_at in the DB counts as fresh after a relaunch.
  db.exec('DELETE FROM calendar_sources');
  seedSource('max@example.com', { lastSync: new Date(clock.t - 60e3).toISOString() });
  const s2 = S.createV17Services({
    userData: freshUserData(),
    deps: { createIntake: fakeIntakeFactory().createIntake, powerMonitor: fakePowerMonitor(), ...clock, fetchImpl: f, secretStore: store, getDb: () => db, syncEngine, loadSettings: () => ({}) },
  });
  assert.equal((await s2.calendar.readIfStale()).skipped, 'fresh');

  // A calendar ticked after a recent read is not "fresh": the oldest enabled
  // source decides, and an earlier attempt does not cover the new source set.
  const before = reads.length;
  seedSource('max@example.com');
  const r2 = await s2.calendar.readIfStale();
  assert.equal(r2.skipped, undefined, 'the new calendar is read now, not in 15 minutes');
  assert.equal(reads.length, before + 1);
  assert.equal((await s2.calendar.readIfStale()).skipped, 'fresh', 'then the usual 15-minute rule');

  // Disconnect forgets the token only.
  assert.equal((await cal.disconnect({ accountEmail: 'max@example.com' })).ok, true);
  assert.equal(cal.getRefreshToken('max@example.com'), null);
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM calendar_sources').get().n, 2, 'calendar rows stay');
  assert.deepEqual(f.calls, [], 'the stub engine made every read; no real request');
  db.exec('DELETE FROM calendar_sources');
});

test('connect: token kept under the email Google reports, then signed in', { skip: !CAL_TABLES && 'no calendar tables' }, async () => {
  const store = memSecretStore({ google: { calendar: { clientId: 'cid' } } });
  const seen = {};
  const googleClient = {
    authorize: async (o) => { seen.authorize = o.clientId; return { refreshToken: 'rt-new' }; },
    makeRefreshTokenProvider: (o) => ({ getAccessToken: async () => ({ accessToken: 'x' }), invalidate() {}, _rt: o.getRefreshToken }),
    createGoogleCalendarClient: (o) => ({ provider: o.tokenProvider }),
  };
  const syncEngine = {
    discoverCalendars: async (_a, deps) => { seen.discoverToken = await deps.client.provider._rt(); return { ok: true, accountEmail: 'Delia@Example.com', sources: [{ id: 's1' }] }; },
    markSignedIn: ({ accountEmail }) => { seen.signedIn = accountEmail; return { ok: true }; },
  };
  const s = S.createV17Services({
    userData: freshUserData(),
    deps: { createIntake: fakeIntakeFactory().createIntake, powerMonitor: fakePowerMonitor(), ...fakeClock(), secretStore: store, getDb: () => db, syncEngine, googleClient },
  });
  const r = await s.calendar.connect({ openBrowser: () => {} });
  assert.deepEqual(r, { ok: true, accountEmail: 'delia@example.com', sources: [{ id: 's1' }] });
  assert.equal(seen.authorize, 'cid');
  assert.equal(seen.discoverToken, 'rt-new');
  assert.equal(seen.signedIn, 'delia@example.com');
  assert.equal(s.calendar.getRefreshToken('delia@example.com'), 'rt-new');

  googleClient.authorize = async () => ({ error: 'gcal_scope_mismatch' });
  assert.deepEqual(await s.calendar.connect({ openBrowser: () => {} }), { ok: false, code: 'gcal_scope_mismatch' });
});

// ── main.js wiring pins ──────────────────────────────────────────────────────

// Critic U4-C1-1 (fixed in U0b rev 1): production must hand the Files handlers
// the engine and userData, or every Files channel answers E_NOT_READY.
test('ipc-handlers hands the U4 Files engine and userData to registerFilesHandlers', () => {
  const IH = fs.readFileSync(path.join(__dirname, '..', 'electron', 'ipc-handlers.js'), 'utf8');
  const at = IH.indexOf('registerFilesHandlers({');
  assert.ok(at > 0);
  const call = IH.slice(at, IH.indexOf(');', at));
  assert.match(call, /getFilesEngine/);
  assert.match(call, /userDataDir/);
});

const MAIN = fs.readFileSync(path.join(__dirname, '..', 'electron', 'main.js'), 'utf8');

test('main.js: init after the DB opens, bounded drain in before-quit before SQLite closes', () => {
  const boot = MAIN.indexOf('bootstrapDb();');
  const init = MAIN.indexOf('v17Services.initV17Services(');
  assert.ok(boot > 0 && init > boot, 'initV17Services runs after bootstrapDb');
  assert.match(MAIN.slice(init, init + 400), /readOnly: !!_dbBootFailure/);
  assert.doesNotMatch(MAIN.slice(init, init + 400), /_ownerToolReaderRefusal|isWriter/, 'no side-effecting role probe at boot');
  const quit = MAIN.slice(MAIN.indexOf("app.on('before-quit'"));
  const stop = quit.indexOf('v17Services.stopV17Services(');
  const close = quit.indexOf('closeSqliteDb();');
  assert.ok(stop > 0 && close > stop, 'files drain before SQLite closes');
});

test('main.js D12: will-navigate allows only the app index.html, never any file://', () => {
  assert.ok(!/url\.startsWith\('file:\/\/'\)\) return/.test(MAIN), 'the blanket file:// allowance is gone');
  const nav = MAIN.slice(MAIN.indexOf("on('will-navigate'"), MAIN.indexOf("on('will-navigate'") + 500);
  assert.match(nav, /_isAppIndexUrl\(url\)/);
  // Exercise the helper exactly as main.js defines it.
  const start = MAIN.indexOf('function _isAppIndexUrl(url)');
  const end = MAIN.indexOf('\n}\n', start) + 2;
  // eslint-disable-next-line no-new-func
  const fn = new Function('path', '__dirname', 'require', `${MAIN.slice(start, end)}; return _isAppIndexUrl;`)(path, path.join(__dirname, '..', 'electron'), require);
  const { pathToFileURL } = require('url');
  const index = pathToFileURL(path.join(__dirname, '..', 'renderer', 'index.html')).toString();
  assert.equal(fn(index), true);
  assert.equal(fn(`${index}?route=today#x`), true);
  assert.equal(fn(pathToFileURL('/Users/someone/Desktop/contract.pdf').toString()), false);
  assert.equal(fn(pathToFileURL(path.join(__dirname, '..', 'renderer', 'other.html')).toString()), false);
  assert.equal(fn('file://evil.example/x/renderer/index.html'), false);
  assert.equal(fn('https://example.com/'), false);
  assert.equal(fn(null), false);
});
