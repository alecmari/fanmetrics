// components/absence.js — THE SHARED TYPED-ABSENCE ENGINE.
//
// Unit U-09 (overnight renderer port, W0-B). Register A6, verbatim:
//
//   "Do not reimplement the absence vocabulary per surface. TODAY-REFINED's
//    absentHere/absentNote/noData, CONTENT-CALENDAR's day-cell strings,
//    CONNECTIONS' three-glyph legend, and EXPLORE's typed-null engine are four
//    implementations of one principle — unify them into ONE shared helper."
//
// This file owns the HTML. `lib/typed-null.js` owns the logic and the
// vocabulary; nothing here re-derives a reason or re-words a copy string.
//
// THE ONE THING THIS COMPONENT GUARANTEES, and the reason it exists as one
// component rather than fourteen: EVERY typed state renders at IDENTICAL
// GEOMETRY. Same envelope, same body slot, same action slot, same footer, in the
// same order, in every one of the fourteen states (register §8.7). A surface can
// therefore never look "more broken" in one state than another for reasons of
// layout rather than fact, and the provenance/freshness footer is structurally
// impossible to drop — it is emitted by the envelope, not by the caller.
//
// Voice is B-8 dry-plain: condition → consequence → at most one next action. No
// jokes, no exclamation points, no mascots. S-3: what is missing, why, and THE
// ONE action that fixes it. S-2: loading keeps prior data visible, and the
// first-load skeleton is STATIC — there is no shimmer anywhere in this file or
// its stylesheet. B-1: the footer is always the last thing in the block, so a
// surface can never END on a red number.
//
// Renderer law (L4): vanilla ESM, pure string rendering, no DOM, no `await`, no
// `window.api`, delegated `data-action` only — there is not one inline handler
// in this file, and the action slot emits `data-action` attributes for the
// screen's own `handleAction` to route.
import { escapeHtml } from '../lib.js';
import { pr, prText, dspRaw, nw } from '../adapters/_shared/format.js';
import { emptyState as kitEmptyState, skeleton as kitSkeleton } from './kit/empty.js';
import { provenanceOf, provenanceTitle, provenanceGlyphHTML } from '../adapters/_shared/provenance.js';
import { stampText } from '../adapters/_shared/dataset-clock.js';
import {
  ONE_ROW,
  TYPED_STATES,
  TYPED_STATE_KEYS,
  isTypedState,
  COVERAGE_STATES,
  COVERAGE_LABEL,
  COVERAGE_DETAIL,
  COVERAGE_NEVER_EACH_OTHER,
  coverageGlyph,
  coverageLegend,
  countLabel,
  ABSENT,
  absentReason,
} from '../lib/typed-null.js';

// ── 1 · THE W1e HELPERS, PORTED VERBATIM ─────────────────────────────────────
//
// TODAY-REFINED.html:4507-4529. Register W1e says: "port these, do not re-word."

/**
 * noData(t, m, opts) → the empty/absent block, AT TWO DENSITIES.
 *
 * The artifact's comment is the specification and is worth keeping in front of
 * whoever changes this:
 *
 *   "An absent state is a real state and it has a budget like every other: a
 *    four-line explanation inside 61px of body was overflowing by up to 176px
 *    ... an absent state that does not fit its own card is the one thing an
 *    absent state must never be. At the one-row sizes the block prints its
 *    STATEMENT only; the explanation is not trimmed, it is read from the stamp's
 *    ⓘ, which sits directly above it and already carries the same words."
 *
 * `pr()`, not `escapeHtml()`, because these are FACE prose and A29 governs the
 * dates inside them (U-08 owns that mechanism).
 *
 * `opts.size` is the widget size the block is rendering at. A surface with no
 * size budget (a full-width section, a table cell's detail row) passes nothing
 * and gets both lines.
 */
