'use strict';

// Notifications read model (migration 015: pitch_status_events).
//
// Returns pitch status events (accepted/rejected transitions) for display in
// the bell notification panel. Artist-scoped (account_id), newest-first.
//
// House conventions (mirrored from playlisting-read-model):
//  - `tryDb()` swallows a missing/un-bootstrapped DB and returns null.
//  - Every early-exit returns a FRESH spread of a frozen EMPTY (never the
//    frozen object itself) so callers cannot mutate shared state.
//  - Synchronous, parameterized SQL only. No async, no string-built SQL.
//
// Source table (migration 015): pitch_status_events
// Write-model: electron/v2/write-models/pitches.js (recordPitchStatusEvent)

const { tryDb } = require('../db/helpers/db-safe');
const { dedupePitchEvents } = require('./_pitch-dedupe');

// Frozen EMPTY VM. Every early-exit path returns a fresh spread of this.
const EMPTY_NOTIFICATIONS = Object.freeze({
  events: Object.freeze([]),
  unseenCount: 0,
});


/**
 * loadNotifications(accountId, opts?)
 *   → { events: NotificationEvent[], unseenCount: number }
 *
 * NotificationEvent shape (camelCase):
 *   { id, accountId, platformKey, trackTitle, playlistName, curatorName,
 *     oldStatus, newStatus, occurredAt, seen, payload }
 *
 * Events ordered: unseen first, then by occurredAt DESC within each seen/unseen bucket.
 * Default limit: 50 events.
 *
 * Returns EMPTY spread when DB is unavailable or accountId is missing/invalid.
 *
 * @param {string} accountId
 * @param {{ limit?: number }} [opts]
 */
function loadNotifications(accountId, opts) {
  if (!accountId) return { ...EMPTY_NOTIFICATIONS, events: [] };
  const db = tryDb();
  if (!db) return { ...EMPTY_NOTIFICATIONS, events: [] };

  // Guard: account must exist and not be archived.
  const acc = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL LIMIT 1'
  ).get(accountId);
  if (!acc) return { ...EMPTY_NOTIFICATIONS, events: [] };

  const limit = Math.min(Math.max(1, Number((opts && opts.limit) || 50)), 200);

  // D5 (2026-09-25 optimize-16 w2pre): Daily Playlists re-capture twins
  // double the status events too (one per twin row). Fold them to one per
  // decision BEFORE the limit and the unseen count; each event carries twinIds
  // so mark-seen / acknowledge can apply to every stored copy.
  const allRows = db.prepare(`
    SELECT id, account_id, platform_key, track_title, playlist_name, curator_name,
           old_status, new_status, occurred_at, seen, payload_json
      FROM pitch_status_events
     WHERE account_id = ?
     ORDER BY seen ASC, occurred_at DESC
  `).all(accountId);
  const folded = dedupePitchEvents(allRows).events;
  // Fold can merge an unseen twin into a seen one (a decision seen through
  // any twin is seen), so re-apply the unseen-first order before the limit.
  const ordered = folded
    .map((e, i) => ({ e, i }))
    .sort((a, b) => (Number(a.e.seen) - Number(b.e.seen)) || (a.i - b.i))
    .map((x) => x.e);
  const rows = ordered.slice(0, limit);

  const unseenCount = folded.filter((e) => Number(e.seen) !== 1).length;

  const events = rows.map((row) => {
    let payload = {};
    try { payload = JSON.parse(row.payload_json || '{}'); } catch (_) {}
    return {
      id: row.id,
      accountId: row.account_id,
      platformKey: row.platform_key,
      trackTitle: row.track_title,
      playlistName: row.playlist_name,
      curatorName: row.curator_name,
      oldStatus: row.old_status,
      newStatus: row.new_status,
      occurredAt: row.occurred_at,
      seen: row.seen === 1,
      twinIds: row.twinIds,
      payload,
    };
  });

  return { events, unseenCount };
}

