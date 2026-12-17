// lib/typed-null.js — THE TYPED-NULL ENGINE, and the vocabulary of absence.
//
// Unit U-09 (overnight renderer port, W0-B). Register A6: `TODAY-REFINED`'s
// `absentHere`/`absentNote`/`noData`, `CONTENT-CALENDAR`'s day-cell strings,
// `CONNECTIONS-REFINED`'s three-glyph legend and `EXPLORE-REFINED`'s ratio math
// are FOUR IMPLEMENTATIONS OF ONE PRINCIPLE. They unify here (the logic and the
// vocabulary) and in `components/absence.js` (the HTML).
//
// This module is PURE: no DOM, no HTML, no `window.api`, no `await`, no wall
// clock. It imports nothing but U-08's `signedPct`, because A5's `'zero'` vs
// `'missing'` distinction already lives there and a second implementation of it
// is exactly what A6 forbids.
//
// The laws that land here:
//   H-2  (FLOOR) Never render a fake zero. NULL is not 0.
//   H-3  (FLOOR) Every missing-data host renders the gap WITH A REASON.
//   H-4  No interpolation across gaps.
//   A4   The coverage vocabulary is FOUR states. It never collapses into three.
//   A5   `'zero'` and `'missing'` never merge.
//   S-1  The 14-state set.
//   CAP-40/41  Guarded denominators: three-valued role state, `{observed,
//        expected, source}`, `N of M` or an explicit unknown, `canImport`
//        separate from `complete`.
import { signedPct } from '../adapters/_shared/format.js';

// ── 0 · THE ABSENT REASONS (DESIGN-1.6 §4.2; optimize-16 w1b unit 1.8) ───────
//
// §4.2 names `lib/typed-null.js` as the home of `ABSENT_REASONS`. The list is
// DEFINED once, in the format kernel (lib/passport-format.js, unit 0.6), and
// re-exported here unchanged so a caller that reaches for the typed-null
// module gets the same frozen objects — never a fork. The 1.6 typed null
// (`typedNull` / `isTypedNull`, a value that carries its reason) travels
// with them. tests/opt-w1b-u18-absent-never-zero.test.js pins identity.
export {
  ABSENT,
  ABSENT_REASONS,
  ABSENT_REASON_KEYS,
  absentReason,
  fmtAbsent,
  typedNull,
  isTypedNull,
  toNumber,
  isAbsent,
  orAbsent,
} from './passport-format.js';

// ── 1 · THE TYPED NULL ───────────────────────────────────────────────────────
//
// EXPLORE-REFINED.html:461-490 is the reference implementation of L3 for
// COMPUTED values, and it is ported here as drawn:
//
//   "Every relative-change and share computation on this page routes through
//    these. A zero or absent denominator is a DATA STATE, not an error — these
//    return null so the caller is forced to render a typed reason, and they can
//    never return Infinity or NaN, so no number sink can ever print one."

/** The two reasons a computed value is undefined. A5: they never merge. */
export const TYPED_NULL_REASONS = Object.freeze(['zero', 'missing']);

/**
 * finiteNum(v) → the number, or `null`.
 *
 * Ported verbatim from EXPLORE-REFINED.html:466. Deliberately NOT `Number(v)`:
 * `Number(null)`, `Number('')` and `Number(false)` are all `0`, which turns a
 * MISSING value into a MEASURED ZERO — the one coercion A5 exists to stop.
 */
export function finiteNum(v) {
  return (typeof v === 'number' && isFinite(v)) ? v : null;
}

/**
 * relWhy(after, before) → `'missing'` | `'zero'` | `null`.
 *
 * WHY a relative change is undefined, or `null` when it IS defined. Delegates to
 * U-08's `signedPct`, which already types this exact distinction — see the U-08
 * handoff in the vocabulary manifest §5.3. The artifact's own branch order
 * (missing first, then zero) is preserved by that function's contract:
 * a non-finite input reports `'missing'`, a finite zero baseline reports
 * `'zero'`.
 */
export function relWhy(after, before) {
  const a = finiteNum(after);
  const b = finiteNum(before);
  if (a === null || b === null) return 'missing';
  return signedPct(a - b, b).reason;
}

/**
 * relPct(after, before) → percent change of `after` against `before`, or `null`.
 *
 * `null` when there is no usable baseline — NEVER `NaN`, NEVER `Infinity`. One
 * decimal, the artifact's own rounding (EXPLORE-REFINED.html:477-480); nothing
 * here invents precision.
 */
