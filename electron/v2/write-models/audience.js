'use strict';

const { getDbSafe } = require('../db/helpers/db-safe');
const { jsonStringify } = require('../db/helpers/json');

// Audience demographics and geo tables are SQLite-native (artist-level, additive
// only). Both functions are latest-wins upserts: re-ingesting the same capture
// window overwrites the stored row so corrections from a re-scrape are reflected.
// Callers serialize via withLock(LOCK_AUDIENCE(accountId)) where contention is
// expected (multi-platform scrapes running in parallel).

/**
 * Upsert a single audience demographic bucket for an account/platform/capture.
 * Identity is (account_id, platform_key, captured_at, period, dimension, bucket)
 * (migration 052 — ST-22 — added `period` to the UNIQUE constraint so two
 * different capture windows on the same day, e.g. '28day' vs '12month', coexist
 * as distinct rows instead of overwriting each other). Latest-wins WITHIN a
 * period: re-ingesting the same window updates pct/listeners in place.
 *
 * `period` participates in the UNIQUE key, but SQLite treats NULLs as DISTINCT,
 * so a NULL-period row (every caller that doesn't track windows, e.g.
 * youtube/analytics-client.js and instagram-demographics.js) would never hit ON
 * CONFLICT and would DUPLICATE on every re-capture. Normalize a missing period
 * to '' so the unique key engages — identical to this same table's existing
 * `code` normalization on upsertAudienceGeo below. `period` is therefore NOT in
 * the DO UPDATE SET (it is part of the conflict target, like release_geo's
 * upsertReleaseGeo).
 *
 * @param {object} opts
 * @param {string}      opts.accountId   - UUID of the owning account (required)
 * @param {string}      opts.platformKey - e.g. 'spotify', 'apple' (required)
 * @param {string}      opts.capturedAt  - ISO timestamp of the capture (required)
 * @param {string|null} [opts.period]    - e.g. '28day', '12month' (nullable; stored as '' when absent)
 * @param {string}      opts.dimension   - e.g. 'age', 'gender' (required)
 * @param {string}      opts.bucket      - e.g. '18-22', 'female' (required)
 * @param {number|null} [opts.pct]       - Percentage share (nullable)
 * @param {number|null} [opts.listeners] - Absolute listener count (nullable)
 * @param {string}      [opts.source]    - Data source tag (default 'extension')
 * @param {object}      [opts.payload]   - Extra fields (stored as JSON)
 */
function upsertAudienceDemographic({ accountId, platformKey, capturedAt, period = null,
  dimension, bucket, pct = null, listeners = null, source = 'extension', payload = {} }) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !platformKey || !capturedAt || !dimension || !bucket) return null;

  // See doc comment: NULL-distinctness would otherwise duplicate every
  // no-period caller's row on each re-capture instead of updating it in place.
  const periodKey = period == null ? '' : period;

  db.prepare(`
    INSERT INTO audience_demographics
      (account_id, platform_key, captured_at, period, dimension, bucket, pct, listeners, source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, captured_at, period, dimension, bucket) DO UPDATE SET
      pct          = excluded.pct,
      listeners    = excluded.listeners,
      source       = excluded.source,
      payload_json = excluded.payload_json
  `).run(accountId, platformKey, capturedAt, periodKey, dimension, bucket, pct, listeners,
    source, jsonStringify(payload));

  return { ok: true };
}

/**
 * Upsert a single audience geo row for an account/platform/capture.
 * Identity is (account_id, platform_key, captured_at, period, scope, code, name)
 * (migration 052 — ST-21 — added `period` to the UNIQUE constraint so two
 * different capture windows on the same day, e.g. `last_7_days` vs
 * `last_28_days`, coexist as distinct rows instead of overwriting each other).
 * Latest-wins WITHIN a period: re-ingesting the same window updates listener
 * counts in place.
 *
 * @param {object} opts
 * @param {string}      opts.accountId       - UUID of the owning account (required)
 * @param {string}      opts.platformKey     - e.g. 'spotify', 'apple' (required)
 * @param {string}      opts.capturedAt      - ISO timestamp of the capture (required)
 * @param {string|null} [opts.period]        - e.g. '28day', '12month' (nullable; stored as '' when absent)
 * @param {string}      opts.scope           - e.g. 'country', 'city' (required)
 * @param {string|null} [opts.code]          - ISO country/region code (nullable)
 * @param {string}      opts.name            - Display name (required)
 * @param {string|null} [opts.region]        - Sub-region label (nullable)
 * @param {number|null} [opts.listeners]     - Total listener count (nullable)
 * @param {number|null} [opts.activeListeners] - Active listener count (nullable)
 * @param {number|null} [opts.activePct]     - Active listener percentage (nullable)
 * @param {string}      [opts.source]        - Data source tag (default 'extension')
 * @param {object}      [opts.payload]       - Extra fields (stored as JSON)
 */
