'use strict';

/**
 * Robust statistics in the BigInt integer domain.
 *
 * DETERMINISM CONTRACT
 * --------------------
 * Every value handled here is a BigInt "micro": a fixed-point integer whose
 * scale is chosen and applied by the CALLER (e.g. a rate of 0.123456 arrives as
 * 123456n at scale 1e-6). Nothing in this module scales, unscales, or inspects
 * the caller's scale.
 *
 * The reason is the hard requirement: bit-identical outputs on every machine.
 * IEEE-754 double arithmetic is NOT bit-identical across V8 builds and CPU
 * targets once transcendental or fused operations enter the picture, and even
 * plain double addition is order-sensitive. BigInt arithmetic is exact and
 * platform-independent by specification, so all of the arithmetic below is
 * integer arithmetic with explicitly documented rounding at every point where
 * a quotient is taken.
 *
 * Hard rules enforced in this file (and mechanically checked by
 * scripts/lint-determinism.mjs):
 *   - No floating-point standard-library calls of any kind.
 *   - No Number arithmetic on data values. Numbers appear only as array
 *     indices, which are exact small integers.
 *   - No comparator-less array ordering; ordering always uses an explicit
 *     total comparator.
 *   - No division outside the two helpers below, both of which floor.
 */

/** Sentinel returned by exceedsModZ when MAD is zero and the test is undefined. */
const MAD_ZERO = 'MAD_ZERO';

/**
 * Total order comparator over BigInt.
 *
 * Array#sort with no comparator coerces elements to strings and orders them
 * lexicographically, which is wrong for numbers (10n before 9n) and is the
 * single most common source of "works on my machine" ordering drift. Every
 * ordering in this codebase passes an explicit comparator.
 *
 * This is a genuine total order: antisymmetric, transitive, and total over
 * BigInt (BigInt has no NaN-like incomparable value), so the sort result is
 * uniquely determined by the multiset of inputs regardless of the engine's
 * sort algorithm or stability.
 *
 * @param {bigint} a
 * @param {bigint} b
 * @returns {-1|0|1}
 */
