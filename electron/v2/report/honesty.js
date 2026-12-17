'use strict';

// THE E-8 HONESTY PAYLOAD — "honesty travels with the export".
//
// Inside the app a wrong number is one refresh from correction; a PDF on someone
// else's desk is not. So every serialized section carries, as STRUCTURED FIELDS
// (never prose the document renderer has to parse), the same honesty the screen
// shows: what it is as of, what scope it is under, what it came from and at what
// tier, what is stale, what got counted out of what, and which figures are
// labelled orientation totals rather than real sums.
//
// EVERY SECTION CARRIES ALL SEVEN KEYS, always, including sections that are
// empty or unavailable — an unavailable section still has a scope and an as-of,
// and "the honesty was omitted because there was nothing to say" is exactly the
// habit E-8 forbids. `makeHonesty` therefore normalizes rather than validates:
// missing input becomes an explicit empty, never an absent key.
//
// H-10 lives in `orientationTotals`. A figure that adds across platforms is
// never a sum in this app; it is an orientation total and must print labelled.
// Serializing it as a typed entry (not a footnote string) is what stops the
// print renderer from quietly dropping the label to tidy a layout.

/** The exact key set every section's honesty payload carries. Tested. */
const HONESTY_KEYS = Object.freeze([
  'asOf', 'scope', 'sources', 'stale', 'limits', 'orientationTotals', 'methods',
]);

function _arr(v) { return Array.isArray(v) ? v : []; }
function _str(v) { return typeof v === 'string' ? v : ''; }

/**
 * @typedef  {object} HonestySource
 * @property {string} label      owner-language source name ("Apple Music · per-song capture")
 * @property {string} tier       provenance tier as the app already ranks it
 * @property {string|null} capturedAt  ISO instant of the capture this section read
 *
 * @typedef  {object} HonestyStale
 * @property {string} what       what is stale ("Spotify followers")
 * @property {string} why        owner-language reason ("no capture since Aug 12")
 *
 * @typedef  {object} HonestyLimit
 * @property {string} what       what was counted ("releases")
 * @property {number|null} counted
 * @property {number|null} of
 * @property {string} why        why the rest were left out
 *
 * @typedef  {object} HonestyOrientationTotal
 * @property {string} label      the figure's label
 * @property {string} why        why it is orientation-only (H-10)
 */

/**
 * makeHonesty(input) → the normalized E-8 payload.
 *
 * @param {object}   [input]
 * @param {string}   [input.asOf]    dataset clock for this section (ISO), never wall clock
 * @param {string}   [input.scope]   the scope line this section prints (E-5)
 * @param {HonestySource[]}            [input.sources]
 * @param {HonestyStale[]}             [input.stale]
 * @param {HonestyLimit[]}             [input.limits]
 * @param {HonestyOrientationTotal[]}  [input.orientationTotals]
 * @param {string[]} [input.methods]  methodology lines for the colophon
 */
function makeHonesty(input = {}) {
  return {
    // null, not '' — "this section has no dataset clock" is a fact the renderer
    // prints differently from an empty string it might mistake for a date.
    // 2026-09-25 optimize-16 w0r (r4-report): ALWAYS a YYYY-MM-DD capture
    // day. A serializer that hands over an instant ('2026-07-13T16:09:00.059Z'
    // from a pitch event row) gets its day; anything that is not a date is
    // null rather than a string a renderer might print as one.
    asOf: _isoDay(input.asOf),
    scope: _str(input.scope),
    sources: _arr(input.sources).map((s) => ({
      label: _str(s && s.label),
      tier: _str(s && s.tier) || 'unknown',
      capturedAt: (s && s.capturedAt) ? String(s.capturedAt) : null,
    })),
    stale: _arr(input.stale).map((s) => ({
      what: _str(s && s.what),
      why: _str(s && s.why),
    })),
    limits: _arr(input.limits).map((l) => ({
      what: _str(l && l.what),
      counted: Number.isFinite(l && l.counted) ? l.counted : null,
      of: Number.isFinite(l && l.of) ? l.of : null,
      why: _str(l && l.why),
    })),
    orientationTotals: _arr(input.orientationTotals).map((o) => ({
      label: _str(o && o.label),
      why: _str(o && o.why) || 'Adds figures captured on different days from different services — orientation only, never a total.',
    })),
    methods: _arr(input.methods).filter((m) => typeof m === 'string' && m),
  };
}

