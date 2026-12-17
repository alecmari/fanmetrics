// adapters/_shared/usual.js — the renderer twin of the ONE weekly comparison
// (Rule W), the ONE "usual", its words, and the K23 timing notes
// (optimize-16 wave 0b, unit 0.12, 2026-09-25). DESIGN-1.6 §4.3–§4.5.
//
// The definitions live in the main process:
//   electron/v2/read-models/presentation/usual.js          (block 1)
//   electron/v2/read-models/presentation/usual-words.js    (block 2)
//   electron/v2/read-models/presentation/timing-context.js (block 3)
// Each block below is a byte-for-byte copy of the text between that file's
// mirror markers, so a screen that works from a series it loaded itself says
// exactly what the read models, the menu bar and Report say.
// tests/opt-w0b-u12-parity.test.js compares the text of every block and runs
// both sides over the clone fixtures. Edit the main files, then copy the
// blocks here — never edit one side alone.
//
// Renderer law: vanilla ESM, pure, no DOM, no fetch, no Node, no clock. The
// strings returned here are plain text: escape them (escapeHtml) where they
// are interpolated into markup.

// ── block 1: usual.js ──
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

// ── block 2: usual-words.js ──
// (begin mirror — keep identical)
const WORDS_MINUS = '−';
const WORDS_MONTHS = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
const PLATFORM_NAMES = Object.freeze({
  instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', youtube: 'YouTube',
  youtubemusic: 'YouTube Music', spotify: 'Spotify', applemusic: 'Apple Music', apple: 'Apple Music',
  amazon: 'Amazon Music', pandora: 'Pandora', soundcloud: 'SoundCloud', twitch: 'Twitch',
});

function _wGroup(n) {
  const s = String(Math.round(Math.abs(n)));
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** wSigned(n) → "+8,851" · "−269" · "0" (rounded to a whole number). */
function wSigned(n) {
  const v = _uNum(n);
  if (v == null) return null;
  const r = Math.round(v);
  if (r === 0) return '0';
  return (r > 0 ? '+' : WORDS_MINUS) + _wGroup(r);
}

/** wCount(n) → "27,951". */
function wCount(n) {
  const v = _uNum(n);
  if (v == null) return null;
  return (Math.round(v) < 0 ? WORDS_MINUS : '') + _wGroup(v);
}

/** wRatio(r) → two significant figures: "3.7×", "12×", "220×". */
function wRatio(r) {
  const v = _uNum(r);
  if (v == null) return null;
  const p = Number(Math.abs(v).toPrecision(2));
  return (p >= 100 ? _wGroup(p) : (p < 10 ? p.toFixed(1) : String(p))) + '×';
}

/** wDay('2026-09-21', refYear) → "Sep 21" · "Sep 21, 2025". */
function wDay(date, refYear) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date == null ? '' : date));
  if (!m) return null;
  const y = Number(m[1]);
  const out = WORDS_MONTHS[Number(m[2]) - 1] + ' ' + Number(m[3]);
  return refYear != null && Number(refYear) !== y ? out + ', ' + y : out;
}

function _wRefYear(u, opts) {
  if (opts && opts.refYear != null) return Number(opts.refYear);
  const c = u && u.comparison ? u.comparison : u;
  const d = c && c.new ? c.new.date : null;
  return d ? Number(String(d).slice(0, 4)) : null;
}

/** platformName('youtubemusic') → "YouTube Music" (unknown keys pass through). */
function platformName(key) {
  const k = String(key == null ? '' : key).toLowerCase().replace(/_\d+$/, '');
  return PLATFORM_NAMES[k] || (key == null ? null : String(key));
}

/** usualValueText(u) → "+18" · "±85" (rolling) · null when there is no usual. */
function usualValueText(u) {
  if (!u || !u.ok) return null;
  if (u.kind === 'rolling') return '±' + _wGroup(u.median);
  return wSigned(u.median);
}

/**
 * rangeClause(u) → "the last 8 weeks ran −7 to +68" when the hops are the
 * last k back-to-back weeks; otherwise "8 weekly changes since Jul 13 ran −5 to +10".
 */
