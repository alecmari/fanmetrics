// components/chart-kernel.js — THE CHART KERNEL: one honest drawing engine
// for every chart (DESIGN-1.6 §4.9, DESIGN-BRIEF §5 rules K0–K23, AUDIT-PLAN
// theme I; unit 0.10, optimize-16 wave 0b, 2026-09-25).
//
// Every line, sparkline, interval bar, ring and small multiple a Wave 2 screen
// draws goes through this module. It ENFORCES the rules below; they are not
// styling advice, and no option turns them off.
//
// ── The data contract (K0) ──────────────────────────────────────────────────
// A series is typed. `defineSeries()` refuses (throws ChartKernelError) any
// series without a `metricKind`, and every point carries its own source and
// provenance:
//
//   defineSeries({
//     id, label: '@themrsynthman', noun: 'followers', platform: 'instagram_2',
//     metricKind: 'level',            // KERNEL_KINDS below
//     expectedDays: 7,                // the collector's own interval (optional)
//     step: null,                     // rounding step for rounded readings
//     usual: { ok, median, swing, k, need, kind } | null,   // unit 0.12
//     jump: { from, to, text } | null,                      // unit 0.12
//     gapCauses: [{ from, to, cause }],                     // "sign-in needed"
//     sourceNouns: { og_likes: 'page likes' },
//     methodWords: { for_artists: 'Spotify for Artists' },
//     points: [{ t, v, source, provenance, method, exact, display, step,
//                carried, window, capturedAt, revisedFrom, noun, special }],
//   })
//
//   · `t` is a `YYYY-MM-DD` day or an instant; days are placed on the Central
//     calendar exactly as lib/passport-format.js files them.
//   · `v` null (or anything that is not a number) is an ABSENCE: it lifts the
//     pen and never becomes 0.
//   · `exact`: null (exact) | 'rounded' (the platform rounded it: hollow, not
//     joined) | 'standin' (◇ a stand-in measure, e.g. Facebook page likes in a
//     followers slot) | 'partial' (◐ a partial sample).
//   · `carried`: a value carried forward with no new reading (dotted).
//   · `window`: the recorded rolling window of this reading (rolling kinds
//     only). Unwindowed readings never share a line with windowed ones.
//
// ── The drawing rules ───────────────────────────────────────────────────────
// K1  one y-axis; kinds never mix on one axis (planPanels → small multiples).
// K2  ranges > 10× apart → small multiples on one shared date axis, each panel
//     labelled top and bottom, "Scales differ".
// K3  indexed overlay only when every series is the same kind, has a real
//     reading near the shared start and starts at 100 or more (indexCheck).
// K5  x is real time, spaced by date, ticks on calendar boundaries. A
//     days-since axis is used only where a caller declares it.
// K6  straight segments only; a small dot at every capture.
// K7  two readings join only when they are at most `joinDays` apart:
//     1.5 × the collector's expected interval, or 2 × the series' own rhythm
//     when none is declared, never more than MAX_JOIN_DAYS (10).
// K8  a longer gap draws no line of any kind, and a hatched band labelled
//     "No capture · Jul 16 – Aug 10 · 25 days".
// K9  a source switch ends one line and starts another (↻ rule + chip); a
//     method seam keeps the line but blocks every change across it (⇄); a
//     window change is a break (⟂). Where sources overlap in time, both show.
// K10 no change figure spans a switch, a seam or a window change.
// K11 bars and filled areas start at zero. There is no option to change it.
// K12 a line may start above zero; the kernel then labels the floor ("Axis
//     starts at 27,400"), draws a break glyph and leaves ~¼ of the height
//     below the data.
// K13 minimum y-span = max(2% of the latest value, 5 rounding steps, 20).
// K14–16 sparklines cover exactly the window of the number beside them, end on
//     that number, scale to their own data, break at gaps, and draw dots only
//     under 3 points (renderSpark).
// K19 interval bars span the time between readings; uneven intervals are
//     drawn as a weekly rate, with a note.
// K20 every chart has a one-line summary (aria-label), a screen-reader
//     description listing its breaks, a "View as table" and a footer.
// K21 posts are ticks under the axis, never a second line.
// Colour comes from the platform (seriesPaint), never from series order.
//
// ── One point record ────────────────────────────────────────────────────────
// pointRecords() builds one record per reading. The same record feeds the
// tooltip (`data-cv` + `data-pr` on each hit), the Lens (change and "vs usual"
// read from `data-pr`, components/lens.js) and the "View as table" rows.
//
// ── Weekly change: the default encoding for audience counts (w2c) ──────────
// 2026-09-27 optimize-16 w2c, owner ruling "weekly-change bars by default".
// A follower (or any level / cumulative) count is drawn as each week's gain
// on a zero line, the usual week as a faint band, this week's bar
// highlighted, and the running total (the line) one click away. THE API
// (Today and every other screen call exactly this; never fork it):
//
//   const m = weeklyChange(seriesOrPoints, {
//     window: { from, to },     // the weeks drawn (or weeks: 12)
//     rounding: 'sig3',         // points with no step: usual.js rounding kind
//     endDate, baseDate,        // anchor / a shared base day (Roster, §4.3)
//     usual,                    // a usualFor() result or a passport compare.usual
//     platform, noun, label, now,
//   });
//   m → { ok, reason, current, bars:[…], usual, switches, comparison, … }
//     reason 'not-cumulative' for rolling gauges and rates: draw the line.
//   renderWeeklyBars(m, { width, height, toolbar, table, footer, summary, markers })
//                              → the full chart (role=img, View as table,
//                                labels outside the plot)
//   renderWeeklySpark(m, { width, height, change })
//                              → a table-cell spark ('' when this week's bar
//                                is not `change`, the number beside it)
//   weeklyHeroText(m, { platform })
//                              → "+8,851 this week · a usual week is about +18"
//   weeklyBarText(bar), weeklySummary(m), weeklyUsualWords(m)
// The face switch lives in components/weekly-bars.js: weeklyMode(family),
// weeklyToggle(family), weeklyFaces(family, mode, { bars, total }) — family
// 'followers' is shared by Roster, Audience and Present.
// Rules (enforced, no option turns them off): a bar is only the difference
// between two readings of the same source (Rule W, adapters/_shared/usual.js:
// this week = weeklyComparison, earlier weeks = the chained weeklyHops the
// usual is computed from); a week not 6–8 days long is drawn per week and
// labelled; readings more than 10 days apart are a hatched gap, never a bar
// and never 0; rounded readings carry ≈ and a change under one step is "No
// measurable change"; losses are --bad, never --warn.
//
// ── Adaptive scale + broken outlier bar (2026-09-27 optimize-16 figure-first) ─
// The axis fits the chart's OWN data (`_wkTightDomain`), not a fixed range, so
// a quiet artist's bars are never flattened by another chart's scale. Within
// one chart: when the largest bar's magnitude is more than
// `OUTLIER_CAP_RATIO` (5×) the SECOND-largest, drawing the axis to the
// outlier's own height would flatten every other week to a hairline (the
// owner's case: this week +8,851 against a usual week of about ±70). Instead
// `_wkOutlierCap` picks a readable cap — a nice tick just above the
// second-largest bar — and the axis is drawn to that cap (`renderWeeklyBars`,
// `renderWeeklySpark`). The outlier bar is drawn BROKEN: its rect is clipped
// at the cap, two small diagonal cuts mark the break, and (in
// `renderWeeklyBars`; the spark stays label-free, decorative-only) its TRUE
// value is printed beside it via `weeklyBarText(bar)` — the same text the
// table row and the hero line already show. Capping the axis only changes
// how tall a bar is DRAWN; the number beside it, the table row, and every
// other reader of `bar.change` are never touched, so a capped bar's true
// value is never hidden. The usual band and every other week's bar keep
// their real, un-clipped height, which is the whole point of the cap.
//
// Renderer law: vanilla ESM, pure string functions, no DOM, no fetch, no
// clock. escapeHtml() on every interpolated string; coordinates are numbers.
// Dates and numbers are formatted ONLY by lib/passport-format.js (unit 0.6).
//
// Styling: the SVG carries its own presentation attributes (token colours), so
// it draws correctly with no stylesheet. The HTML frame (summary, legend,
// footer, table) uses `ck-*` classes from styles/12-chart-kernel.css.
import { escapeHtml } from '../lib.js';
import {
  APPROX, THIN, EN_DASH, DAY_BASIS_NOTE,
  toNumber, parseWhen, fmtDay, fmtWindow, fmtCount, fmtSigned, fmtPct,
  fmtAxis, fmtMoment, describeChange, fmtCompare,
} from '../lib/passport-format.js';
import {
  prepareReadings, weeklyComparison, weeklyHops, hopBetween, seamBetween, usualFor,
  usualSentence, changeText,
} from '../adapters/_shared/usual.js';
import { platformStroke, niceStep, _hitIndices, sofarPattern, SOFAR_WORD, SOFAR_FILL_OPACITY } from './chart-core.js';
import { placeLabel, labelRect, encodeCands, encodeRects } from './label-place.js';
import { pfDash, pfShape, platformIdentity } from '../platform-palette.js';
import { eventMarkersSvg, eventKind, eventGlyph, EVENT_MIXED, noteInitialGlyph, eventInitial } from './chart-events.js';

// ── constants ───────────────────────────────────────────────────────────────

export const DAY_MS = 86400000;
/** Readings further apart than this are never joined, whatever the cadence. */
export const MAX_JOIN_DAYS = 10;
/** K7: a declared collector interval joins up to 1.5× itself. */
export const GAP_EXPECTED_FACTOR = 1.5;
/** gap1-01: with no declared interval, twice the series' own rhythm. */
export const GAP_RHYTHM_FACTOR = 2;
/** §4.9: intervals shorter than this merge into the next bar for display. */
export const SHORT_INTERVAL_DAYS = 4;
/** K2: a range ratio above this draws small multiples. */
export const SCALE_RATIO_LIMIT = 10;
/** K3: an indexed series must start at this value or more. */
export const INDEX_MIN_BASE = 100;
/** §3.3: in-app charts fade in over 180ms; they never draw on. */
export const CHART_FADE_MS = 180;

/**
 * The kernel's metric kinds (K0). `level` is a point-in-time count
 * (followers, subscribers, page likes); `cumulative` a lifetime total (plays,
 * streams); `rolling:*` a trailing-window gauge (monthly listeners); `delta` a
 * per-interval amount (bars); `ratio` a rate or average.
 */
export const KERNEL_KINDS = Object.freeze([
  'level', 'cumulative', 'rolling', 'rolling:7d', 'rolling:28d', 'rolling:365d', 'delta', 'ratio',
]);
// `rolling` (no day count; 2026-09-25 optimize-16 w1f): a trailing-window
// gauge whose window was never stored — passport kind `monthly_listeners`.
// DESIGN-1.6 §10: only a stored 28-day label may say 28 days, so this kind
// is labelled "rolling window" (rollingLabel), never "last 28 days".

const EXACT_MARKS = Object.freeze(['rounded', 'standin', 'partial']);

/** Plain words for collector methods, printed in chips and tables. */
export const METHOD_WORDS = Object.freeze({
  browser: 'browser capture',
  public: 'public page',
  api: 'official API',
  for_artists: 'for-Artists dashboard',
  spreadsheet: 'spreadsheet import',
  csv: 'CSV import',
  import: 'import',
  manual: 'entered by the team',
});

/**
 * kernelKindFor(passportKind) → the kernel kind for a passport `metric.kind`
 * (DESIGN-1.6 §4.1), or null when the passport kind is unknown.
 */
export function kernelKindFor(passportKind) {
  const k = String(passportKind || '');
  if (['followers', 'subscribers', 'page_likes', 'fans'].includes(k)) return 'level';
  if (k === 'monthly_listeners_28d' || k === 'listeners_28d') return 'rolling:28d';
  if (k === 'monthly_listeners') return 'rolling';   // window never stored: no day count (§10, w1f)
  if (k === 'listeners_7d') return 'rolling:7d';
  if (k === 'listeners_365d') return 'rolling:365d';
  if (['plays', 'spins', 'views', 'video_plays', 'streams', 'likes', 'saves'].includes(k)) return 'cumulative';
  if (k === 'ratio' || k === 'average') return 'ratio';
  return null;
}

function _isRolling(kind) {
  const k = String(kind || '');
  return k === 'rolling' || k.startsWith('rolling:');
}

// ── errors ──────────────────────────────────────────────────────────────────

/** Thrown when a series breaks the data contract. `code` is stable. */
export class ChartKernelError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'ChartKernelError';
    this.code = code;
  }
}

const REFUSAL_WORDS = Object.freeze({
  'not-a-series': "the data isn't a series",
  'missing-metric-kind': "the series doesn't say what it measures",
  'unknown-metric-kind': 'the series names a measure the charts do not know',
  'mixed-kinds': 'these series measure different things and cannot share one axis',
  'spark-window-missing': 'the sparkline has no window to match its number',
  'spark-value-mismatch': "the sparkline's last reading is not the number beside it",
  'not-cumulative': 'per-period change comes only from a running total, not from a rolling gauge or a rate',
});

// ── days ────────────────────────────────────────────────────────────────────

/** Epoch milliseconds before this (Mar 1973) are not capture instants. */
const MIN_EPOCH_MS = 1e11;

/**
 * dayNum(input) → whole Central-calendar day number (UTC day index), or null.
 * A number under 1e6 is already a day number; a number at or above 1e11 is
 * epoch milliseconds; anything between (20260901, a year, a count) is not a
 * date and is null — never a made-up 1969/1970 day (2026-09-25 w0bi).
 */
export function dayNum(input) {
  if (typeof input === 'number') {
    if (!Number.isFinite(input)) return null;
    if (Math.abs(input) < 1e6) return Math.round(input);
    if (input < MIN_EPOCH_MS) return null;
  }
  const w = parseWhen(input);
  if (!w) return null;
  return Math.round(Date.UTC(w.y, w.m - 1, w.d) / DAY_MS);
}

/** The instant of a reading in ms (its capture time when recorded), or null. */
function _instantMs(p, when) {
  const at = p && p.capturedAt ? parseWhen(p.capturedAt) : null;
  if (at && !at.dayOnly) return at.ms;
  const w = parseWhen(when);
  return w ? w.ms : null;
}

