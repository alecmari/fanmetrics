'use strict';

const { floorDiv } = require('../stats.js');

const {
  BASELINE_WINDOW,
  DIRECTIONS,
  DetectorError,
  DETECTOR_ERROR_CODES,
  MIN_BASELINE_SAMPLES,
  TIERS,
  makeCandidate,
  medianCadenceDays,
  microsString,
  robustBaseline,
  weeklySamples,
} = require('./shared.js');

/**
 * cusum-quiet-gainer: a counter accelerating too gently for any single week to
 * look unusual (e.g. weekly gain moving from +200 to +260 and staying there).
 * mad-rate-outlier cannot see this; the signal is the ACCUMULATION of small
 * same-signed departures, which is what a one-sided upper CUSUM measures:
 *
 *     S_i = max(0, S_{i-1} + (x_i - m - k))     k = spread / 2,  h = 4 * spread
 *
 * x_i is the weekly delta; m and spread come from `shared.robustBaseline` over
 * the trailing BASELINE_WINDOW deltas (MAD, floored at |median| / 10), so k and
 * h scale with the series itself. Weekly samples (one per Monday-keyed week,
 * valued by its last capture) remove weekday seasonality.
 */

const DETECTOR_ID = 'cusum-quiet-gainer';

/**
 * A gap between present weeks longer than this multiple of the median cadence
 * resets S: the delta spanning a collection outage is catch-up, not growth.
 * Relative to cadence so a fortnightly series is judged fortnightly.
 */
const GAP_RESET_MULTIPLIER = 3n;

/** Consecutive tested weeks above h required before raising (stops chatter at h). */
const SUSTAIN_WEEKS = 2;

/** Every delta is normalised to a 7-day rate. */
const DAYS_PER_WEEK = 7n;

/**
 * Whole-day gaps between consecutive present weeks (Monday keys, so always a
 * multiple of 7).
 *
 * @param {{week: string}[]} samples
 * @param {(a: string, b: string) => number|null} diff
 * @returns {bigint[]}
 */
function weekGaps(samples, diff) {
  const gaps = [];
  for (let i = 1; i < samples.length; i += 1) {
    const days = diff(samples[i].week, samples[i - 1].week);
    if (days === null) {
      throw new DetectorError(
        DETECTOR_ERROR_CODES.ROW_SHAPE,
        'series contains week keys the calendar cannot difference'
      );
    }
    gaps.push(BigInt(days));
  }
  return gaps;
}

/**
 * @param {import('./shared.js').Series[]} seriesList
 * @param {(a: string, b: string) => number|null} diffDays injected so the whole
 *   detector stays a pure function of its arguments and the calendar module
 * @returns {object[]} candidates, unordered
 */