function rangeClause(u, opts) {
  if (!u || !u.k) return null;
  const lo = wSigned(u.lo);
  const hi = wSigned(u.hi);
  const span = lo === hi ? 'were all ' + lo : 'ran ' + lo + ' to ' + hi;
  if (u.contiguous) return 'the last ' + u.k + (u.k === 1 ? ' week ' : ' weeks ') + span;
  return u.k + (u.k === 1 ? ' weekly change since ' : ' weekly changes since ') + wDay(u.from, _wRefYear(u, opts)) + ' ' + span;
}

function _wRoundingClause(u, opts) {
  const name = platformName(opts && opts.platform) || 'the platform';
  return 'a usual week is smaller than ' + name + '’s rounding (nearest ' + _wGroup(u.step) + ')';
}

/**
 * usualSentence(u, opts) → the tile / card / About-card sentence:
 *   "A usual week is about +18 (the last 8 weeks ran −7 to +68)"
 *   "A usual week moves about ±85 (the last 8 weeks ran −147 to +148)"
 *   "Not enough history to say what is usual yet (2 of 4)"
 *   "A usual week is smaller than YouTube's rounding (nearest 10)"
 * opts: { platform, refYear, range: false to drop the range clause }
 */
function usualSentence(u, opts) {
  const o = opts || {};
  if (!u) return null;
  if (!u.ok) return 'Not enough history to say what is usual yet (' + (u.k || 0) + ' of ' + (u.need || 4) + ')';
  if (u.allWithinStep) {
    const c = _wRoundingClause(u, o);
    return c.charAt(0).toUpperCase() + c.slice(1);
  }
  const head = u.kind === 'rolling'
    ? 'A usual week moves about ' + usualValueText(u)
    : 'A usual week is about ' + usualValueText(u);
  if (o.range === false) return head;
  const r = rangeClause(u, o);
  return r ? head + ' (' + r + ')' : head;
}

// The ladder band of a ratio (move / usual).
function _wBand(r) {
  if (r < 0) return 'reverse';
  if (r > 10) return 'far';
  if (r >= 2.5) return 'multiple';
  if (r > 1.5) return 'higher';
  if (r >= 0.67) return 'about';
  return 'below';
}

// True when a rounded change's interval reaches past its own point's band.
function _wSpansBands(c, bandOf) {
  const lo = c.perWeekLo;
  const hi = c.perWeekHi;
  if (lo == null || hi == null || lo === hi) return false;
  const b = bandOf(c.perWeek);
  return bandOf(lo) !== b || bandOf(hi) !== b;
}

/**
 * ladderPhrase(comparison, usual, judgement, opts) → the §4.4 phrase, or null
 * when the change itself is not comparable. The first letter is lower case
 * except for the sentence forms ("A usual week is about …", "Not enough …").
 */
function ladderPhrase(c, u, j, opts) {
  const o = opts || {};
  if (!c || !c.ok) return null;
  if (!u || !u.ok) return 'Not enough history to say what is usual yet (' + ((u && u.k) || 0) + ' of ' + ((u && u.need) || 4) + ')';
  if (u.allWithinStep) return _wRoundingClause(u, o);
  const S = usualValueText(u);
  if (u.kind === 'rolling') {
    const swingBand = (x) => (Math.abs(x) > u.median ? 'larger' : 'within');
    if (_wSpansBands(c, swingBand)) return 'A usual week moves about ' + S + '.';
    return (swingBand(c.perWeek) === 'larger' ? 'larger than' : 'within') + ' a usual week’s swing (' + S + ')';
  }
  const unusual = !!(j && j.unusual);
  if (Math.round(u.median) === 0) return 'A usual week is about ' + S + '.';
  if (_wSpansBands(c, (x) => _wBand(x / u.median))) return 'A usual week is about ' + S + '.';
  const r = c.perWeek / u.median;
  if (r < 0) return unusual ? 'a reversal: a usual week is about ' + S : 'A usual week is about ' + S + '.';
  if (r > 10) return 'A usual week is about ' + S + '.';
  if (r >= 2.5) return 'about ' + wRatio(r) + ' a usual week (' + S + ')';
  if (r > 1.5) return 'higher than a usual week (' + S + ')';
  if (r >= 0.67) return 'about usual (a usual week is ' + S + ')';
  return 'about ' + Math.round((1 - r) * 100) + '% below a usual week (' + S + ')';
}