/** isoOfDay(n) → 'YYYY-MM-DD' for a day number. */
export function isoOfDay(n) {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

function _f(v) {
  return Number(v).toFixed(1);
}

function _median(list) {
  if (!list.length) return null;
  const s = list.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/** Sentence case for a column head built from a noun. */
function _sentence(s) {
  const t = String(s || '');
  return t ? t.charAt(0).toUpperCase() + t.slice(1) : t; // upper-ok: sentence-case column head
}

function _days(n) {
  return n === 1 ? '1 day' : fmtCount(n) + ' days';
}

// ── the typed series (K0) ───────────────────────────────────────────────────

/**
 * defineSeries(input) → a frozen, sorted, typed series.
 * Throws ChartKernelError('missing-metric-kind') when `metricKind` is absent,
 * ('unknown-metric-kind') when it is not one of KERNEL_KINDS. Points with no
 * readable date are dropped and counted in `dropped` (never guessed). Two
 * readings on the same day: the LATER INSTANT is kept (§4.7 "the later one is
 * kept"; its capture time when recorded), and only a tie falls back to input
 * order (2026-09-25 w0bi: input order alone kept a 10:00Z reading over a
 * 20:00Z one given first).
 */
export function defineSeries(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new ChartKernelError('not-a-series', 'A chart series must be an object (K0).');
  }
  if (input.__kernelSeries === true) return input;
  const name = String(input.id || input.label || input.noun || '?');
  if (input.metricKind == null || input.metricKind === '') {
    throw new ChartKernelError('missing-metric-kind', `Series "${name}" has no metricKind; the kernel refuses to draw it (K0).`);
  }
  const kind = String(input.metricKind);
  if (!KERNEL_KINDS.includes(kind)) {
    throw new ChartKernelError('unknown-metric-kind', `Series "${name}" has metricKind "${kind}", which is not one of ${KERNEL_KINDS.join(', ')}.`);
  }
  const rolling = _isRolling(kind);
  const nouns = input.sourceNouns && typeof input.sourceNouns === 'object' ? input.sourceNouns : {};
  const byDay = new Map();
  const msByDay = new Map();
  let dropped = 0;
  let order = 0;
  for (const p of Array.isArray(input.points) ? input.points : []) {
    if (!p || typeof p !== 'object') { dropped += 1; continue; }
    const when = p.t != null ? p.t : p.date;
    const day = dayNum(when);
    if (day === null) { dropped += 1; continue; }
    const ms = _instantMs(p, when);
    const heldMs = msByDay.has(day) ? msByDay.get(day) : undefined;
    // An earlier instant never replaces a later one on the same day.
    if (heldMs !== undefined && heldMs !== null && ms !== null && ms < heldMs) { order += 1; continue; }
    msByDay.set(day, ms);
    const source = p.source == null || p.source === '' ? String(input.source || 'default') : String(p.source);
    const exact = EXACT_MARKS.includes(p.exact) ? p.exact : null;
    const win = rolling ? (p.window == null || p.window === '' ? null : String(p.window)) : null;
    byDay.set(day, Object.freeze({
      t: when,
      day,
      iso: isoOfDay(day),
      v: toNumber(p.v !== undefined ? p.v : p.value),
      source,
      noun: p.noun ? String(p.noun) : (nouns[source] ? String(nouns[source]) : null),
      provenance: p.provenance ? String(p.provenance) : (input.provenance ? String(input.provenance) : null),
      method: p.method ? String(p.method) : (input.method ? String(input.method) : null),
      exact,
      inferred: !!p.inferred,
      display: typeof p.display === 'string' && p.display.trim() ? p.display.trim() : null,
      step: toNumber(p.step) !== null ? toNumber(p.step) : (toNumber(input.step) !== null ? toNumber(input.step) : null),
      carried: !!p.carried,
      window: win,
      windowRecorded: rolling ? win !== null : null,
      capturedAt: p.capturedAt || null,
      revisedFrom: toNumber(p.revisedFrom),
      absentReason: p.absentReason ? String(p.absentReason) : null,
      special: !!p.special,
      // 2026-09-27 optimize-16 W2 integration (for integrator C): a short
      // label drawn at this reading (e.g. "Lowest: 46 approved on Jun 15").
      callout: typeof p.callout === 'string' && p.callout.trim() ? p.callout.trim() : null,
      _order: order++,
    }));
  }
  const points = Array.from(byDay.values()).sort((a, b) => a.day - b.day);
  return Object.freeze({
    __kernelSeries: true,
    id: String(input.id || name),
    label: input.label ? String(input.label) : '',
    noun: input.noun ? String(input.noun) : '',
    platform: input.platform ? String(input.platform) : null,
    category: input.category ? String(input.category) : null,
    metricKind: kind,
    expectedDays: toNumber(input.expectedDays),
    useRhythm: !!input.useRhythm,
    step: toNumber(input.step),
    // 2026-09-27 optimize-16 W2 integration (u25 A): 'step' draws step-after —
    // a counter that only changes at a capture holds its reading until the
    // next one. Joins, gaps and dots follow the same rules as 'linear'.
    interpolation: input.interpolation === 'step' ? 'step' : 'linear',
    usual: input.usual && typeof input.usual === 'object' ? input.usual : null,
    jump: input.jump && typeof input.jump === 'object' ? input.jump : null,
    gapCauses: Array.isArray(input.gapCauses) ? input.gapCauses : [],
    methodWords: input.methodWords && typeof input.methodWords === 'object' ? input.methodWords : {},
    sourceNouns: nouns,
    points: Object.freeze(points),
    dropped,
  });
}

/** trySeries(input) → { ok:true, series } | { ok:false, error, message }. Never throws on contract errors. */
export function trySeries(input) {
  try {
    return { ok: true, series: defineSeries(input) };
  } catch (e) {
    if (e instanceof ChartKernelError) return { ok: false, error: e.code, message: e.message };
    throw e;
  }
}

function _seriesList(input) {
  const raw = Array.isArray(input) ? input : [input];
  return raw.map((s) => defineSeries(s));
}

// ── colour (never series order) ─────────────────────────────────────────────

const CATEGORY_SLOTS = 6;

/**
 * seriesPaint(series) → { stroke, dash, shape }.
 * Platform series paint from the `--pf-*` table (with its dash and mark
 * shape). A non-platform series with a `category` maps to a fixed `--chart-N`
 * slot keyed by the category NAME (a stable hash), never by its position.
 * Anything else is neutral ink.
 */
export function seriesPaint(series) {
  const s = series || {};
  if (s.platform) {
    return { stroke: platformStroke(s.platform), dash: pfDash(s.platform), shape: pfShape(s.platform) || 'circle' };
  }
  if (s.category) {
    let h = 0;
    for (const ch of String(s.category)) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
    return { stroke: `var(--chart-${(h % CATEGORY_SLOTS) + 1})`, dash: null, shape: 'circle' };
  }
  return { stroke: 'var(--text-2)', dash: null, shape: 'circle' };
}

function _platformName(key) {
  const id = platformIdentity(key);
  return id ? id.name : (key ? String(key) : '');
}

// ── gap plan (K7/K8) ────────────────────────────────────────────────────────

/** The app's check cadence when a series declares no collector interval. */
export const DEFAULT_EXPECTED_DAYS = 7;

/**
 * joinRule(days, { expectedDays, useRhythm, maxJoinDays }) → { rhythmDays, joinDays, basis }
 * `days` are the sorted day numbers of the OBSERVED readings.
 *
 * The join distance is 1.5 × the collector's expected interval (K7), never
 * more than MAX_JOIN_DAYS (§4.9: a gap is "> 10 days"). A series that
 * declares no interval is read on the app's weekly check cadence, which gives
 * the 10-day rule every footer states. `useRhythm: true` instead takes 2 × the
 * series' own median spacing (gap1-01), for dense feeds whose collector has no
 * declared interval; the 10-day cap still applies. The distance is never
 * silently widened past the cap: there is no 45-day bridge.
 */
export function joinRule(days, { expectedDays = null, useRhythm = false, maxJoinDays = MAX_JOIN_DAYS } = {}) {
  const steps = [];
  for (let i = 1; i < days.length; i += 1) {
    const d = days[i] - days[i - 1];
    if (d > 0) steps.push(d);
  }
  const rhythm = steps.length ? _median(steps) : null;
  const exp = toNumber(expectedDays);
  let join;
  let basis;
  if (exp !== null && exp > 0) {
    join = GAP_EXPECTED_FACTOR * exp;
    basis = 'expected';
  } else if (useRhythm && rhythm !== null) {
    join = GAP_RHYTHM_FACTOR * rhythm;
    basis = 'rhythm';
  } else {
    join = GAP_EXPECTED_FACTOR * DEFAULT_EXPECTED_DAYS;
    basis = 'weekly';
  }
  if (join > maxJoinDays) join = maxJoinDays;
  if (join < 1) join = 1;
  return { rhythmDays: rhythm, joinDays: join, basis };
}

/** One no-capture span, as gapPlan and planSeries label it. */
function _gapEntry(fromDay, toDay, { causes = [], now = null, trailing = false } = {}) {
  const fromIso = isoOfDay(fromDay);
  const toIso = isoOfDay(toDay);
  const fmtOpts = now ? { now } : {};
  const d = toDay - fromDay;
  let cause = null;
  for (const c of Array.isArray(causes) ? causes : []) {
    const cf = dayNum(c && c.from);
    const ct = dayNum(c && c.to);
    if (cf !== null && ct !== null && cf <= toDay && ct >= fromDay && c.cause) { cause = String(c.cause); break; }
  }
  return {
    fromDay,
    toDay,
    fromIso,
    toIso,
    days: d,
    label: 'No capture · ' + fmtWindow(fromIso, toIso, fmtOpts) + ' · ' + _days(d),
    window: fmtWindow(fromIso, toIso, fmtOpts),
    cause,
    trailing,
  };
}

/**
 * gapPlan(points, opts) → { rhythmDays, joinDays, joinText, gaps }
 * `points` are kernel points (or { day | t, v }). Gaps are spans between two
 * consecutive CAPTURED readings further apart than `joinDays`:
 *   { fromDay, toDay, fromIso, toIso, days, label, cause }
 * `label` is "No capture · Jul 16 – Aug 10 · 25 days". Nothing is ever filled.
 * A CARRIED value (`carried: true`, no new reading) is not a capture: it never
 * closes a gap (2026-09-25 w0bi).
 */
export function gapPlan(points, { expectedDays = null, useRhythm = false, maxJoinDays = MAX_JOIN_DAYS, causes = [], now = null } = {}) {
  const obs = [];
  for (const p of Array.isArray(points) ? points : []) {
    if (!p || p.carried) continue;
    const day = Number.isFinite(p.day) ? p.day : dayNum(p.t != null ? p.t : p.date);
    const v = toNumber(p.v !== undefined ? p.v : p.value);
    if (day === null || v === null) continue;
    obs.push(day);
  }
  obs.sort((a, b) => a - b);
  const rule = joinRule(obs, { expectedDays, useRhythm, maxJoinDays });
  const gaps = [];
  for (let i = 1; i < obs.length; i += 1) {
    const d = obs[i] - obs[i - 1];
    if (d > rule.joinDays) gaps.push(_gapEntry(obs[i - 1], obs[i], { causes, now }));
  }
  return { rhythmDays: rule.rhythmDays, joinDays: rule.joinDays, joinText: joinText(rule.joinDays), gaps };
}

/** "Lines join readings up to 10 days apart" — the footer sentence (K20). */
export function joinText(joinDays) {
  const n = Math.max(1, Math.floor(joinDays));
  return 'Lines join readings up to ' + (n === 1 ? '1 day' : n + ' days') + ' apart';
}

// ── series plan: lanes, runs, breaks ────────────────────────────────────────

function _laneKey(p) {
  return p.windowRecorded === null ? p.source : p.source + (p.windowRecorded ? '|window' : '|nowindow');
}

/**
 * planSeries(series, { fromDay, toDay, expectedDays, maxJoinDays }) → the
 * geometry-free drawing plan of one series:
 *   { series, points (in domain), observed, gapPlan, lanes, runs, hollow,
 *     switches, seams, windowChanges, stepped, lastIdx, breakIdx, muted }
 *
 * LANES. Readings are grouped by source (and, for rolling kinds, by whether
 * the window was recorded). A lane is one instrument; a line never joins two.
 * Where two lanes overlap in time both are drawn (K9).
 *
 * RUNS. Inside a lane, consecutive readings join when both are exact (not
 * rounded, not absent) and at most `joinDays` apart. A rounded reading is a
 * hollow mark, never joined — unless EVERY reading of the series is rounded,
 * which draws a stepped line at the rounding level (§4.9).
 *
 * SWITCHES (↻). At the first reading of a lane that starts after the previous
 * reading's lane has ended for good (the two do not overlap in time). The same
 * source crossing from unwindowed to windowed readings is a WINDOW CHANGE (⟂)
 * instead. The lanes that ended before a switch are MUTED and labelled with
 * their noun.
 *
 * SEAMS (⇄). Inside a lane, where the collector method changes for good. The
 * line continues; no change is computed across it.
 */
export function planSeries(input, opts = {}) {
  const series = defineSeries(input);
  const fromDay = Number.isFinite(opts.fromDay) ? opts.fromDay : -Infinity;
  const toDay = Number.isFinite(opts.toDay) ? opts.toDay : Infinity;
  const points = series.points.filter((p) => p.day >= fromDay && p.day <= toDay);
  const observed = points.filter((p) => p.v !== null);
  // A CARRIED value is not a capture (2026-09-25 w0bi): it never counts for
  // "as of", never closes a gap, and no change is measured to or from it.
  const captured = observed.filter((p) => !p.carried);
  // An explicit absent reading (v null) lifts the pen: it is never bridged.
  const absentDays = points.filter((p) => p.v === null).map((p) => p.day);
  const gp = gapPlan(captured, {
    expectedDays: opts.expectedDays != null ? opts.expectedDays : series.expectedDays,
    useRhythm: !!(opts.useRhythm || series.useRhythm),
    maxJoinDays: opts.maxJoinDays != null ? opts.maxJoinDays : MAX_JOIN_DAYS,
    causes: series.gapCauses,
    now: opts.now || null,
  });
  const joinDays = gp.joinDays;
  // Values carried past the last capture for longer than the join distance:
  // that stretch has no capture, so it is a gap band too (no dotted line).
  if (captured.length && observed.length) {
    const lastCap = captured[captured.length - 1].day;
    const lastAny = observed[observed.length - 1].day;
    if (lastAny - lastCap > joinDays) {
      gp.gaps.push(_gapEntry(lastCap, lastAny, { causes: series.gapCauses, now: opts.now || null, trailing: true }));
    }
  }

  // Lanes, in order of first appearance.
  const lanes = new Map();
  observed.forEach((p, i) => {
    const key = _laneKey(p);
    if (!lanes.has(key)) lanes.set(key, { key, source: p.source, windowRecorded: p.windowRecorded, idx: [], first: p.day, last: p.day, noun: null });
    const lane = lanes.get(key);
    lane.idx.push(i);
    lane.last = p.day;
    if (p.noun) lane.noun = p.noun;
  });

  const stepped = observed.length > 0 && observed.every((p) => p.exact === 'rounded');
  // Step-after interpolation asked for by the series (u25 A): the pen still
  // lifts at every gap band, switch and absent reading exactly as for a line.
  const held = series.interpolation === 'step';

  // Switches and window changes (regime changes between lanes).
  const switches = [];
  const windowChanges = [];
  for (let i = 1; i < observed.length; i += 1) {
    const prev = observed[i - 1];
    const cur = observed[i];
    const a = _laneKey(prev);
    const b = _laneKey(cur);
    if (a === b) continue;
    const la = lanes.get(a);
    const lb = lanes.get(b);
    if (lb.first !== cur.day) continue;              // not the new lane's first reading
    if (la.last >= lb.first) continue;              // the lanes overlap: both shown, no switch
    const entry = {
      atDay: cur.day,
      atIso: cur.iso,
      prevDay: prev.day,
      fromLane: a,
      toLane: b,
      fromSource: prev.source,
      toSource: cur.source,
      fromNoun: la.noun || prev.noun || series.noun || prev.source,
      toNoun: lb.noun || cur.noun || series.noun || cur.source,
      idx: i,
    };
    if (prev.source === cur.source && prev.windowRecorded !== cur.windowRecorded) {
      windowChanges.push({ ...entry, recorded: !!cur.windowRecorded });
    } else {
      switches.push(entry);
    }
  }
  // Every lane that ended before a SOURCE switch is muted (§4.9: the
  // pre-switch segment is muted and labelled with its noun). A window change
  // keeps the same measure, so its earlier readings stay at full weight.
  const muted = new Set();
  const lastBreakDay = Math.max(...switches.map((s) => s.atDay), -Infinity);
  if (Number.isFinite(lastBreakDay)) {
    for (const lane of lanes.values()) if (lane.last < lastBreakDay) muted.add(lane.key);
  }

  // Seams: a method change inside one lane, for good.
  const seams = [];
  for (const lane of lanes.values()) {
    const methods = new Map();
    for (const i of lane.idx) {
      const m = observed[i].method || '';
      if (!methods.has(m)) methods.set(m, { first: observed[i].day, last: observed[i].day });
      methods.get(m).last = observed[i].day;
    }
    for (let k = 1; k < lane.idx.length; k += 1) {
      const p = observed[lane.idx[k - 1]];
      const c = observed[lane.idx[k]];
      const pm = p.method || '';
      const cm = c.method || '';
      if (pm === cm) continue;
      const mp = methods.get(pm);
      const mc = methods.get(cm);
      if (mc.first !== c.day || mp.last >= mc.first) continue;
      seams.push({
        atDay: c.day, atIso: c.iso, prevDay: p.day, lane: lane.key, idx: lane.idx[k],
        fromMethod: pm || null, toMethod: cm || null,
      });
    }
  }
  const seamDays = new Set(seams.map((s) => s.lane + '@' + s.atDay));

  // Runs within each lane.
  const runs = [];
  const hollow = [];
  for (const lane of lanes.values()) {
    let run = null;
    let prevJoinable = null;
    let lastReal = null;                            // the run's last CAPTURE
    const close = () => { if (run) { runs.push(run); run = null; } lastReal = null; };
    for (const i of lane.idx) {
      const p = observed[i];
      if (p.exact === 'rounded' && !stepped) {
        hollow.push(i);
        continue;                                   // skipped by the line (not joined)
      }
      // Distance is measured from the last real capture, so a chain of
      // carried values never stretches a line past the join distance, and no
      // segment enters a gap band (K8: no line of any kind through a gap).
      const join = prevJoinable !== null && lastReal !== null
        && (p.day - observed[lastReal].day) <= joinDays
        && !_overlapsGap(gp.gaps, observed[prevJoinable].day, p.day)
        && !absentDays.some((d) => d > observed[prevJoinable].day && d < p.day);
      if (!join) {
        close();
        if (p.carried) { prevJoinable = null; continue; } // a carried value never starts a line
        run = { lane: lane.key, source: lane.source, idx: [i], muted: muted.has(lane.key), stepped, held, carried: [] };
        lastReal = i;
      } else {
        run.idx.push(i);
        if (p.carried) run.carried.push(run.idx.length - 1);
        else lastReal = i;
      }
      prevJoinable = i;
    }
    close();
  }
  // A carried value drawn nowhere (past the join distance) is left out of the
  // plan's drawn set; it stays in the table as "carried forward".
  const drawnCarried = new Set();
  for (const r of runs) for (const k of r.carried) drawnCarried.add(r.idx[k]);
  runs.sort((a, b) => observed[a.idx[0]].day - observed[b.idx[0]].day);

  // Points next to a break get full-size marks.
  const breakIdx = new Set();
  for (const r of runs) {
    if (r.idx.length) { breakIdx.add(r.idx[0]); breakIdx.add(r.idx[r.idx.length - 1]); }
  }
  // …but a run that is simply the start/end of the window is not a break.
  if (observed.length) { breakIdx.delete(0); }
  // The last point is the last CAPTURE (a carried value is not a reading).
  let lastIdx = -1;
  for (let i = observed.length - 1; i >= 0; i -= 1) if (!observed[i].carried) { lastIdx = i; break; }
  if (lastIdx >= 0) breakIdx.add(lastIdx);

  return {
    series,
    points,
    observed,
    captured,
    drawnCarried,
    absent: points.filter((p) => p.v === null),
    gapPlan: gp,
    joinDays,
    lanes: Array.from(lanes.values()),
    runs,
    hollow,
    switches,
    seams,
    seamDays,
    windowChanges,
    stepped,
    held,
    lastIdx,
    breakIdx,
    muted,
  };
}

// Does the segment (a, b) enter any gap band? Open-interval overlap, so a
// segment that only touches a band's edge reading is fine.
function _overlapsGap(gaps, a, b) {
  for (const g of gaps) if (g.fromDay < b && g.toDay > a) return true;
  return false;
}

// ── point records (tooltip, Lens, table) ────────────────────────────────────

function _valueText(p, series) {
  if (p.v === null) return null;
  if (p.exact === 'rounded') {
    return p.display ? APPROX + THIN + p.display : APPROX + THIN + fmtCount(p.v);
  }
  return fmtCount(p.v);
}

function _exactWords(p, series) {
  const pf = _platformName(series.platform) || 'the platform';
  if (p.exact === 'rounded') {
    const step = p.step || series.step;
    const base = p.inferred ? 'Looks rounded' : 'Rounded by ' + pf;
    return step ? base + ' (nearest ' + fmtCount(step) + ')' : base;
  }
  if (p.exact === 'standin') return 'Stand-in: ' + (p.noun || 'a different measure');
  if (p.exact === 'partial') return 'Partial sample';
  return null;
}

function _methodWords(series, method) {
  if (!method) return null;
  return (series.methodWords && series.methodWords[method]) || METHOD_WORDS[method] || String(method);
}

function _usualText(series, isRolling) {
  const u = series.usual;
  if (!u) return null;
  if (typeof u.sentence === 'string' && u.sentence.trim()) return u.sentence.trim();
  if (!u.ok) {
    const k = toNumber(u.k);
    const need = toNumber(u.need) || 4;
    return 'Not enough history to say what is usual yet' + (k !== null ? ' (' + k + ' of ' + need + ')' : '');
  }
  if (isRolling) {
    const s = toNumber(u.swing !== undefined && u.swing !== null ? u.swing : u.median);
    return s === null ? null : "A usual week's swing is about ±" + fmtCount(Math.round(Math.abs(s)));
  }
  const m = toNumber(u.median);
  return m === null ? null : 'A usual week is about ' + fmtSigned(Math.round(m));
}

/**
 * pointRecords(plan, { now }) → one record per OBSERVED reading (and one per
 * absent reading, so the table can say why it is empty):
 *   { key, seriesId, iso, day, dateText, v, valueText, noun, exact, exactText,
 *     source, sourceText, method, carried, capturedText, absentText,
 *     change: { fromIso, fromValue, delta, days, text, compareText, perWeek,
 *               perWeekText, gap } | null,
 *     changeReason: null | 'first_reading' | 'source_changed' | 'method_seam' |
 *       'window_changed' | 'carried',
 *     changeText, vsUsual }
 * The change is always SAME-SOURCE: the previous CAPTURE of the same lane,
 * never across a seam (K10). A carried value (no new reading) has no change
 * of its own and is never the base of the next one (2026-09-25 w0bi).
 */
export function pointRecords(plan, { now = null } = {}) {
  const { series, observed, switches, seams, windowChanges } = plan;
  const fmtOpts = now ? { now } : {};
  const rolling = _isRolling(series.metricKind);
  const usual = _usualText(series, rolling);
  const lastCap = observed.filter((p) => !p.carried).pop();
  const lastLane = lastCap ? _laneKey(lastCap) : null;
  const records = [];
  const prevInLane = new Map();
  observed.forEach((p, i) => {
    const lane = _laneKey(p);
    const prev = prevInLane.get(lane);
    let change = null;
    let changeReason = null;
    let changeText = null;
    if (p.carried) {
      changeReason = 'carried';
      changeText = 'Carried forward: no new reading';
    } else if (prev === undefined) {
      const sw = switches.find((s) => s.idx === i);
      const wc = windowChanges.find((s) => s.idx === i);
      if (sw) {
        changeReason = 'source_changed';
        changeText = 'Not comparable: measure changed ' + fmtDay(p.iso, fmtOpts);
      } else if (wc) {
        changeReason = 'window_changed';
        changeText = 'Not comparable: window recorded from ' + fmtDay(p.iso, fmtOpts);
      } else if (i > 0) {
        changeReason = 'source_changed';
        changeText = 'Not comparable: a different measure';
      } else {
        changeReason = 'first_reading';
        changeText = 'First reading shown';
      }
    } else {
      const seam = seams.find((s) => s.lane === lane && s.atDay > prev.day && s.atDay <= p.day);
      if (seam) {
        changeReason = 'method_seam';
        changeText = 'Not comparable: collection method changed ' + fmtDay(seam.atIso, fmtOpts);
      } else {
        const rounded = p.exact === 'rounded' || prev.exact === 'rounded';
        const dc = describeChange({ from: prev.v, to: p.v, rounded, step: p.step || series.step || null, platform: series.platform, toDisplay: p.display });
        const days = p.day - prev.day;
        const perWeek = days > 0 && dc.delta !== null ? (dc.delta / days) * 7 : null;
        const over = days > 8;
        const gap = days > 10;
        const verb = rolling ? 'vs ' : 'since ';
        const base = dc.text === null ? null : dc.text + ' ' + verb + fmtDay(prev.iso, fmtOpts)
          + (over ? ', over ' + _days(days) : '')
          + (over && perWeek !== null && dc.kind !== 'unmeasurable' && dc.kind !== 'same' ? ' (' + fmtSigned(Math.round(perWeek)) + ' a week)' : '')
          + (gap ? ' (gap)' : '');
        change = {
          fromIso: prev.iso,
          fromValue: prev.v,
          delta: dc.delta,
          kind: dc.kind,
          days,
          text: dc.text,
          compareText: base,
          perWeek,
          perWeekText: perWeek === null ? null : fmtSigned(Math.round(perWeek)) + ' a week',
          gap,
        };
        changeText = base;
      }
    }
    if (!p.carried) prevInLane.set(lane, p);
    const sourceWords = [
      p.noun && p.noun !== series.noun ? p.noun : null,
      _methodWords(series, p.method),
    ].filter(Boolean).join(' · ') || null;
    records.push({
      key: series.id + '|' + p.iso,
      seriesId: series.id,
      label: series.label,
      platform: series.platform,
      metricKind: series.metricKind,
      iso: p.iso,
      day: p.day,
      dateText: fmtDay(p.iso, fmtOpts),
      v: p.v,
      valueText: _valueText(p, series),
      noun: p.noun || series.noun,
      exact: p.exact,
      exactText: _exactWords(p, series),
      source: p.source,
      sourceText: sourceWords,
      method: p.method,
      provenance: p.provenance,
      carried: p.carried,
      carriedText: p.carried ? 'Carried forward: no new reading' : null,
      capturedText: p.capturedAt ? fmtMoment(p.capturedAt, fmtOpts) : null,
      revisedText: p.revisedFrom !== null ? 'Revised ' + fmtCount(p.revisedFrom) + ' → ' + fmtCount(p.v) : null,
      absentText: null,
      change,
      changeReason,
      changeText,
      vsUsual: usual && lane === lastLane && !p.carried ? usual : null,
      idx: i,
    });
  });
  return records;
}

/** The compact JSON the tooltip and Lens read from a hit (`data-pr`). */
export function pointRecordAttr(rec) {
  if (!rec) return '';
  const o = {
    i: rec.iso,
    d: rec.dateText,
    v: rec.valueText,
    n: rec.noun || null,
    x: rec.exactText || null,
    s: rec.sourceText || null,
    c: rec.changeText || null,
    u: rec.vsUsual || null,
    k: rec.carried ? 1 : 0,
  };
  return ` data-pr="${escapeHtml(JSON.stringify(o))}"`;
}

/** parsePointRecord(json) → the record fields a hit carries, or null. */
export function parsePointRecord(json) {
  if (!json || typeof json !== 'string') return null;
  try {
    const o = JSON.parse(json);
    if (!o || typeof o !== 'object') return null;
    return {
      iso: o.i || null,
      dateText: o.d || null,
      valueText: o.v == null ? null : String(o.v),
      noun: o.n || null,
      exactText: o.x || null,
      sourceText: o.s || null,
      changeText: o.c || null,
      vsUsual: o.u || null,
      carried: !!o.k,
    };
  } catch (_) {
    return null;
  }
}

// ── scales ──────────────────────────────────────────────────────────────────

// The kernel's own step ladder (it includes 2.5; chart-core's NICE_LADDER does
// not). Every kernel axis (yDomain, the outlier cap) rounds up on this one.
const KERNEL_STEP_LADDER = Object.freeze({
  inclusive: true,
  rows: Object.freeze([[1, 1], [2, 2], [2.5, 2.5], [5, 5], [Infinity, 10]]),
});

/**
 * minSpan(latest, step) → the K13 minimum y-span:
 * max(2% of the latest value, 5 rounding steps, 20).
 */
export function minSpan(latest, step = null) {
  const l = Math.abs(toNumber(latest) || 0);
  const s = toNumber(step);
  return Math.max(0.02 * l, s ? 5 * s : 0, 20);
}

/**
 * yDomain(values, { mode, latest, step, tickCount }) → { lo, hi, ticks, zeroBased,
 *   floorText, minSpanApplied } | null
 *   mode 'bar' | 'area' → K11: the floor is 0 whatever the data (negative bars
 *     extend below it).
 *   mode 'line' → K12/K13: a floor above zero is allowed, with at least the
 *     minimum span, about a quarter of the height below the data, round tick
 *     steps, and `floorText` ("Axis starts at 27,400") for the caption.
 */
export function yDomain(values, { mode = 'line', latest = null, step = null, tickCount = 4 } = {}) {
  const fin = (Array.isArray(values) ? values : []).map(toNumber).filter((v) => v !== null);
  if (!fin.length) return null;
  let lo = Math.min(...fin);
  let hi = Math.max(...fin);
  const dataMin = lo;
  let minSpanApplied = false;
  if (mode === 'bar' || mode === 'area') {
    lo = Math.min(0, lo);
    hi = Math.max(0, hi);
    if (hi === lo) hi = lo + 1;
    const st = niceStep((hi - lo) / tickCount, KERNEL_STEP_LADDER);
    const nlo = lo < 0 ? Math.floor(lo / st) * st : 0;
    const nhi = Math.ceil(hi / st) * st;
    const ticks = [];
    for (let t = nlo; t <= nhi + st / 2; t += st) ticks.push(Math.round(t * 1e6) / 1e6);
    return { lo: nlo, hi: nhi, ticks, zeroBased: true, floorText: null, minSpanApplied };
  }
  const lat = toNumber(latest) !== null ? toNumber(latest) : fin[fin.length - 1];
  const span = minSpan(lat, step);
  if (hi - lo < span) {
    const mid = (hi + lo) / 2;
    lo = mid - span / 2;
    hi = mid + span / 2;
    minSpanApplied = true;
  }
  const r = hi - lo;
  lo -= r / 3;                    // K12: ~¼ of the height below the data
  hi += r * 0.08;
  if (dataMin >= 0 && lo < 0) lo = 0;
  const st = niceStep((hi - lo) / tickCount, KERNEL_STEP_LADDER);
  const nlo = Math.floor(lo / st) * st;
  const nhi = Math.ceil(hi / st) * st;
  const ticks = [];
  for (let t = nlo; t <= nhi + st / 2; t += st) ticks.push(Math.round(t * 1e6) / 1e6);
  return {
    lo: nlo,
    hi: nhi,
    ticks,
    zeroBased: nlo === 0,
    floorText: nlo === 0 ? null : 'Axis starts at ' + fmtCount(nlo),
    minSpanApplied,
  };
}

/**
 * xScale({ fromDay, toDay, x0, x1, kind, origin }) → { x(dayOrIso), days, kind, originDay }
 * `kind: 'date'` (default) places by calendar day. `kind: 'days-since'` places
 * by days since `origin` (declared axes only, e.g. days since release); the
 * geometry is the same, only the ticks and labels differ.
 */
export function xScale({ fromDay, toDay, x0 = 0, x1 = 100, kind = 'date', origin = null } = {}) {
  const a = Number(fromDay);
  const b = Number(toDay);
  const span = b > a ? b - a : 1;
  const x = (d) => {
    const n = typeof d === 'number' ? d : dayNum(d);
    if (n === null || !Number.isFinite(n)) return null;
    return x0 + ((n - a) / span) * (x1 - x0);
  };
  return { x, fromDay: a, toDay: b, days: b - a, kind, originDay: kind === 'days-since' ? dayNum(origin) : null };
}

/** Is `day` (a day number) the first of its month? */
function _dayParts(day) {
  const d = new Date(day * DAY_MS);
  return { y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(), dow: d.getUTCDay() };
}

/**
 * dateTicks(fromDay, toDay, maxTicks, { now }) → [{ day, iso, label }]
 * Ticks on calendar boundaries only (K5): Mondays, the 1st and 15th, month
 * starts, quarter starts or year starts — the finest that fits `maxTicks`.
 * Labels come from fmtAxis: "Jul 1", and "Jan 2026" on a year boundary.
 */
export function dateTicks(fromDay, toDay, maxTicks = 6, { now = null } = {}) {
  const a = Math.ceil(Number(fromDay));
  const b = Math.floor(Number(toDay));
  if (!(b >= a)) return [];
  const span = b - a;
  const units = [
    { id: 'week', test: (p) => p.dow === 1 },
    { id: 'half', test: (p) => p.d === 1 || p.d === 15 },
    { id: 'month', test: (p) => p.d === 1 },
    { id: 'quarter', test: (p) => p.d === 1 && (p.m - 1) % 3 === 0 },
    { id: 'year', test: (p) => p.d === 1 && p.m === 1 },
  ];
  const cap = Math.max(2, Math.floor(maxTicks));
  let chosen = null;
  for (const u of units) {
    const days = [];
    for (let d = a; d <= b; d += 1) if (u.test(_dayParts(d))) days.push(d);
    if (days.length && days.length <= cap) { chosen = { u, days }; break; }
  }
  if (!chosen) {
    // Longer than the year ladder: every Nth year start.
    const years = [];
    for (let d = a; d <= b; d += 1) if (units[4].test(_dayParts(d))) years.push(d);
    const every = Math.ceil(years.length / cap) || 1;
    chosen = { u: units[4], days: years.filter((_, i) => i % every === 0) };
  }
  const fmtOpts = now ? { now } : {};
  const long = span > 400;
  return chosen.days.map((d) => {
    const iso = isoOfDay(d);
    const p = _dayParts(d);
    let label;
    if (chosen.u.id === 'year') label = fmtAxis(iso, { unit: 'year', ...fmtOpts });
    else if (long || (p.m === 1 && p.d === 1)) label = fmtAxis(iso, { unit: 'month', ...fmtOpts });
    else label = fmtAxis(iso, { unit: 'day', ...fmtOpts });
    return { day: d, iso, label };
  });
}

/** daysSinceTicks(fromDay, toDay, originDay, maxTicks) → [{ day, label }] ("Day 0", "Day 14", …). */
export function daysSinceTicks(fromDay, toDay, originDay, maxTicks = 6) {
  const a = Number(fromDay) - Number(originDay);
  const b = Number(toDay) - Number(originDay);
  if (!(b >= a)) return [];
  const st = Math.max(1, [1, 2, 7, 14, 28, 30, 60, 90, 180, 365].find((s) => (b - a) / s <= Math.max(2, maxTicks)) || 365);
  const out = [];
  for (let k = Math.ceil(a / st) * st; k <= b; k += st) {
    out.push({ day: k + Number(originDay), label: 'Day ' + fmtCount(k) });
  }
  return out;
}

// ── panel planning (K1–K3) ──────────────────────────────────────────────────

/**
 * panelMode(seriesList, { indexed }) → { mode: 'single'|'panels'|'indexed', reason }
 *   · different metric kinds or nouns → 'panels' (K1: never mixed on one axis)
 *   · latest values more than 10× apart → 'panels' (K2), or 'indexed' when the
 *     caller asked for it and indexCheck passes (K3)
 */
export function panelMode(input, { indexed = false, baseDay = null } = {}) {
  const list = _seriesList(input);
  if (list.length <= 1) return { mode: 'single', reason: null };
  const kinds = new Set(list.map((s) => s.metricKind));
  const nouns = new Set(list.map((s) => s.noun || ''));
  if (kinds.size > 1) return { mode: 'panels', reason: 'kinds-differ' };
  if (nouns.size > 1) return { mode: 'panels', reason: 'measures-differ' };
  const levels = list.map((s) => {
    const o = s.points.filter((p) => p.v !== null);
    return o.length ? Math.abs(o[o.length - 1].v) : null;
  }).filter((v) => v !== null && v > 0);
  const ratio = levels.length > 1 ? Math.max(...levels) / Math.min(...levels) : 1;
  if (ratio > SCALE_RATIO_LIMIT) {
    if (indexed && indexCheck(list, { baseDay }).ok) return { mode: 'indexed', reason: 'scales-differ' };
    return { mode: 'panels', reason: 'scales-differ' };
  }
  if (indexed && indexCheck(list, { baseDay }).ok) return { mode: 'indexed', reason: null };
  return { mode: 'single', reason: null };
}

/**
 * indexCheck(seriesList, { baseDay }) → { ok, baseDay, included:[{id, base}], excluded:[{id, reason}] }
 * K3: an indexed overlay is allowed only when every series is the same metric
 * kind, has a real reading near the shared start (within its join distance),
 * and that reading is at least 100. Series that fail are listed, never
 * silently dropped. `ok` needs at least two included series and no series of
 * another kind.
 */
export function indexCheck(input, { baseDay = null } = {}) {
  const list = _seriesList(input);
  const kinds = new Set(list.map((s) => s.metricKind));
  const firsts = list.map((s) => {
    const o = s.points.find((p) => p.v !== null);
    return o ? o.day : null;
  }).filter((d) => d !== null);
  const start = baseDay !== null && baseDay !== undefined ? dayNum(baseDay) : (firsts.length ? Math.max(...firsts) : null);
  const included = [];
  const excluded = [];
  for (const s of list) {
    if (kinds.size > 1) { excluded.push({ id: s.id, reason: 'different-kind' }); continue; }
    const obs = s.points.filter((p) => p.v !== null);
    const { joinDays } = joinRule(obs.map((p) => p.day), { expectedDays: s.expectedDays });
    let best = null;
    for (const p of obs) {
      if (start === null) break;
      const d = Math.abs(p.day - start);
      if (d <= joinDays && (!best || d < Math.abs(best.day - start))) best = p;
    }
    if (!best) { excluded.push({ id: s.id, reason: 'no-reading-near-start' }); continue; }
    if (best.exact === 'rounded' || best.exact === 'standin') { excluded.push({ id: s.id, reason: 'start-not-exact' }); continue; }
    if (best.v < INDEX_MIN_BASE) { excluded.push({ id: s.id, reason: 'base-under-100' }); continue; }
    included.push({ id: s.id, base: best.v, baseDay: best.day });
  }
  return { ok: kinds.size === 1 && included.length >= 2, baseDay: start, included, excluded };
}

// ── the chart plan ──────────────────────────────────────────────────────────

/**
 * planChart(seriesList, opts) → everything a renderer needs, and nothing
 * geometric: { series:[plan…], fromDay, toDay, records, gaps, switches,
 * seams, windowChanges, marks, summary, desc, footer, hasData, joinDays }
 * opts: { window:{from,to}, axis:{kind,origin}, posts:[{date}], markers:[…],
 *         now, expectedDays }
 * The x-domain is cropped to the first capture (never a hatched lead-in).
 */
export function planChart(input, opts = {}) {
  const list = _seriesList(input);
  const wFrom = opts.window && opts.window.from != null ? dayNum(opts.window.from) : null;
  const wTo = opts.window && opts.window.to != null ? dayNum(opts.window.to) : null;
  const inWin = (p) => (wFrom === null || p.day >= wFrom) && (wTo === null || p.day <= wTo);
  // The domain starts at the first CAPTURE (a carried value before it is not
  // a reading, and the lead-in is never hatched); it may end on a carried
  // value so a trailing no-capture band has room.
  const allObs = [];
  const allCap = [];
  for (const s of list) {
    for (const p of s.points) {
      if (p.v === null || !inWin(p)) continue;
      allObs.push(p.day);
      if (!p.carried) allCap.push(p.day);
    }
  }
  const hasData = allCap.length > 0;
  const fromDay = hasData ? Math.min(...allCap) : wFrom;
  const toDay = wTo !== null ? Math.max(wTo, hasData ? Math.max(...allObs) : wTo) : (hasData ? Math.max(...allObs) : null);
  // w2a1i (2026-09-25): opts.maxJoinDays is forwarded like expectedDays.
  const plans = list.map((s) => planSeries(s, { fromDay, toDay, now: opts.now, expectedDays: opts.expectedDays, maxJoinDays: opts.maxJoinDays }));
  // w2a1i (2026-09-25, DESIGN-1.6 §5.3 Trend): opt-in `twoPoint: 'dashed'` —
  // a series with exactly two captures draws two full dots and a faint dashed
  // connector ("nothing measured between"), never a solid line and never a
  // plot-wide "No capture" band. Opt-in only: every other chart is unchanged.
  if (opts.twoPoint === 'dashed') {
    for (const pl of plans) {
      if (pl.captured.length === 2 && pl.observed.length === 2 && !pl.stepped) pl.twoPoint = true;
    }
  }
  const records = plans.map((pl) => pointRecords(pl, { now: opts.now }));
  const joinDays = plans.length ? Math.min(...plans.map((p) => p.joinDays)) : MAX_JOIN_DAYS;

  // Gaps: for one series, its own; across several, only the spans where NO
  // series has a reading (each series still lifts its own pen).
  let gaps;
  if (plans.length === 1) {
    gaps = plans[0].gapPlan.gaps;
    // The two-point connector says "nothing measured between" itself: the
    // span between its two captures is not also hatched.
    if (plans[0].twoPoint) {
      const [a, b] = plans[0].captured;
      gaps = gaps.filter((g) => !(g.fromDay >= a.day && g.toDay <= b.day));
    }
  } else {
    const merged = gapPlan(list.flatMap((s) => s.points.filter(inWin)), { maxJoinDays: MAX_JOIN_DAYS, now: opts.now });
    gaps = merged.gaps;
    // A trailing stretch where every series only carries values forward.
    const lastCapAll = Math.max(...plans.map((pl) => (pl.captured.length ? pl.captured[pl.captured.length - 1].day : -Infinity)));
    const lastAnyAll = Math.max(...plans.map((pl) => (pl.observed.length ? pl.observed[pl.observed.length - 1].day : -Infinity)));
    if (Number.isFinite(lastCapAll) && lastAnyAll - lastCapAll > MAX_JOIN_DAYS) {
      gaps.push(_gapEntry(lastCapAll, lastAnyAll, { now: opts.now || null, trailing: true }));
    }
  }

  const marks = new Set();
  for (const pl of plans) {
    if (pl.twoPoint) marks.add('two-point');
    else {
      if (pl.runs.some((r) => !r.stepped && r.idx.length > 1)) marks.add('line');
      if (pl.runs.some((r) => r.idx.length === 1)) marks.add('dot');
    }
    if (pl.stepped) marks.add('stepped');
    if (pl.held && !pl.stepped && pl.runs.some((r) => r.idx.length > 1)) marks.add('held');
    if (pl.hollow.length) marks.add('rounded');
    if (pl.observed.some((p) => p.exact === 'standin')) marks.add('standin');
    if (pl.observed.some((p) => p.exact === 'partial')) marks.add('partial');
    if (pl.runs.some((r) => r.carried.length)) marks.add('carried');
    if (pl.observed.some((p) => p.revisedFrom !== null)) marks.add('revised');
    if (pl.switches.length) marks.add('switch');
    if (pl.seams.length) marks.add('seam');
    if (pl.windowChanges.length) marks.add('window');
    if (pl.series.jump) marks.add('jump');
  }
  if (gaps.length) marks.add('gap');
  const fmtOpts = opts.now ? { now: opts.now } : {};
  const posts = (Array.isArray(opts.posts) ? opts.posts : [])
    .map((p) => dayNum(p && (p.date || p.t || p.published_at)))
    .filter((d) => d !== null && fromDay !== null && d >= fromDay && d <= toDay);
  if (posts.length) marks.add('post');
  const markers = (Array.isArray(opts.markers) ? opts.markers : [])
    .filter((m) => { const d = dayNum(m && m.date); return d !== null && fromDay !== null && d >= fromDay && d <= toDay; });
  for (const m of markers) marks.add('marker:' + (m.kind || 'event'));

  const plan = {
    series: plans,
    records,
    fromDay,
    toDay,
    hasData,
    joinDays,
    gaps,
    switches: plans.flatMap((p) => p.switches.map((s) => ({ ...s, seriesId: p.series.id }))),
    seams: plans.flatMap((p) => p.seams.map((s) => ({ ...s, seriesId: p.series.id, words: _methodWords(p.series, s.toMethod) }))),
    windowChanges: plans.flatMap((p) => p.windowChanges.map((s) => ({ ...s, seriesId: p.series.id }))),
    posts,
    markers,
    marks,
    axis: opts.axis && opts.axis.kind === 'days-since' ? { kind: 'days-since', originDay: dayNum(opts.axis.origin), originLabel: opts.axis.label || null } : { kind: 'date' },
    fmtOpts,
  };
  plan.summary = summaryLine(plan);
  plan.desc = describeChart(plan);
  plan.footer = footerParts(plan);
  return plan;
}

// ── words (K20) ─────────────────────────────────────────────────────────────

/** K18: a cumulative series is labelled "(total)" wherever its noun is named. */
function _nounOf(series) {
  const noun = series.noun || 'readings';
  return series.metricKind === 'cumulative' ? noun + ' (total)' : noun;
}

function _whoWhat(series) {
  const pf = _platformName(series.platform);
  const who = series.label ? series.label + ' ' : '';
  return (who + (pf ? pf + ' ' : '') + _nounOf(series)).trim();
}

/** The window length of a rolling kind, in days ('rolling:28d' → 28). */
function _rollingDays(kind) {
  const m = /^rolling:(\d+)d$/.exec(String(kind || ''));
  return m ? Number(m[1]) : null;
}

/**
 * K17: the label of a rolling value — "unique, last 28 days · as of Sep 20".
 * A rolling count of plays/streams/views is not of unique people, so it drops
 * "unique".
 */
export function rollingLabel(series, dateText) {
  const n = _rollingDays(series && series.metricKind);
  const uniq = /\b(plays|streams|views|spins)\b/i.test(String((series && series.noun) || '')) ? '' : 'unique, ';
  return uniq + (n ? 'last ' + n + ' days' : 'rolling window') + ' · as of ' + dateText;
}

/**
 * summaryLine(plan) → the one-line summary above the chart (and its
 * aria-label). Names the series, the window, the latest value with its basis
 * verb, and the same-source change across the window; never a change across
 * a switch.
 */
export function summaryLine(plan) {
  const f = plan.fmtOpts || {};
  if (!plan.hasData) {
    return plan.fromDay !== null && plan.toDay !== null
      ? 'No readings between ' + fmtWindow(isoOfDay(plan.fromDay), isoOfDay(plan.toDay), f) + '.'
      : 'No readings yet.';
  }
  const win = fmtWindow(isoOfDay(plan.fromDay), isoOfDay(plan.toDay), f);
  if (plan.series.length > 1) {
    const drawn = plan.series.filter((p) => p.captured.length > 0).map((p) => _whoWhat(p.series));
    const none = plan.series.filter((p) => p.captured.length === 0).map((p) => _whoWhat(p.series));
    return drawn.join(', ') + ', ' + win + '.'
      + (none.length ? ' No readings in this window for ' + none.join(', ') + '.' : '');
  }
  const pl = plan.series[0];
  const s = pl.series;
  const recs = plan.records[0];
  const rolling = _isRolling(s.metricKind);
  // "As of" is the last CAPTURE: a carried value is not a reading (w0bi).
  let lastI = -1;
  for (let i = pl.observed.length - 1; i >= 0; i -= 1) if (!pl.observed[i].carried) { lastI = i; break; }
  const last = recs[lastI];
  const lastP = pl.observed[lastI];
  // K17: a rolling value is "unique, last 28 days · as of {date}"; K18: a
  // cumulative noun reads "(total)" (in _whoWhat).
  let out = _whoWhat(s) + ', ' + win + ': ' + (last.valueText || '—')
    + (rolling ? ' (' + rollingLabel(s, last.dateText) + ')' : ' as of ' + last.dateText);
  // Same-source change across the window: first CAPTURE of the latest lane.
  const lane = _laneKey(lastP);
  const firstIdx = pl.observed.findIndex((p) => !p.carried && _laneKey(p) === lane);
  const first = pl.observed[firstIdx];
  const seamAfter = pl.seams.find((sm) => sm.lane === lane && sm.atDay > first.day);
  if (firstIdx < lastI && !seamAfter) {
    const rounded = first.exact === 'rounded' || lastP.exact === 'rounded';
    const dc = describeChange({ from: first.v, to: lastP.v, rounded, step: s.step, platform: s.platform });
    if (dc.text) {
      out += ', ' + dc.text + (rolling ? ' vs ' : ' since ') + fmtDay(first.iso, f);
      // K8: a change measured across a no-capture gap says "over N days"
      // and, for a count, the weekly rate — never a bare figure that reads
      // as steady movement through the gap.
      const gapDays = plan.gaps
        .filter((g) => !g.trailing && g.fromDay >= first.day && g.toDay <= lastP.day)
        .reduce((n, g) => n + g.days, 0);
      if (gapDays > 0) {
        const span = lastP.day - first.day;
        const moved = dc.kind === 'up' || dc.kind === 'down';
        out += ', over ' + _days(span)
          + (!rolling && moved ? ' (' + (rounded ? APPROX + THIN : '') + fmtSigned(Math.round((dc.delta / span) * 7)) + ' a week)' : '')
          + ', including ' + _days(gapDays) + ' with no capture';
      }
    }
  }
  const sw = pl.switches[pl.switches.length - 1];
  const wc = pl.windowChanges[pl.windowChanges.length - 1];
  if (sw) out += '. Measure changed ' + fmtDay(sw.atIso, f) + ' (' + sw.fromNoun + ' → ' + sw.toNoun + '); no change is shown across it';
  else if (wc) out += '. Window recorded from ' + fmtDay(wc.atIso, f) + '; earlier readings are not compared with it';
  else if (seamAfter) out += '. Collection method changed ' + fmtDay(seamAfter.atIso, f) + '; no change is shown across it';
  // Values carried past the last capture are named, never read as readings.
  if (lastI < pl.observed.length - 1) out += '. No new reading after ' + last.dateText + '; later values are carried forward';
  return out + '.';
}

/** describeChart(plan) → the screen-reader description: every break and marker. */
export function describeChart(plan) {
  const f = plan.fmtOpts || {};
  const parts = [];
  for (const g of plan.gaps) parts.push(g.label + (g.cause ? ' (' + g.cause + ')' : '') + '.');
  for (const s of plan.switches) parts.push('Source changed ' + fmtDay(s.atIso, f) + ': ' + s.fromNoun + ' → ' + s.toNoun + '.');
  for (const s of plan.seams) parts.push('Collection method changed ' + fmtDay(s.atIso, f) + (s.words ? ': ' + s.words : '') + '.');
  for (const s of plan.windowChanges) parts.push('Window recorded from ' + fmtDay(s.atIso, f) + '.');
  const hollow = plan.series.flatMap((p) => p.hollow.map((i) => p.observed[i]));
  const said = hollow.filter((p) => !p.inferred).length;
  const looks = hollow.length - said;
  if (said) parts.push((said === 1 ? 'One reading was rounded by the platform and is' : fmtCount(said) + ' readings were rounded by the platform and are') + ' not joined.');
  if (looks) parts.push((looks === 1 ? 'One reading looks rounded and is' : fmtCount(looks) + ' readings look rounded and are') + ' not joined.');
  if (plan.series.some((p) => p.stepped)) parts.push('Every reading was rounded by the platform, so the line steps at the rounding level.');
  if (plan.series.some((p) => p.held && !p.stepped)) parts.push('Each reading holds until the next capture.');
  if (plan.posts.length) parts.push(fmtCount(plan.posts.length) + (plan.posts.length === 1 ? ' post' : ' posts') + ' published in this window (timing only).');
  for (const m of plan.markers) parts.push(eventKind(m.kind).label + ' ' + fmtDay(m.date, f) + (m.label ? ': ' + m.label : '') + '.');
  if (!parts.length) parts.push('No breaks in this window.');
  return parts.join(' ');
}

/** footerParts(plan) → the footer phrases (K20). */
export function footerParts(plan) {
  const out = [DAY_BASIS_NOTE, joinText(plan.joinDays)];
  return out;
}

// ── SVG pieces ──────────────────────────────────────────────────────────────

let _uid = 0;
function _nextId(prefix) {
  _uid += 1;
  return prefix + '-' + _uid;
}

const INK = Object.freeze({
  axis: 'var(--text-3)',
  grid: 'var(--rule)',
  base: 'var(--rule-strong)',
  text2: 'var(--text-2)',
  text: 'var(--text)',
  plate: 'var(--sf-raised)',
  hatch: 'var(--gap-hatch, color-mix(in oklch, var(--text-3) 26%, transparent))',
  hatchFill: 'var(--gap-fill, color-mix(in oklch, var(--text-3) 6%, transparent))',
  hatchEdge: 'color-mix(in oklch, var(--text-3) 70%, transparent)',
  warn: 'var(--warn)',
  accent: 'var(--accent)',
});

const FONT = 12;          // §4.8 caption floor
const CHAR_W = 6.9;       // average advance at 12px (tabular digits ≈ 7)

function _textW(s) {
  return String(s).length * CHAR_W;
}

function _hatchDefs(id) {
  return `<pattern id="${escapeHtml(id)}" patternUnits="userSpaceOnUse" width="6" height="6" patternTransform="rotate(45)">`
    + `<rect width="6" height="6" style="fill:${INK.hatchFill}"/>`
    + `<line x1="0" y1="0" x2="0" y2="6" style="stroke:${INK.hatch}" stroke-width="1.6"/></pattern>`;
}

function _glyph(kind, x, y, color) {
  // 10×10 SVG marks (never font fallback glyphs).
  const t = `translate(${_f(x)} ${_f(y)})`;
  const c = escapeHtml(color);
  if (kind === 'switch') {
    return `<g transform="${t}" fill="none" stroke="${c}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">`
      + '<path d="M8.4 4.2A3.6 3.6 0 1 0 7.6 7.4"/><path d="M8.6 1.6V4.4H5.8"/></g>';
  }
  if (kind === 'seam') {
    return `<g transform="${t}" fill="none" stroke="${c}" stroke-width="1.3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">`
      + '<path d="M1 3.2H9M7 1.2L9 3.2 7 5.2M9 7H1M3 5L1 7 3 9"/></g>';
  }
  if (kind === 'window') {
    return `<g transform="${t}" fill="none" stroke="${c}" stroke-width="1.3" stroke-linecap="round" aria-hidden="true">`
      + '<path d="M5 1V8.6M1.2 8.6H8.8"/></g>';
  }
  return '';
}

function _chip({ x, y, text, glyph, minX, maxX }) {
  // w2a1i (2026-09-25): a chip wider than the plot draws its glyph alone,
  // with the words in a <title> (it used to overflow the SVG to the left).
  if (glyph && _textW(text) + 30 > maxX - minX) {
    const w0 = 24;
    let gx = x - w0 / 2;
    if (gx < minX) gx = minX;
    if (gx + w0 > maxX) gx = maxX - w0;
    return {
      x: gx,
      w: w0,
      svg: `<g class="ck-chip ck-chip--glyph"><title>${escapeHtml(text)}</title><rect x="${_f(gx)}" y="${_f(y)}" width="${_f(w0)}" height="20" rx="10" fill="${INK.plate}" stroke="${INK.base}" stroke-width="1"/>`
        + _glyph(glyph, gx + 7, y + 5, INK.text2) + '</g>',
    };
  }
  const w = _textW(text) + (glyph ? 16 : 0) + 14;
  let cx = x - w / 2;
  if (cx < minX) cx = minX;
  if (cx + w > maxX) cx = maxX - w;
  const g = glyph ? _glyph(glyph, cx + 7, y + 5, INK.text2) : '';
  return {
    x: cx,
    w,
    svg: `<g class="ck-chip"><rect x="${_f(cx)}" y="${_f(y)}" width="${_f(w)}" height="20" rx="10" fill="${INK.plate}" stroke="${INK.base}" stroke-width="1"/>`
      + g
      + `<text x="${_f(cx + (glyph ? 22 : 7))}" y="${_f(y + 14)}" font-size="${FONT}" fill="${INK.text2}">${escapeHtml(text)}</text></g>`,
  };
}

/** Place chips in up to two rows without overlap. */
function _layoutChips(chips, { top, minX, maxX }) {
  const rows = [[], []];
  let out = '';
  let usedRows = 0;
  for (const c of chips) {
    // Same width rule as _chip (a too-wide glyph chip shrinks to its glyph).
    const w = c.glyph && _textW(c.text) + 30 > maxX - minX ? 24 : _textW(c.text) + (c.glyph ? 16 : 0) + 14;
    let placed = false;
    for (let r = 0; r < rows.length && !placed; r += 1) {
      let cx = c.x - w / 2;
      if (cx < minX) cx = minX;
      if (cx + w > maxX) cx = maxX - w;
      if (rows[r].every(([a, b]) => cx + w + 6 <= a || cx >= b + 6)) {
        rows[r].push([cx, cx + w]);
        out += _chip({ x: c.x, y: top + r * 24, text: c.text, glyph: c.glyph, minX, maxX }).svg;
        usedRows = Math.max(usedRows, r + 1);
        placed = true;
      }
    }
  }
  return { svg: out, rows: usedRows };
}

/**
 * Colour-blind safe (1.6 B4): html[data-cvd="on"] is the Customizer's switch.
 * It adds the two NON-colour channels to every multi-series chart: a mark
 * shape per series (the platform's own --pf-*-shape, else a fixed cycle) and a
 * dash on every second series, plus a direct end label so a line is named at
 * its end and never only by a legend swatch. Read at render time: the app
 * re-renders on the switch, so a chart is never stale.
 */
const CVD_SHAPES = ['circle', 'square', 'triangle', 'diamond', 'cross'];
function _cvdOn() {
  return typeof document !== 'undefined' && !!document.documentElement
    && !!document.documentElement.dataset && document.documentElement.dataset.cvd === 'on';
}

function _markShape(shape, x, y, r, { fill, stroke, strokeWidth = 1.5, opacity = null }) {
  const op = opacity === null ? '' : ` opacity="${opacity}"`;
  const fs = ` fill="${escapeHtml(fill)}"` + (stroke ? ` stroke="${escapeHtml(stroke)}" stroke-width="${strokeWidth}"` : '');
  if (shape === 'triangle') {
    const k = r * 1.3;
    return `<path d="M${_f(x)} ${_f(y - k)}L${_f(x + k)} ${_f(y + k * 0.8)}L${_f(x - k)} ${_f(y + k * 0.8)}Z"${fs}${op}/>`;
  }
  if (shape === 'cross') {
    const k = r * 1.2;
    return `<path d="M${_f(x - k)} ${_f(y)}H${_f(x + k)}M${_f(x)} ${_f(y - k)}V${_f(y + k)}" fill="none" stroke="${escapeHtml(fill)}" stroke-width="${_f(Math.max(1.6, r * 0.7))}" stroke-linecap="round"${op}/>`;
  }
  if (shape === 'diamond') {
    const k = r * 1.25;
    return `<path d="M${_f(x)} ${_f(y - k)}L${_f(x + k)} ${_f(y)}L${_f(x)} ${_f(y + k)}L${_f(x - k)} ${_f(y)}Z"${fs}${op}/>`;
  }
  if (shape === 'square') {
    return `<rect x="${_f(x - r)}" y="${_f(y - r)}" width="${_f(2 * r)}" height="${_f(2 * r)}" rx="1"${fs}${op}/>`;
  }
  return `<circle cx="${_f(x)}" cy="${_f(y)}" r="${_f(r)}"${fs}${op}/>`;
}

function _pathOf(pts, stepped) {
  let d = '';
  pts.forEach((p, k) => {
    if (k === 0) { d += `M${_f(p.x)} ${_f(p.y)}`; return; }
    if (stepped) {
      d += `H${_f(p.x)}V${_f(p.y)}`;
    } else {
      d += `L${_f(p.x)} ${_f(p.y)}`;
    }
  });
  return d;
}

/**
 * The drawing of one plot area. Shared by renderChart (one plot) and
 * renderPanels (one per panel). Returns { svg, height }.
 */
function _plotSvg(plan, geo) {
  const { W, H, padL, padR, padT, padB, xs, Y, yd, showX, compactY, inspectable, idPrefix, chartName } = geo;
  const plotB = H - padB;
  const plotR = W - padR;
  const f = plan.fmtOpts || {};
  let defs = '';
  let back = '';
  let lines = '';
  let marks = '';
  let rules = '';
  let hits = '';
  let axis = '';

  // Grid + y labels.
  const ticks = compactY ? [yd.lo, yd.hi] : yd.ticks;
  const labelYs = [];
  ticks.forEach((t) => {
    const y = Y(t);
    const isBase = t === yd.lo;
    back += `<line${isBase ? '' : ' class="ck-grid"'} x1="${_f(padL)}" y1="${_f(y)}" x2="${_f(plotR)}" y2="${_f(y)}" stroke="${isBase ? INK.base : INK.grid}" stroke-width="1" vector-effect="non-scaling-stroke"${isBase ? '' : ' opacity="0.7"'}/>`;
    labelYs.push({ y, t });
  });
  // Collision: two labels closer than 14px collapse to one "range" label (§4.9).
  if (labelYs.length === 2 && Math.abs(labelYs[0].y - labelYs[1].y) < 14) {
    axis += `<text x="${_f(padL - 8)}" y="${_f((labelYs[0].y + labelYs[1].y) / 2 + 4)}" text-anchor="end" font-size="${FONT}" fill="${INK.axis}">${escapeHtml('range ' + fmtCount(yd.lo) + EN_DASH + fmtCount(yd.hi))}</text>`;
  } else {
    for (const { y, t } of labelYs) {
      axis += `<text x="${_f(padL - 8)}" y="${_f(y + 4)}" text-anchor="end" font-size="${FONT}" fill="${INK.axis}">${escapeHtml(yd.fmt ? yd.fmt(t) : fmtCount(t))}</text>`;
    }
  }
  if (!yd.zeroBased) {
    // K12 break glyph: two short slants across the axis floor.
    const bx = padL - 3;
    axis += `<path d="M${_f(bx - 3)} ${_f(plotB + 3)}L${_f(bx + 1)} ${_f(plotB - 3)}M${_f(bx + 1)} ${_f(plotB + 3)}L${_f(bx + 5)} ${_f(plotB - 3)}" stroke="${INK.axis}" stroke-width="1.2" fill="none" aria-hidden="true"/>`;
  }

  // Gap bands (K8).
  if (plan.gaps.length) {
    const pid = idPrefix + '-hatch';
    defs += _hatchDefs(pid);
    for (const g of plan.gaps) {
      const x0 = xs.x(g.fromDay);
      const x1 = xs.x(g.toDay);
      if (x0 === null || x1 === null) continue;
      const w = Math.max(1, x1 - x0);
      back += `<g class="ck-gap"><rect x="${_f(x0)}" y="${_f(padT)}" width="${_f(w)}" height="${_f(plotB - padT)}" fill="url(#${escapeHtml(pid)})"/>`
        + `<line x1="${_f(x0)}" y1="${_f(padT)}" x2="${_f(x0)}" y2="${_f(plotB)}" style="stroke:${INK.hatchEdge}" stroke-width="1" vector-effect="non-scaling-stroke"/>`
        + `<line x1="${_f(x1)}" y1="${_f(padT)}" x2="${_f(x1)}" y2="${_f(plotB)}" style="stroke:${INK.hatchEdge}" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
      // The label, inside the band when it fits (two lines), else a <title> only.
      const l1 = 'No capture';
      const l2 = g.window + ' · ' + _days(g.days);
      const cause = g.cause;
      const need = Math.max(_textW(l2), cause ? _textW(cause) : 0) + 12;
      const shortL2 = _days(g.days);
      if (w < need && w >= _textW(l1) + 12 && plotB - padT >= 42) {
        // Too narrow for the dates: "No capture / 14 days". The dates stay in
        // the <title>, the description and the table.
        const cx = x0 + w / 2;
        back += `<text x="${_f(cx)}" y="${_f(padT + 16)}" text-anchor="middle" font-size="${FONT}" font-weight="600" fill="${INK.text2}">${escapeHtml(l1)}</text>`
          + `<text x="${_f(cx)}" y="${_f(padT + 31)}" text-anchor="middle" font-size="${FONT}" fill="${INK.text2}">${escapeHtml(shortL2)}</text>`;
      } else if (w >= need && plotB - padT >= (cause ? 58 : 42)) {
        const cx = x0 + w / 2;
        const ty = padT + 16;
        back += `<text x="${_f(cx)}" y="${_f(ty)}" text-anchor="middle" font-size="${FONT}" font-weight="600" fill="${INK.text2}">${escapeHtml(l1)}</text>`
          + `<text x="${_f(cx)}" y="${_f(ty + 15)}" text-anchor="middle" font-size="${FONT}" fill="${INK.text2}">${escapeHtml(l2)}</text>`
          + (cause ? `<text x="${_f(cx)}" y="${_f(ty + 30)}" text-anchor="middle" font-size="${FONT}" fill="${INK.axis}">${escapeHtml(cause)}</text>` : '');
      }
      back += `<title>${escapeHtml(g.label + (cause ? ' · ' + cause : ''))}</title></g>`;
    }
  }

  // Series.
  const chips = [];
  plan.series.forEach((pl, si) => {
    const s = pl.series;
    const paint = seriesPaint(s);
    const recs = plan.records[si];
    const P = pl.observed.map((p) => ({ x: xs.x(p.day), y: Y(p.v), p }));
    const cvd = _cvdOn() && plan.series.length > 1;
    const cvdShape = cvd ? ((paint.shape && paint.shape !== 'circle') ? paint.shape : CVD_SHAPES[si % CVD_SHAPES.length]) : null;
    const dashVal = paint.dash || (cvd && si % 2 === 1 ? '6 3' : null);
    const dash = dashVal && plan.series.length > 1 ? ` stroke-dasharray="${escapeHtml(dashVal)}"` : '';
    const cvdStride = cvd ? Math.max(1, Math.ceil(pl.observed.length / 6)) : 1;

    // Jump underlay (§4.9): a 6px warn band under the segment.
    if (s.jump) {
      const a = dayNum(s.jump.from);
      const b = dayNum(s.jump.to);
      const ia = pl.observed.findIndex((p) => p.day === a);
      const ib = pl.observed.findIndex((p) => p.day === b);
      if (ia >= 0 && ib > ia) {
        lines += `<path d="M${_f(P[ia].x)} ${_f(P[ia].y)}L${_f(P[ib].x)} ${_f(P[ib].y)}" stroke="${INK.warn}" stroke-opacity="0.35" stroke-width="6" stroke-linecap="round" fill="none"/>`;
        if (s.jump.text) chips.push({ x: (P[ia].x + P[ib].x) / 2, text: String(s.jump.text), glyph: null });
      }
    }

    // w2a1i: two captures only (opts.twoPoint 'dashed') — a faint dashed
    // connector between two full dots; no run is drawn as a line.
    if (pl.twoPoint && P.length === 2 && P[0].x !== null && P[1].x !== null) {
      lines += `<path class="ck-twopoint" d="M${_f(P[0].x)} ${_f(P[0].y)}L${_f(P[1].x)} ${_f(P[1].y)}" fill="none" stroke="${escapeHtml(paint.stroke)}" stroke-width="1.25" stroke-dasharray="2 4" stroke-linecap="round" opacity="0.5" vector-effect="non-scaling-stroke"/>`;
    }

    // Runs.
    for (const r of (pl.twoPoint ? [] : pl.runs)) {
      const op = r.muted ? ' opacity="0.45"' : '';
      const pts = r.idx.map((i) => P[i]);
      if (r.muted) {
        // Label the ended measure with its noun, at the end of its last run.
        const lane = pl.lanes.find((l) => l.key === r.lane);
        const lastRun = pl.runs.filter((x) => x.lane === r.lane).pop();
        const txt = lane ? (lane.noun || s.sourceNouns[lane.source]) : null;
        if (lastRun === r && txt) {
          const end = pts[pts.length - 1];
          // w2a1i (2026-09-25): a label that would run into the y-axis figures
          // anchors 'start' at the run's first point instead, and is skipped
          // when it does not fit there either (the ↻ chip and the footer still
          // name the measure).
          const tw = _textW(txt);
          if (end.x - 6 - tw >= padL) {
            marks += `<text x="${_f(end.x - 6)}" y="${_f(end.y - 9)}" text-anchor="end" font-size="${FONT}" fill="${INK.text2}">${escapeHtml(txt)}</text>`;
          } else {
            const st = pts[0];
            const sx = Math.max(st.x, padL + 4);
            if (sx + tw <= plotR) {
              marks += `<text x="${_f(sx)}" y="${_f(st.y - 9)}" text-anchor="start" font-size="${FONT}" fill="${INK.text2}">${escapeHtml(txt)}</text>`;
            }
          }
        }
      }
      if (r.idx.length < 2) continue;
      if (r.carried.length) {
        // Split: segments INTO a carried point are dotted.
        for (let k = 1; k < r.idx.length; k += 1) {
          const into = pl.observed[r.idx[k]].carried;
          lines += `<path class="ck-line" d="${_pathOf([pts[k - 1], pts[k]], r.stepped || r.held)}" fill="none" stroke="${escapeHtml(paint.stroke)}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"${into ? ' stroke-dasharray="1.5 3.5"' : dash}${op}/>`;
        }
      } else {
        lines += `<path class="ck-line" d="${_pathOf(pts, r.stepped || r.held)}" fill="none" stroke="${escapeHtml(paint.stroke)}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"${dash}${op}/>`;
      }
    }

    // Marks per reading.
    pl.observed.forEach((p, i) => {
      const pt = P[i];
      if (pt.x === null) return;
      const lane = _laneKey(p);
      const isMuted = pl.muted.has(lane);
      const shape = p.exact === 'standin' ? 'diamond' : (cvdShape || 'circle');
      const isLast = i === pl.lastIdx;
      if (p.carried) return;                                   // a carried value is not a capture
      if (p.callout) {
        // Centred on the reading, clamped inside the plot; below the point
        // when it fits, otherwise above.
        const half = _textW(p.callout) / 2;
        const cx = Math.min(Math.max(pt.x, padL + half), plotR - half);
        const cy = pt.y + 20 <= plotB - 2 ? pt.y + 18 : pt.y - 10;
        marks += `<text class="ck-callout" x="${_f(cx)}" y="${_f(cy)}" text-anchor="middle" font-size="${FONT}" fill="${INK.text}">${escapeHtml(p.callout)}</text>`;
      }
      if (p.exact === 'rounded' && (!pl.stepped || isLast)) {
        marks += _markShape(shape, pt.x, pt.y, 3.4, { fill: INK.plate, stroke: paint.stroke, strokeWidth: 1.5, opacity: isMuted ? 0.55 : null });
        return;
      }
      if (pl.stepped) return;                                   // a stepped series shows only its last hollow mark
      const full = isLast || pl.breakIdx.has(i) || p.special || !!pl.twoPoint;
      if (full) {
        marks += _markShape(shape, pt.x, pt.y, cvd ? 4.8 : 4.2, { fill: paint.stroke, stroke: INK.plate, strokeWidth: 2, opacity: isMuted ? 0.55 : null });
        if (cvd && isLast) {
          const nm = String(_whoWhat(s) || '').slice(0, 18);
          if (nm) {
            const tw = _textW(nm);
            const lx = Math.max(pt.x, padL + tw);
            marks += `<text class="ck-endlabel" x="${_f(lx)}" y="${_f(pt.y - 10)}" text-anchor="end" font-size="${FONT}" font-weight="600" fill="${INK.text}">${escapeHtml(nm)}</text>`;
          }
        }
      } else if (cvd && i % cvdStride === 0) {
        marks += _markShape(shape, pt.x, pt.y, 3.4, { fill: paint.stroke, stroke: INK.plate, strokeWidth: 1.5, opacity: isMuted ? 0.55 : null });
      } else {
        marks += _markShape(shape, pt.x, pt.y, shape === 'diamond' ? 2.4 : 2, { fill: paint.stroke, opacity: isMuted ? 0.3 : 0.45 });
      }
      if (p.revisedFrom !== null) {
        marks += `<path d="M${_f(pt.x - 4)} ${_f(pt.y + 8)}L${_f(pt.x)} ${_f(pt.y + 12)}L${_f(pt.x + 4)} ${_f(pt.y + 8)}" fill="none" stroke="${INK.text2}" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"/>`;
      }
    });

    // Hits: one per reading (sampled past MAX_HITS), carrying the point record.
    const sample = _hitIndices(pl.observed.length);
    let roving = -1;
    pl.observed.forEach((p, i) => {
      if (!sample.has(i)) return;
      const pt = P[i];
      if (pt.x === null) return;
      const rec = recs[i];
      roving += 1;
      const name = chartName || _whoWhat(s);
      const aria = inspectable ? ` role="button" tabindex="${roving === 0 ? '0' : '-1'}" aria-label="${escapeHtml(name + ', ' + rec.dateText + ': ' + (rec.valueText || '—'))}"` : '';
      hits += `<circle class="chart-hit" cx="${_f(pt.x)}" cy="${_f(pt.y)}" r="9" fill="transparent"`
        + ` data-cv="${escapeHtml(rec.valueText || '—')}" data-cl="${escapeHtml(rec.dateText)}" data-cs="${escapeHtml(name)}"`
        + ` data-cc="${escapeHtml(paint.stroke)}" data-iso="${escapeHtml(rec.iso)}"`
        + (inspectable ? ` data-inspect data-date="${escapeHtml(rec.dateText)}"` : '')
        + pointRecordAttr(rec) + aria + '></circle>';
    });
  });

  // Break rules and chips (↻ ⇄ ⟂).
  const ruleX = (b, pl) => {
    const gapHere = plan.gaps.find((g) => g.toDay === b.atDay);
    const xa = xs.x(b.prevDay);
    const xb = xs.x(b.atDay);
    if (xb === null) return null;
    if (gapHere || xa === null) return xb - 3;
    return (xa + xb) / 2;
  };
  for (const b of plan.switches) {
    const x = ruleX(b);
    if (x === null) continue;
    rules += `<line x1="${_f(x)}" y1="${_f(padT)}" x2="${_f(x)}" y2="${_f(plotB)}" stroke="${INK.text}" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`;
    chips.push({ x, text: b.fromNoun + ' → ' + b.toNoun, glyph: 'switch' });
  }
  for (const b of plan.seams) {
    const x = ruleX(b);
    if (x === null) continue;
    rules += `<line x1="${_f(x)}" y1="${_f(padT)}" x2="${_f(x)}" y2="${_f(plotB)}" stroke="${INK.text2}" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>`;
    chips.push({ x, text: (b.words || 'method changed') + ' from ' + fmtDay(b.atIso, f), glyph: 'seam' });
  }
  for (const b of plan.windowChanges) {
    const x = ruleX(b);
    if (x === null) continue;
    rules += `<line x1="${_f(x)}" y1="${_f(padT)}" x2="${_f(x)}" y2="${_f(plotB)}" stroke="${INK.text2}" stroke-width="1" stroke-dasharray="2 2" vector-effect="non-scaling-stroke"/>`;
    chips.push({ x, text: 'window recorded from ' + fmtDay(b.atIso, f), glyph: 'window' });
  }
  chips.sort((a, b) => a.x - b.x);
  const chipTop = Math.max(2, padT - geo.chipBand);
  const laid = _layoutChips(chips, { top: chipTop, minX: padL, maxX: plotR });

  // Posts (K21): ticks under the axis baseline.
  let postSvg = '';
  for (const d of plan.posts) {
    const x = xs.x(d);
    if (x === null) continue;
    postSvg += `<line x1="${_f(x)}" y1="${_f(plotB + 3)}" x2="${_f(x)}" y2="${_f(plotB + 9)}" stroke="${INK.text2}" stroke-width="1.25" vector-effect="non-scaling-stroke"/>`;
  }
  if (postSvg) postSvg = `<g class="ck-posts" aria-hidden="true">${postSvg}</g>`;

  // Event markers (one feed per artist, chart-marker-sources.js markersFor).
  let evt = '';
  if (plan.markers.length) {
    const r = eventMarkersSvg({
      events: plan.markers,
      xOf: (iso) => {
        const d = dayNum(iso);
        if (d === null || d < plan.fromDay || d > plan.toDay) return null;
        return xs.x(d);
      },
      baselineY: plotB,
    });
    evt = r.svg;
  }

  // X axis.
  if (showX) {
    const labY = plotB + (plan.posts.length ? 24 : 18);
    const maxT = Math.max(2, Math.floor((plotR - padL) / 92));
    const ticks = plan.axis.kind === 'days-since'
      ? daysSinceTicks(plan.fromDay, plan.toDay, plan.axis.originDay, maxT)
      : dateTicks(plan.fromDay, plan.toDay, maxT, f);
    let lastEnd = -Infinity;
    for (const t of ticks) {
      const x = xs.x(t.day);
      if (x === null) continue;
      const w = _textW(t.label);
      let lx = x;
      let anchor = 'middle';
      if (x - w / 2 < padL - 4) { anchor = 'start'; lx = Math.max(x, padL - 4); }
      if (x + w / 2 > plotR + 4) { anchor = 'end'; lx = Math.min(x, plotR + 4); }
      const left = anchor === 'middle' ? lx - w / 2 : anchor === 'start' ? lx : lx - w;
      if (left < lastEnd + 8) continue;
      lastEnd = left + w;
      axis += `<line x1="${_f(x)}" y1="${_f(plotB)}" x2="${_f(x)}" y2="${_f(plotB + 3)}" stroke="${INK.base}" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
      axis += `<text x="${_f(lx)}" y="${_f(labY)}" text-anchor="${anchor}" font-size="${FONT}" fill="${INK.axis}">${escapeHtml(t.label)}</text>`;
    }
  }

  return {
    defs,
    body: back + lines + rules + marks + laid.svg + postSvg + evt + axis + hits,
    chipRows: laid.rows,
  };
}

// ── HTML frame ──────────────────────────────────────────────────────────────

function _keySwatch(kind, paint) {
  const c = escapeHtml(paint || 'var(--text-2)');
  const s = (inner) => `<svg class="ck-key__sw" width="22" height="12" viewBox="0 0 22 12" aria-hidden="true">${inner}</svg>`;
  switch (kind) {
    case 'line': return s(`<path d="M1 6H21" stroke="${c}" stroke-width="2" stroke-linecap="round"/><circle cx="11" cy="6" r="2.6" fill="${c}"/>`);
    case 'dot': return s(`<circle cx="11" cy="6" r="3" fill="${c}"/>`);
    case 'rounded': return s(`<circle cx="11" cy="6" r="3.4" fill="var(--sf-raised)" stroke="${c}" stroke-width="1.5"/>`);
    case 'stepped': return s(`<path d="M1 9H8V5H15V2H21" fill="none" stroke="${c}" stroke-width="2" stroke-linejoin="round"/>`);
    case 'standin': return s(`<path d="M11 2.2L14.8 6 11 9.8 7.2 6Z" fill="${c}"/>`);
    case 'partial': return s(`<circle cx="11" cy="6" r="3.6" fill="none" stroke="${c}" stroke-width="1.4"/><path d="M11 2.4A3.6 3.6 0 0 1 11 9.6Z" fill="${c}"/>`);
    case 'carried': return s(`<path d="M1 6H21" stroke="${c}" stroke-width="2" stroke-dasharray="1.5 3.5" stroke-linecap="round"/>`);
    // w2a1i: two captures, a faint dashed connector between two full dots.
    case 'two-point': return s(`<path d="M4 6H18" stroke="${c}" stroke-width="1.25" stroke-dasharray="2 4" opacity="0.5"/><circle cx="4" cy="6" r="2.6" fill="${c}"/><circle cx="18" cy="6" r="2.6" fill="${c}"/>`);
    case 'jump': return s(`<path d="M2 9L20 3" stroke="var(--warn)" stroke-opacity="0.35" stroke-width="6" stroke-linecap="round"/><path d="M2 9L20 3" stroke="${c}" stroke-width="2"/>`);
    // No pattern id (2026-09-25 w0bi): every legend and "?" key on a page
    // used to write the same id "ck-key-hatch", so a later chart's swatch
    // pointed at a pattern inside an earlier closed <details> and drew blank.
    // The hatch is drawn inline, clipped by a nested <svg> viewport.
    case 'gap': return s(`<svg x="1" y="1" width="20" height="10" viewBox="0 0 20 10"><rect width="20" height="10" style="fill:${INK.hatchFill}"/>`
      + `<path d="M-10 10L0 0M-6 10L4 0M-2 10L8 0M2 10L12 0M6 10L16 0M10 10L20 0M14 10L24 0M18 10L28 0" style="stroke:${INK.hatch}" stroke-width="1.6"/></svg>`
      + `<rect x="1" y="1" width="20" height="10" fill="none" style="stroke:${INK.hatchEdge}"/>`);
    case 'mixed': return s(eventGlyph(EVENT_MIXED.shape, 9, 6, EVENT_MIXED.color) + `<text x="13" y="11" font-size="12" fill="var(--text-2)">2</text>`);
    case 'switch': return s(`<path d="M11 0V12" stroke="var(--text)" stroke-width="1.5"/>`);
    case 'seam': return s(`<path d="M11 0V12" stroke="var(--text-2)" stroke-width="1" stroke-dasharray="3 3"/>`);
    case 'window': return s(`<path d="M11 0V12" stroke="var(--text-2)" stroke-width="1" stroke-dasharray="2 2"/>`);
    case 'revised': return s(`<path d="M7 4L11 8 15 4" fill="none" stroke="var(--text-2)" stroke-width="1.4" stroke-linecap="round"/>`);
    case 'post': return s(`<path d="M11 2V10" stroke="var(--text-2)" stroke-width="1.25"/>`);
    case 'absent': return s(`<path d="M3 6H19" stroke="var(--text-3)" stroke-width="1.25" stroke-dasharray="2 3"/>`);
    default: return s(`<circle cx="11" cy="6" r="3" fill="var(--text-3)"/>`);
  }
}

/** A marker kind's legend swatch: its own chart glyph (chart-events eventGlyph). */
function _markerSwatch(ek) {
  return `<svg class="ck-key__sw" width="22" height="12" viewBox="0 0 22 12" aria-hidden="true">${eventGlyph(ek.shape, 11, 6, ek.color)}</svg>`;
}

// The lettered note mark scaled into the 22 × 12 swatch: 16 tall → 11.5.
const NOTE_SWATCH_SCALE = 0.72;

/**
 * The Note swatch when the chart draws a note WITH its initial (w1f
 * integration, 2026-09-25): the same lettered triangle, same letter, scaled
 * to the swatch — so the legend matches the mark on the chart.
 */
function _noteInitialSwatch(initial) {
  const ek = eventKind('note');
  return `<svg class="ck-key__sw" width="22" height="12" viewBox="0 0 22 12" aria-hidden="true">${noteInitialGlyph(initial, 11, 6, ek.color, NOTE_SWATCH_SCALE)}</svg>`;
}

/**
 * The note forms a chart's markers draw (w1f fix round 2026-09-25):
 *   { initials: [distinct initials, in first-seen order], plain: bool }
 * `plain` is a note with no usable initial (chart-events eventInitial),
 * drawn as the small triangle.
 */
function _noteFormsOf(markers) {
  const initials = [];
  let plain = false;
  for (const m of (Array.isArray(markers) ? markers : [])) {
    if (!m || m.kind !== 'note') continue;
    const ch = eventInitial(m.initial);
    if (!ch) { plain = true; continue; }
    if (initials.indexOf(ch) < 0) initials.push(ch);
  }
  return { initials, plain };
}

// Up to this many distinct note initials, the legend shows each one; past
// it, one neutral "N" stands for "any initial" (the full key's form).
const NOTE_SWATCH_MAX = 3;

/**
 * The legend's Note swatches: one lettered triangle per DISTINCT initial the
 * chart draws (so a chart with an "E" and an "R" note keys both, never "E"
 * alone), a neutral "N" when there are more than NOTE_SWATCH_MAX, plus the
 * small plain triangle when some note has no initial. Returns
 * { swatches: html, label } or null when no note has an initial.
 */
function _noteLegend(markers, ek) {
  const { initials, plain } = _noteFormsOf(markers);
  if (!initials.length) return null;
  const many = initials.length > NOTE_SWATCH_MAX;
  const letters = many ? ['N'] : initials;
  const swatches = letters.map((ch) => _noteInitialSwatch(ch)).join('') + (plain ? _markerSwatch(ek) : '');
  const label = many ? ek.label + ' (letter is its initial)' : ek.label;
  return { swatches: `<span class="ck-key__sws">${swatches}</span>`, label };
}

function _legendHtml(plan, { seriesKeys = true } = {}) {
  const m = plan.marks;
  const single = plan.series.length === 1 ? plan.series[0].series : null;
  const paint = single ? seriesPaint(single).stroke : 'var(--text-2)';
  const pf = single ? (_platformName(single.platform) || 'the platform') : 'the platform';
  const readings = [];
  const breaks = [];
  const other = [];
  if (plan.series.length > 1 && seriesKeys) {
    for (const pl of plan.series) {
      if (!pl.captured.length) {
        readings.push(`<span class="ck-key ck-key--absent">${_keySwatch('absent')}${escapeHtml(_whoWhat(pl.series) + ': no readings in this window')}</span>`);
        continue;
      }
      readings.push(`<span class="ck-key">${_keySwatch('line', seriesPaint(pl.series).stroke)}${escapeHtml(_whoWhat(pl.series))}</span>`);
    }
  } else if (m.has('line')) readings.push(`<span class="ck-key">${_keySwatch('line', paint)}Reading</span>`);
  // Who rounded: named per platform, never "the platform" for a series whose
  // platform is known, and never "Rounded by …" for an inferred reading.
  const pfList = (pls) => {
    const names = Array.from(new Set(pls.map((pl) => _platformName(pl.series.platform)).filter(Boolean)));
    return names.length ? names.join(' and ') : 'the platform';
  };
  if (m.has('stepped')) {
    const steppedPlans = plan.series.filter((pl) => pl.stepped);
    const st = single && single.step ? ' (nearest ' + fmtCount(single.step) + ')' : '';
    const who = single ? pf : pfList(steppedPlans);
    readings.push(`<span class="ck-key">${_keySwatch('stepped', paint)}${escapeHtml(who + (steppedPlans.length > 1 && !single ? ' round these counts' : ' rounds this count') + st + ', so the line steps')}</span>`);
  }
  if (m.has('held')) readings.push(`<span class="ck-key">${_keySwatch('stepped', paint)}Each reading holds until the next capture</span>`);
  if (m.has('rounded')) {
    // A hollow mark the platform said it rounded, and one the kernel only
    // inferred ("looks rounded"), are keyed separately: an inferred reading is
    // never described as "Rounded by Instagram".
    const byPlatform = plan.series.filter((pl) => pl.hollow.some((i) => !pl.observed[i].inferred));
    const byInference = plan.series.some((pl) => pl.hollow.some((i) => pl.observed[i].inferred));
    if (byPlatform.length) readings.push(`<span class="ck-key">${_keySwatch('rounded', paint)}${escapeHtml('≈ Rounded by ' + (single ? pf : pfList(byPlatform)) + ', not joined')}</span>`);
    if (byInference) readings.push(`<span class="ck-key">${_keySwatch('rounded', paint)}${escapeHtml('≈ Looks rounded, not joined')}</span>`);
  }
  if (m.has('standin')) {
    const noun = single ? (single.points.find((p) => p.exact === 'standin') || {}).noun : null;
    readings.push(`<span class="ck-key">${_keySwatch('standin', paint)}${escapeHtml('Stand-in measure' + (noun ? ' (' + noun + ')' : ''))}</span>`);
  }
  if (m.has('partial')) readings.push(`<span class="ck-key">${_keySwatch('partial', paint)}Partial sample</span>`);
  if (m.has('carried')) readings.push(`<span class="ck-key">${_keySwatch('carried', paint)}Carried forward, no new reading</span>`);
  if (m.has('two-point')) readings.push(`<span class="ck-key">${_keySwatch('two-point', paint)}Two captures, nothing measured between</span>`);
  if (m.has('jump')) readings.push(`<span class="ck-key">${_keySwatch('jump', paint)}Most of the change in one capture step</span>`);
  if (m.has('gap')) breaks.push(`<span class="ck-key">${_keySwatch('gap')}${escapeHtml('No capture for more than ' + _days(Math.floor(plan.joinDays)))}</span>`);
  if (m.has('switch')) breaks.push(`<span class="ck-key">${_keySwatch('switch')}Source changed, line ends</span>`);
  if (m.has('seam')) breaks.push(`<span class="ck-key">${_keySwatch('seam')}Collection method changed</span>`);
  if (m.has('window')) breaks.push(`<span class="ck-key">${_keySwatch('window')}Window recorded from here</span>`);
  if (m.has('revised')) breaks.push(`<span class="ck-key">${_keySwatch('revised')}Revised by the platform</span>`);
  if (m.has('post')) other.push(`<span class="ck-key">${_keySwatch('post')}Post published (timing only)</span>`);
  for (const k of m) {
    if (!k.startsWith('marker:')) continue;
    const ek = eventKind(k.slice(7));
    // The swatch is the SAME glyph the chart draws for this kind (w0bi); a
    // note with an initial is keyed by its lettered triangle, one per
    // distinct initial (w1f; fix round 2026-09-25, _noteLegend).
    const nl = k === 'marker:note' ? _noteLegend(plan.markers, ek) : null;
    other.push(nl
      ? `<span class="ck-key ck-key--note">${nl.swatches}${escapeHtml(nl.label)}</span>`
      : `<span class="ck-key">${_markerSwatch(ek)}${escapeHtml(ek.label)}</span>`);
  }
  const group = (head, items) => (items.length
    ? `<span class="ck-legend__group"><span class="ck-legend__head">${escapeHtml(head)}</span>${items.join('')}</span>`
    : '');
  const html = group('Readings', readings) + group('Breaks', breaks) + group('Also shown', other);
  return `<div class="ck-legend">${html}${fullKeyHtml(plan.joinDays)}</div>`;
}

/**
 * fullKeyHtml(joinDays) → the "?" full key (§4.9: the legend lists only the
 * marks present; the full key is one click away). A native <details>
 * disclosure: keyboard- and screen-reader-operable with no script and no
 * delegated handler, closed by default, opening as an anchored popover under
 * its "?" (styles: .ck-keyall in 12-chart-kernel.css).
 */
export function fullKeyHtml(joinDays = MAX_JOIN_DAYS) {
  const n = _days(Math.max(1, Math.floor(joinDays)));
  const row = (sw, head, words) => `<li>${sw}<span><b>${escapeHtml(head)}</b> ${escapeHtml(words)}</span></li>`;
  const ink = 'var(--text-2)';
  const rows = [
    row(_keySwatch('line', ink), 'Reading.', 'A dot is a capture. A line joins two readings of the same source at most ' + n + ' apart.'),
    row(_keySwatch('rounded', ink), '≈ Rounded.', 'Hollow and never joined: the platform rounded it, or it looks rounded. The tooltip shows the exact neighbours.'),
    row(_keySwatch('stepped', ink), 'Stepped.', 'Every reading is rounded, so the line steps at the rounding level.'),
    row(_keySwatch('standin', ink), 'Stand-in.', 'A different measure in this slot, named in the tooltip.'),
    row(_keySwatch('partial', ink), 'Partial sample.', 'Read from part of the data only.'),
    row(_keySwatch('carried', ink), 'Dotted.', 'Carried forward: no new reading that day.'),
    row(_keySwatch('jump', ink), 'Highlighted segment.', 'Most of the change happened in one capture step.'),
    row(_keySwatch('gap'), 'Hatched band.', 'No capture for more than ' + n + ', so no line is drawn through it.'),
    row(_keySwatch('switch'), '↻ Source changed.', 'The line ends; no change is shown across it.'),
    row(_keySwatch('seam'), '⇄ Method changed.', 'The line continues; no change is computed across it.'),
    row(_keySwatch('window'), '⟂ Window recorded.', 'Readings before it are not compared with readings after it.'),
    row(_keySwatch('revised'), '↓ Revised.', 'The platform changed a number it had already reported.'),
    row(_keySwatch('post'), 'Tick under the axis.', 'A post was published (timing only, not a cause).'),
  ];
  for (const k of ['release', 'pitch', 'playlist', 'playlist-seen', 'milestone', 'note', 'tracking']) {
    const ek = eventKind(k);
    rows.push(row(_markerSwatch(ek), ek.label + '.', 'Marked on the day it happened.'));
    // w1f integration: a note that has an initial draws it in a larger
    // triangle; the key shows that form too ("N" stands for any initial).
    if (k === 'note') rows.push(row(_noteInitialSwatch('N'), 'Note with its initial.', 'The letter is the note’s own initial; the hover card shows its first line.'));
  }
  rows.push(row(_keySwatch('mixed'), 'Grey mark with a number.', 'Several different events on one day; the number counts them.'));
  return `<details class="ck-keyall"><summary class="ck-keyall__btn" aria-label="Full chart key" title="Full chart key">?</summary>`
    + `<div class="ck-keyall__pop" role="group" aria-label="Full chart key"><p class="ck-keyall__head">How to read this chart</p><ul>${rows.join('')}</ul>`
    + `<p class="ck-keyall__foot">${escapeHtml(DAY_BASIS_NOTE + '. Colour is the platform, never the order of the series.')}</p></div></details>`;
}

function _tableHtml(plan, { caption = null } = {}) {
  const f = plan.fmtOpts || {};
  let rows = '';
  plan.series.forEach((pl, si) => {
    const s = pl.series;
    const recs = plan.records[si];
    const events = [];
    for (const r of recs) events.push({ day: r.day, order: 1, html: _recordRow(r) });
    for (const g of (plan.series.length === 1 ? plan.gaps : pl.gapPlan.gaps)) {
      events.push({ day: g.fromDay + 0.5, order: 2, html: `<tr class="ck-table__break"><td colspan="5">${escapeHtml(g.label + (g.cause ? ' · ' + g.cause : ''))}</td></tr>` });
    }
    for (const b of pl.switches) events.push({ day: b.atDay - 0.1, order: 0, html: `<tr class="ck-table__break"><td colspan="5">${escapeHtml('Source changed ' + fmtDay(b.atIso, f) + ': ' + b.fromNoun + ' → ' + b.toNoun)}</td></tr>` });
    for (const b of pl.seams) events.push({ day: b.atDay - 0.1, order: 0, html: `<tr class="ck-table__break"><td colspan="5">${escapeHtml('Collection method changed ' + fmtDay(b.atIso, f) + (b.toMethod ? ': ' + _methodWords(s, b.toMethod) : ''))}</td></tr>` });
    for (const b of pl.windowChanges) events.push({ day: b.atDay - 0.1, order: 0, html: `<tr class="ck-table__break"><td colspan="5">${escapeHtml('Window recorded from ' + fmtDay(b.atIso, f))}</td></tr>` });
    if (si === 0) {
      for (const d of plan.posts) events.push({ day: d + 0.2, order: 3, html: `<tr class="ck-table__marker"><td>${escapeHtml(fmtDay(isoOfDay(d), f))}</td><td colspan="4">Post published (timing only)</td></tr>` });
      for (const m of plan.markers) {
        const d = dayNum(m.date);
        events.push({ day: d + 0.3, order: 3, html: `<tr class="ck-table__marker"><td>${escapeHtml(fmtDay(m.date, f))}</td><td colspan="4">${escapeHtml(eventKind(m.kind).label + (m.label ? ': ' + m.label : ''))}</td></tr>` });
      }
    }
    events.sort((a, b) => a.day - b.day || a.order - b.order);
    if (!recs.length) events.push({ day: 0, order: 0, html: `<tr class="ck-table__break"><td colspan="5">No readings in this window</td></tr>` });
    const head = plan.series.length > 1 ? `<tr class="ck-table__series"><th colspan="5" scope="colgroup">${escapeHtml(_whoWhat(s))}</th></tr>` : '';
    rows += head + events.map((e) => e.html).join('');
  });
  const noun = plan.series.length === 1 ? (plan.series[0].series.noun ? _nounOf(plan.series[0].series) : 'Value') : 'Value';
  const cap = caption || plan.summary;
  return `<details class="ck-table"><summary>View as table</summary>`
    + `<div class="ck-table__scroll"><table><caption>${escapeHtml(cap)}</caption>`
    + `<thead><tr><th scope="col">Date</th><th scope="col" class="ck-num">${escapeHtml(_sentence(noun))}</th><th scope="col">Change</th><th scope="col">Source</th><th scope="col">Note</th></tr></thead>`
    + `<tbody>${rows}</tbody></table></div></details>`;
}

function _recordRow(r) {
  const note = [r.exactText, r.carriedText, r.revisedText, r.capturedText ? 'captured ' + r.capturedText : null].filter(Boolean).join(' · ');
  return `<tr><td>${escapeHtml(r.dateText)}</td><td class="ck-num">${escapeHtml(r.valueText || '—')}</td>`
    + `<td>${escapeHtml(r.changeText || '')}</td><td>${escapeHtml(r.sourceText || '')}</td><td>${escapeHtml(note)}</td></tr>`;
}

function _footHtml(parts) {
  return `<div class="ck-foot">${parts.map((p) => `<span>${escapeHtml(p)}</span>`).join('')}</div>`;
}

function refusalHtml(code, detail = '') {
  const words = REFUSAL_WORDS[code] || 'the data breaks the chart rules';
  return `<div class="ck ck--refused" role="note" data-kernel-refused="${escapeHtml(code)}">`
    + `<p class="ck-summary">${escapeHtml('This chart is not drawn: ' + words + '.')}</p>`
    + (detail ? `<p class="ck-foot">${escapeHtml(detail)}</p>` : '')
    + '</div>';
}

function _emptyHtml(plan) {
  return `<figure class="ck ck--empty" data-kernel-empty><figcaption class="ck-summary">${escapeHtml(plan.summary)}</figcaption></figure>`;
}

// ── public renderers ────────────────────────────────────────────────────────

/**
 * renderChart(seriesOrList, opts) → HTML: the full chart frame.
 * opts: { width=760, height=240, window:{from,to}, axis:{kind:'days-since',
 *   origin, label}, posts:[{date}], markers:[…], inspectable, now, title,
 *   expectedDays, legend=true, table=true, footer=true }
 * Multiple series of different kinds, measures or scales are handed to
 * renderPanels (K1/K2); one axis never carries two kinds.
 */
export function renderChart(input, opts = {}) {
  let list;
  try {
    list = _seriesList(input);
  } catch (e) {
    if (e instanceof ChartKernelError) return refusalHtml(e.code, e.message);
    throw e;
  }
  if (list.length > 1) {
    const pm = panelMode(list, { indexed: false });
    if (pm.mode === 'panels') return renderPanels(list, opts);
  }
  const plan = planChart(list, opts);
  if (!plan.hasData) return _emptyHtml(plan);
  const W = Number(opts.width) || 760;
  const plotH = Number(opts.height) || 240;
  const chipBand = plan.switches.length + plan.seams.length + plan.windowChanges.length + list.filter((s) => s.jump && s.jump.text).length > 0 ? 28 : 8;
  const values = plan.series.flatMap((pl) => pl.observed.map((p) => p.v));
  // The latest value and rounding step come from series that HAVE readings in
  // the window; a series with none is named as absent (summary, legend,
  // table), never read as a value.
  const drawnPlans = plan.series.filter((pl) => pl.captured.length > 0);
  const lead = drawnPlans[0];
  const lastV = lead.captured.length ? lead.captured[lead.captured.length - 1].v : lead.observed[lead.observed.length - 1].v;
  const step = lead.series.step || (lead.observed.find((p) => p.step) || {}).step
    || (drawnPlans.map((pl) => pl.series.step).find((x) => x != null)) || null;
  const yd = yDomain(values, { mode: 'line', latest: lastV, step });
  const labW = Math.max(...yd.ticks.map((t) => _textW(fmtCount(t))));
  const padL = Math.ceil(labW + 16);
  const padR = 16;
  let padT = chipBand + 8;
  const padB = plan.posts.length ? 34 : 28;
  // Two chip rows need more room: measure once with a trial layout.
  const trial = _plotSvg(plan, _geo(W, plotH + padT + padB, padL, padR, padT, padB, plan, yd, { chipBand, showX: true, idPrefix: 'probe', inspectable: false }));
  if (trial.chipRows > 1) padT += 24;
  const H = plotH + padT + padB;
  const id = _nextId('ck');
  const geo = _geo(W, H, padL, padR, padT, padB, plan, yd, { chipBand: chipBand + (trial.chipRows > 1 ? 24 : 0), showX: true, idPrefix: id, inspectable: !!opts.inspectable, chartName: opts.title || null });
  const drawn = _plotSvg(plan, geo);
  const footer = plan.footer.slice();
  if (yd.floorText) footer.push(yd.floorText);
  const dates = Array.from(new Set(plan.records.flatMap((recs) => recs.map((r) => r.iso)))).sort().join(',');
  const svg = `<svg class="ck-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeHtml(plan.summary)}"`
    + ` data-chart-fit data-pad-t="${padT}" data-pad-b="${H - padB}" data-link-dates="${escapeHtml(dates)}" style="font-variant-numeric:tabular-nums lining-nums">`
    + `<title>${escapeHtml(plan.summary)}</title><desc>${escapeHtml(plan.desc)}</desc>`
    + (drawn.defs ? `<defs>${drawn.defs}</defs>` : '')
    + drawn.body + '</svg>';
  return `<figure class="ck" data-chart-kernel data-kind="line"${opts.inspectable ? ' data-action="lens-open"' : ''}>`
    + `<figcaption class="ck-summary">${escapeHtml(plan.summary)}</figcaption>`
    + `<div class="ck-plot">${svg}</div>`
    + (opts.legend === false ? '' : _legendHtml(plan))
    + (opts.footer === false ? '' : _footHtml(footer))
    + (opts.table === false ? '' : _tableHtml(plan))
    + '</figure>';
}

function _geo(W, H, padL, padR, padT, padB, plan, yd, extra) {
  const xs = xScale({ fromDay: plan.fromDay, toDay: plan.toDay, x0: padL, x1: W - padR, kind: plan.axis.kind, origin: plan.axis.originDay });
  const plotB = H - padB;
  const Y = (v) => padT + (plotB - padT) * (1 - (v - yd.lo) / ((yd.hi - yd.lo) || 1));
  return { W, H, padL, padR, padT, padB, xs, Y, yd, compactY: false, ...extra };
}

/**
 * renderPanels(seriesList, opts) → HTML: small multiples (K2). One shared date
 * axis across every panel (drawn under the last), a y-axis per panel labelled
 * top and bottom, and the "Scales differ" note. Each panel keeps every kernel
 * rule (gaps, switches, rounded marks).
 * opts: as renderChart, plus panelHeight (default 96).
 */
export function renderPanels(input, opts = {}) {
  let list;
  try {
    list = _seriesList(input);
  } catch (e) {
    if (e instanceof ChartKernelError) return refusalHtml(e.code, e.message);
    throw e;
  }
  const all = planChart(list, opts);
  if (!all.hasData) return _emptyHtml(all);
  const W = Number(opts.width) || 760;
  const ph = Number(opts.panelHeight) || 96;
  const f = all.fmtOpts;
  const win = fmtWindow(isoOfDay(all.fromDay), isoOfDay(all.toDay), f);
  const summary = list.map((s) => _whoWhat(s)).join(', ') + ', ' + win + '. Scales differ: each panel has its own, labelled top and bottom.';
  // One shared left gutter so every panel's plot lines up.
  const panels = list.map((s) => {
    const plan = planChart([s], { ...opts, window: { from: isoOfDay(all.fromDay), to: isoOfDay(all.toDay) } });
    // Share the domain exactly.
    plan.fromDay = all.fromDay;
    plan.toDay = all.toDay;
    const pl = plan.series[0];
    const vals = pl.observed.map((p) => p.v);
    const yd = vals.length ? yDomain(vals, { mode: 'line', latest: vals[vals.length - 1], step: s.step, tickCount: 2 }) : null;
    return { s, plan, yd };
  });
  const labW = Math.max(...panels.filter((p) => p.yd).map((p) => Math.max(_textW(fmtCount(p.yd.lo)), _textW(fmtCount(p.yd.hi)))), 40);
  const padL = Math.ceil(labW + 16);
  const padR = 16;
  let html = '';
  panels.forEach((p, i) => {
    const isLast = i === panels.length - 1;
    const chipBand = p.plan.switches.length + p.plan.seams.length + p.plan.windowChanges.length + (p.s.jump && p.s.jump.text ? 1 : 0) > 0 ? 26 : 6;
    const padT = chipBand + 6;
    const padB = isLast ? (p.plan.posts.length ? 34 : 26) : (p.plan.posts.length ? 12 : 6);
    const H = ph + padT + padB;
    const head = `<div class="ck-panel__head"><span class="ck-panel__sw" style="background:${escapeHtml(seriesPaint(p.s).stroke)}"></span>${escapeHtml(_whoWhat(p.s))}</div>`;
    if (!p.yd || !p.plan.hasData) {
      html += `<div class="ck-panel">${head}<p class="ck-panel__empty">${escapeHtml(p.plan.summary)}</p></div>`;
      return;
    }
    const id = _nextId('ckp');
    const geo = _geo(W, H, padL, padR, padT, padB, p.plan, p.yd, { chipBand, showX: isLast, idPrefix: id, inspectable: !!opts.inspectable, compactY: true, chartName: null });
    const drawn = _plotSvg(p.plan, geo);
    const svg = `<svg class="ck-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeHtml(p.plan.summary)}" data-chart-fit data-pad-t="${padT}" data-pad-b="${H - padB}" style="font-variant-numeric:tabular-nums lining-nums">`
      + `<title>${escapeHtml(p.plan.summary)}</title><desc>${escapeHtml(p.plan.desc)}</desc>`
      + (drawn.defs ? `<defs>${drawn.defs}</defs>` : '') + drawn.body + '</svg>';
    html += `<div class="ck-panel">${head}<div class="ck-plot">${svg}</div></div>`;
  });
  const footer = all.footer.slice();
  return `<figure class="ck ck--panels" data-chart-kernel data-kind="panels"${opts.inspectable ? ' data-action="lens-open"' : ''}>`
    + `<figcaption class="ck-summary">${escapeHtml(summary)}</figcaption>`
    + html
    + (opts.legend === false ? '' : _legendHtml(all, { seriesKeys: false }))
    + (opts.footer === false ? '' : _footHtml(footer))
    + (opts.table === false ? '' : _tableHtml(all, { caption: summary }))
    + '</figure>';
}

/**
 * renderIndexed(seriesList, { baseDay, …renderChart opts }) → HTML.
 * K3: only when indexCheck passes; otherwise the series are drawn as small
 * multiples with the reason. Values are shown as an index ("Indexed: Jun 1 =
 * 100"); the hover keeps each series' real value. Excluded series are listed.
 */
export function renderIndexed(input, opts = {}) {
  let list;
  try {
    list = _seriesList(input);
  } catch (e) {
    if (e instanceof ChartKernelError) return refusalHtml(e.code, e.message);
    throw e;
  }
  const chk = indexCheck(list, { baseDay: opts.baseDay });
  if (!chk.ok) return renderPanels(list, opts);
  const f = opts.now ? { now: opts.now } : {};
  const baseIso = isoOfDay(chk.included[0].baseDay);
  const indexedList = chk.included.map((inc) => {
    const s = list.find((x) => x.id === inc.id);
    return defineSeries({
      ...s,
      __kernelSeries: false,
      metricKind: 'ratio',
      usual: null,
      jump: null,
      noun: (s.noun || '') + ' (index)',
      points: s.points.filter((p) => p.day >= inc.baseDay).map((p) => ({ ...p, t: p.iso, v: p.v === null ? null : (p.v / inc.base) * 100 })),
    });
  });
  const html = renderChart(indexedList, { ...opts, table: opts.table });
  const note = 'Indexed: ' + fmtDay(baseIso, f) + ' = 100'
    + (chk.excluded.length ? ' · left out: ' + chk.excluded.map((x) => x.id + ' (' + x.reason.replace(/-/g, ' ') + ')').join(', ') : '');
  return html.replace('<div class="ck-foot">', `<div class="ck-foot"><span>${escapeHtml(note)}</span>`);
}

// ── sparklines (K14–K16) ────────────────────────────────────────────────────

/**
 * weeklySample(points) → the last EXACT reading of each Monday-based week
 * (§4.9). Rounded, stand-in, carried and absent readings are never sampled.
 */
export function weeklySample(points) {
  const byWeek = new Map();
  for (const p of Array.isArray(points) ? points : []) {
    if (!p || p.v === null || p.exact || p.carried) continue;
    const wk = Math.floor((p.day + 3) / 7);            // day 0 (1970-01-01) was a Thursday
    const cur = byWeek.get(wk);
    if (!cur || p.day >= cur.day) byWeek.set(wk, p);
  }
  return Array.from(byWeek.values()).sort((a, b) => a.day - b.day);
}

/**
 * renderSpark(series, { window, value, width, height, sample }) → SVG string,
 * or '' when the spark must be left out:
 *   · no `window` → '' (K14: a spark covers exactly its number's window)
 *   · `value` given and the last reading in the window is not that value → ''
 *     (K15: the last point IS the printed number)
 * Scaled to its own readings with the K13 minimum span (shape only, K16).
 *
 * The spark is drawn from the SAME plan as the full chart (planSeries): one
 * path per run, so the pen lifts at every run boundary: a gap (K8), a source
 * switch (↻, K9), a window change (⟂: unwindowed readings never share a line
 * with windowed ones) and a rounded reading, which is a HOLLOW mark and never
 * joined (§4.9). Each break between two runs that do not overlap in time shows
 * as a 1px dashed tick. Readings before a source switch are muted. A fully
 * rounded series steps at its rounding level. Fewer than 3 readings draw dots
 * only. The last point is accent (a ring when it is rounded). Decorative
 * (aria-hidden): the number beside it carries the meaning, and the block head
 * names the window once.
 */
export function renderSpark(input, { window: win = null, value, width = 96, height = 24, sample = null, color = null } = {}) {
  const ts = trySeries(input);
  if (!ts.ok) return '';
  const s = ts.series;
  if (!win || win.from == null || win.to == null) return '';
  const a = dayNum(win.from);
  const b = dayNum(win.to);
  if (a === null || b === null || b <= a) return '';
  let pts = s.points.filter((p) => p.day >= a && p.day <= b && p.v !== null && !p.carried);
  if (sample === 'weekly') pts = weeklySample(pts);
  if (!pts.length) return '';
  if (value !== undefined) {
    const want = toNumber(value);
    if (want === null || pts[pts.length - 1].v !== want) return '';
  }
  // One plan, the chart's own: lanes, runs, hollow marks, switches.
  const sub = defineSeries({ ...s, __kernelSeries: false, points: pts.map((p) => ({ ...p, t: p.iso })) });
  const pl = planSeries(sub, { fromDay: a, toDay: b });
  const obs = pl.observed;
  const pad = 3;
  const vals = obs.map((p) => p.v);
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  const span = minSpan(vals[vals.length - 1], s.step);
  if (hi - lo < span) { const mid = (hi + lo) / 2; lo = mid - span / 2; hi = mid + span / 2; }
  const X = (d) => pad + ((d - a) / (b - a)) * (width - pad * 2);
  const Y = (v) => (height - pad) - ((v - lo) / ((hi - lo) || 1)) * (height - pad * 2);
  const stroke = escapeHtml(color || seriesPaint(s).stroke);
  const lastIdx = obs.length - 1;
  const hollowSet = new Set(pl.hollow);
  if (pl.stepped) hollowSet.add(lastIdx);             // §4.9: only the last point of a stepped series is hollow
  const dot = (i, r = 1.8) => {
    const p = obs[i];
    const op = pl.muted.has(_laneKey(p)) ? ' opacity="0.45"' : '';
    return hollowSet.has(i)
      ? `<circle cx="${_f(X(p.day))}" cy="${_f(Y(p.v))}" r="${_f(r + 0.4)}" fill="var(--sf-raised)" stroke="${stroke}" stroke-width="1.2"${op}/>`
      : `<circle cx="${_f(X(p.day))}" cy="${_f(Y(p.v))}" r="${_f(r)}" fill="${stroke}"${op}/>`;
  };
  let body = '';
  if (obs.length < 3) {
    body += obs.map((p, i) => (i === lastIdx ? '' : dot(i))).join('');
  } else {
    // Dashed ticks: between consecutive runs (in time) that do not overlap.
    // A hollow reading already marks its own break, so none is doubled there.
    const spans = pl.runs.map((r) => ({ from: obs[r.idx[0]].day, to: obs[r.idx[r.idx.length - 1]].day }));
    for (let k = 1; k < spans.length; k += 1) {
      const prevTo = Math.max(...spans.slice(0, k).map((x) => x.to));
      const nextFrom = spans[k].from;
      if (nextFrom <= prevTo) continue;               // lanes overlap in time: both drawn, no break
      if (pl.hollow.some((i) => obs[i].day > prevTo && obs[i].day < nextFrom)) continue;
      const x = (X(prevTo) + X(nextFrom)) / 2;
      body += `<line class="ck-spark__break" x1="${_f(x)}" y1="${_f(pad)}" x2="${_f(x)}" y2="${_f(height - pad)}" stroke="var(--text-3)" stroke-width="1" stroke-dasharray="2 2" vector-effect="non-scaling-stroke"/>`;
    }
    for (const r of pl.runs) {
      if (r.idx.length < 2) { if (r.idx[0] !== lastIdx) body += dot(r.idx[0]); continue; }
      const d = _pathOf(r.idx.map((i) => ({ x: X(obs[i].day), y: Y(obs[i].v) })), pl.stepped || pl.held);
      body += `<path d="${d}" fill="none" stroke="${stroke}" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" vector-effect="non-scaling-stroke"${r.muted ? ' opacity="0.45"' : ''}/>`;
    }
    for (const i of pl.hollow) if (i !== lastIdx) body += dot(i);
  }
  const last = obs[lastIdx];
  body += hollowSet.has(lastIdx)
    ? `<circle cx="${_f(X(last.day))}" cy="${_f(Y(last.v))}" r="2.6" fill="var(--sf-raised)" stroke="var(--accent)" stroke-width="1.5"/>`
    : `<circle cx="${_f(X(last.day))}" cy="${_f(Y(last.v))}" r="2.4" fill="var(--accent)"/>`;
  return `<svg class="ck-spark" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true" data-spark-window="${escapeHtml(isoOfDay(a) + '/' + isoOfDay(b))}">${body}</svg>`;
}

