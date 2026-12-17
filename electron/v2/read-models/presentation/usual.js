'use strict';

// presentation/usual.js — THE weekly comparison (Rule W) and THE one "usual"
// (optimize-16 wave 0b, unit 0.12, 2026-09-25). DESIGN-1.6 §4.3 and §4.4.
//
// Every surface that says "vs Sep 14", "a usual week is about +18" or colours a
// change as unusual takes it from here: Today's brief and jump cards,
// Audience, Roster, Ask, Report and Present. Words live in usual-words.js,
// posts-around-the-same-time in timing-context.js. The renderer twin is
// renderer/social/adapters/_shared/usual.js; the block between the mirror
// markers must stay byte-identical (tests/opt-w0b-u12-parity.test.js).
//
// READINGS. `points` is ONE series (one account, one metric) of
//   { date:'YYYY-MM-DD', value, at?, source?, method?, window?, step?, parts? }
//   · a null / non-finite `value` is a missing reading: dropped, never 0;
//   · on a ROLLING series a stored value of 0 or less is a FAILED SCRAPE, not a
//     reading (2026-09-25 w0bi; the codebase rule HARD-029, read-models/
//     reach.js: a live streaming artist never has 0 listeners — Elias Thorne's
//     Spotify monthly_listeners row of 2026-05-12 is 0). It is dropped as
//     absent (`dropped.failedZero`), never a base, an anchor or a swing.
//     `opts.zeroIsReading: true` opts out for a gauge where 0 is real;
//   · `date` is the data date (snapshot day); `at` the capture instant (ISO),
//     used only for placing posts (timing-context.js);
//   · `source` is the recorded provenance tag. Readings are grouped into a
//     SOURCE FAMILY (sourceFamily): an untagged live capture (no key, null,
//     '') and 'exact' are ONE family, because the collectors started writing
//     'exact' on the same reader in Aug 2026 (Elias Thorne's Instagram reads
//     27,876 'exact' Aug 11 and 27,944 untagged Aug 18). Every other tag is its
//     own family: 'unknown' (the legacy spreadsheet backfill), 'rounded',
//     'og_likes' (Facebook's page-likes instrument). A hop across families is
//     a source switch, never growth. `opts.family(point)` overrides the rule;
//     `strictSourceFamily` is the older exact-string rule, kept for callers
//     that need it.
//     DECIDED (orchestrator, 2026-09-25 w0bi; DATA-BLUEPRINT F1 "stamping
//     began is not a source change"): a collector beginning to stamp a tag on
//     the same reading is NOT a source change. presentation/audience-change.js
//     (unit 0.3) and its renderer twin now use this same family rule, so the
//     two canonical modules agree about every series; a real switch
//     (og_likes → exact, 'unknown' → a live capture) still breaks in both;
//   · `method` (collector method) and `window` (recorded rolling window, e.g.
//     'l28') are compared as-is; a difference is a method seam / window change;
//   · `step` is the platform's rounding step for this value (0 = exact). When
//     absent it comes from `opts.rounding` (stepFor);
//   · `parts` { laneKey: value | { value, step } } — a total built from lanes
//     (e.g. a service's per-song plays). A hop is then bounded lane by lane,
//     which is what makes a rounded total step-aware (Delia Marsh's YouTube
//     Music "+1,809" Sep 14 → Sep 24 is 9 exact plays plus display ticks).
//
// SERIES KIND (`opts.kind`):
//   'audience'   followers / subscribers: signed changes, negatives are real;
//   'cumulative' lifetime plays / streams: a negative hop is a revision and is
//                left out of the usual; a lane never loses plays within a hop;
//   'rolling'    28d / 7d / 365d gauges (monthly listeners, "plays, last 28
//                days"): usual is the SWING (median absolute weekly move),
//                over readings with a recorded window only (`window` on the
//                reading, or `opts.window` when the metric itself names it,
//                e.g. Spotify monthly listeners are always 28 days).
//
// MEASURE RUN (_measureRun). The readings of new's own measure (same source
// family, method, window and lanes), walking back from new. A reading of
// another measure sitting between two of them — one 'rounded' read, a weekly
// 'unknown' backfill row — is an interleaved stray and is simply skipped: it
// is neither a base nor an anchor. The run ends only at a REAL switch: no
// older reading of the measure at all, or an older one separated from the
// run by other-measure readings over more than 14 days (the instrument was
// replaced and came back). Rule W, the usual and the 90-day jump window all
// work inside this one run, so they never disagree about the same series.
//
// RULE W (weeklyComparison). new = newest reading at or before the anchor
// (`opts.endDate`); base = newest reading of the run at least 6 days before
// new. When the run holds no such reading but an older reading of another
// measure would have qualified, the result is not comparable and names the
// switch date (the run's first reading), plus the change since the switch
// when the run holds a second reading. > 8 days → "over N days" plus a
// per-week rate; > 10 days → a gap. The change is "no measurable change" only
// when it is SMALLER than one rounding step (|change| < step of new, the same
// cut-off as passport-format.js describeChange; per lane for a lane total).
//   Cross-artist surfaces (Roster, Present roster overview) pass
// `opts.baseDate` from sharedBaseDate(): base is then the run's newest reading
// on or before that date, so every artist is measured from one day.
//
// USUAL (usualFor). Weekly anchors are chained back from base: the next
// anchor is the reading nearest to (anchor − 7 days) inside
// [anchor − 10, anchor − 6] days, ties to the OLDER reading (the hop is then
// at least a week). Readings closer than 6 days are skipped, i.e. merged into
// the following hop. With no reading in that band the chain steps to the next
// older reading and that hop is judged on its own (> 14 days = a gap, left
// out). Up to 8 counted hops, all starting within 120 days of base. Only
// readings of the measure run are anchors, so the usual never crosses a source
// switch, method seam or window change, and an interleaved stray is never an
// anchor. Left out: gaps, and negative hops on cumulative series.
// usual = median of per-week-normalised hops (rolling: of their absolute
// values, the swing), from at least 4 hops, otherwise "not enough history yet
// (k of 4)".
//   CHAINED ANCHORS — DECIDED (orchestrator, 2026-09-25 w0bi). §4.4's text
//   reads "the reading nearest to new − 7k days, ±3 days, k = 1..8"; this
//   module chains instead: each anchor is found one week back from the
//   PREVIOUS anchor, not from new. The chain is the reading that reproduces
//   every figure the spec pins against the clone: Elias Instagram +18 (range −7
//   to +68 — the data-supported range; the spec's "−8" example was a typo:
//   Aug 24 → Aug 31 is 27,957 → 27,950), Elias Spotify monthly listeners ±85,
//   Delia Marsh monthly listeners ±346, Elias Apple "2 of 4". The literal
//   reading gives ±97 for Elias's Spotify gauge and ±373 for Delia's, because
//   fixed (new − 7k) targets drift off an irregular capture rhythm and pair
//   readings 4 or 10 days apart; the chain keeps every hop a real week.
//
// UNUSUAL (judge). All three must hold, tested on the step-aware LOWER bound:
//   · |perWeek − usual| ≥ 3 × 1.4826 × MAD (MAD = 0: the move is at least two
//     rounding steps and more than 2 × |usual|); rolling: |perWeek| − swing;
//   · materiality floors: audience ≥ max(20, 0.5% of level); cumulative plays
//     ≥ max(100 a week, 10% of the usual week); rolling ≥ max(20, 3% of level);
//     all per week, so an 8-day change is never set against a weekly usual;
//   · a rounded series passes only when the bound nearest to usual does.
// "A usual week is smaller than the rounding" (allWithinStep) needs every hop
// within one step (|change| ≤ step) AND a usual smaller than one step.
//
// JUMP (jumpCheck, §4.5). One unusual hop that — when the 90-day window holds
// ≥ 3 same-source readings — carries ≥ 80% of the 90-day same-source change
// with the same sign, and the 90-day change is itself material. The 90-day
// window counts readings of the measure run only.
//
// SHARED BASE (sharedBaseDate, §4.3). For one metric family across artists:
// the latest date on or before the window start on which every artist has a
// reading of its current measure. An artist whose measure starts after the
// window start, or who has no reading by then, is listed in `excluded` (its
// row reads "Not comparable" / "Not enough history yet"), never silently
// dropped and never allowed to push every other artist off the shared day.
//
// Pure: no DB, no DOM, no clock. Dates are UTC day numbers from `date`.

