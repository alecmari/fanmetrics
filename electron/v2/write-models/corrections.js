'use strict';

// corrections.js — the corrections ledger (D18, migration 063). Owner-approved
// 2026-09-27 (optimize-16 held writes, second batch).
//
// One row per human correction that changes a number somewhere in the app:
//   - 'value'        "correct this number": an OVERRIDE row for one cell
//                    (account, platform, metric, day). The underlying reading
//                    is never rewritten, so reverting restores it exactly.
//   - 'reassign'     records moved from one artist to another (pitch rows —
//                    reassignPitchRows, the D11 Groover move).
//   - 'persona_move' a platform account moved to another persona.
// Rows are never deleted by the app. Reverting stamps reverted_at/reverted_by;
// read models apply only active rows (reverted_at IS NULL).
//
// SQLite-native (no JSON source of truth). Every exported function early-returns
// null when SQLite never bootstrapped. Every query is parameterized.
// `insertCorrectionRow(db, …)` runs INSIDE a caller's transaction (data-fixes,
// personas, repairs); the other writers open their own via withTransaction().
//
// IPC-READY: recordValueCorrection / revertCorrection / listCorrections validate
// their own input and return plain JSON ({ ok, … } or { ok:false, code, error }),
// so a handler can pass the renderer payload straight through. No channel is
// registered here (the single IPC owner wires it).

const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');
const { jsonStringify, jsonParse } = require('../db/helpers/json');
const { withTransaction } = require('../db/index');

const KINDS = Object.freeze(['value', 'reassign', 'persona_move']);
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const METRIC_RE = /^[a-z][a-z0-9_]{0,63}$/;
const MAX_TEXT = 500;

function _tableReady(db) {
  try {
    return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'corrections'").get());
  } catch (_) { return false; }
}

function _text(v, max = MAX_TEXT) {
  if (v == null) return null;
  const s = String(v).trim();
  return s ? s.slice(0, max) : null;
}

function _num(v) {
  if (v == null || v === '') return null;
  const n = typeof v === 'number' ? v : Number(v);
  return Number.isFinite(n) ? n : NaN;
}

function _row(r) {
  if (!r) return null;
  return {
    id: r.id,
    kind: r.kind,
    accountId: r.account_id,
    fromAccountId: r.from_account_id || null,
    platformKey: r.platform_key || null,
    metric: r.metric,
    subjectDate: r.subject_date || null,
    originalValue: r.original_value,
    correctedValue: r.corrected_value,
    actor: r.actor,
    reason: r.reason || null,
    payload: jsonParse(r.payload_json),
    createdAt: r.created_at,
    revertedAt: r.reverted_at || null,
    revertedBy: r.reverted_by || null,
    active: r.reverted_at == null,
  };
}

/**
 * insertCorrectionRow(db, fields) → id. Runs in the CALLER's transaction; no
 * validation beyond the table's own constraints (callers are trusted
 * write-models / repairs). Throws on constraint failure so the caller's
 * transaction rolls back with it.
 */