// ── interval bars (K11, K19) ────────────────────────────────────────────────

/**
 * intervalsFrom(series) → per-interval changes of a CUMULATIVE series, read
 * between consecutive CAPTURES of the same lane and never across a switch or
 * a seam: [{ from, to, days, v, source, gap, revision }]. A negative interval
 * is a revision, kept and flagged, never hidden. A carried value is not a
 * capture and never bounds an interval.
 *
 * K18 (2026-09-25 w0bi): per-period change comes only from a running total.
 * A running total is a `cumulative` series, or a `level` count (followers:
 * its interval change is the net follows). A rolling gauge (monthly
 * listeners), a rate or an already-per-interval `delta` series is REFUSED
 * with ChartKernelError('not-cumulative'): the difference of two rolling
 * windows is not an amount that happened between the readings, and adding
 * such differences up would print a false "+N in total".
 */
export function intervalsFrom(input, opts = {}) {
  const pl = planSeries(input, opts);
  const kind = pl.series.metricKind;
  if (kind !== 'cumulative' && kind !== 'level') {
    throw new ChartKernelError('not-cumulative', `Series "${pl.series.id}" is ${kind}; per-interval change is read only from a cumulative or level series (K18).`);
  }
  const out = [];
  const prev = new Map();
  pl.observed.forEach((p) => {
    if (p.carried) return;
    const lane = _laneKey(p);
    const q = prev.get(lane);
    prev.set(lane, p);
    if (!q) return;
    const seam = pl.seams.find((s) => s.lane === lane && s.atDay > q.day && s.atDay <= p.day);
    if (seam) return;
    const days = p.day - q.day;
    if (days <= 0) return;
    out.push({ from: q.iso, to: p.iso, fromDay: q.day, toDay: p.day, days, v: p.v - q.v, source: p.source, gap: days > pl.joinDays, revision: p.v - q.v < 0 });
  });
  return out;
}