/** turnWord(judgement) → "turned up" · "turned down" · null (only when unusual). */
function turnWord(j) {
  if (!j || !j.unusual || !j.direction) return null;
  return j.direction === 'up' ? 'turned up' : 'turned down';
}

/**
 * changeText(comparison, opts) → Rule W's printed change.
 *   "+8,851 vs 27,951 · Sep 14"
 *   "+362 vs 2,196 · Sep 12" (6 to 8 days apart: no "over")
 *   "+362 vs 2,196 · Sep 11, over 9 days (about +282 a week)"
 *   "≈ +1,809 vs 488,933 · Sep 13, over 11 days (about +1,151 a week) (gap)"
 *   "No measurable change vs 6,260 · Sep 14" (rounded, smaller than one step;
 *     a change of a full step prints "≈ +10 vs 6,260 · Aug 5")
 *   "Not comparable: measure changed Sep 21; −2 vs Sep 21 (first reading as followers)"
 *   "Not enough history yet" when there is no reading ≥ 6 days earlier.
 * opts: { noun, refYear }. A rounded change carries "≈".
 */
function changeText(c, opts) {
  const o = opts || {};
  if (!c) return null;
  const ry = _wRefYear(c, o);
  if (!c.ok) {
    if (c.switch) {
      let s = 'Not comparable: measure changed ' + wDay(c.switch.date, ry);
      const ss = c.switch.sinceSwitch;
      if (ss) {
        s += '; ' + wSigned(ss.change) + ' vs ' + wDay(ss.from.date, ry)
          + (o.noun ? ' (first reading as ' + o.noun + ')' : ' (first reading after the change)');
      }
      return s;
    }
    return 'Not enough history yet';
  }
  // A display-rounded base carries ≈ like the change does ("≈ +460 vs ≈ 6,260").
  const basis = ' vs ' + (c.base && c.base.step > 0 ? '≈ ' : '') + wCount(c.base.value) + ' · ' + wDay(c.base.date, ry);
  if (c.withinRounding) return 'No measurable change' + basis;
  let s = (c.rounded ? '≈ ' : '') + wSigned(c.change) + basis;
  if (c.over) s += ', over ' + c.days + ' days (about ' + wSigned(c.perWeek) + ' a week)';
  if (c.gap) s += ' (gap)';
  return s;
}
// (end mirror)

// ── block 3: timing-context.js ──
// (begin mirror — keep identical)
const TIMING_RULES = Object.freeze({
  BASE_RATE_WEEKS: 12,
  BASE_RATE_MIN_WITH_POSTS: 3,
  LIST_POSTS_MAX: 3,
});

const BANNED_CAUSAL_VERBS = Object.freeze(['drove', 'caused', 'because', 'thanks to', 'boosted', 'led to']);
const ALLOWED_TIMING_PHRASES = Object.freeze(['around the same time', 'between these readings', 'after']);

const POST_TYPE_WORDS = Object.freeze({
  reel: 'reel', image: 'photo', photo: 'photo', picture: 'photo', video: 'video', short: 'short',
  shorts: 'short', carousel: 'carousel', album: 'carousel', sidecar: 'carousel', story: 'story',
  live: 'live video', clip: 'clip', text: 'post', status: 'post', link: 'post',
});

const _T_BANNED_RE = new RegExp('\\b(' + BANNED_CAUSAL_VERBS.map((v) => v.replace(/ /g, '\\s+')).join('|') + ')\\b', 'i');

/** causalVerbIn(text) → the first banned causal verb found, or null. */
function causalVerbIn(text) {
  const m = _T_BANNED_RE.exec(String(text == null ? '' : text));
  return m ? m[1].toLowerCase().replace(/\s+/g, ' ') : null;
}

/** postTypeWord('image') → "photo"; unknown or missing → "post". */
function postTypeWord(type) {
  const k = String(type == null ? '' : type).toLowerCase().trim();
  return POST_TYPE_WORDS[k] || 'post';
}

// A reading's capture instant in ms, and whether only its day is known.
function _tInstant(r) {
  const at = r && r.at != null ? String(r.at) : '';
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(at)) {
    const t = Date.parse(at.replace(' ', 'T'));
    if (Number.isFinite(t)) return { ms: t, dayOnly: false };
  }
  const d = _uDay(r && (r.date || at));
  if (d == null) return null;
  return { ms: (d + 1) * 86400000 - 1, dayOnly: true };
}