export function noData(t, m, { size = null } = {}) {
  const tight = ONE_ROW(size);
  // With no statement the note stands in as the line (as guidedEmpty and the
  // chart empty state do), so a note is never lost.
  const stated = prText(t).trim();
  const line = stated || prText(m).trim();
  // 1.9 Plan B, Task 18 (ruling R84): the block is the kit's one empty state
  // (components/kit/empty.js) inside the unchanged `.nodata` / `.ndc` root,
  // which Today's grid, the quiet row (screens/today/board.js) and other
  // partials key on. `t` is the line and `m` the note; the tight size still
  // drops the note. Dates stay unbreakable through prText (U+00A0). A wrapper
  // never throws on a live screen (R55): with neither line the root is empty.
  const body = line ? kitEmptyState({ line, note: tight || !stated ? '' : prText(m) }) : '';
  return '<div class="nodata' + (tight ? ' ndc' : '') + '">' + body + '</div>';
}

// Route-plane absences need one explicit home above the animated backdrop.
// Keep the class construction closed over the two fixed variants rather than
// interpolating caller-supplied class text into the HTML envelope.
const ROUTE_ABSENCE_CLASS_NAMES = Object.freeze({
  default: 'absence-plate',
  compact: 'absence-plate absence-plate--compact',
});

export function routeAbsence(html, { className = '' } = {}) {
  const classes = className === 'compact'
    ? ROUTE_ABSENCE_CLASS_NAMES.compact
    : ROUTE_ABSENCE_CLASS_NAMES.default;
  return `<div class="${classes}">${html || ''}</div>`;
}

/**
 * absentHere(what, why, opts) → THE WORKSPACE-ABSENT STATE.
 *
 * "the fourth state, and the one artist workspaces made necessary. It is NOT a
 *  filtered window ..., NOT a captured zero, and NOT 'the rule ran and found
 *  nothing': this dataset holds no record of this class for this workspace at
 *  all. Saying that out loud is the whole point, because the only alternatives
 *  are borrowing another artist's numbers or inventing a value, and this board
 *  does neither."
 *
 * `opts.workspace` is the active workspace's display name — the artifact reads
 * it from `WS().name`, and the port takes it as an argument because a pure
 * renderer never reaches for module state that a screen owns.
 *
 * ── THE STAMP IS THE HEAD'S, NOT THE BODY'S ────────────────────────────────
 *
 * This message used to end `… to fill the card. ` + stamp + `.`, which put a
 * sentence fragment after a full stop — live QA read it off the Alerts card as
 * "…to fill the card. as of Aug 26." — and printed a provenance stamp the card
 * was ALREADY showing: every board card renders `wsrc · mark · stamp` in its
 * own head cluster (board.js `headCluster`), from the same `stamp` member these
 * callers pass here as `stampIso`. Two stamps in one card is not twice the
 * provenance; it is one claim and one echo of it, and the echo is the one that
 * reads as a broken sentence.
 *
 * So the body states the absence and stops. `asOf` / `stampIso` are still
 * ACCEPTED — every call site passes one and `absentNote`, which is read on its
 * own away from any head, still renders it — but this function no longer prints
 * one. Removing the parameters instead would have made the two helpers disagree
 * about their own signature for no gain.
 */
export function absentHere(what, why, { workspace = '', size = null, asOf = null, stampIso = null } = {}) {
  void asOf; void stampIso; // the head cluster owns the stamp — see above
  return noData(
    'No ' + what + ' for ' + workspace + ' in this dataset.',
    why + ' Nothing from another workspace is shown in its place, and no value is invented to fill the card.',
    { size },
  );
}

/**
 * absentNote(what, why, opts) → the ⓘ sentence for an absent card, in
 * sentence case (w1bi 2026-09-25: §1.1/§4.8 uppercase ban — the all-caps
 * "THIS WORKSPACE HAS NO …" and its display toUpperCase() are retired).
 * `what` is printed exactly as the caller wrote it, never case-mapped. This is
 * the sentence the stamp's ⓘ carries at the one-row sizes where `noData`
 * prints the statement alone; it is read away from any head, so it keeps its
 * stamp, in parentheses so no sentence opens in lower case.
 */
export function absentNote(what, why, { asOf = null, stampIso = null } = {}) {
  const stamp = asOf || stampText(stampIso);
  return 'This workspace has no ' + String(what) + ' in this dataset. ' + why
    + ' The card states the absence instead of filling it: another artist’s numbers are never shown here, and '
    + 'nothing is invented to stand in for them (' + stamp + ').';
}

