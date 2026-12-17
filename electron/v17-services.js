'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// 1.7 engine lifecycle in main (UI-17-BUILD-PLAN §2 unit U4).
// ─────────────────────────────────────────────────────────────────────────────
//
// One place that owns the 1.7 engines for the running app, so the IPC modules
// under electron/ipc/ never build their own:
//
//   initV17Services({ userData, readOnly?, log?, deps? }) -> services
//     called once by main.js after the database opens. Idempotent: a second
//     call answers the first instance.
//   getV17Services()      -> services | null
//   getFilesEngine()      -> the Files intake engine | null       (U2)
//   getCalendarService()  -> the calendar service | null          (U1)
//   pauseFiles() / resumeFiles()  Backup and Workspace export call these in a
//     try / finally around their copy (pauses nest; work resumes after the last).
//   stopV17Services({ timeoutMs })  before-quit: stop the timers, then wait
//     (bounded) for the files queue to drain.
//
// FILES (electron/files/intake.js)
//   * ONE engine per Mac: createIntake({ userData, policy: { contracts: 'ask' } }).
//     Contract-looking drops are refused as 'contract-suspected' and the drop
//     sheet's "Add anyway" stages again with { contractOk: true } (owner, D10).
//   * OWNER OVERRIDE 2026-10-01 (D7 reversed): files are allowed on reader
//     Macs (each Mac keeps its own; file tables are LOCAL_ONLY). So the engine
//     is NOT role-guarded: no isWriter is handed to it. Only a database that
//     booted read-only makes it a reader (policy.readOnly), and then no idle
//     work runs either. The writer-only history import owns its own role
//     check (electron/ipc/history-handlers.js); this module answers no role.
//   * start() at launch: deletes in-flight .part copies left by a quit, marks
//     pending rows "Not added", expires old ones. Its `waiting` list drives the
//     quiet "N files waiting" chip (services.waitingAtStart / waitingCount());
//     nothing opens by itself.
//   * Idle work: every 10 minutes (an unref'd interval) and on 'lock-screen',
//     when the Mac has been idle for 5 minutes or more (powerMonitor), run
//     purgeAtIdle({ idle: true }); once a day (the first idle tick 24 h after
//     the last sweep; the time is kept in userData/files-lifecycle.json so a
//     relaunch does not sweep again) sweepOrphans() and diskIntegrity(). One
//     idle run at a time. No idle work while a collection sweep runs (a
//     scrape_runs row 'running', started in the last 6 h): the tick answers
//     { ran:false, why:'sweep' } and the daily sweep stays due.
//   * start() itself is not gated: it runs once right after the DB opens,
//     after the boot reconcile has closed leftover 'running' rows; it only
//     deletes this app's own .part copies and marks pending files rows (cheap,
//     no file walk, no collection tables), so a catch-up sweep starting in the
//     same moment is unaffected. Accepted deviation from the plan checklist.
//   * Quick Look is NOT here: electron/ipc/files-handlers.js binds it to the
//     sender's window (BrowserWindow.fromWebContents(event.sender)). One owner.
//   * IPC wiring: files-handlers needs { getFilesEngine, userDataDir } at
//     registration (electron/ipc-handlers.js, U0b); this module's
//     getFilesEngine() is the thunk to hand it.
//
// CALENDAR (electron/calendar/*)
//   * No timers and no polling. readIfStale({ force }) reads only when asked
//     (Calendar screen, Today, the event sheet), at most once per 15 minutes
//     per Google account unless force (the "Read now" button; even force waits
//     30 s after the last attempt for that account). A read attempt
//     counts even when it fails, so a failing account is not hammered.
//   * configured() is true only when a Google OAuth client id is stored (owner
//     gate G1). Until then every call answers 'not-configured' and makes no
//     request at all.
//   * Token custody lives here, in the encrypted secret store, namespace
//     'google', entry 'calendar':
//       { clientId?, clientSecret?, accounts: { [accountEmail]: { refreshToken, savedAt } } }
//     (the YouTube client and channels in the same namespace are untouched;
//     every reader of that namespace only walks `client` / `channels`).
//     The refresh token is keyed by the account email discoverCalendars()
//     reports, lowercased like calendar_sources.account_email.
//   * connect({ openBrowser? }) is the whole sign-in: authorize (read-only
//     scope) -> discoverCalendars with that token -> keep the token under the
//     discovered email -> markSignedIn. disconnect({ accountEmail }) forgets
//     the token only (calendar rows stay; U1 unticks the sources).
//
// Nothing here throws into main: every public function logs and answers.

