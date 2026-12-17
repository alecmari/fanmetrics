'use strict';

/**
 * Replay helpers for the 1.9 capture rebuild (Plan C).
 *
 *   const { replayRun, importReplay } = require('./helpers/capture-replay-run.js');
 *
 * replayRun(platform, opts)    -> { run, status, payload }
 *   Feeds a platform's recorded fixtures (tests/fixtures/capture-replay/**)
 *   through a real CaptureRun, in file-name order, and builds the payload.
 *
 * importReplay(platform, opts) -> { preview, result, rowCounts, db, accountId }
 *   replayRun + buildSyncPreview + commitSyncImport against a fresh test
 *   database. rowCounts is the per-table row delta (after minus before) over
 *   EVERY table in the database; tables whose count did not change are left
 *   out, so {} means the import wrote nothing.
 *
 * answerRoleMap(platform, { fixtures, domResults }) -> string[][]
 *   the parts each answer (fixture, then page read) brings, in replay order
 *
 * seedFile(platform, opts)   -> { file, ... }
 *   importReplay into a fresh database, then close it: a database file that
 *   already holds that run, for importReplay's `seed` option.
 *
 * tableRows(db) -> { [table]: row[] }   every row of every table
 *
 * Options (both functions; unknown keys are ignored):
 *   onlyRoles  string[]  keep only fixtures that map to one of these roles
 *                        (see fixtureRoleMap below)
 *   fixtures   entry[]   explicit fixture entries ({ name, envelope, ... } as
 *                        replayFixtures returns them) instead of the platform's
 *                        full set; onlyRoles still filters them
 *   db         handle    replayRun: accepted and unused for now.
 *                        importReplay: import into this already-open database
 *                        (it must be the handle getDb() returns) instead of a
 *                        fresh one; the account is upserted into it.
 *   seed       path      importReplay only, without db: start from a copy of
 *                        this database file (seedFile below) instead of an
 *                        empty set-up database
 *   now        ms|ISO    the frozen wall clock (default FIXED_NOW)
 *   accountId  string    default ACCOUNT_ID
 *   runId      string    default 'r19-replay'
 *   editPayload fn       importReplay only: called with the built payload
 *                        before the preview, to change it in place (a test
 *                        that sends a malformed field, for example)
 *   domResults object[]  DOM-poll results fed through run.handleDom after the
 *                        fixtures, in order (pitching sites whose recorded
 *                        HTTP corpus holds no pitch data, such as SubmitHub)
 *
 * A non-empty onlyRoles that selects no fixture throws (a mistyped role must
 * not quietly replay nothing); an explicit [] still means "replay nothing".
 *
 * THE CLOCK. Several shapers stamp a payload with the wall clock (a
 * fallback capturedAt of "today" or "yesterday"; Daily Playlists and Groover
 * date their own rows from "now"). CaptureRun accepts no clock, and this
 * helper changes no production code, so the clock is injected by freezing
 * the global Date for the duration of the replay and the import only:
 * `new Date()` and `Date.now()` return `now`; every other Date use is the real
 * Date. Nothing in the payload is normalised after the fact. FIXED_NOW is noon
 * UTC on the day the corpus was recorded (2026-08-17), so a local-time
 * "today" is the same calendar day in every time zone from UTC-11 to UTC+11.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');

const FIXED_NOW = Date.parse('2026-08-17T12:00:00.000Z');

// The 1.8.3 baselines the gate (tests/r19-c-gate.test.js) compares against.
// Kept OUT of tests/fixtures/capture-replay/ so the recorded corpus stays pure.
const BASELINE_PATH = path.join(__dirname, '..', 'fixtures', 'r19-baseline', 'baseline-1.8.3.json');
const BASELINE_PAYLOADS_PATH = path.join(__dirname, '..', 'fixtures', 'r19-baseline', 'baseline-1.8.3-payloads.json');
const ACCOUNT_ID = 'acc-r19-replay';

// The artist each recorded session was captured for (the fixtures' own
// redacted artist names). The attribution guard compares a payload's artist
// against the account name, so the test account carries this name: the
// account the capture was opened for. Platforms whose payload names no artist
// (amazon, apple, submithub) pass the guard either way.
const ACCOUNT_NAME = Object.freeze({
  amazon: 'Sample Artist B',
  apple: 'Sample Artist B',
  dailyplaylists: 'Sample Artist A',
  groover: 'Sample Artist B',
  pandora: 'Sample Artist B',
  spotify: 'Sample Artist B',
  submithub: 'Sample Artist B',
});

// ── Electron stub + test database location (same pattern as the sync-import
// tests). Installed only when nothing has stubbed `electron` yet, so a test
// file that installs its own stub first keeps it.
const TEST_BASE = fs.mkdtempSync(path.join(os.tmpdir(), 'r19-replay-'));
const electronKey = require.resolve('electron');
const cached = require.cache[electronKey];
if (!cached || !cached.exports || !cached.exports.app) {
  require.cache[electronKey] = {
    id: electronKey,
    filename: electronKey,
    loaded: true,
    exports: { app: { getPath: () => TEST_BASE } },
  };
}

const { replayFixtures, toShaperEvent } = require('./capture-replay-fixtures.js');
const { CaptureRun } = require('../../electron/capture/capture-session.js');
const { getShaper } = require('../../electron/capture/shapers/index.js');
const { bootstrap, getDb, closeDatabase } = require('../../electron/v2/db/index');
const { initDatabase, getDatabasePath, checkpointDatabase } = require('../../electron/v2/db/connection');
const { upsertAccount } = require('../../electron/v2/write-models/accounts');
const { buildSyncPreview, commitSyncImport } = require('../../electron/sync-import/index.js');

process.on('exit', () => {
  try { closeDatabase(); } catch (_) { /* already closed */ }
  try { fs.rmSync(TEST_BASE, { recursive: true, force: true }); } catch (_) { /* best effort */ }
});