function upsertAudienceGeo({ accountId, platformKey, capturedAt, period = null,
  scope, code = null, name, region = null, listeners = null, activeListeners = null,
  activePct = null, source = 'extension', payload = {} }) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !platformKey || !capturedAt || !scope || !name) return null;

  // `code` is part of the UNIQUE key, but SQLite treats NULLs as DISTINCT in a
  // UNIQUE index — so a NULL-code row (every city, and any country lacking an ISO
  // code) would never hit ON CONFLICT and would DUPLICATE on a same-window
  // re-scrape, breaking the documented latest-wins contract. Normalize a missing
  // code to '' so the unique key actually engages. The read model already treats
  // '' and NULL as equivalent (IFNULL(code,'') in _buildGeo, and `code || name`
  // keying), so storing '' is transparent downstream.
  const codeKey = code == null ? '' : code;

  // `period` is now (052) also part of the UNIQUE key, for the same
  // NULL-distinctness reason as `code`: every caller that doesn't track
  // capture windows (youtube/analytics-client.js never passes one;
  // instagram-demographics.js passes `period: null` explicitly) would
  // otherwise duplicate its row on every re-capture instead of updating it in
  // place. Normalize a missing period to '' so the unique key engages.
  const periodKey = period == null ? '' : period;

  db.prepare(`
    INSERT INTO audience_geo
      (account_id, platform_key, captured_at, period, scope, code, name, region, listeners, active_listeners, active_pct, source, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, captured_at, period, scope, code, name) DO UPDATE SET
      region           = excluded.region,
      listeners        = excluded.listeners,
      active_listeners = excluded.active_listeners,
      active_pct       = excluded.active_pct,
      source           = excluded.source,
      payload_json     = excluded.payload_json
  `).run(accountId, platformKey, capturedAt, periodKey, scope, codeKey, name, region,
    listeners, activeListeners, activePct, source, jsonStringify(payload));

  return { ok: true };
}

/**
 * Upsert a single audience source row for an account/platform/capture.
 * Identity is (account_id, platform_key, captured_at, source).
 * Latest-wins: re-ingesting the same window updates percentage in place.
 *
 * @param {object} opts
 * @param {string}      opts.accountId     - UUID of the owning account (required)
 * @param {string}      opts.platformKey   - e.g. 'spotify', 'amazon' (required)
 * @param {string}      opts.capturedAt    - ISO timestamp of the capture (required)
 * @param {string}      opts.source        - e.g. 'Library', 'Browse', 'Playlist' (required)
 * @param {number|null} [opts.percentage]  - Percentage share (nullable)
 * @param {string|null} [opts.sourceOrigin] - Provenance origin tag (migration 009):
 *                                            'extension'|'api'|'imported'|'passive'.
 *                                            Default undefined/null → column stays NULL
 *                                            (backward-compatible; legacy rows stay NULL,
 *                                            read as 'extension' by the application layer).
 *                                            Every existing call site is unchanged.
 * @param {object}      [opts.payload]     - Extra fields (stored as JSON)
 */
function upsertAudienceSource({ accountId, platformKey, capturedAt, source,
  percentage = null, sourceOrigin = null, payload = {} }) {
  const db = getDbSafe();
  if (!db) return null;
  if (!accountId || !platformKey || !capturedAt || !source) return null;

  db.prepare(`
    INSERT INTO audience_sources
      (account_id, platform_key, captured_at, source, percentage, source_origin, payload_json)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(account_id, platform_key, captured_at, source) DO UPDATE SET
      percentage    = excluded.percentage,
      source_origin = excluded.source_origin,
      payload_json  = excluded.payload_json
  `).run(accountId, platformKey, capturedAt, source, percentage, sourceOrigin, jsonStringify(payload));

  return { ok: true };
}

module.exports = {
  upsertAudienceDemographic,
  upsertAudienceGeo,
  upsertAudienceSource,
};
