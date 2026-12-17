'use strict';

// Round 3 (third verifier pass): end-to-end scheduler simulation fuzz, after
// the verifier's scratch f1-sim-fuzz. Drives electron/main.js through random
// timelines — sleeps, offline spells, restarts, crashes mid-artist, Run sweep
// now, and schedule changes (cadence, weekday, hour) — with a sweep stub that
// writes the run ledger like runScraper. Daily and weekly, with and without a
// workspace time zone. Counts per artist|platform:
//   DOUBLE  two successes in one schedule period (same schedule in force)
//   SILENT  a period with no success although the Mac was awake and online for
//           3+ hours after it began, no sign-in failure, and Status read OK
// Both must be 0. Small by default (cheap in `npm test`); scale with
// SA_SIM_FUZZ_N / SA_SIM_FUZZ_DAYS.

process.env.TZ = 'America/Chicago';
process.env.SA_ENABLE_COLLECTION = '1';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Module = require('module');
const { DatabaseSync } = require('node:sqlite');

const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'collector-sim-fuzz-'));
const SCHEDULER_STATE = path.join(TEST_BASE, 'scheduler-state.json');
const origResolve = Module._resolveFilename;
const origLoad = Module._load;
const appStub = { getPath: () => TEST_BASE, getVersion: () => '0.0.0', getName: () => 'fanmetrics', isPackaged: false, setPath() {}, setName() {}, setAppUserModelId() {} };
Module._resolveFilename = function patched(request, parent, ...rest) {
  if (request === 'electron') return request;
  return origResolve.call(this, request, parent, ...rest);
};
Module._load = function patched(request, parent, ...rest) {
  if (request === 'electron') return { app: appStub, BrowserWindow: { getAllWindows: () => [] } };
  return origLoad.call(this, request, parent, ...rest);
};
const realRunner = require('../electron/scraper-runner');
Module._resolveFilename = origResolve;
Module._load = origLoad;

const calls = [];
let sweepImpl = async () => ({});
let ONLINE = true;
let SETTINGS = {};
let ACCOUNTS = [];
Module._load = function stubLoader(request, ...rest) {
  if (request === 'electron') {
    return {
      app: { ...appStub, whenReady: () => ({ then: () => ({ catch: () => {} }) }), on: () => {}, quit: () => {}, requestSingleInstanceLock: () => true },
      BrowserWindow: class { static getAllWindows() { return []; } static fromWebContents() { return null; } },
      shell: { openExternal: async () => {} }, ipcMain: { handle: () => {}, on: () => {} }, dialog: {},
      Menu: { setApplicationMenu: () => {}, buildFromTemplate: () => ({}) }, net: { isOnline: () => ONLINE },
    };
  }
  if (request === 'electron-log') return { warn() {}, info() {}, error() {}, debug() {}, transports: { file: { level: 'info' } }, hooks: [] };
  if (request === 'electron-updater') return { autoUpdater: { on() {}, checkForUpdates: () => Promise.resolve(), setFeedURL() {}, quitAndInstall() {}, logger: null } };
  if (request === './connections/refresh-job') return { runOnceSafe: async () => ({}) };
  if (request === './backup-service') return { getBackupService: () => ({ _state: () => ({ restoring: false }), takePreSweepSnapshot: async () => null }) };
  if (request === './store') return { loadSettings: () => SETTINGS, loadAccounts: () => ({ accounts: ACCOUNTS }), getBasePlatform: (p) => String(p || '').replace(/_\d+$/, '') };
  if (request === './scraper-runner') {
    return { ...realRunner, hasActiveScrapes: () => false, isScheduledSweepRunning: () => false,
      runScheduledScrapes: (e, s, opts) => { calls.push({ at: Date.now(), opts }); return sweepImpl(e, s, opts); } };
  }
  return origLoad.call(this, request, ...rest);
};
const main = require('../electron/main');
const sp = require('../electron/shared/sweep-plan');
const sch = require('../electron/shared/scheduler');
const rm = require('../electron/v2/read-models/status-read-model');
process.on('exit', () => { Module._load = origLoad; try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) {} });

