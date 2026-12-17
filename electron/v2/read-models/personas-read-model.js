'use strict';

// D18 corrections seam: daily_snapshots is read RAW here by design — MAX(snapshot_date) per platform — a date, never a value (allow-list: tests/opt-b5b-corrected-everywhere.test.js).

const { snapshotsFrom, correctedCol, isCorrected } = require('./_effective-snapshots'); // 1.6 B5 corrections seam

// Personas read model (3.5 rewrite, Stage 2). SQLite-native: reads the
// `personas` table and joins `account_platforms.persona_id` to surface each
// persona's platform accounts. Personas are a SOCIAL-ONLY layer over the
// compound-account model — streaming/releases stay artist-level, so this model
// never touches releases.
//
// Tolerates a stale/missing SQLite read replica: returns a frozen EMPTY when the
// DB never bootstrapped, matching the house read-model convention.

const { tryDb } = require('../db/helpers/db-safe');
const { reachReading } = require('./reach');
// FU-IMPORT import2: a K/M (rounded) imported latest reading reads ≈, never exact
// (approxSeamSql on the same alias as snapshotsFrom, so a corrected cell is exact).
const { IMPORT_PROVENANCE } = require('../import/history/preview');

// Immutable empty VM so a no-DB path can't be mutated by a caller and never
// leaks a shared array across requests.
const EMPTY = Object.freeze({ personas: Object.freeze([]) });


// DISP-4: base-aware reach (mirrors the dashboard's reachValue) — streaming
// bases (Spotify, Apple, Pandora, Amazon) report audience as monthly_listeners,
// NOT followers, so the old followers-first pick under-counted them (Spotify
// showed followers 2,017 instead of the dashboard's 2,776 monthly listeners).
// Presence over truthiness: a genuine 0 stays 0; a snapshot with no usable
// metric at all stays null so the renderer shows an honest em-dash.
function _reachReading(row, basePlatform) {
  if (!row) return null;
  if (row.followers == null && row.monthly_listeners == null && row.listeners == null) return null;
  return reachReading(basePlatform || row.base_platform || null, row.followers, row.monthly_listeners, row.listeners);
}

// FU-IMPORT import2: is the reach figure a rounded imported cell? 'subscribers' is
// the followers column on YouTube.
function _reachApprox(row, reading) {
  if (!row || !reading || !row.imported || typeof row.approx_metrics !== 'string') return false;
  const col = reading.measure === 'subscribers' ? 'followers' : reading.measure;
  return row.approx_metrics.split(',').includes(col);
}

// Parse followers_source out of a snapshot's payload_json. The provenance
// ('manual'|'graph'|'dom'…) is not a discrete column — it lives in the
// normalized scrape payload (same as the dashboard card). Tolerate legacy /
// malformed rows by returning null.
function _followersSource(payloadJson) {
  if (!payloadJson) return null;
  try {
    const parsed = JSON.parse(payloadJson);
    return typeof parsed.followers_source === 'string' ? parsed.followers_source : null;
  } catch (_) {
    return null;
  }
}

/**
 * loadPersonas(accountId) →
 *   { personas: [{ id, name, isPrimary, platformCount,
 *                  platforms: [{ platformKey, basePlatform, username,
 *                                followers, followersSource }] }] }
 *
 * Primary persona first, then alphabetical by name. Platforms are the enabled
 * account_platforms rows assigned to each persona (persona_id match), each
 * carrying its LATEST daily_snapshot follower count + provenance so a persona
 * row can show a follower number ('manual'/graph/dom) or an honest em-dash when
 * no snapshot exists yet (followers === null). Returns a frozen EMPTY when
 * SQLite is unavailable. The accountId is validated at the handler boundary.
 */
