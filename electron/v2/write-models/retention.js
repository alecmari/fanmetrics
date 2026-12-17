'use strict';

// electron/v2/write-models/retention.js
//
// The manual trim for the run log (1.9 Plan E, Task 11; D16). Nothing is ever
// trimmed on its own: the default keeps everything, and this runs only when a
// person asks for it in Status, after a preview, with a database backup first.
//
// It touches two local log tables and nothing else:
//   - health_events older than the cutoff;
//   - scrape_runs older than the cutoff whose status is terminal (success,
//     failed, cancelled: a status nobody thought of is kept) and that are not
//     kept for one of these reasons, however old they are:
//       has-results     another row points at it (today: raw_scrape_results,
//                       001_init.sql, ON DELETE CASCADE; those rows hold
//                       readings, Twitch viewer points among them). Deleting a
//                       run therefore never fires a cascade or a SET NULL, and
//                       no reading, snapshot, post point or import row goes.
//       referenced      a column with no declared foreign key names it
//                       (comment_capture_outcomes.run_id,
//                       connection_freshness.last_run_id: NAMED_RUN_REFERENCES).
//       newest-run     the newest run of its connection;
//       newest-success  the newest successful run of its connection. A
//                       connection is (account_id, platform_key) over runs that
//                       are not comment runs: the grouping
//                       presentation/collection/collector-status.js uses to say
//                       when a connection was last collected. Runs that tie on
//                       the newest started_at are all kept.
//       parent-run      another run names it as meta.parentRunId.
//       unreadable-id   its id is not text (see RUN_ID_TEXT below).
//     A kept run is counted once, under the first reason above that holds.
//
// The run removes the very rows its preview listed. The preview returns its
// `cutoff`, `expected` counts and a `digest` (SHA-256 over the matched ids);
// runTrim takes them back, matches rows older than that cutoff (never a
// recomputed line), and refuses ('changed') unless the matched ids hash to the
// same digest in the same counts. That is checked once before the backup (so a
// refused run leaves no new backup behind in the usual case) and again inside
// the delete transaction, which then deletes by the id list it just hashed.
// An edit to a matched row that leaves it matched is not a change. Nothing is
// ever deleted without a backup file.
//
// It does NOT reuse pruneOldRuns / pruneOldHealthEvents: pruneOldRuns relies on
// the cascade above, and both compute their own cutoff from the clock.
//
// The rows that point at either table are found from the live schema
// (PRAGMA foreign_key_list), not from a hand-kept list, so a later migration
// that adds a reference is honoured without an edit here.
//
// Both tables stay on each Mac (they never travel), so a trim cannot reach a
// teammate.

const crypto = require('crypto');
const fs = require('fs');
const log = require('electron-log');
const { getDbSafe } = require('../db/helpers/db-safe');
const { withTransaction } = require('../db/index');
// Called through the module object (not destructured), so the backup step can
// be stood in for in tests.
const backup = require('../db/backup');
const { TERMINAL_STATUSES } = require('./scrape-runs');

const MIN_DAYS = 30;
// An upper bound keeps the cutoff a real date (a huge integer would make
// new Date(...) invalid). 100 years is far past any log row.
const MAX_DAYS = 36500;
const DAY_MS = 24 * 60 * 60 * 1000;
const BACKUP_TAG = 'pre-trim';
const TABLES = Object.freeze(['scrape_runs', 'health_events']);

// The refusal shape for a bad olderThanDays follows pruneOldRuns: { ok:false, code }.
const REFUSED = Object.freeze({ ok: false, code: 'invalid-days' });

function _validDays(d) {
  return Number.isInteger(d) && d >= MIN_DAYS && d <= MAX_DAYS;
}

function _cutoffIso(olderThanDays, nowMs) {
  return new Date(nowMs - olderThanDays * DAY_MS).toISOString();
}

function _q(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function _sqlString(s) {
  return `'${String(s).replace(/'/g, "''")}'`;
}

// Every foreign key in the database that points at `parent`:
// [{ table, columns: [{ from, to }], onDelete }]. A key whose `to` is not named
// points at the parent's primary key. Table names match case-insensitively, as
// SQLite treats them.
function referencesTo(db, parent) {
  const want = String(parent).toLowerCase();
  const pk = db.prepare(`PRAGMA table_info(${_q(parent)})`).all()
    .filter((c) => c.pk > 0).sort((a, b) => a.pk - b.pk).map((c) => c.name);
  const tables = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name"
  ).all().map((r) => r.name);
  const out = [];
  for (const table of tables) {
    const byId = new Map();
    for (const fk of db.prepare(`PRAGMA foreign_key_list(${_q(table)})`).all()) {
      if (String(fk.table).toLowerCase() !== want) continue;
      if (!byId.has(fk.id)) byId.set(fk.id, { table, columns: [], onDelete: fk.on_delete });
      byId.get(fk.id).columns.push({ from: fk.from, to: fk.to || pk[fk.seq] });
    }
    out.push(...byId.values());
  }
  return out;
}

