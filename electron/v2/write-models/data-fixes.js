'use strict';

// electron/v2/write-models/data-fixes.js
//
// Health screen "Fix bad data" backend — guarded destructive mutations.
//
// SCRAPE-GATE NOTE:
//   These functions do NOT call withAccountQuiesced() / withWorkspaceQuiesced().
//   Quiescing is the IPC handler layer's responsibility (task B3). The IPC
//   handler must call withAccountQuiesced(accountId, ...) before invoking these
//   functions. Doing it here would couple the write model to the gate singleton,
//   which lives in the main process and is not available in tests. Document
//   this so B3 knows to wire the gate at the handler boundary.
//
// THE LAW for every mutation (enforced in all three exports):
//   (a) getDbSafe guard — return { ok:false, code:'no-db' } (or null per house
//       convention) when the DB is not up yet.
//   (b) Domain guards — account must exist; every target row must exist AND
//       belong to the stated account. Return { ok:false, code:'not-found' } or
//       { ok:false, code:'wrong-account' } otherwise. Guards run BEFORE backup
//       so a mis-typed ID wastes no disk I/O.
//   (c) Backup FIRST — await backupDatabase('data-fix'). If backup fails
//       return { ok:false, code:'backup-failed' } immediately; never proceed
//       with a mutation whose pre-state cannot be recovered.
//   (d) SQL mutation inside withTransaction — all-or-nothing; a partial batch
//       leaves the database unchanged.
//   (e) Return { ok:true, ...counts } on success.
//
// Schema cascade notes (verified from the .sql migration files):
//
//   releases (005_personas_releases_imports.sql):
//     - release_metric_points  → ON DELETE CASCADE  (auto-deleted with release)
//     - release_tracks         → ON DELETE CASCADE  (auto-deleted with release)
//     - release-group links    → release_tracks rows whose payload_json contains
//                                member_release_id. These are track rows owned by
//                                a GROUP release, not the member. They are NOT
//                                cascade-deleted when the member is deleted. We
//                                must delete them explicitly in the transaction.
//     - pitch_submissions.release_id → ON DELETE SET NULL (FK set to NULL; rows
//                                      survive with release_id=NULL — correct.)
//
//   pitch_submissions (007_audience_pitches.sql):
//     - No dependent child tables. DELETE directly.

const { getDbSafe } = require('../db/helpers/db-safe');
const { withTransaction } = require('../db/index');
const { backupDatabase } = require('../db/backup');
const { tombstoneRelease } = require('./releases');
const { nowIso } = require('../db/helpers/timestamps');
const { insertCorrectionRow } = require('./corrections');
const { journalPitchRows, newUndoToken } = require('./data-tools');

function _tableReadyNamed(db, name) {
  try {
    return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = ?").get(name));
  } catch (_) { return false; }
}

