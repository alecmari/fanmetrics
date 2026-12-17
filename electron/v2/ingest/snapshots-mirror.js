'use strict';

const { mirror } = require('./mirror');
const { upsertDailySnapshot } = require('../write-models/snapshots');
const { toDateKey } = require('../db/helpers/timestamps');
const { getBasePlatform } = require('../db/helpers/platform');

/**
 * Mirror the chosen (preferred) analytics snapshot to daily_snapshots.
 * candidate is the output of choosePreferredEntry — NOT the raw incoming object.
 * Called from analytics-store.saveAnalyticsData inside LOCK_SNAPSHOT, after atomicWriteSync.
 */
function mirrorDailySnapshot(accountId, platform, candidate) {
  // Never mirror data for a tombstoned (removed) account — the entry-level
  // isTombstoned check in saveAnalyticsData may have run BEFORE a concurrent
  // removeAccount wrote the tombstone + purged; this is the under-the-lock
  // backstop that keeps an in-flight scrape from re-inserting an orphan row.
  try {
    const { isTombstoned } = require('../../store/accounts-store');
    if (isTombstoned(accountId)) return;
  } catch (_) { /* accounts-store unavailable in some contexts — fall through */ }
  mirror(() => {
    const scrapedAt = candidate.scraped_at || new Date().toISOString();
    upsertDailySnapshot({
      accountId,
      platformKey: platform,
      basePlatform: getBasePlatform(platform),
      snapshotDate: toDateKey(new Date(scrapedAt)),
      scrapedAt,
      snapshot: candidate,
    });
  }, { op: 'daily-snapshot', context: { accountId, platform } });
}

module.exports = { mirrorDailySnapshot };