// SQL that is true when some other row points at the parent row. '0' when
// nothing can.
function _referencedSql(db, parent) {
  const refs = referencesTo(db, parent);
  if (!refs.length) return '0';
  return refs.map((r) => {
    const on = r.columns.map((c) => `c.${_q(c.from)} = ${_q(parent)}.${_q(c.to)}`).join(' AND ');
    return `EXISTS (SELECT 1 FROM ${_q(r.table)} c WHERE ${on})`;
  }).join(' OR ');
}

// The collector-status grouping: a connection is (account_id, platform_key)
// over runs that are not comment runs.
const CONNECTION_RUNS = `account_id IS NOT NULL AND platform_key IS NOT NULL AND run_type != 'comments'`;

const NEWEST_RUN_SQL = `scrape_runs.id IN (
  SELECT id FROM (
    SELECT id, started_at, MAX(started_at) OVER (PARTITION BY account_id, platform_key) AS newest
      FROM scrape_runs WHERE ${CONNECTION_RUNS}
  ) WHERE started_at = newest)`;

const NEWEST_SUCCESS_SQL = `scrape_runs.id IN (
  SELECT id FROM (
    SELECT id, started_at, MAX(started_at) OVER (PARTITION BY account_id, platform_key) AS newest
      FROM scrape_runs WHERE ${CONNECTION_RUNS} AND status = 'success'
  ) WHERE started_at = newest)`;

// Columns that name a run without a declared foreign key. A run any of them
// names is kept ('referenced'). tests/r19-e-manual-trim.test.js fails when the
// schema grows a run-id-looking column that is neither here, nor a declared
// foreign key, nor excused there by name.
const NAMED_RUN_REFERENCES = Object.freeze([
  Object.freeze({ table: 'comment_capture_outcomes', column: 'run_id' }),
  Object.freeze({ table: 'connection_freshness', column: 'last_run_id' }),
]);

function _namedRefSql(db) {
  const have = new Set(db.prepare("SELECT lower(name) AS n FROM sqlite_master WHERE type = 'table'").all().map((r) => r.n));
  const parts = NAMED_RUN_REFERENCES.filter((r) => have.has(r.table))
    .map((r) => `scrape_runs.id IN (SELECT ${_q(r.column)} FROM ${_q(r.table)} WHERE ${_q(r.column)} IS NOT NULL)`);
  return parts.length ? parts.join(' OR ') : '0';
}

const PARENT_RUN_SQL = `scrape_runs.id IN (
  SELECT json_extract(c.meta_json, '$.parentRunId') FROM scrape_runs c
   WHERE json_valid(c.meta_json)
     AND json_extract(c.meta_json, '$.parentRunId') IS NOT NULL
     AND json_extract(c.meta_json, '$.parentRunId') != c.id)`;

// The WHERE clauses, built once per call so the preview and the run use the
// same text. Each takes the cutoff as its one parameter.
//
// A row whose id is not text (NULL, a number, a BLOB: no app writer makes one)
// is never removable: it is outside the plan, the hash and the delete, and is
// listed in kept[] as 'unreadable-id'. Text ids compare and bind unambiguously;
// the others cannot be told apart once turned into text.
const RUN_ID_TEXT = "typeof(scrape_runs.id) = 'text'";
const EVENT_ID_TEXT = "typeof(health_events.id) = 'text'";