// ── Frozen clock ────────────────────────────────────────────────────────────

function toMs(now) {
  if (now === undefined || now === null) return FIXED_NOW;
  const ms = typeof now === 'number' ? now : Date.parse(now);
  if (!Number.isFinite(ms)) throw new Error(`capture-replay-run: bad "now": ${now}`);
  return ms;
}

function withFrozenClock(nowMs, fn) {
  const RealDate = global.Date;
  class FrozenDate extends RealDate {
    constructor(...args) {
      if (args.length === 0) super(nowMs);
      else super(...args);
    }
    static now() { return nowMs; }
  }
  global.Date = FrozenDate;
  try {
    return fn();
  } finally {
    global.Date = RealDate;
  }
}

// ── Fixture selection ───────────────────────────────────────────────────────

/**
 * The roles each fixture maps to, in replay order: the matcher id it was
 * recorded under (envelope.role, when not null) plus every checklist role the
 * platform's shaper reports for it when the whole list is shaped in order on
 * one state, exactly as a full replay feeds it (some roles, such as a window,
 * only resolve after an earlier response). So onlyRoles may name either a
 * matcher id ('kpi', 'report') or a checklist role ('stats:28d'). Pure: it
 * calls the shaper directly, never a CaptureRun, under the frozen clock.
 *
 * A shaper that throws on a fixture is an error here, named with the fixture:
 * silently mapping it to no checklist role would let an onlyRoles list that
 * names one of its roles drop it without a word. No recorded fixture throws
 * today.
 *
 * @returns {string[][]} one sorted role list per entry
 */
function fixtureRoleMap(platform, entries, now) {
  const shaper = getShaper(platform);
  return withFrozenClock(toMs(now), () => {
    const state = shaper.createState();
    return entries.map((entry) => {
      const roles = new Set();
      if (entry.envelope && entry.envelope.role) roles.add(entry.envelope.role);
      let res;
      try {
        res = shaper.shape(toShaperEvent(entry.envelope), state);
      } catch (err) {
        throw new Error(`capture-replay-run: the ${platform} shaper threw on fixture "${entry.name}" while mapping roles: ${err && err.message}`);
      }
      for (const r of (res && res.roles) || []) roles.add(r);
      return [...roles].sort();
    });
  });
}

/**
 * The parts each answer of a run brings, in replay order: the recorded
 * fixtures, then the page reads (domResults), shaped in that order on one
 * state, exactly as replayRun feeds them. An answer's parts are the roles the
 * shaper reports for it plus the roles it gives a row count for (coverage,
 * Groover's responseFeedCount); the matcher id is not a part and is left out.
 * Pure, under the frozen clock, like fixtureRoleMap.
 *
 * @param {string} platform
 * @param {{ fixtures?: object[], domResults?: object[], now?: number|string }} [opts]
 * @returns {string[][]} one sorted role list per answer (fixtures first)
 */
