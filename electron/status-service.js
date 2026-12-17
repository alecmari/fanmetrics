'use strict';

// electron/status-service.js — gathers the facts behind "Is everything
// working?" and hands them to the pure read model (1.6 B5, 2026-09-30).
//
// One entry for both callers: the `status:load` IPC handler and the menu-bar
// notification pass (electron/menubar/index.js). Every source is read inside
// its own try/catch, so one broken source makes ONE row "unknown" (the read
// model's honest state), never a failed screen, and nothing here throws.
//
// READ-ONLY except the two explicit actions, `backupNow` (the existing
// backup module's manual backup) and `showStorage` (opens the app data folder
// in Finder). No network. No collection.
//
// Seams: `createStatusService(deps)` takes every outside fact as a function so
// tests run it with fakes; `defaultDeps()` wires the real ones lazily (nothing
// touches Electron at module load).

const fs = require('fs');
const path = require('path');
const { buildStatus, problemsOf } = require('./v2/read-models/status-read-model');
const { loadStatusNotified, nextReminderMs, statusNotifiedPath } = require('./menubar/status-notify');

const CENSUS_TTL_MS = 10 * 60 * 1000;
const CENSUS_WAIT_MS = 2500;
// How far back scheduled runs are read for today's strip (covers any timezone).
const RUNS_LOOKBACK_MS = 36 * 60 * 60 * 1000;

// ── real sources (lazy) ─────────────────────────────────────────────────────

function defaultDeps() {
  const lazy = (fn) => { try { return fn(); } catch (_) { return null; } };
  return {
    now: () => Date.now(),
    userDataDir: () => lazy(() => require('electron').app.getPath('userData')),
    version: () => lazy(() => require('electron').app.getVersion()),
    settings: () => lazy(() => require('./store/settings-store').loadSettings()) || null,
    db: () => lazy(() => require('./v2/db/helpers/db-safe').tryDb()),
    dbPath: () => lazy(() => require('./v2/db').getDatabasePath()),
    updater: () => lazy(() => require('./main').getUpdaterStatusSnapshot()),
    sheetsLast: () => lazy(() => require('./sheets-sync-state').readSheetsSyncState()),
    calendar: (db) => lazy(() => calendarFacts({
      db,
      calendarStatus: require('./v2/read-models/event-calendar-read-model').calendarStatus,
      getService: () => require('./v17-services').getCalendarService(),
    })),
    collector: (db, nowIso, settings) => collectorStatusMemo(db, nowIso, settings),
    // 1.8.4 collector mode: where this launch's collection comes from, and the artists.
    collectionSource: () => lazy(() => require('./collection-switch').collectionSource()) || 'off',
    accounts: () => lazy(() => require('./store/accounts-store').loadAccounts().accounts) || [],
    sweepNow: () => lazy(() => require('./main').sweepNowAvailability()),
    statfs: (dir) => new Promise((resolve, reject) => {
      if (typeof fs.statfs !== 'function') { reject(new Error('statfs unavailable')); return; }
      fs.statfs(dir, (err, st) => (err ? reject(err) : resolve(st)));
    }),
    // The app-data size is the Storage tool's walk (electron/storage-cleanup.js):
    // one walk, one cached number for both the Disk row and the Storage row.
    census: () => require('./storage-cleanup').getStorageCleanup().scan()
      .then((r) => (r && r.ok === true ? { totalBytes: r.totalBytes, truncated: r.truncated === true, atMs: Date.parse(r.at) } : null)),
    // That walk's latest answer (also refreshed by Clean up), so the Disk row never
    // shows an older app-data size than the Storage row next to it.
    // → { bytes, atMs, truncated } | null; status-service ages it out.
    lastAppBytes: () => lazy(() => {
      const t = require('./storage-cleanup').getStorageCleanup().lastTotal();
      return t && Number.isFinite(t.totalBytes) ? { bytes: t.totalBytes, atMs: t.atMs, truncated: t.truncated === true } : null;
    }),
    backupManual: () => require('./v2/db/backup').backupDatabase('manual'),
    openPath: (p) => require('electron').shell.openPath(p),
    log: lazy(() => require('electron-log')) || { warn() {}, info() {} },
  };
}

