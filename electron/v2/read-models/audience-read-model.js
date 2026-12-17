'use strict';

// D18 corrections seam: daily_snapshots is read RAW here by design — which platforms exist; newest snapshot DATE (anchor) (allow-list: tests/opt-b5b-corrected-everywhere.test.js).

const { snapshotsFrom, correctedCol, isCorrected } = require('./_effective-snapshots'); // 1.6 B5 corrections seam
const { IMPORT_PROVENANCE } = require('../import/history/preview'); // FU-IMPORT F3 (loadAudienceReadings)

// Audience demographics and geo read models (WU-B6 / _read-models-provenance §7.3).
//
// Exposes:
//   loadAudienceDemographics(accountId, opts?) → DemographicsVM
//   loadAudienceGeo(accountId, opts?)          → GeoVM
//   loadPooled(accountId, opts?)               → PooledAudienceVM (S7 D1/D5)
//
// Both return the LATEST captured_at window per platform.
// Both include `source` on every row so the renderer can badge provenance
// ('extension' | 'api' | 'passive' | 'imported').
//
// Empty-state honesty (IG-EMPTY-2, S4A-EMPTY-1, AM-EMPTY-1):
//   When no rows exist for a platform (e.g. Meta suppresses demographics for
//   accounts with <100 followers, or a Spotify artist has only CSV imports and
//   no passive capture), the read-model returns `{ available: false, platforms: [] }`
//   instead of fabricating empty dimensions with pct=0.
//   Callers distinguish "no data collected yet" from "pct actually equals zero".
//
//   Similarly, if a platform has rows but a specific bucket has pct=null
//   (Meta/Apple suppression of the <18 age bucket), the read-model returns
//   `{ pct: null }` for that bucket — it NEVER coerces null→0.
//
// House conventions (mirrored from discography-read-model):
//  - `tryDb()` swallows a missing/un-bootstrapped DB and returns null.
//  - Every early-exit returns a FRESH spread of a frozen EMPTY (never the frozen
//    object itself) so a caller cannot mutate shared state.
//  - Synchronous, parameterized SQL only. No async, no string-built SQL.
//
// Source tables (migration 007): audience_demographics, audience_geo,
//   audience_sources (migration 008). Also reads daily_snapshots (migration
//   001) to detect "platform is connected but has not captured this dimension
//   yet" for the D5 capability map.
// Write-model: electron/v2/write-models/audience.js
//
// ── S7 D1/D5 (docs/v5-redesign/S7-AUDIENCE-DECISIONS.md) ───────────────────
//
// loadPooled(accountId, opts?) sinks the cross-platform pooling math that used
// to live TWICE in the renderer — renderer/social/adapters/discography-adapter.js
// (_adaptAudienceDemographics :1096-1203, _adaptAudienceGeo :1207-1313) and its
// twin renderer/social/adapters/trends-audience-trends.js (_geoTopShift
// :23-71, country-only, no demographics pooling) — into ONE server-side
// implementation. The math below is a line-for-line port of the discography
// twin (the more complete/defensive one — see DIVERGENCE note above
// _mergeDemographicBuckets) so tests/audience-pooled-equivalence.test.js can
// assert byte-equivalence against the retiring client-side merge before it is
// deleted (S7 wave verification item 1).
//
// Honesty floors carried down from the adapters:
//  - NULL≠0: a bucket is null-suppressed on the merged output only when EVERY
//    contributing platform reports null for it; if at least one platform
//    reports a real value, the pool averages over the reporting platforms
//    only. Nulls are never coerced to 0.
//  - No fabricated pooling: a platform whose static CAPABILITY says it does
//    NOT provide a dimension (e.g. Amazon demographics) is never folded into
//    the weighted merge as a 0-weight participant — it is simply excluded,
//    and shows up in the D5 capability map as 'not-provided-by-platform'.
//  - Per-platform contributions are returned alongside the merged view so the
//    renderer can show provenance ("pooled from Spotify + Apple").
//  - Forward-fill is explicitly NOT applied here (that's a renderer/trends-hub
//    concern owned by D4 / the S3 followers-level virtual series).

const { tryDb } = require('../db/helpers/db-safe');
const { getBasePlatform } = require('../db/helpers/platform');
// 1.9 Plan E task 7 (B9): each platform's latest window carries its source facts.
const { sourceFactsForAudienceWindow, peerLabels } = require('./presentation/source-facts');
// S9 final-QA P1-3 — canonical country identity for the pooled geo merge below.
// See that module's header: it is a documented, test-pinned twin of the
// renderer's adapters/country-codes.js, because a browser ESM module cannot be
// required from the main process and this question has to be answered on both
// sides of the boundary.
const { iso2Of, displayName } = require('../../shared/country-identity');

// ── Frozen EMPTYs ──────────────────────────────────────────────────────────────

const EMPTY_DEMOGRAPHICS = Object.freeze({
  available: false,
  platforms: Object.freeze([]),
});

const EMPTY_GEO = Object.freeze({
  available: false,
  platforms: Object.freeze([]),
});

// Per-release (per-song) geo — the migration 024 release_geo read shape. Mirrors
// EMPTY_GEO + a releaseId. Honest empty: a release with no per-song geo (or a
// non-Apple release) returns available:false, NEVER fabricated rows.
const EMPTY_RELEASE_GEO = Object.freeze({
  available: false,
  releaseId: null,
  platforms: Object.freeze([]),
});
const EMPTY_RELEASE_GEO_ALL = Object.freeze({
  available: false,
  songs: Object.freeze([]),
});

// ── CC-7 over-time helpers (additive, opt-in) ─────────────────────────────────
//
// The default (no-opts) path is unchanged and never carries a `windows` key.
// When opts.includeWindows === true, each reader attaches a `windows[]` series
// per platform — the SAME per-window object the latest path builds, one per
// distinct captured_at, ordered DESC and bounded by opts.windowLimit. Reusing
// the existing per-window grouping (buildDimensions / buildGeoScopes) per window
// structurally prevents the flattening trap (N windows collapsing into one
// dimension/scope group). DATA LAYER ONLY — the renderer is untouched; the
// over-time UI is a Fable/§3 task. See docs/handoffs/CC-7-OVER-TIME-SPEC.md.

const DEFAULT_WINDOW_LIMIT = 26;

function wantsWindows(opts) {
  return !!(opts && opts.includeWindows === true);
}

function resolveWindowLimit(opts) {
  const raw = opts && Number.isFinite(opts.windowLimit) ? Math.floor(opts.windowLimit) : DEFAULT_WINDOW_LIMIT;
  // Floor at 1, hard-cap to keep the payload bounded (~52 captures/yr per platform).
  return Math.max(1, Math.min(raw, 200));
}

// ── Structural-never bucket filter (Fix 2) ───────────────────────────────────
//
// Some platforms have an API/DOM that STRUCTURALLY can never report a given
// demographic bucket — the category simply does not exist in their data model.
// Apple Music for Artists exposes GENDER_MAP = {0:'unspecified',1:'male',
// 2:'female'} (electron/capture/shapers/apple.js:32) — there is NO non-binary
// code, so Apple can NEVER return a non-binary share. Historically the Apple
// shaper still emitted a fixed `nonBinary: null` bucket (apple.js:735), which
// landed in audience_demographics as a permanent pct:null row and rendered as a
// grey "Not reported" line — implying a future scrape could fill it, which is
// false. Owner ruling: structurally-absent buckets must not appear at all (not
// even greyed); only TRANSIENT not-captured-yet nulls (e.g. Spotify's
// nonBinary/unspecified, which Spotify's API DOES support) keep the grey row.
//
// This filters at READ time so it also cleans the historical rows already in
// the DB (a shaper-only fix cannot touch existing data). Keyed by BASE platform
// (post applemusic→apple fold) → dimension → set of structurally-never buckets.
// NOTE: Apple's `unspecified` is a REAL Apple category (GENDER_MAP code 0) and
// may legitimately carry data — it is deliberately NOT listed here. Only
// buckets the platform can NEVER return are omitted.
const STRUCTURAL_ABSENT_BUCKETS = {
  apple: { gender: new Set(['nonBinary', 'nonbinary']) },
};

function _isStructurallyAbsentBucket(platformKey, dimension, bucket) {
  const base = _capabilityBase(platformKey); // folds applemusic→apple (hoisted)
  const dims = STRUCTURAL_ABSENT_BUCKETS[base];
  if (!dims) return false;
  const set = dims[dimension];
  return !!(set && set.has(bucket));
}

// Group demographic rows from a SINGLE captured_at window into dimensions.
// `platformKey` scopes the structural-never bucket filter (Fix 2): a bucket a
// platform can NEVER report is dropped entirely rather than surfaced as a
// permanent grey "Not reported" row.
function buildDimensions(rows, platformKey) {
  const dimensionMap = new Map();
  for (const row of rows) {
    if (_isStructurallyAbsentBucket(platformKey, row.dimension, row.bucket)) continue;
    const key = `${row.dimension}|${row.period}`;
    if (!dimensionMap.has(key)) {
      dimensionMap.set(key, {
        dimension: row.dimension,
        period: row.period != null ? row.period : null,
        buckets: [],
      });
    }
    dimensionMap.get(key).buckets.push({
      bucket: row.bucket,
      // pct=null = platform suppressed this bucket. NEVER coerce to 0.
      pct: row.pct != null ? row.pct : null,
      listeners: row.listeners != null ? row.listeners : null,
    });
  }
  return Array.from(dimensionMap.values());
}

