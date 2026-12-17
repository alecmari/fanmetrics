'use strict';

// Health-event write model — migration 013.
//
// Persists failure events that previously had no stable storage: session-cookie
// write failures, corrupt session JSON, scrape-gate drain timeouts, background
// token revocations, etc.  These events are "born classified" — the caller
// always supplies an `errorCode`.
//
// DEDUPE-THROTTLE: if an identical (source, error_code, platform_key,
// account_id) unacknowledged event already exists within the last 6 hours,
// we skip inserting a new row and return { ok:true, id:<existing>, deduped:true }.
// This keeps the history honest (no record is silently merged or mutated) while
// preventing e.g. every failed mirror write from flooding the table.  The
// acknowledged_at window is intentionally excluded from the dedup key — an
// acknowledged duplicate is a new event.
//
// NEVER THROWS: every exported function wraps its body in try/catch and returns
// { ok:false } (or null) on any error so callers in failure paths can record
// without masking their own errors.

const crypto = require('crypto');
const { getDbSafe } = require('../db/helpers/db-safe');
const { nowIso } = require('../db/helpers/timestamps');
const { jsonStringify } = require('../db/helpers/json');

// 6-hour dedup window in ISO offset arithmetic (ms).
const DEDUP_WINDOW_MS = 6 * 60 * 60 * 1000;