function _correctionsReady(db) {
  try {
    return Boolean(db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'corrections'").get());
  } catch (_) { return false; }
}

// ── Internal helpers ──────────────────────────────────────────────────────────

// Return the accounts row by id, or null when absent.
function _getAccount(db, accountId) {
  return db.prepare('SELECT id FROM accounts WHERE id = ?').get(accountId) || null;
}

// ── Exports ───────────────────────────────────────────────────────────────────

/**
 * Delete release rows plus all dependent data for the given account.
 *
 * Cascade behaviour (documented here so B3/reviewers can verify against SQL):
 *   - release_metric_points → ON DELETE CASCADE on releases(id): auto-deleted.
 *   - release_tracks        → ON DELETE CASCADE on releases(id): auto-deleted.
 *   - release-group membership tracks: release_tracks rows owned by a GROUP
 *     release (a different releases row) that reference a deleted member via
 *     payload_json.member_release_id. These are NOT cascade-deleted when the
 *     member release is deleted — they are orphaned stubs. We delete them
 *     explicitly in the transaction before deleting the release itself so the
 *     group's track list stays clean.
 *   - pitch_submissions.release_id → ON DELETE SET NULL: FK nulled out,
 *     pitch history preserved. No explicit action needed.
 *
 * RESURRECTION GUARD (migration 014): a release's identity in `releases` is
 * (account_id, canonical_key) where canonical_key is title-based for catalog
 * rows lacking a UPC/ISRC. Deleting such a row leaves nothing to stop the next
 * extension/collector sync of the same dashboard from upserting the identical
 * title straight back in. So, inside the same transaction, we write a tombstone
 * (deleted_releases) for every removed release — keyed by its normalized title
 * and the canonical platform key(s) it carried data on (derived from its
 * release_metric_points; '*' when it had none). The ingest path
 * (electron/sync-import) consults isReleaseTombstoned() before re-creating a
 * release, so the deletion sticks.
 *
 * @param {{ accountId: string, releaseIds: string[] }} opts
 * @returns {Promise<{ ok:true, removedReleases:number, removedPoints:number, tombstoned:number }
 *                 | { ok:false, code:string }>}
 */
async function deleteReleases({ accountId, releaseIds } = {}) {
  // (a) DB guard
  const db = getDbSafe();
  if (!db) return { ok: false, code: 'no-db' };

  // Basic arg validation
  if (!accountId || !Array.isArray(releaseIds) || releaseIds.length === 0) {
    return { ok: false, code: 'not-found' };
  }
  const ids = releaseIds.filter((id) => typeof id === 'string' && id);
  if (ids.length === 0) return { ok: false, code: 'not-found' };

  // (b) Domain guards
  const acct = _getAccount(db, accountId);
  if (!acct) return { ok: false, code: 'not-found' };

  // Verify every target row exists and belongs to this account. Select title +
  // canonical_key too: deleteReleases tombstones each removed release by its
  // normalized title (built from `title`) so a re-sync cannot resurrect it.
  const placeholders = ids.map(() => '?').join(', ');
  const owned = db.prepare(
    `SELECT id, title, canonical_key FROM releases WHERE id IN (${placeholders}) AND account_id = ?`
  ).all(...ids, accountId);

  if (owned.length !== ids.length) {
    // Some ids missing or belong to another account — determine which error.
    const all = db.prepare(
      `SELECT id, account_id FROM releases WHERE id IN (${placeholders})`
    ).all(...ids);
    const allMap = new Map(all.map((r) => [r.id, r.account_id]));
    for (const id of ids) {
      if (!allMap.has(id)) return { ok: false, code: 'not-found' };
      if (allMap.get(id) !== accountId) return { ok: false, code: 'wrong-account' };
    }
    // Fallback (should not reach here given the checks above)
    return { ok: false, code: 'not-found' };
  }

  // (c) Backup first
  const bk = await backupDatabase('data-fix');
  if (!bk.ok) return { ok: false, code: 'backup-failed' };

  // (d) Mutation inside withTransaction
  let removedPoints = 0;
  let removedReleases = 0;
  let tombstoned = 0;
  const deletedAt = nowIso();

  withTransaction((txDb) => {
    // Count metric points before cascade-delete (so we can report them).
    const pointCount = txDb.prepare(
      `SELECT COUNT(*) AS n FROM release_metric_points
       WHERE release_id IN (${placeholders})`
    ).get(...ids);
    removedPoints = (pointCount && pointCount.n) || 0;

    // Tombstone each release BEFORE cascade-delete wipes its metric points: read
    // the distinct platform keys the release carried data on so the tombstone is
    // scoped to exactly those platforms (and the next sync of a DIFFERENT
    // platform that legitimately has the same title is unaffected). A release
    // with no metric points is tombstoned with '*' (all platforms). tombstoneRelease
    // runs through getDbSafe(), which returns this same in-transaction connection,
    // so the inserts are part of the all-or-nothing batch.
    for (const rel of owned) {
      const platRows = txDb.prepare(
        `SELECT DISTINCT platform_key FROM release_metric_points WHERE release_id = ?`
      ).all(rel.id);
      const platforms = platRows.map((p) => p.platform_key).filter(Boolean);
      const targets = platforms.length ? platforms : ['*'];
      for (const pk of targets) {
        const res = tombstoneRelease({
          accountId,
          title: rel.title,
          platformKey: pk,
          canonicalKey: rel.canonical_key,
          deletedAt,
          payload: { reason: 'data-fix:deleteReleases', releaseId: rel.id },
        });
        if (res && res.inserted) tombstoned++;
      }
    }

    // Explicitly delete orphaned group-membership track stubs. These are rows
    // in release_tracks owned by a GROUP release (different account release)
    // that reference the deleted members via payload_json.member_release_id.
    // We use a JSON extract match. SQLite's json_extract is available.
    for (const id of ids) {
      txDb.prepare(
        `DELETE FROM release_tracks
         WHERE json_extract(payload_json, '$.member_release_id') = ?`
      ).run(id);
    }

    // Delete the releases. Cascade handles metric_points and release_tracks
    // rows owned BY this release (not the group-membership stubs above).
    const result = txDb.prepare(
      `DELETE FROM releases
       WHERE id IN (${placeholders}) AND account_id = ?`
    ).run(...ids, accountId);
    removedReleases = result.changes || 0;
  });

  return { ok: true, removedReleases, removedPoints, tombstoned };
}

/**
 * Delete pitch submission rows for the given account.
 *
 * pitch_submissions has no dependent child tables, so a direct DELETE suffices.
 * The UNIQUE key for pitch_submissions uses an INTEGER PRIMARY KEY (rowid), so
 * pitch IDs here are the integer row ids.
 *
 * @param {{ accountId: string, pitchIds: number[] }} opts
 * @returns {Promise<{ ok:true, removed:number }
 *                 | { ok:false, code:string }>}
 */
async function deletePitchRows({ accountId, pitchIds } = {}) {
  // (a) DB guard
  const db = getDbSafe();
  if (!db) return { ok: false, code: 'no-db' };

  if (!accountId || !Array.isArray(pitchIds) || pitchIds.length === 0) {
    return { ok: false, code: 'not-found' };
  }
  // pitch_submissions uses INTEGER PRIMARY KEY — accept numbers or numeric strings.
  const ids = pitchIds
    .map((id) => (typeof id === 'string' ? parseInt(id, 10) : id))
    .filter((id) => typeof id === 'number' && Number.isFinite(id));
  if (ids.length === 0) return { ok: false, code: 'not-found' };

  // (b) Domain guards
  const acct = _getAccount(db, accountId);
  if (!acct) return { ok: false, code: 'not-found' };

  const placeholders = ids.map(() => '?').join(', ');
  const owned = db.prepare(
    `SELECT id FROM pitch_submissions WHERE id IN (${placeholders}) AND account_id = ?`
  ).all(...ids, accountId);

  if (owned.length !== ids.length) {
    const all = db.prepare(
      `SELECT id, account_id FROM pitch_submissions WHERE id IN (${placeholders})`
    ).all(...ids);
    const allMap = new Map(all.map((r) => [r.id, r.account_id]));
    for (const id of ids) {
      if (!allMap.has(id)) return { ok: false, code: 'not-found' };
      if (allMap.get(id) !== accountId) return { ok: false, code: 'wrong-account' };
    }
    return { ok: false, code: 'not-found' };
  }

  // (c) Backup first
  const bk = await backupDatabase('data-fix');
  if (!bk.ok) return { ok: false, code: 'backup-failed' };

  // (d) Mutation inside withTransaction. 1.6 B5: every deleted row is first
  // journalled in data_change_log (full row as JSON) in the SAME transaction,
  // so data-tools.restoreDeletedPitchRows({ undoToken }) can put it back.
  let removed = 0;
  let undoToken = null;
  withTransaction((txDb) => {
    if (_tableReadyNamed(txDb, 'data_change_log')) {
      const rows = txDb.prepare(
        `SELECT * FROM pitch_submissions WHERE id IN (${placeholders}) AND account_id = ?`
      ).all(...ids, accountId);
      undoToken = newUndoToken();
      journalPitchRows(txDb, { token: undoToken, rows, at: nowIso() });
    }
    const result = txDb.prepare(
      `DELETE FROM pitch_submissions
       WHERE id IN (${placeholders}) AND account_id = ?`
    ).run(...ids, accountId);
    removed = result.changes || 0;
  });

  return { ok: true, removed, undoToken };
}

/**
 * Move pitch submission rows from one account to another.
 *
 * Both accounts must exist. Every pitch id must belong to fromAccountId.
 *
 * @param {{ fromAccountId: string, toAccountId: string, pitchIds: number[] }} opts
 * @returns {Promise<{ ok:true, moved:number }
 *                 | { ok:false, code:string }>}
 */
async function reassignPitchRows({ fromAccountId, toAccountId, pitchIds } = {}) {
  // (a) DB guard
  const db = getDbSafe();
  if (!db) return { ok: false, code: 'no-db' };

  if (!fromAccountId || !toAccountId || !Array.isArray(pitchIds) || pitchIds.length === 0) {
    return { ok: false, code: 'not-found' };
  }
  const ids = pitchIds
    .map((id) => (typeof id === 'string' ? parseInt(id, 10) : id))
    .filter((id) => typeof id === 'number' && Number.isFinite(id));
  if (ids.length === 0) return { ok: false, code: 'not-found' };

  // (b) Domain guards — both accounts must exist
  const fromAcct = _getAccount(db, fromAccountId);
  if (!fromAcct) return { ok: false, code: 'not-found' };

  const toAcct = _getAccount(db, toAccountId);
  if (!toAcct) return { ok: false, code: 'not-found' };

  const placeholders = ids.map(() => '?').join(', ');

  // Rows must exist and belong to fromAccountId
  const owned = db.prepare(
    `SELECT id FROM pitch_submissions WHERE id IN (${placeholders}) AND account_id = ?`
  ).all(...ids, fromAccountId);

  if (owned.length !== ids.length) {
    const all = db.prepare(
      `SELECT id, account_id FROM pitch_submissions WHERE id IN (${placeholders})`
    ).all(...ids);
    const allMap = new Map(all.map((r) => [r.id, r.account_id]));
    for (const id of ids) {
      if (!allMap.has(id)) return { ok: false, code: 'not-found' };
      if (allMap.get(id) !== fromAccountId) return { ok: false, code: 'wrong-account' };
    }
    return { ok: false, code: 'not-found' };
  }

  // (c) Backup first
  const bk = await backupDatabase('data-fix');
  if (!bk.ok) return { ok: false, code: 'backup-failed' };

  // (d) Mutation inside withTransaction
  let moved = 0;
  withTransaction((txDb) => {
    // 2026-09-27 optimize-16 W2 integration (u25 E): record the original
    // owner on the row itself (payload_json.movedFrom) so it is durable and
    // shared, not per-Mac. Moving a pitch back to its recorded origin (Undo)
    // clears the record. A payload that is not valid JSON is left untouched
    // (the move still happens; the origin just is not recorded).
    const at = nowIso(); // pinned while bundle-run runs the tool twice (§5.3b)
    const result = txDb.prepare(
      `UPDATE pitch_submissions
       SET account_id = ?,
           payload_json = CASE
             WHEN payload_json IS NOT NULL AND payload_json <> '' AND NOT json_valid(payload_json)
               THEN payload_json
             WHEN json_extract(COALESCE(NULLIF(payload_json, ''), '{}'), '$.movedFrom.accountId') = ?
               THEN json_remove(COALESCE(NULLIF(payload_json, ''), '{}'), '$.movedFrom')
             ELSE json_set(COALESCE(NULLIF(payload_json, ''), '{}'), '$.movedFrom', json_object('accountId', ?, 'at', ?))
           END
       WHERE id IN (${placeholders}) AND account_id = ?`
    ).run(toAccountId, toAccountId, fromAccountId, at, ...ids, fromAccountId);
    moved = result.changes || 0;
    // D18 (2026-09-27, migration 063): the move is recorded in the corrections
    // ledger in the SAME transaction. A move back (Undo) records its own row.
    if (moved > 0 && _correctionsReady(txDb)) {
      // Migration 091: the correction travels, and integer pitch ids are this
      // Mac's own, so the moved pitches are also named by their global uid.
      let uids = [];
      try {
        uids = txDb.prepare(`SELECT pitch_uid FROM pitch_submissions WHERE id IN (${placeholders}) AND account_id = ? ORDER BY id`)
          .all(...ids, toAccountId).map((r) => r.pitch_uid).filter((u) => typeof u === 'string' && u);
      } catch (_) { uids = []; } // pre-091 DB: no uid column
      insertCorrectionRow(txDb, {
        kind: 'reassign', accountId: toAccountId, fromAccountId,
        metric: 'pitch_submissions', createdAt: at,
        payload: { records: uids.length ? { pitch_submissions: ids, pitch_uids: uids } : { pitch_submissions: ids } },
      });
    }
  });

  return { ok: true, moved };
}

module.exports = { deleteReleases, deletePitchRows, reassignPitchRows };
