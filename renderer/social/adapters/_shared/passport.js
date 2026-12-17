// adapters/_shared/passport.js — THE NUMBER PASSPORT, built from read-model
// fields (DESIGN-1.6 §4.1; optimize-16 wave 1b, unit 1.8, 2026-09-25).
//
// "Read models fill a passport for every value; the renderer only formats.
//  Until the read models emit passports, adapters/_shared/passport.js
//  normalises legacy fields." This is that normaliser. Screens adopt it in
// wave 2; nothing here changes a screen on its own.
//
// A passport answers, for one number: what it is (metric.kind + noun), whose
// it is, the value, the period it covers, as of when (and how fresh), how
// exact, compared with what (Rule W, §4.3), who collected it, and — when there
// is no value — why not. Every field is derived from a field the caller passed
// (a stored row, a stored window_label, a capture time). Nothing is guessed:
// a field the caller did not supply is `null`, and the components print less
// rather than invent.
//
// PURE. No DOM, no HTML, no `window`, no fetch, no Node, no wall clock (every
// age takes `now` from the caller). Strings returned here are plain text —
// the components escape them.
//
// The truth lives elsewhere and is only called from here:
//   · formats, verbs, absent vocabulary  → lib/passport-format.js (unit 0.6)
//   · Rule W, usual, jumps, timing notes → adapters/_shared/usual.js (0.12 twin)
//   · freshness grading against cadence  → adapters/_shared/freshness.js (0.2)
import {
  METRIC_KINDS, WINDOW_METRIC_KINDS, basisVerb, toNumber, isTypedNull,
  fmtCount, fmtSigned, fmtPct, fmtDay, fmtAgeWords, fmtWindow, parseWhen, daysApart,
  inferStep, APPROX, THIN, MINUS, ABSENT_REASONS,
} from '../../lib/passport-format.js';
import {
  jumpCheck, comparePassport, stepFor, usualSentence, ladderPhrase, platformName as _pName,
  jumpWords, timingNote,
} from './usual.js';
import { regradeAgainstCadence } from './freshness.js';

// ── the one metric vocabulary ────────────────────────────────────────────────
//
// §4.7 metricLabel: "from one shared vocabulary". `label` is the sentence-case
// name printed on tiles and heads; `noun` the plural used in sentences; `one`
// the singular; `what` the About card's "What it is" row. Boss vocabulary
// (§4.2): plain words, no platform jargon, no uppercase.
export const METRIC_VOCAB = Object.freeze({
  followers: Object.freeze({
    label: 'Followers', noun: 'followers', one: 'follower', series: 'audience',
    what: 'People following the account. A count at one moment, not a total for a period.',
  }),
  subscribers: Object.freeze({
    label: 'Subscribers', noun: 'subscribers', one: 'subscriber', series: 'audience',
    what: 'People subscribed to the channel. A count at one moment, not a total for a period.',
  }),
  page_likes: Object.freeze({
    label: 'Page likes', noun: 'page likes', one: 'page like', series: 'audience',
    what: 'People who liked the page. A different measure from followers, so the two are never compared.',
  }),
  fans: Object.freeze({
    label: 'Fans', noun: 'fans', one: 'fan', series: 'audience',
    what: 'People who follow the artist on this service. A count at one moment.',
  }),
  monthly_listeners_28d: Object.freeze({
    label: 'Monthly listeners', noun: 'monthly listeners', one: 'monthly listener', series: 'rolling',
    what: 'Different people who listened in the 28 days up to the date. A rolling window, not a running total, so weeks are never added up.',
  }),
  // 2026-09-25 optimize-16 w1b fix round: monthly listeners whose window
  // length was NOT stored (Apple Music and SoundCloud rows carry no
  // window_label in the clone DB). No day count is claimed anywhere.
  monthly_listeners: Object.freeze({
    label: 'Monthly listeners', noun: 'monthly listeners', one: 'monthly listener', series: 'rolling',
    what: 'Different people who listened over a rolling window up to the date, not a running total, so weeks are never added up.',
  }),
  listeners_7d: Object.freeze({
    label: 'Listeners', noun: 'listeners', one: 'listener', series: 'rolling',
    what: 'Different people who listened in the 7 days up to the date. A rolling window, not a running total.',
  }),
  listeners_28d: Object.freeze({
    label: 'Listeners', noun: 'listeners', one: 'listener', series: 'rolling',
    what: 'Different people who listened in the 28 days up to the date. A rolling window, not a running total.',
  }),
  listeners_365d: Object.freeze({
    label: 'Listeners', noun: 'listeners', one: 'listener', series: 'rolling',
    what: 'Different people who listened in the 365 days up to the date. A rolling window, not a running total.',
  }),
  plays: Object.freeze({
    label: 'Plays', noun: 'plays', one: 'play', series: 'cumulative',
    what: 'Times the music was played, as the platform counts them.',
  }),
  spins: Object.freeze({
    label: 'Spins', noun: 'spins', one: 'spin', series: 'cumulative',
    what: 'Times a station played the song, as the platform counts them.',
  }),
  views: Object.freeze({
    label: 'Views', noun: 'views', one: 'view', series: 'cumulative',
    what: 'Times the post or video was viewed, as the platform counts them.',
  }),
  video_plays: Object.freeze({
    label: 'Video plays', noun: 'video plays', one: 'video play', series: 'cumulative',
    what: 'Times the video was played, as the platform counts them.',
  }),
  streams: Object.freeze({
    label: 'Streams', noun: 'streams', one: 'stream', series: 'cumulative',
    what: 'Plays the service counts as streams.',
  }),
  likes: Object.freeze({
    label: 'Likes', noun: 'likes', one: 'like', series: 'cumulative',
    what: 'Likes on the post, as the platform shows them.',
  }),
  saves: Object.freeze({
    label: 'Saves', noun: 'saves', one: 'save', series: 'cumulative',
    what: 'Times people saved the post or song, as the platform counts them.',
  }),
  ratio: Object.freeze({
    label: 'Ratio', noun: 'ratio', one: 'ratio', series: null,
    what: 'One number divided by another. The two parts are named beside it.',
  }),
  average: Object.freeze({
    label: 'Average', noun: 'average', one: 'average', series: null,
    what: 'An average over the items named beside it.',
  }),
});

/** The three collector lanes (§1.1): does it update without anyone acting? */
export const COLLECTOR_LANES = Object.freeze({
  team: Object.freeze({ words: 'Captured by the team', short: 'By the team' }),
  auto: Object.freeze({ words: 'Arrives automatically', short: 'Automatic' }),
  import: Object.freeze({ words: 'Imported', short: 'Imported' }),
});

/** How each reader method reads, in words (the About card; never a glyph). */
export const COLLECTOR_METHODS = Object.freeze({
  browser: 'read from the signed-in page',
  api: 'read from the official API',
  public: 'read from the public page',
  for_artists: 'read from the for-Artists dashboard',
  spreadsheet: 'imported from a spreadsheet',
  csv: 'imported from a CSV file',
});

/** The four freshness grades (§1.1). */
export const GRADES = Object.freeze(['fresh', 'aging', 'stale', 'stopped']);
export const GRADE_WORDS = Object.freeze({
  fresh: 'Fresh', aging: 'Getting old', stale: 'Stale', stopped: 'Stopped',
});

/** The exactness marks (§1.1): ≈ rounded, ◐ partial sample, ◇ stand-in. */
export const EXACT_MARKS = Object.freeze(['rounded', 'partial', 'standin']);

const FULL_MONTHS = Object.freeze([
  'January', 'February', 'March', 'April', 'May', 'June', 'July', 'August',
  'September', 'October', 'November', 'December',
]);

function _str(v) {
  return v == null || v === '' ? null : String(v);
}

/**
 * The adapter's kinds ARE the kernel's (lib/passport-format.js, unit 0.6):
 * no fork. `monthly_listeners` — a rolling listener count whose window length
 * was never stored — is a kernel kind since 2026-09-25 (w1bi), so an
 * unlabelled reading never claims a 28-day window.
 */
