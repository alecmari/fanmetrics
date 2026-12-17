'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// 1.7 IPC: calendar, events and tasks (UI-17-BUILD-PLAN §1.1). Unit U1.
// ─────────────────────────────────────────────────────────────────────────────
//
// Every handler (./_wrap.js): sender check, write refusal (writes only), then
// body(payload, event): argument validation (../shared/validate-calendar-17.js),
// then the engine. Nothing throws across IPC:
//   · a refused frame                    -> { ok:false, code:'E_SENDER' }
//   · a bad argument                     -> { ok:false, error, code:'E_INVALID' }
//   · an engine fail(msg, code)          -> { ok:false, error, code, ...extra } (extra: undoFirst)
//   · anything unexpected (SQLite, bugs) -> { ok:false, code:'E_INTERNAL' } (no raw text)
// Reads on a DB before the 1.7 migrations answer the read model's own
// available:false shape; a missing DB answers { available:false } too.
//
// Reader Macs: every channel works on a reader Mac. Events, calendar tables
// and tasks are LOCAL_ONLY (each Mac keeps its own; D-17-1, D8), so nothing
// here consults the edition role.
//
// NETWORK. The only requests are Google Calendar's, read-only, and only from
// calendar:connect (the sign-in the owner clicks) and calendar:read. With no
// client id (owner gate G1) connect answers gcal_not_configured and read
// answers skipped:'not-configured', both before any request. read with no
// signed-in account answers skipped:'not-connected', also before any request.
//
// Registered from electron/ipc-handlers.js as
//   registerCalendarHandlers({ ipcMain, CHANNELS, validateSender, deps })
// deps (all optional; production defaults are resolved lazily):
//   deps.writeRefusal        () => null | refusal (main: _restoreRefusal)
//   deps.db                  a DB handle (tests); default: the app singleton the engines resolve
//   deps.now                 () => ISO | Date (tests); default: the clock
//   deps.getCalendarService  () => U4's calendar service (electron/v17-services.js).
//                            Default: v17-services' getCalendarService(). When that answers
//                            null (tests, or before main initialises it), this module builds
//                            its own with createCalendarService and the deps below, so the
//                            storage and the freshness rule are the same either way.
//   deps.secretStore         secret-store instance (tests); default require('../store/secret-store')
//   deps.settingsStore       { loadSettings, savePartialSettings }; default ../store/settings-store
//   deps.openExternal        (url) => void, the sign-in browser; default electron shell.openExternal
//   deps.fetchImpl           google-client fetch (tests); default google-client's own
//   deps.authorize           google-client.authorize override (tests)
//   deps.isAllowedExternalUrl  main's _isAllowedExternalUrl (listing pages are checked against it too)
//
// SIGN-IN. The calendar service owns it alone: the OAuth client (G1) and every
// refresh token live in ONE secret-store entry, 'google' / 'calendar' =
// { clientId?, clientSecret?, accounts: { [email]: { refreshToken, savedAt } } }.
// This module never reads or writes a token itself; tokens never cross IPC.
// calendar:read is the service's readIfStale (15 minutes per account, one read
// per account at a time, a failed attempt counts).
//
// SETTINGS. calendarTitleRules = [{ phrase, accountId }] (absent = the
// default rules, seeded from DEFAULT_TITLE_RULES) and listingPages =
// { pages: { [accountId]: { songkick?, bandsintown?, allevents? } }, billedAs: { [label]: accountId } }.
// titleRulesFromSettings(settings) is exported so other callers read the same rules.

const { makeWrap } = require('./_wrap');
const v = require('../shared/validate-calendar-17');


// The sheet extras getEvent adds that the list views never carry.
const SHEET_ONLY_KEYS = Object.freeze(['links', 'listings', 'contacts', 'provider', 'providers', 'members', 'mergedNotes']);

// Where each link type's target lives (event_links has no FK by design).
const LINK_TARGET_SQL = Object.freeze({
  file: { table: 'file_items', sql: 'SELECT 1 FROM file_items WHERE id = ? AND deleted_at IS NULL' },
  contact: { table: 'event_contacts', sql: 'SELECT 1 FROM event_contacts WHERE id = ? AND deleted_at IS NULL' },
  task: { table: 'journal_notes', sql: "SELECT 1 FROM journal_notes WHERE id = ? AND kind = 'task' AND deleted_at IS NULL" },
});