// ── 2 · THE FOOTER — H-1, ON EVERY STATE ─────────────────────────────────────

/**
 * absenceFooter(opts) → the system-owned provenance + freshness slot.
 *
 * H-1: every number carries provenance — origin glyph + captured-at. The
 * register's verification §8.7 extends that to every STATE: the footer must be
 * "present and accurate" on all fourteen, which is why the envelope emits it
 * rather than leaving it to the caller.
 *
 * When the provenance pair is incomplete the footer says so in words instead of
 * printing half of it: a bare glyph with no date, or a date with no origin,
 * would pass a glance and fail the law. `provenanceOf().complete` is the typed
 * flag that decides which branch runs (U-08, §5.2).
 *
 * `stampIso` is the SURFACE'S OWN newest capture date, never the dataset date.
 */
export function absenceFooter({
  source = null, capturedAt = null, freshness = null, stampIso = null, note = null,
} = {}) {
  const p = provenanceOf({ source, capturedAt });
  const stamp = stampText(stampIso === null ? capturedAt : stampIso);
  const title = provenanceTitle(p, freshness);
  const mark = provenanceGlyphHTML(p, { size: 'sm' });
  const origin = p.complete
    ? escapeHtml(p.label)
    : '<span class="absence-foot-unknown">' + escapeHtml(p.key === 'unknown' ? 'source not recorded' : p.label) + '</span>';
  return '<div class="absence-foot" title="' + escapeHtml(title) + '">'
    + '<span class="absence-foot-prov">' + mark + '<span class="absence-foot-origin">' + origin + '</span></span>'
    + '<span class="absence-foot-stamp wstamp">' + escapeHtml(stamp) + '</span>'
    + (note ? '<span class="absence-foot-note">' + pr(note) + '</span>' : '')
    + '</div>';
}

// ── 3 · THE ACTION SLOT — S-3's ONE action ───────────────────────────────────

/**
 * absenceAction(action) → at most ONE next action, as a delegated button.
 *
 * S-3 says "the ONE action that fixes it", singular, and this helper takes one
 * action rather than a list so a surface cannot quietly grow a toolbar inside an
 * empty state. An action that is present but cannot run yet renders as a real
 * disabled button carrying its own reason (A25's "visible and inert" idiom) —
 * never as a live control that does nothing.
 *
 * `action` = { label, dataAction, params, disabled, reason }
 */
export function absenceAction(action) {
  if (!action || !action.label) return '';
  const params = action.params && typeof action.params === 'object' ? action.params : {};
  let attrs = '';
  for (const k of Object.keys(params)) {
    const v = params[k];
    if (v === null || v === undefined) continue;
    attrs += ' data-' + escapeHtml(String(k)) + '="' + escapeHtml(String(v)) + '"';
  }
  const disabled = !!action.disabled;
  const title = action.reason ? ' title="' + escapeHtml(action.reason) + '"' : '';
  return '<div class="absence-act">'
    + '<button type="button" class="absence-act-btn"'
    + (action.dataAction ? ' data-action="' + escapeHtml(action.dataAction) + '"' : '')
    + attrs
    + (disabled ? ' disabled aria-disabled="true"' : '')
    + title + '>' + escapeHtml(action.label) + '</button>'
    + (action.reason ? '<span class="absence-act-why">' + pr(action.reason) + '</span>' : '')
    + '</div>';
}

// ── 4 · THE FIRST-LOAD SKELETON — STATIC, NO SHIMMER (S-2) ───────────────────

/**
 * absenceSkeleton(rows) → the first-load geometry, and nothing else.
 *
 * S-2, verbatim: "static skeleton only for first-load geometry (no shimmer)."
 * The bars never move, here or in `11-absence.css` or `13-kit-empty.css` —
 * the design gate's looping-animation check (v5-design-gate check 10) would
 * catch a loop, and more to the point a shimmer is motion that carries no
 * information, which is what the law is about. The kit skeleton's one motion
 * is that it appears once, after a short hold, so a fast load shows nothing.
 */
