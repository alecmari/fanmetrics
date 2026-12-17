'use strict';

// Chart hidden spans (migration 059, owner gate G-FB; unit 1.5, optimize-16
// w1e 2026-09-25).
//
// "Hide Apr 11, 2025 – Apr 20, 2026 on charts" on an account whose early
// history looks copied from another account. DISPLAY-ONLY: this module never
// deletes, edits or writes a reading. It stores one row that the chart
// adapters read to leave the span undrawn, and "Show again" soft-clears it.
//
// A span is only accepted when it is EXACTLY the span the copied-history
// detector (read-models/account-history-read-model.js) reports for that
// account right now — the renderer cannot invent a span, and a stale button
// (the history changed since the sheet opened) is refused with a sentence.

const crypto = require('crypto');
const { getDbSafe } = require('../db/helpers/db-safe');
const { withTransaction } = require('../db/index');
const { nowIso } = require('../db/helpers/timestamps');
const { validateDay } = require('./release-windows');

const PLATFORM_KEY_RE = /^[a-z][a-z0-9]{1,30}(_[0-9]{1,3})?$/;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HIDE_KEYS = Object.freeze(['platformKey', 'fromDay', 'toDay']);
// Why a span is hidden. The column has no CHECK (059), so this list is the
// vocabulary; hideSpan refuses anything else.
const REASONS = Object.freeze(['copied_history']);

function _fail(msg) { throw new Error(msg); }
function _isPlainObject(v) { return v != null && typeof v === 'object' && !Array.isArray(v); }

/** validateHiddenSpanHide(payload) → { platformKey, fromDay, toDay }. */
function validateHiddenSpanHide(payload) {
  if (!_isPlainObject(payload)) _fail('Say which account and which days to hide.');
  for (const k of Object.keys(payload)) {
    if (!HIDE_KEYS.includes(k)) _fail(`Unknown hidden-span field: ${k}`);
  }
  const platformKey = payload.platformKey;
  if (typeof platformKey !== 'string' || !PLATFORM_KEY_RE.test(platformKey)) _fail('Invalid account.');
  const fromDay = validateDay(payload.fromDay, 'The first hidden day');
  const toDay = validateDay(payload.toDay, 'The last hidden day');
  if (toDay < fromDay) _fail('The last hidden day is before the first.');
  return { platformKey, fromDay, toDay };
}

/** validateHiddenSpanId(id) → lower-cased uuid. */
function validateHiddenSpanId(id) {
  if (typeof id !== 'string' || !UUID_RE.test(id)) _fail('Invalid hidden span id.');
  return id.toLowerCase();
}

function _tableExists(db, name) {
  try {
    return !!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  } catch (_) { return false; }
}

/**
 * hideSpan({ accountId, platformKey, fromDay, toDay, detail, reason }) → { ok, id, created, retired } | { error } | null.
 * `detail` is the detector's evidence (verified by the caller) and is stored
 * verbatim so the chart note can say why. Hiding a span that is already
 * hidden returns the live row (created: false), never a duplicate.
 *
 * ONE LIVE HIDE PER ACCOUNT (store audit M1, 2026-09-25). The detector's span
 * can drift (an earlier backfill, a change on the sibling account, a
 * re-created platform row). A new hide therefore soft-retires every other
 * live hide of the same account (shown_at set, the row kept) in the SAME
 * transaction as the insert, so an older hide can never linger with no
 * "Show again" beside it. `retired` counts them.
 */
function hideSpan({ accountId, platformKey, fromDay, toDay, detail = {}, reason = 'copied_history', now = null } = {}) {
  if (!REASONS.includes(reason)) return { error: 'Unknown reason for hiding on charts.' };
  const db = getDbSafe();
  if (!db) return null;
  if (!_tableExists(db, 'chart_hidden_spans')) return { error: 'Hiding on charts is not available on this database yet.' };
  const live = db.prepare(
    `SELECT id FROM chart_hidden_spans
      WHERE account_id = ? AND platform_key = ? AND from_day = ? AND to_day = ? AND shown_at IS NULL`,
  ).get(accountId, platformKey, fromDay, toDay);
  if (live) return { ok: true, id: live.id, created: false, retired: 0 };
  const at = now || nowIso();
  const id = crypto.randomUUID();
  const retired = withTransaction(() => {
    const r = db.prepare(
      `UPDATE chart_hidden_spans SET shown_at = ?, updated_at = ?
        WHERE account_id = ? AND platform_key = ? AND shown_at IS NULL`,
    ).run(at, at, accountId, platformKey);
    db.prepare(
      `INSERT INTO chart_hidden_spans
         (id, account_id, platform_key, from_day, to_day, reason, detail_json, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(id, accountId, platformKey, fromDay, toDay, reason, JSON.stringify(detail || {}), at, at);
    return r.changes;
  });
  return { ok: true, id, created: true, retired };
}

/** showSpan({ accountId, id }) → { ok, shown } | null. Soft: the row stays, shown_at is set. */
function showSpan({ accountId, id, now = null } = {}) {
  const db = getDbSafe();
  if (!db) return null;
  if (!_tableExists(db, 'chart_hidden_spans')) return { ok: true, shown: 0 };
  const at = now || nowIso();
  const r = db.prepare(
    'UPDATE chart_hidden_spans SET shown_at = ?, updated_at = ? WHERE id = ? AND account_id = ? AND shown_at IS NULL',
  ).run(at, at, id, accountId);
  return { ok: true, shown: r.changes };
}

module.exports = {
  REASONS,
  validateHiddenSpanHide,
  validateHiddenSpanId,
  hideSpan,
  showSpan,
};