// (begin mirror — keep identical)
const USUAL_RULES = Object.freeze({
  BASE_MIN_DAYS: 6,
  OVER_DAYS: 8,
  GAP_DAYS: 10,
  ANCHOR_STEP_DAYS: 7,
  ANCHOR_TOLERANCE_DAYS: 3,
  HOP_MIN_DAYS: 6,
  HOP_MAX_DAYS: 14,
  MAX_HOPS: 8,
  MIN_HOPS: 4,
  LOOKBACK_DAYS: 120,
  MAD_K: 3,
  MAD_SCALE: 1.4826,
  JUMP_SHARE: 0.8,
  JUMP_WINDOW_DAYS: 90,
  JUMP_MIN_READINGS: 3,
  FLOOR_AUDIENCE_ABS: 20,
  FLOOR_AUDIENCE_PCT: 0.005,
  FLOOR_PLAYS_WEEK: 100,
  FLOOR_PLAYS_USUAL_SHARE: 0.1,
  FLOOR_ROLLING_ABS: 20,
  FLOOR_ROLLING_PCT: 0.03,
});

const SERIES_KINDS = Object.freeze(['audience', 'cumulative', 'rolling']);

const USUAL_DAY_MS = 86400000;

function _uDay(date) {
  const s = String(date == null ? '' : date);
  if (!/^\d{4}-\d{2}-\d{2}/.test(s)) return null;
  const t = Date.parse(s.slice(0, 10) + 'T00:00:00Z');
  return Number.isFinite(t) ? Math.round(t / USUAL_DAY_MS) : null;
}