export const PASSPORT_KINDS = METRIC_KINDS;
export const PASSPORT_WINDOW_KINDS = WINDOW_METRIC_KINDS;
const _isWindowKind = (k) => WINDOW_METRIC_KINDS.indexOf(String(k || '')) >= 0;

function _base(platform) {
  return String(platform == null ? '' : platform).toLowerCase().replace(/_\d+$/, '').replace(/[\s-]+/g, '');
}

/** platformName('youtube_2') → "YouTube" (the usual.js table; unknown keys pass through). */
export function platformName(platform) {
  return _pName(platform);
}

// ── metric.kind ─────────────────────────────────────────────────────────────

/**
 * windowDays(label) → the day count of a stored window label, or null.
 *   'last_28_days' · 'l28' · 'last_7_days' · 'l7' · 'l365' · '28d' · 'last_365_days'
 * Anything else (including an absent label) is not a recorded window → null.
 */
export function windowDays(label) {
  const s = _str(label);
  if (!s) return null;
  const m = /^(?:last[_\s-]?|l)?(\d{1,3})(?:[_\s-]?d(?:ays?)?)?$/i.exec(s.trim());
  if (!m) return null;
  const n = Number(m[1]);
  return n > 0 && n <= 366 ? n : null;
}

/**
 * metricKindFor({ kind, field, platform, source, windowLabel }) → a METRIC_KINDS
 * key, or null when the field is not a known metric.
 *   · an explicit `kind` in METRIC_KINDS wins;
 *   · followers on YouTube / YouTube Music → subscribers; Facebook followers
 *     whose stored source is the page-likes reading (`og_likes`) → page_likes;
 *     Deezer → fans;
 *   · monthly_listeners / listeners → the windowed kind from the STORED window
 *     label (7 / 28 / 365), on every platform. With no stored label the day
 *     count is never claimed: monthly_listeners → `monthly_listeners` (window
 *     not recorded; the pill says so, dashed) — Spotify included, because the
 *     period is built from the stored label only (§4.7 periodPill).
 */
export function metricKindFor({ kind = null, field = null, platform = null, source = null, windowLabel = null } = {}) {
  if (kind && PASSPORT_KINDS.indexOf(kind) >= 0) return kind;
  const f = String(field || kind || '').toLowerCase();
  const base = _base(platform);
  if (f === 'followers' || f === 'follower') {
    if (base === 'youtube' || base === 'youtubemusic') return 'subscribers';
    if (base === 'facebook' && String(source || '').toLowerCase() === 'og_likes') return 'page_likes';
    if (base === 'deezer') return 'fans';
    return 'followers';
  }
  if (f === 'monthly_listeners' || f === 'listeners' || f === 'active_listeners') {
    const d = windowDays(windowLabel);
    if (d === 7) return 'listeners_7d';
    if (d === 365) return 'listeners_365d';
    if (d === 28) return base === 'spotify' && f === 'monthly_listeners' ? 'monthly_listeners_28d' : 'listeners_28d';
    if (f === 'monthly_listeners') return 'monthly_listeners'; // no stored window → no day count
    return null; // a listeners count with no recorded window has no honest kind
  }
  if (f === 'subscribers' || f === 'page_likes' || f === 'fans') return f;
  return PASSPORT_KINDS.indexOf(f) >= 0 ? f : null;
}

// ── period ──────────────────────────────────────────────────────────────────

/**
 * periodFor(kind, { windowLabel, to }) → the passport `period` block.
 * A point-in-time count → { kind: 'point' }. A windowed metric → the window
 * built from the STORED label; no stored label → `recorded: false` (the pill
 * prints "Window not recorded", dashed). `from` is `to` minus (days − 1), the
 * platform's own definition of "last N days" through `to`.
 */
export function periodFor(kind, { windowLabel = null, to = null } = {}) {
  if (!_isWindowKind(kind)) {
    return { kind: 'point', label: null, from: null, to: null, days: null, recorded: true, stored: null };
  }
  const days = windowDays(windowLabel);
  if (days == null) {
    return { kind: 'window', label: null, from: null, to: _str(to), days: null, recorded: false, stored: _str(windowLabel) };
  }
  let from = null;
  const w = parseWhen(to);
  if (w) {
    const t = Date.UTC(w.y, w.m - 1, w.d) - (days - 1) * 86_400_000;
    from = new Date(t).toISOString().slice(0, 10);
  }
  return {
    kind: 'window', label: 'Last ' + days + (days === 1 ? ' day' : ' days'),
    from, to: w ? String(to).slice(0, 10) : null, days, recorded: true, stored: _str(windowLabel),
  };
}

// ── as of ───────────────────────────────────────────────────────────────────

/**
 * gradeFor({ dataDate, now, expectedDays, stopped }) → 'fresh' | 'aging' |
 * 'stale' | 'stopped' | null.
 * Each collector's expected interval: within it → fresh; up to twice it →
 * getting old; beyond → stale. Collection that has ended → stopped (neutral).
 * No expected interval or no age → null: a grade is never claimed on no
 * evidence (the stamp then prints the date and age alone).
 */
export function gradeFor({ dataDate = null, now = null, expectedDays = null, stopped = false } = {}) {
  if (stopped) return 'stopped';
  const exp = toNumber(expectedDays);
  if (exp == null || exp <= 0 || now == null) return null;
  const age = daysApart(dataDate, now);
  if (age == null) return null;
  const g = regradeAgainstCadence({ gapDays: age, cadence: { days: exp * 2, dueSoonDays: exp } });
  return g === 'ok' ? 'fresh' : g === 'warn' ? 'aging' : g === 'error' ? 'stale' : null;
}

/** asOfFor(kind, {...}) → the passport `asOf` block. */
export function asOfFor(kind, {
  dataDate = null, capturedAt = null, now = null, expectedDays = null, lagNormalDays = null,
  stopped = false, stoppedDate = null, stoppedCause = null,
} = {}) {
  const date = _str(dataDate) || (capturedAt ? String(capturedAt) : null);
  return {
    basis: _isWindowKind(kind) || basisVerb(kind) === 'through' ? 'through' : 'moment',
    dataDate: date,
    capturedAt: _str(capturedAt),
    grade: gradeFor({ dataDate: date, now, expectedDays, stopped }),
    expectedDays: toNumber(expectedDays),
    lagNormalDays: toNumber(lagNormalDays),
    ageDays: now != null && date ? daysApart(date, now) : null,
    stoppedDate: _str(stoppedDate),
    stoppedCause: _str(stoppedCause),
  };
}

// ── exactness ───────────────────────────────────────────────────────────────

/**
 * The stored sources that actually STATE a precision (§1.1 "No mark does not
 * mean exact when precision is unknown"; w1bi fix 2026-09-25). The literal
 * 'unknown', null and '' state nothing, and 'og_likes' is not a precision at
 * all: it names Facebook's page-likes reading, a stand-in measure (its kind is
 * page_likes). In the clone DB 1,832 of 2,780 daily_snapshots rows carry
 * followers_source 'unknown', 399 carry none and 152 carry 'og_likes'.
 */
export const PRECISION_SOURCES = Object.freeze(['exact', 'graph', 'manual', 'rounded']);

/** sourceRecordsPrecision('exact') → true; 'unknown' · 'og_likes' · null · '' → false. */
export function sourceRecordsPrecision(source) {
  const s = _str(source);
  return !!s && PRECISION_SOURCES.indexOf(s.trim().toLowerCase()) >= 0;
}