function _tPostMs(p) {
  const s = p && (p.publishedAt != null ? p.publishedAt : p.published_at);
  if (s == null || s === '') return null;
  const t = Date.parse(String(s).replace(' ', 'T'));
  return Number.isFinite(t) ? t : null;
}

// §4.2: the day basis is America/Chicago. A post's day and precision follow
// post-performance publishInfo exactly: a bare date or a UTC-midnight stamp is
// known only to its written day ('day'); a stamp with a millisecond fraction
// was worked back from a relative label ('estimated', printed "~Sep 16"); a
// Central-midnight stamp is 'day'; anything else is 'exact'. Every instant is
// filed on its Central calendar day (Elias Thorne's YouTube short 1646, published
// 03:01Z Sep 16 = 10:01 PM Sep 15 Central, is "the Sep 15 short").
let _tCtFmt = null;
function _tCentral(ms) {
  if (!_tCtFmt) {
    _tCtFmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
  }
  const o = {};
  for (const part of _tCtFmt.formatToParts(new Date(ms))) o[part.type] = part.value;
  return { day: o.year + '-' + o.month + '-' + o.day, midnight: (+o.hour % 24) === 0 && +o.minute === 0 && +o.second === 0 };
}

function _tPublish(p, t) {
  const s = String(p && (p.publishedAt != null ? p.publishedAt : p.published_at)).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return { day: s, precision: 'day' };
  if (/T00:00(:00(\.0+)?)?(Z|[+-]00:?00)$/.test(s)) return { day: s.slice(0, 10), precision: 'day' };
  const c = _tCentral(t);
  if (t % 1000 !== 0) return { day: c.day, precision: 'estimated' };
  return { day: c.day, precision: c.midnight ? 'day' : 'exact' };
}

/**
 * postsInInterval(posts, base, next) → { posts, undated, dayOnly }
 * `posts` [{ id, publishedAt | published_at, type | post_type, caption? }] for
 * ONE account; base / next are readings ({ date, at }). Returned posts are
 * ascending by publish time: { id, publishedAt, date (Central day), precision
 * ('exact' | 'day' | 'estimated'), type, typeWord, caption }.
 */
function postsInInterval(posts, base, next) {
  const a = _tInstant(base);
  const b = _tInstant(next);
  const out = { posts: [], undated: 0, dayOnly: !!((a && a.dayOnly) || (b && b.dayOnly)) };
  if (!a || !b) return out;
  const list = [];
  for (const p of (Array.isArray(posts) ? posts : [])) {
    if (!p) continue;
    const t = _tPostMs(p);
    if (t == null) { out.undated += 1; continue; }
    if (t > a.ms && t <= b.ms) list.push([t, p]);
  }
  list.sort((x, y) => x[0] - y[0]);
  out.posts = list.map(([t, p]) => {
    const type = p.type != null ? p.type : p.post_type;
    const pub = _tPublish(p, t);
    return {
      id: p.id == null ? null : p.id,
      publishedAt: new Date(t).toISOString(),
      date: pub.day,
      precision: pub.precision,
      type: type == null ? null : String(type),
      typeWord: postTypeWord(type),
      caption: p.caption == null ? null : String(p.caption),
    };
  });
  return out;
}

/** timingPrecisionDays(base, next) → days between the readings (+1 when a capture time is unknown). */
function timingPrecisionDays(base, next) {
  const a = _uDay(base && base.date);
  const b = _uDay(next && next.date);
  if (a == null || b == null) return null;
  const ia = _tInstant(base);
  const ib = _tInstant(next);
  return (b - a) + ((ia && ia.dayOnly) || (ib && ib.dayOnly) ? 1 : 0);
}

/**
 * baseRate(points, posts, usual, opts) → the per-interval base rate for the
 * hop that ends on the newest reading, over the 12 weeks before its base.
 *   → { window: { from, to, weeks }, intervals, withPosts, withPostsNoJump,
 *       maxHop, maxHopWithPosts, enough, list }
 * `usual` (usual.js usualFor) judges each earlier interval; without one,
 * withPostsNoJump is null.
 */