const readState = () => JSON.parse(fs.readFileSync(SCHEDULER_STATE, 'utf8'));
const writeState = (s) => fs.writeFileSync(SCHEDULER_STATE, JSON.stringify(s));
const settle = async () => { for (let i = 0; i < 8; i++) await new Promise((r) => setImmediate(r)); };
const fmt = (ms) => { const d = new Date(ms); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
const MIN = 60000; const H = 3600000; const D = 86400000;
const PLATS = ['instagram', 'tiktok', 'instagram_2', 'youtube'];
const DOWS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const N = Number(process.env.SA_SIM_FUZZ_N || 3);
const DAYS = Number(process.env.SA_SIM_FUZZ_DAYS || 12);

async function simulate(t, { cadence: cad0, wtz, seed: seed0 }) {
  let seed = (seed0 * 2654435761) >>> 0 || 1;
  const rnd = () => { seed ^= seed << 13; seed >>>= 0; seed ^= seed >>> 17; seed ^= seed << 5; seed >>>= 0; return seed / 4294967296; };
  const pick = (a) => a[Math.floor(rnd() * a.length)];
  const totals = { scenarios: 0, sweeps: 0, successes: 0, scheduleChanges: 0, periods: 0, double: 0, silent: 0, loud: 0 };
  const examples = [];
  for (let sc = 0; sc < N; sc++) {
    let sched = { cadence: cad0, hour: Math.floor(rnd() * 24), dow: pick(DOWS) };
    const settingsOf = (x) => ({ autoScrapeEnabled: true, scrapingFrequency: x.cadence, scrapingDayOfWeek: x.dow, autoScrapeHour: x.hour, ...(wtz ? { workspaceTimezone: wtz } : {}) });
    const accounts = [];
    for (let i = 0; i < 1 + Math.floor(rnd() * 2); i++) {
      const ps = {};
      for (let j = 0; j < 1 + Math.floor(rnd() * 2); j++) ps[PLATS[(i + j) % PLATS.length]] = { enabled: true, username: `u${i}${j}` };
      accounts.push({ id: `a${i}`, name: `A${i}`, platforms: ps });
    }
    const keys = accounts.flatMap((a) => Object.keys(a.platforms).map((p) => `${a.id}|${p}`));
    SETTINGS = settingsOf(sched); ACCOUNTS = accounts; ONLINE = true; calls.length = 0;
    const db = new DatabaseSync(':memory:');
    db.exec('CREATE TABLE scrape_runs (id TEXT, account_id TEXT, platform_key TEXT, run_type TEXT, status TEXT, started_at TEXT, finished_at TEXT)');
    const ins = db.prepare('INSERT INTO scrape_runs VALUES (?,?,?,?,?,?,?)');
    let rid = 0;
    main._setLedgerDbForTests(db);
    const nextOf = (x, ms) => sch.computeNextScheduledAtMsForCadence(new Date(ms), x.cadence, x.hour, x.dow, wtz);
    const startOf = (x, ms) => sp.periodStartMs({ nowMs: ms, cadence: x.cadence, hour: x.hour, dayOfWeek: x.dow, tz: wtz, computeNext: sch.computeNextScheduledAtMsForCadence });
    let t0 = Date.UTC(2026, 0, 3) + Math.floor(rnd() * 330) * D + Math.floor(rnd() * D);
    const sweptAt = startOf(sched, t0) + 5 * MIN;
    if (sweptAt > t0) t0 = sweptAt + 10 * MIN;
    const ok0 = {};
    for (const k of keys) { ok0[k] = sweptAt; const [a, p] = k.split('|'); const iso = new Date(sweptAt).toISOString(); ins.run(`r${rid++}`, a, p, 'scheduled', 'success', iso, iso); }
    writeState({ nextScheduledAtMs: nextOf(sched, sweptAt), lastRunDate: fmt(sweptAt), lastRunMs: sweptAt, cadence: sched.cadence, dayOfWeek: sched.dow, hour: sched.hour, timezone: Intl.DateTimeFormat().resolvedOptions().timeZone, lastAutoScrape: { date: fmt(sweptAt), status: 'completed' }, platformOk: ok0 });
    // The seed sweep counts as a success too (a period it covers is not a drop).
    const succ = keys.map((k) => ({ key: k, at: sweptAt })); const auth = []; const awake = []; const statusAt = []; const runs = [];
    const epochs = [{ from: -Infinity, sched: { ...sched } }];
    let online = true; let crash = false;
    sweepImpl = async (_e, _s, opts) => {
      const out = {}; let hadErr = false;
      for (const a of accounts) {
        if ((opts.skipAccountIds || []).includes(a.id)) { out[a.id] = { name: a.name, results: {}, errors: {}, skipped: 'done_this_period' }; continue; }
        if (opts.beforeArtist && !opts.beforeArtist(a.id)) { out[a.id] = { name: a.name, results: {}, errors: {}, skipped: 'gate_closed' }; continue; }
        const results = {}; const errors = {};
        for (const p of Object.keys(a.platforms)) {
          if (((opts.skipPlatforms || {})[a.id] || []).includes(p)) continue;
          t.mock.timers.setTime(Date.now() + 2 * MIN);
          const r = rnd();
          if (!online || r < 0.07) { errors[p] = 'getaddrinfo ENOTFOUND www.instagram.com'; continue; }
          if (r < 0.15) { errors[p] = 'Session expired: please log in again'; auth.push({ key: `${a.id}|${p}`, at: Date.now() }); continue; }
          results[p] = {};
          const iso = new Date().toISOString(); ins.run(`r${rid++}`, a.id, p, 'scheduled', 'success', iso, iso);
          succ.push({ key: `${a.id}|${p}`, at: Date.now() });
          if (rnd() < 0.01) { crash = true; return new Promise(() => {}); } // dies before the artist's bookkeeping
        }
        if (Object.keys(errors).length) hadErr = true;
        const e = { name: a.name, results, errors }; opts.onArtistDone(a.id, e); out[a.id] = e;
      }
      runs.push({ startedAt: new Date().toISOString(), status: hadErr ? 'failed' : 'success' });
      return out;
    };
    let now = t0; const end = t0 + DAYS * D; let step = 0;
    t.mock.timers.setTime(now);
    while (now < end) {
      const r = rnd();
      if (crash || r < 0.004) { crash = false; now += 2 * MIN + Math.floor(rnd() * 30 * MIN); t.mock.timers.setTime(now); main._clearRunningMarkersAtBoot(); }
      else if (r < 0.012) now += 11 * MIN + Math.floor(rnd() * 60 * H);
      else if (r < 0.016) { online = !online; ONLINE = online; now += 9 * MIN; }
      else if (r < 0.018) { t.mock.timers.setTime(now); main.requestSweepNow(); await settle(); now = Math.max(now, Date.now()) + MIN; }
      else if (r < 0.0195) {
        const k = pick(['hour', 'dow', 'cadence']);
        sched = { ...sched, ...(k === 'hour' ? { hour: Math.floor(rnd() * 24) } : k === 'dow' ? { dow: pick(DOWS) } : { cadence: sched.cadence === 'daily' ? 'weekly' : 'daily' }) };
        SETTINGS = settingsOf(sched); totals.scheduleChanges += 1; now += MIN;
        epochs.push({ from: now, sched: { ...sched } });
      } else now += (rnd() < 0.2 ? 1 : 9) * MIN;
      t.mock.timers.setTime(now);
      main._runSchedulerCheck(); await settle();
      now = Math.max(now, Date.now());
      if (online) awake.push(now);
      if ((step++ % 3) === 0 || !online) {
        const sn = main.sweepNowAvailability();
        const cf = { source: 'setting', savedOn: true, writerRole: 'writer', artists: accounts.map((a) => ({ id: a.id, name: a.name, included: true })), sweepNow: sn };
        const row = rm.buildScheduleRow({ settings: SETTINGS, schedulerState: readState(), scheduledRuns: runs, nowMs: now, collectorFacts: cf });
        statusAt.push({ at: now, st: row.state, why: row.reason });
      }
    }
    totals.scenarios += 1; totals.sweeps += calls.length; totals.successes += succ.length - keys.length;
    // Judge each schedule epoch on its own grid. Round 4: no span after a
    // change is skipped. A DOUBLE is a success after the change in a
    // new-grid period that already had one (also one made before the change);
    // every new-grid period from the one holding the change is judged for
    // SILENT drops.
    for (let e = 0; e < epochs.length; e++) {
      const x = epochs[e].sched;
      const from = Math.max(t0, epochs[e].from); const to = e + 1 < epochs.length ? epochs[e + 1].from : end;
      const inEpoch = succ.filter((s) => s.at < to && nextOf(x, s.at) > from);
      const seen = new Map();
      for (const s of inEpoch) {
        const id = `${s.key}@${startOf(x, s.at)}`;
        if (seen.has(id) && s.at >= from) { totals.double += 1; if (examples.length < 6) examples.push({ kind: 'double', sc, x, wtz, key: s.key, at: [new Date(seen.get(id)).toISOString(), new Date(s.at).toISOString()] }); }
        seen.set(id, s.at);
      }
      // From the period holding the epoch's start (the first full one for the first epoch).
      let P = e > 0 ? startOf(x, from) : nextOf(x, from);
      while (true) {
        const Pn = nextOf(x, P); if (Pn > to) break;
        totals.periods += 1;
        const aw = awake.filter((v) => v >= P && v < Pn);
        let span = 0; for (let i = 1; i < aw.length; i++) if (aw[i] - aw[i - 1] <= 10 * MIN) span += aw[i] - aw[i - 1];
        if (span >= 3 * H) {
          const last = statusAt.filter((v) => v.at >= P && v.at < Pn).pop();
          for (const k of keys) {
            if (succ.some((s) => s.key === k && s.at >= P && s.at < Pn) || auth.some((s) => s.key === k && s.at >= P && s.at < Pn)) continue;
            if (last && last.st === 'ok') { totals.silent += 1; if (examples.length < 6) examples.push({ kind: 'silent', sc, x, wtz, key: k, P: new Date(P).toISOString(), status: last }); }
            else totals.loud += 1;
          }
        }
        P = Pn;
      }
    }
  }
  main._setLedgerDbForTests(undefined);
  return { totals, examples };
}

for (const cfg of [
  { cadence: 'daily', wtz: null, seed: 11 },
  { cadence: 'daily', wtz: 'Asia/Tokyo', seed: 12 },
  { cadence: 'weekly', wtz: null, seed: 13 },
  { cadence: 'weekly', wtz: 'Pacific/Auckland', seed: 14 },
]) {
  test(`simulation fuzz: ${cfg.cadence}, workspace zone ${cfg.wtz || 'none'} — no double sweep, no silent drop`, async (t) => {
    t.mock.timers.enable({ apis: ['Date'], now: Date.UTC(2026, 0, 1) });
    const { totals, examples } = await simulate(t, cfg);
    t.diagnostic(JSON.stringify(totals));
    assert.equal(totals.double, 0, JSON.stringify(examples));
    assert.equal(totals.silent, 0, JSON.stringify(examples));
    assert.ok(totals.sweeps > 0);
  });
}