// Group geo rows from a SINGLE captured_at window into scopes. Applies the
// `code '' ↔ null` round-trip the write-model relies on. With opts.stripZip3 it
// also skips ZIP3-* pseudo-country rows (the per-release/Apple guard mirrored
// from loadReleaseGeo).
function buildGeoScopes(rows, opts = {}) {
  const stripZip3 = !!(opts && opts.stripZip3);
  const scopeMap = new Map();
  for (const row of rows) {
    if (stripZip3 && row.scope === 'country' && row.name && /^ZIP3-/.test(row.name)) continue;
    const key = `${row.scope}|${row.period}`;
    if (!scopeMap.has(key)) {
      scopeMap.set(key, {
        scope: row.scope,
        period: row.period != null ? row.period : null,
        entries: [],
      });
    }
    scopeMap.get(key).entries.push({
      code: row.code != null && row.code !== '' ? row.code : null,
      name: row.name,
      region: row.region != null ? row.region : null,
      listeners: row.listeners != null ? row.listeners : null,
      activeListeners: row.active_listeners != null ? row.active_listeners : null,
      activePct: row.active_pct != null ? row.active_pct : null,
    });
  }
  return Array.from(scopeMap.values());
}

// ── loadAudienceDemographics ──────────────────────────────────────────────────

/**
 * loadAudienceDemographics(accountId, opts?) → DemographicsVM
 *
 * Returns the latest captured_at audience demographics per platform for the
 * given account, grouped by dimension.
 *
 * Shape:
 * {
 *   available: boolean,           // false when no rows exist for this account
 *   platforms: [
 *     {
 *       platformKey: string,
 *       capturedAt: string,        // ISO timestamp of the latest window
 *       source: string,            // provenance of the LATEST window's rows
 *       dimensions: [
 *         {
 *           dimension: string,     // e.g. 'age', 'gender'
 *           period: string|null,
 *           buckets: [
 *             {
 *               bucket: string,    // e.g. '18-22', 'female'
 *               pct: number|null,  // null = platform suppressed this bucket
 *               listeners: number|null
 *             }
 *           ]
 *         }
 *       ]
 *     }
 *   ]
 * }
 *
 * opts is accepted for API symmetry but currently unused.
 *
 * @param {string} accountId
 * @param {object} [_opts]
 * @returns {object}
 */
function loadAudienceDemographics(accountId, opts) {
  if (!accountId) return { ...EMPTY_DEMOGRAPHICS };
  const db = tryDb();
  if (!db) return { ...EMPTY_DEMOGRAPHICS };

  // Find the latest captured_at per platform.
  const latestRows = db.prepare(`
    SELECT platform_key, MAX(captured_at) AS latest_at
    FROM audience_demographics
    WHERE account_id = ?
    GROUP BY platform_key
  `).all(accountId);

  if (!latestRows.length) return { ...EMPTY_DEMOGRAPHICS };

  // PERF-154-6 (finding 6): ONE batched query for every platform's latest
  // window instead of one stmt.all() per platform — mirrors the house
  // `PERF (CC-7 N+1)` pattern already used below for the opt-in `windows[]`
  // series. Pairs matched exactly via OR-of-ANDs (SQLite has no tuple-IN);
  // the single shared ORDER BY preserves each platform's own row order.
  const pairs = latestRows.map((r) => [r.platform_key, r.latest_at]);
  const pairClause = pairs.map(() => '(platform_key = ? AND captured_at = ?)').join(' OR ');
  const allRows = db.prepare(`
    SELECT platform_key, dimension, bucket, pct, listeners, period, source, payload_json
    FROM audience_demographics
    WHERE account_id = ? AND (${pairClause})
    ORDER BY dimension ASC, bucket ASC
  `).all(accountId, ...pairs.flat());

  const byPlatform = new Map();
  for (const row of allRows) {
    const arr = byPlatform.get(row.platform_key);
    if (arr) arr.push(row); else byPlatform.set(row.platform_key, [row]);
  }

  const platforms = [];
  const peerLabel = peerLabels(db);

  for (const { platform_key, latest_at } of latestRows) {
    const rows = byPlatform.get(platform_key) || [];
    if (!rows.length) continue;

    // Derive the provenance source from the first row of this window.
    // All rows in the same captured_at window SHOULD share the same source
    // (they come from the same collection run). If mixed, the first row wins.
    const windowSource = rows[0].source || 'extension';

    platforms.push({
      platformKey: platform_key,
      capturedAt: latest_at,
      source: windowSource,
      dimensions: buildDimensions(rows, platform_key),
      // B9: the facts of this window's reading (its first row, as for source).
      sourceFacts: sourceFactsForAudienceWindow({ ...rows[0], captured_at: latest_at }, { peerLabel }),
    });
  }

  if (!platforms.length) return { ...EMPTY_DEMOGRAPHICS };

  // CC-7 (opt-in): attach the over-time `windows[]` series per platform.
  if (wantsWindows(opts)) {
    const limit = resolveWindowLimit(opts);
    const winStmt = db.prepare(`
      SELECT DISTINCT captured_at
      FROM audience_demographics
      WHERE account_id = ? AND platform_key = ?
      ORDER BY captured_at DESC
      LIMIT ?
    `);
    for (const platform of platforms) {
      // PERF (CC-7 N+1): ONE batched IN(...) query per platform instead of one
      // stmt.all per captured_at window, regrouped in JS. Row order inside each
      // window (dimension ASC, bucket ASC) is preserved by the shared ORDER BY,
      // so the emitted VM is byte-identical to the per-window version.
      const capturedAts = winStmt.all(accountId, platform.platformKey, limit)
        .map(({ captured_at }) => captured_at);
      const byWindow = new Map(capturedAts.map((c) => [c, []]));
      if (capturedAts.length) {
        const batched = db.prepare(`
          SELECT captured_at, dimension, bucket, pct, listeners, period, source
          FROM audience_demographics
          WHERE account_id = ? AND platform_key = ?
            AND captured_at IN (${capturedAts.map(() => '?').join(',')})
          ORDER BY dimension ASC, bucket ASC
        `).all(accountId, platform.platformKey, ...capturedAts);
        for (const row of batched) {
          const group = byWindow.get(row.captured_at);
          if (group) group.push(row);
        }
      }
      platform.windows = capturedAts.map((capturedAt) => {
        const wr = byWindow.get(capturedAt) || [];
        return {
          capturedAt,
          source: wr.length ? (wr[0].source || 'extension') : platform.source,
          dimensions: buildDimensions(wr, platform.platformKey),
        };
      });
    }
  }

  return { available: true, platforms };
}

// ── loadAudienceGeo ───────────────────────────────────────────────────────────

/**
 * loadAudienceGeo(accountId, opts?) → GeoVM
 *
 * Returns the latest captured_at audience geo breakdown per platform for the
 * given account.
 *
 * Shape:
 * {
 *   available: boolean,
 *   platforms: [
 *     {
 *       platformKey: string,
 *       capturedAt: string,
 *       source: string,
 *       scopes: [
 *         {
 *           scope: string,       // 'country' | 'city' | 'region'
 *           period: string|null,
 *           entries: [
 *             {
 *               code: string|null,
 *               name: string,
 *               region: string|null,
 *               listeners: number|null,
 *               activeListeners: number|null,
 *               activePct: number|null
 *             }
 *           ]
 *         }
 *       ]
 *     }
 *   ]
 * }
 *
 * @param {string} accountId
 * @param {object} [_opts]
 * @returns {object}
 */