const CONNECT_MESSAGES = Object.freeze({
  gcal_not_configured: 'Google Calendar is not set up on this Mac yet.',
  gcal_scope_mismatch: 'Sign-in did not grant read-only Calendar access.',
  gcal_no_refresh_token: 'Google did not give this Mac a lasting sign-in. Try again.',
  gcal_no_account_email: 'Google did not say which account this is.',
  gcal_secrets_unavailable: 'This Mac could not store the sign-in safely.',
  gcal_busy: 'A Google sign-in is already open.',
  gcal_oauth_timeout: 'Google sign-in timed out. Try again.',
  gcal_oauth_cancelled: 'Google sign-in was cancelled.',
  gcal_auth_failed: 'Google sign-in did not finish.',
  gcal_discover_failed: 'Google Calendar could not be read.',
  gcal_read_failed: 'Some calendars could not be read.',
  'no-db': 'The database is not open.',
});

// Lazy module handles: requiring this file must never load Electron or the DB.
const M = {
  get cal() { return require('../v2/write-models/calendar-sync'); },
  get ev() { return require('../v2/write-models/events'); },
  get tasks() { return require('../v2/write-models/tasks-recurrence'); },
  get erm() { return require('../v2/read-models/events-read-model'); },
  get crm() { return require('../v2/read-models/event-calendar-read-model'); },
  get sync() { return require('../calendar/sync-engine'); },
  get gc() { return require('../calendar/google-client'); },
  get rules() { return require('../calendar/artist-rules'); },
  get svc() { return require('../v17-services'); },
};

// An error is the engine's own (safe to show) when it is a plain Error from
// fail() / invalid(): never a SqliteError, TypeError or a Node system error.
function _isSafe(err) {
  if (!err || Object.getPrototypeOf(err) !== Error.prototype) return false;
  const code = err.code;
  if (code == null) return true;
  // Engine codes: E_PROVIDER_STATUS, E_UNDO_ORDER, E_TASK_*, E_INVALID, no-db, gcal_*.
  // node:sqlite (ERR_SQLITE_ERROR), Node system errors (ENOENT) and others are not.
  return typeof code === 'string' && (/^E_[A-Z_]+$/.test(code) || /^(no-db|gcal_[a-z_]+)$/.test(code));
}

// Engine refusals that carry no code: a 'X not found.' message means the row
// is gone (refresh), anything else is an input problem (fix and retry).
const NOT_FOUND_RE = /^(Event|Calendar|Task|Template|Artist) not found\.$/;

function _failOut(err) {
  const message = String(err.message || 'Something went wrong.').slice(0, 300);
  const code = err.code || (NOT_FOUND_RE.test(message) ? 'E_NOT_FOUND' : 'E_INVALID');
  const out = { ok: false, error: message, code };
  if (err.undoFirst != null) out.undoFirst = err.undoFirst;
  return out;
}

/**
 * Runs an engine call. A safe engine refusal becomes { ok:false, error, code };
 * anything else is re-thrown so _wrap answers E_INTERNAL without raw text.
 */
async function _run(fn) {
  try {
    return await fn();
  } catch (err) {
    if (_isSafe(err)) return _failOut(err);
    throw err;
  }
}

function titleRulesFromSettings(settings) {
  const raw = settings && settings.calendarTitleRules;
  if (!Array.isArray(raw)) return null; // absent: the engine's defaults
  return raw.filter((r) => r && typeof r.phrase === 'string' && typeof r.accountId === 'string')
    .map((r) => ({ phrase: r.phrase, accountId: r.accountId }));
}

function _listingFromSettings(settings) {
  const raw = settings && settings.listingPages;
  const pages = raw && raw.pages && typeof raw.pages === 'object' && !Array.isArray(raw.pages) ? raw.pages : {};
  const billedAs = raw && raw.billedAs && typeof raw.billedAs === 'object' && !Array.isArray(raw.billedAs) ? raw.billedAs : {};
  return { pages, billedAs };
}

/**
 * @param {{ ipcMain:object, CHANNELS:object, validateSender:function, deps?:object }} ctx
 */