function loadPersonas(accountId) {
  const db = tryDb();
  if (!db) return { ...EMPTY };

  const personaRows = db.prepare(`
    SELECT id, name, is_primary
    FROM personas
    WHERE account_id = ?
    ORDER BY is_primary DESC, name COLLATE NOCASE ASC
  `).all(accountId);

  // Pull all enabled platform accounts for this artist in one query, then
  // bucket by persona_id in JS. Only enabled platforms are surfaced.
  // 2026-10-01 (personas redesign): the rows in NO persona come back too, as
  // `unassigned`, so Settings can name the accounts no persona filter reaches.
  // They still count for the artist total (All personas).
  const allRows = db.prepare(`
    SELECT persona_id, platform_key, base_platform, username
    FROM account_platforms
    WHERE account_id = ? AND enabled = 1
    ORDER BY base_platform ASC, platform_key ASC
  `).all(accountId);
  const knownPersona = new Set(personaRows.map((p) => p.id));
  const platformRows = allRows.filter((r) => r.persona_id != null && knownPersona.has(r.persona_id));
  const looseRows = allRows.filter((r) => r.persona_id == null || !knownPersona.has(r.persona_id));
  if (personaRows.length === 0 && looseRows.length === 0) return { personas: [], unassigned: [] };

  // Latest snapshot per platform_key for this account (same MAX(snapshot_date)
  // anchoring as the dashboard read model). We pull payload_json for the
  // followers_source provenance. One grouped query, joined in JS by platform_key.
  const snapRows = db.prepare(`
    SELECT s.platform_key,
           s.followers, s.monthly_listeners, s.listeners,
           s.payload_json, ${correctedCol(db, 's')} AS corrected_metrics${IMPORT_PROVENANCE.available(db)
    ? `,
           ${IMPORT_PROVENANCE.approxSeamSql(db, 's')} AS approx_metrics,
           ${IMPORT_PROVENANCE.importedSql('s')} AS imported` : ''}
    FROM ${snapshotsFrom(db, 's')}
    JOIN (
      SELECT platform_key, MAX(snapshot_date) AS d
      FROM daily_snapshots WHERE account_id = ? GROUP BY platform_key
    ) m ON m.platform_key = s.platform_key AND m.d = s.snapshot_date
    WHERE s.account_id = ?
  `).all(accountId, accountId);
  const snapByPlatform = new Map();
  for (const r of snapRows) snapByPlatform.set(r.platform_key, r);

  const toPlatform = (r) => {
    const snap = snapByPlatform.get(r.platform_key) || null;
    const reading = _reachReading(snap, r.base_platform);
    return {
      platformKey: r.platform_key,
      basePlatform: r.base_platform,
      username: r.username || '',
      // null when this platform has no snapshot yet → renderer shows an em-dash.
      followers: reading ? reading.value : null,
      // FU-IMPORT import2: the figure is a rounded imported cell (≈); only present when true.
      ...(_reachApprox(snap, reading) ? { approx: true } : {}),
      followersSource: snap ? ((src) => (src === 'rounded' && isCorrected(snap, 'followers') ? 'manual' : src))(_followersSource(snap.payload_json)) : null,
    };
  };
  const byPersona = new Map();
  for (const r of platformRows) {
    if (!byPersona.has(r.persona_id)) byPersona.set(r.persona_id, []);
    byPersona.get(r.persona_id).push(toPlatform(r));
  }
  const unassigned = looseRows.map(toPlatform);

  const personas = personaRows.map((p) => {
    const platforms = byPersona.get(p.id) || [];
    // Persona-level follower total = sum of its platforms' latest follower
    // counts. null (em-dash) when NO platform has a snapshot; a partial set sums
    // only the platforms that do have one (honest, never fabricated).
    let followers = null;
    let approx = false; // a sum with one ≈ term is ≈ (FU-IMPORT import2)
    for (const pf of platforms) {
      if (pf.followers != null) {
        followers = (followers || 0) + pf.followers;
        if (pf.approx) approx = true;
      }
    }
    return {
      id: p.id,
      name: p.name,
      isPrimary: p.is_primary === 1,
      platformCount: platforms.length,
      followers,
      ...(approx ? { approx: true } : {}),
      platforms,
    };
  });

  return { personas, unassigned };
}

module.exports = { loadPersonas, EMPTY };
