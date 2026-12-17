'use strict';

// ─────────────────────────────────────────────────────────────────────────────
// Run quality (1.9 Plan C, C12): which parts a capture run got and which it
// missed, stored with its import on the stream_imports row as
// payload_json.quality.
//
// Pure: no Electron, no database, no clock read of its own. The run passes its
// own start time and "now" in, so a frozen clock in a test covers every date.
//
//   buildRunQuality(status, { startedAt, now, siteChanged, needsUnmet }) -> quality
//   partState(step, { siteChanged, needsUnmet })                          -> state
//   partsFromSteps(steps, { siteChanged, needsUnmet })                    -> parts
//   normalizeQuality(value)                                               -> quality | null
//
// quality = {
//   v: 1,
//   outcome: 'complete' | 'gaps',
//   startedAt, savedAt,                 // ISO strings (null when unknown)
//   parts: [{ role, label, required, state, observed, expected, reason }],
//   saved, total,                       // parts 'got' or 'some'; parts not 'not-offered'
//   warnings: [String],                 // set by the import at commit
// }
//
// A part's `reason` is one of the run's own reason tokens ('partial-roles',
// 'denominator-unknown') or null. Task 4 turns it into a token plus a
// sentence; nothing here writes a sentence.
// ─────────────────────────────────────────────────────────────────────────────

const { countSave } = require('../internal-tier/observer/part-needs');

const QUALITY_VERSION = 1;

const PART_STATES = Object.freeze(['got', 'some', 'not-yet', 'not-offered', 'site-changed', 'waiting']);
const OUTCOMES = Object.freeze(['complete', 'gaps']);

// Bounds for a stored record. A run has at most a few dozen parts; these only
// stop a malformed record from growing the ledger row (and every team edition
// that carries it) without limit.
const MAX_PARTS = 200;
const MAX_TEXT = 200;
const MAX_WARNINGS = 20;
const MAX_WARNING_TEXT = 1000;

/**
 * Is `role` named by `flag`? `flag` is either a plain boolean (it applies to
 * the step it was passed with) or a collection of roles: a Set, an array, or
 * an object keyed by role whose value is truthy (a non-empty list counts, an
 * empty one does not).
 */
function flagged(flag, role) {
  if (flag === true) return true;
  if (!flag || typeof flag !== 'object') return false;
  if (flag instanceof Set) return flag.has(role);
  if (Array.isArray(flag)) return flag.includes(role);
  if (!Object.prototype.hasOwnProperty.call(flag, role)) return false;
  const v = flag[role];
  return Array.isArray(v) ? v.length > 0 : !!v;
}

/**
 * The state of one part. In order: a part the site does not offer (blocked by
 * the census) is 'not-offered'; a site-changed finding for the role is
 * 'site-changed'; an unmet need is 'waiting'; then satisfied is 'got',
 * partial is 'some', anything else 'not-yet'.
 *
 * `needsUnmet` is fed by the capture run (a part whose need is not in,
 * part-needs.js: every such part for the live status, only the captured ones
 * for the stored record); `siteChanged` by a later task, so no part is
 * 'site-changed' yet.
 *
 * @param {object} step  a status step: { role, state, blocked, ... }
 * @param {{ siteChanged?: boolean|Set|Array|object, needsUnmet?: boolean|Set|Array|object }} [opts]
 * @returns {'got'|'some'|'not-yet'|'not-offered'|'site-changed'|'waiting'}
 */
function partState(step, { siteChanged, needsUnmet } = {}) {
  if (!step || typeof step !== 'object') return 'not-yet';
  if (step.blocked || step.state === 'blocked') return 'not-offered';
  const role = step.role;
  if (flagged(siteChanged, role)) return 'site-changed';
  if (flagged(needsUnmet, role)) return 'waiting';
  if (step.state === 'satisfied') return 'got';
  if (step.state === 'partial') return 'some';
  return 'not-yet';
}

function text(v, max = MAX_TEXT) {
  if (typeof v !== 'string') return null;
  return v.length > max ? v.slice(0, max) : v;
}

function count(v) {
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
}

/** An ISO string for a ms number, an ISO-ish string or a Date; null otherwise. */
function iso(v) {
  let ms = null;
  if (typeof v === 'number') ms = v;
  else if (typeof v === 'string' && v.length <= 64) ms = Date.parse(v);
  else if (v instanceof Date) ms = v.getTime();
  if (ms === null || !Number.isFinite(ms)) return null;
  const d = new Date(ms);
  return Number.isFinite(d.getTime()) ? d.toISOString() : null;
}

/** Today's per-part reason token, as the run already raises it, or null. */
function partReason(step, state) {
  if (state !== 'some') return null;
  if (step.unknownDenominator) return 'denominator-unknown';
  return 'partial-roles';
}

// The one count of a Save (part-needs.js countSave), under the record's names.
function tally(parts) {
  const { parts: saved, total } = countSave(parts);
  return { saved, total };
}

// 'complete' when every required part is 'got' or 'not-offered'. A run with
// no parts at all proves nothing, so it is never complete.
function outcomeOf(parts) {
  if (parts.length === 0) return 'gaps';
  const ok = parts.filter((p) => p.required).every((p) => p.state === 'got' || p.state === 'not-offered');
  return ok ? 'complete' : 'gaps';
}