function registerCalendarHandlers(ctx) {
  const { ipcMain, CHANNELS, validateSender } = ctx;
  const deps = ctx.deps || {};
  const { read, write } = makeWrap({ validateSender, label: 'calendar-handlers', writeRefusal: deps.writeRefusal });

  // ── plumbing ───────────────────────────────────────────────────────────────
  const engCtx = () => {
    const c = {};
    if (deps.db) c.db = deps.db;
    if (typeof deps.now === 'function') c.now = deps.now();
    return c;
  };
  const nowMs = () => {
    if (typeof deps.now !== 'function') return Date.now();
    const n = deps.now();
    const ms = n instanceof Date ? n.getTime() : Date.parse(n);
    return Number.isNaN(ms) ? Date.now() : ms;
  };
  const dbOrNull = () => {
    if (deps.db) return deps.db;
    try { return require('../v2/db/helpers/db-safe').tryDb() || null; } catch (_) { return null; }
  };
  const settings = () => deps.settingsStore || require('../store/settings-store');
  const loadSettings = () => {
    try { return settings().loadSettings() || {}; } catch (_) { return {}; }
  };
  const saveSettings = async (patch) => {
    const r = await settings().savePartialSettings(patch);
    if (!r || r.success !== true) {
      // Only a blocked save's message is user copy; any other failure text may
      // carry fs detail (paths), so it never crosses IPC.
      const blocked = !!(r && r.blocked);
      const e = new Error(blocked && typeof r.message === 'string' && r.message ? r.message : 'Settings could not be saved.');
      e.code = blocked ? 'E_SETTINGS_BLOCKED' : 'E_SETTINGS';
      throw e;
    }
  };

  // The calendar service: main's (U4) when it exists, else one built here on
  // the same storage. Resolved per call (main may create its own later).
  let localService = null;
  const service = () => {
    try {
      const get = typeof deps.getCalendarService === 'function' ? deps.getCalendarService : M.svc.getCalendarService;
      const s = get();
      if (s) return s;
    } catch (_) { /* fall through to the local one */ }
    if (!localService) {
      localService = M.svc.createCalendarService({
        secretStore: deps.secretStore,
        getDb: dbOrNull,
        now: nowMs,
        fetchImpl: deps.fetchImpl,
        loadSettings: () => loadSettings(),
        openBrowser: deps.openExternal,
        googleClient: deps.authorize ? { ...M.gc, authorize: deps.authorize } : undefined,
      });
    }
    return localService;
  };
  const titleRules = () => titleRulesFromSettings(loadSettings());
  const artistFor = () => M.sync.artistForDeps({ ...engCtx(), titleRules: titleRules() || undefined });
  const hasTable = (name) => {
    const db = dbOrNull();
    if (!db) return false;
    try { return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name); } catch (_) { return false; }
  };
  // The artist ids a settings write names must exist. A DB without the
  // accounts table knows no artists: an empty list passes, any id is refused.
  const checkKnownArtists = (ids) => {
    if (!ids.length) return;
    const db = dbOrNull();
    if (!db) return; // no DB open: settings only, nothing to check against
    if (!hasTable('accounts')) throw v.invalid('Unknown artist.');
    const known = new Set(db.prepare('SELECT id FROM accounts').all().map((r) => r.id));
    for (const id of ids) if (!known.has(id)) throw v.invalid('Unknown artist.');
  };
  const sourceOut = (row) => ({
    id: row.id, accountEmail: row.account_email, calendarId: row.calendar_id, displayName: row.display_name || null,
    kind: row.kind, accountId: row.account_id || null, timeZone: row.time_zone || null, enabled: row.enabled === 1,
  });
  const readModel = (res, empty) => (res == null ? { available: false, ...empty } : res);

  // ── calendar ───────────────────────────────────────────────────────────────
  ipcMain.handle(CHANNELS.CALENDAR.LOAD, read((p) => _run(() => {
    const a = v.calendarLoad(p);
    const r = readModel(M.crm.loadEventCalendar(a, engCtx()), { layers: [], windows: [], days: {} });
    // A read-model refusal is a bad request, never zero counts and "not
    // connected" layers (missing is never shown as 0).
    if (r && r.error) return { ok: false, code: 'E_INVALID', error: 'Invalid date range.', available: r.available, layers: [], windows: [], days: {} };
    return r;
  })));

  ipcMain.handle(CHANNELS.CALENDAR.DAY_POSTS, read((p) => _run(() => {
    const a = v.dayPosts(p);
    return readModel(M.crm.dayPosts(a, engCtx()), { day: a.day, posts: [], more: false });
  })));

  ipcMain.handle(CHANNELS.CALENDAR.STATUS, read(() => _run(() => {
    const st = readModel(M.crm.calendarStatus(engCtx()), { connected: false, sources: [], needsReauth: false, kindsTicked: [], lastReadAt: null });
    const svc = service();
    const accounts = svc ? svc.connectedAccounts() : [];
    return {
      ...st,
      // Connected = a Google account is signed in on this Mac (a sign-out keeps
      // its calendars, unticked, so a source alone is not a connection).
      connected: accounts.length > 0,
      accounts,
      configured: svc ? !!svc.configured() : false,
    };
  })));

  ipcMain.handle(CHANNELS.CALENDAR.READ, write((p) => _run(async () => {
    const { force } = v.calendarRead(p);
    const svc = service();
    if (!svc) return { ok: true, skipped: 'not-configured', results: [], candidates: [] };
    const r = await svc.readIfStale({ force });
    if (!r || typeof r !== 'object') return { ok: false, code: 'E_INTERNAL', error: 'Something went wrong.', results: [], candidates: [] };
    if (r.code === 'E_INTERNAL') return { ok: false, code: 'E_INTERNAL', error: 'Something went wrong.', results: [], candidates: [] };
    // Results cross as plain facts: an error COUNT, never Google's raw text,
    // and the duplicate candidates gathered once at the top.
    const results = (Array.isArray(r.results) ? r.results : []).map((x) => {
      const { candidates: _c, errors, error, ...rest } = x || {};
      const out = { ...rest, errors: Array.isArray(errors) ? errors.length : (error ? 1 : 0) };
      if (typeof error === 'string' && /^[a-z_-]{1,60}$/.test(error)) out.code = error;
      return out;
    });
    const out = { ok: r.ok !== false, results, candidates: Array.isArray(r.candidates) ? r.candidates : [] };
    if (r.skipped) out.skipped = r.skipped;
    // Every refusal carries a top-level code and fixed copy (plan §1); the
    // per-calendar codes stay in results.
    if (!out.ok) {
      const first = results.find((x) => x && x.ok === false && typeof x.code === 'string') || results.find((x) => x && typeof x.code === 'string');
      out.code = (first && first.code) || 'gcal_read_failed';
      out.error = CONNECT_MESSAGES[out.code] || 'Some calendars could not be read.';
    }
    return out;
  })));

  let connecting = null;
  ipcMain.handle(CHANNELS.CALENDAR.CONNECT, write(() => _run(async () => {
    const svc = service();
    if (!svc || !svc.configured()) return { ok: false, code: 'gcal_not_configured', error: CONNECT_MESSAGES.gcal_not_configured };
    if (connecting) return { ok: false, code: 'gcal_busy', error: CONNECT_MESSAGES.gcal_busy };
    connecting = Promise.resolve().then(() => svc.connect(deps.openExternal ? { openBrowser: deps.openExternal } : {}));
    let r;
    try { r = await connecting; } finally { connecting = null; }
    if (!r || !r.ok) {
      const code = (r && typeof r.code === 'string' && r.code) || 'gcal_auth_failed';
      if (code === 'E_INTERNAL') return { ok: false, code, error: 'Something went wrong.' };
      const mapped = code === 'E_SECRETS_UNAVAILABLE' ? 'gcal_secrets_unavailable' : code;
      return { ok: false, code: mapped, error: CONNECT_MESSAGES[mapped] || 'Google sign-in did not finish.' };
    }
    const sources = (Array.isArray(r.sources) ? r.sources : []).map((row) => {
      const { accountEmail: _e, ...rest } = sourceOut(row);
      return rest;
    });
    return { ok: true, accountEmail: r.accountEmail, sources };
  })));

  ipcMain.handle(CHANNELS.CALENDAR.DISCONNECT, write((p) => _run(async () => {
    const accountEmail = v.email(v.byId(p, 'accountEmail', 'account').accountEmail);
    const svc = service();
    const r = svc ? await svc.disconnect({ accountEmail }) : { ok: true };
    if (!r || !r.ok) {
      return r && r.code === 'invalid'
        ? { ok: false, code: 'E_INVALID', error: 'Invalid account.' }
        : { ok: false, code: 'gcal_secrets_unavailable', error: CONNECT_MESSAGES.gcal_secrets_unavailable };
    }
    if (!hasTable('calendar_sources')) return { ok: true, unticked: 0 };
    const db = dbOrNull();
    let unticked = 0;
    const ids = db.prepare("SELECT id FROM calendar_sources WHERE provider = 'google' AND account_email = ? AND enabled = 1").all(accountEmail);
    for (const { id } of ids) if (M.cal.setSourceEnabled({ sourceId: id, enabled: false }, engCtx()).ok) unticked += 1;
    return { ok: true, unticked };
  })));

  // All or nothing: one upsertSource patch in one transaction, so a refusal
  // (unknown kind, unknown artist, bad zone) leaves the row exactly as it was.
  ipcMain.handle(CHANNELS.CALENDAR.SOURCE_SET, write((p) => _run(() => {
    const a = v.sourceSet(p);
    if (!hasTable('calendar_sources')) return { ok: false, code: 'E_NOT_FOUND', error: 'Calendar not found.' };
    const db = dbOrNull();
    const prev = db.prepare('SELECT * FROM calendar_sources WHERE id = ?').get(a.sourceId);
    if (!prev) return { ok: false, code: 'E_NOT_FOUND', error: 'Calendar not found.' };
    const input = { accountEmail: prev.account_email, calendarId: prev.calendar_id };
    for (const k of ['displayName', 'timeZone', 'kind', 'accountId', 'enabled']) if (a[k] !== undefined) input[k] = a[k];
    if (a.kind !== undefined || a.accountId !== undefined) input.artistFor = artistFor();
    const r = M.cal.upsertSource(input, engCtx());
    const row = db.prepare('SELECT * FROM calendar_sources WHERE id = ?').get(a.sourceId);
    return { ok: true, source: sourceOut(row), remapped: (r && r.reprojected) || 0 };
  })));

  ipcMain.handle(CHANNELS.CALENDAR.TITLE_RULES, read(() => _run(() => {
    const stored = titleRules();
    if (!hasTable('accounts')) return { available: false, rules: stored || [], custom: !!stored };
    if (stored) return { rules: stored, custom: true };
    const accounts = dbOrNull().prepare('SELECT id, name FROM accounts').all();
    return { rules: M.rules.resolveTitleRules(M.rules.DEFAULT_TITLE_RULES, accounts), custom: false };
  })));

  ipcMain.handle(CHANNELS.CALENDAR.TITLE_RULES_SET, write((p) => _run(async () => {
    const { rules } = v.titleRules(p);
    if (rules) checkKnownArtists(rules.map((r) => r.accountId));
    // rules:null stores null: titleRulesFromSettings then answers the defaults.
    await saveSettings({ calendarTitleRules: rules });
    // Nothing to re-map before the 1.7 calendar tables exist.
    if (!hasTable('accounts') || !hasTable('events') || !hasTable('calendar_sources')) return { ok: true, remapped: 0 };
    // The rules are saved by now; a failed remap is not a failed save. The next
    // sync (or rule change) re-maps, so say so instead of answering E_INTERNAL.
    try {
      const r = M.cal.reapplyArtists({ artistFor: M.sync.artistForDeps({ ...engCtx(), titleRules: rules || undefined }) }, engCtx());
      return { ok: true, remapped: (r && r.reprojected) || 0 };
    } catch (_) {
      return { ok: true, remapped: null, pendingRemap: true };
    }
  })));

  ipcMain.handle(CHANNELS.CALENDAR.LISTING_PAGES, read(() => _run(() => _listingFromSettings(loadSettings()))));

  ipcMain.handle(CHANNELS.CALENDAR.LISTING_PAGES_SET, write((p) => _run(async () => {
    const next = v.listingPages(p, { isAllowedExternalUrl: deps.isAllowedExternalUrl });
    checkKnownArtists([...Object.keys(next.pages), ...Object.values(next.billedAs)]);
    await saveSettings({ listingPages: next });
    return { ok: true, ...next };
  })));

  // ── events ─────────────────────────────────────────────────────────────────
  const viewOf = (id, fallback) => {
    try {
      const g = M.erm.getEvent({ id }, engCtx());
      if (g && g.event) {
        // The sheet's view, without the group extras the list views never carry.
        const view = { ...g.event };
        for (const k of SHEET_ONLY_KEYS) delete view[k];
        return view;
      }
    } catch (_) { /* fall back to the stored row */ }
    return fallback;
  };

  const eventExists = (id) => {
    if (!hasTable('events')) return false;
    try { return !!dbOrNull().prepare('SELECT 1 FROM events WHERE id = ?').get(id); } catch (_) { return false; }
  };
  const NOT_FOUND = Object.freeze({ ok: false, code: 'E_NOT_FOUND', error: 'Event not found.' });
  // Google sets this event's time when its kept row, or any row merged into its
  // group (at any depth), came from Google: the same group test as
  // mergeEvents' E_PROVIDER_TIME. Email rows are not locked: the engine keeps
  // an owner-set time on them (OWNER_TIME), and merge tells him to change the
  // time after merging.
  const isGoogleTimed = (id) => {
    if (!hasTable('events')) return false;
    try {
      const db = dbOrNull();
      const keptId = M.ev.resolveEventId(db, id);
      if (!keptId) return false;
      return !!db.prepare(`WITH RECURSIVE g(id) AS (
          SELECT ? UNION SELECT e.id FROM events e JOIN g ON e.merged_into = g.id)
        SELECT 1 FROM events WHERE id IN (SELECT id FROM g) AND source = 'google' LIMIT 1`).get(keptId);
    } catch (_) { return false; }
  };
  const TIME_COLS = ['starts_at', 'ends_at', 'tz', 'all_day', 'start_day', 'end_day', 'central_day', 'end_central_day'];
  // Would this patch actually move the stored time? A dry run through the
  // engine's own field logic, always rolled back, compared column by column
  // (the engine's own test, events.js TIME_COLS f[c] !== prev[c]). A sheet
  // that saves the whole form sends back unchanged tz/allDay: not a move.
  // A patch the engine rejects is not a move either: the real run reports it.
  // SAVEPOINT works on node:sqlite and better-sqlite3 alike; the engine's tx()
  // nests its own savepoint inside it.
  const movesTime = (patch) => {
    const db = dbOrNull();
    let moved = false;
    db.exec('SAVEPOINT sa17_time_dry_run');
    try {
      const keptId = M.ev.resolveEventId(db, patch.id);
      const cols = TIME_COLS.join(', ');
      const before = keptId ? db.prepare(`SELECT ${cols} FROM events WHERE id = ?`).get(keptId) : null;
      if (before) {
        M.ev.updateEvent(patch, engCtx());
        const after = db.prepare(`SELECT ${cols} FROM events WHERE id = ?`).get(keptId);
        moved = !after || TIME_COLS.some((c) => after[c] !== before[c]);
      }
    } catch (_) {
      moved = false;
    } finally {
      db.exec('ROLLBACK TO sa17_time_dry_run');
      db.exec('RELEASE sa17_time_dry_run');
    }
    return moved;
  };
  // A Google hold (view.tentative) takes no tasks until it is confirmed (G3).
  const isHold = (id) => {
    const view = viewOf(id, null);
    return !!(view && view.tentative);
  };
  const HOLD_NO_TASKS = Object.freeze({ ok: false, code: 'E_INVALID', error: 'A hold takes tasks once it is confirmed.' });

  ipcMain.handle(CHANNELS.EVENTS.LIST, read((p) => _run(() => {
    const a = v.eventsList(p);
    const r = readModel(M.erm.listEvents(a, engCtx()), { from: a.from, to: a.to, events: [] });
    if (r.error) return { ok: false, code: 'E_INVALID', error: 'Invalid date range.', available: r.available, events: [] };
    return r;
  })));

  ipcMain.handle(CHANNELS.EVENTS.GET, read((p) => _run(() => {
    const { id } = v.byId(p);
    const r = readModel(M.erm.getEvent({ id }, engCtx()), { event: null });
    // A gone id (deep link to a hidden-then-purged or never-real event) gets a
    // code like every other single-id channel. Before 066: available:false.
    if (r && r.available !== false && r.event == null && r.ok !== false) return { ...NOT_FOUND };
    return r;
  })));

  ipcMain.handle(CHANNELS.EVENTS.CREATE, write((p) => _run(() => {
    const draft = v.eventCreate(p);
    const r = M.ev.createEvent({ ...draft, source: 'manual' }, engCtx());
    return { ok: true, event: viewOf(r.event.id, r.event), candidates: r.candidates || [] };
  })));

  ipcMain.handle(CHANNELS.EVENTS.UPDATE, write((p) => _run(() => {
    const patch = v.eventUpdate(p);
    // Time on a Google row stays Google's (contract; same rule as merge's
    // E_PROVIDER_TIME) until owner gate G2 rules otherwise.
    if (v.TIME_KEYS.some((k) => patch[k] !== undefined) && isGoogleTimed(patch.id) && movesTime(patch)) {
      return { ok: false, code: 'E_PROVIDER_TIME', error: 'Change the time in Google Calendar.' };
    }
    const r = M.ev.updateEvent(patch, engCtx());
    return { ok: true, event: viewOf(r.event.id, r.event) };
  })));

  // The engine's toggles (hide, restore, cancel, uncancel, unlink, undo keep
  // both) answer a bare { ok:false } both for a missing row and for a change
  // that is already made. The §1 shape needs a code, so: a missing event is
  // E_NOT_FOUND; an already-made change is { ok:true, changed:false } (a
  // double-click or a Hide · Undo race is not a failure).
  const settle = (r, exists) => {
    if (r && r.ok === true) return { ...r, changed: r.changed !== false };
    if (r && r.ok === false && r.code) return r;
    return exists() ? { ok: true, changed: false } : { ...NOT_FOUND };
  };
  const toggle = (fn) => write((p) => _run(() => {
    const a = v.byId(p);
    if (!hasTable('events')) return { ...NOT_FOUND };
    return settle(fn(a, engCtx()), () => eventExists(a.id));
  }));

  ipcMain.handle(CHANNELS.EVENTS.HIDE, toggle((a, c) => M.ev.softDeleteEvent(a, c)));
  ipcMain.handle(CHANNELS.EVENTS.RESTORE, toggle((a, c) => M.ev.restoreEvent(a, c)));

  ipcMain.handle(CHANNELS.EVENTS.DELETED, read((p) => _run(() => {
    const a = v.deletedList(p);
    return readModel(M.erm.listDeletedEvents(a, engCtx()), { events: [] });
  })));

  ipcMain.handle(CHANNELS.EVENTS.CANCEL, toggle((a, c) => M.ev.cancelEvent(a, c)));
  ipcMain.handle(CHANNELS.EVENTS.UNCANCEL, toggle((a, c) => M.ev.uncancelEvent(a, c)));

  ipcMain.handle(CHANNELS.EVENTS.PENDING_DUPLICATES, read((p) => _run(() => {
    const a = v.pendingDuplicates(p);
    return readModel(M.erm.pendingDuplicates(a, engCtx()), { pairs: [] });
  })));

  ipcMain.handle(CHANNELS.EVENTS.DEDUPE_CANDIDATES, read((p) => _run(() => {
    const a = v.byId(p);
    return hasTable('events') ? M.ev.dedupeCandidates(a, engCtx()) : [];
  })));

  ipcMain.handle(CHANNELS.EVENTS.MERGE, write((p) => _run(() => M.ev.mergeEvents(v.merge(p), engCtx()))));
  ipcMain.handle(CHANNELS.EVENTS.UNMERGE, write((p) => _run(() => M.ev.unmergeEvents(v.byId(p, 'dropId'), engCtx()))));
  ipcMain.handle(CHANNELS.EVENTS.KEEP_BOTH, write((p) => _run(() => M.ev.keepBoth(v.pair(p), engCtx()))));
  // Both events missing is refused by the engine (E_NOT_FOUND); a pair with no
  // dismissal left to undo is an already-made change.
  ipcMain.handle(CHANNELS.EVENTS.UNDO_KEEP_BOTH, write((p) => _run(() => settle(M.ev.undoKeepBoth(v.pair(p), engCtx()), () => true))));
  ipcMain.handle(CHANNELS.EVENTS.SET_LISTING, write((p) => _run(() => M.ev.setListing(v.setListing(p), engCtx()))));

  ipcMain.handle(CHANNELS.EVENTS.NEXT_UP, read((p) => _run(() => {
    const a = v.nextUp(p);
    const c = engCtx();
    return readModel(M.erm.nextUp(c.now ? { ...a, now: new Date(c.now) } : a, c), { event: null });
  })));

  ipcMain.handle(CHANNELS.EVENTS.CHART_MARKERS, read((p) => _run(() => {
    const a = v.chartMarkers(p);
    return readModel(M.erm.chartMarkers(a, engCtx()), { markers: [] });
  })));

  ipcMain.handle(CHANNELS.EVENTS.CONTACTS, read((p) => _run(() => {
    const a = v.contacts(p);
    return readModel(M.erm.listContacts(a, engCtx()), { contacts: [] });
  })));

  ipcMain.handle(CHANNELS.EVENTS.CONTACT_UPSERT, write((p) => _run(() => M.ev.upsertContact(v.contactUpsert(p), engCtx()))));
  // A link to a row that does not exist (a contact deleted in another sheet,
  // a renderer race) would dangle forever: getEvent never shows it.
  const linkTargetExists = (type, id) => {
    const t = LINK_TARGET_SQL[type];
    if (!t || !hasTable(t.table)) return false;
    try { return !!dbOrNull().prepare(t.sql).get(id); } catch (_) { return false; }
  };
  ipcMain.handle(CHANNELS.EVENTS.LINK, write((p) => _run(() => {
    const a = v.link(p);
    if (!LINK_TARGET_SQL[a.targetType]) throw v.invalid('Unknown link type.');
    if (!hasTable('events') || !eventExists(a.eventId)) return { ...NOT_FOUND };
    if (!linkTargetExists(a.targetType, a.targetId)) {
      const what = a.targetType === 'contact' ? 'Contact' : a.targetType === 'task' ? 'Task' : 'File';
      return { ok: false, code: 'E_NOT_FOUND', error: `${what} not found.` };
    }
    return M.ev.linkEvent(a, engCtx());
  })));
  ipcMain.handle(CHANNELS.EVENTS.UNLINK, write((p) => _run(() => {
    const a = v.link(p);
    if (!hasTable('events')) return { ...NOT_FOUND };
    return settle(M.ev.unlinkEvent(a, engCtx()), () => eventExists(a.eventId));
  })));

  // ── tasks ──────────────────────────────────────────────────────────────────
  // Task create / edit / done / delete stay on journal:* (kind 'task').
  // A DB before the task migrations (task_templates, journal_task_meta) answers
  // the empty shapes with available:false, never an error.
  const tasksReady = () => hasTable('journal_task_meta') && hasTable('journal_notes') && hasTable('events');
  const noTasks = { available: false, tasks: [] };
  ipcMain.handle(CHANNELS.TASKS.TEMPLATES, read((p) => _run(() => {
    const a = v.templates(p);
    if (!(hasTable('task_templates') && tasksReady())) return [];
    if (a.eventId && isHold(a.eventId)) return []; // suggestions only on confirmed events
    return M.tasks.listTemplates(a, engCtx());
  })));
  ipcMain.handle(CHANNELS.TASKS.APPLY_TEMPLATES, write((p) => _run(() => {
    const a = v.applyTemplates(p);
    if (hasTable('events') && isHold(a.eventId)) return { ...HOLD_NO_TASKS };
    return M.tasks.applyTemplatesToEvent(a, engCtx());
  })));
  ipcMain.handle(CHANNELS.TASKS.FOR_EVENT, read((p) => _run(() => {
    const a = v.byId(p, 'eventId');
    return tasksReady() ? { tasks: M.tasks.listEventTasks(a, engCtx()) } : noTasks;
  })));
  ipcMain.handle(CHANNELS.TASKS.OPEN, read((p) => _run(() => {
    const a = v.openTasks(p);
    return tasksReady() ? { tasks: M.tasks.listOpenTasks(a, engCtx()) } : noTasks;
  })));
  ipcMain.handle(CHANNELS.TASKS.FLAGGED, read((p) => _run(() => {
    const a = v.flagged(p);
    return tasksReady() ? { tasks: M.tasks.listFlaggedTasks(a, engCtx()) } : noTasks;
  })));
  ipcMain.handle(CHANNELS.TASKS.SET_META, write((p) => _run(() => M.tasks.setTaskMeta(v.setMeta(p), engCtx()))));
  ipcMain.handle(CHANNELS.TASKS.END_SERIES, write((p) => _run(() => M.tasks.endSeries(v.endSeries(p), engCtx()))));
}