export function absenceSkeleton(rows = 3) {
  const n = Math.max(1, Math.min(6, Number(rows) || 3));
  // 1.9 Plan B, Task 18: the kit's static rows skeleton (shown after a short
  // hold, never animated beyond that one fade) inside the unchanged root.
  return '<div class="absence-skel" aria-hidden="true">' + kitSkeleton({ kind: 'rows', rows: n }) + '</div>';
}

// ── 5 · THE FOURTEEN STATES (S-1) ────────────────────────────────────────────
//
// One exported renderer per state — fourteen distinct exports, none of which
// collapses into another (L3). Each is a thin call into the one envelope, so the
// geometry is shared by construction rather than by convention.

/**
 * absenceBlock(state, opts) → THE ENVELOPE. Every state renders through it.
 *
 * opts = {
 *   what,          the noun this section is about ("posts", "releases")
 *   why,           the surface-specific reason, appended to the state's own
 *                  explanation. Optional: the state already carries a truthful
 *                  default, and a surface that knows more says more.
 *   statement,     override the state's statement outright (a surface with its
 *   explanation,   own artifact copy — the calendar, Connections — passes these)
 *   body,          the caller's real content. S-2: on `refreshing`, `stale`,
 *                  `partial`, `zero`, `offline` and `populated` this is what
 *                  keeps prior data visible underneath the note.
 *   action,        S-3's ONE action, or nothing.
 *   size,          the widget budget size (drives the one-row density).
 *   source,        provenance vocabulary for the footer,
 *   capturedAt,    the capture date behind it,
 *   stampIso,      the surface's OWN newest capture date,
 *   freshness,     the caller's freshness phrase for the footer tooltip.
 * }
 *
 * `role="status"` is set only on the states that arrive asynchronously and
 * change what the screen is claiming — a populated section is not an
 * announcement, and announcing every render would make the live region noise.
 */
export function absenceBlock(state, opts = {}) {
  const key = isTypedState(state) ? state : 'fatal';
  const def = TYPED_STATES[key];
  const size = opts.size || null;

  const statement = opts.statement !== undefined && opts.statement !== null
    ? opts.statement
    : def.statement;
  const baseWhy = opts.explanation !== undefined && opts.explanation !== null
    ? opts.explanation
    : def.explanation;
  const explanation = [baseWhy, opts.why].filter(Boolean).join(' ');

  const bodyHtml = key === 'loading'
    ? absenceSkeleton(opts.skeletonRows)
    : (opts.body || '');

  // A state with no explanation renders at the ONE-ROW density even at a large
  // size: the artifact's tight form prints the statement alone, which is exactly
  // the honest output here. It never repeats the statement into the `.nm` slot
  // to fill the space.
  const note = statement
    ? noData(statement, explanation, { size: explanation ? size : '1x1' })
    : '';

  const live = (key === 'loading' || key === 'refreshing' || key === 'section-error'
    || key === 'fatal' || key === 'offline')
    ? ' role="status"'
    : '';

  return '<div class="absence absence--' + escapeHtml(key) + ' absence-tone--' + escapeHtml(def.tone) + '"'
    + ' data-absence="' + escapeHtml(key) + '"'
    + (size ? ' data-absence-size="' + escapeHtml(size) + '"' : '')
    + live + '>'
    + '<div class="absence-body">' + bodyHtml + note + '</div>'
    + absenceAction(opts.action)
    + absenceFooter({
      source: opts.source,
      capturedAt: opts.capturedAt,
      freshness: opts.freshness,
      stampIso: opts.stampIso === undefined ? null : opts.stampIso,
      note: opts.footNote,
    })
    + '</div>';
}

