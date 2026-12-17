'use strict';

const fs = require('fs');
const path = require('path');
const log = require('electron-log');
const { upsertDailySnapshot } = require('../write-models/snapshots');
const { toDateKey } = require('../db/helpers/timestamps');
const { getBasePlatform } = require('../db/helpers/platform');

/**
 * Import all daily snapshot JSON files for one account.
 * Files: <dataDir>/<accountId>/<platform>-<YYYY-MM-DD>.json
 * @param {object} [options]
 * @param {string|null} [options.sinceDate] FIX-154: inclusive 'YYYY-MM-DD' floor.
 *   When set, files dated BEFORE it are skipped. The gate uses this to re-open a
 *   previously-complete account for newly-arrived dated files without rewriting
 *   every historical row via upsertDailySnapshot's DO UPDATE. Omitted/null keeps
 *   the original behaviour (import every dated file).
 * Returns { count } of snapshots processed.
 */
function importAnalyticsForAccount(accountId, dataDir, options = {}) {
  const sinceDate = (options && options.sinceDate) || null;
  const dir = path.join(dataDir, accountId);
  if (!fs.existsSync(dir)) return { count: 0 };

  const files = fs.readdirSync(dir).filter(f => /^[a-z]+(?:_\d+)?-\d{4}-\d{2}-\d{2}\.json$/.test(f));
  let count = 0;

  for (const file of files) {
    try {
      const match = file.match(/^([a-z]+(?:_\d+)?)-(\d{4}-\d{2}-\d{2})\.json$/);
      if (!match) continue;
      const [, platformKey, dateStr] = match;
      if (sinceDate && dateStr < sinceDate) continue;
      const snapshot = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      if (!snapshot || typeof snapshot !== 'object') continue;
      // When scraped_at is absent, use the filename date directly as snapshotDate to
      // avoid UTC-midnight → local-day shift (e.g. 2025-03-01T00:00Z → 2025-02-28 in US/PT).
      const scrapedAt = snapshot.scraped_at || `${dateStr}T12:00:00.000Z`;
      const snapshotDate = snapshot.scraped_at
        ? (toDateKey(new Date(snapshot.scraped_at)) || dateStr)
        : dateStr;
      upsertDailySnapshot({
        accountId,
        platformKey,
        basePlatform: getBasePlatform(platformKey),
        snapshotDate,
        scrapedAt,
        snapshot,
        // D21 (2026-09-27 optimize-16 held-writes): the boot path only ADDS
        // missing days; a day already in SQLite is never overwritten by the
        // legacy JSON copy.
        insertOnly: true,
      });
      count++;
    } catch (e) {
      log.warn(`[import-analytics] ${accountId}/${file} failed:`, e.message);
    }
  }

  return { count };
}

module.exports = { importAnalyticsForAccount };
