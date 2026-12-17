// adapters/post-captures.js — the post page's capture series (1.6 post page,
// owner-approved round 3 of .sa-work/mocks/content-audience/post-page.html).
//
// Input: one upload's captures — the post-detail read model's `captures`
// (one row per capture, already deduped per hour), or, while that read is in
// flight, the post-history `history` (one row per day). Output: pure shapes the
// "Since it was posted" rows and the "Every capture" table draw.
//
// Honesty rules held here, so no view can break them:
//   · an absent reading is null, never 0 — a point with null for the metric is
//     simply not a point for that metric, and a change next to an absent value
//     is null ("—");
//   · nothing is added across uploads — every function takes ONE upload;
//   · the x value is time since posting; with no publish time the origin is the
//     first capture and `origin` says so;
//   · a gap longer than 3× the median interval is a GAP (dashed, "no reading"),
//     never an interpolated measurement;
//   · the per-day rate is rounded and marked approximate by the caller (≈).
// Pure: no DOM, no window.api, no wall clock.

export const METRICS = Object.freeze([
  { key: 'views', label: 'Views' },
  { key: 'likes', label: 'Likes' },
  { key: 'comments', label: 'Comments' },
  { key: 'shares', label: 'Shares' },
  { key: 'saves', label: 'Saves', optional: true },
]);

export const RANGES = Object.freeze([
  { id: '48h', label: 'First 48 h', days: 2 },
  { id: '7d', label: '7 d', days: 7 },
  { id: '30d', label: '30 d', days: 30 },
  { id: '90d', label: '90 d', days: 90 },
  { id: 'all', label: 'All', days: null },
]);

export const GAP_FACTOR = 3;
const DAY_MS = 86400000;

function _ms(at) {
  if (at == null) return null;
  const t = Date.parse(String(at));
  return Number.isFinite(t) ? t : null;
}

function _num(v) {
  return (typeof v === 'number' && Number.isFinite(v)) ? v : null;
}

export function rangeOf(id) {
  return RANGES.find((r) => r.id === id) || RANGES[RANGES.length - 1];
}

export function metricOf(key) {
  return METRICS.find((m) => m.key === key) || METRICS[0];
}

/**
 * capturesFor(upload, detail) → [{ at, t, views, likes, comments, shares, saves }] ASC.
 * The detail's per-capture rows when the read answered; else the upload's
 * day-collapsed history (`source` says which).
 */
export function capturesFor(upload, detail) {
  const fromDetail = detail && Array.isArray(detail.captures);
  const raw = fromDetail ? detail.captures : (upload && Array.isArray(upload.history) ? upload.history : []);
  const out = [];
  for (const r of raw) {
    if (!r) continue;
    const at = r.capturedAt != null ? String(r.capturedAt) : (r.day ? `${r.day}T12:00:00.000Z` : null);
    const t = _ms(at);
    if (t == null) continue;
    out.push({
      at, t,
      views: _num(r.views), likes: _num(r.likes), comments: _num(r.comments),
      shares: _num(r.shares), saves: _num(r.saves),
    });
  }
  out.sort((a, b) => a.t - b.t);
  return { list: out, source: fromDetail ? 'captures' : 'history' };
}

/** hasMetric(list, key) → true when at least one capture read `key`. */
export function hasMetric(list, key) {
  return Array.isArray(list) && list.some((c) => c[key] != null);
}

/** The origin of the x axis: the publish time, else the first capture. */
export function originOf(publishedAt, list) {
  const pub = _ms(publishedAt);
  if (pub != null) return { t: pub, kind: 'posted' };
  const first = Array.isArray(list) && list.length ? list[0].t : null;
  return first == null ? null : { t: first, kind: 'first-reading' };
}

/**
 * seriesOf(list, key, origin) → [{ at, t, age (days), v }] for the captures
 * that read `key`. Never a 0 for an absent reading.
 */
export function seriesOf(list, key, origin) {
  if (!origin || !Array.isArray(list)) return [];
  return list.filter((c) => c[key] != null)
    .map((c) => ({ at: c.at, t: c.t, age: Math.max(0, (c.t - origin.t) / DAY_MS), v: c[key] }));
}

/** inRange(points, rangeId) → the points whose age is inside the range. */
export function inRange(points, rangeId) {
  const r = rangeOf(rangeId);
  if (r.days == null) return points.slice();
  return points.filter((p) => p.age <= r.days);
}