// ── untagged readings that look display-rounded (w1f, 2026-09-25) ─────────
//
// A principled rule, not a platform list. The renderer twin of
// electron/v2/read-models/presentation/audience-change.js (displayRoundingStep
// / approxEvidence / approxReadingStep / markChangeExactness);
// tests/opt-w1f-u1f-rounded-readings.test.js and
// tests/opt-w1f-u1fi-display-step.test.js hold the two to one answer.
//   · DISPLAY STEPS. A platform prints a large count as "88.3K", "864.1K",
//     "842K", "1.2M" or "3M": the candidate steps are 100 (one decimal of K,
//     10,000 – 999,999), 1,000 (whole K, 10,000 and up), 100,000 (one decimal
//     of M) and 1,000,000 (whole M, both 1,000,000 and up). An untagged
//     value's inferred step is the LARGEST candidate it is a multiple of
//     (864,100 → 100; 842,000 → 1,000). w1f integration fix: the first cut
//     used "3 significant figures", which gave 864,100 a step of 1,000 and
//     never marked Elias Thorne's tiktok_2 (@mrsynthman) 864,100 / 864,200 ….
//   · EVIDENCE. An UNTAGGED reading (no source, '', or the legacy literal
//     'unknown' — none of them states a precision) at that step is marked ≈
//     (inferred: "looks rounded") only when the same series also holds
//     exact-tagged readings ('exact' / 'graph') that are NOT multiples of the
//     step: the collector demonstrably reads unit precision now. Elias Thorne's
//     TikTok read 88,300 … 88,100 untagged Apr–May 2026, then 'exact' 87,995,
//     87,981 … from May 25.
//   · The evidence is the series itself or its compact form approxEvidence()
//     → { offSteps }, so a caller holding only a window can pass evidence
//     computed from the FULL stored history.
// The stored data never changes: this is display and metadata only.
export const APPROX_MIN_VALUE = 10000;
const _EXACT_TAGS = Object.freeze(['exact', 'graph']);
// Largest first: the inferred step is the largest candidate that divides.
export const DISPLAY_STEPS = Object.freeze([
  Object.freeze({ step: 1000000, min: 1000000, max: Infinity }),
  Object.freeze({ step: 100000, min: 1000000, max: Infinity }),
  Object.freeze({ step: 1000, min: APPROX_MIN_VALUE, max: Infinity }),
  Object.freeze({ step: 100, min: APPROX_MIN_VALUE, max: 999999 }),
]);

/** displayRoundingStep(864100) → 100 · (842000) → 1000 · (1200000) → 100000 · (879981) → 0 · (9900) → 0. */
export function displayRoundingStep(value) {
  const n = toNumber(value);
  if (n == null) return 0;
  const a = Math.abs(n);
  if (a < APPROX_MIN_VALUE) return 0;
  for (const c of DISPLAY_STEPS) {
    if (a >= c.min && a <= c.max && a % c.step === 0) return c.step;
  }
  return 0;
}

function _untaggedSource(source) {
  if (source == null || typeof source !== 'string') return true;
  const t = source.trim().toLowerCase();
  return t === '' || t === 'unknown';
}

function _exactTagged(source) {
  return typeof source === 'string' && _EXACT_TAGS.indexOf(source.trim().toLowerCase()) >= 0;
}

/**
 * approxEvidence(series) → { offSteps: number[] }: the display steps at least
 * one exact-tagged reading of `series` [{ value, source }] is NOT a multiple
 * of. An evidence object passes through unchanged.
 */
export function approxEvidence(series) {
  if (series && !Array.isArray(series) && Array.isArray(series.offSteps)) return series;
  const off = new Set();
  for (const q of (Array.isArray(series) ? series : [])) {
    if (!q || !_exactTagged(q.source)) continue;
    const v = toNumber(q.value);
    if (v == null) continue;
    for (const c of DISPLAY_STEPS) if (v % c.step !== 0) off.add(c.step);
  }
  return { offSteps: DISPLAY_STEPS.map((c) => c.step).filter((s) => off.has(s)) };
}

/**
 * untaggedRoundedStep(value, source, evidence) → the inferred display step
 * (> 0) when this reading is an untagged, display-rounded one in a series that
 * also reads exact values off that step; else 0. `evidence`: the series
 * [{ value, source }] or approxEvidence() of it.
 */
export function untaggedRoundedStep(value, source, evidence) {
  if (!_untaggedSource(source)) return 0;
  const step = displayRoundingStep(value);
  if (!step) return 0;
  return approxEvidence(evidence).offSteps.indexOf(step) >= 0 ? step : 0;
}

/**
 * markUntaggedRounded(points, evidence = points) → a copy of `points` where
 * each untagged display-rounded reading carries its inferred `step` (so
 * usual.js Rule W treats the comparison as rounded, "≈") and
 * `inferredRounded: true`. Other points are returned as they were.
 */
export function markUntaggedRounded(points, evidence = points) {
  if (!Array.isArray(points)) return points;
  const ev = approxEvidence(evidence);
  return points.map((q) => {
    if (!q || typeof q !== 'object') return q;
    const st = untaggedRoundedStep(q.value, q.source, ev);
    if (!st) return q;
    const own = toNumber(q.step);
    return { ...q, step: own != null && own > st ? own : st, inferredRounded: true };
  });
}

/**
 * markChangeExactness(record, points, evidence = points) → a copy of an
 * audienceChange record (adapters/_shared/audience-change.js) with exactness
 * marked — the renderer twin of the main-side markChangeExactness:
 *   rounded — true when `from` or `to` is an approximate reading, so the
 *             headline prints "≈" and whole percents;
 *   fromStep / toStep — each end's inferred step (0 = not inferred);
 *   points[i].approx — true on each approximate reading.
 * The change, the family rule and every stored value are untouched. Callers:
 * adapters/_shared/audience-change.js platformAudienceChange and
 * adapters/trends-adapter.js (the `audience` record of each platform).
 */
export function markChangeExactness(record, points, evidence) {
  if (!record || typeof record !== 'object') return record;
  const own = (Array.isArray(points) ? points : []).filter((q) => q && toNumber(q.value) != null);
  const ev = approxEvidence(evidence != null ? evidence : own);
  const stepOf = (q) => (q ? untaggedRoundedStep(q.value, q.source, ev) : 0);
  const fromStep = record.ok ? stepOf(record.from) : 0;
  const toStep = record.ok ? stepOf(record.to) : 0;
  return {
    ...record,
    rounded: fromStep > 0 || toStep > 0,
    fromStep,
    toStep,
    points: (Array.isArray(record.points) ? record.points : []).map((q) => (stepOf(q) ? { ...q, approx: true } : q)),
  };
}

/** A known rounding policy (usual.js stepFor): 'exact' · 'k_display' · 'sig3' · a fixed step. */
function _roundingKnown(rounding) {
  if (rounding === 'exact' || rounding === 'k_display' || rounding === 'sig3') return true;
  const n = toNumber(rounding);
  return n != null && n > 0;
}

function _dayKey(d) {
  const w = parseWhen(d);
  return w ? w.y + '-' + String(w.m).padStart(2, '0') + '-' + String(w.d).padStart(2, '0') : null;
}

/**
 * precisionSinceFrom(rows) → the first day an account's stored readings
 * STATE a precision (the bound of "Precision not recorded before {date}"),
 * or null when no reading ever did. `rows`: the account's FULL stored history
 * for that platform key, [{ date, source }] in any order (the read model's
 * `SELECT snapshot_date, followers_source …`). A partial window cannot prove
 * that nothing earlier was recorded, so callers pass the whole history or
 * pass `precisionSince` themselves.
 */
export function precisionSinceFrom(rows) {
  let first = null;
  for (const r of Array.isArray(rows) ? rows : []) {
    if (!r || !sourceRecordsPrecision(r.source)) continue;
    const k = _dayKey(r.date);
    if (k && (first == null || k < first)) first = k;
  }
  return first;
}

/**
 * exactFor({ value, display, source, rounding, platform, sample, standin,
 *   inferred, reads, since }) → the passport `exact` block.
 *   mark 'rounded'  — the platform rounded it: a stored source of 'rounded',
 *                     a stored platform string ("13K"), or a known rounding
 *                     policy ('sig3' YouTube subscribers, 'k_display') whose
 *                     step at this value is above 1.
 *   mark 'partial'  — a sample of n out of a larger `of`.
 *   mark 'standin'  — the value stands in for one the platform did not give.
 *   mark null       — no mark. Exact ONLY when precision is recorded
 *                     (`precisionRecorded`): a stored source that states it
 *                     (PRECISION_SOURCES), a stored platform string, or a
 *                     known rounding policy. 'unknown', 'og_likes', null and
 *                     '' are NOT recorded: the value gets no "exact", and the
 *                     block head prints the exception (blockShared).
 * `since` — the first day this account's readings recorded a precision
 * (precisionSinceFrom), or null when none ever did.
 * `reads` — same-day reads from the DB ([{ n, at }]), for the About card's
 * "Two reads that day" line; kept only when two or more exist.
 */