function _uNum(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function _uKind(kind) {
  return SERIES_KINDS.indexOf(kind) >= 0 ? kind : 'audience';
}

/**
 * sourceFamily(point) → the family key two readings must share to be
 * differenced. Untagged (no key / null / '') and 'exact' are one live-capture
 * family, 'captured'; every other recorded tag is its own family.
 */
function sourceFamily(point) {
  const s = point ? point.source : undefined;
  if (s == null || s === '' || s === 'exact' || typeof s !== 'string') return 'captured';
  return s;
}

/**
 * strictSourceFamily(point) → audience-change.js's rule (unit 0.3): the exact
 * recorded string; untagged (null / '' / non-string) is ONE 'untagged' family
 * of its own, apart from 'exact'. Pass it as `opts.family` for that reading.
 */
function strictSourceFamily(point) {
  const s = point ? point.source : undefined;
  return typeof s === 'string' && s ? s : 'untagged';
}

/**
 * stepFor(value, rounding) → the rounding step of one value (0 = exact).
 *   rounding 'exact' / null → 0
 *   'k_display' → the platform prints "743", "6.6K", "67K", "1.2M":
 *                 < 1,000 exact · < 10,000 → 100 · < 1,000,000 → 1,000 ·
 *                 else 100,000 (YouTube Music plays, Facebook's rounded likes)
 *   'sig3'      → three significant figures (YouTube subscribers)
 *   a number    → that fixed step
 */
function stepFor(value, rounding) {
  const n = _uNum(value);
  if (n == null) return 0;
  const a = Math.abs(n);
  if (typeof rounding === 'number') return rounding > 0 ? rounding : 0;
  if (rounding === 'k_display') {
    if (a < 1000) return 0;
    if (a < 10000) return 100;
    if (a < 1000000) return 1000;
    return 100000;
  }
  if (rounding === 'sig3') {
    if (a < 1000) return 0;
    return Math.pow(10, Math.floor(Math.log10(a)) - 2);
  }
  return 0;
}

function _uParts(parts, rounding) {
  if (!parts || typeof parts !== 'object') return null;
  const out = {};
  let n = 0;
  for (const key of Object.keys(parts)) {
    const raw = parts[key];
    const v = _uNum(raw && typeof raw === 'object' ? raw.value : raw);
    if (v == null) return null; // a lane with no reading: the total is not whole
    const st = raw && typeof raw === 'object' && _uNum(raw.step) != null ? _uNum(raw.step) : stepFor(v, rounding);
    out[key] = { value: v, step: st };
    n += 1;
  }
  return n ? out : null;
}

/**
 * prepareReadings(points, opts) → { list, dropped: { absent, noWindow, failedZero } }
 * Usable readings, ascending by day, one per day (the last one given wins).
 * Rolling series keep only readings whose window is recorded, and drop a
 * stored value of 0 or less as a failed scrape (failedZero; see the header).
 */
function prepareReadings(points, opts) {
  const o = opts || {};
  const kind = _uKind(o.kind);
  const famOf = typeof o.family === 'function' ? o.family : sourceFamily;
  const endDay = o.endDate ? _uDay(o.endDate) : null;
  const byDay = new Map();
  let absent = 0;
  let noWindow = 0;
  let failedZero = 0;
  for (const p of (Array.isArray(points) ? points : [])) {
    if (!p) continue;
    const day = _uDay(p.date);
    const value = _uNum(p.value);
    if (day == null || value == null) { absent += 1; continue; }
    if (endDay != null && day > endDay) continue;
    // HARD-029: a rolling gauge at 0 or below is a failed scrape, not a reading.
    if (kind === 'rolling' && value <= 0 && o.zeroIsReading !== true) { failedZero += 1; continue; }
    const win = p.window != null && p.window !== '' ? String(p.window)
      : (o.window != null && o.window !== '' ? String(o.window) : null);
    if (kind === 'rolling' && win == null) { noWindow += 1; continue; }
    const parts = _uParts(p.parts, o.rounding);
    const pStep = _uNum(p.step);
    let step = pStep != null ? Math.max(0, pStep) : stepFor(value, o.rounding);
    if (parts) {
      step = 0;
      for (const k of Object.keys(parts)) step = Math.max(step, parts[k].step);
    }
    byDay.set(day, {
      date: String(p.date).slice(0, 10),
      day,
      at: p.at == null ? null : String(p.at),
      value,
      source: p.source == null || p.source === '' ? null : String(p.source),
      family: String(famOf(p)),
      method: p.method == null ? null : String(p.method),
      window: win,
      step,
      parts,
    });
  }
  const list = Array.from(byDay.values()).sort((a, b) => a.day - b.day);
  return { list, dropped: { absent, noWindow, failedZero } };
}

/** seamBetween(a, b) → null | 'source_changed' | 'method_seam' | 'window_changed' */
function seamBetween(a, b) {
  if (!a || !b) return null;
  if (a.family !== b.family) return 'source_changed';
  if (a.method !== b.method) return 'method_seam';
  if (a.window !== b.window) return 'window_changed';
  const pa = a.parts ? Object.keys(a.parts).sort().join('\u0001') : null;
  const pb = b.parts ? Object.keys(b.parts).sort().join('\u0001') : null;
  if (pa !== pb) return 'method_seam';
  return null;
}

/**
 * hopBetween(a, b, kind) → { from, to, days, change, perWeek, lo, hi,
 *   perWeekLo, perWeekHi, rounded, unmeasurable, withinStep }
 * a is the older reading. [lo, hi] bounds the true change given each value's
 * rounding step (± half a step per reading); a cumulative lane never loses
 * plays inside a hop, so its lower bound stops at 0.
 */
function hopBetween(a, b, kind) {
  const k = _uKind(kind);
  const days = b.day - a.day;
  const change = b.value - a.value;
  let lo;
  let hi;
  // measurable: some change is at least one display step of the newer value
  // (describeChange's cut-off: |delta| < step is "no measurable change").
  // withinStep: every change is at most one step (|delta| ≤ step).
  let measurable = false;
  let withinStep = true;
  if (a.parts && b.parts) {
    lo = 0;
    hi = 0;
    for (const key of Object.keys(b.parts)) {
      const pa = a.parts[key];
      const pb = b.parts[key];
      if (!pa) continue;
      const d = pb.value - pa.value;
      const half = (pa.step + pb.step) / 2;
      let l = d - half;
      if (k === 'cumulative' && d >= 0 && l < 0) l = 0;
      lo += l;
      hi += d + half;
      if (d !== 0 && Math.abs(d) >= pb.step) measurable = true;
      if (Math.abs(d) > Math.max(pa.step, pb.step)) withinStep = false;
    }
  } else {
    const half = (a.step + b.step) / 2;
    lo = change - half;
    hi = change + half;
    if (k === 'cumulative' && change >= 0 && lo < 0) lo = 0;
    measurable = change !== 0 && Math.abs(change) >= b.step;
    withinStep = Math.abs(change) <= Math.max(a.step, b.step);
  }
  const rounded = lo !== hi;
  const w = days > 0 ? 7 / days : null;
  return {
    from: a.date,
    to: b.date,
    days,
    change,
    perWeek: w == null ? null : change * w,
    lo,
    hi,
    perWeekLo: w == null ? null : lo * w,
    perWeekHi: w == null ? null : hi * w,
    rounded,
    unmeasurable: rounded && !measurable,
    withinStep: rounded && withinStep,
  };
}

function _uMedian(values) {
  const v = values.filter((x) => Number.isFinite(x)).slice().sort((a, b) => a - b);
  if (!v.length) return null;
  const m = Math.floor(v.length / 2);
  return v.length % 2 ? v[m] : (v[m - 1] + v[m]) / 2;
}

function _uPublic(r) {
  return r ? { date: r.date, value: r.value, at: r.at, step: r.step, source: r.source, family: r.family } : null;
}

// _measureRun(list, idx) → { idxs, start, prev } — the measure run ending at
// list[idx] (see the header). idxs: list indices of the run, ascending;
// start = idxs[0]; prev = the newest reading of another measure before start
// (−1 when none): the reading the run switched away from.
function _measureRun(list, idx) {
  const ref = list[idx];
  const idxs = [idx];
  let j = idx;
  let stray = false;
  for (let i = idx - 1; i >= 0; i -= 1) {
    if (seamBetween(list[i], ref)) { stray = true; continue; }
    // Replaced and back: another measure held the gap for more than 14 days.
    if (stray && list[j].day - list[i].day > USUAL_RULES.HOP_MAX_DAYS) break;
    idxs.push(i);
    j = i;
    stray = false;
  }
  idxs.reverse();
  const start = idxs[0];
  let prev = -1;
  for (let i = start - 1; i >= 0; i -= 1) {
    if (seamBetween(list[i], ref)) { prev = i; break; }
  }
  return { idxs, start, prev };
}

/**
 * weeklyComparison(points, opts) → Rule W.
 * opts: { kind, rounding, endDate, window, family, baseDate }
 *   baseDate: a shared base day (sharedBaseDate) instead of "≥ 6 days back".
 * → { ok, reason, basis, new, base, days, change, perWeek, pct, smallBase,
 *     over, gap, gapDays, baseLagDays, lo, hi, perWeekLo, perWeekHi, rounded,
 *     withinRounding, switch: null | { date, reason, sinceSwitch } }
 *   reason: null | 'no_readings' | 'too_little_history' | 'source_changed' |
 *           'method_seam' | 'window_changed'
 *   basis: 'weekly' | 'shared'. On a shared basis `gap` means the base
 *   reading is more than 10 days older than the shared day (baseLagDays).
 *   When not comparable, `base` is the other measure's reading the comparison
 *   would have used (for context only; `change` stays null).
 */
function weeklyComparison(points, opts) {
  const o = opts || {};
  const kind = _uKind(o.kind);
  const { list } = prepareReadings(points, o);
  const baseDay = o.baseDate != null && o.baseDate !== '' ? _uDay(o.baseDate) : null;
  const out = {
    ok: false, reason: null, kind, basis: baseDay != null ? 'shared' : 'weekly', new: null, base: null,
    days: null, change: null, perWeek: null, pct: null, smallBase: false, over: false, gap: false,
    gapDays: null, baseLagDays: null, lo: null, hi: null, perWeekLo: null, perWeekHi: null,
    rounded: false, withinRounding: false, switch: null,
  };
  if (!list.length) { out.reason = 'no_readings'; return out; }
  const ni = list.length - 1;
  const nw = list[ni];
  out.new = _uPublic(nw);
  const qualifies = (r) => (baseDay != null ? r.day <= baseDay && r.day < nw.day
    : nw.day - r.day >= USUAL_RULES.BASE_MIN_DAYS);
  const run = _measureRun(list, ni);
  let bi = -1;
  for (let k = run.idxs.length - 2; k >= 0; k -= 1) {
    if (qualifies(list[run.idxs[k]])) { bi = run.idxs[k]; break; }
  }
  if (bi < 0) {
    // Would a reading of another measure have qualified? Then the measure
    // changed; otherwise there is simply too little history.
    let oi = -1;
    for (let i = run.start - 1; i >= 0; i -= 1) {
      if (qualifies(list[i])) { oi = i; break; }
    }
    if (oi < 0 || run.prev < 0) { out.reason = 'too_little_history'; return out; }
    const first = list[run.start];
    const reason = seamBetween(list[run.prev], first) || 'source_changed';
    out.reason = reason;
    out.base = _uPublic(list[oi]);
    out.switch = {
      date: first.date,
      reason,
      sinceSwitch: run.start < ni ? {
        from: _uPublic(first), to: _uPublic(nw), change: nw.value - first.value, days: nw.day - first.day,
      } : null,
    };
    return out;
  }
  const b = list[bi];
  const h = hopBetween(b, nw, kind);
  out.ok = true;
  out.base = _uPublic(b);
  out.days = h.days;
  out.change = h.change;
  out.perWeek = h.perWeek;
  out.pct = b.value > 0 ? (h.change / b.value) * 100 : null;
  out.smallBase = Math.abs(b.value) < 100;
  out.over = h.days > USUAL_RULES.OVER_DAYS;
  if (baseDay != null) {
    out.baseLagDays = baseDay - b.day;
    out.gap = out.baseLagDays > USUAL_RULES.GAP_DAYS;
    out.gapDays = out.gap ? out.baseLagDays : null;
  } else {
    out.gap = h.days > USUAL_RULES.GAP_DAYS;
    out.gapDays = out.gap ? h.days : null;
  }
  out.lo = h.lo;
  out.hi = h.hi;
  out.perWeekLo = h.perWeekLo;
  out.perWeekHi = h.perWeekHi;
  out.rounded = h.rounded;
  out.withinRounding = h.unmeasurable;
  return out;
}

/**
 * weeklyHops(list, startIdx, opts) → { hops, excluded }
 * The chained weekly anchors back from list[startIdx] (see the header).
 * opts: { kind, maxHops, lookbackDays }. `excluded` names every hop left out.
 */
function weeklyHops(list, startIdx, opts) {
  const o = opts || {};
  const kind = _uKind(o.kind);
  const maxHops = o.maxHops == null ? USUAL_RULES.MAX_HOPS : o.maxHops;
  const lookback = o.lookbackDays == null ? USUAL_RULES.LOOKBACK_DAYS : o.lookbackDays;
  const hops = [];
  const excluded = [];
  if (!Array.isArray(list) || startIdx == null || startIdx < 0 || startIdx >= list.length) {
    return { hops, excluded };
  }
  // Anchors are only readings of the start's measure run: after a source
  // switch the usual never borrows weeks from the old instrument, and an
  // interleaved reading of another source is simply not an anchor.
  const sub = _measureRun(list, startIdx).idxs.map((i) => list[i]);
  list = sub;
  startIdx = sub.length - 1;
  const floorDay = list[startIdx].day - lookback;
  let ci = startIdx;
  while (hops.length < maxHops) {
    const cur = list[ci];
    const target = cur.day - USUAL_RULES.ANCHOR_STEP_DAYS;
    const bandLo = target - USUAL_RULES.ANCHOR_TOLERANCE_DAYS;
    const bandHi = cur.day - USUAL_RULES.HOP_MIN_DAYS;
    let pi = -1;
    for (let i = ci - 1; i >= 0; i -= 1) {
      const d = list[i].day;
      if (d > bandHi) continue;
      if (d < bandLo) break;
      // Walking older: a strictly nearer reading wins; on a tie the older one.
      if (pi < 0 || Math.abs(d - target) <= Math.abs(list[pi].day - target)) pi = i;
    }
    if (pi < 0) {
      for (let i = ci - 1; i >= 0; i -= 1) {
        if (list[i].day < bandLo) { pi = i; break; }
      }
    }
    if (pi < 0) break;
    const prev = list[pi];
    if (prev.day < floorDay) break;
    const h = hopBetween(prev, cur, kind);
    if (h.days > USUAL_RULES.HOP_MAX_DAYS) excluded.push({ from: prev.date, to: cur.date, reason: 'gap', days: h.days });
    else if (kind === 'cumulative' && h.change < 0) excluded.push({ from: prev.date, to: cur.date, reason: 'revision', change: h.change });
    else hops.push(h);
    ci = pi;
  }
  return { hops, excluded };
}

/**
 * usualFor(points, opts) → the one "usual" for the hop that ends on the
 * newest reading (that hop itself is never part of it).
 * opts: { kind, rounding, endDate, window, family, baseDate }
 * → { ok, reason, kind, k, need, median, mad, swing, lo, hi, from, to, hops,
 *     excluded, stepAware, allWithinStep, step, contiguous, comparison }
 *   median: signed per-week usual (rolling: the swing, ≥ 0)
 *   lo / hi: the smallest and largest per-week hop (signed)
 */
function usualFor(points, opts) {
  const o = opts || {};
  const kind = _uKind(o.kind);
  const { list } = prepareReadings(points, o);
  const cmp = weeklyComparison(points, o);
  const out = {
    ok: false, reason: null, kind, k: 0, need: USUAL_RULES.MIN_HOPS, median: null, mad: null,
    swing: null, lo: null, hi: null, from: null, to: null, hops: [], excluded: [],
    stepAware: false, allWithinStep: false, step: 0, contiguous: false, comparison: cmp,
  };
  if (!cmp.base) { out.reason = 'too_little_history'; return out; }
  let bi = -1;
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i].date === cmp.base.date) { bi = i; break; }
  }
  // Not comparable: the usual starts from the first reading of the current
  // measure, so it never borrows history from the old instrument.
  if (!cmp.ok && cmp.switch) {
    for (let i = list.length - 1; i >= 0; i -= 1) {
      if (list[i].date === cmp.switch.date) { bi = i; break; }
    }
  }
  const { hops, excluded } = weeklyHops(list, bi, { kind });
  out.hops = hops;
  out.excluded = excluded;
  out.k = hops.length;
  out.stepAware = hops.some((h) => h.rounded) || (bi >= 0 && list[bi].step > 0);
  if (hops.length) {
    // The coarsest rounding step among the readings the hops span.
    const oldest = _uDay(hops[hops.length - 1].from);
    for (let i = bi; i >= 0 && list[i].day >= oldest; i -= 1) out.step = Math.max(out.step, list[i].step);
    out.from = hops[hops.length - 1].from;
    out.to = hops[0].to;
    const pw = hops.map((h) => h.perWeek);
    out.lo = Math.min.apply(null, pw);
    out.hi = Math.max.apply(null, pw);
    const spanDays = _uDay(out.to) - _uDay(out.from);
    out.contiguous = !excluded.length && Math.round(spanDays / 7) === hops.length;
  }
  if (hops.length < USUAL_RULES.MIN_HOPS) { out.reason = 'too_little_history'; return out; }
  const values = kind === 'rolling' ? hops.map((h) => Math.abs(h.perWeek)) : hops.map((h) => h.perWeek);
  const med = _uMedian(values);
  out.ok = true;
  out.median = med;
  out.mad = _uMedian(values.map((v) => Math.abs(v - med)));
  out.swing = kind === 'rolling' ? med : null;
  // "A usual week is smaller than the rounding": every hop within one step
  // and the usual itself under one step (a steady +1 step a week is not).
  out.allWithinStep = out.stepAware && out.step > 0 && hops.every((h) => h.withinStep)
    && Math.abs(med) < out.step;
  return out;
}