/**
 * markNotificationsSeen(accountId)
 *   → { ok: true, changed: number } | { ok: false, error: string }
 *
 * Marks all unseen pitch_status_events for the account as seen.
 * Idempotent — calling twice has no effect after the first.
 *
 * @param {string} accountId
 */
function markNotificationsSeen(accountId) {
  if (!accountId) return { ok: false, error: 'accountId required' };
  const db = tryDb();
  if (!db) return { ok: false, error: 'Database not available' };

  try {
    const result = db.prepare(
      'UPDATE pitch_status_events SET seen = 1 WHERE account_id = ? AND seen = 0'
    ).run(accountId);
    return { ok: true, changed: result.changes };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

/**
 * loadUnacknowledgedEvents(accountId)
 *   → { events: NotificationEvent[], total: number }
 *
 * Returns pitch_status_events that have NOT yet been acknowledged (migration 017:
 * acknowledged_at IS NULL). These drive the dismissible callout strip on the
 * Playlisting screen. Ordered newest-first.
 *
 * Falls back to EMPTY spread when DB is unavailable or accountId is missing.
 *
 * NotificationEvent shape: same as loadNotifications (camelCase). Adds:
 *   acknowledgedAt: string | null
 *
 * @param {string} accountId
 */
function loadUnacknowledgedEvents(accountId) {
  if (!accountId) return { events: [], total: 0 };
  const db = tryDb();
  if (!db) return { events: [], total: 0 };

  // Guard: account must exist and not be archived.
  const acc = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL LIMIT 1'
  ).get(accountId);
  if (!acc) return { events: [], total: 0 };

  // Check that the acknowledged_at column exists (migration 017 may not have run
  // on older DBs in tests). Fall back to unguarded query when the column is absent.
  let hasAckCol = false;
  try {
    db.prepare('SELECT acknowledged_at FROM pitch_status_events LIMIT 0').all();
    hasAckCol = true;
  } catch (_) {}

  let rows;
  if (hasAckCol) {
    rows = db.prepare(`
      SELECT id, account_id, platform_key, track_title, playlist_name, curator_name,
             old_status, new_status, occurred_at, seen, payload_json, acknowledged_at
        FROM pitch_status_events
       WHERE account_id = ?
       ORDER BY occurred_at DESC
    `).all(accountId);
  } else {
    // Pre-migration 017 DB (tests / older installs): return ALL unseen events.
    rows = db.prepare(`
      SELECT id, account_id, platform_key, track_title, playlist_name, curator_name,
             old_status, new_status, occurred_at, seen, payload_json
        FROM pitch_status_events
       WHERE account_id = ?
       ORDER BY occurred_at DESC
    `).all(accountId);
  }
  // D5: one callout per decision, not per re-capture twin (twinIds kept so
  // acknowledgePitchEvents can be passed every stored id).
  // Read every event, fold, THEN drop acknowledged decisions: a decision
  // acknowledged through one twin must not come back through the other.
  rows = dedupePitchEvents(rows).events;
  if (hasAckCol) rows = rows.filter((r) => !r.acknowledged_at);

  const events = rows.map((row) => {
    let payload = {};
    try { payload = JSON.parse(row.payload_json || '{}'); } catch (_) {}
    return {
      id: row.id,
      accountId: row.account_id,
      platformKey: row.platform_key,
      trackTitle: row.track_title,
      playlistName: row.playlist_name,
      curatorName: row.curator_name,
      oldStatus: row.old_status,
      newStatus: row.new_status,
      occurredAt: row.occurred_at,
      seen: row.seen === 1,
      acknowledgedAt: row.acknowledged_at || null,
      twinIds: row.twinIds,
      payload,
    };
  });

  return { events, total: events.length };
}

module.exports = {
  loadNotifications,
  markNotificationsSeen,
  loadUnacknowledgedEvents,
  EMPTY_NOTIFICATIONS,
};
