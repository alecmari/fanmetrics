// renderer/social/core/compare-set.js — W-INT-4 (docs/v5-redesign/
// INTERACTION-SPEC.md §2 VERB 3, §7 W-INT-4). The COMPARE verb's state
// machine: an ordered, capped (≤4) set of PINNED ENTITIES.
//
// WHY A MODULE (mirrors core/drill-stack.js's + core/scope-state.js's
// rationale verbatim): the pinned set is a small, pure data structure a test
// must be able to exercise without booting Electron or a DOM. Factory-shaped
// (exported functions over a plain array you pass in, not a hidden
// singleton) so `components/compare-tray.js` and any future consumer can
// unit-test pin/unpin/clear round-trips directly.
//
// THE MODEL:
//   A pin is `{ kind, entityRef, base, label, sublabel, color, snapshot }`:
//     kind      — one of KINDS below ('post'|'release'|'platform'|'period').
//                 Purely descriptive metadata for the chip/panel header.
//     entityRef — a stable string identity for this exact entity (mirrors
//                 screens/explore/series-model.js's `makeRef(id,'*')` ref
//                 grammar — a pin IS just a ref, no new identity system).
//                 Used for the de-dupe key (kind+entityRef).
//     base      — the metric-base this entity's numbers are denominated in
//                 ('streaming' | 'social' | other future bases). THIS IS THE
//                 SAME-BASE HONESTY RAIL: see canPin()/basesConflict() below.
//                 A caller that cannot determine a base should pass null
//                 (honest unknown) rather than guessing — an unknown base
//                 never blocks a pin (it can't conflict with anything) but
//                 also never lets two unknowns silently share an axis; the
//                 tray always renders separate panels regardless (no-blend
//                 is enforced by RENDERING as separate small-multiples, not
//                 merely by this state gate — the gate exists so a caller
//                 gets an honest rejection message BEFORE the pin lands, not
//                 just a correct-but-silent render later).
//     label     — display name, already plain text (the RENDERER escapes it,
//                 this module never touches the DOM).
//     sublabel  — optional secondary text (e.g. a release's artist, a
//                 platform's account handle).
//     color     — optional swatch color (hex/var(...) string) for the chip
//                 dot and panel accent; null renders a neutral dot.
//     snapshot  — OPAQUE plain-object bag of whatever display data the panel
//                 needs to render WITHOUT re-fetching (the tray is shell-
//                 level and outlives the screen that pinned the entity — see
//                 components/compare-tray.js's header comment for why this
//                 must be a snapshot, not a live reference). Interpreted only
//                 by adapters/compare-ref.js / compare-tray.js, never by this
//                 module.
//
// This module never talks to state/ctx/IPC/the DOM — it is pure data-in,
// data-out (rule 3: immutable-style mutation — every function returns a NEW
// array, never mutates the input).
export const MAX_PINS = 4;
export const KINDS = ['post', 'release', 'platform', 'period'];

export function isValidKind(kind) {
  return KINDS.includes(kind);
}

function _pinKey(pin) {
  return `${pin.kind}|${pin.entityRef}`;
}

/**
 * basesConflict(a, b) → true only when BOTH bases are known (non-null) AND
 * they differ. Two unknown-base pins never "conflict" with each other or
 * with anything else — they simply can't be asserted same-base, so the tray
 * renders them as their own separate panel regardless (no-blend is enforced
 * at render time too, not solely by this gate).
 */
export function basesConflict(a, b) {
  return !!a && !!b && a !== b;
}

/**
 * canPin(pins, candidate) → { ok, reason } — checks the cap AND the same-base
 * rail against the CURRENT set. Same-base honesty is enforced IN STATE, not
 * "vibes": a candidate whose base conflicts with any ALREADY-pinned entity's
 * base is rejected with an honest reason string a caller can surface as copy
 * (e.g. "Can't pin a streaming metric next to a social metric — they don't
 * share a unit."). This does NOT mean the tray only ever holds one base
 * family — a caller may CHOOSE to keep two separate compare sessions (one
 * streaming, one social) by clearing between them; it means a single tray
 * never silently mixes bases behind one blended view.
 */
export function canPin(pins, candidate) {
  const list = Array.isArray(pins) ? pins : [];
  if (!candidate || !candidate.entityRef || !isValidKind(candidate.kind)) {
    return { ok: false, reason: 'Not a pinnable entity.' };
  }
  if (list.some((p) => _pinKey(p) === _pinKey(candidate))) {
    return { ok: false, reason: 'Already pinned.' };
  }
  if (list.length >= MAX_PINS) {
    return { ok: false, reason: `Compare is limited to ${MAX_PINS} at a time — unpin one first.` };
  }
  const conflict = list.find((p) => basesConflict(p.base, candidate.base));
  if (conflict) {
    return { ok: false, reason: `Can't compare "${candidate.label}" alongside "${conflict.label}" — different measurement bases (streaming vs. social) never share an axis.` };
  }
  return { ok: true, reason: null };
}

/**
 * addPin(pins, candidate) → a NEW array with candidate appended, or the SAME
 * array reference (no-op) when canPin() rejects it. Callers that need to
 * surface WHY a pin was rejected should call canPin() themselves first (this
 * function stays a pure, silent no-op on rejection — the honest-copy surface
 * is the caller's job, mirroring drill-stack.js's own "silent no-op past
 * either end" posture for stepLens-style boundary conditions).
 */
export function addPin(pins, candidate) {
  const list = Array.isArray(pins) ? pins : [];
  const check = canPin(list, candidate);
  if (!check.ok) return list;
  return [...list, { ...candidate }];
}

/** removePin(pins, kind, entityRef) → a NEW array with the matching pin dropped. */
export function removePin(pins, kind, entityRef) {
  const list = Array.isArray(pins) ? pins : [];
  return list.filter((p) => !(p.kind === kind && p.entityRef === entityRef));
}

/** isPinned(pins, kind, entityRef) → whether this exact entity is currently pinned. */
export function isPinned(pins, kind, entityRef) {
  const list = Array.isArray(pins) ? pins : [];
  return list.some((p) => p.kind === kind && p.entityRef === entityRef);
}

/** clearPins() → [] (the "off" state). */
export function clearPins() {
  return [];
}

/**
 * groupByBase(pins) → Map<base|'unknown', pin[]> — the no-blend rendering
 * split: the tray's expanded small-multiples view groups panels by base so
 * the visual layout itself can never present two different bases as one
 * axis, even if a future caller somehow bypassed canPin(). `null`/undefined
 * bases group under the literal string key `'unknown'` (never merged into a
 * guessed base).
 */
export function groupByBase(pins) {
  const list = Array.isArray(pins) ? pins : [];
  const map = new Map();
  for (const p of list) {
    const key = p.base || 'unknown';
    if (!map.has(key)) map.set(key, []);
    map.get(key).push(p);
  }
  return map;
}