function loadAudienceGeo(accountId, opts) {
  if (!accountId) return { ...EMPTY_GEO };
  const db = tryDb();
  if (!db) return { ...EMPTY_GEO };

  // S7-FIX-2 bug 1: find the latest captured_at PER (platform_key, scope),
  // not one global latest per platform. A platform can capture its `country`
  // and `city` scopes on different runs/dates (Apple Music: country scope
  // last landed 2026-06-10, city scope keeps refreshing weekly) — grouping
  // by platform_key alone picked a single global-latest captured_at and threw
  // away any scope whose own latest row was older than another scope's, even
  // though no newer capture of that scope exists to supersede it. That
  // silently dropped real, valid data from the pooled/geo VM (undercounting
  // pooled country totals — live-verified: MC3's Apple country row,
  // listeners:1200 for United States, vanished entirely because Apple's city
  // scope had a newer captured_at). Each scope now resolves its OWN latest
  // window independently, then all scopes for a platform are merged into one
  // `platform.scopes` array — buildGeoScopes is already scope/period-keyed
  // and agnostic to whether its input rows share one captured_at, so no
  // change needed there.
  const latestRows = db.prepare(`
    SELECT platform_key, scope, MAX(captured_at) AS latest_at
    FROM audience_geo
    WHERE account_id = ?
    GROUP BY platform_key, scope
  `).all(accountId);

  if (!latestRows.length) return { ...EMPTY_GEO };

  // PERF-154-6 (finding 6): ONE batched query for every (platform_key, scope)
  // window instead of one stmt.all() per pair — mirrors the house
  // `PERF (CC-7 N+1)` pattern used below for the opt-in `windows[]` series.
  // Triples matched exactly via OR-of-ANDs (SQLite has no tuple-IN); the
  // shared ORDER BY (scope ASC, listeners DESC NULLS LAST, name ASC) preserves
  // each (platform_key, scope) group's own row order.
  const triples = latestRows.map((r) => [r.platform_key, r.scope, r.latest_at]);
  const tripleClause = triples.map(() => '(platform_key = ? AND scope = ? AND captured_at = ?)').join(' OR ');
  const allGeoRows = db.prepare(`
    SELECT platform_key, scope, code, name, region, period, listeners, active_listeners, active_pct, source
    FROM audience_geo
    WHERE account_id = ? AND (${tripleClause})
    ORDER BY scope ASC, listeners DESC NULLS LAST, name ASC
  `).all(accountId, ...triples.flat());

  const byPlatformScope = new Map();
  for (const row of allGeoRows) {
    const k = `${row.platform_key}\x00${row.scope}`;
    const arr = byPlatformScope.get(k);
    if (arr) arr.push(row); else byPlatformScope.set(k, [row]);
  }

  // platform_key → { capturedAt (max across this platform's scopes), source
  // (from the scope whose window is that max), rows: [] (union across scopes,
  // each scope's rows drawn from ITS OWN latest captured_at) }.
  const byPlatform = new Map();
  for (const { platform_key, scope, latest_at } of latestRows) {
    const rows = byPlatformScope.get(`${platform_key}\x00${scope}`) || [];
    if (!rows.length) continue;

    let plat = byPlatform.get(platform_key);
    if (!plat) {
      plat = { capturedAt: latest_at, source: rows[0].source || 'extension', rows: [] };
      byPlatform.set(platform_key, plat);
    }
    // Keep the top-level capturedAt/source as the MOST RECENT of this
    // platform's per-scope windows, so "capturedAt" still reads as "when did
    // this platform last report anything" rather than one arbitrary scope's
    // date.
    if (latest_at > plat.capturedAt) {
      plat.capturedAt = latest_at;
      plat.source = rows[0].source || 'extension';
    }
    plat.rows.push(...rows);
  }

  const platforms = [];
  for (const [platform_key, plat] of byPlatform) {
    platforms.push({
      platformKey: platform_key,
      capturedAt: plat.capturedAt,
      source: plat.source,
      // AUD-ZIP3 FIX: strip Pandora's ZIP3-prefixed pseudo-country rows here
      // too — this is the same leak loadReleaseGeoAll already guards against
      // (buildGeoScopes(plat.rows, { stripZip3: true })). Without this, the
      // latest-window path leaked raw ZIP3-* rows into the country scope.
      scopes: buildGeoScopes(plat.rows, { stripZip3: true }),
    });
  }
  // Stable order (platform_key ASC) — the OLD single-query path emitted rows
  // in latestRows' natural GROUP BY order (also platform_key ASC on SQLite's
  // default b-tree grouping); preserve that so callers ordering by insertion
  // order see no incidental reshuffle.
  platforms.sort((a, b) => (a.platformKey < b.platformKey ? -1 : a.platformKey > b.platformKey ? 1 : 0));

  if (!platforms.length) return { ...EMPTY_GEO };

  // CC-7 (opt-in): attach the over-time `windows[]` series per platform.
  if (wantsWindows(opts)) {
    const limit = resolveWindowLimit(opts);
    const winStmt = db.prepare(`
      SELECT DISTINCT captured_at
      FROM audience_geo
      WHERE account_id = ? AND platform_key = ?
      ORDER BY captured_at DESC
      LIMIT ?
    `);
    for (const platform of platforms) {
      // PERF (CC-7 N+1): ONE batched IN(...) query per platform (see the
      // demographics windows path above). Same per-window ordering (scope ASC,
      // listeners DESC NULLS LAST, name ASC) → identical VM.
      const capturedAts = winStmt.all(accountId, platform.platformKey, limit)
        .map(({ captured_at }) => captured_at);
      const byWindow = new Map(capturedAts.map((c) => [c, []]));
      if (capturedAts.length) {
        const batched = db.prepare(`
          SELECT captured_at, scope, code, name, region, period, listeners, active_listeners, active_pct, source
          FROM audience_geo
          WHERE account_id = ? AND platform_key = ?
            AND captured_at IN (${capturedAts.map(() => '?').join(',')})
          ORDER BY scope ASC, listeners DESC NULLS LAST, name ASC
        `).all(accountId, platform.platformKey, ...capturedAts);
        for (const row of batched) {
          const group = byWindow.get(row.captured_at);
          if (group) group.push(row);
        }
      }
      platform.windows = capturedAts.map((capturedAt) => {
        const wr = byWindow.get(capturedAt) || [];
        return {
          capturedAt,
          source: wr.length ? (wr[0].source || 'extension') : platform.source,
          // AUD-ZIP3 FIX: same strip for the windows/series path.
          scopes: buildGeoScopes(wr, { stripZip3: true }),
        };
      });
    }
  }

  return { available: true, platforms };
}

/**
 * loadReleaseGeo(accountId, releaseId) → ReleaseGeoVM — per-release (per-song) geo
 * for ONE release. Returns the LATEST captured_at window per platform (currently
 * only 'applemusic'). The `platforms[].scopes[].entries[]` shape MIRRORS
 * loadAudienceGeo so the renderer adapter can reuse _adaptAudienceGeo + mapGeoVM.
 * Honest empty: a release with no per-song geo returns { available:false }.
 */
function loadReleaseGeo(accountId, releaseId, _opts) {
  if (!accountId || !releaseId) return { ...EMPTY_RELEASE_GEO, releaseId: releaseId || null };
  const db = tryDb();
  if (!db) return { ...EMPTY_RELEASE_GEO, releaseId };

  const latestRows = db.prepare(`
    SELECT platform_key, MAX(captured_at) AS latest_at
      FROM release_geo
     WHERE account_id = ? AND release_id = ?
     GROUP BY platform_key
  `).all(accountId, releaseId);
  if (!latestRows.length) return { ...EMPTY_RELEASE_GEO, releaseId };

  // PERF-154-6 (finding 6): ONE batched query for every platform's latest
  // window instead of one stmt.all() per platform, mirroring the same fix in
  // loadAudienceGeo above. Pairs matched exactly via OR-of-ANDs; the shared
  // ORDER BY preserves each platform's own row order.
  const pairs = latestRows.map((r) => [r.platform_key, r.latest_at]);
  const pairClause = pairs.map(() => '(platform_key = ? AND captured_at = ?)').join(' OR ');
  const allRows = db.prepare(`
    SELECT platform_key, scope, code, name, region, period, listeners, active_listeners, active_pct, source
      FROM release_geo
     WHERE account_id = ? AND release_id = ? AND (${pairClause})
     ORDER BY scope ASC, listeners DESC NULLS LAST, name ASC
  `).all(accountId, releaseId, ...pairs.flat());

  const byPlatform = new Map();
  for (const row of allRows) {
    const arr = byPlatform.get(row.platform_key);
    if (arr) arr.push(row); else byPlatform.set(row.platform_key, [row]);
  }

  const platforms = [];
  for (const { platform_key, latest_at } of latestRows) {
    const rows = byPlatform.get(platform_key) || [];
    if (!rows.length) continue;
    const windowSource = rows[0].source || 'extension';
    const scopeMap = new Map();
    for (const row of rows) {
      // ZIP3 guard (mirrors _buildGeo) — harmless for Apple, defensive for parity.
      if (row.scope === 'country' && row.name && /^ZIP3-/.test(row.name)) continue;
      const key = `${row.scope}|${row.period}`;
      if (!scopeMap.has(key)) {
        scopeMap.set(key, { scope: row.scope, period: row.period != null ? row.period : null, entries: [] });
      }
      scopeMap.get(key).entries.push({
        code: row.code != null && row.code !== '' ? row.code : null, // '' ↔ NULL equivalence
        name: row.name,
        region: row.region != null ? row.region : null,
        listeners: row.listeners != null ? row.listeners : null,
        activeListeners: row.active_listeners != null ? row.active_listeners : null,
        activePct: row.active_pct != null ? row.active_pct : null,
      });
    }
    if (scopeMap.size) {
      platforms.push({ platformKey: platform_key, capturedAt: latest_at, source: windowSource, scopes: Array.from(scopeMap.values()) });
    }
  }

  if (!platforms.length) return { ...EMPTY_RELEASE_GEO, releaseId };
  return { available: true, releaseId, platforms };
}

/**
 * loadReleaseGeoAll(accountId) → { available, songs: [{ releaseId, title, plays, geo }] }
 * Every release that has per-song geo, joined to its title, with the per-release
 * ReleaseGeoVM (the same shape loadReleaseGeo returns). `plays` = the latest
 * window's summed country listeners — a per-song magnitude for ordering the song
 * selector (honest, derived from captured geo). Drives geo.songIndex + geo.bySong
 * in the renderer. Honest empty: no per-song geo → { available:false, songs:[] }.
 */
