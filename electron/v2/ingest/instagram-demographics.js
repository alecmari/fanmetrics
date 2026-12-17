'use strict';

// Audience demographics + geo ingest bridge (generic, envelope-shape-driven).
//
// Any scraper that emits the following keys on its raw result envelope triggers
// this ingest path (IG-PROV-1 / SHARED-7 — "demographics/geo rows source:'api'"):
//
//   rawResult.demographics_source  === 'api'
//   rawResult.demographics          = { age: {…}, gender: {…} }   (optional)
//   rawResult.geo                   = { countries: [{code, name, listeners}…],
//                                       cities: [{name, listeners}…] }  (optional)
//
// The module writes those fields into the shared audience_demographics /
// audience_geo SQLite tables with source='api', using the platform's own
// platform_key (passed via opts.platformKey, defaulting to 'instagram' for
// backward compatibility).  This makes the ingest path reusable for Facebook,
// TikTok, or any future Track-B connector that adopts the same envelope shape
// without platform-name special-casing in scraper-runner.
//
// Pattern mirrors youtubemusic-discography.js / soundcloud-discography.js:
//   - Called from scraper-runner.js after saveAnalyticsData succeeds, in a
//     try/catch so a demographics failure never fails the scrape run.
//   - Idempotent: upsertAudienceDemographic / upsertAudienceGeo both use
//     UNIQUE-keyed ON CONFLICT DO UPDATE, so re-running produces the same row
//     count (latest-wins, not duplicate).
//   - Never throws to the caller.
//
// capturedAt defaults to the envelope's scraped_at (or now) to align with the
// snapshot row so read-model joins by captured_at date work correctly.

const { upsertAudienceDemographic, upsertAudienceGeo } = require('../write-models/audience');

// Default platform key retained for backward compat; callers may override via
// opts.platformKey so non-IG connectors write to their own platform_key.
const DEFAULT_PLATFORM_KEY = 'instagram';
const SOURCE = 'api';

// ── Helpers ───────────────────────────────────────────────────────────────────

/**
 * Expand a demographics map like { age: { '18-24': 24, '25-34': 41 }, gender: {…} }
 * into individual { dimension, bucket, pct } rows for upsertAudienceDemographic.
 *
 * @param {object} demographics - shape from mapIgDemographics
 * @returns {{ dimension: string, bucket: string, pct: number }[]}
 */
function _expandDemographics(demographics) {
  const rows = [];
  if (!demographics || typeof demographics !== 'object') return rows;
  for (const [dimension, bucketMap] of Object.entries(demographics)) {
    if (!bucketMap || typeof bucketMap !== 'object') continue;
    for (const [bucket, pct] of Object.entries(bucketMap)) {
      if (!bucket) continue;
      rows.push({ dimension: String(dimension), bucket: String(bucket), pct: typeof pct === 'number' ? pct : null });
    }
  }
  return rows;
}

/**
 * Expand a geo shape like { countries: [{code, name, listeners}], cities: [{name, listeners}] }
 * into individual rows for upsertAudienceGeo.
 *
 * @param {{ countries: Array, cities: Array }} geo - shape from mapIgDemographics
 * @returns {{ scope: string, code: string|null, name: string, region: string|null, listeners: number|null }[]}
 */
function _expandGeo(geo) {
  const rows = [];
  if (!geo || typeof geo !== 'object') return rows;
  for (const c of (Array.isArray(geo.countries) ? geo.countries : [])) {
    if (!c || !c.code) continue;
    rows.push({
      scope: 'country',
      code: String(c.code),
      name: String(c.name || c.code),
      region: null,
      listeners: typeof c.listeners === 'number' ? c.listeners : null,
    });
  }
  for (const c of (Array.isArray(geo.cities) ? geo.cities : [])) {
    if (!c || !c.name) continue;
    rows.push({
      scope: 'city',
      code: null,
      name: String(c.name),
      region: c.region ? String(c.region) : null,
      listeners: typeof c.listeners === 'number' ? c.listeners : null,
    });
  }
  return rows;
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Ingest the demographics/geo fields from a raw scrape envelope into the
 * audience_demographics + audience_geo tables with source='api'.
 *
 * Generic by envelope shape: any connector that emits
 *   { demographics_source: 'api', demographics: {…}, geo: {…} }
 * can use this function.  Pass opts.platformKey to write rows under the
 * connector's own platform key (defaults to 'instagram' for backward compat).
 *
 * Called from scraper-runner.js after saveAnalyticsData succeeds, inside a
 * try/catch — never throws to the caller.
 *
 * @param {string} accountId       - UUID of the owning account
 * @param {object} rawResult       - the raw scrape envelope
 * @param {object} [opts]
 * @param {string} [opts.platformKey]          - platform key for the DB rows (default 'instagram')
 * @param {string} [opts.capturedAt]           - ISO timestamp; defaults to rawResult.scraped_at or now()
 * @param {Function} [opts._upsertDemographic] - injectable for tests (default: real fn)
 * @param {Function} [opts._upsertGeo]         - injectable for tests (default: real fn)
 * @returns {{ ok: boolean, demographics: number, geo: number } | { ok: false, skipped: true }}
 */
function ingestInstagramDemographics(accountId, rawResult, opts) {
  if (!accountId || !rawResult || rawResult.demographics_source !== SOURCE) {
    return { ok: false, skipped: true };
  }

  const demographics = rawResult.demographics;
  const geo = rawResult.geo;
  if (!demographics && !geo) {
    return { ok: false, skipped: true };
  }

  const platformKey = (opts && opts.platformKey) || DEFAULT_PLATFORM_KEY;
  const capturedAt = (opts && opts.capturedAt)
    || rawResult.scraped_at
    || new Date().toISOString();

  const upsertDemographic = (opts && opts._upsertDemographic) || upsertAudienceDemographic;
  const upsertGeo = (opts && opts._upsertGeo) || upsertAudienceGeo;

  let demoCount = 0;
  let geoCount = 0;

  for (const row of _expandDemographics(demographics)) {
    const res = upsertDemographic({
      accountId,
      platformKey,
      capturedAt,
      period: null,
      dimension: row.dimension,
      bucket: row.bucket,
      pct: row.pct,
      listeners: null, // pct is derived from counts; raw totals not stored here
      source: SOURCE,
    });
    if (res && res.ok) demoCount++;
  }

  for (const row of _expandGeo(geo)) {
    const res = upsertGeo({
      accountId,
      platformKey,
      capturedAt,
      period: null,
      scope: row.scope,
      code: row.code,
      name: row.name,
      region: row.region,
      listeners: row.listeners,
      source: SOURCE,
    });
    if (res && res.ok) geoCount++;
  }

  return { ok: true, demographics: demoCount, geo: geoCount };
}

module.exports = { ingestInstagramDemographics, _expandDemographics, _expandGeo };