export function exactFor({
  value = null, display = null, source = null, rounding = null, platform = null,
  sample = null, standin = false, inferred = false, reads = null, since = null,
  guessedStep = 0,
} = {}) {
  const src = _str(source);
  const disp = _str(display);
  let mark = null;
  let step = null;
  // `guessedStep` (w1f fix round, 2026-09-25): the step untaggedRoundedStep
  // INFERRED for an untagged reading. It marks the value ≈ ("looks rounded"),
  // but nothing about it was recorded, so it never sets precisionRecorded —
  // the block head keeps its "Precision not recorded" exception (§10).
  const guessed = toNumber(guessedStep) != null && Number(guessedStep) > 1 ? Number(guessedStep) : 0;
  let guessOnly = false;
  const policyStep = rounding != null ? stepFor(value, rounding) : 0;
  if (standin) {
    mark = 'standin';
  } else if (src === 'rounded' || (disp && /[KMB]\s*$/i.test(disp)) || policyStep > 1) {
    mark = 'rounded';
    step = policyStep > 1 ? policyStep : inferStep(value, { display: disp, platform });
  } else if (guessed) {
    mark = 'rounded';
    step = guessed;
    guessOnly = true;
  } else if (sample && toNumber(sample.n) != null && toNumber(sample.of) != null && Number(sample.n) < Number(sample.of)) {
    mark = 'partial';
  }
  const precisionRecorded = (mark === 'rounded' && !guessOnly) || sourceRecordsPrecision(src) || _roundingKnown(rounding) || !!disp;
  const readList = Array.isArray(reads)
    ? reads.filter((r) => r && toNumber(r.n) != null && _str(r.at)).map((r) => ({ n: Number(r.n), at: String(r.at) }))
    : [];
  return {
    mark,
    inferred: mark === 'rounded' ? (!!inferred || guessOnly) : false,
    step,
    sample: sample && typeof sample === 'object'
      ? { n: toNumber(sample.n), of: toNumber(sample.of), ceiling: toNumber(sample.ceiling) } : null,
    precisionRecorded,
    source: src,
    since: _dayKey(since),
    display: disp,
    reads: readList.length >= 2 ? readList.sort((a, b) => (a.at < b.at ? -1 : 1)) : [],
  };
}

/**
 * precisionGap(p) → the readings this passport PRINTS whose precision was
 * not recorded, or null when there are none:
 *   { dates: ['2026-08-10', …], since: '2026-08-11' | null, bound: date | null }
 * The readings: the value itself (when it carries no mark) and, when a change
 * is printed, the comparison's base reading. `bound` is `since` only when
 * every unrecorded reading falls BEFORE it — "Precision not recorded before
 * Aug 11" is then true; otherwise the bound is null and no date is claimed.
 */
export function precisionGap(p) {
  if (!p) return null;
  const dates = [];
  const x = p.exact || {};
  // An inferred ≈ (untaggedRoundedStep) is a guess, not a record: its reading
  // stays in the gap (w1f fix round).
  if (hasNumber(p) && (!x.mark || (x.mark === 'rounded' && x.inferred)) && !x.precisionRecorded) {
    const d = _dayKey(p.asOf && p.asOf.dataDate);
    dates.push(d);
  }
  const ck = compareKind(p);
  const c = p.compare;
  if (c && c.fromPrecision === false && c.from && (ck === 'up' || ck === 'down' || ck === 'same' || ck === 'unmeasurable')) {
    dates.push(_dayKey(c.from.date));
  }
  if (!dates.length) return null;
  const since = _dayKey(x.since);
  const bound = since && dates.every((d) => d != null && d < since) ? since : null;
  return { dates, since, bound };
}

// ── collector ───────────────────────────────────────────────────────────────

/**
 * collectorFor({ lane, method, scheduled, device, lastRun }) → the `collector`
 * block. The lane answers "does this update without anyone acting?" from the
 * SCHEDULE, not the reader method (§1.1): a scheduled run → auto; a
 * spreadsheet or CSV → import; anything a person has to open → team. With no
 * schedule fact, the method decides: the official API runs on the collector's
 * schedule (owner cadence ruling, 2026-09-01), everything else is the team.
 */
export function collectorFor({ lane = null, method = null, scheduled = null, device = null, lastRun = null } = {}) {
  const m = _str(method);
  let l = lane && COLLECTOR_LANES[lane] ? lane : null;
  if (!l) {
    if (m === 'spreadsheet' || m === 'csv') l = 'import';
    else if (scheduled === true) l = 'auto';
    else if (scheduled === false) l = 'team';
    else if (m === 'api') l = 'auto';
    else if (m) l = 'team';
  }
  return {
    lane: l,
    method: m && COLLECTOR_METHODS[m] ? m : null,
    device: _str(device),
    scheduled: scheduled == null ? null : !!scheduled,
    lastRun: lastRun && typeof lastRun === 'object'
      ? { at: _str(lastRun.at), outcome: _str(lastRun.outcome), detail: _str(lastRun.detail) } : null,
  };
}

// ── compare (Rule W) ────────────────────────────────────────────────────────

/**
 * compareFor(points, opts) → the passport `compare` block, from the ONE Rule W
 * (usual.js comparePassport) plus the fields the chip and card print:
 *   rounded, over, switch { date, reason, sinceSwitch }, usualText, ladder.
 * `points` [{ date, value, source, at, window, step }] of ONE series; opts are
 * usual.js opts ({ kind: 'audience'|'rolling'|'cumulative', rounding, endDate,
 * window, baseDate }) plus `platform` and `noun` for the words.
 * No points → null (the passport then has no comparison, and says nothing).
 */
/**
 * roundingOnlyInferred(pointsIn, marked, usual, opts) → true when the usual
 * week is "smaller than the rounding" (usual.allWithinStep) and every reading
 * in the usual's span that carries a step got it by inference
 * (markUntaggedRounded) — no recorded step, no known rounding policy.
 */
export function roundingOnlyInferred(pointsIn, marked, u, opts = {}) {
  if (!u || !u.ok || !u.allWithinStep || !(Number(u.step) > 0)) return false;
  if (opts && _roundingKnown(opts.rounding)) return false;
  const from = _dayKey(u.from);
  const to = _dayKey(u.to);
  let stepped = 0;
  for (let i = 0; i < marked.length; i += 1) {
    const q = marked[i];
    if (!q || toNumber(q.value) == null) continue;
    const d = _dayKey(q.date);
    if (!d || (from && d < from) || (to && d > to)) continue;
    const own = toNumber(pointsIn[i] && pointsIn[i].step);
    const src = typeof (pointsIn[i] && pointsIn[i].source) === 'string' ? pointsIn[i].source.trim().toLowerCase() : '';
    if ((own != null && own > 1) || src === 'rounded') return false;
    if (q.inferredRounded) stepped += 1;
  }
  return stepped > 0;
}