function answerRoleMap(platform, opts = {}) {
  const shaper = getShaper(platform);
  const fixtures = Array.isArray(opts.fixtures) ? opts.fixtures : replayFixtures(platform);
  const dom = Array.isArray(opts.domResults) ? opts.domResults : [];
  const rolesOf = (res) => {
    const roles = new Set((res && res.roles) || []);
    if (res && res.coverage && typeof res.coverage === 'object') for (const r of Object.keys(res.coverage)) roles.add(r);
    if (res && typeof res.responseFeedCount === 'number') roles.add('responseFeed');
    return [...roles].sort();
  };
  return withFrozenClock(toMs(opts.now), () => {
    const state = shaper.createState();
    const out = fixtures.map((entry) => rolesOf(shaper.shape(toShaperEvent(entry.envelope), state)));
    for (const result of dom) {
      out.push(rolesOf(typeof shaper.shapeDom === 'function' ? shaper.shapeDom(result, state) : null));
    }
    return out;
  });
}

function selectFixtures(platform, opts) {
  const all = Array.isArray(opts.fixtures) ? opts.fixtures : replayFixtures(platform);
  if (!Array.isArray(opts.onlyRoles)) return all;
  if (opts.onlyRoles.length === 0) return [];
  const wanted = new Set(opts.onlyRoles);
  const roleMap = fixtureRoleMap(platform, all, opts.now);
  const kept = all.filter((_, i) => roleMap[i].some((r) => wanted.has(r)));
  if (kept.length === 0) {
    throw new Error(`capture-replay-run: onlyRoles [${opts.onlyRoles.join(', ')}] selected no ${platform} fixture; check the role names`);
  }
  return kept;
}

// ── replayRun ───────────────────────────────────────────────────────────────

/**
 * @param {string} platform
 * @param {{ onlyRoles?: string[], fixtures?: object[], db?: object, now?: number|string,
 *           accountId?: string, runId?: string }} [opts]
 * @returns {{ run: CaptureRun, status: object, payload: object|null }}
 * @throws when a non-empty onlyRoles selects no fixture
 */
function replayRun(platform, opts = {}) {
  const fixtures = selectFixtures(platform, opts);
  return withFrozenClock(toMs(opts.now), () => {
    const run = new CaptureRun(platform, {
      accountId: opts.accountId || ACCOUNT_ID,
      runId: opts.runId || 'r19-replay',
    });
    for (const entry of fixtures) run.handleResponse(toShaperEvent(entry.envelope));
    for (const result of opts.domResults || []) run.handleDom(result);
    const payload = run.buildPayload();
    const status = run.getStatus();
    return { run, status, payload };
  });
}

// ── importReplay ────────────────────────────────────────────────────────────

let dbCounter = 0;

// A set-up database is made once per process (bootstrap: every migration and
// data repair) and copied for every fresh one, which is then only opened:
// setting up a database for each import made the many imports of
// r19-c-save-parts too slow. The copy holds the same schema and seed rows;
// the only difference from a database set up on its own is schema_migrations
// / data_repairs applied_at, which every comparison leaves out by name
// (SKIP_COLUMNS).
//
// Opening a fresh database closes the one before it (there is one open
// database per process), so that earlier file is removed then: a test that
// makes many imports keeps one database file on disk, not one per import.
// Files made by seedFile are kept until the process exits.
let templatePath = null;
let lastFresh = null;
const seedFiles = new Set();
function freshDb(seed) {
  closeDatabase();
  if (lastFresh && !seedFiles.has(lastFresh)) {
    for (const f of [lastFresh, `${lastFresh}-wal`, `${lastFresh}-shm`]) {
      try { fs.rmSync(f, { force: true }); } catch (_) { /* best effort */ }
    }
  }
  if (!templatePath) {
    templatePath = path.join(TEST_BASE, 'replay-template.sqlite');
    bootstrap(templatePath);
    closeDatabase();
  }
  dbCounter += 1;
  const file = path.join(TEST_BASE, `replay-${dbCounter}.sqlite`);
  fs.copyFileSync(seed || templatePath, file);
  lastFresh = file;
  return initDatabase(file);
}

