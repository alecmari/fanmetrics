'use strict';

const { Buffer } = require('node:buffer');

const { rowId: canonicalRowId } = require('../canonical.js');
const { dayKey, diffDays, weekStart } = require('../calendar.js');
const { floorDiv, mad, median, sortAsc } = require('../stats.js');

/**
 * Shared substrate for the detector layer. A detector is a pure function of
 * `{active, assertions, aliases, datasetNow, params}`: no clock, store, session
 * or arrival order, so devices with equal data emit byte-identical candidates.
 *
 * Evidence values are canonical BigInt decimals; the key suffix names the unit:
 * `...Micros` (1 unit = 1_000_000; rates add their denominator, e.g.
 * `rateMicrosPerDay`), `...Count`, `...Days`, `...Tenths`. Every division goes
 * through `floorDiv`, and every threshold comparison is division-free, so no
 * rounding decision ever decides whether a candidate fires.
 */

/** Typed error for caller/integration faults. Never raised for ordinary data. */
class DetectorError extends Error {
  constructor(code, message) {
    super(`${code}: ${message}`);
    this.name = 'DetectorError';
    this.code = code;
  }
}

const DETECTOR_ERROR_CODES = Object.freeze({
  EVAL_INPUT: 'E_EVAL_INPUT',
  ACTIVE: 'E_ACTIVE',
  ROW_SHAPE: 'E_ROW_SHAPE',
  ALIAS_SHAPE: 'E_ALIAS_SHAPE',
  DATASET_NOW: 'E_DATASET_NOW',
  PARAMS: 'E_PARAMS',
});

/** The closed vocabulary of tiers, weakest first. */
const TIERS = Object.freeze({ LOG: 'log', BADGE: 'badge', NOTIFY: 'notify' });

/** The closed vocabulary of directions. */
const DIRECTIONS = Object.freeze({ UP: 'up', DOWN: 'down', NONE: 'n/a' });

/** Window semantics, mirroring admission's vocabulary. */
const WINDOW_TYPES = Object.freeze(['counter', 'gauge', 'rolling']);

/** Micros scale: one whole unit expressed in micros. */
const MICROS_PER_UNIT = 1_000_000n;

/**
 * Minimum baseline samples for any robust-statistics test. Below it a single
 * spike moves the MAD enough to flag the outlier that defined its own baseline,
 * so detectors emit NOTHING -- no weaker fallback test, no low-tier "maybe".
 */
const MIN_BASELINE_SAMPLES = 8;

/**
 * Legacy absolute MAD-zero floor (one unit). NO detector reads it: a fixed
 * floor is not scale-invariant, and `robustBaseline` replaced it. Kept exported
 * only so readers of older evidence (`madZeroFloorMicros`) can name the value.
 */
const MAD_ZERO_FLOOR_MICROS = 1n * MICROS_PER_UNIT;

/**
 * Trailing baseline length, in samples. The baseline must describe RECENT
 * behaviour: drawn from all history it is dominated by the longest regime
 * (e.g. a year of zeros before an artist existed) and every live sample tests
 * as an outlier. Twelve clears MIN_BASELINE_SAMPLES, lets a regime change
 * become the new normal, and bounds per-sample cost.
 */
const BASELINE_WINDOW = 12;

/**
 * Relative spread floor: usable spread is at least |median| / 10. MAD is zero
 * whenever over half the baseline is identical (steady growth); a floor
 * relative to the series keeps every verdict invariant under rescaling.
 */
const RELATIVE_SPREAD_FLOOR_DIVISOR = 10n;

/**
 * Median/MAD summary of a baseline plus the minimum-evidence verdict. `usable`
 * is false -- the caller must not test the sample -- when there are fewer than
 * MIN_BASELINE_SAMPLES samples, fewer than half are non-zero ("0,0,0,+99" is a
 * series starting, not accelerating), or the floored spread is zero.
 *
 * @param {bigint[]} baseline
 * @returns {{usable: boolean, med: bigint, madVal: bigint, spread: bigint, nonZero: number}}
 */