function baseRate(points, posts, usual, opts) {
  const o = opts || {};
  const weeks = o.weeks == null ? TIMING_RULES.BASE_RATE_WEEKS : o.weeks;
  const cmp = usual && usual.comparison ? usual.comparison : null;
  const out = {
    window: null, intervals: 0, withPosts: 0, withPostsNoJump: null, maxHop: null,
    maxHopWithPosts: null, enough: false, list: [],
  };
  const baseDate = cmp && cmp.ok && cmp.base ? cmp.base.date : null;
  if (!baseDate) return out;
  const { list } = prepareReadings(points, o);
  let bi = -1;
  for (let i = list.length - 1; i >= 0; i -= 1) if (list[i].date === baseDate) { bi = i; break; }
  if (bi < 0) return out;
  const { hops } = weeklyHops(list, bi, { kind: o.kind, maxHops: Infinity, lookbackDays: weeks * 7 });
  const byDate = new Map(list.map((r) => [r.date, r]));
  let noJump = 0;
  for (const h of hops) {
    const a = byDate.get(h.from);
    const b = byDate.get(h.to);
    const inside = postsInInterval(posts, a, b).posts;
    let unusual = null;
    if (usual && usual.ok) {
      unusual = !!judge({
        ok: true, kind: usual.kind, perWeek: h.perWeek, perWeekLo: h.perWeekLo, perWeekHi: h.perWeekHi,
        new: { value: b.value, step: b.step },
      }, usual).unusual;
    }
    const row = { from: h.from, to: h.to, days: h.days, change: h.change, perWeek: h.perWeek, posts: inside.length, unusual };
    out.list.push(row);
    if (inside.length) {
      out.withPosts += 1;
      if (unusual === false) noJump += 1;
      if (!out.maxHopWithPosts || Math.abs(h.perWeek) > Math.abs(out.maxHopWithPosts.perWeek)) out.maxHopWithPosts = row;
    }
    if (!out.maxHop || Math.abs(h.perWeek) > Math.abs(out.maxHop.perWeek)) out.maxHop = row;
  }
  out.intervals = hops.length;
  out.withPostsNoJump = usual && usual.ok ? noJump : null;
  if (hops.length) {
    const from = hops[hops.length - 1].from;
    out.window = { from, to: baseDate, weeks: Math.round((_uDay(baseDate) - _uDay(from)) / 7) };
  }
  out.enough = out.withPosts >= TIMING_RULES.BASE_RATE_MIN_WITH_POSTS;
  return out;
}

function _tJoin(items) {
  if (items.length <= 1) return items.join('');
  return items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
}

function _tRefYear(c, opts) {
  if (opts && opts.refYear != null) return Number(opts.refYear);
  return c && c.new ? Number(String(c.new.date).slice(0, 4)) : null;
}

// A post's day in a phrase: "Sep 15", or "~Sep 16" when it was estimated.
function _tPostDay(p, refYear) {
  return (p && p.precision === 'estimated' ? '~' : '') + wDay(p.date, refYear);
}

/** postsPhrase(posts, refYear) → "the Sep 15 reel and the ~Sep 16 video" · "4 posts, the first Sep 8 and the last Sep 14". */
function postsPhrase(list, refYear) {
  const ps = Array.isArray(list) ? list : [];
  if (!ps.length) return null;
  if (ps.length > TIMING_RULES.LIST_POSTS_MAX) {
    return ps.length + ' posts, the first ' + _tPostDay(ps[0], refYear) + ' and the last ' + _tPostDay(ps[ps.length - 1], refYear);
  }
  return _tJoin(ps.map((p) => 'the ' + _tPostDay(p, refYear) + ' ' + p.typeWord));
}

function _tApart(days) {
  if (days === 7) return 'a week';
  if (days === 14) return 'two weeks';
  if (days === 1) return 'a day';
  return days + ' days';
}