const path = require('path');

const IDLE_CHECK_MS = 10 * 60 * 1000;
const IDLE_SECONDS = 300;
const SWEEP_EVERY_MS = 24 * 60 * 60 * 1000;
const CALENDAR_MIN_INTERVAL_MS = 15 * 60 * 1000;
const QUIT_DRAIN_MS = 5000;
// "Read now" (force) still waits this long after the last attempt for the same
// account and source set, so a stuck button cannot hammer a failing account.
const CALENDAR_FORCE_FLOOR_MS = 30 * 1000;
// A scrape_runs row still 'running' after this long is a leftover (a crash the
// boot reconcile has not closed yet), not a live collection sweep.
const COLLECTION_STALE_MS = 6 * 60 * 60 * 1000;
const LIFECYCLE_STATE_FILE = 'files-lifecycle.json';
const SECRET_NS = 'google';
const SECRET_ENTRY = 'calendar';
const EMAIL_RE = /^[^@\s]+@[^@\s]+$/;

const _noopLog = { info() {}, warn() {}, error() {} };

function _safeLog(log) {
  const l = log || _noopLog;
  const wrap = (fn) => (...a) => { try { if (typeof fn === 'function') fn.apply(l, a); } catch (_) { /* never */ } };
  return { info: wrap(l.info), warn: wrap(l.warn), error: wrap(l.error) };
}

function _normEmail(email) {
  const e = typeof email === 'string' ? email.trim().toLowerCase() : '';
  return EMAIL_RE.test(e) && e.length <= 320 ? e : null;
}

function _isoMs(v) {
  if (!v) return null;
  const t = Date.parse(v);
  return Number.isFinite(t) ? t : null;
}

// ── Calendar service ─────────────────────────────────────────────────────────

/**
 * @param {{
 *   secretStore?: object, getDb?: function, now?: function, fetchImpl?: function,
 *   loadSettings?: function, syncEngine?: object, googleClient?: object,
 *   openBrowser?: function, minIntervalMs?: number, log?: object,
 * }} opts
 */