function loadReleaseGeoAll(accountId, _opts) {
  if (!accountId) return { ...EMPTY_RELEASE_GEO_ALL };
  const db = tryDb();
  if (!db) return { ...EMPTY_RELEASE_GEO_ALL };

  // PERF (§2): one bulk query + in-memory grouping, replacing the per-release
  // loadReleaseGeo loop (was 1 + per-release (MAX + rows) → N+1). Output is
  // byte-identical to mapping loadReleaseGeo over each release — proven by the
  // equivalence test. Ordering mirrors loadReleaseGeo's per-window sort
  // (scope ASC, listeners DESC NULLS LAST, name ASC) so entry order matches.
  const rows = db.prepare(`
    SELECT rg.release_id AS release_id, r.title AS title,
           rg.platform_key AS platform_key, rg.captured_at AS captured_at,
           rg.scope AS scope, rg.code AS code, rg.name AS name, rg.region AS region,
           rg.listeners AS listeners, rg.active_listeners AS active_listeners,
           rg.active_pct AS active_pct, rg.period AS period, rg.source AS source
      FROM release_geo rg
      JOIN releases r ON r.id = rg.release_id
     WHERE rg.account_id = ?
     ORDER BY rg.release_id ASC, rg.platform_key ASC, rg.captured_at DESC,
              rg.scope ASC, rg.listeners DESC, rg.name ASC
  `).all(accountId);
  if (!rows.length) return { ...EMPTY_RELEASE_GEO_ALL };

  // release_id → { title, platforms: Map(platform_key → { capturedAt, source, rows[] }) }.
  // Rows arrive platform-grouped + captured_at DESC, so the FIRST captured_at
  // seen for a platform is its latest window; later windows are dropped.
  const byRelease = new Map();
  for (const row of rows) {
    let rel = byRelease.get(row.release_id);
    if (!rel) { rel = { title: row.title, platforms: new Map() }; byRelease.set(row.release_id, rel); }
    let plat = rel.platforms.get(row.platform_key);
    if (!plat) {
      plat = { capturedAt: row.captured_at, source: row.source || 'extension', rows: [] };
      rel.platforms.set(row.platform_key, plat);
    }
    if (row.captured_at === plat.capturedAt) plat.rows.push(row);
  }

  const songs = [];
  for (const [releaseId, rel] of byRelease) {
    const platforms = [];
    for (const [platformKey, plat] of rel.platforms) {
      const scopes = buildGeoScopes(plat.rows, { stripZip3: true });
      if (scopes.length) {
        platforms.push({ platformKey, capturedAt: plat.capturedAt, source: plat.source, scopes });
      }
    }
    if (!platforms.length) continue;
    let plays = 0;
    for (const p of platforms) {
      for (const sc of p.scopes) {
        if (sc.scope !== 'country') continue;
        for (const e of sc.entries) if (e.listeners != null) plays += Number(e.listeners);
      }
    }
    songs.push({ releaseId, title: rel.title != null ? rel.title : null, plays, geo: { available: true, releaseId, platforms } });
  }
  if (!songs.length) return { ...EMPTY_RELEASE_GEO_ALL };
  songs.sort((a, b) => (b.plays - a.plays) || String(a.title || '').localeCompare(String(b.title || '')));
  return { available: true, songs };
}

// ── S7 D1 — loadPooled ──────────────────────────────────────────────────────

// Static platform capability matrix (D5). Mirrors the client-side CAPABILITY
// table this sinks (renderer/social/adapters/discography-adapter.js:374-386),
// which itself mirrors docs/release-3.5/streaming-data-matrix.md. `true` =
// provides, `false` = structurally never provides, 'partial'/'us-only' =
// partial/conditional coverage. Keyed by BASE platform key (post-alias-fold).
const CAPABILITY = {
  spotify:  { demographics: true,  geoCountry: true,      geoCity: true },
  apple:    { demographics: true,  geoCountry: true,      geoCity: true },
  amazon:   { demographics: false, geoCountry: true,       geoCity: 'partial' },
  pandora:  { demographics: true,  geoCountry: 'us-only',  geoCity: 'us-only' },
  youtube:  { demographics: true,  geoCountry: true,       geoCity: false },
};

// Fold compound-account suffixes AND the applemusic/youtubemusic aliases down
// to the CAPABILITY table's base keys (mirrors discography-read-model.js's
// _basePlatform + the renderer CAPABILITY table's basePlatform() lookups —
// both normalize applemusic→apple / youtubemusic→youtube before consulting
// the static table).
function _capabilityBase(platformKey) {
  const stripped = getBasePlatform(platformKey);
  if (stripped === 'applemusic') return 'apple';
  if (stripped === 'youtubemusic') return 'youtube';
  return stripped;
}

function _getCap(platformKey) {
  const base = _capabilityBase(platformKey);
  return CAPABILITY[base] || { demographics: true, geoCountry: true, geoCity: true };
}

// ---------------------------------------------------------------------------
// Demographics pooling — DIVERGENCE NOTE (S7 wave brief requirement):
// trends-audience-trends.js (the adapter twin) has NO cross-platform
// demographics merge at all — it only emits PER-PLATFORM delta chips (top
// age/gender bucket per platform, independently). Only discography-adapter.js
// implements the listeners-weighted cross-platform pool
// (_adaptAudienceDemographics / _mergeBuckets, :1096-1203). Per the brief
// ("where the two twins disagree, pick the SUBMISSION of the more-defensive
// one"), this port follows discography-adapter.js's implementation verbatim —
// it is strictly more capable (the trends twin is a subset: it never pools
// demographics cross-platform, so there is nothing in it to reconcile against
// for THIS dimension). The geo merge below (_poolGeo) IS present in both
// twins and its logic agrees between them (plain per-country listener sum,
// no weighting) — see the DIVERGENCE note above _poolGeo for that comparison.
// ---------------------------------------------------------------------------

// Port of discography-adapter.js's _mergeBuckets. `arrays` is one bucket-array
// per contributing platform: [{ bucket, pct, listeners }][]. Weighting rule:
//   - ALL platforms supply a positive listener total for this dimension → each
//     platform's buckets are weighted by its listener total (listeners-weighted
//     average).
//   - NO platform supplies listeners → simple (equal-weight) average.
//   - MIXED → still falls back to equal weight (allHaveWeight is strict-AND).
// Null rule (Fix 1 — pooled any-null poisoning): a merged bucket's pct is null
// ONLY when EVERY contributing platform reports null for it. If at least one
// platform reports a real value, the merged pct is the weighted average over
// ONLY the platforms that report it (their weights — listener totals or the
// equal-weight fallback — accumulate in totalW; null contributors add nothing).
// Nulls are still never coerced to 0 — an all-null bucket stays null-suppressed.
function _mergeDemographicBuckets(arrays) {
  if (!arrays.length) return [];
  const weights = arrays.map((arr) => {
    const total = arr.reduce((s, b) => (b.listeners != null ? s + Number(b.listeners) : s), 0);
    return total > 0 ? total : null;
  });
  const allHaveWeight = weights.every((w) => w != null && w > 0);
  const totalWeight = allHaveWeight ? weights.reduce((s, w) => s + w, 0) : null;

  const acc = new Map();
  for (let i = 0; i < arrays.length; i++) {
    const arr = arrays[i];
    const w = allHaveWeight ? weights[i] : 1; // unweighted fallback → equal weight
    for (const b of arr) {
      const key = b.bucket;
      if (!acc.has(key)) acc.set(key, { bucket: key, weightedSum: 0, totalW: 0, listenerSum: 0, hasListeners: false });
      const entry = acc.get(key);
      if (b.pct != null) {
        entry.weightedSum += Number(b.pct) * w;
        entry.totalW += w;
      }
      if (b.listeners != null) { entry.listenerSum += Number(b.listeners); entry.hasListeners = true; }
    }
  }
  const result = Array.from(acc.values()).map((entry) => ({
    bucket: entry.bucket,
    // totalW === 0 ⟺ every contributing platform reported null for this bucket
    // (Fix 1: null only when ALL-null; otherwise average over reporters only).
    pct: entry.totalW > 0 ? Math.round((entry.weightedSum / entry.totalW) * 10) / 10 : null,
    listeners: entry.hasListeners ? entry.listenerSum : (allHaveWeight && totalWeight ? Math.round(totalWeight) : null),
  }));
  // Clamp: if non-null pcts sum > 100 (rounding artefact), shave the largest bucket.
  const pctSum = result.reduce((s, r) => (r.pct != null ? s + r.pct : s), 0);
  if (pctSum > 100.5) {
    const biggest = result.filter((r) => r.pct != null).sort((a, b) => b.pct - a.pct)[0];
    if (biggest) biggest.pct = Math.max(0, Math.round((biggest.pct - (pctSum - 100)) * 10) / 10);
  }
  return result;
}

// Port of discography-adapter.js's _mergeChangeCounts. audienceChange
// (Spotify's 28-day listener-movement dimension) carries raw listener COUNTS,
// never a share — pct is always null — so it merges by SUMMING counts per
// bucket across platforms rather than the pct-weighted average above (which
// would be wrong for absolute counts). A bucket absent from every platform is
// never fabricated; a bucket present with a null count on one platform and a
// real count on another sums only the real contributions but still surfaces.
function _mergeChangeCounts(arrays) {
  const acc = new Map();
  for (const arr of arrays) {
    for (const b of arr) {
      if (b.listeners == null) { if (!acc.has(b.bucket)) acc.set(b.bucket, null); continue; }
      const prev = acc.get(b.bucket);
      acc.set(b.bucket, (prev == null ? 0 : prev) + Number(b.listeners));
    }
  }
  return Array.from(acc.entries()).map(([bucket, listeners]) => ({ bucket, pct: null, listeners }));
}

