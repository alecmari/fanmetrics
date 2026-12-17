'use strict';

// The ONE definition of "what calendar day is this Date on" for everything that
// names or interprets a dated file in the profile.
//
// FIX-154 (west-of-UTC hole): snapshot/comment filenames are stamped with the
// LOCAL date (electron/store/analytics-store.js -> _localDateKey), so anything
// that compares a timestamp against those filenames MUST land on the same
// calendar. `String(iso).slice(0, 10)` is the UTC date, and west of UTC the two
// disagree for the whole local evening — an import completing at 19:00 US
// Central stamps a baseline one local day AHEAD of the files the scraper writes
// minutes later, which made those files permanently un-importable.
//
// This module deliberately has NO `require('electron')` so the Electron-agnostic
// import layer can share the exact implementation the store writers use.
// `electron/store/shared/paths.js` re-exports it as `_localDateKey`.
//
// DST: getFullYear/getMonth/getDate are wall-clock field reads in the host's
// zone, so they are correct across both DST transitions by construction. On a
// spring-forward day the 02:00 hour simply does not occur and the date fields
// are unaffected; on a fall-back day the repeated hour maps to the same local
// date twice, which is what a day-granular key should do. No offset arithmetic
// is performed here, so there is no interval for a transition to skew.

/**
 * Return `YYYY-MM-DD` for a Date in LOCAL time.
 * @param {Date} d
 * @returns {string}
 */
function localDateKey(d) {
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

/**
 * Local-date key for an ISO/parseable timestamp string. Returns null when the
 * stamp is absent or unparseable, so callers can distinguish "no signal" from
 * a real date rather than inventing one.
 * @param {string} stamp
 * @returns {string|null}
 */
function localDateKeyFromStamp(stamp) {
  const ms = Date.parse(stamp || '');
  if (!Number.isFinite(ms)) return null;
  return localDateKey(new Date(ms));
}

module.exports = { localDateKey, localDateKeyFromStamp };
