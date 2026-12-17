// Analytics snapshots + rolling history. One daily snapshot per platform
// per day; a platform-scoped history file caps to MAX_HISTORY_ENTRIES.
// Writes that land on an already-written date merge in-place, refusing
// partial overwrites of fuller existing entries.

const fs = require('fs');
const path = require('path');
const { atomicWriteSync } = require('../atomic-write');
const log = require('electron-log');
const { withLock, LOCK_HISTORY, LOCK_SNAPSHOT } = require('../shared/locks');
const { getBasePlatform } = require('../../src/shared/platforms');
const { dataDir, ensureDir, _localDateKey } = require('./shared/paths');
const { _backupCorrupt } = require('./shared/migration');
const { mirrorDailySnapshot } = require('../v2/ingest/snapshots-mirror');
const { isTombstoned } = require('./accounts-store');
const { mergePostsIntoIndex } = require('./post-index-store');
const { recentPostCount, choosePreferredEntry } = require('./shared/analytics-entry');

const MAX_HISTORY_ENTRIES = 365;

// W2: saveAnalyticsData accepts an optional `opts` argument. Currently one option
// is honored: `preferExact` (boolean, default true) which is forwarded into
// choosePreferredEntry. When false the tier comparison is skipped so a fresher
// rounded scrape may win over an older exact entry (see analytics-entry.js).
async function saveAnalyticsData(accountId, platform, result, opts = {}) {
  if (isTombstoned(accountId)) {
    log.warn(`[store] skipping write for tombstoned account ${accountId}`);
    return null;
  }

  const preferExact = opts.preferExact !== false; // default: true (existing behavior)
  const chooseOpts = { preferExact };

  const dir = path.join(dataDir, accountId);
  ensureDir(dir);
  const now = new Date();
  const date = _localDateKey(now);
  const scrapedAt = now.toISOString();
  const filePath = path.join(dir, `${platform}-${date}.json`);
  const entryWithTimestamp = { ...result, scraped_at: scrapedAt };

  const snapshotToPersist = await withLock(LOCK_SNAPSHOT(accountId, platform, date), async () => {
    let candidate = entryWithTimestamp;
    try {
      if (fs.existsSync(filePath)) {
        const existingSnapshot = JSON.parse(fs.readFileSync(filePath, 'utf8'));
        const preferredSnapshot = choosePreferredEntry(existingSnapshot, entryWithTimestamp, chooseOpts);
        if (preferredSnapshot === existingSnapshot) {
          log.warn(
            `[store] snapshot merge: refusing partial overwrite for ${accountId}/${platform} ` +
            `existing=${recentPostCount(existingSnapshot)}@${existingSnapshot.scraped_at || ''} ` +
            `incoming=${recentPostCount(entryWithTimestamp)}@${scrapedAt}`
          );
        }
        candidate = preferredSnapshot;
      }
    } catch (e) {
      log.error(`Failed to read existing snapshot for ${platform}, overwriting with incoming data:`, e.message);
    }
    atomicWriteSync(filePath, JSON.stringify(candidate, null, 2));
    mirrorDailySnapshot(accountId, platform, candidate);
    return candidate;
  });

  // Also append to history file, deduplicating by date, under a per-platform lock
  const basePlatform = getBasePlatform(platform);
  const historyPath = path.join(dir, `${platform}-history.json`);

  await withLock(LOCK_HISTORY(accountId, basePlatform), async () => {
    let history = [];
    try {
      if (fs.existsSync(historyPath)) {
        history = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
        if (!Array.isArray(history)) history = [];
      }
    } catch (e) {
      log.error(`[store] Corrupt history file for ${platform}, backing up and resetting:`, e.message);
      _backupCorrupt(historyPath);
      history = [];
    }

    // Replace any existing entry from today (keep latest per day), but
    // refuse to overwrite a fuller scrape with a partial one. Tie-breaker
    // when post counts match: the later scraped_at wins.
    const existingIdx = history.findIndex(h => {
      if (!h.scraped_at) return false;
      const d = new Date(h.scraped_at);
      if (isNaN(d.getTime())) return false;
      return _localDateKey(d) === date;
    });

    if (existingIdx !== -1) {
      const existing = history[existingIdx];
      const preferredEntry = choosePreferredEntry(existing, entryWithTimestamp, chooseOpts);
      if (preferredEntry === existing) {
        log.warn(
          `[store] history merge: refusing partial overwrite for ${accountId}/${platform} ` +
          `existing=${recentPostCount(existing)}@${existing.scraped_at || ''} ` +
          `incoming=${recentPostCount(entryWithTimestamp)}@${scrapedAt}`
        );
      } else {
        history[existingIdx] = entryWithTimestamp;
      }
    } else {
      history.push(entryWithTimestamp);
    }

    // Cap history to prevent unbounded growth
    if (history.length > MAX_HISTORY_ENTRIES) {
      history = history.slice(history.length - MAX_HISTORY_ENTRIES);
    }

    atomicWriteSync(historyPath, JSON.stringify(history, null, 2));
  });

  // Auto-index posts for the calendar / full-archive features.
  // Pass scrapedAt as contextScrapedAt so SQLite metric-point timestamps are stable across reruns.
  if (Array.isArray(snapshotToPersist.recent_posts) && snapshotToPersist.recent_posts.length > 0) {
    await mergePostsIntoIndex(accountId, platform, snapshotToPersist.recent_posts, { contextScrapedAt: snapshotToPersist.scraped_at });
  }

  // P1a: the caller also gets the entry that was ACTUALLY persisted — which may
  // be the pre-existing entry when choosePreferredEntry refused the incoming
  // partial overwrite. The scrape→observations projection must mint from what
  // is on disk, never from what was offered. Additive: `filePath` is unchanged
  // and still the first field. Callers that stub this function and return
  // nothing are tolerated by the projection (it no-ops on a missing entry).
  return { filePath, entry: snapshotToPersist };
}