function createCalendarService(opts = {}) {
  const log = _safeLog(opts.log);
  const now = typeof opts.now === 'function' ? opts.now : Date.now;
  const minIntervalMs = Number.isFinite(opts.minIntervalMs) ? opts.minIntervalMs : CALENDAR_MIN_INTERVAL_MS;
  const forceFloorMs = Number.isFinite(opts.forceFloorMs) ? opts.forceFloorMs : CALENDAR_FORCE_FLOOR_MS;
  const secretStore = () => opts.secretStore || require('./store/secret-store');
  const engine = () => opts.syncEngine || require('./calendar/sync-engine');
  const gclient = () => opts.googleClient || require('./calendar/google-client');
  const getDb = () => {
    if (typeof opts.getDb === 'function') return opts.getDb();
    try { return require('./v2/db/helpers/db-safe').getDbSafe(); } catch (_) { return null; }
  };
  const fetchOpt = opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {};

  // Last read ATTEMPT per account, this process: { at, sig } where sig is the
  // set of enabled source ids at that attempt. With the DB's last_sync_at it
  // decides "fresh"; an attempt made before a calendar was ticked does not
  // count for the new set.
  const lastAttempt = new Map();
  const inflight = new Map();
  const providers = new Map();
  let custody = Promise.resolve();

  function _entry() {
    try {
      const e = secretStore().getEntry(SECRET_NS, SECRET_ENTRY);
      return e && typeof e === 'object' ? e : {};
    } catch (_) {
      return {};
    }
  }

  function clientCredentials() {
    const e = _entry();
    const clientId = typeof e.clientId === 'string' && e.clientId.trim() ? e.clientId.trim() : null;
    const clientSecret = typeof e.clientSecret === 'string' && e.clientSecret ? e.clientSecret : null;
    return { clientId, clientSecret };
  }

  function configured() {
    return !!clientCredentials().clientId;
  }

  function getRefreshToken(accountEmail) {
    const email = _normEmail(accountEmail);
    if (!email) return null;
    const accts = _entry().accounts;
    const a = accts && typeof accts === 'object' ? accts[email] : null;
    return a && typeof a.refreshToken === 'string' && a.refreshToken ? a.refreshToken : null;
  }

  // Read-modify-write of the one entry, one at a time.
  function _patchAccounts(fn) {
    const p = custody.then(async () => {
      const e = _entry();
      const accounts = { ...(e.accounts && typeof e.accounts === 'object' ? e.accounts : {}) };
      fn(accounts);
      await secretStore().setEntry(SECRET_NS, SECRET_ENTRY, { ...e, accounts });
    });
    custody = p.catch(() => {});
    return p;
  }

  async function saveRefreshToken(accountEmail, refreshToken) {
    const email = _normEmail(accountEmail);
    if (!email || typeof refreshToken !== 'string' || !refreshToken) return { ok: false, code: 'invalid' };
    try {
      await _patchAccounts((a) => { a[email] = { refreshToken, savedAt: new Date(now()).toISOString() }; });
      providers.delete(email);
      return { ok: true };
    } catch (err) {
      log.warn('[v17-services] calendar token not kept:', err && err.message);
      return { ok: false, code: 'E_SECRETS_UNAVAILABLE' };
    }
  }

  async function forgetRefreshToken(accountEmail) {
    const email = _normEmail(accountEmail);
    if (!email) return { ok: false, code: 'invalid' };
    try {
      await _patchAccounts((a) => { delete a[email]; });
    } catch (err) {
      log.warn('[v17-services] calendar token not forgotten:', err && err.message);
      return { ok: false, code: 'E_SECRETS_UNAVAILABLE' };
    } finally {
      const p = providers.get(email);
      if (p) { try { p.invalidate(); } catch (_) { /* */ } providers.delete(email); }
      lastAttempt.delete(email);
    }
    return { ok: true };
  }

  function _client(tokenProvider) {
    return gclient().createGoogleCalendarClient({ tokenProvider, ...fetchOpt });
  }

  function _providerFor(email) {
    let p = providers.get(email);
    if (!p) {
      const { clientId, clientSecret } = clientCredentials();
      p = gclient().makeRefreshTokenProvider({ clientId, clientSecret, getRefreshToken: () => getRefreshToken(email), ...fetchOpt });
      providers.set(email, p);
    }
    return p;
  }

  /** A read client for a signed-in account (tokens from the secret store). */
  function clientForAccount(accountEmail) {
    const email = _normEmail(accountEmail);
    if (!email || !configured()) return null;
    return _client(_providerFor(email));
  }

  /** A read client for a refresh token not yet kept (the connect flow). */
  function clientForRefreshToken(refreshToken) {
    if (!configured() || typeof refreshToken !== 'string' || !refreshToken) return null;
    const { clientId, clientSecret } = clientCredentials();
    return _client(gclient().makeRefreshTokenProvider({ clientId, clientSecret, getRefreshToken: () => refreshToken, ...fetchOpt }));
  }

  function _titleRules() {
    try {
      if (typeof opts.loadSettings === 'function') {
        const r = opts.loadSettings();
        return r && Array.isArray(r.calendarTitleRules) ? r.calendarTitleRules : undefined;
      }
      const s = require('./store/settings-store').loadSettings();
      return s && Array.isArray(s.calendarTitleRules) ? s.calendarTitleRules : undefined;
    } catch (_) {
      return undefined;
    }
  }

  // Google accounts with a ticked calendar AND a kept token, with their last read.
  function _accounts(db) {
    if (!db) return [];
    let rows = [];
    try {
      const st = !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'calendar_sync_state'").get();
      // The OLDEST enabled source decides: a source never read (no state row,
      // or a NULL last_sync_at) makes the whole account stale.
      const last = st ? 'CASE WHEN COUNT(x.last_sync_at) < COUNT(*) THEN NULL ELSE MIN(x.last_sync_at) END' : 'NULL';
      rows = db.prepare(`SELECT s.account_email AS email, ${last} AS last, GROUP_CONCAT(s.id) AS ids
                           FROM calendar_sources s ${st ? 'LEFT JOIN calendar_sync_state x ON x.source_id = s.id' : ''}
                          WHERE s.provider = 'google' AND s.enabled = 1
                          GROUP BY s.account_email ORDER BY s.account_email`).all();
    } catch (_) {
      return []; // a database before the calendar migration
    }
    return rows.map((r) => ({
      email: _normEmail(r.email),
      lastSyncMs: _isoMs(r.last),
      sig: String(r.ids || '').split(',').filter(Boolean).sort().join(','),
    }))
      .filter((r) => r.email && getRefreshToken(r.email));
  }

  /** The kept accounts (for Settings › Calendars). */
  function connectedAccounts() {
    const accts = _entry().accounts;
    return Object.keys(accts && typeof accts === 'object' ? accts : {}).filter((e) => _normEmail(e) && getRefreshToken(e)).sort();
  }

  async function _readAccount(email, db, sig = '') {
    const running = inflight.get(email);
    if (running) return running;
    lastAttempt.set(email, { at: now(), sig });
    const client = clientForAccount(email);
    const p = Promise.resolve()
      .then(() => engine().syncAccount({ accountEmail: email }, { client, db, titleRules: _titleRules() }))
      .catch((err) => {
        log.warn('[v17-services] calendar read failed:', err && err.message);
        return { ok: false, results: [], error: 'gcal_engine_failed' };
      });
    inflight.set(email, p);
    p.finally(() => { if (inflight.get(email) === p) inflight.delete(email); });
    return p;
  }

  /**
   * Read every signed-in account whose last read is older than 15 minutes
   * (or all of them with force). Never throws.
   * -> { ok, skipped?: 'fresh'|'not-connected'|'not-configured', results[], candidates[] }
   */
  async function readIfStale({ force = false } = {}) {
    try {
      if (!configured()) return { ok: true, skipped: 'not-configured', results: [], candidates: [] };
      const db = getDb();
      const accounts = _accounts(db);
      if (!accounts.length) return { ok: true, skipped: 'not-connected', results: [], candidates: [] };
      const t = now();
      const due = accounts.filter((a) => {
        const att = lastAttempt.get(a.email);
        const attemptMs = att && att.sig === a.sig ? att.at : 0;
        if (force) return !attemptMs || t - attemptMs >= forceFloorMs;
        const last = Math.max(a.lastSyncMs || 0, attemptMs);
        return !last || t - last >= minIntervalMs;
      });
      if (!due.length) return { ok: true, skipped: 'fresh', results: [], candidates: [] };
      const results = [];
      const candidates = [];
      for (const a of due) {
        const r = await _readAccount(a.email, db, a.sig);
        for (const x of (r && Array.isArray(r.results) ? r.results : [])) {
          results.push({ accountEmail: a.email, ...x });
          if (Array.isArray(x.candidates)) candidates.push(...x.candidates);
        }
        if (r && r.error && !(r.results || []).length) results.push({ accountEmail: a.email, ok: false, error: r.error });
      }
      return { ok: results.every((r) => r.ok !== false), results, candidates };
    } catch (err) {
      log.warn('[v17-services] readIfStale failed:', err && err.message);
      return { ok: false, code: 'E_INTERNAL', results: [], candidates: [] };
    }
  }

  function _defaultOpenBrowser(url) {
    const { shell } = require('electron');
    return shell.openExternal(url);
  }

  /**
   * The read-only Google sign-in. Not configured -> { ok:false, code:'gcal_not_configured' }
   * with no request. -> { ok, accountEmail, sources } | { ok:false, code, error? }
   */
  async function connect({ openBrowser, timeoutMs, abortSignal } = {}) {
    try {
      const { clientId, clientSecret } = clientCredentials();
      if (!clientId) return { ok: false, code: 'gcal_not_configured' };
      const auth = await gclient().authorize({
        clientId, clientSecret, timeoutMs, abortSignal, ...fetchOpt,
        openBrowser: openBrowser || opts.openBrowser || _defaultOpenBrowser,
      });
      if (!auth || auth.error) return { ok: false, code: (auth && auth.error) || 'gcal_auth_failed' };
      const db = getDb();
      if (!db) return { ok: false, code: 'no-db' };
      const disc = await engine().discoverCalendars({}, { client: clientForRefreshToken(auth.refreshToken), db });
      if (!disc || !disc.ok) return { ok: false, code: (disc && disc.error) || 'gcal_discover_failed', error: disc && disc.message };
      const email = _normEmail(disc.accountEmail);
      if (!email) return { ok: false, code: 'gcal_no_account_email' };
      const kept = await saveRefreshToken(email, auth.refreshToken);
      if (!kept.ok) return { ok: false, code: kept.code };
      engine().markSignedIn({ accountEmail: email }, { db });
      lastAttempt.delete(email);
      return { ok: true, accountEmail: email, sources: disc.sources || [] };
    } catch (err) {
      log.warn('[v17-services] calendar connect failed:', err && err.message);
      return { ok: false, code: 'E_INTERNAL' };
    }
  }

  /** Forget the account's refresh token. Calendar rows stay. */
  function disconnect({ accountEmail } = {}) {
    return forgetRefreshToken(accountEmail);
  }

  return {
    configured, clientCredentials, connectedAccounts,
    getRefreshToken, saveRefreshToken, forgetRefreshToken,
    clientForAccount, clientForRefreshToken,
    readIfStale, connect, disconnect,
    MIN_INTERVAL_MS: minIntervalMs,
    FORCE_FLOOR_MS: forceFloorMs,
  };
}

