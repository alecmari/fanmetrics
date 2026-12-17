// source-labels.js — one place that names Apple Music's TWO sources apart.
//
//   'applemusic' = Apple Music for Artists weekly MONTHLY LISTENERS (imported)
//   'apple'      = 28-day STREAMS (captured)
//
// The platform registry folds both into one service (apple → applemusic) for
// de-duplication, which is right for "which service" questions and wrong for
// "what does this number count". Labelling code uses this helper so a listener
// count is never called streams. Labelling only: no data is merged or changed.
// (renderer/social/overlays/accounts-history.js METRIC_WORDS keeps the same
// distinction per metric; this is the per-platform-key counterpart.)

const LABELS = Object.freeze({
  applemusic: Object.freeze({
    full: 'Apple Music · monthly listeners (weekly)',
    short: 'Apple Music listeners',
    metric: 'monthly listeners',
  }),
  apple: Object.freeze({
    full: 'Apple Music · streams (28 days)',
    short: 'Apple Music streams',
    metric: 'streams',
  }),
});

/** appleSourceKey(key) → 'apple' | 'applemusic' | null (case/_N suffix tolerant; never folded). */
export function appleSourceKey(key) {
  const k = String(key == null ? '' : key).trim().toLowerCase().replace(/_\d+$/, '');
  return k === 'apple' || k === 'applemusic' ? k : null;
}

/** isAppleSource(key) → true for either Apple Music source key. */
export function isAppleSource(key) { return appleSourceKey(key) !== null; }

/**
 * sourceLabel(key, { short }) → the distinct Apple Music label, or null for any
 * other key (callers keep their own name for those).
 */
export function sourceLabel(key, { short = false } = {}) {
  const k = appleSourceKey(key);
  return k ? (short ? LABELS[k].short : LABELS[k].full) : null;
}

/** sourceMetricWord(key) → 'monthly listeners' | 'streams' | null. */
export function sourceMetricWord(key) {
  const k = appleSourceKey(key);
  return k ? LABELS[k].metric : null;
}