// ---------------------------------------------------------------------------
// PERIOD SELECTION FOR THE POOL (post-052).
//
// THE DEFECT THIS EXISTS TO CLOSE. `period` has always been a column on both
// tables, but before migration 052 it was NOT part of either UNIQUE key, so two
// analytics windows captured on the same day collided and only the last one
// written survived. Every latest-window read therefore held exactly one period
// per (platform, dimension/scope) as an accident of the constraint, and the two
// pooling functions were written against that accident:
//
//   * `_poolDemographics` looked its dimensions up with `dims.find(d =>
//     d.dimension === 'age')`, which takes the FIRST period the reader happened
//     to emit — Map insertion order, i.e. SQL row order. Period-blind, and
//     silently so: a 12-month age split could win over a 28-day one with
//     nothing on the output saying which had been used.
//   * `_poolGeo` iterated EVERY scope entry and pushed all of them into one
//     accumulator, so a platform reporting both a 7-day and a 28-day country
//     breakdown had them SUMMED into a single "listeners" number that
//     corresponds to no window at all, and to no question anyone asked.
//
// 052 made distinct windows coexist as distinct rows, which is correct — and it
// turned both of the above from latent into live.
//
// THE RULE. Pooling happens within ONE period per (platform, aggregation unit),
// where the aggregation unit is the thing actually merged: a geo SCOPE
// (country/city) or a demographic DIMENSION (gender/age/segments/
// audienceChange). Periods are NEVER mixed inside a unit and NEVER summed. The
// chosen period, and every period that was present and NOT pooled, are both
// disclosed on the output, so a window that loses the selection is visibly
// declined rather than silently dropped.
//
// THE ORDER, and why. Candidates are only ever the periods present in the
// platform's selected window, which is already its FRESHEST capture (both
// readers select `MAX(captured_at)` per platform), so capture freshness is
// settled before this function is reached. What remains is choosing between two
// analytics windows of the SAME capture, and there the order is:
//
//   1. the 28-day family first. It is the one window every platform in the
//      CAPABILITY table reports — Spotify 'last_28_days', Apple 'l28', Amazon
//      'last_28_days', Pandora 'l28' — and a cross-platform pool is only a
//      comparable quantity when its contributors describe the same span. Taking
//      the shortest window instead would let one platform contribute 7 days of
//      listeners to a total the others answered with 28.
//   2. then, shortest span first (7-day, 90-day, 12-month, lifetime) for a
//      platform that has no 28-day window at all: nearest to now wins.
//   3. then the unspecified period ('' — what 052 normalizes a NULL to), which
//      names no span and is therefore the last thing to prefer.
//   4. then bytewise on the raw string, so a vocabulary word nobody has seen
//      yet still resolves to ONE deterministic answer instead of to whatever
//      order SQLite returned.
// ---------------------------------------------------------------------------

/**
 * Rank of a raw `period` string; lower sorts first. Unknown vocabulary lands
 * after everything known and is then separated bytewise by the caller.
 */
const PERIOD_RANK = Object.freeze(new Map([
  ['l28', 0], ['last_28_days', 0], ['28day', 0], ['28days', 0],
  ['l7', 1], ['last_7_days', 1], ['7day', 1], ['7days', 1],
  // 2026-09-24 optimize-16 (U21): Apple's own window keys (l30/l56/l84/ytd/ltd)
  // now reach this table because sync-import stamps Apple demographics + geo
  // with the window they were read from. Same tiers; bytewise order within a
  // tier (l30 < l56 < l84 < l90) is shortest-span-first.
  ['l30', 2], ['l56', 2], ['l84', 2],
  ['last_90_days', 2], ['l90', 2], ['90day', 2],
  ['12month', 3], ['last_12_months', 3], ['l365', 3], ['ytd', 3],
  ['lifetime', 4], ['alltime', 4], ['all_time', 4], ['ltd', 4],
  ['', 5], // 052's normalized "no period supplied"
]));
const PERIOD_RANK_UNKNOWN = 6;

function _periodKey(period) {
  return period == null ? '' : String(period);
}

function _periodRank(period) {
  const rank = PERIOD_RANK.get(_periodKey(period).toLowerCase());
  return rank === undefined ? PERIOD_RANK_UNKNOWN : rank;
}

/**
 * Pick ONE period out of the candidates, by the documented order above.
 * Total: equal ranks are separated bytewise, so the answer never depends on
 * the order the rows arrived in.
 *
 * @param {(string|null)[]} periods
 * @returns {{period: string, alternatePeriods: string[]}|null}
 */
function _selectPeriod(periods) {
  const distinct = Array.from(new Set(periods.map(_periodKey)));
  if (!distinct.length) return null;
  distinct.sort((a, b) => {
    const ra = _periodRank(a);
    const rb = _periodRank(b);
    if (ra !== rb) return ra - rb;
    return a < b ? -1 : a > b ? 1 : 0;
  });
  return { period: distinct[0], alternatePeriods: distinct.slice(1).sort() };
}

// Pool demographics across platforms. `demographicsVM` is the shape
// loadAudienceDemographics() returns (available/platforms[{platformKey,
// dimensions:[{dimension,period,buckets}]}]). Platforms whose CAPABILITY says
// they structurally do not provide demographics (e.g. Amazon) are excluded from
// the pool entirely — wave-verification item 3: never fold a non-reporting
// platform in as a 0-weight participant.
//
// PERIOD-SCOPED (post-052): each (platform, dimension) contributes exactly ONE
// period's buckets, chosen by `_selectPeriod`, and the choice is reported on
// `periods[]`. See the block comment above for why the previous `dims.find(...)`
// was period-blind rather than period-agnostic.
function _poolDemographics(demographicsVM) {
  if (!demographicsVM || !demographicsVM.available) return null;
  const plats = Array.isArray(demographicsVM.platforms) ? demographicsVM.platforms : [];
  const pooling = plats.filter((p) => _getCap(p.platformKey).demographics !== false);
  if (!pooling.length) return null;

  /** @type {{platformKey: string, dimension: string, period: string, alternatePeriods: string[]}[]} */
  const periodChoices = [];

  // Extract the three share-based dimensions + the one count-based dimension
  // per platform, matching _audiencePlatformToDemoFormat's dimension lookup.
  // `matches` accepts the dimension's spelling variants; the PERIOD is then
  // chosen across the matching entries rather than taken from the first one.
  const perPlatform = pooling.map((plat) => {
    const dims = Array.isArray(plat.dimensions) ? plat.dimensions : [];
    const pick = (name, matches) => {
      const candidates = dims.filter(matches);
      if (!candidates.length) return null;
      const choice = _selectPeriod(candidates.map((d) => d.period));
      periodChoices.push({
        platformKey: _capabilityBase(plat.platformKey),
        dimension: name,
        period: choice.period,
        alternatePeriods: choice.alternatePeriods,
      });
      // Every entry of the chosen period, not just the first: a dimension may
      // legitimately arrive split over more than one reader row.
      const chosen = candidates.filter((d) => _periodKey(d.period) === choice.period);
      return chosen.reduce((acc, d) => acc.concat(d.buckets || []), []);
    };
    const genderBuckets = pick('gender', (d) => d.dimension === 'gender');
    const ageBuckets = pick('age', (d) => d.dimension === 'age');
    const segBuckets = pick('segments', (d) => d.dimension === 'segments' || d.dimension === 'audience_segments');
    const changeBuckets = pick('audienceChange', (d) => d.dimension === 'audienceChange' || d.dimension === 'audience_change');
    const toBuckets = (buckets) => (buckets ? buckets.map((b) => ({ bucket: b.bucket, pct: b.pct, listeners: b.listeners })) : []);
    return {
      platformKey: plat.platformKey,
      gender: toBuckets(genderBuckets),
      age: toBuckets(ageBuckets),
      segments: toBuckets(segBuckets),
      audienceChange: changeBuckets ? changeBuckets.map((b) => ({ bucket: b.bucket, pct: null, listeners: b.listeners })) : [],
    };
  });

  const mergedGender = _mergeDemographicBuckets(perPlatform.map((p) => p.gender).filter((a) => a.length));
  const mergedAge = _mergeDemographicBuckets(perPlatform.map((p) => p.age).filter((a) => a.length));
  const mergedSegments = _mergeDemographicBuckets(perPlatform.map((p) => p.segments).filter((a) => a.length));
  const mergedAudienceChange = _mergeChangeCounts(perPlatform.map((p) => p.audienceChange).filter((a) => a.length));

  const contributingBases = Array.from(new Set(pooling.map((p) => _capabilityBase(p.platformKey)))).sort();

  periodChoices.sort((a, b) => (a.platformKey < b.platformKey ? -1 : a.platformKey > b.platformKey ? 1
    : a.dimension < b.dimension ? -1 : a.dimension > b.dimension ? 1 : 0));

  return {
    gender: mergedGender,
    age: mergedAge,
    segments: mergedSegments,
    audienceChange: mergedAudienceChange,
    contributingPlatforms: contributingBases,
    capturedAt: pooling[0] ? (pooling[0].capturedAt || null) : null,
    // WHICH WINDOW EACH CONTRIBUTION IS. One entry per (platform, dimension)
    // that contributed, naming the pooled period and every period that was
    // present and declined. A 12-month split that loses to a 28-day one is
    // named here; it is never silently absent.
    periods: periodChoices,
  };
}

