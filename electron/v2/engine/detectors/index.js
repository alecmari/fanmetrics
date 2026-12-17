'use strict';

const { addDays, dayKey, diffDays } = require('../calendar.js');

const {
  DetectorError,
  DETECTOR_ERROR_CODES,
  buildAliasResolver,
  buildSeries,
  compareCandidates,
} = require('./shared.js');
const milestoneLadder = require('./milestone-ladder.js');
const madRateOutlier = require('./mad-rate-outlier.js');
const cusumQuietGainer = require('./cusum-quiet-gainer.js');
const relativeStaleness = require('./relative-staleness.js');

/**
 * The detector layer: runDetectors(evalInput) -> [candidate], a pure function
 * of `{active, assertions, aliases, datasetNow, params}` that never mutates its
 * arguments. A candidate is a dated claim with its supporting numbers -- not a
 * ranked finding (findings.js) and not a notification (fire-once, fatigue and
 * seen-state are per-device and live outside the engine), so every event in the
 * data is emitted every time.
 *
 * Within one evaluation each detector's candidates must be unique at the
 * findings address {detectorId, entity, platform, metric, window, direction,
 * qualifier}, and a window must not move as data is appended (a moving window
 * re-mints identity and loses dismissals):
 *
 *   milestone-ladder    window {previous day, crossing day}; qualifier = rung
 *                       in micros; one per (pair, rung). Frozen.
 *   mad-rate-outlier    window {previous, tested} day (gauge) or Monday week
 *                       (rolling gauge); one per tested sample. Frozen.
 *   cusum-quiet-gainer  window {streak start week, confirming week}; one per
 *                       above-baseline streak. Frozen at the raise.
 *   relative-staleness  window {last capture day, crossing day}; at most one
 *                       per series; disappears when capture resumes.
 *
 * A qualifier must be a PARAMETER of the test, never a measurement.
 *
 * Output is sorted by `shared.compareCandidates`, independent of detector
 * order. `assertions` is validated and threaded but no detector reads it yet:
 * giving it meaning changes `semantic_fp`, so assertion kinds must be specified
 * before use. Aliases and admission already carry the corrections that matter.
 *
 * @param {{active: unknown[], assertions: unknown[], aliases: unknown[],
 *   datasetNow: string|null, params: object}} evalInput
 * @returns {object[]} candidates in the canonical total order
 */
function runDetectors(evalInput) {
  if (
    evalInput === null ||
    typeof evalInput !== 'object' ||
    Array.isArray(evalInput)
  ) {
    throw new DetectorError(DETECTOR_ERROR_CODES.EVAL_INPUT, 'evalInput must be an object');
  }

  const { active, assertions, aliases, datasetNow, params } = evalInput;

  if (!Array.isArray(assertions)) {
    throw new DetectorError(DETECTOR_ERROR_CODES.EVAL_INPUT, 'assertions must be an array');
  }
  if (params !== undefined && (params === null || typeof params !== 'object')) {
    throw new DetectorError(DETECTOR_ERROR_CODES.PARAMS, 'params must be an object when present');
  }
  // dataset-now is null exactly when admission admitted nothing. It is a
  // legal value, not an error; the engine, not this layer, decides whether an
  // empty dataset is a typed refusal.
  if (datasetNow !== null && (typeof datasetNow !== 'string' || dayKey(datasetNow) !== datasetNow)) {
    throw new DetectorError(
      DETECTOR_ERROR_CODES.DATASET_NOW,
      'datasetNow must be a canonical day key or null'
    );
  }

  const resolveEntity = buildAliasResolver(aliases);
  const seriesList = buildSeries(active, resolveEntity);

  /** @type {object[]} */
  const candidates = [];
  for (const candidate of milestoneLadder.run(seriesList, diffDays)) candidates.push(candidate);
  for (const candidate of madRateOutlier.run(seriesList)) candidates.push(candidate);
  for (const candidate of cusumQuietGainer.run(seriesList, diffDays)) candidates.push(candidate);
  if (datasetNow !== null) {
    for (const candidate of relativeStaleness.run(seriesList, datasetNow, addDays, diffDays)) {
      candidates.push(candidate);
    }
  }

  candidates.sort(compareCandidates);
  return candidates;
}


/**
 * Version of the detector RULES (thresholds, baselines, tiering). Bump whenever
 * the same data would produce a different candidate set, so rosters computed
 * under older rules are re-derived (see `electron/v2/findings/boot-pass.js`).
 *
 *   1  original rules (lab-equivalent)
 *   2  trailing baselines and thresholds relative to each series' own scale
 */
const DETECTOR_RULES_VERSION = 2;

/**
 * The instant from which rosters are evaluated under DETECTOR_RULES_VERSION.
 * A publication stamped before it was computed under older rules. It is a
 * constant of the build, not a clock read.
 */
const DETECTOR_RULES_EFFECTIVE_AT = '2026-09-25T00:00:00.000Z';

/** The detector ids, in the order they run. Published so callers can key on them. */
const DETECTOR_IDS = Object.freeze([
  milestoneLadder.DETECTOR_ID,
  madRateOutlier.DETECTOR_ID,
  cusumQuietGainer.DETECTOR_ID,
  relativeStaleness.DETECTOR_ID,
]);

module.exports = {
  DetectorError,
  DETECTOR_ERROR_CODES,
  runDetectors,
  DETECTOR_IDS,
  DETECTOR_RULES_VERSION,
  DETECTOR_RULES_EFFECTIVE_AT,
};
