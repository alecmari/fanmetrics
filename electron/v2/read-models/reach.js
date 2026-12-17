'use strict';

// The base-aware reach value (hardening fix #6). Which base platforms report
// audience as listeners, not followers, is no longer kept here: the one list is
// the platform registry's FOR_ARTISTS_SERVICE_KEYS / isForArtistsService (1.9
// Plan E N3), so the dashboard headline "Total reach", the org-roster reach,
// and the Trends streaming/social routing can never diverge — a new streaming
// platform is added in exactly one place, the registry.
//
// Membership notes (verbatim from the prior duplicated copies):
//   - Streaming bases report audience as monthly_listeners; their `followers`
//     column is frequently 0/absent, so sourcing reach from it produced the
//     V-graph / undercount.
//   - SoundCloud is follower-based and deliberately NOT here.
//   - Pandora IS here: its CSV import writes `listeners` (not followers).
//   - `apple` is accepted alongside `applemusic`; compound `_\d+` suffixes are
//     stripped before the membership check.
// The list itself lives in the platform registry (1.9 Plan E N3):
// FOR_ARTISTS_SERVICE_KEYS / isForArtistsService. This file keeps the
// isStreamingBase name its callers use.
const { isForArtistsService } = require('./presentation/platform-registry');

function isStreamingBase(base) {
  return isForArtistsService(base);
}

// Base-aware audience READING: { value, measure } or null.
//   - streaming base → monthly_listeners ('monthly_listeners'), then listeners
//     ('listeners'). NEVER the spurious followers value.
//   - social base    → followers ('followers', or 'subscribers' on YouTube /
//     YouTube Music; presence over truthiness so a genuine 0 stays 0), then
//     listener metrics as a fallback.
//   - nothing usable → null. A missing reading is NOT a reading of 0
//     (optimize-16 w0-3, 2026-09-25: both artists' Apple rows of Sep 19 hold no
//     metric at all and used to publish a confident "0").
// HARD-029: For streaming bases, a monthly_listeners (or listeners) of <=0 is
// NOT a real audience reading — a streaming artist with a genuine 0 is
// implausible. Such values come from failed Apify scrapes (monthlyListeners:0
// that passed the !=null guard), audience-timeline CSV pre-data rows, or a
// workbook backfill that wrote negatives. Treat <=0 as MISSING so reach falls
// through to the next honest candidate instead of surfacing the bogus 0/-296
// as the Spotify reach value. (Trends already skip ml<=0.)
const SUBSCRIBER_BASES = new Set(['youtube', 'youtubemusic']);

function _finite(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function reachReading(base, followers, monthlyListeners, listeners) {
  const ml = _finite(monthlyListeners);
  const l = _finite(listeners);
  if (isStreamingBase(base)) {
    if (ml != null && ml > 0) return { value: ml, measure: 'monthly_listeners' };
    if (l != null && l > 0) return { value: l, measure: 'listeners' };
    return null;
  }
  const f = _finite(followers);
  if (f != null) {
    const b = String(base || '').replace(/_\d+$/, '');
    return { value: f, measure: SUBSCRIBER_BASES.has(b) ? 'subscribers' : 'followers' };
  }
  if (ml != null) return { value: ml, measure: 'monthly_listeners' };
  if (l != null) return { value: l, measure: 'listeners' };
  return null;
}

// The value alone — a finite number, or null when the row holds no usable
// audience metric (never a fabricated 0).
function reachValue(base, followers, monthlyListeners, listeners) {
  const r = reachReading(base, followers, monthlyListeners, listeners);
  return r ? r.value : null;
}

module.exports = { isStreamingBase, reachReading, reachValue };