/** 1 · initial loading — nothing read yet; static first-load geometry. */
export function loadingState(opts) { return absenceBlock('loading', opts); }
/** 2 · refresh with stale data visible — S-2: the previous reading stays on screen. */
export function refreshingState(opts) { return absenceBlock('refreshing', opts); }
/** 3 · populated — the same envelope, so the footer and geometry do not move. */
export function populatedState(opts) { return absenceBlock('populated', opts); }
/** 4 · valid zero / quiet — a MEASURED zero. H-2's other half: 0 is a real value. */
export function quietZeroState(opts) { return absenceBlock('zero', opts); }
/** 5 · no filter results — hidden, not missing, and not zero. */
export function noFilterResultsState(opts) { return absenceBlock('no-results', opts); }
/** 6 · never configured — no configuration exists, so there was nothing to read. */
export function neverConfiguredState(opts) { return absenceBlock('unconfigured', opts); }
/** 7 · no capture yet — absence says nothing. Never a zero. */
export function noCaptureYetState(opts) { return absenceBlock('uncaptured', opts); }
/** 8 · sparse / partial — gaps are drawn as gaps and never joined across (H-4). */
export function sparsePartialState(opts) { return absenceBlock('partial', opts); }
/** 9 · stale / delayed — older than its own cadence, with the values still shown. */
export function staleDelayedState(opts) { return absenceBlock('stale', opts); }
/** 10 · private / permission — refused, and nothing is inferred from the refusal. */
export function privatePermissionState(opts) { return absenceBlock('private', opts); }
/** 11 · unsupported — H-12: a capability fact, not a gap in the record. */
export function unsupportedState(opts) { return absenceBlock('unsupported', opts); }
/** 12 · recoverable section error — the rest of the screen is unaffected. */
export function sectionErrorState(opts) { return absenceBlock('section-error', opts); }
/** 13 · fatal error — nothing was read, so nothing below is a reading. */
export function fatalErrorState(opts) { return absenceBlock('fatal', opts); }
/** 14 · offline — the last capture stored locally, labelled as such. */
export function offlineState(opts) { return absenceBlock('offline', opts); }

/** The fourteen renderers, keyed. Used by `renderTypedState` and by the gate. */
export const TYPED_STATE_RENDERERS = Object.freeze({
  loading: loadingState,
  refreshing: refreshingState,
  populated: populatedState,
  zero: quietZeroState,
  'no-results': noFilterResultsState,
  unconfigured: neverConfiguredState,
  uncaptured: noCaptureYetState,
  partial: sparsePartialState,
  stale: staleDelayedState,
  private: privatePermissionState,
  unsupported: unsupportedState,
  'section-error': sectionErrorState,
  fatal: fatalErrorState,
  offline: offlineState,
});

/**
 * renderTypedState(key, opts) → the dispatcher.
 *
 * An unrecognised key renders `fatal` rather than nothing: a state the renderer
 * cannot name is a failure of the renderer, and a silent blank would hide it.
 */
export function renderTypedState(key, opts) {
  const fn = TYPED_STATE_RENDERERS[key];
  return fn ? fn(opts) : fatalErrorState(opts);
}

// ── 6 · THE COVERAGE VOCABULARY, RENDERED (A4) ───────────────────────────────

/**
 * coverageGlyphHTML(state, opts) → the coverage mark, or `''`.
 *
 * `''` — not a substitute glyph — when the surface prints no mark for that
 * state: the calendar has no glyph for a true zero (the count is the mark) and
 * the Connections ledger has no `recovered` state. Borrowing a neighbour's glyph
 * is exactly how four states become three, which is A4.
 *
 * Shape-only and colour-neutral (H-7): the class carries no colour and the glyph
 * inherits `currentColor`.
 */
export function coverageGlyphHTML(state, { surface = 'calendar', title = null } = {}) {
  const g = coverageGlyph(state, surface);
  if (g === null) return '';
  const tip = title || COVERAGE_DETAIL[state] || '';
  return '<span class="cov-glyph cov-glyph--' + escapeHtml(state) + '"'
    + (tip ? ' title="' + escapeHtml(tip) + '"' : '')
    + '>' + escapeHtml(g) + '</span>';
}

/**
 * coverageLegendHTML(opts) → the printed legend, built FROM the vocabulary.
 *
 * Built from `coverageLegend()` so the legend can never list a glyph the
 * renderer does not print or omit one it does. The Connections surface also
 * prints its "never rendered as each other" line, which is the sentence that
 * makes the legend a claim rather than a decoration.
 */
