'use strict';

const {
  DIRECTIONS,
  DetectorError,
  DETECTOR_ERROR_CODES,
  TIERS,
  dayGaps,
  makeCandidate,
  medianCadenceDays,
  microsString,
} = require('./shared.js');

/**
 * relative-staleness: a series gone quiet BY ITS OWN STANDARDS -- silent for
 * more than STALENESS_MULTIPLIER x its median capture gap, so a monthly series
 * is not stale every month and a daily one is caught in days.
 *
 * Measured against dataset-now (the newest admitted event day), never the wall
 * clock, so devices holding equal data agree. The emitted event is the
 * CROSSING, `lastEventDay + threshold + 1` (the gap must exceed the threshold),
 * which does not creep as the dataset ages; a later capture simply stops it
 * being derived. Reads only dates, so it runs on every windowType.
 */

const DETECTOR_ID = 'relative-staleness';

/** Multiplier applied to the median cadence to obtain the silence threshold. */
const STALENESS_MULTIPLIER = 3n;

/**
 * Minimum observed gaps before a cadence is trusted (four captures). A
 * single-capture series has no cadence and is never stale.
 */
const MIN_CADENCE_GAPS = 3;

/**
 * @param {import('./shared.js').Series[]} seriesList
 * @param {string} datasetNow
 * @param {(day: string, n: number) => string|null} addDays
 * @param {(a: string, b: string) => number|null} diffDays
 * @returns {object[]} candidates, unordered
 */
function run(seriesList, datasetNow, addDays, diffDays) {
  const candidates = [];

  for (let s = 0; s < seriesList.length; s += 1) {
    const series = seriesList[s];
    const { points } = series;
    const gaps = dayGaps(points);
    if (gaps.length < MIN_CADENCE_GAPS) continue;

    const cadence = medianCadenceDays(gaps);
    if (cadence === null || cadence <= 0n) continue;

    const thresholdDays = STALENESS_MULTIPLIER * cadence;
    const last = points[points.length - 1];

    const observedGap = diffDays(datasetNow, last.day);
    if (observedGap === null) {
      throw new DetectorError(
        DETECTOR_ERROR_CODES.DATASET_NOW,
        'datasetNow and the series last day are not differenceable'
      );
    }
    const observedGapDays = BigInt(observedGap);
    if (observedGapDays <= thresholdDays) continue;

    // The step is a whole number of days derived from a median of whole-day
    // gaps, so the Number conversion below is exact by construction; the guard
    // exists because addDays refuses anything but a safe integer and a silent
    // null would drop the candidate rather than report the impossibility.
    const stepDays = Number(thresholdDays + 1n);
    if (!Number.isSafeInteger(stepDays)) {
      throw new DetectorError(
        DETECTOR_ERROR_CODES.DATASET_NOW,
        'staleness threshold exceeds the representable day range'
      );
    }
    const crossingDate = addDays(last.day, stepDays);
    if (crossingDate === null) {
      throw new DetectorError(
        DETECTOR_ERROR_CODES.DATASET_NOW,
        'staleness crossing date falls outside the representable calendar range'
      );
    }

    candidates.push(
      makeCandidate({
        detectorId: DETECTOR_ID,
        entity: series.entity,
        platform: last.source,
        metric: series.metric,
        start: last.day,
        end: crossingDate,
        // Staleness is the absence of movement, so it has no direction. Calling
        // it 'down' would imply a decline that nothing in the data supports.
        direction: DIRECTIONS.NONE,
        tier: TIERS.NOTIFY,
        evidence: [
          { k: 'medianCadenceDays', vMicros: microsString(cadence) },
          { k: 'thresholdDays', vMicros: microsString(thresholdDays) },
          { k: 'observedGapDays', vMicros: microsString(observedGapDays) },
          { k: 'cadenceSampleCount', vMicros: microsString(BigInt(gaps.length)) },
          { k: 'lastValueMicros', vMicros: microsString(last.value) },
        ],
      })
    );
  }

  return candidates;
}

module.exports = {
  DETECTOR_ID,
  STALENESS_MULTIPLIER,
  MIN_CADENCE_GAPS,
  run,
};
