'use strict';

const { exceedsModZ, floorDiv } = require('../stats.js');

const {
  BASELINE_WINDOW,
  DIRECTIONS,
  TIERS,
  dayGaps,
  makeCandidate,
  microsString,
  robustBaseline,
  weeklySamples,
} = require('./shared.js');

/**
 * mad-rate-outlier: a gauge whose rate of change breaks from its own recent
 * behaviour. Median/MAD rather than mean/SD because one scraping glitch drags
 * an SD enough to mask itself; the modified z-score (`stats.exceedsModZ`) is
 * decided by exact BigInt cross-multiplication, never a float.
 *
 * A sample is the rate between consecutive points, per DAY of actual gap, so
 * irregular capture days stay comparable. Rolling-window gauges (e.g. 28-day
 * monthly listeners) are first reduced to one sample per Monday-keyed week:
 * their day-over-day moves are not independent readings.
 */

const DETECTOR_ID = 'mad-rate-outlier';

/** Flag when modified z > 3.5 (in tenths), the Iglewicz-Hoaglin default. */
const MOD_Z_THRESHOLD_TENTHS = 35n;

/**
 * Modified z a sample must exceed (in tenths: 10.0, roughly fifteen of the
 * series' own spreads) before a sustained run may notify. Below it the run
 * stays a badge.
 */
const EXTREME_MOD_Z_TENTHS = 100n;

/** Run length at which a sustained excursion may become notify-worthy. */
const NOTIFY_RUN_LENGTH = 3;

/**
 * The samples a series is tested on: every captured day for a gauge, one per
 * Monday-keyed week (its last capture) for a rolling-window gauge.
 *
 * @param {import('./shared.js').Series} series
 * @returns {{day: string, value: bigint, source: string}[]|null} null = not tested
 */
function samplesFor(series) {
  if (series.windowType === 'gauge') return series.points;
  if (series.windowType === 'rolling') return weeklySamples(series.points);
  return null;
}

/**
 * @param {import('./shared.js').Series[]} seriesList
 * @returns {object[]} candidates, unordered
 */
function run(seriesList) {
  const candidates = [];

  for (let s = 0; s < seriesList.length; s += 1) {
    const series = seriesList[s];
    const points = samplesFor(series);
    if (points === null || points.length < 2) continue;
    const rolling = series.windowType === 'rolling';

    const gaps = dayGaps(points);

    // rates[i] is the sample for the pair (points[i], points[i + 1]); the
    // offset is kept explicit below rather than folded into the index, because
    // an off-by-one here silently shifts every window by a day.
    /** @type {bigint[]} */
    const rates = new Array(gaps.length);
    for (let g = 0; g < gaps.length; g += 1) {
      rates[g] = floorDiv(points[g + 1].value - points[g].value, gaps[g]);
    }

    let runLength = 0;
    let runDirection = null;
    let runNotified = false;
    const resetRun = () => {
      runLength = 0;
      runDirection = null;
      runNotified = false;
    };

    for (let i = 1; i < points.length; i += 1) {
      const rate = rates[i - 1];

      // Trailing baseline of DISJOINT pairs, nearest first (i-2, i-4, ...), at
      // most BASELINE_WINDOW. Adjacent samples share an endpoint, so one bad
      // value would corrupt two baseline samples in opposite directions.
      // Reaching MIN_BASELINE_SAMPLES therefore needs i >= 17 (18 samples);
      // below that, or on a mostly-zero baseline, nothing is emitted.
      /** @type {bigint[]} */
      const baseline = [];
      for (let j = i - 2; j >= 1 && baseline.length < BASELINE_WINDOW; j -= 2) {
        baseline.push(rates[j - 1]);
      }

      const base = robustBaseline(baseline);
      if (!base.usable) {
        resetRun();
        continue;
      }

      const { med, madVal, spread } = base;
      const deviation = rate - med;
      const flagged = deviation !== 0n
        && exceedsModZ(rate, med, spread, MOD_Z_THRESHOLD_TENTHS) === true;

      if (!flagged) {
        resetRun();
        continue;
      }

      const direction = deviation > 0n ? DIRECTIONS.UP : DIRECTIONS.DOWN;
      if (runDirection === direction) {
        runLength += 1;
      } else {
        resetRun();
        runLength = 1;
        runDirection = direction;
      }

      // Run of same-direction flags: 1 -> log, 2+ -> badge. Only the first
      // sample of a 3+ run that is also EXTREME is notify; one story per run.
      let tier = runLength >= 2 ? TIERS.BADGE : TIERS.LOG;
      if (
        runLength >= NOTIFY_RUN_LENGTH &&
        !runNotified &&
        exceedsModZ(rate, med, spread, EXTREME_MOD_Z_TENTHS) === true
      ) {
        tier = TIERS.NOTIFY;
        runNotified = true;
      }

      const evidence = [
        { k: 'rateMicrosPerDay', vMicros: microsString(rate) },
        { k: 'baselineMedianMicros', vMicros: microsString(med) },
        { k: 'baselineMadMicros', vMicros: microsString(madVal) },
        { k: 'baselineSpreadMicros', vMicros: microsString(spread) },
        { k: 'deviationMicros', vMicros: microsString(deviation) },
        { k: 'baselineSampleCount', vMicros: microsString(BigInt(baseline.length)) },
        { k: 'gapDays', vMicros: microsString(gaps[i - 1]) },
        { k: 'runLengthCount', vMicros: microsString(BigInt(runLength)) },
        { k: 'modZThresholdTenths', vMicros: microsString(MOD_Z_THRESHOLD_TENTHS) },
      ];

      candidates.push(
        makeCandidate({
          detectorId: DETECTOR_ID,
          entity: series.entity,
          platform: points[i].source,
          metric: series.metric,
          // A rolling sample is addressed by its WEEK, not the day of the
          // week's latest capture, which moves as more captures land and would
          // re-mint the identity every evaluation.
          start: rolling ? points[i - 1].week : points[i - 1].day,
          end: rolling ? points[i].week : points[i].day,
          direction,
          tier,
          evidence,
        })
      );
    }
  }

  return candidates;
}

module.exports = {
  DETECTOR_ID,
  MOD_Z_THRESHOLD_TENTHS,
  EXTREME_MOD_Z_TENTHS,
  NOTIFY_RUN_LENGTH,
  run,
};