export function coverageLegendHTML({ surface = 'calendar', note = true, printed = false } = {}) {
  const rows = coverageLegend(surface, { printed });
  let out = '<div class="cov-legend" data-cov-surface="' + escapeHtml(surface) + '">';
  for (const r of rows) {
    const mark = r.glyph === null
      ? '<span class="cov-glyph cov-glyph--none" aria-hidden="true"></span>'
      : coverageGlyphHTML(r.state, { surface, title: r.detail });
    out += '<div class="cov-legrow"'
      + (r.detail ? ' title="' + escapeHtml(r.detail) + '"' : '')
      + '>' + mark
      + '<span class="cov-legtext"><b>' + escapeHtml(r.label) + '</b>'
      + (r.meaning ? ' · ' + escapeHtml(r.meaning) : '') + '</span></div>';
  }
  if (note && surface === 'connections') {
    out += '<div class="cov-legnote" title="' + escapeHtml(COVERAGE_NEVER_EACH_OTHER) + '">'
      + '— never rendered as each other</div>';
  }
  return out + '</div>';
}

/**
 * coverageCellHTML(state, opts) → a single cell that has no value and knows why.
 *
 * The tabular sibling of the legend, and the shape a calendar day cell, a
 * connections row and a table cell all share. `opts.count` is printed ONLY for
 * `true-zero`, because that is the one of the four states where a number is the
 * honest mark; the other three print their glyph and their reason.
 */
export function coverageCellHTML(state, { surface = 'calendar', count = null, reason = null } = {}) {
  if (COVERAGE_STATES.indexOf(state) < 0) return '';
  const tip = reason || COVERAGE_DETAIL[state] || '';
  const mark = state === 'true-zero' && typeof count === 'number'
    ? '<span class="cov-count">' + escapeHtml(String(count)) + '</span>'
    : coverageGlyphHTML(state, { surface, title: tip });
  return '<span class="cov-cell cov-cell--' + escapeHtml(state) + '"'
    + (tip ? ' title="' + escapeHtml(tip) + '"' : '')
    + '>' + mark + '</span>';
}

// ── 7 · GUARDED DENOMINATORS, RENDERED (CAP-40 / CAP-41) ─────────────────────

/**
 * countLabelHTML(rec, opts) → `N of M`, or the explicit unknown.
 *
 * The label NEVER implies completeness by omission: when the denominator is
 * unknown it says `total unknown` in words, and when nothing was read at all it
 * refuses rather than printing `0`. `observed: 0, expected: M` renders `0 of M`
 * — a zero read, which is not a failure to read.
 */
export function countLabelHTML(rec, { read = null } = {}) {
  const label = countLabel(rec, { read });
  if (label === null) return '';
  const unknown = label.indexOf('unknown') >= 0;
  return '<span class="gd-count' + (unknown ? ' gd-count--unknown' : '') + '">' + escapeHtml(label) + '</span>';
}

/**
 * roleStateHTML(state, opts) → the three-valued role chip.
 *
 * `partial` RENDERS DISTINCTLY — that is the whole of CAP-40's second clause,
 * and the reason there is no boolean "done" anywhere in this file.
 */
export function roleStateHTML(state, { label = null } = {}) {
  const k = String(state || 'missing');
  return '<span class="role-state role-state--' + escapeHtml(k) + '">'
    + escapeHtml(label || k) + '</span>';
}

// ── 8 · THE ONE-LINE FORMS ───────────────────────────────────────────────────