function insertCorrectionRow(db, {
  kind, accountId, fromAccountId = null, platformKey = null, metric, subjectDate = null,
  originalValue = null, correctedValue = null, actor = 'owner', reason = null, payload = {}, createdAt = null,
}) {
  const res = db.prepare(`
    INSERT INTO corrections
      (kind, account_id, from_account_id, platform_key, metric, subject_date,
       original_value, corrected_value, actor, reason, payload_json, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(kind, accountId, fromAccountId, platformKey, metric, subjectDate,
    originalValue, correctedValue, actor || 'owner', reason, jsonStringify(payload), createdAt || nowIso());
  return Number(res.lastInsertRowid);
}

/**
 * validateValueCorrection(input) → { ok:true, value } | { ok:false, code, error }.
 * Pure; exported so the IPC handler / contract can reuse the exact rules.
 */
function validateValueCorrection(input) {
  const i = input && typeof input === 'object' ? input : {};
  const accountId = _text(i.accountId, 64);
  if (!accountId) return { ok: false, code: 'invalid', error: 'accountId is required' };
  const metric = _text(i.metric, 64);
  if (!metric || !METRIC_RE.test(metric)) return { ok: false, code: 'invalid', error: 'metric must be a lower_snake_case name' };
  const subjectDate = _text(i.subjectDate, 10);
  if (!subjectDate || !DATE_RE.test(subjectDate)) return { ok: false, code: 'invalid', error: 'subjectDate must be YYYY-MM-DD' };
  const platformKey = _text(i.platformKey, 64);
  const originalValue = _num(i.originalValue);
  if (Number.isNaN(originalValue)) return { ok: false, code: 'invalid', error: 'originalValue must be a number or empty' };
  const correctedValue = _num(i.correctedValue);
  if (correctedValue == null || Number.isNaN(correctedValue)) return { ok: false, code: 'invalid', error: 'correctedValue must be a number' };
  if (originalValue != null && originalValue === correctedValue) return { ok: false, code: 'unchanged', error: 'The corrected value equals the original' };
  return {
    ok: true,
    value: {
      accountId, metric, subjectDate, platformKey, originalValue, correctedValue,
      actor: _text(i.actor, 128) || 'owner',
      reason: _text(i.reason),
    },
  };
}

/**
 * recordValueCorrection({ accountId, platformKey?, metric, subjectDate,
 *   originalValue?, correctedValue, actor?, reason? })
 * → { ok:true, id, replacedId } | { ok:false, code, error } | null (no DB).
 * One transaction: an active correction of the SAME cell is reverted first
 * (reverted_by = the new actor), then the new override row is inserted.
 */
function recordValueCorrection(input) {
  const db = getDbSafe();
  if (!db) return null;
  if (!_tableReady(db)) return { ok: false, code: 'no-table', error: 'corrections table missing' };
  const v = validateValueCorrection(input);
  if (!v.ok) return v;
  const c = v.value;
  const acct = db.prepare('SELECT id FROM accounts WHERE id = ?').get(c.accountId);
  if (!acct) return { ok: false, code: 'not-found', error: 'Unknown account' };
  return withTransaction((tx) => {
    const at = nowIso();
    const prior = tx.prepare(`
      SELECT id FROM corrections
       WHERE kind = 'value' AND reverted_at IS NULL AND account_id = ?
         AND COALESCE(platform_key, '') = COALESCE(?, '') AND metric = ? AND subject_date = ?
    `).get(c.accountId, c.platformKey, c.metric, c.subjectDate);
    if (prior) {
      tx.prepare('UPDATE corrections SET reverted_at = ?, reverted_by = ? WHERE id = ?').run(at, c.actor, prior.id);
    }
    const id = insertCorrectionRow(tx, { kind: 'value', ...c, createdAt: at });
    return { ok: true, id, replacedId: prior ? prior.id : null };
  });
}

/**
 * revertCorrection({ id, actor? }) → { ok:true, id } | { ok:false, code } | null.
 * Only 'value' corrections revert here (an override row stops applying). A
 * 'reassign' / 'persona_move' is undone by the action that made it (moving the
 * records back), which records its own row.
 */
function revertCorrection({ id, actor = 'owner' } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!_tableReady(db)) return { ok: false, code: 'no-table' };
  const n = Number(id);
  if (!Number.isInteger(n) || n <= 0) return { ok: false, code: 'invalid' };
  const row = db.prepare('SELECT id, kind, reverted_at FROM corrections WHERE id = ?').get(n);
  if (!row) return { ok: false, code: 'not-found' };
  if (row.kind !== 'value') return { ok: false, code: 'not-revertible' };
  if (row.reverted_at) return { ok: true, id: n, alreadyReverted: true };
  db.prepare('UPDATE corrections SET reverted_at = ?, reverted_by = ? WHERE id = ? AND reverted_at IS NULL')
    .run(nowIso(), _text(actor, 128) || 'owner', n);
  return { ok: true, id: n };
}

/**
 * listCorrections({ accountId?, includeReverted = true, limit = 200 })
 * → { ok:true, rows } | null. Newest first.
 */
function listCorrections({ accountId = null, includeReverted = true, limit = 200 } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!_tableReady(db)) return { ok: true, rows: [] };
  const lim = Math.max(1, Math.min(1000, Number(limit) || 200));
  const rows = db.prepare(`
    SELECT * FROM corrections
     WHERE (? IS NULL OR account_id = ? OR from_account_id = ?)
       AND (? = 1 OR reverted_at IS NULL)
     ORDER BY created_at DESC, id DESC
     LIMIT ?
  `).all(accountId, accountId, accountId, includeReverted ? 1 : 0, lim);
  return { ok: true, rows: rows.map(_row) };
}

/**
 * getActiveValueCorrections({ accountId, platformKey?, metric? }) → rows | null.
 * The read-model seam: the active override rows a read model applies on top
 * of stored readings.
 */
function getActiveValueCorrections({ accountId, platformKey = null, metric = null } = {}) {
  const db = getDbSafe();
  if (!db || !accountId) return null;
  if (!_tableReady(db)) return [];
  return db.prepare(`
    SELECT * FROM corrections
     WHERE kind = 'value' AND reverted_at IS NULL AND account_id = ?
       AND (? IS NULL OR platform_key = ?) AND (? IS NULL OR metric = ?)
     ORDER BY subject_date
  `).all(accountId, platformKey, platformKey, metric, metric).map(_row);
}

module.exports = {
  KINDS,
  insertCorrectionRow,
  validateValueCorrection,
  recordValueCorrection,
  revertCorrection,
  listCorrections,
  getActiveValueCorrections,
};