function robustBaseline(baseline) {
  let nonZero = 0;
  for (let i = 0; i < baseline.length; i += 1) if (baseline[i] !== 0n) nonZero += 1;
  if (baseline.length < MIN_BASELINE_SAMPLES || nonZero * 2 < baseline.length) {
    return { usable: false, med: 0n, madVal: 0n, spread: 0n, nonZero };
  }
  const sorted = sortAsc(baseline);
  const med = median(sorted);
  const madVal = mad(sorted);
  const absMed = med < 0n ? -med : med;
  const relFloor = floorDiv(absMed, RELATIVE_SPREAD_FLOOR_DIVISOR);
  const spread = madVal > relFloor ? madVal : relFloor;
  return { usable: spread > 0n, med, madVal, spread, nonZero };
}

/** Canonical decimal shape of a value on the wire. */
const CANONICAL_DECIMAL = /^(0|-?[1-9][0-9]*)$/;

/**
 * Total order over the UTF-8 bytes of two strings.
 *
 * UTF-8 bytes, not UTF-16 code units: the two orders disagree for
 * supplementary-plane characters, and "bytewise" in the spec means the encoded
 * bytes.
 *
 * @param {string} a
 * @param {string} b
 * @returns {number} negative, zero, or positive
 */
function compareBytewise(a, b) {
  if (a === b) return 0;
  return Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8'));
}

/**
 * Injective composite key.
 *
 * Length-prefixed because a separator join collides: ['a|b','c'] and
 * ['a','b|c'] produce the same string, and a collision here would merge two
 * entities' histories into one series.
 *
 * @param {string[]} parts
 * @returns {string}
 */
function groupKey(parts) {
  let out = '';
  for (let i = 0; i < parts.length; i += 1) out += `${parts[i].length}:${parts[i]}`;
  return out;
}

/**
 * Canonical decimal rendering of a BigInt, for an evidence value.
 *
 * BigInt#toString(10) is fully specified and has no negative zero, so this is
 * the canonical form by construction rather than by convention.
 *
 * @param {bigint} v
 * @returns {string}
 */
function microsString(v) {
  if (typeof v !== 'bigint') throw new TypeError('microsString requires a BigInt');
  return v.toString(10);
}

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Entity resolver from the (already resolved) alias edge set: union the edges
 * and name each component by its bytewise-least member, computed after union so
 * the answer is independent of edge order and cycles are harmless.
 *
 * Admission groups by resolved entity but hands back rows with the captured
 * spelling, so series must be re-keyed here or a renamed entity splits into two
 * truncated series. The rule must match admission's (pinned by golden
 * fixtures). A malformed alias throws: skipping would let devices diverge.
 *
 * @param {unknown[]} aliases
 * @returns {(entity: string) => string}
 */
function buildAliasResolver(aliases) {
  if (!Array.isArray(aliases)) {
    throw new DetectorError(DETECTOR_ERROR_CODES.EVAL_INPUT, 'aliases must be an array');
  }
  if (aliases.length === 0) return (entity) => entity;

  /** @type {Map<string, string>} member -> parent */
  const parent = new Map();

  const find = (x) => {
    let root = x;
    while (parent.get(root) !== root) root = parent.get(root);
    let cur = x;
    while (parent.get(cur) !== root) {
      const next = parent.get(cur);
      parent.set(cur, root);
      cur = next;
    }
    return root;
  };

  const add = (x) => {
    if (!parent.has(x)) parent.set(x, x);
  };

  for (let i = 0; i < aliases.length; i += 1) {
    const edge = aliases[i];
    const from = isPlainObject(edge) ? edge.from : undefined;
    const to = isPlainObject(edge) ? edge.to : undefined;
    if (typeof from !== 'string' || typeof to !== 'string' || from === '' || to === '') {
      throw new DetectorError(
        DETECTOR_ERROR_CODES.ALIAS_SHAPE,
        'every alias record must carry non-empty string "from" and "to" fields'
      );
    }
    const a = from.normalize('NFC');
    const b = to.normalize('NFC');
    add(a);
    add(b);
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent.set(ra, rb);
  }

  /** @type {Map<string, string>} component representative -> bytewise-least member */
  const least = new Map();
  for (const member of parent.keys()) {
    const root = find(member);
    const current = least.get(root);
    if (current === undefined || compareBytewise(member, current) < 0) least.set(root, member);
  }

  /** @type {Map<string, string>} member -> canonical root */
  const canonicalOf = new Map();
  for (const member of parent.keys()) canonicalOf.set(member, least.get(find(member)));

  return (entity) => {
    const resolved = canonicalOf.get(entity);
    return resolved === undefined ? entity : resolved;
  };
}

