'use strict';

// Sync-status read model (3.5 rewrite, Stage 6).
//
// Reads from stream_imports (migration 005: id, account_id, service,
// source_file, file_hash, row_count, error_count, payload_json, created_at).
//
// Returns one entry per canonical streaming service with its last-synced
// timestamp, row count, total import count, and a status of
// 'synced' | 'stale' | 'never'.
//
// STATUS ANCHORING RULE — matches the dashboard/trends MAX(snapshot_date)
// convention so stale workspaces with no recent imports never show false
// "stale" for ALL services:
//   - anchor = MAX(created_at) across ALL stream_imports for this account
//     (i.e. the account's most-recent import of any service)
//   - a service is 'synced'  when its own latest created_at is within 7 days
//     of the anchor (anchor - service_latest <= 7 days)
//   - a service is 'stale'   when it has imports but none within 7 days of anchor
//   - a service is 'never'   when it has no imports at all
//
// Wall-clock is never used — even an account last synced 6 months ago will
// show a mix of 'synced' and 'stale' reflecting RELATIVE recency within the
// account's own history, not calendar time. This is intentional and matches
// the brief ("anchor on the account's own latest capture").
//
// House conventions (identical to discography-read-model.js):
//   - `tryDb()` swallows a missing/un-bootstrapped DB.
//   - Every early-exit path returns { ...EMPTY_SYNC } (a fresh spread of the
//     frozen constant — callers must not mutate).
//   - Synchronous, parameterized SQL only. No async, no string-built SQL.
//   - Genuine 0 is preserved (row_count 0 is not null/falsy here).

const log = require('electron-log');
const { tryDb } = require('../db/helpers/db-safe');
const { getBaseService } = require('../db/helpers/base-platform');

// HARD-034: soundcloud is a canonical streaming service. Without it here,
// _catalogServiceSet never emits 'soundcloud' and the connections adapter's
// catalogBaseKeys never marks the SoundCloud card inCatalog, so a real catalog
// of SoundCloud streams (21K+) shows a false "Not connected" with no in-catalog
// annotation. soundcloud folds to itself in base-platform.js, so this lights up
// both stream_imports tiles and the hasCatalog flag for it.
const CANONICAL_SERVICES = ['spotify', 'apple', 'amazon', 'pandora', 'youtube', 'soundcloud'];

// SYNC-YT-1 / TAX-2: fold a release_metric_points platform_key to its BASE
// streaming service so "in catalog" awareness lines up with the canonical
// service rows above. youtubemusic→youtube, applemusic→apple; compound _<n>
// account suffixes are stripped. Extracted to db/helpers/base-platform.js so
// freshness-board-read-model.js shares the same fold (no third drifting copy);
// the renderer keeps its own lockstep copy in discography/adapter.js.
const _baseService = getBaseService;

// Pitching platforms whose last-import date lives in pitch_submissions
// (migration 007, platform_key column). Returned in the `pitchPlatforms`
// array so the connections screen can show accurate capture-sync status.
const CANONICAL_PITCH_PLATFORMS = ['groover', 'submithub', 'dailyplaylists'];

// HARD-033: the only stream_imports `service` values that ever surface as a
// platform tile (CANONICAL_SERVICES) or feed a pitch platform's capture date
// (CANONICAL_PITCH_PLATFORMS). Non-canonical rows — workbook-backfill,
// listeners-backfill, and other internal import services — must NOT inflate
// `totalImports` (which is rows.length) and must NOT participate in the MAX()
// anchor scan that drives every service's stale/synced status. We filter the
// stream_imports query to this set so those rows never enter the result at all.
const CANONICAL_IMPORT_SERVICES = [...CANONICAL_SERVICES, ...CANONICAL_PITCH_PLATFORMS];

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

// R17 (1.9 Plan A): what this result's freshness is measured against. Every
// status here is relative to the account's own latest capture (the anchor
// above), never the calendar — freshness-board-read-model.js is the calendar
// answer and says 'calendar'. Carried on every returned result (each early
// return spreads EMPTY_SYNC) so a screen can say which rule it shows.
const SYNC_BASIS = 'since-last-capture';

// Frozen per-platform entry shape with all keys the renderer expects.
// WU-B6: sourceOrigin added — 'imported' for 'never' stubs (the baseline).
const _EMPTY_PLATFORM = (platformKey) => Object.freeze({
  platformKey,
  lastSyncedAt: null,
  lastSource: null,
  sourceOrigin: 'imported',
  rowCount: 0,
  importCount: 0,
  status: 'never',
  // SYNC-YT-1 / TAX-2: true when this base streaming service carries catalog
  // streams (release_metric_points) even with no stream_imports row. The empty
  // baseline is always false (no DB → no catalog awareness possible).
  hasCatalog: false,
});