/**
 * mergeShortIntervals(intervals) → display intervals: any interval shorter
 * than 4 days is merged into the next one (§4.9); the raw rows stay in the
 * table. Merging adds amounts over adjacent spans of ONE source, so the sum
 * is a real measured change. A short interval whose next one is not adjacent
 * (another source, or a hole left by a method seam or a gap) cannot merge:
 * it is kept as its own bar. No measured amount is ever dropped.
 */
export function mergeShortIntervals(intervals) {
  const out = [];
  let carry = null;
  const list = Array.isArray(intervals) ? intervals : [];
  list.forEach((iv, i) => {
    let cur;
    if (carry && carry.source === iv.source && carry.toDay === iv.fromDay) {
      cur = { ...iv, from: carry.from, fromDay: carry.fromDay, days: iv.toDay - carry.fromDay, v: carry.v + iv.v, merged: (carry.merged || 1) + 1, gap: !!(carry.gap || iv.gap), revision: carry.v + iv.v < 0 };
    } else {
      if (carry) out.push(carry);                      // cannot merge: its own bar, never dropped
      cur = { ...iv };
    }
    carry = null;
    if (cur.days < SHORT_INTERVAL_DAYS && i < list.length - 1) { carry = cur; return; }
    out.push(cur);
  });
  if (carry) out.push(carry);
  return out;
}