function run(seriesList, diffDays) {
  const candidates = [];

  for (let s = 0; s < seriesList.length; s += 1) {
    const series = seriesList[s];
    if (series.windowType !== 'counter') continue;

    const samples = weeklySamples(series.points);
    if (samples.length < MIN_BASELINE_SAMPLES + 2) continue;

    const gaps = weekGaps(samples, diffDays);
    const cadence = medianCadenceDays(gaps);
    if (cadence === null) continue;
    const resetThresholdDays = GAP_RESET_MULTIPLIER * cadence;

    // deltas[i] is the change from samples[i] to samples[i + 1], scaled to a
    // 7-day rate by the actual day gap between the two captures (weekly samples
    // can sit 3 or 11 days apart), so daily- and weekly-captured copies of the
    // same process agree.
    /** @type {bigint[]} */
    const deltas = new Array(gaps.length);
    for (let i = 0; i < gaps.length; i += 1) {
      const captureGap = diffDays(samples[i + 1].day, samples[i].day);
      if (captureGap === null || captureGap <= 0) {
        throw new DetectorError(
          DETECTOR_ERROR_CODES.ROW_SHAPE,
          'series contains capture days the calendar cannot difference'
        );
      }
      deltas[i] = floorDiv((samples[i + 1].value - samples[i].value) * DAYS_PER_WEEK, BigInt(captureGap));
    }

    let cusum = 0n;
    let aboveStreak = 0;
    let runStartWeek = null;

    for (let d = 0; d < deltas.length; d += 1) {
      // A silence long enough to break the process assumption clears the state
      // and forfeits the sample; it does not carry, and it does not test.
      if (gaps[d] > resetThresholdDays) {
        cusum = 0n;
        aboveStreak = 0;
        runStartWeek = null;
        continue;
      }

      // Fewer than MIN_BASELINE_SAMPLES prior deltas: no baseline, no test.
      if (d < MIN_BASELINE_SAMPLES) continue;
      const baseline = deltas.slice(d > BASELINE_WINDOW ? d - BASELINE_WINDOW : 0, d);
      const base = robustBaseline(baseline);
      // No measurable movement (mostly-zero baseline) means no scale to
      // accelerate against: nothing is tested and nothing accumulates.
      if (!base.usable) {
        cusum = 0n;
        aboveStreak = 0;
        runStartWeek = null;
        continue;
      }

      const { med, madVal, spread } = base;
      const slack = floorDiv(spread, 2n);
      const decisionInterval = 4n * spread;

      const next = cusum + (deltas[d] - med - slack);
      cusum = next > 0n ? next : 0n;

      // The streak counts only weeks whose own delta is above baseline.
      // Without the second term one large step saturates S and every flat week
      // after it would count as "sustained".
      if (cusum > decisionInterval && deltas[d] > med) {
        aboveStreak += 1;
        if (aboveStreak === 1) runStartWeek = samples[d].week;
      } else {
        aboveStreak = 0;
        runStartWeek = null;
        continue;
      }

      // Raise once per streak, on the week the sustain requirement is first
      // met. A streak broken by a week at or below baseline (even with S still
      // above h) ends; a later streak is raised again as its own finding. The
      // window {streak start week, confirming week} is fixed by data at or
      // before the raise, so later captures never re-mint its identity.
      if (aboveStreak !== SUSTAIN_WEEKS) continue;

      const current = samples[d + 1];
      // Notify needs a material lift: the confirming delta at least a quarter
      // above the baseline median. A sustained but trivially small shift is a
      // badge.
      const lift = deltas[d] - med;
      const absMed = med < 0n ? -med : med;
      const tier = 4n * lift >= absMed ? TIERS.NOTIFY : TIERS.BADGE;
      candidates.push(
        makeCandidate({
          detectorId: DETECTOR_ID,
          entity: series.entity,
          platform: current.source,
          metric: series.metric,
          start: runStartWeek,
          end: current.week,
          direction: DIRECTIONS.UP,
          tier,
          evidence: [
            { k: 'cusumMicros', vMicros: microsString(cusum) },
            { k: 'decisionIntervalMicros', vMicros: microsString(decisionInterval) },
            { k: 'slackMicros', vMicros: microsString(slack) },
            { k: 'weeklyDeltaMicros', vMicros: microsString(deltas[d]) },
            { k: 'baselineMedianMicros', vMicros: microsString(med) },
            { k: 'baselineMadMicros', vMicros: microsString(madVal) },
            { k: 'baselineSpreadMicros', vMicros: microsString(spread) },
            { k: 'baselineSampleCount', vMicros: microsString(BigInt(baseline.length)) },
            { k: 'nonZeroBaselineCount', vMicros: microsString(BigInt(base.nonZero)) },
            { k: 'sustainedWeeksCount', vMicros: microsString(BigInt(aboveStreak)) },
            { k: 'cadenceDays', vMicros: microsString(cadence) },
          ],
        })
      );
    }
  }

  return candidates;
}

module.exports = {
  DETECTOR_ID,
  GAP_RESET_MULTIPLIER,
  SUSTAIN_WEEKS,
  run,
};