// ---------------------------------------------------------------------------
// Geo pooling — DIVERGENCE NOTE: BOTH twins implement a cross-platform geo
// merge and they AGREE on the math (plain per-country/city listener SUM
// across platforms and windows — no listener-weighting, since these are
// already absolute counts, not shares):
//   - discography-adapter.js _adaptAudienceGeo (:1207-1313): merges the
//     LATEST window per platform, summing listeners for countries/cities that
//     share the same normalized name.
//   - trends-audience-trends.js _geoTopShift (:23-71): merges ACROSS windows
//     (grouped by captured_at) for the rank-shift trend, also a plain sum per
//     country per window — same accumulation rule, just applied per-window
//     instead of once on the latest window.
// This port follows the discography-adapter.js latest-window merge (the one
// D1 targets — trend-over-time rank-shift stays a trends-hub/D4 concern, not
// part of the pooled snapshot VM). No divergence to reconcile for geo.
// ---------------------------------------------------------------------------

function _poolGeo(geoVM) {
  if (!geoVM || !geoVM.available) return null;
  const plats = Array.isArray(geoVM.platforms) ? geoVM.platforms : [];
  const pooling = plats.filter((p) => _getCap(p.platformKey).geoCountry !== false || _getCap(p.platformKey).geoCity !== false);
  if (!pooling.length) return null;

  const countriesAll = [];
  const citiesAll = [];
  const countrySources = new Set();
  const citySources = new Set();
  /** @type {{platformKey: string, scope: string, period: string, alternatePeriods: string[]}[]} */
  const periodChoices = [];

  for (const p of pooling) {
    const base = _capabilityBase(p.platformKey);
    const allScopes = Array.isArray(p.scopes) ? p.scopes : [];
    // PERIOD-SCOPED (post-052). This loop used to walk EVERY scope entry, which
    // meant a platform reporting the same country under two analytics windows
    // had both pushed into `countriesAll` and then SUMMED by the country map
    // below — 7-day listeners added to 28-day listeners, producing a total that
    // describes no window. One period per (platform, scope) now, chosen by the
    // documented order, and the losing windows are named on `periods[]`.
    const scopes = [];
    for (const scopeName of ['country', 'city']) {
      const candidates = allScopes.filter((s) => s.scope === scopeName);
      if (!candidates.length) continue;
      const choice = _selectPeriod(candidates.map((s) => s.period));
      periodChoices.push({
        platformKey: base,
        scope: scopeName,
        period: choice.period,
        alternatePeriods: choice.alternatePeriods,
      });
      for (const s of candidates) {
        if (_periodKey(s.period) === choice.period) scopes.push(s);
      }
    }
    let hasCountry = false;
    let hasCity = false;
    for (const scope of scopes) {
      if (scope.scope === 'country') {
        for (const e of (scope.entries || [])) {
          const name = e.name || e.code || '';
          if (e.listeners == null) continue;
          if (/^ZIP3-/i.test(name)) continue; // ZIP3 pseudo-country guard (mirrors the adapter's Fix 6 split)
          countriesAll.push({ name, code: e.code || null, listeners: Number(e.listeners) });
          hasCountry = true;
        }
      } else if (scope.scope === 'city') {
        for (const e of (scope.entries || [])) {
          if (e.listeners == null) continue;
          citiesAll.push({ name: e.name || '', region: e.region || null, code: e.code || null, listeners: Number(e.listeners) });
          hasCity = true;
        }
      }
    }
    if (hasCountry) countrySources.add(base);
    if (hasCity) citySources.add(base);
  }

  if (!countriesAll.length && !citiesAll.length) return null;

  // S9 final-QA P1-3 — POOL BY COUNTRY IDENTITY, NOT BY THE NAME STRING.
  //
  // This map used to key on `c.name.toLowerCase()`. Platforms do not agree on
  // what the name field holds: Amazon writes the ISO-2 code as both code and
  // name (code='US', name='US'), Apple writes ISO-3 with a full display name
  // (code='USA', name='United States'), Spotify writes proper names only. Two
  // rows for ONE country therefore hashed to two different keys and were
  // pooled as two countries — the Report's geography table ranked "United
  // States 15,217" and "US 1,256" as separate places, and every share
  // percentage derived from that total was wrong by construction.
  //
  // The MERGE ITSELF IS UNCHANGED. Summing listeners across platforms is what
  // pooling has always meant here and it was never the defect; only the
  // identity the sums are grouped by was. A row whose country cannot be
  // resolved keeps its normalized name as the key — unrecognised is not the
  // same as absent, and it is neither dropped nor guessed at.
  //
  // The display name is canonicalised at the same moment, and for the same
  // reason it matters downstream: the pooled rows feed the world map, whose
  // shapes are keyed by these names, so "US" and "United States" must resolve
  // to ONE spelling as well as one row.
  const countryMap = new Map();
  for (const c of countriesAll) {
    const iso2 = iso2Of(c);
    const key = iso2 || String(c.name || '').toLowerCase().trim();
    if (!key) continue;
    if (!countryMap.has(key)) {
      countryMap.set(key, {
        ...c,
        code: iso2 || c.code || null,
        name: iso2 ? displayName(iso2, c.name) : c.name,
      });
    } else {
      countryMap.get(key).listeners += c.listeners;
    }
  }
  const countries = Array.from(countryMap.values()).sort((a, b) => (b.listeners || 0) - (a.listeners || 0));

  const cityMap = new Map();
  for (const c of citiesAll) {
    const key = `${String(c.name || '').toLowerCase().trim()}|${String(c.region || '').toLowerCase().trim()}`;
    if (!cityMap.has(key)) cityMap.set(key, { ...c });
    else cityMap.get(key).listeners += c.listeners;
  }
  const cities = Array.from(cityMap.values()).sort((a, b) => (b.listeners || 0) - (a.listeners || 0));

  return {
    countries,
    cities,
    countrySources: Array.from(countrySources).sort(),
    citySources: Array.from(citySources).sort(),
    // WHICH WINDOW EACH CONTRIBUTION IS — see the demographics twin. One entry
    // per (platform, scope) present in the read, naming the pooled period and
    // every period declined. Sorted so the disclosure is stable.
    periods: periodChoices.sort((a, b) => (a.platformKey < b.platformKey ? -1 : a.platformKey > b.platformKey ? 1
      : a.scope < b.scope ? -1 : a.scope > b.scope ? 1 : 0)),
  };
}

// Pool discovery/sources across platforms. sourcesVM is the shape
// loadSources() returns ({ platforms:[{platformKey,segments:[{source,pct}]}] }).
// There is no client-side twin for discovery pooling today (neither adapter
// pools sources cross-platform — discography-adapter's shapeDiscovery and
// trends-audience-trends's rows are both per-platform-only), so this is NEW
// behavior, not a port. Segments are merged by summing each platform's
// contribution weighted by its own reported pct (a straight pct average
// across platforms — sources carry no listener counts to weight by, unlike
// demographics). Kept simple and honest: equal-weight average per source key.
function _poolSources(sourcesVM) {
  const plats = Array.isArray(sourcesVM && sourcesVM.platforms) ? sourcesVM.platforms : [];
  if (!plats.length) return null;

  const acc = new Map();
  for (const plat of plats) {
    const segments = Array.isArray(plat.segments) ? plat.segments : [];
    for (const seg of segments) {
      if (!acc.has(seg.source)) acc.set(seg.source, { source: seg.source, sum: 0, n: 0 });
      const entry = acc.get(seg.source);
      if (seg.pct != null) { entry.sum += Number(seg.pct); entry.n += 1; }
    }
  }
  if (!acc.size) return null;
  const segments = Array.from(acc.values())
    .map((e) => ({ source: e.source, pct: e.n > 0 ? Math.round((e.sum / e.n) * 10) / 10 : null }))
    .sort((a, b) => (b.pct || 0) - (a.pct || 0));

  return {
    segments,
    contributingPlatforms: plats.map((p) => _capabilityBase(p.platformKey)).sort(),
  };
}

// ── S7 D5 — capability map ──────────────────────────────────────────────────
//
// Three honest states per platform × dimension (never conflated — wave
// verification item 2):
//   'available'              — CAPABILITY says the platform provides this
//                               dimension AND we have at least one row.
//   'not-provided-by-platform' — CAPABILITY says the platform structurally
//                               never reports this dimension (e.g. Amazon
//                               demographics). Showing this as "not captured
//                               yet" would imply a future scrape could fix it,
//                               which is false — the platform's API/DOM simply
//                               doesn't expose it.
//   'not-captured-yet'       — CAPABILITY says the platform CAN provide this
//                               dimension, the platform IS connected
//                               (daily_snapshots has a row), but no rows exist
//                               in the dimension's table yet (a fetch hasn't
//                               landed, or failed silently). This is the
//                               transient-empty state the D5 ruling warns must
//                               never be misreported as "not provided".
// A platform that is not connected at all (no daily_snapshots row) is simply
// omitted from the map — there is nothing to report a state for.
function _buildCapabilityMap(db, accountId, demographicsVM, geoVM) {
  if (!db || !accountId) return { platforms: [] };

  const connectedRows = db.prepare(`
    SELECT DISTINCT platform_key FROM daily_snapshots WHERE account_id = ?
  `).all(accountId);
  const connectedBases = Array.from(new Set(connectedRows.map((r) => _capabilityBase(r.platform_key)))).sort();
  if (!connectedBases.length) return { platforms: [] };

  const demogHave = new Set(
    (demographicsVM && demographicsVM.available ? demographicsVM.platforms : [])
      .map((p) => _capabilityBase(p.platformKey))
  );
  const geoCountryHave = new Set();
  const geoCityHave = new Set();
  for (const p of (geoVM && geoVM.available ? geoVM.platforms : [])) {
    const base = _capabilityBase(p.platformKey);
    for (const scope of (Array.isArray(p.scopes) ? p.scopes : [])) {
      if (scope.scope === 'country' && (scope.entries || []).some((e) => e.listeners != null)) geoCountryHave.add(base);
      if (scope.scope === 'city' && (scope.entries || []).some((e) => e.listeners != null)) geoCityHave.add(base);
    }
  }

  function _dimState(base, capValue, haveSet) {
    if (capValue === false) return 'not-provided-by-platform';
    // capValue is true / 'partial' / 'us-only' — the platform CAN provide it.
    return haveSet.has(base) ? 'available' : 'not-captured-yet';
  }

  const platforms = connectedBases.map((base) => {
    const cap = CAPABILITY[base] || { demographics: true, geoCountry: true, geoCity: true };
    return {
      platformKey: base,
      demographics: _dimState(base, cap.demographics, demogHave),
      geoCountry: _dimState(base, cap.geoCountry, geoCountryHave),
      geoCity: _dimState(base, cap.geoCity, geoCityHave),
      // Partial/us-only coverage is real coverage (state 'available' once rows
      // exist) but the renderer needs the caveat to label it honestly.
      geoCountryPartial: cap.geoCountry === 'partial' || cap.geoCountry === 'us-only',
      geoCityPartial: cap.geoCity === 'partial' || cap.geoCity === 'us-only',
    };
  });

  return { platforms };
}

