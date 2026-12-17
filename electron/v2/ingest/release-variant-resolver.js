'use strict';

const { getDbSafe } = require('../db/helpers/db-safe');
const { normalizeReleaseTitle } = require('../db/helpers/release-title');

// Variant-title resolution for scraper/import ingest paths.
//
// Platforms label the SAME recording inconsistently: YouTube Music's Top-songs
// shelf says "Quill Of The 44's" where Spotify (and YT's own full playlist) say
// "Quill Of The 44's - Live". Title-keyed identity then mints a duplicate
// release. This resolver decides — BEFORE a new release row would be created —
// whether an incoming { title, album } is a known-suffix variant of an existing
// release for the account.
//
// Match rule (deliberately conservative — a wrong merge is worse than a dup):
//   1. The incoming normalized title has NO exact canonical/alias match (the
//      caller's upsert would handle those already).
//   2. An existing release's normalized title equals the incoming one after
//      stripping a recognized trailing variant suffix from EITHER side
//      ("live", "remaster(ed) [year]", "single version", "radio edit").
//   3. The incoming ALBUM agrees with the candidate's album context (its group
//      parent title, or album names seen in its metric-point payloads):
//      normalized equality or containment either way ("inspiration" agrees with
//      "inspiration live"). No album info → NO match: a studio re-recording of
//      an old live title must not silently merge.
//   4. Exactly ONE candidate agrees. Ambiguity → no match.
//
// Returns { releaseId, canonicalKey, title, aliasNorm } or null.

const VARIANT_SUFFIX_RE = /\s+(live|remastered(?: \d{4})?|remaster(?: \d{4})?|single version|radio edit)$/;

function _stripVariant(norm) {
  return String(norm || '').replace(VARIANT_SUFFIX_RE, '').trim();
}

function _parsePayload(json) {
  if (!json) return {};
  try { return JSON.parse(json) || {}; } catch (_) { return {}; }
}

// Does the incoming album name agree with a candidate context name?
function _albumsAgree(a, b) {
  if (!a || !b) return false;
  return a === b || a.includes(b) || b.includes(a);
}

// Collect the album-context names for one release: its group parent's title
// plus any album evidence in its metric-point payloads (payload.album from the
// YT Music / SoundCloud scrapers, payload.pandora_release_title from CSVs).
function _albumContexts(db, accountId, releaseId) {
  const out = new Set();
  const parent = db.prepare(`
    SELECT r2.title AS t
      FROM release_tracks rt
      JOIN releases r2 ON r2.id = rt.release_id
     WHERE r2.account_id = ?
       AND json_extract(rt.payload_json, '$.member_release_id') = ?
     LIMIT 1
  `).get(accountId, releaseId);
  if (parent && parent.t) out.add(normalizeReleaseTitle(parent.t));

  const points = db.prepare(
    'SELECT payload_json FROM release_metric_points WHERE release_id = ? AND payload_json IS NOT NULL LIMIT 50'
  ).all(releaseId);
  for (const p of points) {
    const payload = _parsePayload(p.payload_json);
    if (typeof payload.album === 'string' && payload.album.trim()) {
      out.add(normalizeReleaseTitle(payload.album));
    }
    const prt = payload.pandora_release_title;
    for (const name of Array.isArray(prt) ? prt : (prt != null ? [prt] : [])) {
      if (typeof name === 'string' && name.trim()) out.add(normalizeReleaseTitle(name));
    }
  }
  out.delete('');
  return [...out];
}

/**
 * resolveVariantTarget({ accountId, title, album }) →
 *   { releaseId, canonicalKey, title, aliasNorm } | null
 *
 * Null whenever SQLite is unavailable, the title already matches exactly (by
 * canonical key or recorded alias), no suffix-variant candidate exists, the
 * incoming row carries no album, or more than one candidate agrees.
 */
function resolveVariantTarget({ accountId, title, album } = {}) {
  const db = getDbSafe();
  if (!db || !accountId || !title) return null;

  const normIn = normalizeReleaseTitle(title);
  if (!normIn) return null;
  const albumIn = normalizeReleaseTitle(album);
  if (!albumIn) return null; // no album evidence → never variant-match

  // Exact canonical-key or alias hit → the regular upsert path handles it.
  const exact = db.prepare(
    'SELECT 1 FROM releases WHERE account_id = ? AND canonical_key = ? LIMIT 1'
  ).get(accountId, `title:${normIn}`);
  if (exact) return null;
  const aliased = db.prepare(`
    SELECT 1 FROM releases r
     WHERE r.account_id = ?
       AND EXISTS (
         SELECT 1 FROM json_each(json_extract(r.payload_json, '$.titleAliases'))
          WHERE json_each.value = ?
       )
     LIMIT 1
  `).get(accountId, normIn);
  if (aliased) return null;

  const strippedIn = _stripVariant(normIn);
  if (!strippedIn) return null;

  const rows = db.prepare(
    'SELECT id, title, canonical_key, payload_json FROM releases WHERE account_id = ?'
  ).all(accountId);

  const agreeing = [];
  for (const r of rows) {
    const payload = _parsePayload(r.payload_json);
    if (payload.grouping === 'manual') continue; // group parents are not songs
    const normEx = normalizeReleaseTitle(r.title);
    if (!normEx || normEx === normIn) continue;
    if (_stripVariant(normEx) !== strippedIn) continue;
    const contexts = _albumContexts(db, accountId, r.id);
    if (contexts.some((c) => _albumsAgree(albumIn, c))) {
      agreeing.push(r);
      if (agreeing.length > 1) return null; // ambiguous → never guess
    }
  }
  if (agreeing.length !== 1) return null;

  const match = agreeing[0];
  return {
    releaseId: match.id,
    canonicalKey: match.canonical_key,
    title: match.title,
    aliasNorm: normIn,
  };
}

module.exports = { resolveVariantTarget, _stripVariant };