/**
 * One point of a series: an admitted last-of-day observation.
 *
 * @typedef {{day: string, value: bigint, source: string, windowType: string, rowId: string}} Point
 */

/**
 * A per-(entity, metric) history.
 *
 * `windowType` is null when the underlying rows disagree about it. That is not
 * a defect to be papered over: a series that is a counter on Monday and a gauge
 * on Tuesday has no coherent notion of "delta", and differencing it would
 * manufacture numbers nobody captured. Value detectors skip such a series
 * entirely; relative-staleness, which reads only event dates, still runs on it.
 *
 * @typedef {{entity: string, metric: string, windowType: string|null, points: Point[]}} Series
 */

/**
 * Group the active set into day-ordered series, keyed by (resolved entity, metric).
 *
 * Admission already keeps one row per (entity, metric, day); the fold below
 * repeats admission's rule (newest capturedAt, ties by bytewise row id) so the
 * output never depends on array order even for input that skipped admission.
 *
 * @param {unknown[]} active admitted rows
 * @param {(entity: string) => string} resolveEntity
 * @returns {Series[]} ordered by (entity, metric) bytewise
 */
function buildSeries(active, resolveEntity) {
  if (!Array.isArray(active)) {
    throw new DetectorError(DETECTOR_ERROR_CODES.ACTIVE, 'evalInput.active must be an array');
  }

  /** @type {Map<string, {entity: string, metric: string, windowTypes: Set<string>, byDay: Map<string, Point & {capturedAt: string}>}>} */
  const bySeries = new Map();

  for (let i = 0; i < active.length; i += 1) {
    const row = active[i];
    if (!isPlainObject(row)) {
      throw new DetectorError(DETECTOR_ERROR_CODES.ROW_SHAPE, 'every active row must be an object');
    }
    const { entity, metric, source, windowType, valueMicros, eventTime, capturedAt } = row;
    if (
      typeof entity !== 'string' ||
      entity === '' ||
      typeof metric !== 'string' ||
      metric === '' ||
      typeof source !== 'string' ||
      source === ''
    ) {
      throw new DetectorError(
        DETECTOR_ERROR_CODES.ROW_SHAPE,
        'active rows must carry non-empty string entity, metric and source'
      );
    }
    if (!WINDOW_TYPES.includes(windowType)) {
      throw new DetectorError(
        DETECTOR_ERROR_CODES.ROW_SHAPE,
        'active rows must carry a known windowType'
      );
    }
    if (typeof valueMicros !== 'string' || !CANONICAL_DECIMAL.test(valueMicros)) {
      throw new DetectorError(
        DETECTOR_ERROR_CODES.ROW_SHAPE,
        'active rows must carry valueMicros as a canonical decimal string'
      );
    }
    if (typeof eventTime !== 'string' || dayKey(eventTime) !== eventTime) {
      throw new DetectorError(
        DETECTOR_ERROR_CODES.ROW_SHAPE,
        'active rows must carry eventTime as a bare canonical day key'
      );
    }
    if (typeof capturedAt !== 'string' || capturedAt === '') {
      throw new DetectorError(
        DETECTOR_ERROR_CODES.ROW_SHAPE,
        'active rows must carry a capturedAt string'
      );
    }
    // Throw rather than skip: a skipped row is one device counted and another
    // did not. Only input that never passed admission can reach these.

    const entityRoot = resolveEntity(entity.normalize('NFC'));
    const key = groupKey([entityRoot, metric]);
    let series = bySeries.get(key);
    if (series === undefined) {
      series = { entity: entityRoot, metric, windowTypes: new Set(), byDay: new Map() };
      bySeries.set(key, series);
    }
    series.windowTypes.add(windowType);

    const point = {
      day: eventTime,
      value: BigInt(valueMicros),
      source,
      windowType,
      rowId: canonicalRowId(row),
      capturedAt,
    };
    const held = series.byDay.get(eventTime);
    if (held === undefined) {
      series.byDay.set(eventTime, point);
    } else if (
      point.capturedAt > held.capturedAt ||
      (point.capturedAt === held.capturedAt && compareBytewise(point.rowId, held.rowId) > 0)
    ) {
      series.byDay.set(eventTime, point);
    }
  }

  /** @type {Series[]} */
  const out = [];
  for (const series of bySeries.values()) {
    const points = [];
    for (const point of series.byDay.values()) {
      points.push({
        day: point.day,
        value: point.value,
        source: point.source,
        windowType: point.windowType,
        rowId: point.rowId,
      });
    }
    // Day keys are fixed-width zero-padded, so bytewise order is chronological.
    points.sort((a, b) => compareBytewise(a.day, b.day));
    out.push({
      entity: series.entity,
      metric: series.metric,
      windowType: series.windowTypes.size === 1 ? points[0].windowType : null,
      points,
    });
  }

  out.sort((a, b) => {
    const byEntity = compareBytewise(a.entity, b.entity);
    return byEntity !== 0 ? byEntity : compareBytewise(a.metric, b.metric);
  });
  return out;
}