// The smallest |x − c| for x in [lo, hi].
function _uDistance(lo, hi, c) {
  if (c >= lo && c <= hi) return 0;
  return c < lo ? lo - c : c - hi;
}

// The smallest |x| for x in [lo, hi].
function _uMinAbs(lo, hi) {
  if (lo <= 0 && hi >= 0) return 0;
  return Math.min(Math.abs(lo), Math.abs(hi));
}

/**
 * materialityFloor(kind, level, usualMedian) → the smallest per-week move
 * that may be called unusual.
 */
function materialityFloor(kind, level, usualMedian) {
  const k = _uKind(kind);
  const lv = Math.abs(_uNum(level) || 0);
  if (k === 'cumulative') {
    return Math.max(USUAL_RULES.FLOOR_PLAYS_WEEK, USUAL_RULES.FLOOR_PLAYS_USUAL_SHARE * Math.abs(_uNum(usualMedian) || 0));
  }
  if (k === 'rolling') return Math.max(USUAL_RULES.FLOOR_ROLLING_ABS, USUAL_RULES.FLOOR_ROLLING_PCT * lv);
  return Math.max(USUAL_RULES.FLOOR_AUDIENCE_ABS, USUAL_RULES.FLOOR_AUDIENCE_PCT * lv);
}

/**
 * judge(comparison, usual) → { known, unusual, material, spread, deviation,
 *   threshold, floor, ratio, reversal, larger, direction }
 *   known false when either side is missing (the move is never called usual
 *   or unusual on no evidence). `direction` 'up' | 'down' | null, set only when
 *   the move is unusual ("turned up / down" wording is gated on it).
 */
