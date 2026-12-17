'use strict';

// presentation/audience-change.js — THE audience-change primitive
// (optimize-16 wave 0, unit 0.3, 2026-09-25).
//
// One definition of "how much did this account's audience move", shared by the
// dashboard cards (and through them the menu bar), Today, Audience, Roster,
// Report and Sheets. The renderer twin lives at
// renderer/social/adapters/_shared/audience-change.js and must stay
// behaviour-identical; tests/opt-w0-3-audience-change-parity.test.js runs both
// over the same fixtures and fails when one side changes alone.
//
// THE RULES
//  1. The measure is NAMED. A change is always a change IN something:
//     followers, subscribers, monthly listeners or listeners. A monthly-listener
//     gauge is never labelled followers (Delia Marsh's Spotify "+310 followers"
//     was monthly listeners 12,504 → 12,814; her followers moved +17).
//  2. Same source FAMILY. A change is measured only between two readings of
//     the same source family (sourceFamily). No rank equivalence: Elias
//     Thorne's Facebook `og_likes` 13,520 (Sep 14) → `exact` 15,845 (Sep 21) is
//     a change of instrument, never +2,325 growth.
//  3. One family rule, everywhere (main and renderer, Audience's chainedIndex,
//     and presentation/usual.js, unit 0.12). DECIDED 2026-09-25 (optimize-16
//     w0bi; DATA-BLUEPRINT F1 "stamping began is not a source change"): an
//     UNTAGGED live capture (null / empty / non-string / no key) and 'exact'
//     are ONE family, 'captured' — the collectors began stamping 'exact' on
//     the same integer they always read (Elias Thorne's Instagram: 27,876
//     'exact' Aug 11, 27,944 untagged Aug 18 is one instrument). Every other
//     recorded tag is its own family. An untagged reading is NOT read as
//     'rounded' (the dashboard's old rank rule did that). The literal
//     'unknown' is a RECORDED label — the legacy pre-v2 store wrote it — and
//     stays its own family: Elias Thorne's YouTube @themrsynthmanofficial read
//     3,000 under 'unknown' (May 18) and 13,900 untagged (May 28), a 5x change
//     of pipeline, not growth. A result point still reports its raw recorded
//     tag (sourceKey); only the comparison uses the family.
//     THE RUN (familyRun; the measure run of usual.js): walking back from the
//     latest reading, a reading of another family sitting between two of the
//     latest family's readings (one 'rounded' read, a weekly 'unknown'
//     backfill row) is an interleaved stray and is skipped; the run ENDS where
//     other-family readings fill more than RUN_BREAK_DAYS (14) days — the
//     instrument was replaced and came back. Elias Thorne's Facebook read 13,000
//     untagged (Apr 21 – May 12), then 'rounded' and 'og_likes' for four
//     months, then 'exact' 15,845 (Sep 21): the untagged April readings are
//     NOT the same run as Sep 21, so no "+2,845" is ever measured across them.
//  4. A missing reading stays missing. A null / non-finite value is dropped,
//     never read as 0.
//  5. Dates come from the captures. The window ends on the newest reading, never
//     on the wall clock.
//  6. Steps are flagged. When most of a window's change lands inside one week
//     (Elias's Instagram 27,951 → 36,802 between Sep 14 and Sep 21), the result
//     carries `step` so the headline can say so instead of implying a trend.
//
// Pure: no DB, no DOM, no clock.

const DAY_MS = 86400000;

// Named measures. `noun` is the plural used in every label.
const MEASURES = Object.freeze({
  followers: Object.freeze({ key: 'followers', noun: 'followers', one: 'follower' }),
  subscribers: Object.freeze({ key: 'subscribers', noun: 'subscribers', one: 'subscriber' }),
  monthly_listeners: Object.freeze({ key: 'monthly_listeners', noun: 'monthly listeners', one: 'monthly listener' }),
  listeners: Object.freeze({ key: 'listeners', noun: 'listeners', one: 'listener' }),
});


// Step rule: the largest move between two same-source readings at most
// STEP_WEEK_DAYS apart is a step when ALL of these hold:
//   · it goes the same direction as the window's net change;
//   · it carries between STEP_SHARE and STEP_MAX_SHARE of that net change —
//     "one week carries most of the change". A week that moved 4-10x the net
//     change and then reversed is gauge noise, not a step (fix round
//     2026-09-25: Delia Marsh's Spotify monthly listeners were -61 net Oct 2025
//     → Sep 2026 with one -622 week; Elias Thorne's +1,882 net held a +7,434
//     week. Neither is a step);
//   · it HELD: the latest reading keeps at least STEP_HOLD of the step above
//     the reading the step started from (no later reversal);
//   · it is at least STEP_MIN_FRACTION of the baseline reading.
// Only judged when the window spans more than a week (a one-week window IS its
// own step) and holds three or more readings.
const STEP_WEEK_DAYS = 7;
const STEP_SHARE = 0.5;
const STEP_MAX_SHARE = 1.5;
const STEP_HOLD = 0.5;
const STEP_MIN_FRACTION = 0.01;