function cmpBigIntAsc(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/**
 * Floor division for BigInt.
 *
 * BigInt `/` truncates toward zero, so -7n / 2n is -3n, not -4n. Truncation is
 * a sign-dependent rounding rule and therefore a correctness hazard whenever
 * negative values are possible (deltas, deviations, differences of quantiles).
 * Every quotient in this module goes through this helper so that the rounding
 * rule is a single, documented, sign-independent "round toward negative
 * infinity".
 *
 * @param {bigint} numerator
 * @param {bigint} denominator must be non-zero
 * @returns {bigint} floor(numerator / denominator)
 */
function floorDiv(numerator, denominator) {
  if (typeof numerator !== 'bigint' || typeof denominator !== 'bigint') {
    throw new TypeError('floorDiv requires BigInt operands');
  }
  if (denominator === 0n) throw new RangeError('floorDiv: division by zero');
  const q = numerator / denominator;
  const r = numerator % denominator;
  // A non-zero remainder whose sign differs from the divisor means truncation
  // rounded up; step one down to reach the floor.
  if (r !== 0n && (r < 0n) !== (denominator < 0n)) return q - 1n;
  return q;
}

/**
 * Absolute value for BigInt, without any numeric-library call.
 * @param {bigint} v
 * @returns {bigint}
 */
function absBigInt(v) {
  return v < 0n ? -v : v;
}

function assertBigIntArray(arr, label) {
  if (!Array.isArray(arr)) throw new TypeError(`${label} must be an array`);
  for (let i = 0; i < arr.length; i += 1) {
    if (typeof arr[i] !== 'bigint') {
      throw new TypeError(`${label}[${i}] must be a BigInt`);
    }
  }
}

/**
 * Ascending sort producing a NEW array; the input is never mutated.
 *
 * Uses the explicit total comparator above. Because the comparator is total,
 * the output is a function of the input multiset alone: two callers holding the
 * same values in different input orders get byte-identical output.
 *
 * @param {bigint[]} arr
 * @returns {bigint[]} new array, ascending
 */
function sortAsc(arr) {
  assertBigIntArray(arr, 'sortAsc input');
  return arr.slice().sort(cmpBigIntAsc);
}

/**
 * Quantile of an ALREADY-ASCENDING array, pinned to Hyndman-Fan type 7 (the
 * definition used by R's default `quantile()` and by NumPy's 'linear'
 * interpolation), evaluated entirely in BigInt.
 *
 * The probability p is supplied as the exact rational pNum/pDen so that no
 * decimal literal ever has to be rounded into a double. p = 0.75 is passed as
 * (3n, 4n), not as 0.75.
 *
 * TYPE 7 DEFINITION
 *   n  = sample size
 *   h  = (n - 1) * p                      (a real number in [0, n-1])
 *   j  = floor(h)                         (integer index of the lower point)
 *   g  = h - j                            (fractional part, in [0, 1))
 *   Q  = x[j] + g * (x[j+1] - x[j])       (linear interpolation)
 *
 * EXACT INTEGER EVALUATION
 *   Write h as the exact fraction N / pDen with N = (n - 1) * pNum.
 *   Then j = floor(N / pDen) and g = r / pDen where r = N mod pDen.
 *   Substituting:
 *
 *     Q = x[j] + floor( r * (x[j+1] - x[j]) / pDen )
 *
 * ROUNDING RULE (the only rounding in this function)
 *   The interpolation term r * (x[j+1] - x[j]) / pDen is generally not an
 *   integer. It is rounded with floorDiv, i.e. toward negative infinity. Two
 *   properties make this safe to pin:
 *     - It is applied to the interpolation term ONLY. The base x[j] is exact,
 *       so the result is always within one micro of the true type-7 value and
 *       is always <= it.
 *     - The array is ascending, so (x[j+1] - x[j]) >= 0 and r >= 0; the term is
 *       non-negative and floor here coincides with truncation. floorDiv is used
 *       anyway so the rule stays sign-independent and does not silently change
 *       meaning if a caller ever supplies a descending array.
 *   Consequence: the quantile of an integer-valued sample is an integer, and it
 *   is the SAME integer on every machine. No half-even/half-up ambiguity, no
 *   double rounding, no accumulation.
 *
 * @param {bigint[]} sorted ascending array, length >= 1
 * @param {bigint} pNum numerator of p, 0 <= pNum <= pDen
 * @param {bigint} pDen denominator of p, > 0
 * @returns {bigint}
 */
function quantileSorted(sorted, pNum, pDen) {
  assertBigIntArray(sorted, 'quantileSorted input');
  if (typeof pNum !== 'bigint' || typeof pDen !== 'bigint') {
    throw new TypeError('quantileSorted: pNum and pDen must be BigInt');
  }
  if (pDen <= 0n) throw new RangeError('quantileSorted: pDen must be positive');
  if (pNum < 0n || pNum > pDen) {
    throw new RangeError('quantileSorted: p must lie in [0, 1]');
  }
  const len = sorted.length;
  if (len === 0) throw new RangeError('quantileSorted: empty sample');
  if (len === 1) return sorted[0];

  const n = BigInt(len);
  const N = (n - 1n) * pNum; // exact numerator of h over pDen
  const j = floorDiv(N, pDen); // both operands non-negative here
  const r = N - j * pDen; // exact remainder, 0 <= r < pDen

  const jIdx = Number(j);
  if (r === 0n) return sorted[jIdx]; // h landed exactly on a sample point
  // r > 0 implies j < n - 1, so jIdx + 1 is always in range.
  const lo = sorted[jIdx];
  const hi = sorted[jIdx + 1];
  return lo + floorDiv(r * (hi - lo), pDen);
}

/**
 * Median of an ALREADY-ASCENDING array.
 *
 * ODD length  (n = 2k + 1): the middle element x[k], exact, no rounding.
 * EVEN length (n = 2k):     floor((x[k-1] + x[k]) / 2), i.e. the mean of the
 *                           two central elements rounded toward negative
 *                           infinity via floorDiv.
 *
 * Why floor and not round-half-up: half-up is sign-asymmetric (it rounds -0.5
 * to 0 but +0.5 to 1), which makes the median of a negated sample differ from
 * the negation of the median in a way that depends on parity. Floor is a single
 * consistent rule; the caller works in micros, so the residual is one micro.
 *
 * This agrees exactly with quantileSorted(sorted, 1n, 2n): for even n the
 * type-7 formula yields x[k-1] + floor((x[k] - x[k-1]) / 2), which equals
 * floor((x[k-1] + x[k]) / 2) for all integers. That identity is asserted in the
 * test suite so the two entry points can never drift apart.
 *
 * @param {bigint[]} sorted ascending array, length >= 1
 * @returns {bigint}
 */
function median(sorted) {
  assertBigIntArray(sorted, 'median input');
  const len = sorted.length;
  if (len === 0) throw new RangeError('median: empty sample');
  const half = len >> 1;
  if (len % 2 === 1) return sorted[half];
  return floorDiv(sorted[half - 1] + sorted[half], 2n);
}

/**
 * Median Absolute Deviation of an ALREADY-ASCENDING array.
 *
 *   MAD = median( |x_i - median(x)| )
 *
 * The deviations are re-sorted with the explicit comparator before the outer
 * median is taken: |x_i - med| is NOT monotone in i, so the deviation array of
 * a sorted sample is generally unsorted (it decreases to the centre and then
 * increases).
 *
 * The result is the RAW MAD, with no 1.4826 consistency constant applied. That
 * constant is a float; it is folded into the exceedsModZ cross-multiplication
 * below as the exact rational 6745/10000 instead, so it never has to exist as a
 * double.
 *
 * MAD is always >= 0. It is 0 exactly when more than half the sample equals the
 * median, which is the degenerate case exceedsModZ reports as MAD_ZERO.
 *
 * @param {bigint[]} sorted ascending array, length >= 1
 * @returns {bigint} >= 0n
 */
function mad(sorted) {
  assertBigIntArray(sorted, 'mad input');
  if (sorted.length === 0) throw new RangeError('mad: empty sample');
  const med = median(sorted);
  const deviations = new Array(sorted.length);
  for (let i = 0; i < sorted.length; i += 1) {
    deviations[i] = absBigInt(sorted[i] - med);
  }
  return median(sortAsc(deviations));
}

/**
 * Modified z-score outlier test, decided by BigInt cross-multiplication.
 *
 * DEFINITION (Iglewicz & Hoaglin)
 *   M_i = 0.6745 * (x_i - med) / MAD
 *   x_i is an outlier when |M_i| > threshold, conventionally threshold = 3.5.
 *
 * The threshold arrives as TENTHS so it is an exact integer: 3.5 is passed as
 * 35n, never as the double 3.5.
 *
 * THE ALGEBRA
 *   Start from the test, with d = |x - med| and MAD > 0:
 *
 *       0.6745 * d / MAD  >  thresholdTenths / 10
 *
 *   Replace the only decimal constant with its exact rational form,
 *   0.6745 = 6745 / 10000:
 *
 *       (6745 / 10000) * d / MAD  >  thresholdTenths / 10
 *
 *   Both denominators are positive (MAD > 0 is guaranteed by the MAD_ZERO
 *   guard, 10000 and 10 are literals), so multiplying both sides by
 *   10000 * MAD * 10 preserves the direction of the inequality:
 *
 *       6745 * d * 10  >  thresholdTenths * 10000 * MAD
 *
 *   Dividing both sides by the common factor 10:
 *
 *       6745 * d  >  thresholdTenths * 1000 * MAD
 *
 * That final line is what the code evaluates. It contains no division, no
 * decimal literal, and no floating-point value: two exact BigInt products
 * compared with a single strict `>`. The comparison is therefore exact, and a
 * point that sits EXACTLY on the threshold is NOT an outlier (strict
 * inequality, matching the "> threshold" in the published definition). That
 * boundary is pinned by golden tests one integer either side.
 *
 * DEGENERATE CASE
 *   MAD = 0 makes M_i undefined (division by zero) for every point that differs
 *   from the median, and 0/0 for every point that equals it. Rather than pick a
 *   silent convention, the function returns the MAD_ZERO sentinel so the caller
 *   must explicitly fall back to its absolute-magnitude rules. Callers
 *   distinguish the sentinel from the booleans with a typeof/=== check.
 *
 * @param {bigint} x the observation under test
 * @param {bigint} med median of the sample
 * @param {bigint} madVal MAD of the sample, >= 0n
 * @param {bigint} thresholdTenths threshold in tenths (35n means 3.5), > 0n
 * @returns {boolean|'MAD_ZERO'} true when x is an outlier, false when it is
 *   not, or the MAD_ZERO sentinel when the test is undefined.
 */
function exceedsModZ(x, med, madVal, thresholdTenths) {
  if (
    typeof x !== 'bigint' ||
    typeof med !== 'bigint' ||
    typeof madVal !== 'bigint' ||
    typeof thresholdTenths !== 'bigint'
  ) {
    throw new TypeError('exceedsModZ requires BigInt arguments');
  }
  if (madVal < 0n) throw new RangeError('exceedsModZ: madVal must be >= 0');
  if (thresholdTenths <= 0n) {
    throw new RangeError('exceedsModZ: thresholdTenths must be > 0');
  }
  if (madVal === 0n) return MAD_ZERO;

  const d = absBigInt(x - med);
  const left = d * 6745n;
  const right = thresholdTenths * 1000n * madVal;
  return left > right;
}

module.exports = {
  MAD_ZERO,
  cmpBigIntAsc,
  floorDiv,
  absBigInt,
  sortAsc,
  quantileSorted,
  median,
  mad,
  exceedsModZ,
};
