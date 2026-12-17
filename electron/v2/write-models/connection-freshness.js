'use strict';

// connection_freshness write model — migration 034 (Phase 7).
//
// Records one per-connection, per-peer "last capture" heartbeat for the
// Coordination & Freshness Board. A peer ONLY ever writes heartbeats for its
// OWN (SELF) peer_id — author authority is inherent (cross-peer rows arrive via
// the encrypted merge path, not this write model).
//
// NEVER THROWS / DB-SAFE: mirrors health-events.js. Every exported function
// wraps its body in try/catch and returns { ok:false } or null on any error so
// a capture path can heartbeat without masking its own errors. Freshness is
// never allowed to block real work (§1.5).
//
// SYNCED-CLOCK SEAM (§5): callers may inject `nowSyncedIso` for deterministic
// tests, otherwise timestamps come from electron/shared/sync-clock.js. That clock
// learns coarse skew from Supabase Date headers when available and falls back to
// OS time with a process-local monotonic guard when offline.

const { getDbSafe } = require('../db/helpers/db-safe');
const { getBaseService } = require('../db/helpers/base-platform');
const syncClock = require('../../shared/sync-clock');

let _captureListener = null;
function setCaptureListener(fn) {
  _captureListener = typeof fn === 'function' ? fn : null;
}

// Pre-pairing SELF identity (§1.5): if the local mesh identity has not been
// minted/paired yet, heartbeats still need a SELF peer_id so they can ride the
// first delta after pairing. 'local-self' is the single-machine fallback.
const LOCAL_SELF_PEER_ID = 'local-self';

const VALID_TIERS = new Set(['social', 'streaming', 'pitching']);
const VALID_ORIGINS = new Set(['scrape', 'api', 'passive', 'imported']);
const VALID_OUTCOMES = new Set(['ok', 'empty', 'error']);

/**
 * Resolve the SELF peer_id to attribute a heartbeat to.
 *   1. explicit `peerId` arg, if given;
 *   2. else sync_local_identity.peer_id (the singleton where id='self');
 *   3. else the literal 'local-self' (pre-pairing single-machine identity).
 * This write model NEVER writes another peer's id.
 *
 * @param {object} db
 * @param {string|null} peerId
 * @returns {string}
 */
function _resolveSelfPeerId(db, peerId) {
  if (peerId != null && String(peerId).trim() !== '') return String(peerId);
  try {
    const row = db.prepare(
      "SELECT peer_id FROM sync_local_identity WHERE id = 'self'"
    ).get();
    if (row && row.peer_id) return String(row.peer_id);
  } catch (_) {
    // sync_local_identity may not exist on a pre-032 DB — fall through.
  }
  return LOCAL_SELF_PEER_ID;
}

/**
 * Record a per-connection capture heartbeat for the SELF peer.
 *
 * @param {object} opts
 * @param {string}  opts.accountId       — cross-machine artist id (no FK)
 * @param {string}  opts.platformKey     — connection platform_key
 * @param {string}  [opts.basePlatform]  — folded base service; derived from platformKey if absent
 * @param {string}  [opts.personaId]     — display HINT only (no FK)
 * @param {string}  opts.sourceTier      — 'social' | 'streaming' | 'pitching'
 * @param {string}  opts.sourceOrigin    — 'scrape' | 'api' | 'passive' | 'imported'
 * @param {string}  [opts.captureOutcome]— 'ok' | 'empty' | 'error' (default 'ok')
 * @param {number}  [opts.rowCount]      — rows captured (default 0)
 * @param {string}  [opts.runId]         — scrape_runs.id / capture runId
 * @param {string}  [opts.peerId]        — explicit SELF peer id override
 * @param {string}  [opts.nowSyncedIso]  — injected synced-clock ISO; OS clock fallback
 *
 * @returns {{ ok:true, freshness:object } | { ok:false } | null}
 *   null         — DB not available (bootstrap not run); caller treats as no-op
 *   { ok:false } — DB available but write failed; caller error is unmasked
 *   { ok:true, freshness } — the row that was written (peer_id resolved)
 */
function recordConnectionCapture({
  accountId,
  platformKey,
  basePlatform = null,
  personaId = null,
  sourceTier,
  sourceOrigin,
  captureOutcome = 'ok',
  rowCount = 0,
  runId = null,
  peerId = null,
  nowSyncedIso = null,
} = {}) {
  try {
    const db = getDbSafe();
    if (!db) return null;

    if (!accountId || !platformKey) return { ok: false };
    if (!VALID_TIERS.has(sourceTier)) return { ok: false };
    if (!VALID_ORIGINS.has(sourceOrigin)) return { ok: false };

    const outcome = VALID_OUTCOMES.has(captureOutcome) ? captureOutcome : 'ok';
    const base = basePlatform || getBaseService(platformKey);
    // SYNCED-CLOCK SEAM (§5): injected ISO wins; sync-clock handles online skew
    // and the offline OS-clock fallback.
    const nowIso = nowSyncedIso || syncClock.nowIso();
    const rows = Number.isFinite(Number(rowCount)) ? Number(rowCount) : 0;
    const selfPeerId = _resolveSelfPeerId(db, peerId);

    // Upsert: newest-wins for THIS (account, platform, SELF peer). A re-run with
    // the same captured instant is a harmless overwrite of identical data.
    // ERROR GUARD: a failed capture must not clobber the last GOOD capture —
    // an error write records the attempt (capture_outcome, last_run_id,
    // updated_synced_at) but preserves the capture columns, or the board
    // reports "never" for a connection that captured fine days earlier.
    db.prepare(`
      INSERT INTO connection_freshness (
        account_id, platform_key, peer_id, persona_id, base_platform,
        last_captured_synced_at, source_tier, source_origin, capture_outcome,
        row_count, last_run_id, updated_synced_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(account_id, platform_key, peer_id) DO UPDATE SET
        persona_id              = excluded.persona_id,
        base_platform           = excluded.base_platform,
        last_captured_synced_at = CASE WHEN excluded.capture_outcome = 'error'
          THEN connection_freshness.last_captured_synced_at
          ELSE excluded.last_captured_synced_at END,
        source_tier             = excluded.source_tier,
        source_origin           = CASE WHEN excluded.capture_outcome = 'error'
          THEN connection_freshness.source_origin
          ELSE excluded.source_origin END,
        capture_outcome         = excluded.capture_outcome,
        row_count               = CASE WHEN excluded.capture_outcome = 'error'
          THEN connection_freshness.row_count
          ELSE excluded.row_count END,
        last_run_id             = excluded.last_run_id,
        updated_synced_at       = excluded.updated_synced_at
    `).run(
      accountId,
      platformKey,
      selfPeerId,
      personaId != null ? String(personaId) : null,
      base,
      nowIso,
      sourceTier,
      sourceOrigin,
      outcome,
      rows,
      runId != null ? String(runId) : null,
      nowIso
    );

    const result = {
      ok: true,
      freshness: {
        accountId,
        platformKey,
        peerId: selfPeerId,
        personaId: personaId != null ? String(personaId) : null,
        basePlatform: base,
        lastCapturedSyncedAt: nowIso,
        sourceTier,
        sourceOrigin,
        captureOutcome: outcome,
        rowCount: rows,
        lastRunId: runId != null ? String(runId) : null,
        updatedSyncedAt: nowIso,
      },
    };

    try { if (_captureListener) _captureListener(); } catch (_) { /* listener failure must not block capture */ }

    return result;
  } catch (_) {
    return { ok: false };
  }
}

module.exports = { recordConnectionCapture, setCaptureListener, LOCAL_SELF_PEER_ID };
