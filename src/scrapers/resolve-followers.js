'use strict';

// TRAILER SEAM — desktop-side collection.
// This module is part of the desktop collector "trailer": it is bolted on, not
// welded in, and is REMOVED WHOLESALE when server-side collection lands.
// Replaced by: Supabase Vault token custody + pg_cron refresh + server-side
// collectors, reached only through the versioned HTTP client.
// Rule: docs/alpha/INTERNAL-OPERATIONAL-PLAN.md (Trailer Contract, seam markers).

// Resolve a follower count from a set of candidate fields WITHOUT fabricating a
// zero (hardening plan, Stage 1 / fix #1).
//
// The legacy idiom `meta.a || meta.b || 0` silently turns a drifted or absent
// meta shape into `followers: 0`. Post-normalize that 0 defaults to the
// `rounded` source tier and can clobber a real stored count via
// choosePreferredEntry. This helper distinguishes:
//   - a value we genuinely could NOT resolve  -> { value: null, known: false }
//     (the caller emits followers:null + followers_source:'unknown', mirroring
//      the Twitch null/'unknown' pattern in src/scrapers/twitch.js)
//   - a legitimately reported value, INCLUDING an explicit 0 for a brand-new
//     account -> { value: <n>, known: true }
//
// Note: this is for API-shaped numeric counts (numbers or plain numeric
// strings). It deliberately does NOT expand "13K"/"1.2M" abbreviations — that
// is the CSV importer's job (electron/csv-import). An unparseable string here
// (e.g. "13K") is treated as unknown rather than mis-parsed.

function toFiniteCount(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string') {
    // Strip thousands separators / surrounding whitespace (incl. NBSP via \s).
    const cleaned = v.replace(/[\s,]/g, '');
    if (cleaned === '') return null;
    const n = Number(cleaned);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

function resolveFollowerCount(candidates) {
  for (const c of candidates) {
    const n = toFiniteCount(c);
    if (n !== null) return { value: n, known: true };
  }
  return { value: null, known: false };
}

module.exports = { resolveFollowerCount, toFiniteCount };
