'use strict';

const { mirror } = require('./mirror');
const { mirrorAccountsData, archiveAccount, purgeAccountData } = require('../write-models/accounts');
const { nowIso } = require('../db/helpers/timestamps');

/**
 * Mirror a full accounts data object (post-JSON-write, inside withLock).
 * Called from accounts-store._writeAccountsInternal after atomicWriteSync.
 */
function mirrorAccountsSnapshot(data) {
  mirror(
    () => mirrorAccountsData(data),
    { op: 'accounts-snapshot', context: { accountCount: data.accounts?.length } },
  );
}

/**
 * Soft-archive a single account in SQLite.
 * Called from accounts-store.removeAccount after tombstone write.
 */
function mirrorArchiveAccount(id) {
  mirror(
    () => archiveAccount({ id, archivedAt: nowIso() }),
    { op: 'archive-account', context: { id } },
  );
}

/**
 * Purge ALL SQLite time-series for a removed account (full-account counterpart
 * to the per-platform purge). Called from accounts-store.removeAccount after the
 * soft-archive so daily_snapshots / releases / release_metric_points / posts /
 * stream_imports / personas are not orphaned. Idempotent.
 */
function mirrorPurgeAccountData(id) {
  // 2026-09-25 optimize-16 (w0-11 audit): RETURN the purge result so
  // removeAccount can refuse to drop the artist when the purge failed
  // (mirror() swallows errors and returns null).
  return mirror(
    () => purgeAccountData({ accountId: id }),
    { op: 'purge-account-data', context: { id } },
  );
}

module.exports = { mirrorAccountsSnapshot, mirrorArchiveAccount, mirrorPurgeAccountData };