/**
 * renderIntervalBars(spec, opts) → HTML.
 * spec: { id, label, noun, platform, metricKind: 'delta' (required, K0),
 *         intervals: [{ from, to, v, source }] } — or a cumulative series via
 *         intervalsFrom().
 * Bars start at zero (K11). Each bar spans the time between its readings
 * (K19). When the intervals are uneven the height is the weekly rate, with a
 * note; an interval longer than the join distance is drawn hollow and marked
 * "(gap)".
 */
export function renderIntervalBars(spec, opts = {}) {
  if (!spec || typeof spec !== 'object') return refusalHtml('not-a-series');
  if (spec.metricKind == null || spec.metricKind === '') return refusalHtml('missing-metric-kind', 'Interval bars need metricKind: "delta" (K0).');
  if (spec.metricKind !== 'delta') return refusalHtml('unknown-metric-kind', 'Interval bars draw per-interval amounts (metricKind "delta").');
  const f = opts.now ? { now: opts.now } : {};
  const raw = (Array.isArray(spec.intervals) ? spec.intervals : []).map((iv) => {
    const a = dayNum(iv.from);
    const b = dayNum(iv.to);
    const v = toNumber(iv.v);
    if (a === null || b === null || b <= a || v === null) return null;
    return { from: isoOfDay(a), to: isoOfDay(b), fromDay: a, toDay: b, days: b - a, v, source: iv.source || 'default', gap: !!iv.gap || (b - a) > MAX_JOIN_DAYS, revision: v < 0 };
  }).filter(Boolean).sort((x, y) => x.fromDay - y.fromDay);
  if (!raw.length) {
    return `<figure class="ck ck--empty" data-kernel-empty><figcaption class="ck-summary">No intervals to show.</figcaption></figure>`;
  }
  const bars = mergeShortIntervals(raw);
  const uneven = bars.some((b) => Math.abs(b.days - 7) > 1);
  const hOf = (b) => (uneven ? (b.v / b.days) * 7 : b.v);
  const W = Number(opts.width) || 760;
  const plotH = Number(opts.height) || 180;
  const yd = yDomain(bars.map(hOf), { mode: 'bar' });
  const labW = Math.max(...yd.ticks.map((t) => _textW(fmtCount(t))));
  const padL = Math.ceil(labW + 16);
  const padR = 16;
  const padT = 10;
  const padB = 28;
  const H = plotH + padT + padB;
  const fromDay = bars[0].fromDay;
  const toDay = bars[bars.length - 1].toDay;
  const xs = xScale({ fromDay, toDay, x0: padL, x1: W - padR });
  const plotB = H - padB;
  const Y = (v) => padT + (plotB - padT) * (1 - (v - yd.lo) / ((yd.hi - yd.lo) || 1));
  const paint = seriesPaint(spec).stroke;
  const noun = spec.noun || 'change';
  let body = '';
  for (const t of yd.ticks) {
    const y = Y(t);
    body += `<line x1="${_f(padL)}" y1="${_f(y)}" x2="${_f(W - padR)}" y2="${_f(y)}" stroke="${t === 0 ? INK.base : INK.grid}" stroke-width="1" vector-effect="non-scaling-stroke"${t === 0 ? '' : ' opacity="0.7"'}/>`;
    body += `<text x="${_f(padL - 8)}" y="${_f(y + 4)}" text-anchor="end" font-size="${FONT}" fill="${INK.axis}">${escapeHtml(fmtCount(t))}</text>`;
  }
  // Spans with no measured interval (a seam or a switch between two readings):
  // a hatched band labelled "Not measured", never an empty stretch that reads
  // as zero (K10: no change is computed across them).
  const holes = [];
  for (let i = 1; i < bars.length; i += 1) {
    if (bars[i].fromDay > bars[i - 1].toDay) holes.push({ from: bars[i - 1].to, to: bars[i].from, fromDay: bars[i - 1].toDay, toDay: bars[i].fromDay });
  }
  const hatchId = _nextId('ckb-hatch');
  if (holes.length) body = `<defs>${_hatchDefs(hatchId)}</defs>` + body;
  for (const h of holes) {
    const hx0 = xs.x(h.fromDay);
    const hx1 = xs.x(h.toDay);
    body += `<rect class="ck-hole" x="${_f(hx0)}" y="${_f(padT)}" width="${_f(Math.max(1, hx1 - hx0))}" height="${_f(plotB - padT)}" fill="url(#${escapeHtml(hatchId)})" stroke="color-mix(in oklch, var(--text-3) 70%, transparent)" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
    if (hx1 - hx0 > _textW('Not measured') + 12) {
      body += `<text x="${_f((hx0 + hx1) / 2)}" y="${_f(padT + 16)}" text-anchor="middle" font-size="${FONT}" font-weight="600" fill="var(--text-2)">Not measured</text>`;
    }
  }
  const y0 = Y(0);
  let hits = '';
  bars.forEach((b, i) => {
    const x0 = xs.x(b.fromDay) + 1;
    const x1 = xs.x(b.toDay) - 1;
    const h = hOf(b);
    const yv = Y(h);
    const top = Math.min(yv, y0);
    const hh = Math.max(1, Math.abs(y0 - yv));
    const isLast = i === bars.length - 1;
    const fill = b.gap ? 'none' : escapeHtml(paint);
    const op = b.gap ? '' : (isLast ? '' : ' fill-opacity="0.72"');
    body += `<rect x="${_f(x0)}" y="${_f(top)}" width="${_f(Math.max(1, x1 - x0))}" height="${_f(hh)}" rx="2" fill="${fill}"${op}`
      + (b.gap ? ` stroke="${escapeHtml(paint)}" stroke-width="1.25" stroke-dasharray="3 2" vector-effect="non-scaling-stroke"` : '') + '/>';
    const valueText = fmtSigned(b.v) + ' ' + noun;
    const detail = valueText + ' over ' + _days(b.days) + (uneven ? ' (' + fmtSigned(Math.round(h)) + ' a week)' : '') + (b.gap ? ' (gap)' : '') + (b.revision ? ' · revised down' : '');
    const rec = { iso: b.to, dateText: fmtWindow(b.from, b.to, f), valueText: detail, noun, exactText: b.merged ? 'Merged ' + b.merged + ' short intervals' : null, sourceText: null, changeText: null, vsUsual: null, carried: false };
    hits += `<rect class="chart-hit" x="${_f(x0)}" y="${_f(padT)}" width="${_f(Math.max(1, x1 - x0))}" height="${_f(plotB - padT)}" fill="transparent"`
      + ` data-cv="${escapeHtml(detail)}" data-cl="${escapeHtml(rec.dateText)}" data-cs="${escapeHtml(_whoWhat(spec))}" data-cc="${escapeHtml(paint)}" data-iso="${escapeHtml(b.to)}"`
      + pointRecordAttr(rec) + '></rect>';
  });
  // x axis
  const maxT = Math.max(2, Math.floor((W - padL - padR) / 92));
  let lastEnd = -Infinity;
  for (const t of dateTicks(fromDay, toDay, maxT, f)) {
    const x = xs.x(t.day);
    const w = _textW(t.label);
    const left = x - w / 2;
    if (left < lastEnd + 8 || left < padL - 8 || x + w / 2 > W - padR + 8) continue;
    lastEnd = left + w;
    body += `<text x="${_f(x)}" y="${_f(plotB + 18)}" text-anchor="middle" font-size="${FONT}" fill="${INK.axis}">${escapeHtml(t.label)}</text>`;
  }
  const win = fmtWindow(bars[0].from, bars[bars.length - 1].to, f);
  // The unmeasured spans are named, and no "in total" is printed across them.
  const total = bars.reduce((n, b) => n + b.v, 0);
  const latest = 'latest ' + fmtSigned(bars[bars.length - 1].v) + ' over ' + _days(bars[bars.length - 1].days);
  const summary = _whoWhat(spec) + ' between readings, ' + win + ': '
    + (holes.length
      ? latest + '. Not measured: ' + holes.map((h) => fmtWindow(h.from, h.to, f)).join(', ') + '.'
      : fmtSigned(total) + ' in total, ' + latest + '.');
  const desc = [
    ...bars.filter((b) => b.gap).map((b) => 'Long interval ' + fmtWindow(b.from, b.to, f) + ' (' + _days(b.days) + '): a rate over the whole span, not weekly detail.'),
    ...holes.map((h) => 'No measured change ' + fmtWindow(h.from, h.to, f) + ': the collection method or source changed between those readings.'),
  ].join(' ') || 'No long intervals.';
  const svg = `<svg class="ck-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeHtml(summary)}" data-chart-fit style="font-variant-numeric:tabular-nums lining-nums">`
    + `<title>${escapeHtml(summary)}</title><desc>${escapeHtml(desc)}</desc>${body}${hits}</svg>`;
  const foot = [DAY_BASIS_NOTE, 'Bars start at zero'];
  if (uneven) foot.push('Height is the weekly rate; each bar spans the time between two readings');
  if (bars.some((b) => b.merged)) foot.push('Intervals under ' + SHORT_INTERVAL_DAYS + ' days are merged into the next bar');
  const keys = [`<span class="ck-key"><svg class="ck-key__sw" width="22" height="12" viewBox="0 0 22 12" aria-hidden="true"><rect x="3" y="2" width="16" height="9" rx="2" fill="${escapeHtml(paint)}" fill-opacity="0.72"/></svg>${escapeHtml('Change between readings' + (uneven ? ', per week' : ''))}</span>`];
  if (holes.length) keys.push(`<span class="ck-key">${_keySwatch('gap')}${escapeHtml('Not measured: the collection method or source changed')}</span>`);
  if (bars.some((b) => b.gap)) keys.push(`<span class="ck-key"><svg class="ck-key__sw" width="22" height="12" viewBox="0 0 22 12" aria-hidden="true"><rect x="3" y="2" width="16" height="9" rx="2" fill="none" stroke="${escapeHtml(paint)}" stroke-dasharray="3 2"/></svg>${escapeHtml('Readings more than ' + MAX_JOIN_DAYS + ' days apart')}</span>`);
  let rows = '';
  for (const b of raw) {
    rows += `<tr><td>${escapeHtml(fmtWindow(b.from, b.to, f))}</td><td class="ck-num">${escapeHtml(fmtSigned(b.v))}</td><td>${escapeHtml(_days(b.days) + (b.gap ? ' (gap)' : ''))}</td><td class="ck-num">${escapeHtml(fmtSigned(Math.round((b.v / b.days) * 7)))}</td></tr>`;
  }
  const table = `<details class="ck-table"><summary>View as table</summary><div class="ck-table__scroll"><table><caption>${escapeHtml(summary)}</caption>`
    + `<thead><tr><th scope="col">Between readings</th><th scope="col" class="ck-num">${escapeHtml(_sentence(noun))}</th><th scope="col">Span</th><th scope="col" class="ck-num">Per week</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
  return `<figure class="ck ck--bars" data-chart-kernel data-kind="interval-bars">`
    + `<figcaption class="ck-summary">${escapeHtml(summary)}</figcaption><div class="ck-plot">${svg}</div>`
    + `<div class="ck-legend"><span class="ck-legend__group">${keys.join('')}</span></div>`
    + _footHtml(foot) + (opts.table === false ? '' : table) + '</figure>';
}

// ── weekly change (the default encoding for audience counts) ───────────────
//
// 2026-09-27 optimize-16 w2c (owner ruling: "weekly-change bars by default").
// A follower count is drawn as the gain of each named week on a zero line,
// with the usual week as a faint band, this week's bar highlighted and the
// running total (the line) one click away (components/weekly-bars.js keeps
// the per-family choice).
//
// Rule W, and nothing looser (DESIGN-1.6 §4.3, §4.4):
//   · a bar is ONLY the difference between two readings of the same source:
//     no bar spans a source switch, a method seam or a window change;
//   · this week's bar IS the weekly comparison (adapters/_shared/usual.js
//     weeklyComparison, the same Rule W the deltas print), and the earlier
//     bars are the chained weekly hops the usual is computed from
//     (weeklyHops), so the band and the bars are one set of numbers;
//   · a week whose readings are not 6–8 days apart is drawn per week
//     (change × 7 / days) and labelled "over N days";
//   · readings more than 10 days apart are a hatched gap, never a 0 bar and
//     never a bar at all (the change is in the table);
//   · a change between rounded readings carries ≈, and a change smaller than
//     one rounding step is "No measurable change" (a hollow tick, not a 0);
//   · rolling gauges (monthly listeners) and rates are refused: the
//     difference of two rolling windows is not an amount that happened.

const WEEK_PLAIN_MIN = 6;
const WEEK_PLAIN_MAX = 8;
/** Readings further apart than this are a hatched gap in the bars. */
export const WEEKLY_GAP_DAYS = 10;
/** The loss colour: a loss is not a warning (never --warn amber). */
export const WEEKLY_LOSS = 'var(--bad)';
/**
 * Platforms whose own hue sits next to the loss hue (YouTube 22°, YouTube
 * Music 6°, --bad 25°): their gains are drawn in neutral ink so a gain can
 * never be read as a loss by colour. Position (above/below zero) still says it.
 */
export const WEEKLY_NEUTRAL_GAIN = Object.freeze(['youtube', 'youtubemusic']);

/** weeklyGainPaint(platform) → the gain colour of a platform's weekly bars. */
export function weeklyGainPaint(platform) {
  const base = String(platform || '').toLowerCase().replace(/_\d+$/, '');
  return WEEKLY_NEUTRAL_GAIN.includes(base) ? 'var(--text-2)' : seriesPaint({ platform }).stroke;
}

function _wkPoints(input) {
  const s = input && !Array.isArray(input) && typeof input === 'object' ? input : null;
  const raw = s ? (Array.isArray(s.points) ? s.points : []) : (Array.isArray(input) ? input : []);
  const out = [];
  for (const p of raw) {
    if (!p || typeof p !== 'object' || p.carried) continue;
    const d = dayNum(p.t != null ? p.t : (p.date != null ? p.date : p.iso));
    const v = toNumber(p.v !== undefined ? p.v : p.value);
    if (d === null || v === null) continue;                 // absent: never a 0
    const step = toNumber(p.step);
    out.push({
      date: isoOfDay(d),
      value: v,
      source: p.source == null || p.source === '' ? null : String(p.source),
      method: p.method == null || p.method === '' ? null : String(p.method),
      step: step !== null && step > 0 ? step : null,
      approx: p.exact === 'rounded' || (step !== null && step > 0),
      noun: p.noun ? String(p.noun) : null,
    });
  }
  return out;
}

function _wkUsualIn(u) {
  // Either a usualFor() result or a passport `compare.usual` ({ median, lo, hi, k }).
  if (!u || typeof u !== 'object') return null;
  const med = toNumber(u.median);
  const k = toNumber(u.k);
  const ok = u.ok === true || (u.ok === undefined && med !== null && k !== null && k >= 4);
  return {
    ...u,
    ok,
    kind: u.kind || 'audience',
    k: k || 0,
    need: u.need || 4,
    median: med,
    lo: toNumber(u.lo),
    hi: toNumber(u.hi),
  };
}

/**
 * weeklyChange(seriesOrPoints, opts) → the weekly-change model.
 *   seriesOrPoints: a kernel series input ({ metricKind, points:[{ t, v,
 *     source, step, exact, method }] , … }) or bare points
 *     ([{ date, value, source, step }]).
 *   opts: {
 *     metricKind   'level' | 'cumulative' (default: the series' own);
 *     rounding     usual.js rounding for points without a step ('sig3',
 *                  'k_display', a number);
 *     window       { from, to }: the bars drawn (the usual still looks back
 *                  its own 120 days over every point given);
 *     weeks        when no window: this many weeks back (default 12);
 *     endDate      the anchor (default: the newest reading);
 *     baseDate     a shared base day for THIS week (Roster, §4.3 cross-artist);
 *     usual        a usual to use instead of computing one (a usualFor()
 *                  result or a passport compare.usual);
 *     platform, noun, label, now
 *   }
 * → { ok, reason, kind, bars:[bar], current: bar|null, comparison, usual,
 *     switches:[{ date, prevDate, reason }], fromDay, toDay, anchor, rounded,
 *     series: { label, noun, platform } }
 *   bar: { from, to, fromDay, toDay, days, change, perWeek, height, lo, hi,
 *          state: 'week'|'normalised'|'gap'|'partial', approx, unmeasurable, revision,
 *          muted, current, label, noun }
 *   reason (ok false): 'not-cumulative' | 'no_readings'
 * Pure; never throws on data.
 */
export function weeklyChange(input, opts = {}) {
  const s = input && !Array.isArray(input) && typeof input === 'object' ? input : {};
  const kindIn = String(opts.metricKind || s.metricKind || 'level');
  const meta = {
    label: opts.label != null ? String(opts.label) : (s.label ? String(s.label) : ''),
    noun: opts.noun != null ? String(opts.noun) : (s.noun ? String(s.noun) : 'followers'),
    platform: opts.platform != null ? String(opts.platform) : (s.platform ? String(s.platform) : null),
  };
  const out = {
    ok: false, reason: null, kind: kindIn, bars: [], current: null, comparison: null, usual: null,
    switches: [], fromDay: null, toDay: null, anchor: null, rounded: false, series: meta,
    fmtOpts: null,
  };
  if (kindIn !== 'level' && kindIn !== 'cumulative') { out.reason = 'not-cumulative'; return out; }
  const uKind = kindIn === 'cumulative' ? 'cumulative' : 'audience';
  const pts = _wkPoints(input);
  const uo = { kind: uKind, rounding: opts.rounding == null ? null : opts.rounding, endDate: opts.endDate || null };
  if (opts.baseDate) uo.baseDate = opts.baseDate;
  const { list } = prepareReadings(pts, uo);
  if (!list.length) { out.reason = 'no_readings'; return out; }
  const approxDates = new Set(pts.filter((p) => p.approx).map((p) => p.date));
  const nounOf = new Map(pts.filter((p) => p.noun).map((p) => [p.date, p.noun]));
  const last = list[list.length - 1];
  out.anchor = last.date;
  out.fmtOpts = opts.now ? { now: opts.now } : { currentYear: Number(last.date.slice(0, 4)) };
  const win = opts.window && opts.window.from ? opts.window : null;
  const fromDay = win ? dayNum(win.from) : last.day - 7 * (Number(opts.weeks) > 0 ? Number(opts.weeks) : 12);
  const idxOf = (date) => { for (let i = list.length - 1; i >= 0; i -= 1) if (list[i].date === date) return i; return -1; };
  const cmp = weeklyComparison(pts, uo);
  out.comparison = cmp;
  const barOf = (h, extra = {}) => {
    const plain = h.days >= WEEK_PLAIN_MIN && h.days <= WEEK_PLAIN_MAX;
    // r18 "so far": a CURRENT span shorter than a plain week (a shared base
    // day a few days back, Roster §4.3) is a week still filling. It is drawn
    // at its real change — never stretched to a weekly rate it has not had
    // time to earn — lighter and hatched, tagged "so far".
    const partial = !!extra.current && h.days > 0 && h.days < WEEK_PLAIN_MIN;
    const state = h.days > WEEKLY_GAP_DAYS ? 'gap' : (plain ? 'week' : (partial ? 'partial' : 'normalised'));
    const perWeek = h.days > 0 ? (h.change * 7) / h.days : null;
    return {
      from: h.from,
      to: h.to,
      fromDay: dayNum(h.from),
      toDay: dayNum(h.to),
      days: h.days,
      change: h.change,
      perWeek,
      height: state === 'week' || state === 'partial' ? h.change : perWeek,
      lo: h.lo,
      hi: h.hi,
      state,
      approx: !!h.rounded || approxDates.has(h.from) || approxDates.has(h.to),
      unmeasurable: !!h.unmeasurable,
      revision: uKind === 'cumulative' && h.change < 0,
      muted: false,
      current: false,
      noun: nounOf.get(h.to) || null,
      ...extra,
    };
  };
  const bars = [];
  let startIdx;
  if (cmp.ok) {
    const bi = idxOf(cmp.base.date);
    const ni = idxOf(cmp.new.date);
    const h = hopBetween(list[bi], list[ni], uKind);
    h.unmeasurable = !!cmp.withinRounding;
    bars.push(barOf(h, { current: true }));
    startIdx = bi;
  } else {
    startIdx = cmp.switch ? idxOf(cmp.switch.date) : list.length - 1;
  }
  let muted = false;
  for (let guard = 0; startIdx >= 0 && guard < 4; guard += 1) {
    if (list[startIdx].day < fromDay) break;
    const lookbackDays = Math.max(0, list[startIdx].day - fromDay);
    const { hops, excluded } = weeklyHops(list, startIdx, { kind: uKind, maxHops: 400, lookbackDays });
    const all = hops.map((h) => h);
    for (const x of excluded) {
      const a = idxOf(x.from);
      const b = idxOf(x.to);
      if (a >= 0 && b >= 0) all.push(hopBetween(list[a], list[b], uKind));
    }
    all.sort((a, b) => (a.to < b.to ? 1 : a.to > b.to ? -1 : 0));
    for (const h of all) bars.push(barOf(h, { muted }));
    // The oldest reading this measure's chain reached.
    const oldest = all.length ? all[all.length - 1].from : list[startIdx].date;
    const r0 = idxOf(oldest);
    let prev = -1;
    for (let i = r0 - 1; i >= 0; i -= 1) {
      if (list[i].day < fromDay) break;
      if (seamBetween(list[i], list[r0])) { prev = i; break; }
    }
    if (prev < 0) break;
    out.switches.push({ date: list[r0].date, prevDate: list[prev].date, reason: seamBetween(list[prev], list[r0]) });
    startIdx = prev;
    muted = true;
  }
  if (!cmp.ok && cmp.switch && !out.switches.some((w) => w.date === cmp.switch.date) && cmp.base) {
    out.switches.unshift({ date: cmp.switch.date, prevDate: cmp.base.date, reason: cmp.switch.reason });
  }
  bars.sort((a, b) => a.toDay - b.toDay);
  out.bars = bars;
  out.current = bars.find((b) => b.current) || null;
  out.rounded = bars.some((b) => b.approx);
  // §4.9: the x-domain is cropped to the first reading drawn (no lead-in).
  out.fromDay = bars.length ? Math.min(...bars.map((b) => b.fromDay)) : last.day - 7;
  out.toDay = last.day;
  out.usual = opts.usual ? _wkUsualIn(opts.usual) : _wkUsualIn(usualFor(pts, uo));
  out.ok = bars.length > 0 || !!cmp.new;
  if (!out.ok) out.reason = 'no_readings';
  return out;
}

/** r18 QA: "this week" only for a 7-day span; a plain week of 6 or 8 days
 *  names its days ("in the last 8 days"), so the label and any headline
 *  quoting "the 8 days to Sep 20" agree. */
function _wkWeekCap(c) {
  const d = Number(c && c.days);
  return !Number.isFinite(d) || d === 7 ? 'this week' : 'in the last ' + _days(d);
}

function _wkSigned(n, approx) {
  const v = toNumber(n);
  if (v === null) return '—';
  return (approx ? APPROX + THIN : '') + fmtSigned(Math.round(v));
}

/** barText(bar) → "+8,851" · "≈ +460" · "No measurable change" · "+314 over 25 days (about +88 a week)". */
export function weeklyBarText(b) {
  if (!b) return '';
  if (b.unmeasurable) return 'No measurable change';
  const head = _wkSigned(b.change, b.approx);
  if (b.state === 'week') return head;
  return head + ' over ' + _days(b.days) + ' (about ' + _wkSigned(b.perWeek, b.approx) + ' a week)';
}

function _lowerFirst(t) {
  const s = String(t || '');
  return s ? s.charAt(0).toLowerCase() + s.slice(1) : s;
}

/**
 * weeklyUsualWords(model, { platform, range }) → "a usual week is about +18"
 * (usual.js usualSentence, first letter lower-cased for a mid-sentence use),
 * or null when there is no usual to name.
 */
export function weeklyUsualWords(model, { platform = null, range = false, roundingInferred = false } = {}) {
  if (!model || !model.usual) return null;
  const u = model.usual;
  if (u.ok && u.median === null) return null;
  const words = usualSentence(u, { platform: platform || (model.series && model.series.platform), range, roundingInferred });
  return words ? _lowerFirst(words) : null;
}

/**
 * weeklyHeroText(model, opts) → the one line a hero prints:
 *   "+8,851 this week · a usual week is about +18"
 *   "≈ +460 this week · a usual week is smaller than YouTube’s rounding (nearest 10)"
 *   "+362 over 9 days (about +282 a week) · a usual week is about +40"
 *   "Not comparable: measure changed Sep 21" (no bar this week)
 * The usual clause is left off when there is none (opts.usual: false drops it).
 */
export function weeklyHeroText(model, opts = {}) {
  if (!model || !model.ok) return '';
  const c = model.current;
  let head;
  if (!c) {
    head = changeText(model.comparison, { noun: model.series && model.series.noun }) || 'Not enough history yet';
    return head;
  }
  if (c.unmeasurable) head = 'No measurable change this week';
  else if (c.state === 'week') head = _wkSigned(c.change, c.approx) + ' ' + _wkWeekCap(c);
  else head = weeklyBarText(c);
  if (opts.usual === false) return head;
  const u = weeklyUsualWords(model, opts);
  return u ? head + ' · ' + u : head;
}

function _wkWeekName(b, f) {
  return b.state === 'week' ? 'week to ' + fmtDay(b.to, f) : fmtWindow(b.from, b.to, f);
}

/** weeklySummary(model) → the one-line summary (and aria-label) of the bars. */
export function weeklySummary(model, opts = {}) {
  if (!model || !model.ok) return 'No weekly change to show yet.';
  const f = model.fmtOpts || {};
  const who = _whoWhat({ label: model.series.label, platform: model.series.platform, noun: model.series.noun, metricKind: model.kind });
  const win = model.fromDay !== null ? fmtWindow(isoOfDay(model.fromDay), isoOfDay(model.toDay), f) : '';
  let out = who + ', change each week' + (win ? ', ' + win : '') + ': ';
  const c = model.current;
  out += c ? weeklyBarText(c) + ' in the ' + _wkWeekName(c, f) : weeklyHeroText(model, { usual: false });
  const u = weeklyUsualWords(model, { ...opts, range: true });
  if (u) out += '; ' + u;
  const gaps = model.bars.filter((b) => b.state === 'gap');
  if (gaps.length) out += '. No weekly bar where readings are more than ' + WEEKLY_GAP_DAYS + ' days apart: ' + gaps.map((g) => fmtWindow(g.from, g.to, f)).join(', ');
  if (model.switches.length) out += '. Measure changed ' + model.switches.map((w) => fmtDay(w.date, f)).join(', ') + '; no change is shown across it';
  return out + '.';
}

function _wkDomain(model, { band = true } = {}) {
  const vals = [0];
  for (const b of model.bars) if (b.state !== 'gap' && b.height !== null) vals.push(b.height);
  const u = model.usual;
  if (band && u && u.ok) {
    for (const v of [u.lo, u.hi, u.median]) if (v !== null && v !== undefined) vals.push(v);
  }
  return vals;
}

// The bar domain (K11: zero always inside), trimmed to the data: a round
// tick step, but no empty third of the plot below zero for a −43 week beside
// a +8,851 one. Ticks outside the trimmed domain are dropped; 0 stays.
function _wkTightDomain(vals) {
  const lo0 = Math.min(0, ...vals);
  const hi0 = Math.max(0, ...vals);
  const pad = (hi0 - lo0) * 0.06 || 1;
  let out = null;
  // The coarsest round step that still leaves a labelled tick besides 0.
  for (const tickCount of [3, 5, 8]) {
    const yd = yDomain(vals, { mode: 'bar', tickCount });
    const lo = lo0 < 0 ? Math.max(yd.lo, lo0 - pad) : 0;
    const hi = hi0 > 0 ? Math.min(yd.hi, hi0 + pad) : 0;
    const ticks = yd.ticks.filter((t) => t >= lo - 1e-9 && t <= hi + 1e-9);
    if (!ticks.includes(0)) ticks.push(0);
    out = { ...yd, lo, hi: hi === lo ? lo + 1 : hi, ticks: ticks.sort((a, b) => a - b) };
    if (ticks.length >= 2) break;
  }
  return out;
}

/** A bar more than this many times the next-largest bar's magnitude gets its
 *  own capped, broken drawing (see the kernel header, "Adaptive scale"). */
export const OUTLIER_CAP_RATIO = 5;

/**
 * _wkOutlierCap(heights) → a readable axis cap, or null when no bar dwarfs
 * the rest (the largest magnitude is at most OUTLIER_CAP_RATIO× the second-
 * largest). The cap is a nice tick just above the second-largest bar's own
 * magnitude, so the "usual" weeks stay legible at full height.
 */
function _wkOutlierCap(heights) {
  const mags = (heights || []).map((v) => Math.abs(v)).filter((v) => v > 0).sort((a, b) => b - a);
  if (mags.length < 2 || mags[0] <= mags[1] * OUTLIER_CAP_RATIO) return null;
  return niceStep(mags[1] * 1.6, KERNEL_STEP_LADDER);
}

/** _wkBreakMarks(rect, up, opts) → two small diagonal cut lines where a bar
 *  is clipped at the outlier cap (a standard broken-axis mark). `up` is
 *  whether the bar rises from zero (cut near its top) or falls (near its
 *  bottom edge, i.e. furthest from zero). */
function _wkBreakMarks(r, up, { strokeWidth = 2 } = {}) {
  const cutY = up ? r.top + 5 : r.top + r.h - 5;
  const cx = r.x + r.w / 2;
  const dx = Math.max(2, Math.min(5, r.w / 2.2));
  return `<g class="ck-wk__break" aria-hidden="true">`
    + `<line x1="${_f(cx - dx)}" y1="${_f(cutY - 3)}" x2="${_f(cx - dx / 3)}" y2="${_f(cutY + 3)}" stroke="var(--sf-base)" stroke-width="${strokeWidth}" vector-effect="non-scaling-stroke"/>`
    + `<line x1="${_f(cx + dx / 3)}" y1="${_f(cutY - 3)}" x2="${_f(cx + dx)}" y2="${_f(cutY + 3)}" stroke="var(--sf-base)" stroke-width="${strokeWidth}" vector-effect="non-scaling-stroke"/>`
    + `</g>`;
}

function _wkBarRect(b, X, Y, y0, { gapPx = 1, minW = 1 } = {}) {
  const x0 = X(b.fromDay) + gapPx;
  const x1 = X(b.toDay) - gapPx;
  const yv = Y(b.height);
  return { x: x0, w: Math.max(minW, x1 - x0), top: Math.min(yv, y0), h: Math.max(1, Math.abs(y0 - yv)) };
}

/**
 * renderWeeklyBars(model, opts) → HTML: the full weekly-change chart.
 *   opts: { width=760, height=180, table=true, footer=true, summary=true,
 *           annotate=true (false: no "N this week"/usual labels; the current
 *           broken bar then keeps its own bar-top value label),
 *           toolbar: '' (HTML placed at the right of the summary, e.g. the
 *           weeklyToggle from components/weekly-bars.js),
 *           markers: [] (the same event markers renderChart takes, e.g.
 *           chart-marker-sources.js peekCalendarMarkers; only those inside
 *           [model.fromDay, model.toDay] are drawn, a "No capture" week
 *           included, after the bars and after their hit targets, so a
 *           diamond can be hovered and shows its own card) }
 * Bars start at zero (K11). Labels sit outside the plot: the y-axis on the
 * left, this week's value and the usual in the right gutter, dates below.
 * role="img" with the summary as its label, and a "View as table".
 */
export function renderWeeklyBars(model, opts = {}) {
  if (!model || model.reason === 'not-cumulative') return refusalHtml('not-cumulative');
  const summary = weeklySummary(model, opts);
  const toolbar = opts.toolbar || '';
  if (!model.ok || !model.bars.length) {
    return `<figure class="ck ck--empty ck--weekly" data-kernel-empty data-kind="weekly-bars"><figcaption class="ck-summary">${escapeHtml(model && model.ok ? weeklyHeroText(model) || summary : summary)}</figcaption>${toolbar}</figure>`;
  }
  const f = model.fmtOpts || {};
  const paint = weeklyGainPaint(model.series.platform);
  const u = model.usual && model.usual.ok ? model.usual : null;
  // Adaptive scale (kernel header, 2026-09-27 optimize-16 figure-first): cap
  // the axis when one bar dwarfs the rest, so the usual weeks aren't drawn
  // as flat lines under an outlier.
  const barHeights = model.bars.filter((b) => b.state !== 'gap' && b.height !== null).map((b) => b.height);
  const cap = _wkOutlierCap(barHeights);
  const rawDomain = _wkDomain(model);
  const yd = _wkTightDomain(cap === null ? rawDomain : rawDomain.map((v) => (Math.abs(v) > cap ? Math.sign(v) * cap : v)));
  const W = Number(opts.width) || 760;
  const plotH = Number(opts.height) || 180;
  const c = model.current;
  // The "N this week" annotation (right gutter, or one line above a compact
  // plot) already prints the current week's value, so the current bar's own
  // bar-top label is left off while the annotation is drawn; opts.annotate
  // === false (no annotation) keeps the bar-top label.
  const annotate = opts.annotate !== false;
  const curLabel = c ? (c.unmeasurable ? (c.approx ? APPROX + THIN : '') + '0' : _wkSigned(c.state === 'week' || c.state === 'partial' ? c.change : c.perWeek, c.approx)) : '';
  const curCap = c ? (c.state === 'week' ? _wkWeekCap(c) : (c.state === 'partial' ? SOFAR_WORD + ', ' + _days(c.days) : 'a week, over ' + _days(c.days))) : '';
  const usualLabel = u && u.median !== null ? _wkSigned(u.median, !!u.stepAware) : '';
  const labW = Math.max(...yd.ticks.map((t) => _textW(fmtCount(t))));
  const padL = Math.ceil(labW + 14);
  // A narrow chart (a small multiple) keeps its plot: the two labels move to
  // one line above the plot instead of a right gutter. Either way they sit
  // outside the plot.
  // 2026-09-27 optimize-16 today item 2: curLabel + curCap now print as ONE
  // line ("+8,851 this week", not a bold value line over a caption line —
  // see the single <text> below), so the gutter must fit their COMBINED
  // width, not the wider of the two alone.
  const curCombined = c ? `${curLabel} ${curCap}`.trim() : '';
  const gutter = Math.ceil(Math.max(_textW(curCombined), usualLabel ? _textW('usual ' + usualLabel) : 0) + 14);
  const compact = W - padL - gutter < Math.max(160, W * 0.62);
  const padR = compact ? 10 : gutter;
  // A broken outlier bar's true-value label sits just above (or below) the
  // clipped bar; reserve a little extra room so it never collides with the
  // plot edge or the compact-mode labels.
  const padT = (compact ? 26 : 10) + (cap !== null ? 14 : 0);
  const padB = 24;
  const H = plotH + padT + padB;
  const xs = xScale({ fromDay: model.fromDay, toDay: model.toDay, x0: padL, x1: W - padR });
  const plotB = H - padB;
  const Y = (v) => padT + (plotB - padT) * (1 - (v - yd.lo) / ((yd.hi - yd.lo) || 1));
  const y0 = Y(0);
  let body = '';
  // Gridlines and y labels (left, outside the plot).
  for (const t of yd.ticks) {
    const y = Y(t);
    body += `<line x1="${_f(padL)}" y1="${_f(y)}" x2="${_f(W - padR)}" y2="${_f(y)}" stroke="${t === 0 ? INK.base : INK.grid}" stroke-width="1" vector-effect="non-scaling-stroke"${t === 0 ? '' : ' opacity="0.6"'}/>`;
    body += `<text x="${_f(padL - 8)}" y="${_f(y + 4)}" text-anchor="end" font-size="${FONT}" fill="${INK.axis}">${escapeHtml(fmtCount(t))}</text>`;
  }
  // The usual band: the last weeks' range, a faint plate; the usual itself a dashed rule.
  if (u && u.lo !== null && u.hi !== null) {
    const yh = Y(Math.max(u.lo, u.hi));
    const yl = Y(Math.min(u.lo, u.hi));
    body += `<rect class="ck-wk__band" x="${_f(padL)}" y="${_f(yh)}" width="${_f(W - padR - padL)}" height="${_f(Math.max(1, yl - yh))}" fill="var(--text-3)" fill-opacity="0.12"/>`;
  }
  if (u && u.median !== null) {
    const ym = Y(u.median);
    body += `<line class="ck-wk__usual" x1="${_f(padL)}" y1="${_f(ym)}" x2="${_f(W - padR)}" y2="${_f(ym)}" stroke="var(--text-2)" stroke-width="1" stroke-dasharray="3 3" vector-effect="non-scaling-stroke"/>`;
  }
  // Gaps: a hatched span, never a bar.
  const hatchId = _nextId('ckw-hatch');
  const gaps = model.bars.filter((b) => b.state === 'gap');
  if (gaps.length) body = `<defs>${_hatchDefs(hatchId)}</defs>` + body;
  for (const g of gaps) {
    const gx0 = xs.x(g.fromDay);
    const gx1 = xs.x(g.toDay);
    body += `<rect class="ck-hole" x="${_f(gx0)}" y="${_f(padT)}" width="${_f(Math.max(1, gx1 - gx0))}" height="${_f(plotB - padT)}" fill="url(#${escapeHtml(hatchId)})" stroke="${INK.hatchEdge}" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
    if (gx1 - gx0 > _textW('No capture') + 10) {
      body += `<text x="${_f((gx0 + gx1) / 2)}" y="${_f(padT + 14)}" text-anchor="middle" font-size="${FONT}" font-weight="600" fill="var(--text-2)">No capture</text>`;
    }
  }
  // Switches: a solid rule; the bars before it are the older measure (muted).
  for (const w of model.switches) {
    const x = xs.x(dayNum(w.date));
    if (x === null) continue;
    body += `<line class="ck-wk__switch" x1="${_f(x)}" y1="${_f(padT)}" x2="${_f(x)}" y2="${_f(plotB)}" stroke="${INK.text}" stroke-width="1.5" vector-effect="non-scaling-stroke"/>`
      + _glyph('switch', x + 3, padT, INK.text2);
  }
  let hits = '';
  // Label placement (QA r18): every mark a label must not cover — bars,
  // "No capture" boxes, a broken bar's own label — in user units.
  const marks = gaps.map((g) => ({ x0: xs.x(g.fromDay), y0: padT, x1: xs.x(g.toDay), y1: plotB }));
  let curRect = null;
  let sofarId = '';
  const who = _whoWhat({ label: model.series.label, platform: model.series.platform, noun: model.series.noun, metricKind: model.kind });
  for (const b of model.bars) {
    if (b.state === 'gap') continue;
    // Adaptive scale: an outlier bar's GEOMETRY is clipped at the cap; every
    // number printed about it (`weeklyBarText(b)` below, the table row, the
    // hero line) keeps reading the real `b.height`/`b.change` — capping only
    // changes how tall the bar is drawn.
    const broken = cap !== null && !b.unmeasurable && Math.abs(b.height) > cap;
    const r = _wkBarRect(broken ? { ...b, height: Math.sign(b.height) * cap } : b, xs.x, Y, y0);
    const loss = b.height < 0;
    const fill = loss ? WEEKLY_LOSS : paint;
    const op = b.current ? 1 : (b.muted ? 0.3 : 0.5);
    const mark = b.unmeasurable ? { x0: r.x, y0: y0 - 1.5, x1: r.x + r.w, y1: y0 + 1.5 } : { x0: r.x, y0: r.top, x1: r.x + r.w, y1: r.top + r.h };
    marks.push(mark);
    if (b.current) curRect = mark;
    if (b.state === 'partial' && !b.unmeasurable) {
      // r18 "so far" (chart-core sofarPattern — the same stripes barChart
      // draws): lighter fill, surface stripes over it.
      if (!sofarId) sofarId = _nextId('ckw-sofar');
      body += `<rect class="ck-wk__bar is-partial${b.current ? ' is-current' : ''}${loss ? ' is-loss' : ''}" x="${_f(r.x)}" y="${_f(r.top)}" width="${_f(r.w)}" height="${_f(r.h)}" rx="2" fill="${escapeHtml(fill)}" fill-opacity="${SOFAR_FILL_OPACITY}"/>`
        + `<rect class="ck-wk__sofar" x="${_f(r.x)}" y="${_f(r.top)}" width="${_f(r.w)}" height="${_f(r.h)}" rx="2" fill="url(#${escapeHtml(sofarId)})" aria-hidden="true"/>`;
    } else if (b.unmeasurable) {
      body += `<rect class="ck-wk__bar ck-wk__bar--flat${b.current ? ' is-current' : ''}" x="${_f(r.x)}" y="${_f(y0 - 1.5)}" width="${_f(r.w)}" height="3" rx="1.5" fill="var(--sf-raised)" stroke="${escapeHtml(paint)}" stroke-width="1.2" opacity="${op}"/>`;
    } else {
      body += `<rect class="ck-wk__bar${b.current ? ' is-current' : ''}${loss ? ' is-loss' : ''}" x="${_f(r.x)}" y="${_f(r.top)}" width="${_f(r.w)}" height="${_f(r.h)}" rx="2" fill="${escapeHtml(fill)}" fill-opacity="${op}"`
        + (b.state === 'normalised' ? ` stroke="${escapeHtml(fill)}" stroke-width="1.2" stroke-dasharray="3 2" vector-effect="non-scaling-stroke"` : '') + '/>';
    }
    if (broken) {
      body += _wkBreakMarks(r, b.height >= 0);
    }
    if (broken && !(annotate && b.current && c && c.state === 'week')) {
      const trueLabel = weeklyBarText(b);
      const labY = b.height >= 0 ? Math.max(padT - 10, r.top - 8) : Math.min(plotB - 4, r.top + r.h + 14);
      marks.push(labelRect({ x: r.x + r.w / 2, y: labY, anchor: 'middle' }, _textW(trueLabel), FONT * 1.22));
      body += `<text class="ck-wk__lab ck-wk__lab--break" x="${_f(r.x + r.w / 2)}" y="${_f(labY)}" text-anchor="middle" font-size="${FONT}" font-weight="700" fill="${escapeHtml(fill)}">${escapeHtml(trueLabel)}</text>`;
    }
    const detail = weeklyBarText(b) + (b.revision ? ' · revised down' : '') + (b.muted ? ' · earlier measure' : '');
    const dateText = b.state === 'week' ? 'Week to ' + fmtDay(b.to, f) : fmtWindow(b.from, b.to, f);
    const rec = { iso: b.to, dateText, valueText: detail, noun: model.series.noun, exactText: b.approx ? 'Rounded readings' : null, sourceText: null, changeText: null, vsUsual: null, carried: false };
    hits += `<rect class="chart-hit" x="${_f(r.x)}" y="${_f(padT)}" width="${_f(r.w)}" height="${_f(plotB - padT)}" fill="transparent"`
      + ` data-cv="${escapeHtml(detail)}" data-cl="${escapeHtml(dateText)}" data-cs="${escapeHtml(who)}" data-cc="${escapeHtml(loss ? WEEKLY_LOSS : paint)}" data-iso="${escapeHtml(b.to)}"`
      + pointRecordAttr(rec) + '></rect>';
  }
  // Labels outside the plot where there is room: one line above it
  // (compact), or the right gutter. QA r18: a fixed gutter is sized for the
  // type at 1:1, but chart-fit.js keeps the type at its CSS size when the svg
  // is drawn narrower, so a gutter label could grow past the svg and be
  // clamped back over the tallest bar and the "No capture" box. Each label
  // now carries ordered candidate spots (data-lp) and the svg the marks it
  // must not cover (data-lp-avoid); components/label-place.js picks the first
  // clear spot here (estimated widths) and again in chart-fit.js (measured).
  const gx = W - padR + 6;
  const bounds = { x0: padL, y0: 0, x1: W, y1: plotB };
  const placed = [];
  const curH = (FONT + 1) * 1.22;
  const usualH = FONT * 1.22;
  let curSvg = '';
  let usualSvg = '';
  const labText = (cls, cands, pick, txt, size, weight, fill, opt) => {
    const cc = cands[pick.index];
    const hide = opt && !pick.clear;
    return `<text class="ck-wk__lab ck-wk__lab--${cls}" x="${_f(cc.x)}" y="${_f(cc.y)}"${cc.anchor === 'start' ? '' : ` text-anchor="${cc.anchor}"`} font-size="${size}"${weight ? ` font-weight="${weight}"` : ''} fill="${fill}"`
      + ` data-lp="${encodeCands(cands)}"${opt ? ' data-lp-opt="1"' : ''}${hide ? ' style="display:none"' : ''}>${escapeHtml(txt)}</text>`;
  };
  const usualTxt = usualLabel ? 'usual ' + usualLabel : '';
  if (compact && annotate) {
    let x = padL;
    if (c) {
      // item 2: one line ("+8,851 this week"), the ONE place the current
      // value prints on the chart.
      const cands = [{ x, y: 14, anchor: 'start' }, { x: W, y: 14, anchor: 'end' }];
      const pick = placeLabel({ cands, w: _textW(curCombined) * 1.15, h: curH, avoid: marks, bounds: { ...bounds, x0: 0 }, gap: 3 });
      placed.push(pick.rect);
      curSvg = labText('cur', cands, pick, curCombined, FONT + 1, 600, INK.text, false);
      x += _textW(curCombined) * 1.15 + 10;        // 13px semibold runs wider than the 12px estimate
    }
    if (usualTxt && x + _textW(usualTxt) <= W) {
      const cands = [{ x, y: 14, anchor: 'start' }, { x: W, y: 14, anchor: 'end' }];
      const pick = placeLabel({ cands, w: _textW(usualTxt), h: usualH, avoid: marks.concat(placed), bounds: { ...bounds, x0: 0 }, gap: 3 });
      usualSvg = labText('usual', cands, pick, usualTxt, FONT, 0, INK.text2, true);
    }
  }
  let curY = null;
  if (c && !c.unmeasurable) curY = c.height < 0 ? Y(c.height) + 4 : Y(Math.sign(c.height) * Math.min(Math.abs(c.height), cap === null ? Infinity : cap)) + 10;
  else if (c) curY = y0 + 4;
  let usualY = u && u.median !== null ? Y(u.median) + 4 : null;
  if (curY !== null) {
    curY = Math.max(padT + 10, Math.min(plotB - 14, curY));
    if (usualY !== null && Math.abs(usualY - curY) < 28) usualY = curY + (usualY >= curY ? 28 : -28);
    if (usualY !== null && usualY > plotB + 4) usualY = curY - 28;
  }
  if (c && !compact && annotate) {
    // Beside the bar (the gutter); above it (right-aligned, then centred);
    // at the top of the plot just left of it; top-left of the plot; level
    // with its top just left of it. Never over a bar or a "No capture" box.
    const cr = curRect || { x0: W - padR - 1, y0: curY - 10, x1: W - padR - 1, y1: y0 };
    const topY = padT + curH * 0.8 + 2;
    const cands = [
      { x: Math.max(gx, cr.x1 + 7), y: curY, anchor: 'start' },
      { x: cr.x1, y: cr.y0 - 6, anchor: 'end' },
      { x: (cr.x0 + cr.x1) / 2, y: cr.y0 - 6, anchor: 'middle' },
      { x: cr.x0 - 6, y: topY, anchor: 'end' },
      { x: padL + 6, y: topY, anchor: 'start' },
      { x: cr.x0 - 6, y: curY, anchor: 'end' },
    ];
    const pick = placeLabel({ cands, w: _textW(curCombined), h: curH, avoid: marks, bounds, gap: 3 });
    placed.push(pick.rect);
    curSvg = labText('cur', cands, pick, curCombined, FONT + 1, 600, INK.text, false);
  }
  if (usualTxt && usualY !== null && !compact && annotate) {
    // The usual rule's label: the gutter (dodging this week's label), else on
    // the rule at the plot's right end, then its left end — the barChart
    // "avg" rule's placement. Dropped when nothing is clear: the band and
    // the card's own usual line still say it.
    const ym = Y(u.median);
    const cands = [
      { x: gx, y: usualY, anchor: 'start' },
      { x: gx, y: usualY + 18, anchor: 'start' },
      { x: gx, y: usualY - 18, anchor: 'start' },
      { x: W - padR - 2, y: ym - 4, anchor: 'end' },
      { x: padL + 4, y: ym - 4, anchor: 'start' },
      { x: W - padR - 2, y: ym + usualH * 0.8 + 3, anchor: 'end' },
      { x: padL + 4, y: ym + usualH * 0.8 + 3, anchor: 'start' },
    ];
    const pick = placeLabel({ cands, w: _textW(usualTxt), h: usualH, avoid: marks.concat(placed), bounds, gap: 3 });
    usualSvg = labText('usual', cands, pick, usualTxt, FONT, 0, INK.text2, true);
  }
  body += curSvg + usualSvg;
  // x axis: calendar ticks below the plot.
  const maxT = Math.max(2, Math.floor((W - padL - padR) / 92));
  let lastEnd = -Infinity;
  for (const t of dateTicks(model.fromDay, model.toDay, maxT, f)) {
    const x = xs.x(t.day);
    const w = _textW(t.label);
    const left = x - w / 2;
    if (left < lastEnd + 8 || left < padL - 8 || x + w / 2 > W - padR + 8) continue;
    lastEnd = left + w;
    body += `<text x="${_f(x)}" y="${_f(plotB + 17)}" text-anchor="middle" font-size="${FONT}" fill="${INK.axis}">${escapeHtml(t.label)}</text>`;
  }
  // Event markers (1.9 Plan D Task 6): the kernel's own marker block. A
  // marker in a gap week is still drawn: the event happened, only the
  // reading is missing.
  let evt = '';
  let evtDrawn = [];
  const wkMarkers = Array.isArray(opts.markers) ? opts.markers.filter((mk) => {
    const d = mk && typeof mk === 'object' ? dayNum(mk.date) : null;
    return d !== null && d >= model.fromDay && d <= model.toDay;
  }) : [];
  if (wkMarkers.length) {
    const r = eventMarkersSvg({ events: wkMarkers, xOf: (iso) => xs.x(dayNum(iso)), baselineY: plotB });
    if (r.count) { evt = r.svg; evtDrawn = wkMarkers; }
  }
  const brokenBars = cap === null ? [] : model.bars.filter((b) => b.state !== 'gap' && !b.unmeasurable && Math.abs(b.height) > cap);
  const desc = [
    ...gaps.map((g) => 'No capture ' + fmtWindow(g.from, g.to, f) + ' (' + _days(g.days) + '): ' + weeklyBarText(g) + ' between those readings, not drawn as a week.'),
    ...model.bars.filter((b) => b.state === 'normalised').map((b) => fmtWindow(b.from, b.to, f) + ': ' + weeklyBarText(b) + '; drawn as a weekly rate.'),
    ...model.bars.filter((b) => b.state === 'partial').map((b) => fmtWindow(b.from, b.to, f) + ': ' + weeklyBarText(b) + '; this week so far, drawn at its real change.'),
    ...brokenBars.map((b) => _wkWeekName(b, f) + ' is far larger than the other weeks: the axis is capped for readability and this bar is drawn broken; its true value is ' + weeklyBarText(b) + '.'),
  ].join(' ') || 'Every bar is one week between two readings.';
  const descText = evtDrawn.length ? desc + ' ' + evtDrawn.map((mk) => String(mk.label || '').trim()).filter(Boolean).map((t) => (/[.!?]$/.test(t) ? t : t + '.')).join(' ') : desc;
  const lpAttr = curSvg || usualSvg ? ` data-lp-avoid="${encodeRects(marks)}" data-lp-bounds="${encodeRects([bounds])}"` : '';
  const sofarDefs = sofarId ? `<defs>${sofarPattern(sofarId)}</defs>` : '';
  const svg = `<svg class="ck-svg" viewBox="0 0 ${W} ${H}" width="${W}" height="${H}" role="img" aria-label="${escapeHtml(summary)}" data-chart-fit${lpAttr} style="font-variant-numeric:tabular-nums lining-nums">`
    + `<title>${escapeHtml(summary)}</title><desc>${escapeHtml(descText)}</desc>${sofarDefs}${body}${hits}${evt}</svg>`;
  const foot = [DAY_BASIS_NOTE, 'Each bar is the change between two readings of the same source', 'Bars start at zero'];
  if (u) foot.push('Band: the last ' + (u.k || '') + ' weeks’ range');
  if (model.bars.some((b) => b.state === 'normalised')) foot.push('Dashed: readings not a week apart, drawn per week');
  if (model.bars.some((b) => b.state === 'partial')) foot.push('Striped: this week so far, fewer than ' + WEEK_PLAIN_MIN + ' days of readings, drawn at its real change');
  if (model.rounded) foot.push('≈ the platform rounds these readings');
  if (brokenBars.length) foot.push('Broken bar: this week is far bigger than the rest — the axis is capped so the usual weeks stay visible; the true value is labelled');
  if (evt) foot.push('Diamonds: events from the calendar');
  let rows = '';
  for (const b of model.bars.slice().reverse()) {
    const note = [
      b.current ? 'this week' : null,
      b.state === 'gap' ? 'no capture between (not drawn)' : null,
      b.state === 'normalised' ? 'drawn per week' : null,
      b.state === 'partial' ? SOFAR_WORD : null,
      b.muted ? 'earlier measure' : null,
      b.revision ? 'revised down' : null,
    ].filter(Boolean).join(' · ');
    rows += `<tr><td>${escapeHtml(_wkWeekName(b, f))}</td><td class="ck-num">${escapeHtml(b.unmeasurable ? 'No measurable change' : _wkSigned(b.change, b.approx))}</td>`
      + `<td>${escapeHtml(fmtCompare(b.from, b.to, f))}</td><td class="ck-num">${escapeHtml(b.days > 0 ? _wkSigned(b.perWeek, b.approx) : '—')}</td><td>${escapeHtml(note)}</td></tr>`;
  }
  for (const w of model.switches) {
    rows += `<tr><td>${escapeHtml(fmtDay(w.date, f))}</td><td class="ck-num">—</td><td>${escapeHtml(fmtCompare(w.prevDate, w.date, f))}</td><td class="ck-num">—</td><td>${escapeHtml('measure changed: not compared')}</td></tr>`;
  }
  const table = `<details class="ck-table"><summary>View as table</summary><div class="ck-table__scroll"><table><caption>${escapeHtml(summary)}</caption>`
    + `<thead><tr><th scope="col">Week</th><th scope="col" class="ck-num">Change</th><th scope="col">Between readings</th><th scope="col" class="ck-num">Per week</th><th scope="col">Note</th></tr></thead><tbody>${rows}</tbody></table></div></details>`;
  const head = opts.summary === false && !toolbar ? ''
    : `<div class="ck-wk__head">${opts.summary === false ? '' : `<figcaption class="ck-summary">${escapeHtml(summary)}</figcaption>`}${toolbar}</div>`;
  return `<figure class="ck ck--bars ck--weekly" data-chart-kernel data-kind="weekly-bars">`
    + head + `<div class="ck-plot">${svg}</div>`
    + (opts.footer === false ? '' : _footHtml(foot))
    + (opts.table === false ? '' : table) + '</figure>';
}

/**
 * renderWeeklySpark(model, { width, height, change }) → SVG string for a table
 * cell, or '' when there is nothing honest to draw. Bars only: no axes, a
 * hairline zero, the usual as a faint band, this week at full strength (the
 * rest at 45%), a gap as a dashed stub on the zero line. Decorative
 * (aria-hidden): the change printed beside it carries the meaning.
 * `change` given → the spark is left out unless this week's bar IS that
 * change (the K15 rule for bars: the spark ends on the number beside it).
 */
export function renderWeeklySpark(model, { width = 96, height = 28, change } = {}) {
  if (!model || !model.ok || !model.bars.length) return '';
  const c = model.current;
  if (change !== undefined) {
    const want = toNumber(change);
    if (!c || want === null || c.change !== want) return '';
  }
  const pad = 2;
  const u = model.usual && model.usual.ok ? model.usual : null;
  // Adaptive scale: the same outlier cap as renderWeeklyBars, so a spark
  // never flattens every other week under one huge bar. The spark stays
  // decorative (no <text>, K14): the true value is whatever the caller
  // prints beside it (weeklyBarText/weeklyHeroText already read the
  // un-clipped `bar.change`), so capping this drawing hides nothing.
  const barHeights = model.bars.filter((b) => b.state !== 'gap' && b.height !== null).map((b) => b.height);
  const cap = _wkOutlierCap(barHeights);
  const rawVals = _wkDomain(model);
  const vals = cap === null ? rawVals : rawVals.map((v) => (Math.abs(v) > cap ? Math.sign(v) * cap : v));
  let lo = Math.min(...vals);
  let hi = Math.max(...vals);
  if (hi === lo) hi = lo + 1;
  const X = (d) => pad + ((d - model.fromDay) / ((model.toDay - model.fromDay) || 1)) * (width - pad * 2);
  const Y = (v) => (height - pad) - ((v - lo) / (hi - lo)) * (height - pad * 2);
  const y0 = Y(0);
  const paint = escapeHtml(weeklyGainPaint(model.series.platform));
  let body = '';
  if (u && u.lo !== null && u.hi !== null) {
    const yh = Y(Math.max(u.lo, u.hi));
    const yl = Y(Math.min(u.lo, u.hi));
    body += `<rect class="ck-wk__band" x="0" y="${_f(yh)}" width="${width}" height="${_f(Math.max(1, yl - yh))}" fill="var(--text-3)" fill-opacity="0.14"/>`;
  }
  body += `<line x1="0" y1="${_f(y0)}" x2="${width}" y2="${_f(y0)}" stroke="var(--rule-strong)" stroke-width="1" vector-effect="non-scaling-stroke"/>`;
  for (const b of model.bars) {
    if (b.state === 'gap') {
      body += `<line class="ck-wk__gap" x1="${_f(X(b.fromDay))}" y1="${_f(y0)}" x2="${_f(X(b.toDay))}" y2="${_f(y0)}" stroke="var(--text-3)" stroke-width="1" stroke-dasharray="1.5 2" vector-effect="non-scaling-stroke"/>`;
      continue;
    }
    const broken = cap !== null && !b.unmeasurable && Math.abs(b.height) > cap;
    const r = _wkBarRect(broken ? { ...b, height: Math.sign(b.height) * cap } : b, X, Y, y0, { gapPx: 0.6, minW: 1.4 });
    const loss = b.height < 0;
    const fill = loss ? WEEKLY_LOSS : paint;
    const op = b.current ? 1 : (b.muted ? 0.25 : 0.45);
    if (b.unmeasurable) {
      body += `<rect x="${_f(r.x)}" y="${_f(y0 - 1)}" width="${_f(r.w)}" height="2" fill="none" stroke="${fill}" stroke-width="0.8" opacity="${op}"/>`;
    } else {
      body += `<rect class="ck-wk__bar${b.current ? ' is-current' : ''}" x="${_f(r.x)}" y="${_f(r.top)}" width="${_f(r.w)}" height="${_f(r.h)}" rx="0.8" fill="${fill}" fill-opacity="${op}"/>`;
    }
    if (broken) body += _wkBreakMarks(r, b.height >= 0, { strokeWidth: 1.2 });
  }
  return `<svg class="ck-spark ck-spark--weekly" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" aria-hidden="true" data-spark-window="${escapeHtml(isoOfDay(model.fromDay) + '/' + isoOfDay(model.toDay))}">${body}</svg>`;
}

// ── ring ────────────────────────────────────────────────────────────────────

/**
 * renderRing({ value, max, label, size, color, reason }) → HTML.
 * A part-of-a-whole ring (goal progress, a share of ONE total). The arc is
 * zero-floored and capped at a full turn; a value over the whole says "over".
 * An absent value is never an empty ring: it prints "—" with its reason.
 */
export function renderRing({ value, max, label = '', size = 64, color = 'var(--accent)', reason = 'not collected' } = {}) {
  const v = toNumber(value);
  const m = toNumber(max);
  const r = size / 2 - 5;
  const c = size / 2;
  const track = `<circle cx="${_f(c)}" cy="${_f(c)}" r="${_f(r)}" fill="none" stroke="var(--rule)" stroke-width="6"/>`;
  if (v === null || m === null || m <= 0) {
    return `<figure class="ck-ring" data-chart-kernel data-kind="ring"><svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" aria-hidden="true">${track}</svg>`
      + `<figcaption><span class="ck-ring__value">—</span> <span class="ck-ring__reason">${escapeHtml(reason)}</span>${label ? ` <span class="ck-ring__label">${escapeHtml(label)}</span>` : ''}</figcaption></figure>`;
  }
  const frac = Math.max(0, Math.min(1, v / m));
  const pctText = fmtPct((v / m) * 100);
  const circ = 2 * Math.PI * r;
  const arc = frac > 0
    ? `<circle cx="${_f(c)}" cy="${_f(c)}" r="${_f(r)}" fill="none" stroke="${escapeHtml(color)}" stroke-width="6" stroke-linecap="round" stroke-dasharray="${_f(circ * frac)} ${_f(circ)}" transform="rotate(-90 ${_f(c)} ${_f(c)})"/>`
    : '';
  const words = fmtCount(v) + ' of ' + fmtCount(m) + ' (' + pctText + ')' + (v > m ? ', over the target' : '');
  return `<figure class="ck-ring" data-chart-kernel data-kind="ring">`
    + `<svg viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${escapeHtml((label ? label + ': ' : '') + words)}">${track}${arc}`
    + `<text x="${_f(c)}" y="${_f(c + 4)}" text-anchor="middle" font-size="${FONT}" font-weight="600" fill="var(--text)">${escapeHtml(pctText)}</text></svg>`
    + `<figcaption><span class="ck-ring__value">${escapeHtml(words)}</span>${label ? ` <span class="ck-ring__label">${escapeHtml(label)}</span>` : ''}</figcaption></figure>`;
}

// ── the gate's list of what the kernel replaces ─────────────────────────────

/** Legacy primitives that draw lines without the kernel (tests/chart-kernel-gate.test.js). */
export const LEGACY_DRAWERS = Object.freeze(['sparkline', 'lineChart', 'sparkLine', 'sparkArea', 'linePath']);