export function relPct(after, before) {
  if (relWhy(after, before)) return null;
  const a = finiteNum(after);
  const b = finiteNum(before);
  return Math.round(((a - b) / b) * 1000) / 10;
}

/**
 * sharePct(part, whole) → share of a whole, 0..100, or `null`.
 * `null` when the whole is zero or absent (EXPLORE-REFINED.html:482-486).
 */
export function sharePct(part, whole) {
  const p = finiteNum(part);
  const w = finiteNum(whole);
  if (p === null || w === null || w === 0) return null;
  return (p / w) * 100;
}

/**
 * geomPct(part, whole, dflt) → a paintable length, never `null`.
 *
 * GEOMETRY ONLY. Never a reported number (EXPLORE-REFINED.html:487-492): "a
 * length has to resolve to something paintable, so an undefined share collapses
 * to `dflt` percent and the ROW carries the typed reason." This is what keeps
 * `NaN` out of a CSS width and an SVG coordinate. A caller that prints this
 * value as a statistic has misused it — ask `sharePct` for the number and
 * `relWhy`/`shareWhy` for the silence.
 */
export function geomPct(part, whole, dflt) {
  const s = sharePct(part, whole);
  return s === null ? (dflt == null ? 0 : dflt) : s;
}

/**
 * shareWhy(part, whole) → `'missing'` | `'zero'` | `null`.
 *
 * The share-shaped twin of `relWhy`, added because `geomPct` explicitly requires
 * "the ROW carries the typed reason" and the artifact left the caller to infer
 * which reason it was from a bare `null`. Same two reasons, never merged.
 * RECORDED DEVIATION D-U09-2 (see the report) — an addition, not a re-wording.
 */
export function shareWhy(part, whole) {
  const p = finiteNum(part);
  const w = finiteNum(whole);
  if (p === null || w === null) return 'missing';
  if (w === 0) return 'zero';
  return null;
}

// ── 2 · THE TWO NO-BASELINE REASONS, VERBATIM ────────────────────────────────
//
// A5: "Do not merge Explore's two no-baseline reasons (zero vs missing)."
// EXPLORE-REFINED.html:836-837 is the copy, and it is the reference the port is
// byte-compared against.

/**
 * The artifact's own two sentences, reproduced exactly. `whenDisplay` is the one
 * value the artifact itself interpolates (`fdatey(e.lbeforeDate)`); everything
 * else is fixed text. Byte-comparable against the artifact with any date.
 */
export const NO_BASELINE_REFERENCE = Object.freeze({
  zero: (whenDisplay) =>
    'No baseline in this window — a relative change cannot be computed. The Spotify listener capture on '
    + String(whenDisplay)
    + ' recorded 0 monthly listeners, so the starting value is zero and there is nothing to divide by. '
    + 'A zero starting value is a data state, not an error: it is what that capture actually recorded.',
  missing: () =>
    'No baseline in this window — a relative change cannot be computed. No usable listener capture sits at '
    + 'the start of this window, so there is no starting value to divide by. This is an absent capture, '
    + 'not a zero.',
});

/**
 * noBaselineCopy(reason, opts) → the same two sentences for a surface that is
 * not Spotify monthly listeners.
 *
 * The artifact's DECISIVE clauses are carried through unchanged — "A zero
 * starting value is a data state, not an error" and "This is an absent capture,
 * not a zero" — because those clauses are the law being expressed. Only the
 * subject noun and the date move. A surface that IS Spotify listeners uses
 * `NO_BASELINE_REFERENCE` and gets the artifact byte-for-byte.
 *
 * `opts.subject` names the capture ("The Spotify listener capture"),
 * `opts.unit` its unit ("monthly listeners"), `opts.whenDisplay` the date in the
 * DISPLAY register (the caller passes `dspRaw(iso)`; this module never formats a
 * date, and never reads a clock).
 */
export function noBaselineCopy(reason, { subject = 'The capture', unit = '', whenDisplay = null } = {}) {
  const head = 'No baseline in this window — a relative change cannot be computed. ';
  const unitTail = unit ? ' ' + unit : '';
  if (reason === 'zero') {
    const when = whenDisplay ? ' on ' + String(whenDisplay) : '';
    return head + String(subject) + when + ' recorded 0' + unitTail
      + ', so the starting value is zero and there is nothing to divide by. '
      + 'A zero starting value is a data state, not an error: it is what that capture actually recorded.';
  }
  if (reason === 'missing') {
    return head + 'No usable capture sits at the start of this window, so there is no starting value to '
      + 'divide by. This is an absent capture, not a zero.';
  }
  return null;
}