/**
 * Whole-day gaps between consecutive points, as BigInt.
 *
 * @param {Point[]} points day-ascending
 * @returns {bigint[]} length points.length - 1, every element > 0
 */
function dayGaps(points) {
  const gaps = [];
  for (let i = 1; i < points.length; i += 1) {
    const gap = diffDays(points[i].day, points[i - 1].day);
    if (gap === null) {
      throw new DetectorError(
        DETECTOR_ERROR_CODES.ROW_SHAPE,
        'series contains a day key the calendar cannot difference'
      );
    }
    // Number here is an exact small integer (a count of days between two
    // validated civil dates), converted immediately to BigInt; it never
    // participates in value arithmetic.
    gaps.push(BigInt(gap));
  }
  return gaps;
}

/**
 * Median cadence of a series, in whole days.
 *
 * @param {bigint[]} gaps
 * @returns {bigint|null} null when there is no gap to measure
 */
function medianCadenceDays(gaps) {
  if (gaps.length === 0) return null;
  return median(sortAsc(gaps));
}

/**
 * Weekly samples: one per Monday-keyed week that contains a capture, valued by
 * that week's LAST captured point. Monday date keys (not ISO year+week) sort
 * chronologically and cannot mislabel the year at New Year.
 *
 * @param {Point[]} points day-ascending
 * @returns {{week: string, day: string, value: bigint, source: string}[]}
 */
function weeklySamples(points) {
  /** @type {Map<string, {week: string, day: string, value: bigint, source: string}>} */
  const byWeek = new Map();
  for (let i = 0; i < points.length; i += 1) {
    const week = weekStart(points[i].day);
    if (week === null) {
      throw new DetectorError(
        DETECTOR_ERROR_CODES.ROW_SHAPE,
        'series contains a day key the calendar cannot place in a week'
      );
    }
    const held = byWeek.get(week);
    if (held === undefined || compareBytewise(points[i].day, held.day) > 0) {
      byWeek.set(week, {
        week,
        day: points[i].day,
        value: points[i].value,
        source: points[i].source,
      });
    }
  }
  const out = [];
  for (const sample of byWeek.values()) out.push(sample);
  out.sort((a, b) => compareBytewise(a.week, b.week));
  return out;
}