export function compareFor(pointsIn, opts = {}) {
  if (!Array.isArray(pointsIn) || !pointsIn.length) return null;
  // w1f: untagged display-rounded readings carry their inferred step, so a
  // change that starts or ends on one is "≈" (opts.series: the full history
  // the evidence is read from, when the caller has more than the window).
  // opts.series may be the stored series or approxEvidence() of it.
  const points = markUntaggedRounded(pointsIn, opts.series != null ? opts.series : pointsIn);
  const cp = comparePassport(points, opts);
  const jc = jumpCheck(points, opts);
  const c = jc.comparison;
  const u = jc.usual;
  // "Smaller than the rounding": whose rounding? Only the platform's when a
  // step was recorded; an inferred one is "the rounding these readings appear
  // to use" (usual.js renderer-only words, w1f integration).
  const roundingInferred = roundingOnlyInferred(pointsIn, points, u, opts);
  // usual.js hands back its own copy of the base reading; whether that reading
  // was marked by inference is read off the marked points (same date, value).
  const baseGuessed = !!(c.base && points.some((q) => q && q.inferredRounded
    && _dayKey(q.date) === _dayKey(c.base.date) && toNumber(q.value) === toNumber(c.base.value)));
  return {
    ...cp,
    rounded: !!c.rounded,
    over: !!c.over,
    gap: !!c.gap,
    smallBase: !!c.smallBase,
    seriesKind: c.kind,
    switch: c.switch ? {
      date: c.switch.date,
      reason: c.switch.reason,
      sinceSwitch: c.switch.sinceSwitch ? {
        from: { n: c.switch.sinceSwitch.from.value, date: c.switch.sinceSwitch.from.date },
        to: { n: c.switch.sinceSwitch.to.value, date: c.switch.sinceSwitch.to.date },
        delta: c.switch.sinceSwitch.change,
        days: c.switch.sinceSwitch.days,
      } : null,
    } : null,
    // The base reading of another measure (context only, when not comparable),
    // with that measure's noun when its stored source names it (Facebook's
    // page-likes reading, `og_likes`).
    otherBase: !c.ok && c.base ? {
      n: c.base.value, date: c.base.date, source: c.base.source || null,
      noun: (() => {
        const k = metricKindFor({ field: 'followers', platform: opts.platform, source: c.base.source });
        return k && METRIC_VOCAB[k] ? METRIC_VOCAB[k].noun : null;
      })(),
    } : null,
    // Rule W's own "at" (capture instants) for the two readings, when stored.
    fromAt: c.base && c.base.at ? c.base.at : null,
    toAt: c.new && c.new.at ? c.new.at : null,
    // Whether the base reading's stored source states a precision (the same
    // test as the value's own, exactFor): an 'unknown' / untagged / og_likes
    // base makes the printed change carry the block-head exception.
    // An inferred step (markUntaggedRounded, `inferredRounded`) is a guess
    // about an untagged reading, never a recorded precision (w1f fix round).
    fromPrecision: c.base
      ? sourceRecordsPrecision(c.base.source) || _roundingKnown(opts.rounding)
        || (!baseGuessed && (toNumber(c.base.step) ?? 0) > 1)
      : null,
    usualText: usualSentence(u, { platform: opts.platform, roundingInferred }),
    ladder: ladderPhrase(c, u, jc.judgement, { platform: opts.platform, roundingInferred }),
    usualOk: !!u.ok,
    usualStep: u.step || 0,
    allWithinStep: !!u.allWithinStep,
  };
}

// ── the passport ────────────────────────────────────────────────────────────

const _POST_TYPE_WORDS = Object.freeze({
  photo: 'photo', image: 'photo', picture: 'photo', carousel_album: 'carousel', carousel: 'carousel',
});

/**
 * storedZeroReason({ kind, platform, postType }) → { reason, detail } when a
 * STORED 0 is the platform's way of saying "not reported" (§4.2), else null.
 *   · Facebook views on a photo post → not_for_post_type.
 * Anything else: a 0 the platform reported is a real 0 and prints as 0.
 */
export function storedZeroReason({ kind = null, platform = null, postType = null } = {}) {
  const base = _base(platform);
  const t = _POST_TYPE_WORDS[String(postType || '').toLowerCase()] || null;
  if (base === 'facebook' && (kind === 'views' || kind === 'video_plays') && t === 'photo') {
    return { reason: 'not_for_post_type', detail: { platform: 'Facebook', type: 'photo' } };
  }
  return null;
}

/**
 * buildPassport(input) → the §4.1 passport for one value.
 *
 * input (all optional except what the value needs):
 *   kind | field, platform, platformKey, accountKey, accountId, corrected, handle, persona, artist,
 *   scope ('account'|'persona'|'artist'), noun (overrides the vocabulary noun,
 *   for ratio/average), value, display, source, rounding, windowLabel,
 *   dataDate, capturedAt, now, expectedDays, lagNormalDays, stopped,
 *   stoppedDate, stoppedCause, sample, standin, inferred, reads,
 *   lane, method, scheduled, device, lastRun,
 *   points + compareOpts (Rule W) or compare (a ready compare block),
 *   context, corrections, refresh, links, absentReason, absentDetail, postType,
 *   precisionSince (the first day this account's stored readings stated a
 *   precision — precisionSinceFrom over its full history — or null).
 *
 * absentReason, when it is a known reason, makes the value absent even when
 * the stored value is 0 (§4.2: a stored 0 can mean "not reported").
 */
export function buildPassport(input = {}) {
  const i = input || {};
  const kind = metricKindFor({
    kind: i.kind, field: i.field, platform: i.platform || i.platformKey, source: i.source, windowLabel: i.windowLabel,
  });
  const vocab = kind ? METRIC_VOCAB[kind] : null;
  // §4.2 absent is not zero: a caller-supplied absent reason (or a stored 0
  // the platform uses for "not reported", storedZeroReason) makes the value
  // absent EVEN WHEN the stored value is 0. The stored 0 is never printed.
  const raw = isTypedNull(i.value) ? null : toNumber(i.value);
  const autoReason = raw === 0 && !i.absentReason
    ? storedZeroReason({ kind, platform: i.platform || i.platformKey, postType: i.postType })
    : null;
  const givenReason = i.absentReason && Object.prototype.hasOwnProperty.call(ABSENT_REASONS, i.absentReason)
    ? i.absentReason : null;
  const n = givenReason || autoReason ? null : raw;
  const period = periodFor(kind, { windowLabel: i.windowLabel, to: i.dataDate });
  const asOf = asOfFor(kind, {
    dataDate: i.dataDate, capturedAt: i.capturedAt, now: i.now, expectedDays: i.expectedDays,
    lagNormalDays: i.lagNormalDays, stopped: i.stopped, stoppedDate: i.stoppedDate, stoppedCause: i.stoppedCause,
  });
  // w1f: an untagged reading that looks display-rounded in a series with
  // exact readings off its step is ≈, inferred ("looks rounded"). The
  // evidence is `series` (the full stored history) or, failing that, `points`.
  const evidence = i.series != null ? i.series : (Array.isArray(i.points) ? i.points : null);
  const inferredStep = n != null && !i.standin && evidence ? untaggedRoundedStep(n, i.source, evidence) : 0;
  const exact = exactFor({
    value: n, display: i.display, source: i.source, rounding: i.rounding, platform: i.platform,
    sample: i.sample, standin: i.standin, inferred: i.inferred, reads: i.reads, since: i.precisionSince,
    guessedStep: inferredStep,
  });
  let absent = null;
  if (n == null) {
    const tn = isTypedNull(i.value) ? i.value : null;
    const reason = givenReason || (autoReason && autoReason.reason) || (tn && tn.reason) || null;
    absent = {
      reason: reason && Object.prototype.hasOwnProperty.call(ABSENT_REASONS, reason) ? reason : null,
      detail: i.absentDetail || (autoReason && autoReason.detail) || (tn && tn.detail) || null,
    };
  }
  let compare = null;
  if (i.compare && typeof i.compare === 'object') compare = i.compare;
  else if (Array.isArray(i.points) && i.points.length) {
    compare = compareFor(i.points, {
      kind: vocab && vocab.series ? vocab.series : 'audience',
      rounding: i.rounding || null,
      window: i.windowLabel || null,
      platform: i.platform,
      ...(i.series != null ? { series: i.series } : {}),
      ...(i.compareOpts || {}),
    });
  }
  const base = _base(i.platform || i.platformKey);
  return {
    metric: {
      kind,
      noun: _str(i.noun) || (vocab ? vocab.noun : null),
      label: _str(i.label) || (vocab ? vocab.label : null),
    },
    // D18: the displayed single cell carries an active value correction.
    ...(i.corrected === true ? { corrected: true } : {}),
    whose: {
      platform: base || null,
      platformKey: _str(i.platformKey) || _str(i.platform),
      // The owning artist account (a UUID) when it is not the artist on screen;
      // accountKey keeps its older meaning (a platform-account key).
      ...(_str(i.accountId) ? { accountId: _str(i.accountId) } : {}),
      accountKey: _str(i.accountKey),
      handle: _str(i.handle),
      persona: _str(i.persona),
      artist: _str(i.artist),
      // fix16 corrections-r1-2: 'playlist' (a playlist's own followers on the
      // Playlists ladder) is kept, so correctableCell refuses it.
      scope: i.scope === 'persona' || i.scope === 'artist' || i.scope === 'playlist' ? i.scope : 'account',
    },
    value: { n, display: exact.display },
    period,
    asOf,
    exact,
    compare,
    collector: collectorFor({ lane: i.lane, method: i.method, scheduled: i.scheduled, device: i.device, lastRun: i.lastRun }),
    absent,
    context: i.context || null,
    corrections: Array.isArray(i.corrections) ? i.corrections : [],
    refresh: i.refresh || null,
    links: i.links || null,
  };
}