// ── Files lifecycle ──────────────────────────────────────────────────────────

/**
 * @param {{
 *   userData: string, readOnly?: boolean, log?: object,
 *   deps?: { createIntake?, powerMonitor?, setInterval?, clearInterval?,
 *            now?, secretStore?, getDb?, fetchImpl?, loadSettings?, syncEngine?, googleClient?, intakeOpts? }
 * }} opts
 */
function createV17Services(opts = {}) {
  if (!opts.userData || typeof opts.userData !== 'string') throw new Error('initV17Services needs userData.');
  const log = _safeLog(opts.log);
  const deps = opts.deps || {};
  const now = typeof deps.now === 'function' ? deps.now : Date.now;
  const setIntervalFn = deps.setInterval || setInterval;
  const clearIntervalFn = deps.clearInterval || clearInterval;
  const readOnly = opts.readOnly === true;
  const userData = opts.userData;
  const electron = () => require('electron');
  const pm = () => deps.powerMonitor || electron().powerMonitor;

  const createIntake = deps.createIntake || require('./files').createIntake;

  const files = createIntake({
    userData,
    ...(deps.intakeOpts || {}),
    // Owner override 2026-10-01: no isWriter here (files work on reader Macs).
    policy: { contracts: 'ask', ...(readOnly ? { readOnly: true } : {}) },
  });

  const calendar = createCalendarService({
    log: opts.log, now, secretStore: deps.secretStore, getDb: deps.getDb, fetchImpl: deps.fetchImpl,
    loadSettings: deps.loadSettings, syncEngine: deps.syncEngine, googleClient: deps.googleClient,
  });

  let waitingAtStart = [];
  let started = null;
  let timer = null;
  let lockListener = null;
  let idleRunning = null;
  let stopped = false;

  // The daily sweep time survives relaunches (plan: "first idle after 24 h"),
  // in a small JSON beside the files root. Unreadable -> null (sweep at the
  // next idle tick, which is light: a directory walk plus stats).
  const statePath = path.join(userData, LIFECYCLE_STATE_FILE);
  function _readLastSweep() {
    try {
      const v = JSON.parse(require('fs').readFileSync(statePath, 'utf8'));
      const t = Number(v && v.lastSweepAt);
      return Number.isFinite(t) && t > 0 ? t : null;
    } catch (_) { return null; }
  }
  function _writeLastSweep(t) {
    try {
      const fs = require('fs');
      const tmp = `${statePath}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({ lastSweepAt: t }));
      fs.renameSync(tmp, statePath);
    } catch (err) { log.warn('[v17-services] could not keep the sweep time:', err && err.message); }
  }
  let lastSweepAt = _readLastSweep();

  // Read-only: is a collection sweep running right now? Idle work never runs
  // during one (the scheduler sweeps exactly when the Mac is idle). The
  // runners expose no live-state getter and stay untouched, so this reads
  // scrape_runs. Any failure (no DB, no table) answers false.
  const getDb = () => {
    if (typeof deps.getDb === 'function') return deps.getDb();
    try { return require('./v2/db/helpers/db-safe').getDbSafe(); } catch (_) { return null; }
  };
  function collectionRunning() {
    if (typeof deps.collectionRunning === 'function') {
      try { return deps.collectionRunning() === true; } catch (_) { return false; }
    }
    try {
      const db = getDb();
      if (!db) return false;
      const since = new Date(now() - COLLECTION_STALE_MS).toISOString();
      return !!db.prepare("SELECT 1 FROM scrape_runs WHERE status = 'running' AND started_at >= ? LIMIT 1").get(since);
    } catch (_) {
      return false;
    }
  }

  function startFiles() {
    if (started) return started;
    started = Promise.resolve()
      .then(() => files.start())
      .then((r) => {
        waitingAtStart = Array.isArray(r && r.waiting) ? r.waiting : [];
        log.info(`[v17-services] files ready: ${waitingAtStart.length} waiting, ${(r && r.cleanedTemp) || 0} in-flight copies cleaned`);
        return r;
      })
      .catch((err) => {
        log.warn('[v17-services] files start failed:', err && err.message);
        return null;
      });
    return started;
  }

  /**
   * One idle pass. reason 'lock' skips the idle-time check (the screen locked).
   * -> { ran, purged?, swept? } (never throws)
   */
  function idleTick(reason = 'interval') {
    if (stopped || readOnly) return Promise.resolve({ ran: false, why: stopped ? 'stopped' : 'read-only' });
    if (idleRunning) return idleRunning;
    const run = (async () => {
      await null; // the finally below must run after idleRunning is set
      try {
        if (reason !== 'lock') {
          let idleSec = 0;
          try { idleSec = Number(pm().getSystemIdleTime()) || 0; } catch (_) { idleSec = 0; }
          if (idleSec < IDLE_SECONDS) return { ran: false, why: 'busy' };
        }
        await started;
        if (collectionRunning()) return { ran: false, why: 'sweep' };
        const out = { ran: true };
        out.purged = await files.purgeAtIdle({ idle: true });
        // Quit began while the purge ran: start no daily sweep (it would race
        // the bounded drain before SQLite closes).
        if (stopped) return out;
        const t = now();
        if (lastSweepAt == null || t - lastSweepAt >= SWEEP_EVERY_MS) {
          // A sweep began during the purge: leave lastSweepAt alone so the
          // daily sweep is retried on the next idle tick.
          if (collectionRunning()) return out;
          lastSweepAt = t;
          _writeLastSweep(t);
          out.swept = await files.sweepOrphans();
          // Quit began during the orphan sweep: no integrity pass (it queries
          // the DB) racing the bounded drain.
          if (stopped) return out;
          out.integrity = await files.diskIntegrity();
        }
        return out;
      } catch (err) {
        log.warn('[v17-services] files idle work failed:', err && err.message);
        return { ran: false, why: 'error' };
      } finally {
        if (idleRunning === run) idleRunning = null;
      }
    })();
    idleRunning = run;
    return run;
  }

  function startTimers() {
    if (timer || stopped || readOnly) return;
    timer = setIntervalFn(() => { void idleTick('interval'); }, IDLE_CHECK_MS);
    if (timer && typeof timer.unref === 'function') timer.unref();
    try {
      lockListener = () => { void idleTick('lock'); };
      pm().on('lock-screen', lockListener);
    } catch (err) {
      lockListener = null;
      log.warn('[v17-services] lock-screen hook skipped:', err && err.message);
    }
  }

  function waiting() {
    try { return files.waiting(); } catch (_) { return waitingAtStart; }
  }

  async function stop({ timeoutMs = QUIT_DRAIN_MS } = {}) {
    stopped = true;
    if (timer) { try { clearIntervalFn(timer); } catch (_) { /* */ } timer = null; }
    if (lockListener) {
      try { pm().removeListener('lock-screen', lockListener); } catch (_) { /* */ }
      lockListener = null;
    }
    let to = null;
    const drained = await Promise.race([
      Promise.resolve().then(() => files.idle()).then(() => true, () => true),
      new Promise((r) => { to = setTimeout(() => r(false), timeoutMs); if (to && to.unref) to.unref(); }),
    ]);
    if (to) clearTimeout(to);
    if (!drained) log.warn('[v17-services] files queue still busy at quit; an unfinished copy is cleaned at next launch');
    return { drained };
  }

  return {
    files,
    calendar,
    readOnly,
    startFiles,
    startTimers,
    idleTick,
    collectionRunning,
    waiting,
    get waitingAtStart() { return waitingAtStart.slice(); },
    pauseFiles: () => files.pause(),
    resumeFiles: () => files.resume(),
    stop,
  };
}

// ── The app's one instance ───────────────────────────────────────────────────

let _services = null;

/** main.js: once, after the database opens. Starts files and the idle timer. */
function initV17Services(opts = {}) {
  if (_services) return _services;
  const s = createV17Services(opts);
  _services = s;
  void s.startFiles();
  s.startTimers();
  return s;
}

function getV17Services() { return _services; }
function getFilesEngine() { return _services ? _services.files : null; }
function getCalendarService() { return _services ? _services.calendar : null; }

/** Backup / Workspace export: await pauseFiles() before copying, resumeFiles() in finally. */
function pauseFiles() { return _services ? _services.pauseFiles() : Promise.resolve(); }
function resumeFiles() { if (_services) _services.resumeFiles(); }

async function stopV17Services(o) {
  if (!_services) return { drained: true };
  try { return await _services.stop(o); } catch (_) { return { drained: false }; }
}

/** Tests only. */
function _resetV17ServicesForTests() { _services = null; }

module.exports = {
  initV17Services,
  getV17Services,
  getFilesEngine,
  getCalendarService,
  pauseFiles,
  resumeFiles,
  stopV17Services,
  createV17Services,
  createCalendarService,
  _resetV17ServicesForTests,
  IDLE_CHECK_MS,
  IDLE_SECONDS,
  CALENDAR_FORCE_FLOOR_MS,
  COLLECTION_STALE_MS,
  SWEEP_EVERY_MS,
  CALENDAR_MIN_INTERVAL_MS,
};