// ── 3 · THE FOUR-STATE COVERAGE VOCABULARY (A4) ──────────────────────────────
//
// FOUR, never three. `CONTENT-CALENDAR.html` prints one glyph set and
// `CONNECTIONS-REFINED.html` prints another for the same states — and the
// artifact outranks the description (register §0 rule 2), so BOTH ship, keyed by
// surface. A surface picks a set; it never picks a different set of STATES.

/** The four states, in the register's order. `length === 4` is the A4 gate. */
export const COVERAGE_STATES = Object.freeze(['true-zero', 'not-captured', 'recovered', 'withheld']);

/** The surfaces that print their own glyph set. */
export const COVERAGE_SURFACES = Object.freeze(['calendar', 'connections']);

/**
 * The two glyph sets.
 *
 * `calendar` — CONTENT-CALENDAR.html:1709-1715 and the legend at :1808-1815.
 *   TRUE ZERO HAS NO GLYPH THERE. `null` is the honest encoding of that: the
 *   count itself is the mark, and inventing a glyph for it would make a measured
 *   zero look like a flag.
 * `connections` — CONNECTIONS-REFINED.html:1281 and the printed legend at :1576.
 *   Three of the four are printed: `0` for a captured zero, `◇` for not
 *   captured, `⊘` for filtered out. `recovered` is NOT a state that ledger draws,
 *   so it maps to `null` — an absent glyph, never a borrowed one.
 */
export const COVERAGE_GLYPHS = Object.freeze({
  calendar: Object.freeze({
    'true-zero': null,
    'not-captured': '◌',
    recovered: '◑',
    withheld: '⊘',
  }),
  connections: Object.freeze({
    'true-zero': '0',
    'not-captured': '◇',
    recovered: null,
    withheld: '⊘',
  }),
});

/** The label each state prints in a legend row. */
export const COVERAGE_LABEL = Object.freeze({
  'true-zero': 'Captured zero',
  'not-captured': 'Not captured',
  recovered: 'Recovered',
  withheld: 'Withheld',
});

/**
 * What each state MEANS, per surface, verbatim from the artifact that prints it.
 * These are the sentences the legend and the tooltips carry; they are the reason
 * H-3 is satisfied rather than merely claimed.
 */
export const COVERAGE_MEANING = Object.freeze({
  calendar: Object.freeze({
    'true-zero': 'a session ran · a true zero',
    'not-captured': 'absence says nothing',
    recovered: 'no session ran that day',
    withheld: 'behind the display cap',
  }),
  connections: Object.freeze({
    'true-zero': 'The capture ran and the value is zero.',
    'not-captured': 'No row exists at all.',
    recovered: null,
    withheld: 'Present in the data, hidden by the current filter.',
  }),
});

/**
 * The long-form tooltip sentences — the ones that say what the state is NOT.
 * `withheld` is the artifact's own filter note (CONNECTIONS-REFINED.html:1225),
 * and it is the S-3 shape in one line: what is missing, why, and THE ONE ACTION.
 */
export const COVERAGE_DETAIL = Object.freeze({
  'true-zero': 'A capture session ran and returned nothing for this day. A true zero.',
  'not-captured': 'No capture session ran, and nothing was recovered for it later. This is not a zero.',
  recovered:
    'Recovered — these are on the record, but no capture session ran on this day. A later session picked them up.',
  withheld:
    'Filtered out of the current view — hidden, not missing, and not zero. Clear the filter to bring them back.',
});

/** The verbatim line the Connections legend prints under its three glyphs. */
export const COVERAGE_NEVER_EACH_OTHER =
  '0 means the capture ran and the value is zero. ◇ means no row exists at all. ⊘ means the row is present '
  + 'in the data and hidden by the current filter. They are never rendered as each other.';

/** The verbatim Connections line that names what the ◇ state is not. */
export const NOT_CAPTURED_NOT_ZERO = '◇ not captured, not 0, and not “no submissions”';

/** isCoverageState(k) → is this one of the four? */
export function isCoverageState(k) {
  return COVERAGE_STATES.indexOf(k) >= 0;
}