function _plan(db) {
  const runsAged = `scrape_runs.started_at < ? AND scrape_runs.status IN (${TERMINAL_STATUSES.map(_sqlString).join(', ')})`;
  const runsOld = `${runsAged} AND ${RUN_ID_TEXT}`;
  const reasons = [
    { reason: 'has-results', sql: `(${_referencedSql(db, 'scrape_runs')})` },
    { reason: 'referenced', sql: `(${_namedRefSql(db)})` },
    { reason: 'newest-run', sql: `(${NEWEST_RUN_SQL})` },
    { reason: 'newest-success', sql: `(${NEWEST_SUCCESS_SQL})` },
    { reason: 'parent-run', sql: `(${PARENT_RUN_SQL})` },
  ];
  // Each kept run under the first reason that holds: not any earlier one.
  const runsKept = reasons.map((r, i) => ({
    reason: r.reason,
    where: [runsOld, r.sql, ...reasons.slice(0, i).map((e) => `NOT ${e.sql}`)].join(' AND '),
  }));
  // Every old run with a terminal status whose id is not text (the other
  // reasons cannot be judged for such an id, so none is applied to it).
  runsKept.push({ reason: 'unreadable-id', where: `${runsAged} AND NOT ${RUN_ID_TEXT}` });
  const eventsAged = 'health_events.occurred_at < ?';
  const eventsOld = `${eventsAged} AND ${EVENT_ID_TEXT}`;
  const eventsRef = `(${_referencedSql(db, 'health_events')})`;
  return {
    remove: {
      scrape_runs: [runsOld, ...reasons.map((r) => `NOT ${r.sql}`)].join(' AND '),
      health_events: `${eventsOld} AND NOT ${eventsRef}`,
    },
    runsKept,
    eventsKept: [
      { reason: 'has-results', where: `${eventsOld} AND ${eventsRef}` },
      { reason: 'unreadable-id', where: `${eventsAged} AND NOT ${EVENT_ID_TEXT}` },
    ],
  };
}

function _count(db, table, where, cutoff) {
  return db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE ${where}`).get(cutoff).n || 0;
}

function _counts(db, plan, cutoff) {
  const out = {};
  for (const t of TABLES) out[t] = _count(db, t, plan.remove[t], cutoff);
  return out;
}

// The ids the remove WHERE matches, per table, sorted. The WHERE admits text
// ids only; anything else reaching here is a fault, never coerced.
function _matchedIds(db, plan, cutoff) {
  const out = {};
  for (const t of TABLES) {
    out[t] = db.prepare(`SELECT id FROM ${t} WHERE ${plan.remove[t]}`).all(cutoff)
      .map((r) => {
        if (typeof r.id !== 'string') throw new Error(`${t} matched an id that is not text`);
        return r.id;
      }).sort();
  }
  return out;
}

// The backup is a real file: exists, is a regular file, has bytes.
function _isRealFile(p) {
  if (typeof p !== 'string' || !p) return false;
  try {
    const st = fs.statSync(p);
    return st.isFile() && st.size > 0;
  } catch (_) {
    return false;
  }
}

// SHA-256 hex over the matched ids: tables in a fixed order, every table name
// and id length-prefixed, so no two different id sets hash alike by joining.
function _digest(idsByTable) {
  const h = crypto.createHash('sha256');
  for (const t of TABLES) {
    const list = idsByTable[t];
    h.update(`${t.length}:${t}#${list.length};`);
    for (const id of list) h.update(`${Buffer.byteLength(id, 'utf8')}:${id};`);
  }
  return h.digest('hex');
}

function _countsOf(idsByTable) {
  const out = {};
  for (const t of TABLES) out[t] = idsByTable[t].length;
  return out;
}

const DELETE_CHUNK = 500;

function _deleteIds(db, table, list) {
  let n = 0;
  for (let i = 0; i < list.length; i += DELETE_CHUNK) {
    const part = list.slice(i, i + DELETE_CHUNK);
    const res = db.prepare(`DELETE FROM ${table} WHERE id IN (${part.map(() => '?').join(', ')})`).run(...part);
    n += Number(res.changes) || 0;
  }
  return n;
}

/**
 * previewTrim({ olderThanDays, nowMs? }) — what a trim would remove. Writes
 * nothing. Pass `cutoff`, `expected` and `digest` back to runTrim unchanged.
 *
 * @returns {{ ok:true, olderThanDays:number, cutoff:string,
 *             tables:[{table:'scrape_runs',rows:number},{table:'health_events',rows:number}],
 *             expected:{ scrape_runs:number, health_events:number },
 *             digest:string,
 *             kept:[{table:string, rows:number, reason:string}] }
 *          | { ok:false, code:'invalid-days' } | null when the DB is not open}
 */
function previewTrim({ olderThanDays, nowMs = Date.now() } = {}) {
  if (!_validDays(olderThanDays)) return { ...REFUSED };
  const db = getDbSafe();
  if (!db) return null;
  const cutoff = _cutoffIso(olderThanDays, nowMs);
  const p = _plan(db);
  const matched = _matchedIds(db, p, cutoff);
  const expected = _countsOf(matched);
  const kept = p.runsKept.map((k) => ({ table: 'scrape_runs', rows: _count(db, 'scrape_runs', k.where, cutoff), reason: k.reason }));
  // health_events entries are listed only when they hold a row (no row points
  // at health_events today, and no app writer makes a non-text id).
  for (const k of p.eventsKept) {
    const rows = _count(db, 'health_events', k.where, cutoff);
    if (rows > 0) kept.push({ table: 'health_events', rows, reason: k.reason });
  }
  return {
    ok: true,
    olderThanDays,
    cutoff,
    tables: TABLES.map((t) => ({ table: t, rows: expected[t] })),
    expected,
    digest: _digest(matched),
    kept,
  };
}

