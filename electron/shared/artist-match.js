'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Artist-name normalization + account matching (3.6 attribution layer)
// ─────────────────────────────────────────────────────────────────────────────
// The agency's pitching dashboards (Groover / SubmitHub / Daily Playlists) and
// some streaming dashboards host MANY artists behind one login. Collected rows
// must only land under the account they belong to — importing "whatever the
// dashboard showed" attributed other artists' pitches/catalog to whichever
// artist was active in the app (the "none of these are Elias songs" bug).
//
// This module is the single normalization + matching authority used by
// sync-import (and any future ingest) to decide whether a captured artist name
// belongs to a given account.

/**
 * Normalize an artist name for comparison: lowercase, strip diacritics,
 * drop punctuation, collapse whitespace. "Elias Thorne III" → "elias thorne iii".
 * @param {string} s
 * @returns {string}
 */
function normalizeArtistName(s) {
  if (s == null) return '';
  return String(s)
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')   // diacritics
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')      // punctuation → space
    .replace(/\s+/g, ' ')
    .trim();
}

// Generational/ordinal suffixes that fans of the same artist write
// inconsistently across platforms ("Elias Thorne" vs "Elias Thorne III").
const SUFFIX_TOKENS = new Set(['jr', 'sr', 'ii', 'iii', 'iv', 'v', 'official', 'music', 'band', 'the']);

/**
 * Strip leading/trailing filler tokens so "The Elias Thorne Band" ≈ "Elias Thorne".
 * @param {string} normalized
 * @returns {string}
 */
function coreTokens(normalized) {
  const tokens = normalizeArtistName(normalized).split(' ').filter(Boolean);
  while (tokens.length > 1 && SUFFIX_TOKENS.has(tokens[0])) tokens.shift();
  while (tokens.length > 1 && SUFFIX_TOKENS.has(tokens[tokens.length - 1])) tokens.pop();
  return tokens.join(' ');
}

/**
 * Does `candidate` (a captured artist name) plausibly name the same artist as
 * `reference` (an account name / platform username / label)?
 * Exact normalized equality, equality after suffix-stripping, or one being a
 * whole-token prefix of the other ("elias thorne" vs "elias thorne iii").
 * NEVER matches on a bare shared first token ("Elias Thorne" vs "Elias Richter").
 * @param {string} candidate
 * @param {string} reference
 * @returns {boolean}
 */
function namesMatch(candidate, reference) {
  const a = normalizeArtistName(candidate);
  const b = normalizeArtistName(reference);
  if (!a || !b) return false;
  if (a === b) return true;
  const ca = coreTokens(a);
  const cb = coreTokens(b);
  if (ca && ca === cb) return true;
  // Whole-token prefix: every token of the shorter must prefix-align with the
  // longer, and the shorter must have ≥2 tokens (single-token prefixes are too
  // promiscuous) unless the longer only adds suffix tokens.
  const ta = ca.split(' ');
  const tb = cb.split(' ');
  const [short, long] = ta.length <= tb.length ? [ta, tb] : [tb, ta];
  if (short.length >= 1 && long.slice(0, short.length).join(' ') === short.join(' ')) {
    const extra = long.slice(short.length);
    if (short.length >= 2) return true;
    return extra.every((t) => SUFFIX_TOKENS.has(t));
  }
  return false;
}

/**
 * Collect the reference names for an account: its display name plus every
 * platform username/label (handles often ARE the artist name).
 * @param {object} db better-sqlite3-style handle
 * @param {string} accountId
 * @returns {string[]}
 */
function accountReferenceNames(db, accountId) {
  const out = [];
  try {
    const acc = db.prepare('SELECT name FROM accounts WHERE id = ?').get(accountId);
    if (acc && acc.name) out.push(acc.name);
    const rows = db.prepare(
      'SELECT username, label FROM account_platforms WHERE account_id = ?'
    ).all(accountId);
    for (const r of rows) {
      if (r.username) out.push(r.username);
      if (r.label) out.push(r.label);
    }
  } catch (_) { /* read-side helper — never throw */ }
  return out;
}

/**
 * Does a captured artist name belong to this account?
 * @param {object} db
 * @param {string} accountId
 * @param {string} artistName
 * @returns {boolean}
 */
function artistBelongsToAccount(db, accountId, artistName) {
  if (!artistName) return false;
  return accountReferenceNames(db, accountId).some((ref) => namesMatch(artistName, ref));
}

module.exports = {
  normalizeArtistName,
  namesMatch,
  accountReferenceNames,
  artistBelongsToAccount,
};