/**
 * calendarFacts({db, calendarStatus, getService}) -> the same "connected" answer the
 * Calendar header gets from calendar:status: a Google account signed in on this Mac.
 * A sign-out keeps its calendar rows (unticked), so a source alone is not a connection.
 * Throws are the caller's to catch (the row is then simply omitted).
 */
function calendarFacts({ db, calendarStatus, getService }) {
  const st = calendarStatus({ db });
  let svc = null;
  try { svc = getService(); } catch (_) { svc = null; }
  const accounts = svc && typeof svc.connectedAccounts === 'function' ? svc.connectedAccounts() : [];
  return {
    ...st,
    connected: Array.isArray(accounts) && accounts.length > 0,
    configured: svc && typeof svc.configured === 'function' ? !!svc.configured() : false,
  };
}

function scheduleSettings(settings) {
  const s = settings && typeof settings === 'object' ? settings : null;
  if (!s) return null;
  const out = {};
  for (const k of ['autoScrapeEnabled', 'autoScrapeHour', 'autoScrapePerArtist', 'teamSyncEnabled', 'workspaceTimezone']) {
    if (Object.prototype.hasOwnProperty.call(s, k)) out[k] = s[k];
  }
  return out;
}

// perf U1 light path: Status (screen, sidebar dot, menu-bar notification pass)
// re-reads the whole collector status every few seconds. It depends only on
// the database contents, the Central day and the schedule settings, so one
// result is kept per connection and reused until any of those change. The
// key carries collector-status.factsFingerprint, which changes on ANY write
// (no TTL), so Status never shows a status older than the database.
const _collectorMemo = new WeakMap(); // db → { key, value }
function collectorStatusMemo(db, nowIso, settings) {
  const cs = require('./v2/read-models/presentation/collection/collector-status');
  const sched = scheduleSettings(settings);
  const build = () => cs.loadCollectorStatus({ db, now: nowIso, accountId: null, settings: sched });
  const fp = db && typeof db === 'object' ? cs.factsFingerprint(db) : null;
  const day = cs.ctDay(typeof nowIso === 'string' ? nowIso : null);
  if (fp === null || !day) return build();
  let key;
  try { key = `${fp}\u0000${day}\u0000${JSON.stringify(sched)}`; } catch (_) { return build(); }
  const hit = _collectorMemo.get(db);
  if (hit && hit.key === key) return hit.value;
  const value = build();
  _collectorMemo.set(db, { key, value });
  return value;
}

// ── fact readers (pure over injected fs) ────────────────────────────────────

const BACKUP_NAME_RE = /^\d{8}-\d{6}-([a-zA-Z0-9_-]+?)(?:-\d{4})?\.sqlite$/;

/**
 * readBackupsSummary(dir) → { newest: {name, at, bytes, tag}|null, count } | null.
 * Only regular `.sqlite` files in the app-owned backups directory; symlinks are
 * never followed. A missing directory is an honest "no backups" ({count: 0});
 * an unreadable one is null (unknown).
 */
function readBackupsSummary(dir, fsImpl = fs) {
  if (!dir) return null;
  let entries;
  try {
    entries = fsImpl.readdirSync(dir, { withFileTypes: true });
  } catch (err) {
    return err && err.code === 'ENOENT' ? { newest: null, count: 0 } : null;
  }
  let newest = null; let count = 0;
  for (const e of entries) {
    if (!e.isFile() || e.isSymbolicLink() || !e.name.endsWith('.sqlite')) continue;
    let st;
    try { st = fsImpl.statSync(path.join(dir, e.name)); } catch (_) { continue; }
    if (!st.isFile() || !(st.size > 0)) continue;
    count += 1;
    if (!newest || st.mtimeMs > newest.mtimeMs) newest = { name: e.name, mtimeMs: st.mtimeMs, bytes: st.size };
  }
  if (!newest) return { newest: null, count };
  const m = BACKUP_NAME_RE.exec(newest.name);
  return { newest: { name: newest.name, at: newest.mtimeMs, bytes: newest.bytes, tag: m ? m[1] : null }, count };
}

/**
 * The Backups row's facts: the newest copy of any kind plus the nightly job's
 * health (electron/backup-service.js; switch settings.nightlyBackups, default ON).
 */