const EMPTY_SYNC = Object.freeze({
  platforms: Object.freeze(CANONICAL_SERVICES.map(_EMPTY_PLATFORM)),
  pitchPlatforms: Object.freeze(CANONICAL_PITCH_PLATFORMS.map(_EMPTY_PLATFORM)),
  lastSyncedAt: null,
  totalImports: 0,
  syncedCount: 0,
  basis: SYNC_BASIS,
});


/**
 * SYNC-YT-1 / TAX-2: set of BASE streaming services that carry catalog streams
 * (release_metric_points with a positive streams total) for this account, even
 * if no stream_imports row exists for them. Used to surface a `hasCatalog` flag
 * so the Sync/Connections screens read "In catalog" instead of a false
 * "Not connected"/"Never" for e.g. YouTube (26K+ catalog streams, no CSV import).
 *
 * Folds platform_key → base service (youtubemusic→youtube, applemusic→apple) so
 * youtube + youtubemusic catalog data both light up the canonical `youtube` row.
 * @param {object} db
 * @param {string} accountId
 * @returns {Set<string>}
 */
function _catalogServiceSet(db, accountId) {
  const set = new Set();
  let rows = [];
  try {
    rows = db.prepare(`
      SELECT rmp.platform_key AS platform_key,
             SUM(COALESCE(rmp.streams, 0)) AS total_streams
        FROM release_metric_points rmp
        JOIN releases r ON r.id = rmp.release_id
       WHERE r.account_id = ?
       GROUP BY rmp.platform_key
    `).all(accountId);
  } catch (err) {
    // release_metric_points should always exist (migration 005); log so a real
    // regression can't silently drop catalog awareness and revert YouTube et al.
    // to a false "Never".
    log.warn('[sync-read-model] catalog query failed:', err && err.message);
    return set;
  }
  for (const r of rows) {
    if (Number(r.total_streams) > 0) set.add(_baseService(r.platform_key));
  }
  return set;
}

/**
 * loadSyncStatus(accountId) →
 *   {
 *     platforms: [ { platformKey, lastSyncedAt, lastSource, rowCount, importCount, status, hasCatalog } ],
 *     lastSyncedAt: <ISO|null>,
 *     totalImports: <int>,
 *     syncedCount:  <int>,
 *     basis:        'since-last-capture'
 *   }
 *
 * STREAMING IS ARTIST-LEVEL — no personaId. Returns a frozen EMPTY spread when
 * the DB is unavailable or the account is missing/archived.
 */
