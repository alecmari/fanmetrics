'use strict';

// data-tools.js — 1.6 B5 "Tools": self-service data fixes the owner's boss can
// run alone (owner answer #10, 2026-09-27).
//
//   correctNumber / undoCorrection   the D18 corrections ledger (063): an
//                                    override row for one cell; the stored
//                                    reading is never rewritten.
//   restoreDeletedPitchRows          Undo for data-fixes.deletePitchRows, which
//                                    journals every deleted row first.
//
// THE LAW (same as data-fixes.js, plus the log):
//   (a) DB guard → { ok:false, code:'no-db' }.
//   (b) validation + domain guards BEFORE the backup.
//   (c) backupDatabase(BACKUP_TAG) first; a failed backup aborts.
//   (d) the change AND its data_change_log rows in ONE transaction.
//   (e) plain JSON back ({ ok, … } | { ok:false, code, error }).
//
// data_change_log (062) is the log: `change` names the operation and carries
// the operation's own id, so its UNIQUE(change, table, row, column) never
// collides between two runs.

const crypto = require('crypto');
const { getDbSafe } = require('../db/helpers/db-safe');
const { withTransaction } = require('../db/index');
const { backupDatabase, todaysBackup } = require('../db/backup');
const { nowIso } = require('../db/helpers/timestamps');
const { insertCorrectionRow, validateValueCorrection } = require('./corrections');

// The backup kind every B5 tool takes. Not the nightly shape, so nightly
// retention (NIGHTLY_FILE_RE) can never select it.
const BACKUP_TAG = 'pre-fix';

// The daily_snapshots columns a value correction may override. The read-model
// seam (read-models/_effective-snapshots.js) applies exactly these.
const CORRECTABLE_METRICS = Object.freeze([
  'followers', 'following', 'total_posts', 'monthly_listeners', 'listeners',
]);

function _tableReady(db, name) {
  try {
    return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  } catch (_) { return false; }
}

function _log(db, { change, table, rowId, column, oldValue = null, newValue = null, at }) {
  db.prepare(`
    INSERT INTO data_change_log (change, table_name, row_id, column_name, old_value, new_value, changed_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `).run(change, table, String(rowId), column,
    oldValue == null ? null : String(oldValue), newValue == null ? null : String(newValue), at);
}

async function _backup({ oncePerDay = false } = {}) {
  if (oncePerDay) {
    const today = todaysBackup(BACKUP_TAG);
    if (today) return today;
  }
  const bk = await backupDatabase(BACKUP_TAG);
  return bk && bk.ok ? bk : null;
}

// fix16 corrections-r1-7 — the correction backup policy. Correct a number and
// its Undo never rewrite a stored reading: Correct inserts one override row
// (and stamps reverted_at on the row it replaces), Undo stamps reverted_at.
// The corrections ledger plus its data_change_log entry already IS the
// row-level undo journal, so a full database copy per click (310 MB on the
// owner's Mac, kept 90 days) bought nothing a second time. These two tools
// keep at most ONE pre-fix copy per local day: the first correction tool of
// the day takes it, later ones reuse it. That copy predates every correction
// written that day, so it stays a valid "before today's fixes" restore point
// if the ledger code itself ever misbehaved. We keep the daily net rather
// than drop the copy entirely because the copy is the one recovery path that
// does not depend on the code being correct. Merge, move and pitch deletes
// (which DO rewrite or remove rows) still take a fresh copy every time.
const CORRECTION_BACKUP = Object.freeze({ oncePerDay: true });

// ── (1) Correct a number ─────────────────────────────────────────────────────

/**
 * correctNumber({ accountId, platformKey, metric, subjectDate, correctedValue,
 *   actor?, reason? }) → { ok:true, id, replacedId, originalValue, backupPath }
 *   | { ok:false, code, error }.
 * originalValue is READ from the stored reading (never trusted from the
 * caller), so the ledger always keeps what was really recorded.
 */
