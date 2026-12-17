// screens/explore/answer-shape.js — THE ANSWER SHAPE, and only the shape.
//
// S9 · U3 (E-2, one-answer register). These four helpers used to live inside
// answer.js, which is fine while answer.js is the ONLY module that builds an
// answer. It stopped being fine the moment the canvas headline became
// answer.js's sentence: a family body that wants to print its own answer must
// be able to BUILD one, and answer.js already imports every family module — so
// a family importing answer.js closes a cycle through the exact module graph
// view.js's header warns about (`Cannot access '…' before initialization`).
//
// The fix is direction, not defence. Each family now owns its own derivation
// (`growthAnswer`, `liftAnswer`, …) and answer.js merely AGGREGATES them, so
// the edges all point one way:
//
//   lib.js → answer-shape.js → families/*.js → answer.js
//
// There is still exactly ONE derivation per family and exactly one place a
// sentence is composed. Today's pin card and the Explore canvas call the same
// function; they cannot disagree because there is nothing to disagree with.
//
// PURE. No DOM, no `window.api`, no wall clock, no module state.

import { getPlatformMeta } from '../../lib.js';

/**
 * The shape both kinds share (documented in full in answer.js's header, which
 * is also what screens/today/widgets/explore-pin.js pins as its contract):
 *   kind · sentence · why · val · signed · unit · asOf · series · prov
 */
export function unanswerable(sentence, why, prov) {
  return {
    kind: 'unanswerable',
    sentence,
    why,
    val: null,
    signed: false,
    unit: '',
    asOf: null,
    series: [],
    prov: prov || why,
  };
}

export function value({ sentence, val, unit, signed = false, asOf = null, series = [], prov }) {
  return { kind: 'value', sentence, why: null, val, signed, unit, asOf, series, prov };
}

/** `plural(n, 'post', 'posts')` — the one place a count picks its noun. */
export function plural(n, one, many) { return n === 1 ? one : many; }

/** A platform's display name, or an honest generic when the key is unknown. */
export function platformName(base) {
  const meta = getPlatformMeta(base);
  return (meta && meta.name) || String(base || 'a platform');
}