// HLTH2-ANSI: strip ANSI escape codes before persisting `message`.  Playwright
// and Chromium occasionally embed colour/bold sequences in error text (e.g.
// net::ERR_* banners); the read-time strip in error-codes.classifyError only
// cleans messages it re-classifies, so a health_event written here (e.g. by the
// scrape-gate drain-timeout writer) could otherwise keep raw escapes.  This
// mirrors the ANSI_RE in electron/shared/error-codes.js as defense-in-depth.
// eslint-disable-next-line no-control-regex
const ANSI_RE = /\x1B\[[0-9;]*[A-Za-z]|\x1B[()][AB012]|\x1B[^[\]()#;?]*(?:(?:;[-a-zA-Z\d\/#&.:=?%@~_])*[A-PR-TZcf-ntqry=><~])/g;

function stripAnsi(str) {
  if (!str) return str;
  return String(str).replace(ANSI_RE, '');
}

/**
 * Record a health event.
 *
 * @param {object} opts
 * @param {string}  opts.source       — emitting subsystem e.g. 'sessions', 'scrape-gate'
 * @param {string}  opts.errorCode    — canonical code from ERROR-TAXONOMY.md
 * @param {string}  [opts.accountId]  — nullable; not every event is account-scoped
 * @param {string}  [opts.platformKey]— nullable; not every event is platform-scoped
 * @param {string}  [opts.message]    — one plain-language sentence
 * @param {object}  [opts.detail]     — JSON-serialisable technical context
 *
 * @returns {{ ok:true, id:string, deduped?:true } | { ok:false } | null}
 *   null   — DB not available (bootstrap not run yet; caller should treat as no-op)
 *   { ok:false } — DB available but write failed; caller error is unmasked
 *   { ok:true, id, deduped:true } — dedup-throttled; existing id returned
 *   { ok:true, id } — freshly inserted row
 */
function recordHealthEvent({ source, errorCode, accountId = null, platformKey = null,
  message = null, detail = {} } = {}) {
  try {
    const db = getDbSafe();
    if (!db) return null;

    if (!source || !errorCode) return { ok: false };

    // Dedupe-throttle: look for an unacknowledged event with the same signature
    // within the last 6 hours.  We build the query dynamically for the nullable
    // columns so we can use IS NULL / = ? appropriately — SQLite's `IS ?` with
    // a bound null parameter does not work consistently with better-sqlite3.
    const windowStart = new Date(Date.now() - DEDUP_WINDOW_MS).toISOString();
    const dedupClauses = [
      'source = ?',
      'error_code = ?',
      platformKey != null ? 'platform_key = ?' : 'platform_key IS NULL',
      accountId  != null ? 'account_id = ?'   : 'account_id IS NULL',
      'acknowledged_at IS NULL',
      'occurred_at >= ?',
    ];
    const dedupParams = [source, errorCode];
    if (platformKey != null) dedupParams.push(platformKey);
    if (accountId  != null) dedupParams.push(accountId);
    dedupParams.push(windowStart);
    const existing = db.prepare(`
      SELECT id FROM health_events
      WHERE ${dedupClauses.join(' AND ')}
      ORDER BY occurred_at DESC
      LIMIT 1
    `).get(...dedupParams);

    if (existing) {
      return { ok: true, id: existing.id, deduped: true };
    }

    const id = `he_${crypto.randomUUID()}`;
    const occurredAt = nowIso();

    // HLTH2-ANSI: strip ANSI escapes from the stored message (defense-in-depth).
    const cleanMessage = message ? stripAnsi(String(message)) : null;

    db.prepare(`
      INSERT INTO health_events
        (id, occurred_at, source, error_code, account_id, platform_key, message, detail_json)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(id, occurredAt, source, errorCode, accountId, platformKey, cleanMessage,
      jsonStringify(detail || {}));

    return { ok: true, id };
  } catch (_) {
    return { ok: false };
  }
}

/**
 * Acknowledge specific health events by id.  First acknowledgement timestamp
 * wins; idempotent.
 *
 * @param {{ ids: string[] }} opts
 * @returns {{ ok:true, changed:number } | { ok:false } | null}
 */
function acknowledgeHealthEvents({ ids } = {}) {
  try {
    const db = getDbSafe();
    if (!db) return null;
    const list = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string' && id) : [];
    if (!list.length) return { ok: true, changed: 0 };
    const ts = nowIso();
    const placeholders = list.map(() => '?').join(', ');
    const result = db.prepare(`
      UPDATE health_events
      SET acknowledged_at = ?
      WHERE id IN (${placeholders})
        AND acknowledged_at IS NULL
    `).run(ts, ...list);
    return { ok: true, changed: result.changes || 0 };
  } catch (_) {
    return { ok: false };
  }
}

/**
 * Acknowledge ALL unacknowledged health events, optionally capped to events
 * that occurred before an ISO timestamp (`before`, exclusive) and/or scoped to
 * a single account (`accountId`). HLTH-02: the Health screen is artist-scoped,
 * so a screen-level "Dismiss all" must only acknowledge the active artist's
 * events — passing accountId=null preserves the prior workspace-wide behavior
 * for any other callers.
 *
 * @param {{ before?: string|null, accountId?: string|null }} opts
 * @returns {{ ok:true, changed:number } | { ok:false } | null}
 */
function acknowledgeAllHealthEvents({ before = null, accountId = null } = {}) {
  try {
    const db = getDbSafe();
    if (!db) return null;
    const ts = nowIso();
    const clauses = ['acknowledged_at IS NULL'];
    const params = [ts];
    if (accountId) {
      clauses.push('account_id = ?');
      params.push(accountId);
    }
    if (before) {
      clauses.push('occurred_at < ?');
      params.push(before);
    }
    const result = db.prepare(`
      UPDATE health_events
      SET acknowledged_at = ?
      WHERE ${clauses.join(' AND ')}
    `).run(...params);
    return { ok: true, changed: result.changes || 0 };
  } catch (_) {
    return { ok: false };
  }
}

/**
 * Acknowledge unacknowledged health_events for one EXACT account_id +
 * platform_key pair (migration 013 companion to finishRun's scrape_runs
 * auto-calm in write-models/scrape-runs.js). Deliberately exact platform_key,
 * not base_platform — an account can run two distinct profiles on the same
 * base platform (e.g. 'instagram' and 'instagram_2'), and a success on one
 * must not calm a still-broken sibling's health events.
 *
 * @param {{ accountId: string, platformKey: string, before?: string|null }} opts
 * @returns {{ ok:true, changed:number } | { ok:false } | null}
 */
function acknowledgeHealthEventsForAccountPlatform({ accountId, platformKey, before = null } = {}) {
  try {
    const db = getDbSafe();
    if (!db) return null;
    if (!accountId || !platformKey) return { ok: false };
    const ts = nowIso();
    const clauses = ['account_id = ?', 'platform_key = ?', 'acknowledged_at IS NULL'];
    const params = [ts, accountId, platformKey];
    if (before) {
      clauses.push('occurred_at < ?');
      params.push(before);
    }
    const result = db.prepare(`
      UPDATE health_events
      SET acknowledged_at = ?
      WHERE ${clauses.join(' AND ')}
    `).run(...params);
    return { ok: true, changed: result.changes || 0 };
  } catch (_) {
    return { ok: false };
  }
}

/**
 * Prune health events older than `retentionDays` days.  Mirrors the scrape-runs
 * pruning contract.  Returns { ok:true, removed:number } or { ok:false } / null.
 *
 * @param {{ retentionDays: number }} opts
 * @returns {{ ok:true, removed:number } | { ok:false } | null}
 */
function pruneOldHealthEvents({ retentionDays } = {}) {
  try {
    const db = getDbSafe();
    if (!db) return null;
    if (typeof retentionDays !== 'number' || retentionDays <= 0) return { ok: false };
    const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60 * 1000).toISOString();
    const result = db.prepare(`
      DELETE FROM health_events
      WHERE occurred_at < ?
    `).run(cutoff);
    return { ok: true, removed: result.changes || 0 };
  } catch (_) {
    return { ok: false };
  }
}

/**
 * Load recent health events, newest-first.  Parses detail_json into a plain
 * object.  Intended for tests + diagnostics; the proper renderer read model
 * lives in a separate read-model module.
 *
 * @param {{ limit?:number, includeAcknowledged?:boolean, accountId?:string|null }} opts
 * @returns {Array<object> | null}  null when DB not available
 */
function loadRecentHealthEvents({ limit = 200, includeAcknowledged = true, accountId = null } = {}) {
  try {
    const db = getDbSafe();
    if (!db) return null;
    const clauses = [];
    const params = [];
    if (!includeAcknowledged) {
      clauses.push('acknowledged_at IS NULL');
    }
    if (accountId) {
      clauses.push('account_id = ?');
      params.push(accountId);
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : '';
    const safeLimit = Math.max(1, Math.min(Number(limit) || 200, 10000));
    params.push(safeLimit);
    const rows = db.prepare(`
      SELECT id, occurred_at, source, error_code, account_id, platform_key,
             message, detail_json, acknowledged_at
      FROM health_events
      ${where}
      ORDER BY occurred_at DESC
      LIMIT ?
    `).all(...params);
    return rows.map((r) => {
      let detail = {};
      try { detail = JSON.parse(r.detail_json || '{}'); } catch (_) {}
      return {
        id:              r.id,
        occurredAt:      r.occurred_at,
        source:          r.source,
        errorCode:       r.error_code,
        accountId:       r.account_id,
        platformKey:     r.platform_key,
        message:         r.message,
        detail,
        acknowledgedAt:  r.acknowledged_at,
      };
    });
  } catch (_) {
    return null;
  }
}

module.exports = {
  recordHealthEvent,
  acknowledgeHealthEvents,
  acknowledgeAllHealthEvents,
  acknowledgeHealthEventsForAccountPlatform,
  pruneOldHealthEvents,
  loadRecentHealthEvents,
};