function tableCounts(db) {
  const names = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((r) => r.name);
  const out = {};
  for (const name of names) {
    out[name] = db.prepare(`SELECT COUNT(*) AS n FROM "${name.replace(/"/g, '""')}"`).get().n;
  }
  return out;
}

function countDelta(before, after) {
  const delta = {};
  for (const name of Object.keys({ ...before, ...after }).sort()) {
    const d = (after[name] || 0) - (before[name] || 0);
    if (d !== 0) delta[name] = d;
  }
  return delta;
}

/**
 * @param {string} platform
 * @param {object} [opts] same options as replayRun
 * @returns {{ preview: object, result: object|null, rowCounts: Object<string, number>,
 *             db: object, accountId: string }}
 *   result is null when the preview issued no token to commit (an empty
 *   harvest, an attribution refusal, or no payload at all).
 */
function importReplay(platform, opts = {}) {
  const accountId = opts.accountId || ACCOUNT_ID;
  let db;
  if (opts.db) {
    if (opts.db !== getDb()) {
      throw new Error('capture-replay-run: opts.db must be the open database (the handle getDb() returns)');
    }
    db = opts.db;
  } else {
    db = freshDb(opts.seed);
  }
  const { payload } = replayRun(platform, { ...opts, accountId });
  if (payload && typeof opts.editPayload === 'function') opts.editPayload(payload);

  return withFrozenClock(toMs(opts.now), () => {
    upsertAccount({ id: accountId, name: ACCOUNT_NAME[platform] || 'Sample Artist B' });
    const before = tableCounts(db);
    const preview = payload
      ? buildSyncPreview(accountId, payload)
      : { error: 'the replayed run built no payload' };
    const result = (preview && preview.token) ? commitSyncImport(accountId, preview.token) : null;
    const rowCounts = countDelta(before, tableCounts(db));
    return { preview, result, rowCounts, db, accountId };
  });
}

/**
 * A database file that already holds one import, to start later imports from
 * (importReplay's `seed` option): the earlier day of an account that has its
 * data saved already. Imports one run (same options as importReplay, `db` and
 * `seed` aside) into a fresh database, closes it and returns the file's path.
 * The file is never opened again; each importReplay with `seed` works on a
 * copy of it.
 *
 * @returns {{ file: string, preview: object, result: object|null, rowCounts: Object<string, number> }}
 */
function seedFile(platform, opts = {}) {
  const rest = { ...opts };
  delete rest.db;
  delete rest.seed;
  const one = importReplay(platform, rest);
  const file = getDatabasePath();
  seedFiles.add(file);
  checkpointDatabase('TRUNCATE'); // one self-contained file to copy
  closeDatabase();
  return { file, preview: one.preview, result: one.result, rowCounts: one.rowCounts };
}

// ── Reading rows ────────────────────────────────────────────────────────────

/**
 * Every row of every table (sqlite_master type 'table', not sqlite_%), as
 * plain objects, keyed by table name, in rowid order. Callers that compare two
 * databases sort or normalise them themselves.
 */
function tableRows(db) {
  const names = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name",
  ).all().map((r) => r.name);
  const out = {};
  for (const name of names) {
    out[name] = db.prepare(`SELECT * FROM "${name.replace(/"/g, '""')}"`).all();
  }
  return out;
}

// ── Comparing rows ──────────────────────────────────────────────────────────
//
// Two imports are compared on row CONTENTS after leaving out only what must
// differ between them. Each exception is named, with its reason; nothing is
// left out by pattern.