const EMPTY_POOLED = Object.freeze({
  available: false,
  demographics: null,
  geo: null,
  discovery: null,
  capability: Object.freeze({ platforms: Object.freeze([]) }),
});

/**
 * loadPooled(accountId, opts?) → PooledAudienceVM
 *
 * Cross-platform pooled audience view — the server-side home for the merge
 * math that used to live twice in the renderer (S7 D1). Computes once per
 * load (not on every repaint/sort-toggle/tab-switch the way the client-side
 * version did).
 *
 * Shape:
 * {
 *   available: boolean,
 *   demographics: null | { gender, age, segments, audienceChange, contributingPlatforms, capturedAt,
 *                          periods: [{ platformKey, dimension, period, alternatePeriods }] },
 *   geo:          null | { countries, cities, countrySources, citySources,
 *                          periods: [{ platformKey, scope, period, alternatePeriods }] },
 *   discovery:    null | { segments, contributingPlatforms },
 *   capability: { platforms: [{ platformKey, demographics, geoCountry, geoCity, geoCountryPartial, geoCityPartial }] }
 * }
 *
 * `available` is true when ANY of demographics/geo/discovery pooled. The
 * capability map is ALWAYS computed (even when nothing pooled yet) so the D2
 * matrix-first layout has something honest to render before any dimension
 * has data.
 *
 * opts is accepted for API symmetry (e.g. a future scope) but is currently
 * unused — pooling is always artist-level, matching the source read models.
 *
 * @param {string} accountId
 * @param {object} [_opts]
 * @returns {object}
 */
function loadPooled(accountId, _opts) {
  if (!accountId) return { ...EMPTY_POOLED };
  const db = tryDb();
  if (!db) return { ...EMPTY_POOLED };
  // 2026-09-25 optimize-16 w2a1 (u26): the Audience screen's raw readings leg,
  // opt-in so every other caller's response is byte-identical (see
  // loadAudienceReadings below). It rides on `pooled` because the
  // AUDIENCE_LOAD handler returns exactly demographics / geo / pooled, and the
  // IPC contract is not this unit's to change.
  const withReadings = !!(_opts && _opts.readings === true);

  const demographicsVM = loadAudienceDemographics(accountId);
  const geoVM = loadAudienceGeo(accountId);

  let sourcesVM = null;
  try {
    // Lazy require (sources-read-model) to avoid a hard circular-import
    // coupling at module-load time — mirrors the discography-adapter's
    // Promise.all-of-two-channels pattern, done in-process here instead of
    // over two IPC round-trips.
    const { loadSources } = require('./sources-read-model');
    sourcesVM = loadSources(accountId);
  } catch (_) {
    sourcesVM = null;
  }

  const demographics = _poolDemographics(demographicsVM);
  const geo = _poolGeo(geoVM);
  const discovery = _poolSources(sourcesVM);
  const capability = _buildCapabilityMap(db, accountId, demographicsVM, geoVM);

  const out = {
    available: !!(demographics || geo || discovery),
    demographics,
    geo,
    discovery,
    capability,
  };
  if (withReadings) out.readings = loadAudienceReadings(accountId, _opts);
  return out;
}

// ── 2026-09-25 optimize-16 w2a1 (u26) — THE AUDIENCE READINGS LEG ───────────
//
// loadAudienceReadings(accountId, opts?) → the raw per-account readings the
// Audience screen judges with the ONE Rule W / usual / jump / timing twins
// (renderer adapters/_shared/usual.js + passport.js), exactly as the weekly
// brief judges them in the main process (weekly-brief-read-model.js reads the
// same columns: followers + followers_source + scraped_at, per platform).
//
//   {
//     anchor: 'YYYY-MM-DD' | null,  // the artist's newest audience reading day
//     lookbackDays, postDays,
//     accounts: [{ platformKey, basePlatform, username, persona, personaPrimary, enabled }],
//     series:   [{ platformKey, basePlatform,
//                  points: [{ date, at, followers, source, displayed,
//                             monthlyListeners, listeners, window, origin }] }],
//     posts:    [{ id, platformKey, publishedAt, type, caption,
//                  figure: { n, noun, asOf } | null }],
//     zip:      [{ platformKey, period, capturedAt, captures,
//                  areas: [{ zip, value }] }],   // Pandora plays by US ZIP3
//     songs:    [{ releaseId, title, platformKey, period, captures: [{ capturedAt, countries }],
//                  latest, shown: { capturedAt, rows: [{ code, name, value }] } }],
//   }
//
// Raw, not despiked (the history read's despike is a chart convenience; Rule
// W and usual work on what was captured). `window` is the stored
// payload.window_label (null = not recorded — never guessed); `origin` the
// stored payload.source ('workbook-backfill' = a spreadsheet import). A NULL
// cell stays null; nothing is coerced to 0. Posts carry their newest figure:
// views where the platform reported views, else likes (a stored 0 views on a
// Facebook photo is "not reported", §4.2, so likes are used there).
// Read-only SELECTs; no clock.

const READINGS_LOOKBACK_DAYS = 400;
const READINGS_POST_DAYS = 200;
const READINGS_CAPTION_MAX = 140;