// ── THE REPORT PERIOD ────────────────────────────────────────────────────────
//
// OWNER DEFECT (live-QA follow-up): the composer had an AS-OF but no PERIOD.
// `composition.window` existed all the way down to the store's `window_json`
// and nothing ever put a span in it, so every report composed with an empty
// window, the cover printed "all captures", and each section quietly applied
// whatever default its own read model happened to carry — Totals & trends, for
// one, defaults `rangeDays` to 90 (trends-read-model.js:229), so a document
// that SAID "all captures" was already printing ninety days of trend. That is
// the mismatch this vocabulary closes: ONE period, chosen by the reader,
// printed on the cover, and applied — or explicitly declared inapplicable — by
// every section beneath it.
//
// THE PERIOD IS A SPAN, NOT AN ANCHOR PAIR. `window.days` (0 = all captures) is
// the field the composer's chips write, and it is deliberately NOT expanded
// into a start/end pair here: each windowable read model anchors its own span
// on the fact it knows best (trends on the artist's LATEST CAPTURE DATE,
// coverage and the briefing on now, discography on its as-of cap), and a
// composer that fabricated one wall-clock pair and pushed it into all of them
// would silently re-anchor reads that were already honestly anchored. An
// explicit `start`/`end` pair remains legal in the persisted shape for a caller
// that genuinely has two dates.
//
// THE DAY OPTIONS ARE EXPLORE'S OWN (screens/explore/families.js:81 —
// 30/90/180/365), plus "all captures", so the reader meets one period
// vocabulary across the product rather than a second one invented here.

/** The day spans a report period may be set to. 0 ("all captures") is implicit.
 *  2026-09-25 optimize-16 w0-4: 7 added — the Weekly check preset's period
 *  (the owner's most frequent job) and the report's default. */
const WINDOW_DAY_OPTIONS = Object.freeze([7, 30, 90, 180, 365]);

/**
 * windowDays(ctx) → the report period's span in days, or 0 for "all captures".
 * The single reader of `ctx.window.days`, so no serializer re-derives it.
 */
function windowDays(ctx) {
  const win = (ctx && ctx.window && typeof ctx.window === 'object') ? ctx.window : null;
  if (!win) return 0;
  return (Number.isInteger(win.days) && win.days > 0) ? win.days : 0;
}

/**
 * periodLabel(win) → the period in owner language ("last 90 days"), used by
 * every scope line AND by the cover, so the two can never disagree.
 *
 * An explicit `label` still wins: a caller that has a better sentence for its
 * own window keeps it. 365 reads as "last 12 months" because that is how the
 * rest of the product says it (families.js's WIN_LABELS).
 */
function periodLabel(win) {
  const w = (win && typeof win === 'object') ? win : {};
  if (_str(w.label)) return _str(w.label);
  const days = (Number.isInteger(w.days) && w.days > 0) ? w.days : 0;
  if (days) return days === 365 ? 'last 12 months' : `last ${days} days`;
  if (w.start && w.end) return `${w.start} to ${w.end}`;
  if (w.end) return `through ${w.end}`;
  return 'all captures';
}

/**
 * windowLimit(ctx, why) → the E-8 limit a section prints when the chosen period
 * does NOT narrow what it read, or null when there is no period in force.
 *
 * THE POINT IS THE OPPOSITE OF A DISCLAIMER. A reader who sets the report to 90
 * days is entitled to know which sections that 90 days actually reached. A
 * section that cannot be windowed and says nothing is indistinguishable, on the
 * page, from one that was windowed — so it declares it, in the same honesty
 * payload every other caveat travels in, and the print renderer shows it
 * beside the section it belongs to. Under "all captures" there is nothing being
 * ignored, so nothing is declared: null, not an empty caveat.
 */
function windowLimit(ctx, why) {
  if (!windowDays(ctx)) return null;
  return limit('report period', null, null, String(why || ''));
}