/**
 * Assemble a candidate. Field order is fixed here so every detector emits one
 * shape that `findings.js` can hash.
 *
 * `qualifier` (an identity field) is always written, defaulting to '', so "no
 * qualifier" has one spelling on the wire. Only a detector PARAMETER may go in
 * it (see ./index.js), never a measured magnitude: measurements restate and
 * would mint a new identity on every capture.
 *
 * @param {{detectorId: string, entity: string, platform: string, metric: string,
 *   start: string, end: string, direction: string, qualifier?: string,
 *   tier: string, evidence: {k: string, vMicros: string}[]}} spec
 * @returns {object}
 */
function makeCandidate(spec) {
  return {
    detectorId: spec.detectorId,
    entity: spec.entity,
    platform: spec.platform,
    metric: spec.metric,
    window: { start: spec.start, end: spec.end },
    direction: spec.direction,
    qualifier: spec.qualifier === undefined ? '' : spec.qualifier,
    tier: spec.tier,
    evidence: spec.evidence,
  };
}

/**
 * TOTAL order over candidates: identity fields bytewise, then tier, then
 * evidence pairwise, then the content hash of the whole candidate. Two
 * candidates tie only when byte-identical, so the roster never depends on
 * array position.
 *
 * @param {object} a
 * @param {object} b
 * @returns {number}
 */
function compareCandidates(a, b) {
  const fields = ['detectorId', 'entity', 'platform', 'metric'];
  for (let i = 0; i < fields.length; i += 1) {
    const cmp = compareBytewise(a[fields[i]], b[fields[i]]);
    if (cmp !== 0) return cmp;
  }
  const byStart = compareBytewise(a.window.start, b.window.start);
  if (byStart !== 0) return byStart;
  const byEnd = compareBytewise(a.window.end, b.window.end);
  if (byEnd !== 0) return byEnd;
  const byDirection = compareBytewise(a.direction, b.direction);
  if (byDirection !== 0) return byDirection;
  // Qualifier orders with the identity fields, not via the hash tiebreak:
  // candidates differing only by rung are different findings.
  const byQualifier = compareBytewise(a.qualifier ?? '', b.qualifier ?? '');
  if (byQualifier !== 0) return byQualifier;
  const byTier = compareBytewise(a.tier, b.tier);
  if (byTier !== 0) return byTier;

  const n = a.evidence.length < b.evidence.length ? a.evidence.length : b.evidence.length;
  for (let i = 0; i < n; i += 1) {
    const byKey = compareBytewise(a.evidence[i].k, b.evidence[i].k);
    if (byKey !== 0) return byKey;
    const byValue = compareBytewise(a.evidence[i].vMicros, b.evidence[i].vMicros);
    if (byValue !== 0) return byValue;
  }
  if (a.evidence.length !== b.evidence.length) {
    return a.evidence.length < b.evidence.length ? -1 : 1;
  }
  return compareBytewise(canonicalRowId(a), canonicalRowId(b));
}

module.exports = {
  DetectorError,
  DETECTOR_ERROR_CODES,
  TIERS,
  DIRECTIONS,
  WINDOW_TYPES,
  MICROS_PER_UNIT,
  MIN_BASELINE_SAMPLES,
  MAD_ZERO_FLOOR_MICROS,
  BASELINE_WINDOW,
  RELATIVE_SPREAD_FLOOR_DIVISOR,
  robustBaseline,
  weeklySamples,
  compareBytewise,
  groupKey,
  microsString,
  buildAliasResolver,
  buildSeries,
  dayGaps,
  medianCadenceDays,
  makeCandidate,
  compareCandidates,
};