/**
 * timingNote(points, posts, usual, opts) → the K23 parts for the hop that
 * ends on the newest reading:
 *   { ok, interval: { from, to, days, precisionDays }, posts, undated,
 *     baseRate, lead, baseRateText, parts, context }
 *   parts         { phrase: 'around the same time as',
 *                   sameTime: "around the same time as the Sep 15 reel and the
 *                     Sep 17 photo" | null (no posts in the interval),
 *                   precisionDays: 7, precisionText: "±7 days",
 *                   caveat: "timing only; readings are a week apart",
 *                   baseRateText (as below),
 *                   noJumpText: "7 of those 8 had no unusual move." ·
 *                     "None of those 8 had an unusual move." | null }
 *   lead          "Posted between the Sep 14 and Sep 21 readings (timing only,
 *                 ±7 days): the Sep 15 reel and the Sep 17 photo."
 *                 "No posts on this account between the Sep 14 and Sep 21 readings."
 *   baseRateText  "In the 12 weeks before, 8 of 12 weekly intervals on this
 *                 account had posts, and the largest weekly move was +244."
 *                 · "Too few earlier posts to judge (2 of 12 weekly intervals
 *                 in the 12 weeks before had posts)."
 *   context       the passport's `context` block.
 */
function timingNote(points, posts, usual, opts) {
  const o = opts || {};
  const c = usual && usual.comparison ? usual.comparison : null;
  const out = {
    ok: false, interval: null, posts: [], undated: 0, baseRate: null, lead: null, baseRateText: null, parts: null,
    context: null,
  };
  if (!c || !c.ok) return out;
  const ry = _tRefYear(c, o);
  const inside = postsInInterval(posts, c.base, c.new);
  const precision = timingPrecisionDays(c.base, c.new);
  out.ok = true;
  out.interval = { from: c.base.date, to: c.new.date, days: c.days, precisionDays: precision };
  out.posts = inside.posts;
  out.undated = inside.undated;
  const between = 'between the ' + wDay(c.base.date, ry) + ' and ' + wDay(c.new.date, ry) + ' readings';
  const precisionText = '±' + precision + (precision === 1 ? ' day' : ' days');
  out.lead = inside.posts.length
    ? 'Posted ' + between + ' (timing only, ' + precisionText + '): ' + postsPhrase(inside.posts, ry) + '.'
    : 'No posts on this account ' + between + '.';
  const br = baseRate(points, posts, usual, o);
  out.baseRate = br;
  if (br.intervals) {
    const w = br.window.weeks;
    const inWeeks = 'in the ' + w + (w === 1 ? ' week' : ' weeks') + ' before';
    const counts = br.withPosts + ' of ' + br.intervals + ' weekly intervals';
    out.baseRateText = br.enough
      ? 'In the ' + w + (w === 1 ? ' week' : ' weeks') + ' before, ' + counts + ' on this account had posts, and the largest weekly move was ' + wSigned(br.maxHop.perWeek) + '.'
      : 'Too few earlier posts to judge (' + counts + ' ' + inWeeks + ' had posts).';
  } else {
    out.baseRateText = 'Too few earlier posts to judge (no earlier weekly readings).';
  }
  const dayOnly = !!inside.dayOnly;
  out.parts = {
    phrase: 'around the same time as',
    sameTime: inside.posts.length ? 'around the same time as ' + postsPhrase(inside.posts, ry) : null,
    precisionDays: precision,
    precisionText,
    caveat: 'timing only; readings are ' + _tApart(c.days) + ' apart' + (dayOnly ? ', capture time not recorded' : ''),
    baseRateText: out.baseRateText,
    noJumpText: br.enough && br.withPostsNoJump != null
      ? (br.withPostsNoJump === br.withPosts
        ? 'None of those ' + br.withPosts + ' had an unusual move.'
        : br.withPostsNoJump + ' of those ' + br.withPosts + ' had no unusual move.')
      : null,
  };
  out.context = {
    postsInInterval: inside.posts,
    baseRate: {
      intervals: br.intervals,
      withPosts: br.withPosts,
      withPostsNoJump: br.withPostsNoJump,
      maxHop: br.maxHop ? br.maxHop.perWeek : null,
      window: br.window,
      enough: br.enough,
    },
  };
  return out;
}

/**
 * shareWords(share, rounded) → "96%" · "about 96%" / "nearly all" (rounded).
 */
function shareWords(share, rounded) {
  if (share == null || !Number.isFinite(share)) return null;
  const pct = Math.round(share * 100);
  if (!rounded) return pct + '%';
  return pct >= 95 ? 'nearly all' : 'about ' + pct + '%';
}

