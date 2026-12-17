'use strict';

// SHARED HELPER — deliberately NOT trailer code.
// This module used to live in src/scrapers/ and moved here so the desktop
// collector "trailer" boundary can be enforced: the trailer (and anything
// else) may import shared code, but nothing outside the trailer may import
// src/scrapers/**. It therefore survives the removal of desktop-side
// collection. The leading underscore in the filename is historical — kept so
// `git log --follow` and the DEEP-045 paper trail stay legible.
// Boundary test: tests/collector-import-boundary.test.js.

// Shared integer coercion for the TikTok scrapers (DEEP-045).
//
// Before this module there were five divergent _safeInt copies:
//   - tiktok.js / electron/tiktok/client.js used Number(v) and passed floats
//     through unchanged (_safeInt(1.7) === 1.7) — a non-integer metric leak.
//   - tiktok-posts.js / post-refresh.js / tiktok-comments.js used parseInt
//     (truncating), but coerced absent metrics to 0.
//
// This is the single canonical helper for those five call sites. It is
// distinct from src/utils/normalize.js safeInt(): that one understands
// K/M/B suffixes for DOM-scraped display strings, whereas TikTok's JSON
// fields are already plain integers/strings, so the heavier parser is not
// needed here.
//
// Contract (HARD-018 honesty): a metric that is ABSENT stays null — we never
// fabricate a 0. A metric that is PRESENT is truncated to an integer via
// Math.trunc (no float pass-through, no rounding).
//   _safeInt(1.7)        -> 1
//   _safeInt('4723456')  -> 4723456
//   _safeInt('1234.9')   -> 1234
//   _safeInt(null)       -> null
//   _safeInt(undefined)  -> null
//   _safeInt('')         -> null
//   _safeInt('abc')      -> null
function _safeInt(val) {
  if (val == null || val === '') return null;
  const n = typeof val === 'string' ? parseFloat(val) : Number(val);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

module.exports = { _safeInt };