// The run rule (rule 3): other-family readings filling more than this many
// days end the latest family's run (usual.js USUAL_RULES.HOP_MAX_DAYS).
const RUN_BREAK_DAYS = 14;

const BASES_SUBSCRIBERS = new Set(['youtube', 'youtubemusic']);
const STREAMING_BASES = new Set(['spotify', 'applemusic', 'apple', 'pandora', 'amazon']);

function _base(b) {
  return String(b || '').toLowerCase().replace(/_\d+$/, '');
}

/**
 * measureFor(basePlatform, kind) → a MEASURES key.
 *   kind 'follower' (default) → 'subscribers' for YouTube / YouTube Music,
 *     else 'followers'.
 *   kind 'listener' → 'monthly_listeners' (or 'listeners' when the caller says
 *     the value came from the plain listeners column).
 */
function measureFor(basePlatform, kind = 'follower') {
  if (kind === 'listeners') return 'listeners';
  if (kind === 'listener' || kind === 'monthly_listeners') return 'monthly_listeners';
  return BASES_SUBSCRIBERS.has(_base(basePlatform)) ? 'subscribers' : 'followers';
}

function measureNoun(measure, n) {
  const m = MEASURES[measure] || MEASURES.followers;
  return Math.abs(Number(n)) === 1 ? m.one : m.noun;
}

function isStreamingBase(base) {
  return STREAMING_BASES.has(_base(base));
}

/**
 * sourceKey(point) → undefined when the point carries no `source` key at all;
 * null when it carries one that records nothing (null / '' / non-string);
 * otherwise the exact source string. The RAW recorded tag, for display.
 */
function sourceKey(p) {
  if (!p || !Object.prototype.hasOwnProperty.call(p, 'source')) return undefined;
  return typeof p.source === 'string' && p.source ? p.source : null;
}

/**
 * sourceFamily(point) → the family two readings must share to be differenced
 * (rule 3; byte-for-byte the rule of presentation/usual.js sourceFamily).
 * Untagged (no key / null / '' / non-string) and 'exact' are one live-capture
 * family, 'captured'; every other recorded tag is its own family.
 */
function sourceFamily(p) {
  const s = p ? p.source : undefined;
  if (s == null || s === '' || s === 'exact' || typeof s !== 'string') return 'captured';
  return s;
}