const SKIP_TABLES = Object.freeze({
  stream_imports: 'the per-import ledger: one row per import, so two goes write two rows',
});
const SKIP_COLUMNS = Object.freeze({
  connection_freshness: {
    row_count: 'the row count of the latest import only, a per-import figure',
    last_captured_synced_at: 'write time, stamped on every write (a monotonic clock adds 1 ms per stamp)',
    updated_synced_at: 'write time, stamped with last_captured_synced_at',
  },
  schema_migrations: {
    applied_at: 'write time of the database set-up: every database here is a copy of one template, so the copies agree, but a comparison must not rest on how the database was made',
  },
  data_repairs: { applied_at: 'write time of the database set-up, as for schema_migrations' },
  // Row ids: a random UUID or an autoincrement number given at insert, so they
  // follow insert order. release_id is NOT left out: it is replaced by the
  // release's canonical_key, so a row filed under the wrong release still fails.
  account_window_stats: { id: 'row id given at insert' },
  audience_age_gender: { id: 'row id given at insert' },
  audience_demographics: { id: 'row id given at insert' },
  audience_geo: { id: 'row id given at insert' },
  audience_sources: {
    id: 'row id given at insert',
    created_at: 'write time from SQLite\'s own clock (DEFAULT CURRENT_TIMESTAMP), which the frozen JS clock does not reach',
  },
  catalog_album_stats: { id: 'row id given at insert' },
  daily_snapshots: { id: 'row id given at insert' },
  pitch_band_stats: { id: 'row id given at insert' },
  pitch_song_stats: { id: 'row id given at insert' },
  pitch_status_events: { id: 'row id given at insert' },
  pitch_submissions: {
    id: 'row id given at insert',
    pitch_uid: 'a random UUID given at insert',
  },
  platform_milestones: { id: 'row id given at insert' },
  playlist_follower_snapshots: { id: 'row id given at insert' },
  release_geo: { id: 'row id given at insert' },
  release_insights: { id: 'row id given at insert' },
  release_metric_points: { id: 'row id given at insert' },
  release_sources: { id: 'row id given at insert' },
  release_window_stats: { id: 'row id given at insert' },
  releases: { id: 'row id given at insert (rows that point at a release use its canonical_key instead)' },
  shazam_counts: { id: 'row id given at insert' },
  // Only read when the ledger is kept (withLedger, the single-run digests).
  stream_imports: { id: 'a random UUID given at insert' },
});

/** stream_imports.payload_json with its run-quality record left out (R17). */
function ledgerPayloadWithoutQuality(json) {
  if (typeof json !== 'string') return json;
  let parsed;
  try { parsed = JSON.parse(json); } catch (_) { return json; }
  if (parsed && typeof parsed === 'object') delete parsed.quality;
  return JSON.stringify(parsed);
}

/**
 * Every table's rows as sorted JSON strings, with the named exceptions above
 * left out. withLedger keeps stream_imports (its id left out, and the
 * payload's `quality` record left out) for the single-run digests.
 */
function normalisedRows(rows, { withLedger = false } = {}) {
  const releaseKey = new Map((rows.releases || []).map((r) => [r.id, r.canonical_key]));
  const out = {};
  for (const [table, list] of Object.entries(rows)) {
    const ledger = table === 'stream_imports';
    if (SKIP_TABLES[table] && !(ledger && withLedger)) continue;
    const skip = SKIP_COLUMNS[table] || {};
    out[table] = list.map((row) => {
      const o = {};
      for (const [col, v] of Object.entries(row)) {
        if (skip[col]) continue;
        if (col === 'release_id' && v != null) o[col] = `release:${releaseKey.get(v) || 'UNKNOWN'}`;
        else if (ledger && col === 'payload_json') o[col] = ledgerPayloadWithoutQuality(v);
        else o[col] = v;
      }
      return JSON.stringify(o);
    }).sort();
  }
  return out;
}

/**
 * The single-run row digests (R17): for each table a full import wrote rows
 * to (a non-zero rowCounts entry), SHA-256 over its normalised rows (ledger
 * kept), in canonical (sorted) order.
 */
function rowDigests(rows, rowCounts) {
  const crypto = require('crypto');
  const norm = normalisedRows(rows, { withLedger: true });
  const out = {};
  for (const table of Object.keys(rowCounts).sort()) {
    out[table] = crypto.createHash('sha256').update(JSON.stringify(norm[table] || [])).digest('hex');
  }
  return out;
}

const BASELINE_ROWS_PATH = path.join(__dirname, '..', 'fixtures', 'r19-baseline', 'baseline-1.8.3-rows.json');

module.exports = {
  BASELINE_PATH,
  BASELINE_PAYLOADS_PATH,
  BASELINE_ROWS_PATH,
  normalisedRows,
  rowDigests,
  FIXED_NOW,
  ACCOUNT_ID,
  ACCOUNT_NAME,
  replayRun,
  importReplay,
  seedFile,
  fixtureRoleMap,
  answerRoleMap,
  tableCounts,
  tableRows,
};