/**
 * periodWindow(ctx, days?) → `{ days, start, end }` for a headline's `window`,
 * or null under "all captures".
 *
 * 2026-09-25 optimize-16 w0-4. The END is a CAPTURE date: an explicit
 * `window.end` when a caller genuinely has one, otherwise the artist's newest
 * capture (`ctx.captureClock`, set once by compose.js from ./capture-clock).
 * Never the wall clock. `start` is `days - 1` back from it, both ends inclusive
 * — the same span pitching.js and content.js already print. With no capture
 * clock the dates are null and only the span is stated.
 */
function periodWindow(ctx, days) {
  const span = Number.isInteger(days) && days > 0 ? days : windowDays(ctx);
  if (!span) return null;
  const win = (ctx && ctx.window && typeof ctx.window === 'object') ? ctx.window : {};
  const end = _isoDay(win.end) || _isoDay(ctx && ctx.captureClock);
  if (!end) return { days: span, start: null, end: null };
  const start = _isoDay(win.start && win.end ? win.start : null)
    || new Date(Date.parse(`${end}T00:00:00Z`) - (span - 1) * 86400000).toISOString().slice(0, 10);
  return { days: span, start, end };
}

function _isoDay(v) {
  if (v == null) return null;
  const s = String(v).slice(0, 10);
  return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : null;
}

/**
 * captureDay(...values) → the newest YYYY-MM-DD among capture timestamps, or
 * null. A serializer's `asOf` is built with this from the dates of the rows it
 * actually printed — never from a read model's `generatedAt`.
 */
function captureDay(...values) {
  let best = null;
  for (const v of values.flat()) {
    const d = _isoDay(v);
    if (d && (!best || d > best)) best = d;
  }
  return best;
}

/**
 * throughFor(ctx, platformKeys) → the newest capture date among the services
 * named, from the capture clock's per-service dates (compose.js puts them on
 * `ctx.captureSources`), or null. For a section whose rows carry no capture
 * date of their own (post rows carry a publish date, not a capture date).
 */
function throughFor(ctx, platformKeys) {
  const sources = (ctx && Array.isArray(ctx.captureSources)) ? ctx.captureSources : [];
  if (!sources.length) return null;
  const { reportPlatformLabel } = require('./platform-labels');
  const labels = new Set((Array.isArray(platformKeys) ? platformKeys : [])
    .filter(Boolean).map((k) => reportPlatformLabel(k)));
  return captureDay(sources.filter((s) => s && labels.has(s.label)).map((s) => s.through));
}

/**
 * scopeLine(ctx) → the sentence a section prints its scope as (E-5).
 *
 * One builder, used by every serializer, so no two sections can describe the
 * same scope two ways. Streaming sections pass `artistLevel: true` and get the
 * artist sentence even under a persona scope — because streaming IS artist-level
 * (CLAUDE.md), and printing a persona scope over an artist-level figure would be
 * the document claiming a filter it never applied.
 */
function scopeLine(ctx = {}, { artistLevel = false } = {}) {
  const artist = _str(ctx.artistName) || 'this artist';
  const win = ctx.window && typeof ctx.window === 'object' ? ctx.window : {};
  // ONE period sentence, shared with the cover. Before the period control this
  // was a three-way fallback written out here; it now delegates so a scope line
  // and a cover can never describe the same window two ways.
  const period = periodLabel(win);

  if (artistLevel || !ctx.personaId) {
    const suffix = (!artistLevel && !ctx.personaId) ? '' : ' · artist total (streaming is never persona-scoped)';
    return `${artist} · ${period}${suffix}`;
  }
  const persona = _str(ctx.personaName) || 'one persona';
  return `${artist} · ${persona} · ${period}`;
}

/** A source entry, so serializers never hand-build the shape. */
function source(label, tier, capturedAt) {
  return { label, tier: tier || 'unknown', capturedAt: capturedAt || null };
}

/** A counted-limit entry ("top 8 of 41 releases"). */
function limit(what, counted, of, why) {
  return { what, counted, of, why };
}

module.exports = {
  HONESTY_KEYS, makeHonesty, scopeLine, source, limit,
  WINDOW_DAY_OPTIONS, windowDays, periodLabel, windowLimit, periodWindow, captureDay, throughFor,
};