// ── derived text (plain; the components escape and style it) ────────────────

/**
 * whatText(p) → the About card's "What it is" sentence. For a windowed metric
 * the day count comes ONLY from the stored window (period.days); a window that
 * was not recorded gets the sentence with no day count, so the card never says
 * "28 days" beside "Window not recorded" (fix round 2026-09-25).
 */
export function whatText(p) {
  const kind = p && p.metric ? p.metric.kind : null;
  const v = kind ? METRIC_VOCAB[kind] : null;
  if (!v) return null;
  if (!_isWindowKind(kind)) return v.what;
  const per = p.period || {};
  const days = per.kind === 'window' && per.recorded ? toNumber(per.days) : null;
  if (days == null) return METRIC_VOCAB.monthly_listeners.what;
  return /\b\d+ days\b/.test(v.what) ? v.what.replace(/\b\d+ days\b/, days + ' days') : v.what;
}

/** hasNumber(p) → true when the passport carries a real value. */
export function hasNumber(p) {
  return !!(p && p.value && toNumber(p.value.n) != null);
}

/**
 * valueText(p, { compact }) → the value as printed: "36,802" · "≈ 6,720" is
 * NOT produced here (the mark is a separate SVG); this is the digits only.
 * A platform string ("13K") wins for a rounded value when one was stored.
 */
export function valueText(p) {
  if (!hasNumber(p)) return null;
  if (p.exact && p.exact.mark === 'rounded' && p.exact.display) return p.exact.display;
  return fmtCount(p.value.n);
}

/** unitWord(p) → the plural or singular noun for the value. */
export function unitWord(p) {
  if (!p || !p.metric) return null;
  const v = METRIC_VOCAB[p.metric.kind];
  if (hasNumber(p) && Math.abs(p.value.n) === 1 && v) return v.one;
  return p.metric.noun;
}

/** asOfText(p, { withAge, now }) → "as of Sep 21" · "through Sep 20 · 4 days ago". */
export function asOfText(p, { withAge = false, now = null } = {}) {
  if (!p || !p.asOf || !parseWhen(p.asOf.dataDate)) return null;
  const verb = p.asOf.basis === 'through' ? 'through' : 'as of';
  let s = verb + ' ' + fmtDay(p.asOf.dataDate, now ? { now } : {});
  if (withAge && now) {
    const w = fmtAgeWords(p.asOf.dataDate, { now });
    if (w) s += ' · ' + w;
  }
  return s;
}

/** windowText(p) → "Aug 24 – Sep 20" for a recorded window, else null. */
export function windowText(p, { now = null } = {}) {
  if (!p || !p.period || p.period.kind !== 'window' || !p.period.recorded || !p.period.from || !p.period.to) return null;
  return fmtWindow(p.period.from, p.period.to, now ? { now } : {});
}

/**
 * compareKind(p) → the deltaChip state:
 *   'up' · 'down' · 'same' (both exact and equal) · 'unmeasurable' (within
 *   rounding) · 'not_comparable' (measure / method / window changed) ·
 *   'too_new' (no base reading ≥ 6 days back) · null (no comparison asked).
 */
export function compareKind(p) {
  const c = p && p.compare;
  if (!c) return null;
  if (c.reason === 'source_changed' || c.reason === 'method_seam' || c.reason === 'window_changed') return 'not_comparable';
  if (c.reason === 'too_little_history') return 'too_new';
  // sameSource:false with no reason code is a source mismatch, never "too
  // new" (fix round 2026-09-25).
  if (c.sameSource === false) return 'not_comparable';
  if (c.reason === 'within_rounding') return 'unmeasurable';
  const d = toNumber(c.delta);
  if (d == null) return 'too_new';
  if (d === 0) return c.rounded ? 'unmeasurable' : 'same';
  return d > 0 ? 'up' : 'down';
}

/**
 * isMaterial(p) → colour is allowed on the change (§4.4): only when the move
 * is unusual, and never on a rolling gauge.
 */
export function isMaterial(p) {
  const c = p && p.compare;
  if (!c || c.unusual !== true) return false;
  return !(c.seriesKind === 'rolling' || (p.metric && _isWindowKind(p.metric.kind)));
}

/**
 * changeParts(p, { basis }) → the plain parts of a change:
 *   { kind, value: "+8,851", pct: "+31.7%", basis: "vs 27,951 · Sep 14",
 *     over: "over 21 days (about +103 a week)" | null, gap: bool, words }
 * `words` is the whole change as one line (screen-reader and copy form).
 * Small-base rule: a base under 100 prints the base, not a percent.
 * A change between rounded values: "≈ +460" and a whole "≈ +7%".
 */
export function changeParts(p, { now = null } = {}) {
  const kind = compareKind(p);
  if (!kind) return null;
  const c = p.compare;
  const o = now ? { now } : {};
  const out = { kind, value: null, pct: null, basis: null, over: null, overLead: null, gap: !!c.gap, words: null, since: null };
  if (kind === 'not_comparable') {
    const date = c.switchDate || (c.switch && c.switch.date) || null;
    out.words = 'Not comparable: measure changed' + (date ? ' ' + fmtDay(date, o) : '');
    const ss = c.switch && c.switch.sinceSwitch;
    if (ss && p.metric && p.metric.noun) {
      out.since = fmtSigned(ss.delta) + ' vs ' + fmtDay(ss.from.date, o) + ' (first reading as ' + p.metric.noun + ')';
    }
    return out;
  }
  if (kind === 'too_new') {
    out.words = 'Not enough history yet';
    return out;
  }
  const base = c.from ? 'vs ' + fmtCount(c.from.n) + ' · ' + fmtDay(c.from.date, o) : null;
  out.basis = base;
  if (kind === 'unmeasurable') {
    out.words = 'No measurable change' + (base ? ' ' + base : '');
    return out;
  }
  if (kind === 'same') {
    out.words = 'No change' + (base ? ' ' + base : '');
    return out;
  }
  const approx = c.rounded ? APPROX + THIN : '';
  out.value = approx + fmtSigned(c.delta);
  const small = c.from && Math.abs(toNumber(c.from.n) ?? 0) < 100;
  if (!small && toNumber(c.pct) != null) out.pct = fmtPct(c.pct, { signed: true, rounded: !!c.rounded });
  if (c.over && toNumber(c.days) != null && toNumber(c.perWeek) != null) {
    out.over = 'over ' + c.days + ' days (about ' + fmtSigned(Math.round(c.perWeek)) + ' a week)';
    // The same phrase opening a sentence (the About card), written out so no
    // display string is ever case-mapped (§4.8 uppercase ban).
    out.overLead = 'Over ' + c.days + ' days, about ' + fmtSigned(Math.round(c.perWeek)) + ' a week';
  }
  out.words = [out.value, out.pct ? '(' + out.pct + ')' : null, base, out.over, out.gap ? '(gap)' : null]
    .filter(Boolean).join(' ');
  return out;
}

/**
 * _spell(date, nowYear) → "September 21", with the year when it is not the
 * current one — or when the current year is not known (no `now` reached the
 * passport), because a bare month and day would claim this year (w1bi).
 */
function _spell(date, nowYear = null) {
  const w = parseWhen(date);
  if (!w) return null;
  return FULL_MONTHS[w.m - 1] + ' ' + w.d + (nowYear === w.y ? '' : ', ' + w.y);
}

