'use strict';

const { mirror } = require('./mirror');
const { getDbSafe } = require('../db/helpers/db-safe');
const { withTransaction } = require('../db/index');
const {
  upsertRelease,
  upsertReleaseMetricPoint,
  upsertReleaseTrack,
  insertStreamImport,
} = require('../write-models/releases');

// Discography / releases are SQLite-native. This is the crash-safe batch-write
// entry point the CSV importer (downstream) calls AFTER it has parsed and
// previewed a file and the user has committed. It NEVER throws (wrapped in
// mirror()), early-returns on no-DB / empty input, and wraps the whole batch in
// ONE withTransaction() so a partial failure rolls back the entire import (the
// release, its tracks, and its metric points stay all-or-nothing). Callers must
// already hold withLock(LOCK_RELEASES(accountId)) (and the import flow also takes
// LOCK_STREAM_IMPORTS for the batch ledger).

/**
 * Replicate a parsed import for one account.
 *   releases: [{ id?, title, releaseType?, releaseDate?, canonicalKey?/upc?/isrc?,
 *               personaId?, payload?,
 *               tracks?: [{ title, isrc?, trackNumber?, payload? }],
 *               points?: [{ platformKey, capturedAt, streams?, saves?, playlistAdds?,
 *                          listeners?, shazams?, purchases?, source?, payload? }] }]
 *   batch:    optional { id?, service, sourceFile?, fileHash?, rowCount?, errorCount?, payload? }
 *             — recorded once via insertStreamImport for audit/undo.
 *
 * Returns { ok, importId } (importId null when no batch supplied) or null when
 * SQLite is unavailable.
 */
function mirrorReleases(accountId, releases, { batch = null, context = {} } = {}) {
  if (!accountId) return;
  if (!Array.isArray(releases) || releases.length === 0) {
    if (!batch) return;
  }
  const db = getDbSafe();
  if (!db) return;

  return mirror(() => withTransaction(() => {
    let importId = null;
    if (batch && batch.service) {
      const imp = insertStreamImport({
        id: batch.id,
        accountId,
        service: batch.service,
        sourceFile: batch.sourceFile || null,
        fileHash: batch.fileHash || null,
        rowCount: batch.rowCount || 0,
        errorCount: batch.errorCount || 0,
        payload: batch.payload || {},
      });
      importId = imp && imp.id;
    }

    for (const release of (releases || [])) {
      if (!release || !release.title) continue;
      const result = upsertRelease({
        id: release.id,
        accountId,
        personaId: release.personaId || null,
        title: release.title,
        releaseType: release.releaseType || null,
        releaseDate: release.releaseDate || null,
        canonicalKey: release.canonicalKey,
        upc: release.upc || null,
        isrc: release.isrc || null,
        payload: release.payload || {},
      });
      const releaseId = result && result.id;
      if (!releaseId) continue;

      if (Array.isArray(release.tracks)) {
        for (const track of release.tracks) {
          if (!track || !track.title) continue;
          upsertReleaseTrack({
            releaseId,
            title: track.title,
            isrc: track.isrc || null,
            trackNumber: track.trackNumber ?? null,
            payload: track.payload || {},
          });
        }
      }

      if (Array.isArray(release.points)) {
        for (const point of release.points) {
          if (!point || !point.platformKey || !point.capturedAt) continue;
          upsertReleaseMetricPoint({
            releaseId,
            platformKey: point.platformKey,
            capturedAt: point.capturedAt,
            streams: point.streams ?? null,
            saves: point.saves ?? null,
            playlistAdds: point.playlistAdds ?? null,
            listeners: point.listeners ?? null,
            shazams: point.shazams ?? null,
            purchases: point.purchases ?? null,
            source: point.source ?? null,
            payload: point.payload || null,
          });
        }
      }
    }

    return { ok: true, importId };
  }), { op: 'mirror-releases', context: { accountId, count: (releases || []).length, ...context } });
}

module.exports = { mirrorReleases };