/**
 * The part list of a status: one { role, label, required, state, observed,
 * expected, reason } per step object. Shared by the stored record and the
 * live status (CaptureRun.getStatus().parts).
 *
 * @param {object[]} steps  status steps
 * @param {{ siteChanged?: any, needsUnmet?: any }} [opts]
 */
function partsFromSteps(steps, { siteChanged, needsUnmet } = {}) {
  const list = Array.isArray(steps) ? steps : [];
  return list.filter((s) => s && typeof s === 'object').map((step) => {
    const state = partState(step, { siteChanged, needsUnmet });
    return {
      role: text(step.role == null ? null : String(step.role)),
      // The spec's own words. `label` on a status step carries a count suffix
      // ("— 3 of 5"), so the plain label is preferred when the status has it.
      label: text(typeof step.baseLabel === 'string' ? step.baseLabel : step.label),
      required: !!step.required,
      state,
      observed: count(step.observed),
      expected: count(step.expected),
      reason: partReason(step, state),
    };
  });
}

/**
 * Build the quality record from a run's status (CaptureRun.getStatus()).
 *
 * @param {object} status
 * @param {{ startedAt?: string|number, now?: number|string|Date,
 *           siteChanged?: any, needsUnmet?: any }} [opts]
 *   startedAt defaults to status.startedAt; now (the save time) to Date.now().
 */
function buildRunQuality(status, { startedAt, now, siteChanged, needsUnmet } = {}) {
  const parts = partsFromSteps(status && status.steps, { siteChanged, needsUnmet });
  return {
    v: QUALITY_VERSION,
    outcome: outcomeOf(parts),
    startedAt: iso(startedAt !== undefined ? startedAt : status && status.startedAt),
    savedAt: iso(now !== undefined ? now : Date.now()),
    parts,
    ...tally(parts),
    warnings: [],
  };
}

/** A stored date: an ISO-ish string (or a ms number) only, read as given. */
function storedIso(v) {
  return typeof v === 'string' || typeof v === 'number' ? iso(v) : null;
}

/**
 * The guard every reader and the import use. Returns a fresh, plain,
 * JSON-safe copy of a version-1 record, or null for anything else. Never
 * throws: a record with a throwing getter, a cycle, a BigInt or a Proxy gives
 * null or a copy of only its known, well-typed fields.
 *
 * Safe by construction (fix round 1):
 *   - every field of the input is read ONCE, into a local, and only that
 *     local is checked and copied (a getter cannot pass the check and then
 *     hand the copy something else);
 *   - only primitive strings, finite numbers, booleans and null are copied,
 *     into plain objects and arrays this function builds itself, so
 *     JSON.stringify of the result cannot throw whatever the input is.
 *
 * Only the known fields are kept, each type-checked and cut to size.
 * `outcome`, `saved` and `total` are worked out again from the kept parts
 * (the builder's own rule), so the stored outcome always agrees with its
 * parts, and a record with no parts is never 'complete'. A record that lost a
 * part (one that is not an object, has no role or an unknown state) or whose
 * list is longer than MAX_PARTS is not kept at all (null): it could not name
 * all its gaps.
 *
 * @returns {object|null}
 */
function normalizeQuality(value) {
  try {
    if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
    const v = value.v;
    const outcome = value.outcome;
    const rawParts = value.parts;
    const rawWarnings = value.warnings;
    const startedAt = value.startedAt;
    const savedAt = value.savedAt;
    if (v !== QUALITY_VERSION) return null;
    if (typeof outcome !== 'string' || !OUTCOMES.includes(outcome)) return null;
    if (!Array.isArray(rawParts)) return null;
    const length = rawParts.length;
    if (typeof length !== 'number' || !Number.isInteger(length) || length < 0 || length > MAX_PARTS) return null;
    const parts = [];
    for (let i = 0; i < length; i += 1) {
      const p = rawParts[i];
      if (!p || typeof p !== 'object' || Array.isArray(p)) return null;
      const role = text(p.role);
      const label = p.label;
      const required = p.required;
      const state = p.state;
      const observed = p.observed;
      const expected = p.expected;
      const reason = p.reason;
      if (!role || typeof state !== 'string' || !PART_STATES.includes(state)) return null;
      parts.push({
        role,
        label: text(label),
        required: required === true,
        state,
        observed: count(observed),
        expected: count(expected),
        reason: text(reason),
      });
    }
    const warnings = [];
    if (Array.isArray(rawWarnings)) {
      const wl = rawWarnings.length;
      const n = typeof wl === 'number' && Number.isInteger(wl) && wl > 0 ? Math.min(wl, MAX_WARNINGS) : 0;
      for (let i = 0; i < n; i += 1) {
        const w = rawWarnings[i];
        if (typeof w === 'string') warnings.push(text(w, MAX_WARNING_TEXT));
      }
    }
    return {
      v: QUALITY_VERSION,
      outcome: outcomeOf(parts),
      startedAt: storedIso(startedAt),
      savedAt: storedIso(savedAt),
      parts,
      ...tally(parts),
      warnings,
    };
  } catch (_) {
    return null;
  }
}

module.exports = {
  QUALITY_VERSION,
  PART_STATES,
  buildRunQuality,
  partState,
  partsFromSteps,
  normalizeQuality,
};
