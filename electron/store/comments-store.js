// Per-day comment snapshots keyed by platform. Files live at
// analytics-data/<accountId>/comments/<platform>-<YYYY-MM-DD>.json.

const fs = require('fs');
const path = require('path');
const log = require('electron-log');
const { atomicWriteSync } = require('../atomic-write');
const { withLock, LOCK_COMMENTS } = require('../shared/locks');
const { dataDir, ensureDir, _localDateKey } = require('./shared/paths');
const { isTombstoned } = require('./accounts-store');
const { mirrorComments } = require('../v2/ingest/comments-mirror');

async function saveCommentData(accountId, platform, data) {
  if (isTombstoned(accountId)) {
    log.warn(`[store] skipping write for tombstoned account ${accountId}`);
    return null;
  }
  return withLock(LOCK_COMMENTS(accountId, platform), () => {
    const dir = path.join(dataDir, accountId, 'comments');
    ensureDir(dir);
    const now = new Date();
    const date = _localDateKey(now);
    const filePath = path.join(dir, `${platform}-${date}.json`);
    const snapshot = { ...data, saved_at: now.toISOString() };
    atomicWriteSync(filePath, JSON.stringify(snapshot, null, 2));
    mirrorComments(accountId, platform, snapshot);
    // Phase 3: the caller also gets the snapshot that was ACTUALLY persisted.
    // Its `saved_at` (minted above) is the one instant `mirrorComments` wrote
    // into every `comments.captured_at` row of this capture, so it is the only
    // key that can isolate this capture's rows for the comments→observations
    // projection — the post snapshot's `scraped_at` is a DIFFERENT clock read
    // and would select nothing. Additive, and the same shape change
    // `saveAnalyticsData` already made for P1a (analytics-store.js:122-128):
    // `filePath` is unchanged and still the first field. Callers that stub this
    // function and return nothing are tolerated by the projection (it no-ops on
    // a missing snapshot), as is the tombstoned-account `null` above.
    return { filePath, snapshot };
  });
}

function loadCommentData(accountId, platform) {
  const dir = path.join(dataDir, accountId, 'comments');
  if (!fs.existsSync(dir)) return null;

  const files = fs.readdirSync(dir)
    .filter(f => f.startsWith(platform + '-') && f.endsWith('.json'))
    .sort()
    .reverse();

  if (files.length === 0) return null;
  try {
    return JSON.parse(fs.readFileSync(path.join(dir, files[0]), 'utf8'));
  } catch (e) {
    const log = require('electron-log');
    log.error(`Failed to load comment data for ${platform}:`, e.message);
    const { _backupCorrupt } = require('./shared/migration');
    try { _backupCorrupt(path.join(dir, files[0])); }
    catch (backupErr) { log.warn(`[comments-store] backup of corrupt ${platform} file failed:`, backupErr.message); }
    return null;
  }
}

function loadAllCommentData(accountId) {
  const dir = path.join(dataDir, accountId, 'comments');
  if (!fs.existsSync(dir)) return {};

  const results = {};
  const allFiles = fs.readdirSync(dir);
  const platformSet = new Set();
  for (const f of allFiles) {
    const match = f.match(/^([a-z]+(?:_\d+)?)-\d{4}-\d{2}-\d{2}\.json$/);
    if (match) platformSet.add(match[1]);
  }

  for (const platform of platformSet) {
    const data = loadCommentData(accountId, platform);
    if (data) results[platform] = data;
  }
  return results;
}

module.exports = {
  saveCommentData,
  loadCommentData,
  loadAllCommentData,
};
