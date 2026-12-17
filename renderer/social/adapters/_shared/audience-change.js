// adapters/_shared/audience-change.js — the renderer twin of the ONE
// audience-change primitive (optimize-16 wave 0, unit 0.3, 2026-09-25).
//
// The definition lives in electron/v2/read-models/presentation/audience-change.js
// (main process). The algorithm below is a byte-for-byte mirror of it, so a
// widget that differences a window it loaded itself gets exactly the number
// the dashboard, the menu bar and Report get.
// tests/opt-w0-3-audience-change-parity.test.js runs both over the same
// fixtures and fails when one side changes alone. Edit BOTH or neither.
//
// On top of the mirror this file adds the renderer-only parts, all pure:
//   · platformAudienceChange(p, { measure, ... }) — reads the NAMED series of a
//     trends-adapter platform (followerSeries or listenerSeries), never the
//     untyped primary `points` (Delia Marsh's Spotify "+310 followers" was the
//     primary monthly-listener series; her followers moved +17);
//   · formatAudienceChange(ch) — the strings every surface prints: signed exact
//     change, the measure's noun, the capture-dated window, the step sentence
//     and the source-change note;
//   · exactness (w1f integration, 2026-09-25): platformAudienceChange marks the
//     record through passport.js markChangeExactness, and formatAudienceChange
//     prints an approximate change as "≈ −821" with a whole percent.
//
// Rules (see the main module for the full statement): named measure;
// same-source-FAMILY matching (2026-09-25 w0bi: untagged and 'exact' are one
// live-capture family — stamping began is not a source change — the same rule
// as usual.js; an untagged reading is never 'rounded'), while the legacy
// store's literal 'unknown' and every other recorded tag stay their own
// family; a missing reading stays missing; dates come from captures; a week
// carrying most of the change is flagged as a step.
//
// Renderer law: vanilla ESM, pure, no DOM, no fetch, no Node, no clock.
import { signed, exact, dspRaw } from './format.js';
// w1f integration (2026-09-25): exactness marking of untagged display-rounded
// readings (the renderer twin of the main side's markChangeExactness). Used
// only in the renderer-only section below; the mirror block is untouched.
import { markChangeExactness } from './passport.js';
import { fmtPct, APPROX, THIN } from '../../lib/passport-format.js';

// ── mirror of electron/v2/read-models/presentation/audience-change.js ───────
// (begin mirror — keep identical)
const DAY_MS = 86400000;

