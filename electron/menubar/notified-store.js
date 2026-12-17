'use strict';

// ---------------------------------------------------------------------------
// U20 — the set of finding identities this Mac has already posted (or
// deliberately passed over) as a macOS notification. One small JSON file
// beside settings.json:
//
//   { "version": 1, "ids": ["<accountId>:<identityFp>", …] }
//
// Written with the house atomic-write helper (tmp + fsync + rename), so a crash
// mid-write leaves either the old set or the new one — never a torn file. A
// missing file means "never initialised" (the caller baselines without
// posting); an unreadable one is treated the same way rather than flooding.
//
// Bounded: the newest MAX_IDS identities are kept (insertion order). Findings
// are account-scoped rosters of a few hundred rows at most, so the cap only
// ever trims identities that left the roster long ago.
// ---------------------------------------------------------------------------

const fs = require('fs');
const path = require('path');
const { atomicWriteSync } = require('../atomic-write');

const FILE_NAME = 'menubar-notified.json';
const MAX_IDS = 5000;

function notifiedPath(userDataDir) {
  return path.join(userDataDir, FILE_NAME);
}

/**
 * → { initialized: boolean, ids: Set<string> }
 * `initialized:false` when the file is absent or unreadable.
 */
function loadNotified(filePath) {
  try {
    const raw = fs.readFileSync(filePath, 'utf8');
    const parsed = JSON.parse(raw);
    const ids = Array.isArray(parsed && parsed.ids) ? parsed.ids.filter((s) => typeof s === 'string') : null;
    if (!ids) return { initialized: false, ids: new Set() };
    return { initialized: true, ids: new Set(ids) };
  } catch (_) {
    return { initialized: false, ids: new Set() };
  }
}

function saveNotified(filePath, idSet, writer = atomicWriteSync) {
  let ids = [...idSet];
  if (ids.length > MAX_IDS) ids = ids.slice(ids.length - MAX_IDS);
  writer(filePath, JSON.stringify({ version: 1, ids }, null, 0));
  return ids.length;
}

module.exports = { notifiedPath, loadNotified, saveNotified, NOTIFIED_FILE_NAME: FILE_NAME, MAX_IDS };