/** The current year as the passport knows it: its data date plus its age. */
function _nowYear(p) {
  const w = p && p.asOf ? parseWhen(p.asOf.dataDate) : null;
  const age = p && p.asOf ? toNumber(p.asOf.ageDays) : null;
  if (!w || age == null) return null;
  return new Date(Date.UTC(w.y, w.m - 1, w.d) + age * 86_400_000).getUTCFullYear();
}

function _spellNumber(text) {
  return String(text).replace(new RegExp(MINUS, 'g'), 'minus ').replace(/%/g, ' percent');
}

/**
 * sentencePassport(p) → the one-sentence passport: the accessible name of a
 * `.pp-num`, the ⌘C text, and the form any value carries when it leaves its
 * block (export, Present, menu bar). Dates are spelled out.
 *   "36,802 Instagram followers, @eliasthornemusic, exact, as of September 21.
 *    Up 8,851, 31.7 percent, since September 14. Unusual."
 */
export function sentencePassport(p) {
  if (!p) return '';
  const plat = p.whose && p.whose.platform ? platformName(p.whose.platform) : null;
  const noun = unitWord(p) || '';
  const head = [];
  if (hasNumber(p)) {
    const mark = p.exact && p.exact.mark;
    const prefix = mark === 'rounded' ? 'about ' : '';
    head.push(prefix + valueText(p) + ' ' + [plat, noun].filter(Boolean).join(' '));
  } else {
    const why = p.absent && p.absent.reason ? ABSENT_REASONS[p.absent.reason].full(p.absent.detail || {}) : 'no value';
    head.push([plat, noun].filter(Boolean).join(' ') + ': ' + why);
  }
  if (p.whose && p.whose.handle) head.push(p.whose.handle);
  if (hasNumber(p) && p.exact) {
    // An inferred mark is a reading of the value, not the platform's word (w1f).
    if (p.exact.mark === 'rounded') head.push(p.exact.inferred ? 'looks rounded' : (plat || 'the platform') + ' rounded it');
    else if (p.exact.mark === 'partial') head.push('a partial sample');
    else if (p.exact.mark === 'standin') head.push('a stand-in value');
    else if (p.exact.precisionRecorded) head.push('exact');
    // Unknown precision is SAID, never implied: the block-head exception
    // does not travel with a value that leaves its block (§1.1).
    else head.push('precision not recorded');
  }
  if (p.period && p.period.kind === 'window') {
    head.push(p.period.recorded && p.period.days ? 'last ' + p.period.days + ' days' : 'window not recorded');
  }
  const ny = _nowYear(p);
  const d = p.asOf && _spell(p.asOf.dataDate, ny);
  if (d) head.push((p.asOf.basis === 'through' ? 'through ' : 'as of ') + d);
  let s = head.join(', ') + '.';
  const ch = changeParts(p);
  if (ch) {
    if (ch.kind === 'up' || ch.kind === 'down') {
      const since = p.compare.from ? _spell(p.compare.from.date, ny) : null;
      const mag = fmtCount(Math.abs(p.compare.delta));
      s += ' ' + (ch.kind === 'up' ? 'Up ' : 'Down ') + (p.compare.rounded ? 'about ' : '') + mag
        + (ch.pct ? ', ' + _spellNumber(ch.pct.replace(/^[\u2248\s\u2009+\u2212-]+/, '')) : '')
        + (since ? ', since ' + since : '') + '.';
      if (p.compare.unusual === true) s += ' Unusual.';
    } else {
      // The glance form's "vs 88,100 · May 11" reads "vs 88,100 on May 11"
      // in a sentence (w1f fix round 2026-09-25: the old '·' → ',' swap left
      // "vs 88,100 , May 11."). The dot only ever separates a count from its
      // date here (changeParts `basis`).
      s += ' ' + ch.words.replace(/\s*·\s*/g, ' on ') + '.';
    }
  }
  return s.replace(/\s+/g, ' ').trim();
}

// ── the block-head one-line rule (§1.1) ─────────────────────────────────────

/**
 * blockShared(passports, { now, scopeText }) → the fields a block prints ONCE:
 *   { fields: [≤ 3 strings], shared: { compare, asOf, window }, exceptions }
 * Shared fields, in order: the window or the comparison, the as-of stamp
 * (block heads always print the age), the scope. A field is shared only when
 * EVERY passport in the block has it equal; a passport that differs keeps its
 * own stamp (`exceptions[i]` lists which fields it must print itself).
 * Exceptions are computed by comparing passports, never hand-written.
 * Unknown precision on any printed reading adds ONE note (precisionNote):
 * "Precision not recorded before Aug 11" — the date is the first day that
 * account's readings recorded a precision, and only when every unrecorded
 * reading falls before it — or "Precision not recorded" when there never was
 * one. When only some passports are affected, the note names them.
 */
export function blockShared(passports, { now = null, scopeText = null } = {}) {
  const list = (Array.isArray(passports) ? passports : []).filter(Boolean);
  const out = { fields: [], shared: { compare: null, asOf: null, window: null }, exceptions: list.map(() => []), notes: [] };
  if (!list.length) return out;
  const o = now ? { now } : {};
  const key = (fn) => list.map(fn);
  const allEqual = (arr) => arr.every((x) => x != null && x === arr[0]);

  // window (windowed metrics) or comparison basis (everything else)
  const wins = key((p) => (p.period && p.period.kind === 'window' ? (p.period.recorded ? p.period.label : 'unrecorded') : null));
  if (allEqual(wins) && wins[0] !== 'unrecorded') {
    out.shared.window = wins[0];
  }
  // The comparison is shared across the passports that HAVE one (a "not
  // comparable" or "too new" passport prints its own words either way and
  // never blocks the head); any passport compared over other dates is an
  // exception and prints its own basis.
  const cmps = key((p) => (p.compare && p.compare.sameSource && p.compare.from && p.compare.to
    ? p.compare.from.date + '>' + p.compare.to.date : null));
  const withCmp = cmps.filter((x) => x != null);
  const counts = new Map();
  for (const k of withCmp) counts.set(k, (counts.get(k) || 0) + 1);
  let top = null;
  for (const [k, n] of counts) if (top == null || n > counts.get(top)) top = k;
  if (top != null && counts.get(top) === withCmp.length) {
    const c = list[cmps.indexOf(top)].compare;
    const days = daysApart(c.from.date, c.to.date);
    out.shared.compare = fmtDay(c.from.date, o) + ' → ' + fmtDay(c.to.date, o)
      + (days != null ? ' · ' + (days === 1 ? '1 day' : days + ' days') : '');
    out.fields.push(out.shared.compare);
  } else {
    cmps.forEach((k, idx) => { if (k != null) out.exceptions[idx].push('compare'); });
  }
  const asofs = key((p) => (p.asOf && parseWhen(p.asOf.dataDate) ? p.asOf.basis + '|' + String(p.asOf.dataDate).slice(0, 10) : null));
  if (allEqual(asofs)) {
    out.shared.asOf = asOfText(list[0], { withAge: true, now });
    out.fields.push(out.shared.asOf);
  } else {
    list.forEach((p, idx) => { if (p.asOf && p.asOf.dataDate) out.exceptions[idx].push('asOf'); });
  }
  if (scopeText && out.fields.length < 3) out.fields.push(String(scopeText));
  const pn = precisionNote(list, { now });
  if (pn) out.notes.push(pn);
  out.fields = out.fields.slice(0, 3);
  return out;
}

function _joinAnd(items) {
  if (items.length <= 1) return items.join('');
  return items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
}

/**
 * precisionNote(passports, { now }) → the block-head exception for unknown
 * precision (§1.1, §4.7 exactMark), or null when every printed reading has a
 * recorded precision.
 *   every passport affected, one bound  "Precision not recorded before Aug 11"
 *   every passport affected, never      "Precision not recorded"
 *   some affected                       "Precision not recorded for Instagram
 *                                        before Aug 11 and for YouTube"
 */