function judge(comparison, usual) {
  const c = comparison || {};
  const u = usual || {};
  const out = {
    known: false, unusual: null, material: null, spread: false, deviation: null, threshold: null,
    floor: null, ratio: null, reversal: false, larger: null, direction: null,
  };
  if (!c.ok || !u.ok) return out;
  out.known = true;
  const kind = _uKind(u.kind || c.kind);
  const lo = c.perWeekLo;
  const hi = c.perWeekHi;
  const med = u.median;
  const madScaled = USUAL_RULES.MAD_K * USUAL_RULES.MAD_SCALE * u.mad;
  const unit = Math.max(u.step || 0, c.new && c.new.step ? c.new.step : 0, 1);
  const minAbs = _uMinAbs(lo, hi);
  let spread;
  if (kind === 'rolling') {
    out.deviation = minAbs - med;
    out.larger = minAbs > med;
    out.threshold = madScaled;
    spread = u.mad > 0 ? out.deviation >= madScaled : (minAbs >= 2 * unit && minAbs > 2 * med);
  } else {
    out.deviation = _uDistance(lo, hi, med);
    out.threshold = madScaled;
    spread = u.mad > 0 ? out.deviation >= madScaled : (minAbs >= 2 * unit && minAbs > 2 * Math.abs(med));
    out.ratio = med !== 0 ? c.perWeek / med : null;
    out.reversal = med !== 0 && c.perWeek !== 0 && Math.sign(c.perWeek) !== Math.sign(med);
  }
  out.floor = materialityFloor(kind, c.new ? c.new.value : null, med);
  out.spread = !!spread;
  out.material = minAbs >= out.floor;
  out.unusual = out.spread && out.material;
  if (out.unusual && kind !== 'rolling') out.direction = c.perWeek > 0 ? 'up' : 'down';
  return out;
}