/**
 * coverageGlyph(state, surface) → the glyph, or `null` when this surface does
 * not print one for this state.
 *
 * `null` is a real answer and callers must handle it: the calendar prints no
 * glyph for a true zero (the count is the mark) and the Connections ledger has
 * no `recovered` state at all. Substituting a neighbouring glyph would collapse
 * four states into three, which is A4.
 */
export function coverageGlyph(state, surface = 'calendar') {
  const set = COVERAGE_GLYPHS[surface];
  if (!set || !isCoverageState(state)) return null;
  return set[state];
}

/**
 * coverageLegend(surface, opts) → the ordered legend rows for that surface.
 *
 * Built FROM the tables above, so a legend can never list a glyph the renderer
 * does not print, or omit one it does.
 *
 * TWO READINGS, AND BOTH ARE IN THE CONTRACT.
 *   default (`printed: false`) — the FULL vocabulary the surface has meanings
 *     for. A row whose glyph is `null` is kept as `glyph: null`: the calendar's
 *     true zero is a state that reads "no mark", not a state that is absent.
 *   `printed: true` — exactly the rows the ARTIFACT prints, which is
 *     three-of-four on both surfaces: the calendar legend has no true-zero row
 *     (the count in the cell is the mark) and the Connections legend has no
 *     recovered row (that ledger has no such state). The register names this
 *     itself — *"the same three-of-four"* — so it is a printing decision, never
 *     a collapse of the vocabulary from four to three (A4).
 *
 * SD-U09-4: a surface that prints the legend passes `printed: true`. A surface
 * that DOCUMENTS the vocabulary (the ⓘ popover, the data-honesty sheet) passes
 * nothing and gets all four.
 */
export function coverageLegend(surface = 'calendar', { printed = false } = {}) {
  const meaning = COVERAGE_MEANING[surface] || {};
  return COVERAGE_STATES
    .filter((k) => meaning[k] != null)
    .filter((k) => !printed || coverageGlyph(k, surface) !== null)
    .map((k) => Object.freeze({
      state: k,
      glyph: coverageGlyph(k, surface),
      label: COVERAGE_LABEL[k],
      meaning: meaning[k],
      detail: COVERAGE_DETAIL[k],
    }));
}

// ── 4 · GUARDED DENOMINATORS (CAP-40 / CAP-41) ───────────────────────────────
//
// Binding on EVERY surface that shows a count against a total, not just capture.

/** Three-valued. THERE IS NO BOOLEAN "done". `partial` renders distinctly. */
export const ROLE_STATES = Object.freeze(['missing', 'partial', 'satisfied']);

/**
 * `blocked` is NOT a fourth CAP-40 role state — CAP-40 names exactly three. It
 * is a separate DISPOSITION the capture panel prints (`capture-panel.html:1839`)
 * for a role whose source was never observed at all, and it is excluded from the
 * completeness denominator rather than counted as a failure. Kept apart here for
 * the same reason `canImport` is kept apart from `complete`.
 */
export const ROLE_BLOCKED = 'blocked';

/** The role kinds the capture contract declares. */
export const ROLE_KINDS = Object.freeze(['presence', 'denominator', 'windows', 'all-of']);

/** Where a denominator came from. `null` is the fourth answer: nobody declared one. */
export const COVERAGE_SOURCES = Object.freeze(['api', 'dom', 'declared']);

/**
 * coverageRecord(raw) → `{ observed, expected, source }`, normalised.
 *
 * Every counted role carries this shape. A non-numeric `observed` or `expected`
 * becomes `null` — NOT `0`. `observed: 0` and `observed: null` are different
 * facts: the first is a zero read, the second is no read at all.
 */
export function coverageRecord(raw = {}) {
  const num = (v) => (typeof v === 'number' && isFinite(v) ? v : null);
  const src = COVERAGE_SOURCES.indexOf(raw.source) >= 0 ? raw.source : null;
  return { observed: num(raw.observed), expected: num(raw.expected), source: src };
}

/** unknownDenominator(rec) → the expected total was never declared. */
export function unknownDenominator(rec) {
  return coverageRecord(rec).expected === null;
}