export function precisionNote(passports, { now = null } = {}) {
  const list = (Array.isArray(passports) ? passports : []).filter(Boolean);
  const gaps = list.map((p) => ({ p, g: precisionGap(p) })).filter((x) => x.g);
  if (!gaps.length) return null;
  const o = now ? { now } : {};
  const day = (d) => fmtDay(d, o);
  const groups = new Map();
  for (const { p, g } of gaps) {
    const k = g.bound || '';
    if (!groups.has(k)) groups.set(k, []);
    const name = platformName(p.whose && p.whose.platform) || (p.metric && p.metric.label) || null;
    const names = groups.get(k);
    if (name && names.indexOf(name) < 0) names.push(name);
  }
  if (gaps.length === list.length && groups.size === 1) {
    const [bound] = groups.keys();
    return 'Precision not recorded' + (bound ? ' before ' + day(bound) : '');
  }
  const parts = [];
  for (const [bound, names] of groups) {
    parts.push((names.length ? 'for ' + _joinAnd(names) : 'for some readings') + (bound ? ' before ' + day(bound) : ''));
  }
  return 'Precision not recorded ' + _joinAnd(parts);
}

/**
 * legendText(p) → the chart-legend passport: noun, account and period.
 *   "Instagram followers · @eliasthornemusic · Sep 14 → Sep 21"
 */
export function legendText(p, { now = null } = {}) {
  if (!p) return '';
  const plat = p.whose && p.whose.platform ? platformName(p.whose.platform) : null;
  const parts = [[plat, p.metric && p.metric.noun].filter(Boolean).join(' ')];
  if (p.whose && p.whose.handle) parts.push(p.whose.handle);
  const w = windowText(p, { now });
  if (w) parts.push(w);
  else if (p.compare && p.compare.from && p.compare.to) {
    parts.push(fmtDay(p.compare.from.date, now ? { now } : {}) + ' → ' + fmtDay(p.compare.to.date, now ? { now } : {}));
  } else {
    const a = asOfText(p, { now });
    if (a) parts.push(a);
  }
  return parts.filter(Boolean).join(' · ');
}

/**
 * compareSentence(p, { now }) → the change against the base reading as one
 * plain sentence, for the About card's "Compared with" row (moved out of the
 * lede, w1bi 2026-09-25): "8,851 more than the reading on Sep 14." ·
 * "About 460 more than the reading on Sep 14." Null when no change is printed.
 */
export function compareSentence(p, { now = null } = {}) {
  const ch = changeParts(p, { now });
  if (!ch || (ch.kind !== 'up' && ch.kind !== 'down') || !p.compare.from) return null;
  const o = now ? { now } : {};
  const mag = fmtCount(Math.abs(p.compare.delta));
  return (p.compare.rounded ? 'About ' : '') + mag + (ch.kind === 'up' ? ' more' : ' fewer')
    + ' than the reading on ' + fmtDay(p.compare.from.date, o) + '.';
}

/**
 * aboutLede(p, { now }) → the About card's ONE deterministic sentence (§4.7),
 * built only from passport fields:
 *   "Instagram showed 36,802 followers when the app read it on Sep 21 at 4:01 PM."
 * The change is not part of it: the "Compared with" row states it
 * (compareSentence), and a measure change is that row's main line.
 */
export function aboutLede(p, { now = null } = {}) {
  if (!p) return '';
  const o = now ? { now } : {};
  const plat = p.whose && p.whose.platform ? platformName(p.whose.platform) : 'The platform';
  if (!hasNumber(p)) {
    const why = p.absent && p.absent.reason ? ABSENT_REASONS[p.absent.reason].full(p.absent.detail || {}) : null;
    return 'No value' + (why ? ': ' + why + '.' : '.');
  }
  const noun = unitWord(p);
  const mark = p.exact && p.exact.mark;
  const shown = (mark === 'rounded' ? 'about ' : '') + valueText(p);
  let when = null;
  // The capture moment speaks for the reading only when it is the same day as
  // the reading's date. A row captured on another day (a backfill: the clone
  // DB's 'unknown' rows dated May 18 were written May 25) is stated by its
  // own date, never as "when the app read it" (w1bi 2026-09-25).
  const cap = p.asOf && p.asOf.capturedAt;
  const sameDay = !!(cap && p.asOf.dataDate && _dayKey(cap) === _dayKey(p.asOf.dataDate));
  const backfilled = !!(cap && p.asOf.dataDate && !sameDay);
  const at = p.asOf && (backfilled ? p.asOf.dataDate : cap || p.asOf.dataDate);
  const w = parseWhen(at);
  if (w) {
    const day = fmtDay(at, o);
    if (!w.dayOnly && p.asOf.basis !== 'through') {
      const h12 = w.hh % 12 === 0 ? 12 : w.hh % 12;
      when = 'on ' + day + ' at ' + h12 + ':' + String(w.mm).padStart(2, '0') + (w.hh < 12 ? ' AM' : ' PM');
    } else {
      when = 'on ' + day;
    }
  }
  let s;
  if (p.period && p.period.kind === 'window') {
    s = plat + ' reported ' + shown + ' ' + noun
      + (p.period.recorded && p.period.days ? ' for the last ' + p.period.days + ' days' : '')
      + (p.asOf && p.asOf.dataDate ? ' through ' + fmtDay(p.asOf.dataDate, o) : '') + '.';
  } else {
    s = plat + ' showed ' + shown + ' ' + noun
      + (when ? (backfilled ? ' ' + when : ' when the app read it ' + when) : '') + '.';
  }
  return s;
}

// ── the jump card model (§4.5) ──────────────────────────────────────────────

/**
 * jumpModel({ passport, points, posts, compareOpts, platform }) → the model
 * `components/jump-card.js` renders, or null when the newest hop is not a
 * jump (usual.js jumpCheck decides; a rolling gauge never jumps).
 *   headline   "Unusual jump: +8,851 in the week to Sep 21 (a usual week is about +18)"
 *   shareText  "96% of the change over the last 90 days came between these two readings."
 *   timing     { lead, baseRateText, caveat } — K23, timing only, never causal
 *   posts      the posts published between the two readings (by instant), each
 *              { id, date, typeWord, caption, cover, figure } — `cover` and
 *              `figure` ({ n, noun, asOf }) are taken from the caller's post
 *              records by id, never computed here.
 * `posts` input: [{ id, publishedAt | published_at, type | post_type, caption,
 * cover, figure }] for the SAME account.
 */
export function jumpModel({ passport = null, points = [], posts = [], compareOpts = {}, platform = null } = {}) {
  const plat = platform || (passport && passport.whose && passport.whose.platform) || null;
  const kind = passport && passport.metric && METRIC_VOCAB[passport.metric.kind]
    ? METRIC_VOCAB[passport.metric.kind].series || 'audience' : 'audience';
  const opts = { kind, platform: plat, ...compareOpts };
  // w1f integration: the same inferred-rounding marks compareFor reads, so
  // the jump headline says "≈" and whose rounding it is the same way.
  const pointsIn = Array.isArray(points) ? points : [];
  const marked = markUntaggedRounded(pointsIn, opts.series != null ? opts.series : pointsIn);
  const jc = jumpCheck(marked, opts);
  const roundingInferred = roundingOnlyInferred(pointsIn, marked, jc.usual, opts);
  const words = jumpWords(jc, { platform: plat, roundingInferred });
  if (!words) return null;
  const tn = timingNote(points, posts, jc.usual, opts);
  const byId = new Map((Array.isArray(posts) ? posts : []).filter((x) => x && x.id != null).map((x) => [String(x.id), x]));
  const list = (tn.posts || []).map((x) => {
    const src = byId.get(String(x.id)) || {};
    return {
      id: x.id, date: x.date, publishedAt: x.publishedAt, typeWord: x.typeWord, caption: x.caption,
      cover: _str(src.cover), figure: src.figure && typeof src.figure === 'object' ? src.figure : null,
    };
  });
  return {
    passport,
    headline: words.headline,
    share: words.share,
    shareText: words.shareText,
    interval: tn.interval || (jc.comparison.base && jc.comparison.new
      ? { from: jc.comparison.base.date, to: jc.comparison.new.date, days: jc.comparison.days } : null),
    timing: tn.ok ? { lead: tn.lead, baseRateText: tn.baseRateText, caveat: tn.parts ? tn.parts.caveat : null } : null,
    posts: list,
    undatedPosts: tn.undated || 0,
  };
}