function _validExpected(e) {
  if (!e || typeof e !== 'object' || Array.isArray(e)) return false;
  return TABLES.every((t) => Number.isInteger(e[t]) && e[t] >= 0);
}

// A cutoff is accepted only in the exact form previewTrim writes (an ISO
// instant), since rows are compared to it as text.
function _validCutoff(c) {
  if (typeof c !== 'string') return false;
  const ms = Date.parse(c);
  return Number.isFinite(ms) && new Date(ms).toISOString() === c;
}

function _validDigest(d) {
  return typeof d === 'string' && /^[0-9a-f]{64}$/.test(d);
}

function _sameCounts(a, b) {
  return TABLES.every((t) => a[t] === b[t]);
}

// The set of ids is the promise: same counts AND same digest.
function _sameAsPreview(matched, expected, digest) {
  return _sameCounts(_countsOf(matched), expected) && _digest(matched) === digest;
}

class _Changed extends Error {}

/**
 * runTrim({ olderThanDays, cutoff, expected, digest, nowMs? }) — remove the
 * very rows a preview listed. `cutoff`, `expected` and `digest` are the
 * preview's own values.
 *
 * Refusals that remove nothing:
 *   { ok:false, code:'invalid-days' }       olderThanDays not an integer in 30..36500
 *   { ok:false, reason:'not-previewed' }    cutoff, expected or digest missing or malformed
 *   { ok:false, reason:'cutoff-too-recent'} cutoff later than now minus olderThanDays days
 *   { ok:false, reason:'changed' }          the matched ids are not the previewed ones
 *   { ok:false, reason:'backup-failed' }    no backup file was written (whatever the reason)
 *   { ok:false, reason:'trim-failed' }      the delete failed and was rolled back
 *
 * @returns {Promise<{ ok:true, removed:{ scrape_runs:number, health_events:number }, backupPath:string }
 *          | { ok:false, reason:string } | { ok:false, code:'invalid-days' } | null>}
 */
async function runTrim({ olderThanDays, cutoff, expected, digest, nowMs = Date.now() } = {}) {
  if (!_validDays(olderThanDays)) return { ...REFUSED };
  if (!_validCutoff(cutoff) || !_validExpected(expected) || !_validDigest(digest)) {
    return { ok: false, reason: 'not-previewed' };
  }
  if (Date.parse(cutoff) > nowMs - olderThanDays * DAY_MS) return { ok: false, reason: 'cutoff-too-recent' };
  const db = getDbSafe();
  if (!db) return null;

  // First check, before the backup: a run that would be refused leaves no
  // new backup behind.
  let same;
  try {
    same = _sameAsPreview(_matchedIds(db, _plan(db), cutoff), expected, digest);
  } catch (err) {
    log.error('[retention] trim check failed, nothing removed:', err && err.message);
    return { ok: false, reason: 'trim-failed' };
  }
  if (!same) return { ok: false, reason: 'changed' };

  // Nothing is deleted without a backup file: the step must report success AND
  // name an existing regular file with bytes in it. A sandbox that skips
  // backups (path null), a missing path, a folder or an empty file is refused.
  let bk;
  try { bk = await backup.backupDatabase(BACKUP_TAG); } catch (_) { bk = null; }
  if (!bk || bk.ok !== true || !_isRealFile(bk.path)) return { ok: false, reason: 'backup-failed' };

  try {
    const removed = withTransaction((tx) => {
      // Second check, inside the transaction: catches a change made while the
      // backup was being written. Then delete exactly the ids just hashed.
      const matched = _matchedIds(tx, _plan(tx), cutoff);
      if (!_sameAsPreview(matched, expected, digest)) throw new _Changed();
      const out = {};
      for (const t of TABLES) {
        out[t] = _deleteIds(tx, t, matched[t]);
        if (out[t] !== matched[t].length) throw new _Changed();
      }
      return out;
    });
    log.info(`[retention] trim (${olderThanDays}d, before ${cutoff}): removed ${removed.scrape_runs} scrape_runs, ${removed.health_events} health_events`);
    return { ok: true, removed, backupPath: bk.path };
  } catch (err) {
    if (err instanceof _Changed) return { ok: false, reason: 'changed' };
    log.error('[retention] trim failed, nothing removed:', err && err.message);
    return { ok: false, reason: 'trim-failed' };
  }
}

module.exports = { previewTrim, runTrim, referencesTo, NAMED_RUN_REFERENCES, MIN_DAYS, MAX_DAYS };