async function correctNumber(input = {}) {
  const db = getDbSafe();
  if (!db) return { ok: false, code: 'no-db', error: 'The database is not ready' };
  if (!_tableReady(db, 'corrections') || !_tableReady(db, 'data_change_log')) {
    return { ok: false, code: 'no-table', error: 'corrections ledger missing' };
  }
  const i = input && typeof input === 'object' ? input : {};
  if (!i.platformKey) return { ok: false, code: 'invalid', error: 'platformKey is required' };
  if (!CORRECTABLE_METRICS.includes(String(i.metric || ''))) {
    return { ok: false, code: 'invalid', error: 'This number cannot be corrected here' };
  }
  const acct = db.prepare('SELECT id FROM accounts WHERE id = ?').get(String(i.accountId || ''));
  if (!acct) return { ok: false, code: 'not-found', error: 'Unknown artist' };
  const snap = db.prepare(
    `SELECT ${i.metric} AS v FROM daily_snapshots WHERE account_id = ? AND platform_key = ? AND snapshot_date = ?`
  ).get(String(i.accountId), String(i.platformKey), String(i.subjectDate || ''));
  const originalValue = snap && snap.v != null ? Number(snap.v) : null;
  const v = validateValueCorrection({ ...i, originalValue });
  if (!v.ok) return v;
  const c = v.value;

  const bk = await _backup(CORRECTION_BACKUP);
  if (!bk) return { ok: false, code: 'backup-failed', error: 'Could not back up the database — nothing changed' };

  const res = withTransaction((tx) => {
    const at = nowIso();
    const prior = tx.prepare(`
      SELECT id, corrected_value FROM corrections
       WHERE kind = 'value' AND reverted_at IS NULL AND account_id = ?
         AND COALESCE(platform_key, '') = COALESCE(?, '') AND metric = ? AND subject_date = ?
    `).get(c.accountId, c.platformKey, c.metric, c.subjectDate);
    if (prior) {
      tx.prepare('UPDATE corrections SET reverted_at = ?, reverted_by = ? WHERE id = ?').run(at, c.actor, prior.id);
    }
    const id = insertCorrectionRow(tx, { kind: 'value', ...c, createdAt: at });
    _log(tx, {
      change: `tool_correct:${id}`, table: 'corrections', rowId: id, column: 'corrected_value',
      oldValue: prior ? prior.corrected_value : c.originalValue, newValue: c.correctedValue, at,
    });
    return { id, replacedId: prior ? prior.id : null };
  });
  return { ok: true, ...res, originalValue: c.originalValue, backupPath: bk.path };
}

/**
 * undoCorrection({ id, actor? }) → { ok:true, id } | { ok:false, code, error }.
 * The override stops applying; the stored reading shows again. The row stays.
 */
async function undoCorrection({ id, actor = 'owner' } = {}) {
  const db = getDbSafe();
  if (!db) return { ok: false, code: 'no-db', error: 'The database is not ready' };
  if (!_tableReady(db, 'corrections')) return { ok: false, code: 'no-table', error: 'corrections ledger missing' };
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return { ok: false, code: 'invalid', error: 'id must be a positive integer' };
  const row = db.prepare('SELECT id, kind, reverted_at FROM corrections WHERE id = ?').get(n);
  if (!row) return { ok: false, code: 'not-found', error: 'Correction not found' };
  if (row.kind !== 'value') return { ok: false, code: 'not-revertible', error: 'Only number corrections undo here' };
  if (row.reverted_at) return { ok: true, id: n, alreadyReverted: true };

  const bk = await _backup(CORRECTION_BACKUP);
  if (!bk) return { ok: false, code: 'backup-failed', error: 'Could not back up the database — nothing changed' };

  const who = String(actor || 'owner').trim().slice(0, 128) || 'owner';
  withTransaction((tx) => {
    const at = nowIso();
    tx.prepare('UPDATE corrections SET reverted_at = ?, reverted_by = ? WHERE id = ? AND reverted_at IS NULL').run(at, who, n);
    _log(tx, { change: `tool_correct_undo:${n}`, table: 'corrections', rowId: n, column: 'reverted_at', oldValue: null, newValue: at, at });
  });
  return { ok: true, id: n };
}

/**
 * listValueCorrections({ accountId }) → { ok:true, rows } — every value
 * correction of one artist (active and undone), newest first, for the About
 * card and the corrected mark.
 */
function listValueCorrections({ accountId } = {}) {
  const db = getDbSafe();
  if (!db) return { ok: false, code: 'no-db', rows: [] };
  if (!_tableReady(db, 'corrections')) return { ok: true, rows: [] };
  const rows = db.prepare(`
    SELECT id, platform_key, metric, subject_date, original_value, corrected_value, actor, reason,
           created_at, reverted_at, reverted_by
      FROM corrections
     WHERE kind = 'value' AND account_id = ?
     ORDER BY created_at DESC, id DESC
     LIMIT 500
  `).all(String(accountId || ''));
  // fix16 corrections-r1-5: a same-day recapture updates the stored row in
  // place, so after a correction the stored reading may be NEWER than the
  // ledger's "was". For an active correction, report the reading stored now
  // when it was captured after the correction and differs from the original,
  // so the About card can say so instead of silently masking it. Never
  // reverts anything; the metric is whitelisted before it names a column.
  const newer = (r) => {
    if (r.reverted_at != null || !CORRECTABLE_METRICS.includes(r.metric) || !r.platform_key || !r.subject_date) return null;
    try {
      const s = db.prepare(`SELECT ${r.metric} AS v, scraped_at AS at FROM daily_snapshots
         WHERE account_id = ? AND platform_key = ? AND snapshot_date = ?
           AND julianday(scraped_at) > julianday(?)`).get(String(accountId), r.platform_key, r.subject_date, r.created_at);
      if (!s || s.v == null) return null;
      const v = Number(s.v);
      if (!Number.isFinite(v) || (r.original_value != null && v === Number(r.original_value))) return null;
      return { value: v, capturedAt: s.at };
    } catch (_) { return null; }
  };
  return {
    ok: true,
    rows: rows.map((r) => ({
      id: r.id, platformKey: r.platform_key, metric: r.metric, subjectDate: r.subject_date,
      originalValue: r.original_value, correctedValue: r.corrected_value, actor: r.actor,
      reason: r.reason || null, createdAt: r.created_at, revertedAt: r.reverted_at || null,
      revertedBy: r.reverted_by || null, active: r.reverted_at == null,
      newerReading: newer(r),
    })),
  };
}