// ── A223 (POLISH ITER-1, L11) · THE ABSENCE VOCABULARY, MADE VISIBLE ─────────
//
// MEASURED DEFECT: `absentInline()` returned `<span class="gap-mark"
// title="…">—</span>` — the reason lived ONLY in a native `title`, so it was
// invisible in every screenshot, unreachable by keyboard, and absent from the
// accessibility tree. On Explore's scope rail two of three chips were an
// unlabelled U+2014 capsule (B257: `.xscopes` children measured
// `[{t:'Elias Thorne'},{t:'—',codePoints:[8212]},{t:'SP'}]` on timing and
// geography, while growth/outliers/cross-platform labelled the identical slot);
// on Music a service cell was a lone dash beside three real figures.
//
// DESIGN-STANDARD §10 is explicit that absence is a DESIGN ELEMENT graded on
// placement, register and consistency, and §7 requires "typed absence with the
// reason visible (not title-attribute-only)". §5 forbids a glyph-only signal.
//
// THE RULE THIS PRIMITIVE NOW PUBLISHES AND ENFORCES, app-wide:
//   (a) an absence renders as a TYPED NOUN PHRASE at the label register —
//       never at the display register, never as a bare glyph;
//   (b) its reason is on the surface (the phrase) and in the accessibility
//       tree (`aria-label`), not in a `title` alone;
//   (c) never-stored / in-flight / terminal never render as each other.
//
// The `◇` lozenge is NOT the signal — it is the same leading mark Connections'
// own honest-gap idiom already carries ("◇ no cadence", "◇ ungraded
// connections", "◇ absent ≠ 0") and Explore's A230 slot adopted. The WORD
// beside it is the signal, which is why it is never omitted.
//
// WHERE THE WORD COMES FROM — deterministic, never invented (L2):
//   1. an explicit `opts.label`, when a surface knows its own noun;
//   2. `what` verbatim, when the caller already phrased it as an absence
//      ("no active artist", "window unknown", "connections unread") — those
//      call sites named the slot correctly and are simply reprinted;
//   3. otherwise a classification of the caller's OWN reason string into the
//      short vocabulary below. Nothing here re-derives a fact: the reason was
//      already written by the call site, and this only picks which of nine
//      existing phrases states it in ≤12 characters.
const ABSENT_PHRASE = 'not on file';
const ABSENT_SELF_TYPED = /^(no|not|never|none|un)\b|unknown|unread|missing|absent/i;
const ABSENT_RULES = [
  [/prior (capture|total)|second (snapshot|capture)|compare|trend needs/i, 'no baseline'],
  [/without a [a-z ]*name|reported without|has no name|no name (was|is)/i, 'not named'],
  [/not exposed|does not expose|doesn.t expose|not provided by/i, 'not exposed'],
  [/left no|no written/i, 'none given'],
  [/not been read|has not read|unread/i, 'not read'],
  [/no workspace is selected|nothing is selected/i, 'none selected'],
  [/is connected|no .*connected/i, 'none connected'],
  [/captur/i, 'not captured'],
  [/report/i, 'not reported'],
  [/record|logged/i, 'not recorded'],
];

/** The nine typed phrases, exported so a gate can assert the vocabulary is closed. */
export const ABSENT_PHRASES = Object.freeze([
  'no baseline', 'not named', 'not exposed', 'none given', 'not read',
  'none selected', 'none connected', 'not captured', 'not reported',
  'not recorded', ABSENT_PHRASE,
]);

/** absentPhrase(what, why) → the visible noun phrase. Pure, deterministic. */
export function absentPhrase(what, why) {
  const w = String(what || '').trim();
  if (w && ABSENT_SELF_TYPED.test(w)) return w;
  const reason = String(why || '');
  for (const [re, phrase] of ABSENT_RULES) if (re.test(reason)) return phrase;
  return ABSENT_PHRASE;
}

/**
 * absentInline(what, why, opts) → the tabular one-liner.
 *
 * The `.gap-mark` idiom that already exists in this tree (`00-base.css:6213`):
 * a single cell that has no value AND KNOWS WHY. Reused rather than replaced,
 * because a second dotted-underline dialect would be exactly the per-surface
 * reimplementation A6 forbids. This wrapper is here so a caller reaches for the
 * absence engine and gets the existing mark, instead of hand-rolling one.
 *
 * RECORDED ELEVATION (FR-P4): the mockups draw a bare dash in these slots. This
 * prints the typed phrase instead — §10/§7/§5 above. Reversible in one place:
 * this function.
 */
export function absentInline(what, why, { label = null } = {}) {
  const reason = [what, why].filter(Boolean).join(' — ');
  const phrase = label || absentPhrase(what, why);
  return '<span class="gap-mark" title="' + escapeHtml(reason) + '"'
    + ' aria-label="' + escapeHtml(reason) + '">'
    + '<span class="gap-mark-g" aria-hidden="true">◇</span>'
    + '<span class="gap-mark-t">' + escapeHtml(phrase) + '</span></span>';
}