// Named measures. `noun` is the plural used in every label.
export const MEASURES = Object.freeze({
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
export const STEP_WEEK_DAYS = 7;
export const STEP_SHARE = 0.5;
export const STEP_MAX_SHARE = 1.5;
export const STEP_HOLD = 0.5;
export const STEP_MIN_FRACTION = 0.01;

// The run rule (rule 3): other-family readings filling more than this many
// days end the latest family's run (usual.js USUAL_RULES.HOP_MAX_DAYS).
export const RUN_BREAK_DAYS = 14;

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
export function measureFor(basePlatform, kind = 'follower') {
  if (kind === 'listeners') return 'listeners';
  if (kind === 'listener' || kind === 'monthly_listeners') return 'monthly_listeners';
  return BASES_SUBSCRIBERS.has(_base(basePlatform)) ? 'subscribers' : 'followers';
}

export function measureNoun(measure, n) {
  const m = MEASURES[measure] || MEASURES.followers;
  return Math.abs(Number(n)) === 1 ? m.one : m.noun;
}

export function isStreamingBase(base) {
  return STREAMING_BASES.has(_base(base));
}

/**
 * sourceKey(point) → undefined when the point carries no `source` key at all;
 * null when it carries one that records nothing (null / '' / non-string);
 * otherwise the exact source string. The RAW recorded tag, for display.
 */
export function sourceKey(p) {
  if (!p || !Object.prototype.hasOwnProperty.call(p, 'source')) return undefined;
  return typeof p.source === 'string' && p.source ? p.source : null;
}

/**
 * sourceFamily(point) → the family two readings must share to be differenced
 * (rule 3; byte-for-byte the rule of presentation/usual.js sourceFamily).
 * Untagged (no key / null / '' / non-string) and 'exact' are one live-capture
 * family, 'captured'; every other recorded tag is its own family.
 */
export function sourceFamily(p) {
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
export function readings(points) {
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
export function familyRun(list) {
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
export function sameSourceSpan(points) {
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
export function detectStep(pts, change) {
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
export function audienceChange(points, opts = {}) {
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

// (end mirror)

// ── renderer-only: named-series access and formatting ───────────────────────

/**
 * withSources(points, sourcePoints) → `points` with each point's `source`
 * attached from a second series that carries provenance for the same dates.
 *
 * LEGACY GLUE (kept for the Today widgets that still difference the untyped
 * primary series). It is only honest when `points` IS the follower series: on
 * a streaming platform the primary series is monthly listeners and follower
 * provenance does not describe it — use platformAudienceChange() instead. A
 * date the provenance series does not hold gets no `source` key at all.
 */
export function withSources(points, sourcePoints) {
  const list = Array.isArray(points) ? points : [];
  const src = Array.isArray(sourcePoints) ? sourcePoints : [];
  if (!src.some((p) => p && Object.prototype.hasOwnProperty.call(p, 'source'))) return list;
  const byDate = new Map();
  for (const p of src) {
    if (p && p.date != null && Object.prototype.hasOwnProperty.call(p, 'source')) {
      byDate.set(String(p.date).slice(0, 10), p.source);
    }
  }
  return list.map((p) => {
    const k = p && p.date != null ? String(p.date).slice(0, 10) : null;
    return (k && byDate.has(k)) ? { ...p, source: byDate.get(k) } : p;
  });
}

/**
 * seriesFor(platform, measure) → the trends-adapter series that holds `measure`
 * for this platform, or null. Followers / subscribers come from
 * `followerSeries`; monthly listeners / listeners from `listenerSeries`. The
 * untyped primary `points` is never used for a change.
 */
export function seriesFor(platform, measure) {
  if (!platform) return null;
  const m = MEASURES[measure] ? measure : 'followers';
  const s = (m === 'monthly_listeners' || m === 'listeners') ? platform.listenerSeries : platform.followerSeries;
  return s && Array.isArray(s.points) ? s : null;
}

/**
 * platformAudienceChange(platform, opts) → audienceChange() over the platform's
 * NAMED series. `opts.measure` is 'followers' (default; resolved to
 * 'subscribers' on YouTube / YouTube Music) or 'monthly_listeners'. Every other
 * option passes through (windowDays, baseline, endDate).
 */
export function platformAudienceChange(platform, opts = {}) {
  const base = platform && (platform.basePlatform || platform.platformKey);
  const kind = (opts.measure === 'monthly_listeners' || opts.measure === 'listeners') ? opts.measure : 'follower';
  const measure = kind === 'follower' ? measureFor(base, 'follower') : kind;
  const s = seriesFor(platform, measure);
  const points = s ? s.points : [];
  const { evidence, ...rest } = opts;
  // w1f integration (2026-09-25): the record carries exactness —
  // `rounded` (either end is an untagged reading that looks display-rounded
  // in a series whose exact readings are off that step), `fromStep`,
  // `toStep` and `points[i].approx`. `opts.evidence` (the full stored series
  // or passport.js approxEvidence() of it) is read before the series' own
  // points, so a range that ends before the first exact reading is marked.
  const ev = evidence != null ? evidence : (s && s.evidence != null ? s.evidence : undefined);
  return markChangeExactness(audienceChange(points, {
    ...rest,
    measure,
    platformKey: platform && platform.platformKey != null ? platform.platformKey : null,
  }), points, ev);
}

const REASON_TEXT = Object.freeze({
  'no-readings': 'not captured',
  'one-reading': 'only one reading so far',
  'source-changed': 'count source changed; no like-for-like reading to compare',
  'no-baseline': 'no reading far enough back',
});

// A windowed call that finds one reading INSIDE its window says so — the
// account may hold months of earlier readings (fix round 2026-09-25: Elias
// Thorne's Spotify followers over 7 days printed "only one reading so far").
// ('no-readings' needs no windowed form: a window ends on the newest reading,
// so an empty result means the account holds no reading at all.)
const REASON_TEXT_WINDOWED = Object.freeze({
  'one-reading': 'only one reading in this window',
});

function _reasonText(ch) {
  if (!ch || ch.ok) return null;
  const windowed = ch.windowDays != null;
  if (windowed && REASON_TEXT_WINDOWED[ch.reason]) return REASON_TEXT_WINDOWED[ch.reason];
  return REASON_TEXT[ch.reason] || null;
}

/**
 * formatAudienceChange(ch) → strings for one change record:
 *   { value, noun, label, window, step, note, reason }
 *   value  — '+8,845' | '0' | null (null when there is no honest change)
 *   noun   — 'followers' | 'monthly listeners' | … (singular for ±1)
 *   label  — '+8,845 followers' | null
 *   window — 'Aug 24 → Sep 21' (capture dates) | null
 *   step   — '+8,851 between Sep 14 and Sep 21' | null
 *   note   — 'same-source readings only' when a reading of another source was
 *            left out, else ''
 *   reason — why there is no number (plain words), or null
 *   exactTo — the latest reading, exact register ('36,802'), or null
 *   approx — true when either end looks display-rounded (ch.rounded, from
 *            markChangeExactness): value then reads '≈ −821'
 *   pct    — the percent change: one decimal, or a whole '≈ −1%' when approx
 */
export function formatAudienceChange(ch) {
  if (!ch) {
    return {
      value: null, noun: null, label: null, window: null, step: null, note: '', reason: REASON_TEXT['no-readings'],
      approx: false, pct: null,
    };
  }
  const noun = measureNoun(ch.measure, ch.change == null ? 2 : ch.change);
  // w1f integration: an end reading that looks display-rounded makes the
  // change approximate — "≈ −821", and a whole percent ("≈ −1%").
  const approx = !!(ch.ok && ch.rounded);
  const value = ch.ok ? (approx ? APPROX + THIN : '') + signed(ch.change) : null;
  const pct = ch.ok && ch.pctChange != null ? fmtPct(ch.pctChange, { signed: true, rounded: approx }) : null;
  const win = ch.ok && ch.from && ch.to
    ? dspRaw(String(ch.from.date)) + ' → ' + dspRaw(String(ch.to.date))
    : null;
  const step = ch.step
    ? signed(ch.step.change) + ' between ' + dspRaw(String(ch.step.fromDate)) + ' and ' + dspRaw(String(ch.step.toDate))
    : null;
  return {
    value,
    noun,
    label: value == null ? null : value + ' ' + noun,
    window: win,
    step,
    note: ch.ok && ch.sourceChanged ? 'same-source readings only' : '',
    reason: _reasonText(ch),
    exactTo: ch.to ? exact(ch.to.value) : null,
    approx,
    pct,
  };
}
