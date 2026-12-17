'use strict';

const {
  DIRECTIONS,
  MICROS_PER_UNIT,
  TIERS,
  makeCandidate,
  microsString,
} = require('./shared.js');

/**
 * milestone-ladder: a counter crossing a round number. For each consecutive
 * pair (previous, current) and rung L, `previous < L <= current` is a crossing
 * dated to the current capture (never an interpolated day). Landing exactly on
 * a rung counts once; sitting there does not re-cross it.
 *
 * Rungs are 1, 2.5 and 5 x 10^n units for n >= 2, open-ended, so a series of
 * any size has rungs above it and crossings are scale-invariant. Every rung of
 * a multi-rung step is emitted; the rung is the identity `qualifier` (a test
 * PARAMETER, in micros, same bytes as `thresholdMicros`). Decreases emit
 * nothing: a restated count is not a lost milestone. Fire-once is the caller's.
 */

const DETECTOR_ID = 'milestone-ladder';

/**
 * Rung mantissas in tenths: 10 -> 1x, 25 -> 2.5x, 50 -> 5x a power of ten.
 * Changing these changes `semantic_fp` and the qualifier bytes dismissals key on.
 */
const LADDER_MANTISSA_TENTHS = Object.freeze([10n, 25n, 50n]);

/** The lowest rung, in whole units. Below it nothing is a milestone. */
const MIN_RUNG_UNITS = 100n;

/** No rung below this may notify, in micros (1,000 units). */
const NOTIFY_MIN_RUNG_MICROS = 1_000n * MICROS_PER_UNIT;

/**
 * Notify is relative to the series. A rung >= NOTIFY_MIN_RUNG_MICROS qualifies
 * when it is a decade rung (new order of magnitude) or at least this multiple
 * of the level a year before. The growth clause needs a real year-old reading
 * > 0; otherwise a young release would notify on every early rung. Only the
 * highest qualifying rung of a step notifies; the rest are badges.
 */
const NOTIFY_GROWTH_MULTIPLE = 10n;

/** How far back the reference level is read, in days. */
const REFERENCE_LOOKBACK_DAYS = 365;

/**
 * Every rung L with lo < L <= hi, ascending, each tagged with whether it is a
 * decade rung. Values are micros.
 *
 * @param {bigint} lo
 * @param {bigint} hi
 * @returns {{micros: bigint, decade: boolean}[]}
 */
function rungsBetween(lo, hi) {
  const out = [];
  for (let decade = MIN_RUNG_UNITS * MICROS_PER_UNIT; decade <= hi; decade *= 10n) {
    for (let m = 0; m < LADDER_MANTISSA_TENTHS.length; m += 1) {
      const rung = (decade * LADDER_MANTISSA_TENTHS[m]) / 10n;
      if (lo < rung && rung <= hi) out.push({ micros: rung, decade: m === 0 });
    }
  }
  return out;
}

/**
 * The series' reference level for a crossing at points[i]: the value of the
 * latest point at least REFERENCE_LOOKBACK_DAYS before it, or null when the
 * series has no reading that old.
 *
 * @param {import('./shared.js').Point[]} points
 * @param {number} i
 * @param {(a: string, b: string) => number|null} diffDays
 * @returns {bigint|null}
 */
function referenceLevel(points, i, diffDays) {
  for (let j = i - 1; j >= 0; j -= 1) {
    const age = diffDays(points[i].day, points[j].day);
    if (age !== null && age >= REFERENCE_LOOKBACK_DAYS) return points[j].value;
  }
  return null;
}

/**
 * @param {import('./shared.js').Series[]} seriesList
 * @param {(a: string, b: string) => number|null} diffDays injected, as for cusum
 * @returns {object[]} candidates, unordered (the caller imposes the total order)
 */
function run(seriesList, diffDays) {
  const candidates = [];

  for (let s = 0; s < seriesList.length; s += 1) {
    const series = seriesList[s];
    if (series.windowType !== 'counter') continue;
    const { points } = series;

    for (let i = 1; i < points.length; i += 1) {
      const previous = points[i - 1];
      const current = points[i];
      // A restatement, or a flat day. Either way there is no upward crossing to
      // find, and the loop below would find none, but returning early states
      // the intent rather than leaving it as an emergent property of `<`.
      if (current.value <= previous.value) continue;

      const rungs = rungsBetween(previous.value, current.value);
      if (rungs.length === 0) continue;

      const delta = current.value - previous.value;
      const reference = referenceLevel(points, i, diffDays);
      // The highest rung of this step that qualifies to interrupt, if any.
      let loudest = null;
      for (let r = 0; r < rungs.length; r += 1) {
        const { micros, decade } = rungs[r];
        const grown = reference !== null && reference > 0n && micros >= NOTIFY_GROWTH_MULTIPLE * reference;
        if (micros >= NOTIFY_MIN_RUNG_MICROS && (decade || grown)) loudest = micros;
      }

      for (let r = 0; r < rungs.length; r += 1) {
        const threshold = rungs[r].micros;
        const notify = threshold === loudest;

        candidates.push(
          makeCandidate({
            detectorId: DETECTOR_ID,
            entity: series.entity,
            // The platform label belongs to the observation that produced the
            // event, which is the crossing capture.
            platform: current.source,
            metric: series.metric,
            start: previous.day,
            end: current.day,
            direction: DIRECTIONS.UP,
            // The rung is the identity qualifier: same bytes as the evidence
            // entry below, from the same call, so they cannot drift apart.
            qualifier: microsString(threshold),
            tier: notify ? TIERS.NOTIFY : TIERS.BADGE,
            evidence: [
              { k: 'thresholdMicros', vMicros: microsString(threshold) },
              { k: 'previousValueMicros', vMicros: microsString(previous.value) },
              { k: 'currentValueMicros', vMicros: microsString(current.value) },
              { k: 'deltaMicros', vMicros: microsString(delta) },
            ],
          })
        );
      }
    }
  }

  return candidates;
}

module.exports = {
  DETECTOR_ID,
  LADDER_MANTISSA_TENTHS,
  MIN_RUNG_UNITS,
  NOTIFY_MIN_RUNG_MICROS,
  NOTIFY_GROWTH_MULTIPLE,
  REFERENCE_LOOKBACK_DAYS,
  rungsBetween,
  run,
};