/**
 * The channels in this module that change data. Each is registered through
 * write(), so it refuses first while the DB is read-only or a restore runs
 * (deps.writeRefusal). main adds them to RESTORE_GATED_CHANNELS.
 */
function writeChannels(CHANNELS) {
  return [
    CHANNELS.CALENDAR.READ,
    CHANNELS.CALENDAR.CONNECT,
    CHANNELS.CALENDAR.DISCONNECT,
    CHANNELS.CALENDAR.SOURCE_SET,
    CHANNELS.CALENDAR.TITLE_RULES_SET,
    CHANNELS.CALENDAR.LISTING_PAGES_SET,
    CHANNELS.EVENTS.CREATE,
    CHANNELS.EVENTS.UPDATE,
    CHANNELS.EVENTS.HIDE,
    CHANNELS.EVENTS.RESTORE,
    CHANNELS.EVENTS.CANCEL,
    CHANNELS.EVENTS.UNCANCEL,
    CHANNELS.EVENTS.MERGE,
    CHANNELS.EVENTS.UNMERGE,
    CHANNELS.EVENTS.KEEP_BOTH,
    CHANNELS.EVENTS.UNDO_KEEP_BOTH,
    CHANNELS.EVENTS.SET_LISTING,
    CHANNELS.EVENTS.CONTACT_UPSERT,
    CHANNELS.EVENTS.LINK,
    CHANNELS.EVENTS.UNLINK,
    CHANNELS.TASKS.APPLY_TEMPLATES,
    CHANNELS.TASKS.SET_META,
    CHANNELS.TASKS.END_SERIES,
  ];
}

module.exports = {
  registerCalendarHandlers, writeChannels, titleRulesFromSettings, _isSafe,
};