function _dayMinus(day, n) {
  const t = Date.parse(`${String(day).slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t)) return null;
  return new Date(t - n * 86400000).toISOString().slice(0, 10);
}

function _payload(s) {
  try {
    const v = JSON.parse(s || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch (_) {
    return {};
  }
}

function _numOrNull(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function _clipCaption(text) {
  const s = String(text == null ? '' : text).replace(/\s+/g, ' ').trim();
  if (!s) return null;
  const chars = Array.from(s);
  return chars.length > READINGS_CAPTION_MAX ? `${chars.slice(0, READINGS_CAPTION_MAX - 1).join('')}…` : s;
}

function loadAudienceReadings(accountId, _opts) {
  const out = {
    anchor: null,
    lookbackDays: READINGS_LOOKBACK_DAYS,
    postDays: READINGS_POST_DAYS,
    accounts: [],
    series: [],
    posts: [],
    zip: [],
    songs: [],
  };
  if (!accountId) return out;
  const db = tryDb();
  if (!db) return out;
  const all = (sql, ...params) => {
    try { return db.prepare(sql).all(...params); } catch (_) { return []; }
  };
  const one = (sql, ...params) => {
    try { return db.prepare(sql).get(...params) || null; } catch (_) { return null; }
  };

  const personas = new Map(all('SELECT id, name, is_primary FROM personas WHERE account_id = ?', accountId)
    .map((p) => [p.id, { name: p.name == null ? null : String(p.name), primary: !!p.is_primary }]));
  out.accounts = all(`SELECT platform_key, base_platform, username, persona_id, enabled
                        FROM account_platforms WHERE account_id = ? ORDER BY platform_key`, accountId)
    .map((r) => {
      const persona = personas.get(r.persona_id) || null;
      return {
        platformKey: String(r.platform_key),
        basePlatform: r.base_platform ? String(r.base_platform) : getBasePlatform(String(r.platform_key)),
        username: r.username == null ? null : String(r.username),
        persona: persona ? persona.name : null,
        personaPrimary: persona ? persona.primary : null,
        enabled: r.enabled == null ? true : !!r.enabled,
      };
    });

  const newest = one('SELECT MAX(snapshot_date) AS d FROM daily_snapshots WHERE account_id = ?', accountId);
  const anchor = newest && newest.d ? String(newest.d).slice(0, 10) : null;
  out.anchor = anchor;
  if (!anchor) return out;

  const since = _dayMinus(anchor, READINGS_LOOKBACK_DAYS);
  const rows = all(`SELECT platform_key, base_platform, snapshot_date, scraped_at, followers, followers_source,
                           followers_displayed, monthly_listeners, listeners, payload_json,
                           ${correctedCol(db)} AS corrected_metrics,
                           ${IMPORT_PROVENANCE.approxSeamSql(db, 'daily_snapshots')} AS approx_metrics,
                           ${IMPORT_PROVENANCE.importedSql('daily_snapshots')} AS imported
                      FROM ${snapshotsFrom(db)}
                     WHERE account_id = ? AND snapshot_date >= ?
                     ORDER BY platform_key, snapshot_date ASC`, accountId, since);
  const byKey = new Map();
  for (const r of rows) {
    const key = String(r.platform_key);
    if (!byKey.has(key)) {
      byKey.set(key, {
        platformKey: key,
        basePlatform: r.base_platform ? String(r.base_platform) : getBasePlatform(key),
        points: [],
      });
    }
    const p = _payload(r.payload_json);
    // FU-IMPORT F2/F3 (rev 1): a history-import reading is source 'imported' (its
    // own family in audienceChange, so a capture is never measured against it),
    // has no capture instant (at: null — its stamp is the day it describes), and
    // names every metric the file only knew as a K/M figure (or a fraction) in
    // approxMetrics; a rounded followers figure also carries approx: true.
    const approx = typeof r.approx_metrics === 'string' && r.approx_metrics ? r.approx_metrics : null;
    const followersApprox = !!approx && approx.split(',').includes('followers');
    const imported = !!r.imported;
    byKey.get(key).points.push({
      date: String(r.snapshot_date).slice(0, 10),
      at: imported || r.scraped_at == null ? null : String(r.scraped_at),
      followers: _numOrNull(r.followers),
      source: imported ? 'imported'
        : (typeof r.followers_source === 'string' && r.followers_source ? r.followers_source : null),
      ...(followersApprox ? { approx: true } : {}),
      displayed: _numOrNull(r.followers_displayed),
      monthlyListeners: _numOrNull(r.monthly_listeners),
      listeners: _numOrNull(r.listeners),
      window: typeof p.window_label === 'string' && p.window_label.trim() ? p.window_label.trim() : null,
      origin: typeof p.source === 'string' && p.source.trim() ? p.source.trim() : null,
      // D18: which of this cell's columns carry an active value correction.
      ...(isCorrected(r, 'followers', 'monthly_listeners', 'listeners') ? { correctedMetrics: String(r.corrected_metrics) } : {}),
      ...(approx ? { approxMetrics: approx } : {}),
    });
  }
  out.series = Array.from(byKey.values());

  // Pandora's US ZIP3 areas (the rows loadAudienceGeo strips from the country
  // scope, AUD-ZIP3). The shaper stores the STREAMS metric here
  // (electron/capture/shapers/pandora.js 'zip3'), so they are plays by area,
  // never listeners. The latest capture of EACH stored period, kept apart:
  // two windows are never merged into one list.
  const zipRows = all(`SELECT platform_key, captured_at, period, name, listeners
                         FROM audience_geo
                        WHERE account_id = ? AND scope = 'country' AND name LIKE 'ZIP3-%'
                        ORDER BY platform_key, period, captured_at`, accountId);
  const zipBy = new Map();
  for (const r of zipRows) {
    const k = `${r.platform_key}|${r.period == null ? '' : r.period}`;
    if (!zipBy.has(k)) {
      zipBy.set(k, { platformKey: String(r.platform_key), period: r.period == null ? null : String(r.period), rows: [] });
    }
    zipBy.get(k).rows.push(r);
  }
  out.zip = Array.from(zipBy.values()).map((z) => {
    const dates = Array.from(new Set(z.rows.map((r) => String(r.captured_at)))).sort();
    const latest = dates[dates.length - 1];
    const areas = z.rows.filter((r) => String(r.captured_at) === latest)
      .map((r) => ({ zip: String(r.name).replace(/^ZIP3-/i, ''), value: _numOrNull(r.listeners) }))
      .filter((x) => x.value != null)
      .sort((x, y) => (y.value - x.value) || (x.zip < y.zip ? -1 : 1));
    return { platformKey: z.platformKey, period: z.period, capturedAt: latest, captures: dates.length, areas };
  });

  // Per-song countries (release_geo, the "By song" view of Where). Per song,
  // platform and stored period: every capture's country count, and the rows
  // of ONE capture — the latest whose list is at least half as long as the
  // longest this song ever returned. A capture that lists only 2 of a song's
  // 50 countries is a partial read, not a collapse; the screen says which
  // capture it shows and why (`shown` vs `latest`).
  const songRows = all(`SELECT rg.release_id AS release_id, r.title AS title, rg.platform_key AS platform_key,
                               rg.captured_at AS captured_at, rg.period AS period, rg.code AS code,
                               rg.name AS name, rg.listeners AS listeners
                          FROM release_geo rg JOIN releases r ON r.id = rg.release_id
                         WHERE rg.account_id = ? AND rg.scope = 'country'
                         ORDER BY rg.release_id, rg.platform_key, rg.period, rg.captured_at`, accountId);
  const songBy = new Map();
  for (const r of songRows) {
    if (r.name && /^ZIP3-/i.test(String(r.name))) continue;
    const v = _numOrNull(r.listeners);
    if (v == null) continue;
    const k = `${r.release_id}|${r.platform_key}|${r.period == null ? '' : r.period}`;
    if (!songBy.has(k)) {
      songBy.set(k, {
        releaseId: String(r.release_id), title: r.title == null ? null : String(r.title),
        platformKey: String(r.platform_key), period: r.period == null ? null : String(r.period), caps: new Map(),
      });
    }
    const s = songBy.get(k);
    const at = String(r.captured_at).slice(0, 10);
    if (!s.caps.has(at)) s.caps.set(at, []);
    s.caps.get(at).push({ code: r.code == null || r.code === '' ? null : String(r.code), name: r.name == null ? null : String(r.name), value: v });
  }
  out.songs = Array.from(songBy.values()).map((s) => {
    const dates = Array.from(s.caps.keys()).sort();
    const counts = dates.map((d) => ({ capturedAt: d, countries: s.caps.get(d).length }));
    const most = Math.max(...counts.map((c) => c.countries));
    let shown = dates[dates.length - 1];
    for (let i = dates.length - 1; i >= 0; i -= 1) {
      if (s.caps.get(dates[i]).length * 2 >= most) { shown = dates[i]; break; }
    }
    const rows = s.caps.get(shown).slice().sort((a, b) => (b.value - a.value) || String(a.name).localeCompare(String(b.name)));
    return {
      releaseId: s.releaseId, title: s.title, platformKey: s.platformKey, period: s.period,
      captures: counts, latest: counts[counts.length - 1], shown: { capturedAt: shown, rows },
    };
  }).sort((a, b) => (b.shown.rows.reduce((n, x) => n + x.value, 0) - a.shown.rows.reduce((n, x) => n + x.value, 0))
    || String(a.title).localeCompare(String(b.title)));

  const postSince = _dayMinus(anchor, READINGS_POST_DAYS);
  const posts = all(`SELECT id, platform_key, base_platform, post_type, caption, title, published_at,
                             json_extract(payload_json, '$.cover') AS cover_url
                       FROM posts
                      WHERE account_id = ? AND deleted_at IS NULL
                        AND published_at IS NOT NULL AND published_at >= ?
                      ORDER BY published_at ASC`, accountId, postSince);
  const figures = new Map();
  if (posts.length) {
    for (const f of all(`SELECT m.post_id AS post_id, m.captured_at AS captured_at, m.views AS views, m.likes AS likes
                           FROM post_metric_points m
                           JOIN (SELECT pm.post_id AS pid, MAX(pm.captured_at) AS mc
                                   FROM post_metric_points pm
                                   JOIN posts pp ON pp.id = pm.post_id
                                  WHERE pp.account_id = ? AND pp.deleted_at IS NULL
                                    AND pp.published_at IS NOT NULL AND pp.published_at >= ?
                                  GROUP BY pm.post_id) last
                             ON last.pid = m.post_id AND last.mc = m.captured_at`, accountId, postSince)) {
      figures.set(Number(f.post_id), f);
    }
  }
  out.posts = posts.map((p) => {
    const f = figures.get(Number(p.id)) || null;
    const base = String(p.base_platform || getBasePlatform(String(p.platform_key)) || '').toLowerCase();
    const type = p.post_type == null ? null : String(p.post_type).toLowerCase();
    const views = f ? _numOrNull(f.views) : null;
    const likes = f ? _numOrNull(f.likes) : null;
    const photoZero = base === 'facebook' && views === 0 && (type === 'photo' || type === 'image');
    let figure = null;
    if (f && views != null && !photoZero) figure = { n: views, noun: views === 1 ? 'view' : 'views', asOf: String(f.captured_at).slice(0, 10) };
    else if (f && likes != null) figure = { n: likes, noun: likes === 1 ? 'like' : 'likes', asOf: String(f.captured_at).slice(0, 10) };
    return {
      id: Number(p.id),
      platformKey: String(p.platform_key),
      publishedAt: String(p.published_at),
      type,
      caption: _clipCaption(p.caption || p.title),
      figure,
      // Same media:cover proxy source (payload_json.cover) as post-history/
      // dashboard/surge/drivers read models — an http(s) CDN URL or null.
      cover: typeof p.cover_url === 'string' && /^https?:\/\//.test(p.cover_url) ? p.cover_url : null,
    };
  });
  return out;
}

module.exports = {
  loadAudienceDemographics,
  loadAudienceGeo,
  loadReleaseGeo,
  loadReleaseGeoAll,
  loadPooled,
  loadAudienceReadings,
};