function backupsFacts(dir, settings) {
  const summary = readBackupsSummary(dir);
  if (!summary) return null;
  let nightly = null;
  try {
    nightly = require('./backup-service').readNightlySummary(dir, { enabled: !settings || settings.nightlyBackups !== false });
  } catch (_) { nightly = null; }
  return { ...summary, nightly };
}

/** Scheduled runs of the last ~36 h as { startedAt, status }. [] when unreadable. */
function readScheduledRuns(db, nowMs) {
  if (!db) return [];
  try {
    const since = new Date(nowMs - RUNS_LOOKBACK_MS).toISOString();
    return db.prepare(`SELECT started_at AS startedAt, status FROM scrape_runs
        WHERE run_type = 'scheduled' AND started_at >= ? ORDER BY started_at`).all(since)
      .map((r) => ({ startedAt: r.startedAt, status: r.status }));
  } catch (_) {
    return [];
  }
}

/**
 * 1.8.4: the latest successful SCHEDULED collection per artist and platform,
 * from the run ledger, as { 'accountId|platformKey': ms } (state.platformOk's
 * shape). {} when the database cannot be read. Status derives its per-artist
 * "last swept" from it; main seeds the once-per-period check from it when
 * scheduler-state.json has lost its record.
 */
function readScheduledPlatformOk(db) {
  const out = {};
  if (!db) return out;
  try {
    const rows = db.prepare(`SELECT account_id AS id, platform_key AS p, MAX(COALESCE(finished_at, started_at)) AS at FROM scrape_runs
        WHERE run_type = 'scheduled' AND platform_key IS NOT NULL AND status = 'success' AND account_id IS NOT NULL
        GROUP BY account_id, platform_key`).all();
    for (const r of rows) {
      const ms = r && typeof r.at === 'string' ? Date.parse(r.at) : NaN;
      if (r && typeof r.id === 'string' && typeof r.p === 'string' && Number.isFinite(ms)) out[`${r.id}|${r.p}`] = ms;
    }
  } catch (_) { /* unknown → nothing seeded */ }
  return out;
}

/**
 * 1.8.4 collector mode: what Status needs to say whether sweeping is healthy.
 * Each read isolated; a failed read leaves its field null (never "fine").
 *   → { source, savedOn, writerRole, artists:[{ id, name, included, lastOkAt }] }
 */
function readCollectorFacts({ db, userDataDir, settings, accounts, source, sweepNow = null }) {
  const s = settings && typeof settings === 'object' ? settings : {};
  // 1.8.4 fix: the same verdict the collector gate uses — a remembered 'writer'
  // counts only while fresh or confirmed live in this launch (fails closed).
  let writerRole = null;
  let roleStale = false;
  try {
    const v = userDataDir ? require('./shared/edition-confirmed-role').collectorWriterVerdict({ userDataDir }) : null;
    writerRole = v ? (v.ok ? 'writer' : (v.role === 'reader' ? 'reader' : null)) : null;
    roleStale = !!(v && v.why === 'stale');
  } catch (_) { writerRole = null; }
  const lastOk = new Map();
  if (db) {
    try {
      const rows = db.prepare(`SELECT account_id AS id, MAX(COALESCE(finished_at, started_at)) AS at FROM scrape_runs
          WHERE run_type = 'scheduled' AND platform_key IS NOT NULL AND status = 'success' AND account_id IS NOT NULL
          GROUP BY account_id`).all();
      for (const r of rows) if (r && typeof r.id === 'string') lastOk.set(r.id, r.at || null);
    } catch (_) { /* unknown, not never */ }
  }
  let plan = null;
  try { plan = require('./shared/sweep-plan'); } catch (_) { plan = null; }
  const artists = (Array.isArray(accounts) ? accounts : [])
    .filter((a) => a && typeof a.id === 'string')
    .map((a) => ({
      id: a.id,
      name: typeof a.name === 'string' && a.name.trim() ? a.name.trim().slice(0, 80) : 'Unnamed artist',
      included: plan ? plan.artistIncluded(a, s) : true,
      lastOkAt: lastOk.has(a.id) ? lastOk.get(a.id) : null,
    }));
  return {
    source: source === 'env' || source === 'setting' ? source : 'off',
    savedOn: s.collectorMode === true,
    writerRole: writerRole === 'writer' || writerRole === 'reader' ? writerRole : null,
    roleStale,
    artists,
    // electron/main.js sweepNowAvailability(): would "Run sweep now" be allowed,
    // and which artists are still owed a successful sweep this period.
    sweepNow: sweepNow && typeof sweepNow === 'object'
      ? {
        allowed: sweepNow.allowed === true,
        owed: (Array.isArray(sweepNow.owed) ? sweepNow.owed : []).filter((n) => typeof n === 'string').slice(0, 50),
        owedJustBefore: (Array.isArray(sweepNow.owedJustBefore) ? sweepNow.owedJustBefore : []).filter((n) => typeof n === 'string').slice(0, 50),
        periodSwept: sweepNow.periodSwept === true,
        periodStartAt: typeof sweepNow.periodStartAt === 'string' ? sweepNow.periodStartAt : null,
        lastOkAt: typeof sweepNow.lastOkAt === 'string' ? sweepNow.lastOkAt : null,
      }
      : null,
  };
}