/**
 * jumpWords(jump, opts) → null unless jump.isJump (never for a rolling
 * gauge); else { glyph: '⚑', headline, share, shareText }
 *   headline  "Unusual jump: +8,851 in the week to Sep 21 (a usual week is about +18)"
 *             "Unusual jump: ≈ +460 in the week to Sep 21 (a usual week is smaller
 *             than YouTube’s rounding, nearest 10)"
 *             A hop over 8 days: "… over 10 days to Sep 24 (about +N a week; …)".
 *   shareText "96% of the change over the last 90 days came between these two readings."
 * opts: { platform, refYear }
 */
function jumpWords(jump, opts) {
  const o = opts || {};
  if (!jump || !jump.isJump) return null;
  const c = jump.comparison;
  const u = jump.usual;
  const ry = _tRefYear(c, o);
  const approx = c.rounded ? '\u2248\u2009' : '';
  const usualText = u.allWithinStep
    ? 'a usual week is smaller than ' + (platformName(o.platform) || 'the platform') + '\u2019s rounding, nearest ' + wCount(u.step)
    : 'a usual week is about ' + usualValueText(u);
  const when = c.over
    ? 'over ' + c.days + ' days to ' + wDay(c.new.date, ry) + ' (about ' + wSigned(c.perWeek) + ' a week; ' + usualText + ')'
    : 'in the week to ' + wDay(c.new.date, ry) + ' (' + usualText + ')';
  const share = shareWords(jump.share, jump.rounded);
  return {
    glyph: '⚑',
    headline: 'Unusual jump: ' + approx + wSigned(c.change) + ' ' + when,
    share,
    shareText: share
      ? share.charAt(0).toUpperCase() + share.slice(1) + ' of the change over the last 90 days came between these two readings.'
      : null,
  };
}
// (end mirror)

// ── renderer-only: rounding the readings only APPEAR to use ──────────────────
// (optimize-16 w1f integration, 2026-09-25). When every reading that carries
// the step is untagged and its step was INFERRED (adapters/_shared/passport.js
// untaggedRoundedStep: "looks rounded"), nothing recorded that the platform
// rounded it, so the sentence never says "TikTok's rounding". The caller says
// so with opts.roundingInferred; without it these are the mirror functions
// exactly (the u12 parity test runs them with no such option).
const INFERRED_ROUNDING = 'the rounding these readings appear to use';

function _inferredRoundingClause(u) {
  return 'a usual week is smaller than ' + INFERRED_ROUNDING + ' (nearest ' + _wGroup(u.step) + ')';
}

function usualSentenceWords(u, opts) {
  const o = opts || {};
  if (o.roundingInferred && u && u.ok && u.allWithinStep) {
    const c = _inferredRoundingClause(u);
    return c.charAt(0).toUpperCase() + c.slice(1);
  }
  return usualSentence(u, opts);
}

function ladderPhraseWords(c, u, j, opts) {
  const o = opts || {};
  if (o.roundingInferred && c && c.ok && u && u.ok && u.allWithinStep) return _inferredRoundingClause(u);
  return ladderPhrase(c, u, j, opts);
}

function jumpWordsInferred(jump, opts) {
  const w = jumpWords(jump, opts);
  const o = opts || {};
  if (!w || !o.roundingInferred || !jump.usual || !jump.usual.allWithinStep) return w;
  const said = (platformName(o.platform) || 'the platform') + '\u2019s rounding, nearest ';
  return { ...w, headline: w.headline.split(said).join(INFERRED_ROUNDING + ', nearest ') };
}

export {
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
  _uMedian as median,
  PLATFORM_NAMES,
  wSigned,
  wCount,
  wRatio,
  wDay,
  platformName,
  usualValueText,
  rangeClause,
  usualSentenceWords as usualSentence,
  ladderPhraseWords as ladderPhrase,
  turnWord,
  changeText,
  TIMING_RULES,
  BANNED_CAUSAL_VERBS,
  ALLOWED_TIMING_PHRASES,
  POST_TYPE_WORDS,
  causalVerbIn,
  postTypeWord,
  postsInInterval,
  timingPrecisionDays,
  baseRate,
  postsPhrase,
  timingNote,
  shareWords,
  jumpWordsInferred as jumpWords,
};