/**
 * evaluateRole(role) → `{ state, observed, expected, source, blocked,
 *                         unknownDenominator, coverageFraction }`.
 *
 * The CAP-40 predicate, ported from the capture panel's own `evaluateRole`
 * (`mockups/capture/capture-panel.html:1884-1937`) and generalised off the
 * capture surface, because the register makes it binding on EVERY surface that
 * shows a count against a total.
 *
 * `role` = {
 *   observed, expected, source,     the coverage record
 *   present,                        the role was seen at all
 *   empty,                          the `:empty` sentinel — seen, and the source
 *                                   genuinely has nothing there
 *   required,                       counts toward completeness (default true)
 *   kind,                           'presence' | 'denominator' | 'windows' | 'all-of'
 *   parts, observedParts,           for the window kinds: what must land, what did
 *   blocked,                        a reason string — the source was never observed
 * }
 *
 * The three facts this function exists to keep straight:
 *   · A role is `satisfied` only when it was observed AND usable.
 *   · `observed: 0, expected: M` is a ZERO READ under a known denominator — it
 *     is `partial`, never `missing`. Something answered, and the answer was
 *     none-of-M. "Zero read" and "failed to read" are different facts.
 *   · An unknown denominator is `partial` with `unknownDenominator: true`. It is
 *     never rounded up to satisfied, because "we read some rows and nobody told
 *     us how many there are" cannot imply completeness (CAP-41).
 */
export function evaluateRole(role = {}) {
  const r = coverageRecord(role);
  const out = {
    state: 'missing',
    observed: r.observed,
    expected: r.expected,
    source: r.source,
    blocked: role.blocked || null,
    unknownDenominator: false,
    coverageFraction: 0,
  };
  if (out.blocked) { out.state = ROLE_BLOCKED; return out; }

  const present = !!role.present;
  const empty = !present && !!role.empty;
  const required = role.required !== false;
  const kind = ROLE_KINDS.indexOf(role.kind) >= 0 ? role.kind : 'presence';

  if ((kind === 'windows' || kind === 'all-of') && Array.isArray(role.parts) && role.parts.length) {
    const got = new Set(Array.isArray(role.observedParts) ? role.observedParts : []);
    const have = role.parts.filter((p) => got.has(p)).length;
    out.observed = have;
    out.expected = role.parts.length;
    out.coverageFraction = have / role.parts.length;
    out.state = have >= role.parts.length ? 'satisfied' : ((have > 0 || present) ? 'partial' : 'missing');
    return out;
  }

  if (kind === 'denominator') {
    if (!present && !empty && out.observed === null) return out;
    if (out.expected === null) {
      out.state = 'partial';
      out.unknownDenominator = true;
      return out;
    }
    const got = out.observed === null ? 0 : out.observed;
    out.coverageFraction = out.expected > 0 ? Math.min(1, got / out.expected) : 1;
    out.state = got >= out.expected ? 'satisfied' : 'partial';
    return out;
  }

  if (!present && !empty) {
    if (out.observed !== null && out.observed > 0) {
      out.state = (out.expected !== null && out.observed < out.expected) ? 'partial' : 'satisfied';
      out.coverageFraction = out.state === 'satisfied'
        ? 1
        : (out.expected > 0 ? Math.min(1, out.observed / out.expected) : 0);
    }
    return out;
  }

  if (empty) {
    out.state = required ? 'partial' : 'satisfied';
    out.coverageFraction = required ? 0 : 1;
    return out;
  }

  if (out.expected !== null && out.observed !== null && out.observed < out.expected) {
    out.state = 'partial';
    out.coverageFraction = out.expected > 0 ? Math.min(1, out.observed / out.expected) : 0;
    return out;
  }

  out.state = 'satisfied';
  out.coverageFraction = 1;
  return out;
}

/** roleState(role) → just the three-valued state. There is no boolean "done". */
export function roleState(role) {
  return evaluateRole(role).state;
}

/**
 * countLabel(rec, opts) → the CAP-41 label, or `null`.
 *
 * FOUR forms, ported from the capture panel's own builder
 * (`mockups/capture/capture-panel.html:1973-1980`):
 *
 *   `N of M`               the denominator is known
 *   `N read (total unknown)`  rows were read against a total nothing declared
 *   `N rows read`          rows were read and no denominator was ever expected
 *   `total unknown`        nothing was read and no denominator exists
 *
 * `null` when there is nothing honest to say. The label NEVER implies
 * completeness by omission — that is the entire law.
 */
export function countLabel(rec, { read = null } = {}) {
  const r = coverageRecord(rec);
  const wasRead = read === null ? r.observed !== null : !!read;
  if (r.expected !== null && r.observed !== null) return r.observed + ' of ' + r.expected;
  if (r.observed !== null && wasRead) {
    return r.expected === null
      ? r.observed + ' read (total unknown)'
      : r.observed + ' row' + (r.observed === 1 ? '' : 's') + ' read';
  }
  if (r.expected === null) return 'total unknown';
  return null;
}