function readSchedulerState(userDataDir) {
  if (!userDataDir) return null;
  try {
    const v = JSON.parse(fs.readFileSync(path.join(userDataDir, 'scheduler-state.json'), 'utf8'));
    return v && typeof v === 'object' ? v : null;
  } catch (_) {
    return null;
  }
}

// ── service ─────────────────────────────────────────────────────────────────

function createStatusService(overrides = {}) {
  const deps = { ...defaultDeps(), ...overrides };
  let censusCache = { at: 0, bytes: null, truncated: false, inflight: null };
  // The Storage tool's latest walk (Measure… / Clean up… refresh it), only
  // while it is younger than the TTL. → { bytes, atMs, truncated } | null
  const _lastAppBytes = (nowMs) => {
    try {
      const v = typeof deps.lastAppBytes === 'function' ? deps.lastAppBytes() : null;
      if (!v || !Number.isFinite(v.bytes) || !Number.isFinite(v.atMs)) return null;
      return nowMs - v.atMs < CENSUS_TTL_MS ? v : null;
    } catch (_) {
      return null;
    }
  };

  // The app-data size walks a multi-GB tree, so it is cached for ten minutes and
  // never blocks the screen for long: the first load waits a moment, then shows
  // "—" and the figure arrives on the next check. After ten minutes it walks again.
  // → { bytes, truncated } | null (truncated: the walk hit its budget, so ≈).
  const _fromCache = () => ({ bytes: censusCache.bytes, truncated: censusCache.truncated === true });
  async function appDataBytes(userDataDir, nowMs) {
    if (!userDataDir) return null;
    const last = _lastAppBytes(nowMs);
    if (last !== null && (censusCache.bytes === null || last.atMs >= censusCache.at)) return { bytes: last.bytes, truncated: last.truncated === true };
    if (nowMs - censusCache.at < CENSUS_TTL_MS && censusCache.bytes !== null) return _fromCache();
    if (!censusCache.inflight) {
      let dbPath = null;
      try { dbPath = deps.dbPath(); } catch (_) { dbPath = null; }
      censusCache.inflight = Promise.resolve()
        .then(() => deps.census(userDataDir, dbPath))
        .then((r) => {
          if (r && Number.isFinite(r.totalBytes)) censusCache = { at: Number.isFinite(r.atMs) ? r.atMs : deps.now(), bytes: r.totalBytes, truncated: r.truncated === true, inflight: null };
          else censusCache.inflight = null;
          return censusCache.bytes === null ? null : _fromCache();
        })
        .catch(() => { censusCache.inflight = null; return null; });
    }
    const timeout = new Promise((resolve) => { const t = setTimeout(() => resolve(null), CENSUS_WAIT_MS); if (t.unref) t.unref(); });
    const got = await Promise.race([censusCache.inflight, timeout]);
    return got || null;
  }

  async function diskFacts(userDataDir, nowMs, { light = false } = {}) {
    let freeBytes = null; let totalBytes = null;
    try {
      const st = await deps.statfs(userDataDir || '/');
      freeBytes = Number(st.bavail) * Number(st.bsize);
      totalBytes = Number(st.blocks) * Number(st.bsize);
      if (!Number.isFinite(freeBytes)) freeBytes = null;
      if (!Number.isFinite(totalBytes)) totalBytes = null;
    } catch (_) { /* unknown, not zero */ }
    let app = null;
    // `light` (the sidebar dot) never starts the multi-GB walk; it only reuses a cached size.
    if (!light) { try { app = await appDataBytes(userDataDir, nowMs); } catch (_) { app = null; } }
    else if (_lastAppBytes(nowMs) !== null) app = _lastAppBytes(nowMs);
    else if (censusCache.bytes !== null) app = _fromCache();
    // appDataTruncated: the walk hit its entry budget, so the figure is a floor (≈).
    return { freeBytes, totalBytes, appDataBytes: app ? app.bytes : null, appDataTruncated: !!app && app.truncated === true };
  }

  /** loadStatus({ role, light }) → { generatedAt, rows[], notify:{ enabled, nextReminderAt } } */
  async function loadStatus({ role = 'writer', light = false } = {}) {
    const nowMs = deps.now();
    const nowIso = new Date(nowMs).toISOString();
    const userDataDir = deps.userDataDir();
    const settings = deps.settings();
    const db = deps.db();

    let collector = null;
    if (db) { try { collector = deps.collector(db, nowIso, settings); } catch (_) { collector = null; } }

    const calendarFacts = (d) => { try { return d && typeof deps.calendar === 'function' ? deps.calendar(d) : null; } catch (_) { return null; } };

    let dbPath = null;
    try { dbPath = deps.dbPath(); } catch (_) { dbPath = null; }
    const backupsDir = dbPath ? path.join(path.dirname(dbPath), 'backups') : null;

    let collectorFacts = null;
    try {
      collectorFacts = readCollectorFacts({
        db, userDataDir, settings,
        accounts: typeof deps.accounts === 'function' ? deps.accounts() : [],
        source: typeof deps.collectionSource === 'function' ? deps.collectionSource() : 'off',
        sweepNow: typeof deps.sweepNow === 'function' ? deps.sweepNow() : null,
      });
    } catch (_) { collectorFacts = null; }

    const status = buildStatus({
      nowMs,
      settings,
      collector,
      collectorFacts,
      schedulerState: readSchedulerState(userDataDir),
      scheduledRuns: readScheduledRuns(db, nowMs),
      sheetsLast: deps.sheetsLast(),
      calendar: calendarFacts(db),
      backups: backupsFacts(backupsDir, settings),
      disk: await diskFacts(userDataDir, nowMs, { light }),
      updater: deps.updater(),
      version: deps.version(),
    });

    const enabled = !settings || settings.statusNotifyEnabled !== false;
    let nextReminderAt = null;
    try {
      if (userDataDir && enabled) {
        const keys = loadStatusNotified(statusNotifiedPath(userDataDir));
        const t = nextReminderMs(problemsOf(status, { role }), keys, nowMs);
        nextReminderAt = t === null ? null : new Date(t).toISOString();
      }
    } catch (_) { nextReminderAt = null; }
    return { ...status, notify: { enabled, nextReminderAt } };
  }

  /** The existing manual backup. → { ok:true, at } | { ok:false, code } */
  async function backupNow() {
    try {
      const res = await deps.backupManual();
      if (res && res.ok === true) return { ok: true, at: new Date(deps.now()).toISOString() };
      return { ok: false, code: res && typeof res.code === 'string' ? res.code : 'backup-failed' };
    } catch (_) {
      return { ok: false, code: 'backup-failed' };
    }
  }

  /** Opens the app data folder in Finder. → { ok } | { ok:false, error } */
  async function showStorage() {
    const dir = deps.userDataDir();
    if (!dir) return { ok: false, error: 'The data folder is not available.' };
    try {
      const err = await deps.openPath(dir);
      return err ? { ok: false, error: 'Could not open the folder.' } : { ok: true };
    } catch (_) {
      return { ok: false, error: 'Could not open the folder.' };
    }
  }

  return { loadStatus, backupNow, showStorage, _deps: deps };
}

let _default = null;
function getStatusService() {
  if (!_default) _default = createStatusService();
  return _default;
}

module.exports = {
  createStatusService,
  getStatusService,
  readBackupsSummary,
  calendarFacts,
  backupsFacts,
  readScheduledRuns,
  readSchedulerState,
  readCollectorFacts,
  readScheduledPlatformOk,
  collectorStatusMemo,
  CENSUS_TTL_MS,
};