/**
 * jumpCheck(points, opts) → { known, isJump, comparison, usual, judgement,
 *   base90, change90, readings90, share, material90, rounded }
 * The 90-day change is same-source: from the newest reading of the measure
 * run at or before (new − 90 days), else the run's first reading.
 */
function jumpCheck(points, opts) {
  const o = opts || {};
  const kind = _uKind(o.kind);
  const { list } = prepareReadings(points, o);
  const u = usualFor(points, o);
  const c = u.comparison;
  const j = judge(c, u);
  const out = {
    known: j.known, isJump: false, comparison: c, usual: u, judgement: j,
    base90: null, change90: null, readings90: 0, share: null, material90: null, rounded: !!c.rounded,
  };
  if (!c.ok || !list.length) return out;
  const ni = list.length - 1;
  const nw = list[ni];
  const run = _measureRun(list, ni).idxs.map((i) => list[i]);
  const cutoff = nw.day - USUAL_RULES.JUMP_WINDOW_DAYS;
  let b90 = null;
  for (let i = run.length - 2; i >= 0; i -= 1) {
    if (run[i].day <= cutoff) { b90 = run[i]; break; }
  }
  if (!b90) b90 = run.length > 1 ? run[0] : null;
  if (!b90) return out;
  let n = 0;
  for (const r of run) if (r.day >= b90.day) n += 1;
  const h90 = hopBetween(b90, nw, kind);
  out.base90 = _uPublic(b90);
  out.change90 = h90.change;
  out.readings90 = n;
  out.rounded = out.rounded || h90.rounded;
  out.share = h90.change !== 0 ? c.change / h90.change : null;
  out.material90 = _uMinAbs(h90.lo, h90.hi) >= materialityFloor(kind, nw.value, u.median);
  const shareOk = n < USUAL_RULES.JUMP_MIN_READINGS
    || (out.share != null && out.share >= USUAL_RULES.JUMP_SHARE && Math.sign(c.change) === Math.sign(h90.change));
  // A rolling gauge swings; it never accumulates a "jump" (and is never tinted).
  out.isJump = kind !== 'rolling' && !!(j.unusual && out.material90 && shareOk);
  return out;
}