/**
 * completeness(roles) → `{ complete, canImport, counted, satisfied, partial, missing }`.
 *
 * CAP-40, and the one thing this function exists to keep apart:
 *
 *   `complete`  — EVERYTHING ASKED FOR ARRIVED. Every counted role satisfied.
 *   `canImport` — PERMISSION. There is enough here to write something.
 *
 * They are separate FIELDS and a surface may never present the second as the
 * first. Each role is `{ state, present, empty }`; `present` includes the
 * `:empty` sentinel, which is what makes `canImport` true for a role that
 * honestly has nothing in it.
 */
export function completeness(roles = []) {
  const counted = roles.filter((r) => r && r.required !== false && r.state !== 'blocked');
  const tally = { satisfied: 0, partial: 0, missing: 0 };
  for (const r of counted) {
    if (Object.prototype.hasOwnProperty.call(tally, r.state)) tally[r.state] += 1;
  }
  return {
    counted: counted.length,
    satisfied: tally.satisfied,
    partial: tally.partial,
    missing: tally.missing,
    complete: counted.length > 0 && counted.every((r) => r.state === 'satisfied'),
    canImport: counted.length > 0 && counted.every((r) => !!r.present || !!r.empty),
  };
}

/** The six typed degraded reasons. A degraded run imports AND SAYS SO. */
export const DEGRADED_REASONS = Object.freeze([
  'partial-roles', 'denominator-unknown', 'shaper-errors',
  'unclassified-frames', 'unknown-window', 'frame-cap',
]);

/** Their copy, verbatim from `mockups/capture/capture-panel.html:2334-2341`. */
export const DEGRADED_REASON_COPY = Object.freeze({
  'partial-roles': 'roles observed but short of the coverage they declare',
  'denominator-unknown': 'rows read against a total nothing declared',
  'shaper-errors': 'responses the parser threw on — counted, not swallowed',
  'unclassified-frames': 'DDP collections the field-shape test could not identify',
  'unknown-window': 'values whose window could not be resolved — recorded as unknown, never defaulted',
  'frame-cap': 'the per-socket frame cap was reached and decoding stopped',
});

/** degradedReasons(keys) → the recognised subset, in the canonical order. */
export function degradedReasons(keys = []) {
  const want = new Set(Array.isArray(keys) ? keys : [keys]);
  return DEGRADED_REASONS.filter((k) => want.has(k));
}

// ── 5 · THE 14-STATE SET (S-1) ───────────────────────────────────────────────
//
// Verbatim from DESIGN-LAWS-REGISTRY.md §S-1:
//   "initial loading · refresh with stale data visible · populated · valid
//    zero/quiet · no filter results · never configured · no capture yet ·
//    sparse/partial · stale/delayed · private/permission · unsupported ·
//    recoverable section error · fatal error · offline."
//
// Fourteen keys. None may collapse into another, and the renderer in
// `components/absence.js` gives all fourteen IDENTICAL GEOMETRY — same envelope,
// same footer, same slots — so a surface cannot look "more broken" in one state
// than another for reasons of layout rather than fact.
//
// `tone` drives nothing but the CSS hook. `hasData` says whether the caller's
// own content is on screen underneath (S-2: loading keeps prior data visible).
// `actionable` says whether S-3's ONE action applies; `retryable` is the subset
// where that action is a retry rather than a configuration change.