function _day(date) {
  const t = Date.parse(String(date).slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(t) ? Math.round(t / DAY_MS) : null;
}

function _num(v) {
  if (v == null || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * readings(points) → the usable readings, ascending by date: a copy of each
 * point with a numeric `value`. A point with no date or no finite value is a
 * missing reading and is DROPPED (never read as 0).
 */
function readings(points) {
  const list = [];
  for (const p of (Array.isArray(points) ? points : [])) {
    if (!p || p.date == null) continue;
    const v = _num(p.value);
    if (v == null) continue;
    if (_day(p.date) == null) continue;
    list.push({ ...p, value: v });
  }
  // Stable sort by capture day (callers normally pass ascending points already).
  return list
    .map((p, i) => [p, i, _day(p.date)])
    .sort((a, b) => (a[2] - b[2]) || (a[1] - b[1]))
    .map(([p]) => p);
}

/**
 * familyRun(list) → the readings of the latest reading's source-family RUN
 * (rule 3), ascending. `list` is readings() output (ascending).
 */
function familyRun(list) {
  if (!Array.isArray(list) || !list.length) return [];
  const want = sourceFamily(list[list.length - 1]);
  const keep = [list.length - 1];
  let j = list.length - 1;
  let stray = false;
  for (let i = list.length - 2; i >= 0; i -= 1) {
    if (sourceFamily(list[i]) !== want) { stray = true; continue; }
    // Replaced and back: another family held the gap for more than 14 days.
    if (stray && _day(list[j].date) - _day(list[i].date) > RUN_BREAK_DAYS) break;
    keep.push(i);
    j = i;
    stray = false;
  }
  return keep.reverse().map((i) => list[i]);
}

/**
 * sameSourceSpan(points) → { pts, changed, ok, from, to }
 *
 * The anchor is the LATEST reading; the like-for-like subset is its source-
 * family run (familyRun). `changed` is true when a reading was left out (an
 * interleaved stray, or the readings before a switch). `ok` when a change can
 * be measured (≥ 2 readings).
 */
function sameSourceSpan(points) {
  const list = readings(points);
  if (!list.length) return { pts: [], changed: false, ok: false, from: null, to: null };
  const carries = list.some((p) => sourceKey(p) !== undefined);
  if (!carries) {
    return { pts: list, changed: false, ok: list.length >= 2, from: list[0], to: list[list.length - 1] };
  }
  const same = familyRun(list);
  return {
    pts: same,
    changed: same.length !== list.length,
    ok: same.length >= 2,
    from: same[0] || null,
    to: same[same.length - 1] || null,
  };
}

/**
 * detectStep(pts, change) → null | { fromDate, toDate, from, to, change, share }
 *
 * `pts` are same-source readings (ascending) from the window's baseline to its
 * latest reading; `change` the window's net change.
 */
function detectStep(pts, change) {
  const list = Array.isArray(pts) ? pts : [];
  if (list.length < 3 || !Number.isFinite(change) || change === 0) return null;
  const d0 = _day(list[0].date);
  const d1 = _day(list[list.length - 1].date);
  if (d0 == null || d1 == null || d1 - d0 <= STEP_WEEK_DAYS) return null;
  let best = null;
  for (let i = 0; i < list.length - 1; i += 1) {
    const di = _day(list[i].date);
    for (let j = i + 1; j < list.length; j += 1) {
      const dj = _day(list[j].date);
      if (dj - di > STEP_WEEK_DAYS) break;
      const d = list[j].value - list[i].value;
      if (Math.sign(d) !== Math.sign(change)) continue;
      if (!best || Math.abs(d) > Math.abs(best.change)) {
        best = { i, j, change: d };
      }
    }
  }
  if (!best) return null;
  const share = best.change / change;
  const base = Math.abs(list[0].value);
  if (share < STEP_SHARE || share > STEP_MAX_SHARE) return null;
  if (base > 0 && Math.abs(best.change) < base * STEP_MIN_FRACTION) return null;
  const a = list[best.i];
  const b = list[best.j];
  const held = (list[list.length - 1].value - a.value) / best.change;
  if (!(held >= STEP_HOLD)) return null;
  return {
    fromDate: a.date, toDate: b.date, from: a.value, to: b.value,
    change: best.change, share: Math.round(share * 1000) / 1000,
  };
}

// A point of the result: { date, value } plus `source` only when the reading
// carried a source key (a listener gauge has no provenance to report).
function _pt(p) {
  if (!p) return null;
  const s = sourceKey(p);
  return s === undefined ? { date: p.date, value: p.value } : { date: p.date, value: p.value, source: s };
}

function _pct(change, from) {
  return from > 0 ? Math.round((change / from) * 1000) / 10 : null;
}

/**
 * audienceChange(points, opts) → the one change record.
 *
 * points — `[{ date, value, source? }]` for ONE account and ONE measure.
 * opts:
 *   measure     — 'followers' | 'subscribers' | 'monthly_listeners' | 'listeners'
 *                 (required in spirit; defaults to 'followers').
 *   windowDays  — null (since the same-source baseline) or N days ending on the
 *                 newest reading.
 *   baseline    — 'first-in-window' (default): the earliest same-source reading
 *                 inside [to − N days, to]. 'at-or-before': the newest
 *                 same-source reading at or before (to − N days) — "at least N
 *                 days" (the dashboard's 7-day rule).
 *   endDate     — 'YYYY-MM-DD' cap: readings after it are ignored (as-of views).
 *   platformKey — echoed back.
 *
 * → { measure, noun, platformKey, windowDays, ok, reason, from, to, change,
 *     pctChange, sourceChanged, step, points }
 *   reason: null | 'no-readings' | 'one-reading' | 'source-changed' | 'no-baseline'
 *   from/to: { date, value, source } | null. change/pctChange null when !ok.
 */
function audienceChange(points, opts = {}) {
  const measure = MEASURES[opts.measure] ? opts.measure : 'followers';
  const wd = opts.windowDays == null ? NaN : Number(opts.windowDays);
  const windowDays = Number.isFinite(wd) && wd > 0 ? Math.floor(wd) : null;
  const mode = opts.baseline === 'at-or-before' ? 'at-or-before' : 'first-in-window';
  const endDay = opts.endDate ? _day(opts.endDate) : null;
  const out = {
    measure,
    noun: MEASURES[measure].noun,
    platformKey: opts.platformKey == null ? null : opts.platformKey,
    windowDays,
    ok: false,
    reason: null,
    from: null,
    to: null,
    change: null,
    pctChange: null,
    sourceChanged: false,
    step: null,
    points: [],
  };
  let list = readings(points);
  if (endDay != null) list = list.filter((p) => _day(p.date) <= endDay);
  if (!list.length) { out.reason = 'no-readings'; return out; }
  const last = list[list.length - 1];
  out.to = _pt(last);
  const lastDay = _day(last.date);
  const cutoff = windowDays == null ? null : lastDay - windowDays;

  let from = null;
  let pts = [];
  if (mode === 'first-in-window' || cutoff == null) {
    const inWin = cutoff == null ? list : list.filter((p) => _day(p.date) >= cutoff);
    const span = sameSourceSpan(inWin);
    out.sourceChanged = span.changed;
    if (!span.ok) {
      out.reason = span.changed ? 'source-changed' : 'one-reading';
      out.points = span.pts.map(_pt);
      return out;
    }
    from = span.from;
    pts = span.pts;
  } else {
    const run = familyRun(list);
    const inRun = new Set(run);
    for (let i = run.length - 2; i >= 0; i -= 1) {
      if (_day(run[i].date) <= cutoff) { from = run[i]; break; }
    }
    if (!from) {
      // Would a reading outside the run (another family, or before a switch)
      // have qualified? Then say so.
      const other = list.some((p) => _day(p.date) <= cutoff && !inRun.has(p));
      out.sourceChanged = other || run.length !== list.length;
      out.reason = other ? 'source-changed' : 'no-baseline';
      return out;
    }
    const fromDay = _day(from.date);
    pts = run.filter((p) => _day(p.date) >= fromDay);
    out.sourceChanged = list.some((p) => _day(p.date) >= fromDay && !inRun.has(p));
  }
  out.ok = true;
  out.from = _pt(from);
  out.change = last.value - from.value;
  out.pctChange = _pct(out.change, from.value);
  out.points = pts.map(_pt);
  out.step = detectStep(pts, out.change);
  return out;
}

module.exports = {
  MEASURES,
  STEP_WEEK_DAYS,
  STEP_SHARE,
  STEP_MAX_SHARE,
  STEP_HOLD,
  STEP_MIN_FRACTION,
  RUN_BREAK_DAYS,
  measureFor,
  measureNoun,
  isStreamingBase,
  sourceKey,
  sourceFamily,
  familyRun,
  readings,
  sameSourceSpan,
  detectStep,
  audienceChange,
  displayRoundingStep,
  approxReadingStep,
  markChangeExactness,
  approxEvidence,
};


// ── exactness marking (optimize-16 w1f, 2026-09-25) ──────────────────────────
// Deliberately BELOW module.exports, outside the region the renderer twin
// mirrors byte for byte (tests/opt-w0-3-audience-change-parity.test.js), so
// the record audienceChange returns — and its family rule — are unchanged on
// both sides. This only MARKS exactness; it never moves a reading between
// families and never changes a stored value.
//
// The rule (the same answer as renderer/social/adapters/_shared/passport.js
// untaggedRoundedStep; tests/opt-w1f-u1f-rounded-readings.test.js and
// tests/opt-w1f-u1fi-display-step.test.js hold the two together):
//   · DISPLAY STEPS. A platform prints a large count as "88.3K", "864.1K",
//     "842K", "1.2M" or "3M". The candidate steps are therefore
//       100        one decimal of K   10,000 – 999,999
//       1,000      whole K            10,000 and up
//       100,000    one decimal of M   1,000,000 and up
//       1,000,000  whole M            1,000,000 and up
//     and an untagged value's inferred step is the LARGEST candidate it is a
//     multiple of (864,100 → 100; 842,000 → 1,000; 1,200,000 → 100,000).
//     w1f integration fix (2026-09-25): the first cut used "3 significant
//     figures", which gave 864,100 a step of 1,000 and so never marked Elias
//     Thorne's tiktok_2 (@mrsynthman) 864,100 / 864,200 … readings.
//   · EVIDENCE. An UNTAGGED reading — no source, '', non-string, or the
//     legacy literal 'unknown', none of which states a precision — at that
//     step is approximate (≈) only when the same series also holds
//     exact-tagged readings ('exact' / 'graph') that are NOT multiples of the
//     step: the collector demonstrably reads unit precision now. Elias Thorne's
//     TikTok: 88,300 (Apr 19) … 88,100 untagged Apr–May 2026 beside 'exact'
//     87,995, 87,981 … from May 25; a change measured from one of them is
//     "≈ −821", never an exact −821.
//   · The evidence may be the full stored series or its compact form,
//     approxEvidence(series) → { offSteps }: the candidate steps some
//     exact-tagged reading is off. A report or a range-limited chart passes
//     the compact form from the FULL history, so a window that ends before
//     the first exact reading is still marked.

const APPROX_MIN_VALUE = 10000;
module.exports.APPROX_MIN_VALUE = APPROX_MIN_VALUE;

// Largest first: the inferred step is the largest candidate that divides.
const DISPLAY_STEPS = Object.freeze([
  Object.freeze({ step: 1000000, min: 1000000, max: Infinity }),
  Object.freeze({ step: 100000, min: 1000000, max: Infinity }),
  Object.freeze({ step: 1000, min: APPROX_MIN_VALUE, max: Infinity }),
  Object.freeze({ step: 100, min: APPROX_MIN_VALUE, max: 999999 }),
]);
module.exports.DISPLAY_STEPS = DISPLAY_STEPS;

/**
 * displayRoundingStep(value) → the largest K/M display step `value` is a
 * multiple of (100 · 1,000 · 100,000 · 1,000,000), or 0 when it is not one
 * (below 10,000 the platforms print the whole number).
 */
function displayRoundingStep(value) {
  const n = _num(value);
  if (n == null) return 0;
  const a = Math.abs(n);
  if (a < APPROX_MIN_VALUE) return 0;
  for (const c of DISPLAY_STEPS) {
    if (a >= c.min && a <= c.max && a % c.step === 0) return c.step;
  }
  return 0;
}

function _untaggedSource(s) {
  if (s == null || typeof s !== 'string') return true;
  const t = s.trim().toLowerCase();
  return t === '' || t === 'unknown';
}

function _exactTagged(s) {
  return typeof s === 'string' && (s.trim().toLowerCase() === 'exact' || s.trim().toLowerCase() === 'graph');
}

/**
 * approxEvidence(series) → { offSteps: number[] }: the display steps that at
 * least one exact-tagged reading of `series` [{ value, source }] is NOT a
 * multiple of. An evidence object passes through unchanged.
 */
function approxEvidence(series) {
  if (series && !Array.isArray(series) && Array.isArray(series.offSteps)) return series;
  const off = new Set();
  for (const q of (Array.isArray(series) ? series : [])) {
    if (!q || !_exactTagged(q.source)) continue;
    const v = _num(q.value);
    if (v == null) continue;
    for (const c of DISPLAY_STEPS) if (v % c.step !== 0) off.add(c.step);
  }
  return { offSteps: DISPLAY_STEPS.map((c) => c.step).filter((s) => off.has(s)) };
}

/**
 * approxReadingStep(value, source, evidence) → the inferred display step (> 0)
 * of an untagged display-rounded reading, or 0. `evidence`: the series
 * [{ value, source }] of the same account and measure, or approxEvidence().
 */
function approxReadingStep(value, source, evidence) {
  if (!_untaggedSource(source)) return 0;
  const step = displayRoundingStep(value);
  if (!step) return 0;
  return approxEvidence(evidence).offSteps.indexOf(step) >= 0 ? step : 0;
}

/**
 * markChangeExactness(record, points, evidence = points) → a copy of an
 * audienceChange record with exactness marked:
 *   rounded   — true when `from` or `to` is an approximate reading (the
 *               headline prints "≈" and whole percents);
 *   fromStep / toStep — each end's inferred step (0 = not inferred);
 *   points[i].approx — true on each approximate reading.
 * `evidence` (default: the points the change was computed from) may be the
 * full stored series or approxEvidence() of it. A record without a measured
 * change (ok false) is returned with rounded false and the points marked.
 */
function markChangeExactness(record, points, evidence) {
  if (!record || typeof record !== 'object') return record;
  const ev = approxEvidence(evidence != null ? evidence : readings(points));
  const stepOf = (p) => (p ? approxReadingStep(p.value, p.source, ev) : 0);
  const fromStep = record.ok ? stepOf(record.from) : 0;
  const toStep = record.ok ? stepOf(record.to) : 0;
  return {
    ...record,
    rounded: fromStep > 0 || toStep > 0,
    fromStep,
    toStep,
    points: (record.points || []).map((p) => (stepOf(p) ? { ...p, approx: true } : p)),
  };
}