/**
 * absentDate(iso, why) → a date slot that is absent, in the display register.
 *
 * A29 still applies to the slot that has no date: the fallback must not wrap
 * either, and it must carry its reason.
 */
export function absentDate(iso, why) {
  if (iso) return nw(dspRaw(iso));
  // A223: a date slot is a value slot, so it takes the same typed phrase rather
  // than the dash it used to print. `nw()` still applies — the phrase must not
  // wrap inside a date column any more than a date may.
  const reason = why || 'No capture date on the record.';
  return '<span class="gap-mark nd" title="' + escapeHtml(reason) + '"'
    + ' aria-label="' + escapeHtml(reason) + '">'
    + '<span class="gap-mark-g" aria-hidden="true">◇</span>'
    + '<span class="gap-mark-t">' + escapeHtml(absentPhrase(null, reason)) + '</span></span>';
}

// ── 9 · absent(reason): THE 1.6 ABSENT VALUE (DESIGN-1.6 §4.7, §4.2) ─────────
//
// optimize-16 wave 1b, unit 1.8 (2026-09-25). "—" (--text-2/500) plus a
// reason from the ONE fixed list (`ABSENT_REASONS`, lib/passport-format.js,
// re-exported by lib/typed-null.js). Three sizes:
//   inline  "— not collected by this app"            (sentences, tiles)
//   cell    the dash on the numeric column's right edge, the SHORT reason on
//           the sub-line ("not collected")           (tables, dense rows)
//   hero    a hero-size dash that ALWAYS carries its reason line, including
//           in skeletons                              (tile values)
// A reason outside the fixed list is never invented: inline and cell print
// the bare dash; a hero prints "No reason recorded", because a hero dash
// with no line reads as a zero-width failure. The ◇/◌ absence glyphs are not
// used here (◇ now means "stand-in", G-DIAM); `absentInline` above keeps its
// legacy markup until the wave-2 screens move to this component.

/**
 * absent(reason, vars, { size }) → the absent value.
 * `reason` is an ABSENT_REASONS key or a typed null (its detail supplies the
 * vars); `vars` fills {platform}, {type}, {step}, {date}, {cause}, {k}.
 */
export function absent(reason = null, vars = null, { size = 'inline' } = {}) {
  const full = absentReason(reason, vars);
  const short = absentReason(reason, vars, { short: true });
  const label = full ? 'No value: ' + full : 'No value';
  if (size === 'cell') {
    return '<span class="pp-ab pp-ab--cell" role="img" aria-label="' + escapeHtml(label) + '"'
      + (full ? ' title="' + escapeHtml(full) + '"' : '') + '>'
      + '<span class="pp-ab__dash" aria-hidden="true">' + ABSENT + '</span>'
      + (short ? '<span class="pp-ab__why" aria-hidden="true">' + escapeHtml(short) + '</span>' : '')
      + '</span>';
  }
  if (size === 'hero') {
    return '<span class="pp-ab pp-ab--hero">'
      + '<span class="pp-ab__dash" aria-hidden="true">' + ABSENT + '</span>'
      + '<span class="pp-ab__why">' + escapeHtml(full || 'No reason recorded') + '</span>'
      + '</span>';
  }
  return '<span class="pp-ab pp-ab--inline">'
    + '<span class="pp-ab__dash" aria-hidden="true">' + ABSENT + '</span>'
    + (full ? '<span class="pp-ab__why">' + escapeHtml(full) + '</span>' : '<span class="pp-vh">No value</span>')
    + '</span>';
}

/** absentCell(reason, vars) → `absent(reason, vars, { size: 'cell' })`. */
export function absentCell(reason = null, vars = null) {
  return absent(reason, vars, { size: 'cell' });
}

/** The fourteen keys, re-exported so a view imports one module, not two. */
export { TYPED_STATE_KEYS, TYPED_STATES, COVERAGE_STATES, COVERAGE_LABEL };