function _median(xs) {
  if (!xs.length) return null;
  const s = xs.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * segmentsOf(points) → [{ from, to, gap, gapDays, gapMs }] between consecutive
 * points. `gap` when the interval is more than GAP_FACTOR × the median
 * interval (with ≥ 3 intervals to judge a median; fewer: never a gap).
 */
export function segmentsOf(points) {
  const out = [];
  if (!Array.isArray(points) || points.length < 2) return out;
  const dts = [];
  for (let i = 1; i < points.length; i += 1) dts.push(points[i].t - points[i - 1].t);
  const med = dts.length >= 3 ? _median(dts) : null;
  for (let i = 1; i < points.length; i += 1) {
    const dt = dts[i - 1];
    const gap = med != null && med > 0 && dt > GAP_FACTOR * med;
    out.push({ from: points[i - 1], to: points[i], gap, gapMs: dt, gapDays: dt / DAY_MS });
  }
  return out;
}

/** gapLabel(ms) → "3 d" / "14 h" (whole units, rounded). */
export function spanLabel(ms) {
  if (!(ms >= 0)) return '';
  const h = ms / 3600000;
  if (h < 36) return `${Math.max(1, Math.round(h))} h`;
  return `${Math.round(ms / DAY_MS)} d`;
}

/**
 * summaryOf(points) → null for none; else
 *   { count, first, last, delta (null with one point), fromAge, toAge,
 *     lastInterval: { delta, ms, perDay } | null }
 * `perDay` is the last interval's change scaled to a day, ROUNDED (≈).
 */
export function summaryOf(points) {
  if (!Array.isArray(points) || !points.length) return null;
  const first = points[0];
  const last = points[points.length - 1];
  let lastInterval = null;
  if (points.length >= 2) {
    const prev = points[points.length - 2];
    const ms = last.t - prev.t;
    const delta = last.v - prev.v;
    lastInterval = { delta, ms, perDay: ms > 0 ? Math.round((delta * DAY_MS) / ms) : null };
  }
  return {
    count: points.length,
    first, last,
    delta: points.length >= 2 ? last.v - first.v : null,
    fromAge: first.age, toAge: last.age,
    lastInterval,
  };
}

/**
 * stepRows(list, key, origin) → every capture, NEWEST first:
 *   [{ at, age, v (null = absent), change (null when v or the previous
 *      capture's value is absent) }]
 * "Previous capture" is the capture right before it, whatever it read — an
 * absent previous value gives no change rather than a change across a gap.
 */
export function stepRows(list, key, origin) {
  if (!Array.isArray(list)) return [];
  const rows = list.map((c, i) => {
    const v = c[key] != null ? c[key] : null;
    const pv = i > 0 ? list[i - 1][key] : null;
    return {
      at: c.at,
      age: origin ? Math.max(0, (c.t - origin.t) / DAY_MS) : null,
      v,
      change: (v != null && pv != null) ? v - pv : null,
    };
  });
  return rows.reverse();
}

/** niceScale(lo, hi) → a y domain that never collapses (a flat run gets ±1). */
export function yDomain(points) {
  if (!points.length) return null;
  let lo = Infinity; let hi = -Infinity;
  for (const p of points) { if (p.v < lo) lo = p.v; if (p.v > hi) hi = p.v; }
  if (lo === hi) { lo -= 1; hi += 1; }
  return { lo, hi };
}

// ---------------------------------------------------------------------------
// FIRST-48 h SHARE (1.6 B6 #40, post trajectories reframed)
// ---------------------------------------------------------------------------
// "What share of this upload's total (to its latest capture) arrived in its
// first 48 hours." Captures are irregular, so the value AT 48 h is read from
// the real captures: exact when one sits on 48 h, else interpolated on a
// straight line between the last capture before and the first capture after
// it. Never extrapolated: with no capture on each side of 48 h there is no
// share, and `reason` says why. One upload only; never summed.
export const FIRST_WINDOW_HOURS = 48;

/**
 * firstWindowShare(list, key, origin, { hours }) →
 *   { share, at48, total, interpolated, before, after, reason }
 * `share` is null (shown "—") with a `reason` sentence when it can't be told.
 */
export function firstWindowShare(list, key, origin, { hours = FIRST_WINDOW_HOURS } = {}) {
  const none = (reason) => ({ share: null, at48: null, total: null, lastAt: null, interpolated: false, before: null, after: null, reason });
  if (!origin || origin.kind !== 'posted') return none('The publish time was not captured, so the first 48 hours have no start.');
  const pts = seriesOf(list, key, origin);
  if (!pts.length) return none('No reading of this figure was captured.');
  const cut = origin.t + hours * 3600000;
  const last = pts[pts.length - 1];
  if (last.t <= cut) return none(`The latest capture is inside the first ${hours} hours, so the post has no total beyond them yet.`);
  let before = null;
  let after = null;
  for (const p of pts) {
    if (p.t <= cut) before = p;
    else if (!after) after = p;
  }
  if (!before) return none(`No capture was taken in the first ${hours} hours; the first reading came later, and the share is never guessed.`);
  if (!(last.v > 0)) return none('The latest reading is 0, so there is no share to take.');
  let at48;
  let interpolated = false;
  if (before.t === cut) at48 = before.v;
  else {
    interpolated = true;
    const f = (cut - before.t) / (after.t - before.t);
    at48 = before.v + (after.v - before.v) * f;
  }
  const share = Math.max(0, Math.min(1, at48 / last.v));
  return { share, at48, total: last.v, lastAt: last.at, interpolated, before, after, reason: null };
}