function loadSyncStatus(accountId) {
  const db = tryDb();
  if (!db) return {
    ...EMPTY_SYNC,
    platforms: EMPTY_SYNC.platforms.map(p => ({ ...p })),
    pitchPlatforms: EMPTY_SYNC.pitchPlatforms.map(p => ({ ...p })),
  };

  const account = db.prepare(
    'SELECT id FROM accounts WHERE id = ? AND archived_at IS NULL'
  ).get(accountId);
  if (!account) return {
    ...EMPTY_SYNC,
    platforms: EMPTY_SYNC.platforms.map(p => ({ ...p })),
    pitchPlatforms: EMPTY_SYNC.pitchPlatforms.map(p => ({ ...p })),
  };

  // SYNC-YT-1 / TAX-2: base streaming services with catalog streams but possibly
  // no stream_imports row. Threaded into every platform entry as `hasCatalog` so
  // the Sync/Connections adapters can render "In catalog" instead of "Never".
  const catalogSet = _catalogServiceSet(db, accountId);
  // Build the all-'never' streaming stub with catalog awareness applied, so the
  // import-empty paths below still report hasCatalog correctly (a service can
  // have catalog streams yet zero CSV imports — exactly the YouTube case).
  const neverPlatformsWithCatalog = () => CANONICAL_SERVICES.map((service) => ({
    ..._EMPTY_PLATFORM(service),
    hasCatalog: catalogSet.has(service),
  }));

  // Aggregate totals and the latest import per service in one pass.
  // We need: total rows, MAX(created_at) across ALL services (anchor),
  // and per-service: MAX(created_at), row_count at that latest row,
  // source_file at that latest row, count of all imports.
  //
  // SQLite doesn't support FILTER or FIRST_VALUE easily in older versions, so
  // pull all rows for the account, ordered by service + created_at DESC, and
  // aggregate in JS. This is always a small cardinality (one row per import
  // batch per service; in practice < a few hundred rows lifetime).
  // WU-B6: fetch source_origin (migration 009) so the renderer can distinguish
  // 'api' (auto-synced) from NULL/'imported' (manual CSV import).
  // NULL = legacy row = 'imported' per §1.3 / migration 009.
  // HARD-033: restrict to canonical streaming + pitch services so non-canonical
  // workbook-backfill / listeners-backfill rows never inflate totalImports
  // (rows.length below) or skew the MAX(created_at) anchor used for stale/synced.
  const importServicePlaceholders = CANONICAL_IMPORT_SERVICES.map(() => '?').join(', ');
  const rows = db.prepare(`
    SELECT service, created_at, row_count, source_file, source_origin
      FROM stream_imports
     WHERE account_id = ?
       AND service IN (${importServicePlaceholders})
     ORDER BY service, created_at DESC
  `).all(accountId, ...CANONICAL_IMPORT_SERVICES);

  // Query pitch_submissions for the latest submission per pitching platform.
  // Returns { platform_key, latest_at, row_count } — one row per platform_key.
  // The pitch_submissions table (migration 007) stores the canonical
  // platform_key ('groover', 'submithub', 'dailyplaylists').
  //
  // ACC-2 FIX: the table has NO `created_at` column (schema 007 only carries
  // date_pitched / date_resolved). The old MAX(created_at) threw "no such
  // column", the catch swallowed it, and ALL pitch platforms reported "never
  // synced" despite hundreds of real rows. Use the real date columns —
  // COALESCE because SubmitHub rows carry a NULL date_pitched (the last-synced
  // chip can still flip to "synced" purely on row_count > 0 below).
  //
  // SPS-2 FIX: MAX(COALESCE(...)) is a lexicographic STRING max. A non-ISO
  // value ("Sep 25, 2025") sorts ABOVE an ISO value ("2026-06-05") because 'S'
  // > '2', so a platform mixing both formats could surface its garbage date as
  // the max and mask a real ISO date. Take MAX only over ISO-shaped values
  // (YYYY-MM-DD…) via a GLOB-guarded CASE; COUNT(*) still spans every row so
  // the synced/never status is unaffected. The downstream ISO regex guard then
  // simply surfaces this already-ISO value (or null when no ISO row exists).
  let pitchRows = [];
  try {
    pitchRows = db.prepare(`
      SELECT platform_key,
             MAX(CASE
                   WHEN COALESCE(date_pitched, date_resolved)
                        GLOB '[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]*'
                   THEN COALESCE(date_pitched, date_resolved)
                 END)            AS latest_at,
             COUNT(*)            AS row_count
        FROM pitch_submissions
       WHERE account_id = ?
       GROUP BY platform_key
    `).all(accountId);
  } catch (err) {
    // pitch_submissions may genuinely not exist on a pre-007 DB — treat as
    // empty, but DO log it so a real query regression can't silently revert
    // every pitch platform to "never synced" again.
    log.warn('[sync-read-model] pitch_submissions query failed:', err && err.message);
    pitchRows = [];
  }

  // Build a map of MAX(created_at) per pitch platform from stream_imports rows.
  // This gives us the real capture-session timestamp for pitch platforms
  // (groover/submithub/dailyplaylists), which is always more recent than the
  // pitch submission dates stored in pitch_submissions. Used below to surface
  // an accurate "Last collected" date when the pitch date is null (SubmitHub)
  // or older than the capture session (Daily Playlists).
  const pitchImportDates = new Map();
  const pitchPlatformSet = new Set(CANONICAL_PITCH_PLATFORMS);
  for (const r of rows) {
    if (pitchPlatformSet.has(r.service)) {
      const cur = pitchImportDates.get(r.service);
      if (!cur || r.created_at > cur) pitchImportDates.set(r.service, r.created_at);
    }
  }

  // Build pitch platform entries (always the 3 canonical pitch platforms).
  const byPitchKey = new Map();
  for (const r of pitchRows) {
    if (r.platform_key) byPitchKey.set(String(r.platform_key), r);
  }
  const pitchPlatforms = CANONICAL_PITCH_PLATFORMS.map((key) => {
    const entry = byPitchKey.get(key);
    if (!entry) {
      // No pitch_submissions rows — fall back to stream_imports capture date if present.
      const importDate = pitchImportDates.get(key) || null;
      return {
        platformKey: key,
        lastSyncedAt: importDate,
        lastSource: null,
        sourceOrigin: 'imported',
        rowCount: 0,
        importCount: 0,
        status: 'never',
      };
    }
    const count = typeof entry.row_count === 'number' ? entry.row_count : Number(entry.row_count) || 0;
    // Only surface an ISO-shaped (YYYY-MM-DD…) last-synced date from pitch_submissions.
    // Some legacy SubmitHub rows stored a relative string ("a year ago") in the date
    // columns; rendering that as a sync date is worse than omitting it. The
    // 'synced' status + count below still convey that the platform is connected.
    const pitchDate = /^\d{4}-\d{2}-\d{2}/.test(String(entry.latest_at || '')) ? entry.latest_at : null;
    // FIX G10: take MAX of pitch-submission ISO date and stream_imports capture date.
    // When both are non-null, the newer one wins. When the pitch date is null
    // (SubmitHub: all relative strings), fall back to the capture-session timestamp.
    const importDate = pitchImportDates.get(key) || null;
    let lastSyncedAt;
    if (pitchDate && importDate) {
      lastSyncedAt = pitchDate > importDate ? pitchDate : importDate;
    } else {
      lastSyncedAt = pitchDate || importDate;
    }
    return {
      platformKey: key,
      lastSyncedAt,
      lastSource: null,
      sourceOrigin: 'imported',
      rowCount: count,
      importCount: count,
      // Any pitch row = connected via capture (the account-anchored stale/synced
      // window doesn't apply to pitching — there is no per-service CSV cadence).
      status: count > 0 ? 'synced' : 'never',
    };
  });

  if (rows.length === 0 && pitchRows.length === 0) {
    // Honest empty: no stream_imports/pitch rows at all — every service is
    // 'never'. SYNC-YT-1: a service can STILL carry catalog streams here (e.g.
    // YouTube scraped/captured, never CSV-imported), so hasCatalog is applied.
    return {
      ...EMPTY_SYNC,
      platforms: neverPlatformsWithCatalog(),
      pitchPlatforms,
    };
  }

  if (rows.length === 0) {
    // Streaming imports empty, pitching has data. Catalog awareness still applies.
    return {
      ...EMPTY_SYNC,
      platforms: neverPlatformsWithCatalog(),
      pitchPlatforms,
    };
  }

  const totalImports = rows.length;

  // Find the account-level anchor: MAX(created_at) across all services.
  let anchorAt = null;
  for (const row of rows) {
    if (anchorAt == null || row.created_at > anchorAt) anchorAt = row.created_at;
  }
  const anchorMs = anchorAt ? Date.parse(anchorAt) : 0;

  // Group by service: latest row (first in DESC order), import count.
  // WU-B6: track the source_origin of the latest import per service.
  // NULL = legacy row → 'imported'. 'api' = auto-synced (YouTube Reporting, etc.).
  const byService = new Map(); // service -> { latestAt, latestRowCount, latestSource, latestSourceOrigin, count }
  for (const row of rows) {
    if (!byService.has(row.service)) {
      byService.set(row.service, {
        latestAt: row.created_at,
        latestRowCount: row.row_count != null ? Number(row.row_count) : 0,
        latestSource: row.source_file || null,
        // NULL = legacy row → 'imported' (§1.3 / migration 009 standing law).
        latestSourceOrigin: row.source_origin != null ? row.source_origin : 'imported',
        count: 1,
      });
    } else {
      byService.get(row.service).count += 1;
    }
  }

  // Build the per-platform array in canonical order, inserting 'never' stubs
  // for services with no import rows.
  const platforms = CANONICAL_SERVICES.map((service) => {
    const entry = byService.get(service);
    if (!entry) {
      return {
        platformKey: service,
        lastSyncedAt: null,
        lastSource: null,
        // WU-B6: 'never' entries have no import history — default to 'imported'
        // (the implicit baseline for all stream import rows, per migration 009).
        sourceOrigin: 'imported',
        rowCount: 0,
        importCount: 0,
        status: 'never',
        // SYNC-YT-1: surface catalog awareness even with no stream_imports row.
        hasCatalog: catalogSet.has(service),
      };
    }

    // Status: compare this service's latest import against the account anchor.
    // Anchor on the account's own data, NOT wall-clock (matches the brief).
    const serviceMs = Date.parse(entry.latestAt);
    const diffMs = anchorMs - serviceMs; // always >= 0 since anchor is the max
    const status = diffMs <= WEEK_MS ? 'synced' : 'stale';

    return {
      platformKey: service,
      lastSyncedAt: entry.latestAt,
      lastSource: entry.latestSource,
      // WU-B6: 'api' = auto-synced from official API; 'imported' = manual CSV.
      sourceOrigin: entry.latestSourceOrigin,
      rowCount: entry.latestRowCount,
      importCount: entry.count,
      status,
      hasCatalog: catalogSet.has(service),
    };
  });

  const syncedCount = platforms.filter(p => p.status !== 'never').length;

  return {
    platforms,
    pitchPlatforms,
    lastSyncedAt: anchorAt,
    totalImports,
    syncedCount,
    basis: SYNC_BASIS,
  };
}

module.exports = { loadSyncStatus, EMPTY_SYNC, CANONICAL_PITCH_PLATFORMS };