export const TYPED_STATES = Object.freeze({
  loading: Object.freeze({
    key: 'loading', label: 'Initial loading', tone: 'quiet',
    hasData: false, actionable: false, retryable: false,
    statement: 'Loading.',
    explanation: 'Nothing is on screen yet because nothing has been read yet. '
      + 'The layout below is the shape this section will take, not its values.',
  }),
  refreshing: Object.freeze({
    key: 'refreshing', label: 'Refresh with stale data visible', tone: 'quiet',
    hasData: true, actionable: false, retryable: false,
    statement: 'Refreshing.',
    explanation: 'The values below are the previous reading and stay on screen until the new one lands.',
  }),
  populated: Object.freeze({
    key: 'populated', label: 'Populated', tone: 'plain',
    hasData: true, actionable: false, retryable: false,
    statement: null, explanation: null,
  }),
  zero: Object.freeze({
    key: 'zero', label: 'Valid zero / quiet', tone: 'plain',
    hasData: true, actionable: false, retryable: false,
    statement: 'A capture ran and the value is zero.',
    explanation: 'This is a measured zero, not a gap: the reading happened and what it read was none.',
  }),
  'no-results': Object.freeze({
    key: 'no-results', label: 'No filter results', tone: 'plain',
    hasData: false, actionable: true, retryable: false,
    statement: 'Nothing matches the current filter.',
    explanation: 'Filtered out of the current view — hidden, not missing, and not zero. '
      + 'Clear the filter to bring them back.',
  }),
  unconfigured: Object.freeze({
    key: 'unconfigured', label: 'Never configured', tone: 'plain',
    hasData: false, actionable: true, retryable: false,
    statement: 'This has never been set up.',
    explanation: 'No configuration exists for it, so there is nothing to read and nothing to show.',
  }),
  uncaptured: Object.freeze({
    key: 'uncaptured', label: 'No capture yet', tone: 'plain',
    hasData: false, actionable: true, retryable: false,
    statement: 'No capture has landed here yet.',
    explanation: 'Nothing has been collected for it, so absence here says nothing. This is not a zero.',
  }),
  partial: Object.freeze({
    key: 'partial', label: 'Sparse / partial', tone: 'plain',
    hasData: true, actionable: false, retryable: false,
    statement: 'Part of this window was captured.',
    explanation: 'The uncaptured stretches are drawn as gaps and are never joined across. '
      + 'What is shown is only what was read.',
  }),
  stale: Object.freeze({
    key: 'stale', label: 'Stale / delayed', tone: 'warn',
    hasData: true, actionable: true, retryable: true,
    statement: 'This reading is older than its own cadence.',
    explanation: 'The values below are the last capture and have not been refreshed since. '
      + 'Run a capture to bring them up to date.',
  }),
  private: Object.freeze({
    key: 'private', label: 'Private / permission', tone: 'plain',
    hasData: false, actionable: true, retryable: false,
    statement: 'This is not readable with the access available.',
    explanation: 'Permission was refused, so nothing was read. Nothing is inferred from the refusal.',
  }),
  unsupported: Object.freeze({
    key: 'unsupported', label: 'Unsupported', tone: 'plain',
    hasData: false, actionable: false, retryable: false,
    statement: 'This platform does not provide it.',
    explanation: 'The metric is not offered here, so there is nothing that could have been captured. '
      + 'That is a capability fact, not a gap in the record.',
  }),
  'section-error': Object.freeze({
    key: 'section-error', label: 'Recoverable section error', tone: 'warn',
    hasData: false, actionable: true, retryable: true,
    statement: 'This section did not load.',
    explanation: 'The rest of the screen is unaffected and its numbers are unchanged. Try this section again.',
  }),
  fatal: Object.freeze({
    key: 'fatal', label: 'Fatal error', tone: 'bad',
    hasData: false, actionable: true, retryable: true,
    statement: 'This screen did not load.',
    explanation: 'Nothing was read, so nothing below is a reading. Reload the screen.',
  }),
  offline: Object.freeze({
    key: 'offline', label: 'Offline', tone: 'plain',
    hasData: true, actionable: false, retryable: false,
    statement: 'Working from what is already on this device.',
    explanation: 'Nothing new can be read while offline. What is shown is the last capture stored locally.',
  }),
});

/** The fourteen keys, in the register's order. `length === 14` is the S-1 gate. */
export const TYPED_STATE_KEYS = Object.freeze([
  'loading', 'refreshing', 'populated', 'zero', 'no-results', 'unconfigured', 'uncaptured',
  'partial', 'stale', 'private', 'unsupported', 'section-error', 'fatal', 'offline',
]);

/** isTypedState(k) → is this one of the fourteen? */
export function isTypedState(k) {
  return TYPED_STATE_KEYS.indexOf(k) >= 0;
}

// ── 6 · BUDGET ───────────────────────────────────────────────────────────────

/** The widget sizes at which only ONE row of prose fits (TODAY-REFINED.html:4495). */
export const ONE_ROW_SIZES = Object.freeze(['1x1', '2x1', 'row']);

/** ONE_ROW(size) — ported verbatim. */
export function ONE_ROW(size) {
  return size === '1x1' || size === '2x1' || size === 'row';
}