/**
 * comparePassport(points, opts) → the passport `compare` block (§4.1).
 */
function comparePassport(points, opts) {
  const jc = jumpCheck(points, opts);
  const c = jc.comparison;
  const u = jc.usual;
  return {
    from: c.base ? { n: c.base.value, date: c.base.date } : null,
    to: c.new ? { n: c.new.value, date: c.new.date } : null,
    sameSource: c.ok,
    reason: c.ok ? (c.withinRounding ? 'within_rounding' : null) : (c.reason === 'no_readings' ? 'too_little_history' : c.reason),
    basis: c.basis,
    delta: c.change,
    pct: c.pct,
    perWeek: c.perWeek,
    days: c.days,
    basisLabel: null,
    gapDays: c.gapDays,
    unusual: jc.judgement.known ? jc.judgement.unusual : null,
    usual: {
      median: u.ok ? u.median : null,
      lo: u.lo,
      hi: u.hi,
      k: u.k,
      from: u.from,
      to: u.to,
      stepAware: u.stepAware,
      // The judge's own inputs, so a drawing of the usual zone can probe the
      // SAME rule that set `unusual` (deck usualMarker, the followers board).
      kind: u.kind,
      mad: u.ok ? u.mad : null,
      step: u.step || 0,
    },
    stepShare: jc.share,
    jump: jc.isJump,
    switchDate: c.switch ? c.switch.date : null,
  };
}