// ── (4) Undo a deleted pitch row ─────────────────────────────────────────────

const PITCH_DELETE_PREFIX = 'tool_pitch_delete:';

/** newUndoToken() → a random token naming one delete in data_change_log. */
function newUndoToken() {
  // PLAN-TEAM-SYNC §5.3b: pinned while bundle-run runs a tool twice.
  try { const t = require('../../team/tool-sandbox').pinnedToken(); if (t) return t; } catch (_) { /* no sandbox */ }
  return crypto.randomBytes(9).toString('hex');
}

/**
 * journalPitchRows(tx, { token, rows, at }) — runs INSIDE the delete's
 * transaction: one data_change_log row per deleted pitch, old_value = the full
 * row as JSON. Called by data-fixes.deletePitchRows.
 */
function journalPitchRows(tx, { token, rows, at }) {
  for (const r of rows) {
    _log(tx, { change: PITCH_DELETE_PREFIX + token, table: 'pitch_submissions', rowId: r.id, column: '*', oldValue: JSON.stringify(r), newValue: null, at });
  }
}

/**
 * restoreDeletedPitchRows({ undoToken }) → { ok:true, restored }
 *   | { ok:false, code, error }. Re-inserts the journalled rows with their
 * original ids. A row whose id (or unique key) is taken again is refused as a
 * whole — nothing is half-restored.
 */
async function restoreDeletedPitchRows({ undoToken } = {}) {
  const db = getDbSafe();
  if (!db) return { ok: false, code: 'no-db', error: 'The database is not ready' };
  const token = String(undoToken || '');
  if (!/^[a-f0-9]{8,64}$/.test(token)) return { ok: false, code: 'invalid', error: 'Invalid undo token' };
  if (!_tableReady(db, 'data_change_log')) return { ok: false, code: 'no-table', error: 'change log missing' };
  const change = PITCH_DELETE_PREFIX + token;
  const logged = db.prepare(`SELECT row_id, old_value FROM data_change_log WHERE change = ? AND table_name = 'pitch_submissions' ORDER BY id`).all(change);
  if (!logged.length) return { ok: false, code: 'not-found', error: 'Nothing to undo' };
  const done = db.prepare('SELECT 1 FROM data_change_log WHERE change = ? LIMIT 1').get(`tool_pitch_restore:${token}`);
  if (done) return { ok: true, restored: 0, alreadyRestored: true };

  const cols = new Set(db.prepare('PRAGMA table_info(pitch_submissions)').all().map((c) => c.name));
  const rows = logged.map((l) => {
    let obj = null;
    try { obj = JSON.parse(l.old_value); } catch (_) { obj = null; }
    return obj && typeof obj === 'object' ? obj : null;
  });
  if (rows.some((r) => !r)) return { ok: false, code: 'corrupt', error: 'The saved rows could not be read' };
  for (const r of rows) {
    if (!db.prepare('SELECT id FROM accounts WHERE id = ?').get(r.account_id)) {
      return { ok: false, code: 'not-found', error: 'The artist no longer exists' };
    }
    if (db.prepare('SELECT 1 FROM pitch_submissions WHERE id = ?').get(r.id)) {
      return { ok: false, code: 'conflict', error: 'A pitch with the same id exists again' };
    }
  }

  const bk = await _backup();
  if (!bk) return { ok: false, code: 'backup-failed', error: 'Could not back up the database — nothing changed' };

  try {
    const restored = withTransaction((tx) => {
      const at = nowIso();
      let n = 0;
      for (const r of rows) {
        const keys = Object.keys(r).filter((k) => cols.has(k));
        const res = tx.prepare(
          `INSERT INTO pitch_submissions (${keys.join(', ')}) VALUES (${keys.map(() => '?').join(', ')})`
        ).run(...keys.map((k) => r[k]));
        n += res.changes || 0;
        _log(tx, { change: `tool_pitch_restore:${token}`, table: 'pitch_submissions', rowId: r.id, column: '*', oldValue: null, newValue: 'restored', at });
      }
      return n;
    });
    return { ok: true, restored };
  } catch (err) {
    return { ok: false, code: 'conflict', error: 'The pitch could not be restored: ' + (err && err.message ? err.message : 'unknown') };
  }
}

module.exports = {
  BACKUP_TAG,
  CORRECTABLE_METRICS,
  correctNumber,
  undoCorrection,
  listValueCorrections,
  newUndoToken,
  journalPitchRows,
  restoreDeletedPitchRows,
};
