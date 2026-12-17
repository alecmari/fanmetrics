'use strict';

// Shared cover-art matching logic — the SINGLE source of truth for deciding
// whether an iTunes/Apple Search API candidate is the SAME recording as a
// local release. Used by:
//   - scripts/itunes-artwork-backfill.js (the manual backfill script)
//   - electron/covers/auto-cover.js (owner-approved automatic lookup, "B")
//
// Pure functions only — no DB, no network, no Electron. This is what makes it
// safely unit-testable without a fake fetch touching anything but the caller.

const { normalizeReleaseTitle } = require('../v2/db/helpers/release-title');

// ── artist matching ─────────────────────────────────────────────────────────

// Strip feature/collaboration credits so "Delia Marsh feat. Someone", "Delia
// Marsh with Band", "Delia Marsh & Others" and "Delia Marsh x Producer" all
// reduce to the same primary-artist identity as "Delia Marsh".
const CREDIT_SPLIT_RE = /\s+(?:feat\.?|featuring|ft\.?|with|&|\band\b|\bx\b)\s+/i;

function primaryArtist(name) {
  const s = String(name || '').trim();
  if (!s) return '';
  const cut = s.split(CREDIT_SPLIT_RE)[0];
  return cut.trim();
}

function normalizeArtistKey(name) {
  return String(primaryArtist(name) || '')
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function artistsMatch(a, b) {
  const ka = normalizeArtistKey(a);
  const kb = normalizeArtistKey(b);
  return !!ka && !!kb && ka === kb;
}

// ── title / version-word matching ───────────────────────────────────────────

// Words that mark a DIFFERENT version of the same underlying recording. A
// version word must match SYMMETRICALLY — present (or absent) on both sides —
// so "September" never matches "September (Remix)", but "September (Live)"
// matches "September - Live" regardless of which side used parentheses.
const VERSION_WORDS = [
  'remix', 'live', 'acoustic', 'deluxe', 'clean', 'explicit',
  'radio edit', 'radio', 'edit', 'version',
];

function extractVersionWords(title) {
  const norm = normalizeReleaseTitle(title); // lowercased, punctuation collapsed
  const found = new Set();
  for (const w of VERSION_WORDS) {
    const re = new RegExp(`(^|\\s)${w.replace(/\s+/g, '\\s+')}(\\s|$)`);
    if (re.test(` ${norm} `)) found.add(w);
  }
  return found;
}

function baseTitleKey(title) {
  let norm = normalizeReleaseTitle(title);
  for (const w of VERSION_WORDS) {
    norm = norm.replace(new RegExp(`\\b${w.replace(/\s+/g, '\\s+')}\\b`, 'g'), ' ');
  }
  return norm.replace(/\s+/g, ' ').trim();
}

function sameSet(a, b) {
  if (a.size !== b.size) return false;
  for (const v of a) if (!b.has(v)) return false;
  return true;
}

// Exact title match INCLUDING version words matching both ways: the base
// title (with feature credits and version words stripped) must be identical,
// AND the set of version words present must be identical on both sides.
function titlesMatch(a, b) {
  const baseA = baseTitleKey(a);
  const baseB = baseTitleKey(b);
  if (!baseA || !baseA.length || baseA !== baseB) return false;
  return sameSet(extractVersionWords(a), extractVersionWords(b));
}

// ── release-type (single vs album) ──────────────────────────────────────────

// Never cross a single with an album: a local 'single' release only matches a
// candidate collection that is itself a single/EP-shaped entity, and a local
// 'album' only matches a real album collection.
function isSingleishCollectionName(collectionName) {
  return /-\s*(single|ep)\s*$/i.test(String(collectionName || ''));
}

function releaseTypesCompatible(localReleaseType, candidateIsSingleish) {
  const t = String(localReleaseType || '').toLowerCase();
  if (t === 'single') return candidateIsSingleish;
  if (t === 'album') return !candidateIsSingleish;
  return true; // unknown local type: don't block on this signal alone
}

// ── ISRC ─────────────────────────────────────────────────────────────────────

function isrcsMatch(a, b) {
  const sa = String(a || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  const sb = String(b || '').replace(/[^A-Za-z0-9]/g, '').toUpperCase();
  return !!sa && !!sb && sa === sb;
}

/**
 * Score how well one iTunes candidate track/collection matches a local
 * release. Returns { signals, reasons, typeOk } where `signals` counts each
 * INDEPENDENT confirming signal:
 *   - exact primary-artist match
 *   - exact title match (version words both ways)
 *   - ISRC match (when the release has one)
 *   - single/album type compatibility (only counted when the local release
 *     has a known type AND the candidate resolves one — a non-block, not a
 *     free point)
 *
 * @param {object} release  { title, releaseType, isrc? }
 * @param {object} candidate  { artistName, trackName|collectionName, isrc?, collectionName? }
 */
function scoreCandidate(release, candidate) {
  const reasons = [];
  let signals = 0;

  const artistOk = artistsMatch(release.artistName, candidate.artistName);
  if (artistOk) { signals++; reasons.push('artist'); }

  const candidateTitle = candidate.trackName || candidate.collectionName || '';
  const titleOk = titlesMatch(release.title, candidateTitle);
  if (titleOk) { signals++; reasons.push('title'); }

  let isrcOk = false;
  if (release.isrc && candidate.isrc) {
    isrcOk = isrcsMatch(release.isrc, candidate.isrc);
    if (isrcOk) { signals++; reasons.push('isrc'); }
  }

  const candidateIsSingleish = isSingleishCollectionName(candidate.collectionName || candidateTitle);
  const typeOk = releaseTypesCompatible(release.releaseType, candidateIsSingleish);
  if (typeOk && release.releaseType) { signals++; reasons.push('type'); }

  return {
    signals, reasons,
    artistOk, titleOk, isrcOk, typeOk,
    blocked: !artistOk || !titleOk || !typeOk, // a hard mismatch on any of these disqualifies the candidate outright
  };
}

module.exports = {
  VERSION_WORDS,
  primaryArtist,
  normalizeArtistKey,
  artistsMatch,
  extractVersionWords,
  baseTitleKey,
  titlesMatch,
  isSingleishCollectionName,
  releaseTypesCompatible,
  isrcsMatch,
  scoreCandidate,
};