/**
 * sharedBaseDate(members, windowStart, opts) → §4.3's one base date for a
 * cross-artist surface, for ONE metric family.
 *   members: [{ key, points, opts? }] — one series per artist; a member's own
 *            opts win over the shared `opts` (kind, rounding, endDate, …).
 *   windowStart: 'YYYY-MM-DD' — the base is on or before this day.
 * → { ok, reason, date, members: [key], excluded: [{ key, reason, switchDate }] }
 *   date: the latest day ≤ windowStart on which every member in `members`
 *         has a reading of its current measure run. Pass it to
 *         weeklyComparison / usualFor / comparePassport as `opts.baseDate`.
 *   excluded reasons: 'no_readings' · 'too_little_history' (nothing on or
 *         before windowStart) · 'measure_changed' (its current measure starts
 *         after windowStart; switchDate names the day).
 *   reason: null | 'no_window' | 'no_members' | 'no_common_date'.
 */
function sharedBaseDate(members, windowStart, opts) {
  const out = { ok: false, reason: null, date: null, members: [], excluded: [] };
  const wDay = _uDay(windowStart);
  if (wDay == null) { out.reason = 'no_window'; return out; }
  let common = null;
  const dateOf = new Map();
  for (const m of (Array.isArray(members) ? members : [])) {
    if (!m) continue;
    const key = m.key == null ? null : m.key;
    const mo = Object.assign({}, opts || {}, m.opts || {});
    delete mo.baseDate;
    const { list } = prepareReadings(m.points, mo);
    if (!list.length) { out.excluded.push({ key, reason: 'no_readings', switchDate: null }); continue; }
    const run = _measureRun(list, list.length - 1);
    const days = new Set();
    for (const i of run.idxs) {
      if (list[i].day <= wDay) { days.add(list[i].day); dateOf.set(list[i].day, list[i].date); }
    }
    if (!days.size) {
      const changed = run.prev >= 0 && list[0].day <= wDay;
      out.excluded.push({
        key,
        reason: changed ? 'measure_changed' : 'too_little_history',
        switchDate: changed ? list[run.start].date : null,
      });
      continue;
    }
    out.members.push(key);
    if (common == null) common = days;
    else common = new Set(Array.from(common).filter((d) => days.has(d)));
  }
  if (!out.members.length) { out.reason = 'no_members'; return out; }
  if (!common || !common.size) { out.reason = 'no_common_date'; return out; }
  const best = Math.max.apply(null, Array.from(common));
  out.ok = true;
  out.date = dateOf.get(best);
  return out;
}
// (end mirror)

module.exports = {
  USUAL_RULES,
  SERIES_KINDS,
  sourceFamily,
  strictSourceFamily,
  stepFor,
  prepareReadings,
  seamBetween,
  hopBetween,
  weeklyComparison,
  weeklyHops,
  usualFor,
  materialityFloor,
  judge,
  jumpCheck,
  comparePassport,
  sharedBaseDate,
  median: _uMedian,
  // internal helpers shared with usual-words.js / timing-context.js
  _uDay,
  _uNum,
  _uKind,
  _uMinAbs,
};