function loadLatestData(accountId) {
  const dir = path.join(dataDir, accountId);
  if (!fs.existsSync(dir)) return {};

  const results = {};
  // Derive platform list from files present in directory
  const allFiles = fs.readdirSync(dir);
  const platformSet = new Set();
  for (const f of allFiles) {
    const match = f.match(/^([a-z]+(?:_\d+)?)-\d{4}-\d{2}-\d{2}\.json$/);
    if (match) platformSet.add(match[1]);
  }

  for (const platform of platformSet) {
    // Find the most recent file for this platform
    const files = allFiles
      .filter(f => f.startsWith(platform + '-') && !f.includes('history') && f.endsWith('.json'))
      .sort()
      .reverse();

    // Try newest first; fall back to older files on parse failure
    for (const file of files) {
      try {
        results[platform] = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
        break; // Success — stop trying older files
      } catch (e) {
        log.error(`Failed to load ${file} for ${accountId}, trying older file:`, e.message);
      }
    }
  }
  return results;
}

function loadHistory(accountId, platform) {
  const historyPath = path.join(dataDir, accountId, `${platform}-history.json`);
  let history = [];
  try {
    if (fs.existsSync(historyPath)) {
      const data = JSON.parse(fs.readFileSync(historyPath, 'utf8'));
      if (!Array.isArray(data)) return [];
      // Filter out entries with missing scraped_at to prevent downstream Date errors
      history = data.filter(entry => entry.scraped_at != null);
    }
  } catch (e) {
    log.error(`Failed to load history for ${platform}:`, e.message);
    return [];
  }

  // Reconcile any per-date snapshot file whose date is not already represented
  // in the history array. This recovers from a crash that wrote the snapshot file
  // (first half of saveAnalyticsData) but was killed before writing the history
  // file (second half). In-memory only — no writes on the read path.
  try {
    const accountDir = path.join(dataDir, accountId);
    const files = fs.readdirSync(accountDir);
    // Match exactly <platform>-YYYY-MM-DD.json; history files (e.g. instagram-history.json)
    // must NOT match (they contain "history" not a date).
    const snapshotRe = new RegExp(`^${platform.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-(\\d{4}-\\d{2}-\\d{2})\\.json$`);

    // Build the set of dates already covered by history entries.
    const coveredDates = new Set();
    for (const entry of history) {
      try {
        const d = new Date(entry.scraped_at);
        if (!isNaN(d.getTime())) coveredDates.add(_localDateKey(d));
      } catch (_) { /* skip */ }
    }

    for (const file of files) {
      const m = snapshotRe.exec(file);
      if (!m) continue;
      const snapshotDate = m[1];
      if (coveredDates.has(snapshotDate)) continue; // already in history — no-op

      // Date missing from history: read the snapshot and fold it in.
      try {
        const snapshotPath = path.join(accountDir, file);
        const raw = fs.readFileSync(snapshotPath, 'utf8');
        const snap = JSON.parse(raw);
        if (snap && typeof snap === 'object' && snap.scraped_at != null) {
          history.push(snap);
          coveredDates.add(snapshotDate); // prevent a second snapshot for the same date
        }
      } catch (_) { /* skip unparseable / missing scraped_at silently */ }
    }
  } catch (e) {
    log.error(`[store] reconcile snapshot→history failed for ${platform}, returning plain history:`, e.message);
  }

  // Sort ascending by scraped_at so callers always get chronological order.
  // The pre-existing history entries were already in file order (typically
  // appended chronologically). Reconciled entries are appended after; sorting
  // ensures a consistent result regardless of on-disk ordering.
  history.sort((a, b) => {
    const ta = new Date(a.scraped_at).getTime();
    const tb = new Date(b.scraped_at).getTime();
    return ta - tb;
  });

  return history;
}

module.exports = {
  saveAnalyticsData,
  loadLatestData,
  loadHistory,
  MAX_HISTORY_ENTRIES,
};
