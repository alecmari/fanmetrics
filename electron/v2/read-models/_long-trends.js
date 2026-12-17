'use strict';

// _long-trends.js — release-18 "insights" unit (2026-10-26).
//
// The Fitness-style long trend: each core metric's LAST-90-DAY average set
// against its LAST-365-DAY average, read as up / down / flat with a percent.
// Pure arithmetic over readings the stores already hold — no new capture, no
// change to any existing number. The DB loader (`longTrendsFromDb`) is
// additive: the dashboard read model attaches its result as `longTrends`.
//
// THREE METRIC KINDS, because "the average" means a different thing for each:
//
//   gauge  a running total (followers). The average is the average DAILY GAIN
//          across the window: (last reading − first reading) ÷ days between
//          them. Comparing two levels of a running total would read "up" for
//          any account that ever grew.
//   level  a rolling figure that is already a rate (monthly listeners). The
//          average is the mean of the readings inside the window.
//   flow   a count of events per day (posts published). The average is events
//          per day across the window's whole days (a day with none counts as 0).
//
// HIDDEN UNTIL 180 DAYS. A metric whose history (first reading → anchor) is
// shorter than MIN_HISTORY_DAYS is `ready: false, reason: 'short-history'`;
// the renderer shows no arrow for it. Where history is 180–364 days the
// baseline is the history that exists (its own `days` says how long).
//
// PARTIAL PERIODS. Windows end on the ANCHOR — the newest reading, never the
// wall clock. A flow metric whose anchor is a day still in progress
// (`partialAnchor: true`) ends its windows the day before, so a half-counted
// day never reads as a slowdown. The posts flow is anchored on the newest
// SOCIAL capture (the last sweep that could have indexed a post) or the newest
// post, whichever is later — never on today: on a Mac that only sees synced
// data (or after a pause in sweeps) the days nobody looked would otherwise
// count as days with no posts and read as a false slowdown.
//
// FLAT. |pct| under FLAT_PCT is 'flat'. When the baseline average is 0 there is
// no percent (null) and the direction is the sign of the recent average.
// A relative band alone calls a dormant account's every wobble a trend (+8
// followers a year, none in the last 90 days, reads "down 100%"), so a change
// smaller than FLAT_ABS — counted over the 90-day window (followers, posts) or
// as the difference of the two means (monthly listeners) — is also 'flat', and
// carries `small: true` so the sentence can say "close to" instead of "in line".
//
// THE BASELINE'S NAME. Every kind names its baseline window the same way: the
// inclusive days from the first day of history (or the window start, when
// history is longer) to the anchor, capped at 365 — `baseline.window`. A level
// or gauge whose readings inside the window start more than WINDOW_GAP_DAYS
// after the window opens (readings resumed after a long gap) is named by the
// days its readings actually cover.

const { snapshotsFrom } = require('./_effective-snapshots');
const { centralDaySql } = require('./_date-utils');
const { isStreamingBase } = require('./reach');

const DAY_MS = 86_400_000;

const LONG_TREND_RULES = Object.freeze({
  RECENT_DAYS: 90,
  BASELINE_DAYS: 365,
  MIN_HISTORY_DAYS: 180,
  // A gauge's recent window must span at least this many days between its
  // first and last reading inside the window; a level needs this many readings.
  MIN_RECENT_SPAN_DAYS: 45,
  MIN_LEVEL_READINGS: 2,
  FLAT_PCT: 5,
  // The smallest change that is not 'flat', whatever its percent: followers or
  // posts over the 90-day window, or listeners between the two means.
  FLAT_ABS: Object.freeze({ gauge: 10, flow: 3, level: 10 }),
  WINDOW_GAP_DAYS: 31,
});

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** dayNum('2026-10-26') → whole UTC days since the epoch, or null. */
function dayNum(day) {
  const s = typeof day === 'string' ? day.slice(0, 10) : '';
  if (!DAY_RE.test(s)) return null;
  const ms = Date.parse(`${s}T00:00:00.000Z`);
  return Number.isFinite(ms) ? Math.round(ms / DAY_MS) : null;
}

function dayOf(n) {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

/**
 * cleanPoints(points, anchorN) → ascending [{ n, date, value }], one per day
 * (the LAST reading of a day wins), finite values only, nothing after the anchor.
 */
function cleanPoints(points, anchorN = null) {
  const byDay = new Map();
  for (const p of Array.isArray(points) ? points : []) {
    if (!p) continue;
    const n = dayNum(p.date);
    const v = p.value == null || p.value === '' ? NaN : Number(p.value);
    if (n == null || !Number.isFinite(v)) continue;
    if (anchorN != null && n > anchorN) continue;
    byDay.set(n, v);
  }
  return [...byDay.entries()].sort((a, b) => a[0] - b[0]).map(([n, value]) => ({ n, date: dayOf(n), value }));
}

/**
 * compareAverages(recent, baseline, flatPct, minChange) → { direction, pct, small? }.
 * pct is one-decimal precision, relative to |baseline| (so a smaller loss than
 * usual reads "up"); null when the baseline is 0. `minChange` (same units as
 * the averages; 0 = none) is the absolute floor: a smaller |recent − baseline|
 * is 'flat' with `small: true`, whatever its percent.
 */
function compareAverages(recent, baseline, flatPct = LONG_TREND_RULES.FLAT_PCT, minChange = 0) {
  if (!Number.isFinite(recent) || !Number.isFinite(baseline)) return { direction: null, pct: null };
  const tiny = minChange > 0 && recent !== baseline && Math.abs(recent - baseline) < minChange;
  if (baseline === 0) {
    if (tiny) return { direction: 'flat', pct: null, small: true };
    return { direction: recent > 0 ? 'up' : recent < 0 ? 'down' : 'flat', pct: null };
  }
  const raw = ((recent - baseline) / Math.abs(baseline)) * 100;
  const pct = Math.round(raw * 10) / 10;
  if (tiny && Math.abs(raw) >= flatPct) return { direction: 'flat', pct, small: true };
  const direction = Math.abs(raw) < flatPct ? 'flat' : raw > 0 ? 'up' : 'down';
  return { direction, pct };
}

/** The absolute floor for a kind, in the units its averages are in. */
function minChangeOf(kind) {
  const R = LONG_TREND_RULES;
  if (kind === 'level') return R.FLAT_ABS.level;
  return (R.FLAT_ABS[kind] || 0) / R.RECENT_DAYS;
}

/**
 * baselineWindow(anchorN, historyDays, fromN) → the days the baseline is named
 * by: inclusive history (anchor − first day + 1) capped at 365; when the first
 * reading used sits more than WINDOW_GAP_DAYS after that window opens, the
 * inclusive span from that reading instead.
 */
function baselineWindow(anchorN, historyDays, fromN = null) {
  const R = LONG_TREND_RULES;
  const named = Math.min(R.BASELINE_DAYS, historyDays + 1);
  if (fromN == null) return named;
  const opens = anchorN - named + 1;
  if (fromN - opens > R.WINDOW_GAP_DAYS) return Math.max(1, anchorN - fromN + 1);
  return named;
}

function notReady(kind, reason, historyDays, extra = {}) {
  return {
    ready: false, kind, reason, historyDays,
    needDays: LONG_TREND_RULES.MIN_HISTORY_DAYS,
    recent: null, baseline: null, direction: null, pct: null, ...extra,
  };
}

/** The history check every kind shares. */
function historyOf(firstN, anchorN, historyStart) {
  const hs = dayNum(historyStart);
  const first = hs != null && (firstN == null || hs < firstN) ? hs : firstN;
  if (first == null || anchorN == null) return 0;
  return Math.max(0, anchorN - first);
}

// Average daily gain over [startN, anchorN]: first reading on/after the start,
// last reading on/before the anchor.
function gaugeRate(pts, startN, anchorN) {
  const inside = pts.filter((p) => p.n >= startN && p.n <= anchorN);
  if (inside.length < 2) return null;
  const a = inside[0];
  const b = inside[inside.length - 1];
  const days = b.n - a.n;
  if (days <= 0) return null;
  return { value: (b.value - a.value) / days, days, from: a.date, to: b.date, readings: inside.length };
}

/**
 * gaugeTrend(points, { anchor, historyStart }) → the trend of a running total.
 *   points        [{ date: 'YYYY-MM-DD', value }] (any order)
 *   anchor        the day the windows end on (default: the newest reading)
 *   historyStart  an earlier first-reading day than `points` holds, when the
 *                 caller only fetched the last 365 days (the DB loader does)
 */
function gaugeTrend(points, { anchor = null, historyStart = null } = {}) {
  const R = LONG_TREND_RULES;
  const anchorIn = dayNum(anchor);
  const pts = cleanPoints(points, anchorIn);
  if (!pts.length) return notReady('gauge', 'no-data', 0);
  const anchorN = anchorIn != null ? anchorIn : pts[pts.length - 1].n;
  const historyDays = historyOf(pts[0].n, anchorN, historyStart);
  if (historyDays < R.MIN_HISTORY_DAYS) return notReady('gauge', 'short-history', historyDays);
  const recent = gaugeRate(pts, anchorN - R.RECENT_DAYS, anchorN);
  if (!recent || recent.days < R.MIN_RECENT_SPAN_DAYS) return notReady('gauge', 'sparse-recent', historyDays);
  const baseline = gaugeRate(pts, anchorN - R.BASELINE_DAYS, anchorN);
  if (!baseline || baseline.days < R.MIN_HISTORY_DAYS) return notReady('gauge', 'sparse-baseline', historyDays);
  // `days` is the span between the window's first and last READING (the
  // divisor); `window` is the window itself — what a sentence names.
  recent.window = R.RECENT_DAYS;
  baseline.window = baselineWindow(anchorN, historyDays, dayNum(baseline.from));
  return {
    ready: true, kind: 'gauge', reason: null, historyDays, needDays: R.MIN_HISTORY_DAYS,
    anchor: dayOf(anchorN), recent, baseline,
    ...compareAverages(recent.value, baseline.value, R.FLAT_PCT, minChangeOf('gauge')),
  };
}

function levelMean(pts, startN, anchorN) {
  const inside = pts.filter((p) => p.n > startN && p.n <= anchorN);
  if (!inside.length) return null;
  const sum = inside.reduce((s, p) => s + p.value, 0);
  return {
    value: sum / inside.length,
    days: anchorN - startN,
    from: inside[0].date,
    to: inside[inside.length - 1].date,
    readings: inside.length,
  };
}

/** levelTrend(points, opts) → the trend of a figure that is already a rate. */
function levelTrend(points, { anchor = null, historyStart = null } = {}) {
  const R = LONG_TREND_RULES;
  const anchorIn = dayNum(anchor);
  const pts = cleanPoints(points, anchorIn);
  if (!pts.length) return notReady('level', 'no-data', 0);
  const anchorN = anchorIn != null ? anchorIn : pts[pts.length - 1].n;
  const historyDays = historyOf(pts[0].n, anchorN, historyStart);
  if (historyDays < R.MIN_HISTORY_DAYS) return notReady('level', 'short-history', historyDays);
  const recent = levelMean(pts, anchorN - R.RECENT_DAYS, anchorN);
  if (!recent || recent.readings < R.MIN_LEVEL_READINGS) return notReady('level', 'sparse-recent', historyDays);
  const baseline = levelMean(pts, anchorN - Math.min(R.BASELINE_DAYS, historyDays + 1), anchorN);
  if (!baseline || baseline.readings < recent.readings + 1) return notReady('level', 'sparse-baseline', historyDays);
  recent.window = recent.days;
  baseline.window = baselineWindow(anchorN, historyDays, dayNum(baseline.from));
  return {
    ready: true, kind: 'level', reason: null, historyDays, needDays: R.MIN_HISTORY_DAYS,
    anchor: dayOf(anchorN), recent, baseline,
    ...compareAverages(recent.value, baseline.value, R.FLAT_PCT, minChangeOf('level')),
  };
}

/**
 * flowTrend(days, { anchor, historyStart, partialAnchor }) → events per day.
 *   days           one entry per event: 'YYYY-MM-DD' or { date, value } (value
 *                  = how many events that day; default 1)
 *   anchor         the day the windows end on (required: a flow has no
 *                  "newest reading" when nothing happened lately)
 *   historyStart   the first day events were being recorded
 *   partialAnchor  true when the anchor day is still in progress: the windows
 *                  then end the day before
 */
function flowTrend(days, { anchor = null, historyStart = null, partialAnchor = false } = {}) {
  const R = LONG_TREND_RULES;
  const anchorIn = dayNum(anchor);
  if (anchorIn == null) return notReady('flow', 'no-data', 0);
  const endN = partialAnchor ? anchorIn - 1 : anchorIn;
  const counts = new Map();
  let firstN = null;
  for (const d of Array.isArray(days) ? days : []) {
    const isObj = d && typeof d === 'object';
    const n = dayNum(isObj ? d.date : d);
    if (n == null || n > endN) continue;
    const v = isObj && d.value != null ? Number(d.value) : 1;
    if (!Number.isFinite(v)) continue;
    counts.set(n, (counts.get(n) || 0) + v);
    if (firstN == null || n < firstN) firstN = n;
  }
  const hs = dayNum(historyStart);
  const startN = hs != null && (firstN == null || hs < firstN) ? hs : firstN;
  if (startN == null) return notReady('flow', 'no-data', 0);
  const historyDays = Math.max(0, endN - startN + 1);
  if (historyDays < R.MIN_HISTORY_DAYS) return notReady('flow', 'short-history', historyDays);
  const perDay = (span) => {
    let sum = 0;
    for (const [n, v] of counts) if (n > endN - span && n <= endN) sum += v;
    return { value: sum / span, days: span, window: span, from: dayOf(endN - span + 1), to: dayOf(endN), events: sum };
  };
  const recent = perDay(R.RECENT_DAYS);
  const baseline = perDay(Math.min(R.BASELINE_DAYS, historyDays));
  return {
    ready: true, kind: 'flow', reason: null, historyDays, needDays: R.MIN_HISTORY_DAYS,
    anchor: dayOf(endN), recent, baseline,
    ...compareAverages(recent.value, baseline.value, R.FLAT_PCT, minChangeOf('flow')),
  };
}

// ── the DB loader (dashboard attaches its result as `longTrends`) ───────────

/**
 * longTrendsFromDb(db, accountId, opts) → { anchor, rules, ready, metrics[],
 *   postsByKey? }   (postsByKey: { end, keys: { [platformKey]: { first, recent,
 *   year } } } — per-account post counts over the posts windows)
 *   opts: { personaKeys (null = artist total), asOfDate, today }
 * `today` is the Central day the caller considers current (the dashboard
 * passes centralTodayKey()); it only decides whether the posts window's last
 * day is still in progress (the windows themselves end on the newest social
 * capture, never on today). Read-only: four bounded snapshot reads (every one
 * through the corrections seam) and one grouped post read.
 */
function longTrendsFromDb(db, accountId, opts = {}) {
  const R = LONG_TREND_RULES;
  const { personaKeys = null, asOfDate = null, today = null } = opts;
  const keySet = personaKeys ? new Set(personaKeys) : null;
  const inScope = (pk) => !keySet || keySet.has(pk);
  const out = {
    anchor: null,
    rules: {
      recentDays: R.RECENT_DAYS, baselineDays: R.BASELINE_DAYS, minHistoryDays: R.MIN_HISTORY_DAYS, flatPct: R.FLAT_PCT,
      flatAbs: { ...R.FLAT_ABS },
    },
    ready: false,
    metrics: [],
  };
  if (!db || !accountId) return out;
  if (keySet && keySet.size === 0) return out;

  const cap = asOfDate ? ' AND snapshot_date <= ?' : '';
  const capP = asOfDate ? [asOfDate] : [];
  const src = snapshotsFrom(db);
  const anchorRow = db.prepare(
    `SELECT MAX(snapshot_date) AS d FROM ${src} WHERE account_id = ?${cap}`,
  ).get(accountId, ...capP);
  const anchor = (anchorRow && anchorRow.d) ? String(anchorRow.d).slice(0, 10) : (asOfDate || null);
  out.anchor = anchor;

  const platforms = db.prepare(
    `SELECT platform_key, base_platform, label, username FROM account_platforms
      WHERE account_id = ? AND enabled = 1 ORDER BY base_platform, platform_key`,
  ).all(accountId).filter((r) => inScope(r.platform_key));

  if (anchor && platforms.length) {
    const firsts = db.prepare(
      `SELECT platform_key,
              MIN(CASE WHEN followers IS NOT NULL THEN snapshot_date END) AS f,
              MIN(CASE WHEN monthly_listeners > 0 OR listeners > 0 THEN snapshot_date END) AS l
         FROM ${src} WHERE account_id = ?${cap} GROUP BY platform_key`,
    ).all(accountId, ...capP);
    const firstOf = new Map(firsts.map((r) => [r.platform_key, r]));
    const from = new Date(Date.parse(`${anchor}T00:00:00.000Z`) - R.BASELINE_DAYS * DAY_MS).toISOString().slice(0, 10);
    const rows = db.prepare(
      `SELECT platform_key, snapshot_date, followers, monthly_listeners, listeners
         FROM ${src}
        WHERE account_id = ? AND snapshot_date >= ? AND snapshot_date <= ?
        ORDER BY platform_key, snapshot_date ASC`,
    ).all(accountId, from, anchor);
    const byKey = new Map();
    for (const r of rows) {
      if (!byKey.has(r.platform_key)) byKey.set(r.platform_key, []);
      byKey.get(r.platform_key).push(r);
    }
    for (const p of platforms) {
      const list = byKey.get(p.platform_key) || [];
      const streaming = isStreamingBase(p.base_platform);
      const first = firstOf.get(p.platform_key) || {};
      let trend;
      let metric;
      if (streaming) {
        metric = 'monthly_listeners';
        const pts = [];
        for (const r of list) {
          const ml = Number(r.monthly_listeners);
          const l = Number(r.listeners);
          const v = ml > 0 ? ml : (l > 0 ? l : null);
          if (v != null) pts.push({ date: r.snapshot_date, value: v });
        }
        trend = levelTrend(pts, { anchor, historyStart: first.l || null });
      } else {
        metric = 'followers';
        const pts = list
          .filter((r) => r.followers != null && Number.isFinite(Number(r.followers)))
          .map((r) => ({ date: r.snapshot_date, value: Number(r.followers) }));
        trend = gaugeTrend(pts, { anchor, historyStart: first.f || null });
      }
      if (trend.reason === 'no-data') continue;
      out.metrics.push({
        id: `${metric}:${p.platform_key}`,
        metric,
        platformKey: p.platform_key,
        basePlatform: p.base_platform || null,
        label: p.label || null,
        username: p.username || null,
        latest: list.length ? latestValue(list, streaming) : null,
        ...trend,
      });
    }
  }

  // Posts published per day — the account-wide flow metric. Social posts only
  // (streaming catalog rows are not posts), persona-scoped like the rest.
  {
    const pubDay = centralDaySql(db, 'published_at');
    const scope = keySet ? ` AND platform_key IN (${[...keySet].map(() => '?').join(',')})` : '';
    const scopeP = keySet ? [...keySet] : [];
    const postRows = db.prepare(
      `SELECT platform_key AS pk, ${pubDay} AS d, COUNT(*) AS n FROM posts
        WHERE account_id = ? AND deleted_at IS NULL AND published_at IS NOT NULL
          AND base_platform NOT IN ('spotify', 'youtubemusic')${scope}
        GROUP BY pk, d`,
    ).all(accountId, ...scopeP).filter((r) => r.d);
    if (postRows.length) {
      const postAnchor = postsAnchorOf(db, src, accountId, {
        inScope, asOfDate, cap, capP, postRows,
      });
      const partial = !asOfDate && !!today && postAnchor === today;
      const byDay = new Map();
      for (const r of postRows) byDay.set(String(r.d), (byDay.get(String(r.d)) || 0) + Number(r.n));
      const days = [...byDay.entries()].map(([date, value]) => ({ date, value }));
      const first = days.reduce((m, r) => (m == null || r.date < m ? r.date : m), null);
      const trend = flowTrend(days, { anchor: postAnchor, historyStart: first, partialAnchor: partial });
      if (trend.reason !== 'no-data') {
        out.metrics.push({
          id: 'posts:all', metric: 'posts', platformKey: null, basePlatform: null,
          label: null, username: null, latest: null, ...trend,
        });
        // Per-account post counts over the SAME windows, so a view that filters
        // to a persona can re-add the posts row from that persona's accounts
        // alone (renderer: adapters/_shared/long-trends.js scopeLongTrends).
        // Counts are additive across accounts; `first` is each account's first
        // post on or before the window end.
        const endN = dayNum(trend.anchor);
        const keys = {};
        for (const r of postRows) {
          const n = dayNum(String(r.d));
          if (n == null || endN == null || n > endN) continue;
          const k = String(r.pk);
          const slot = keys[k] || (keys[k] = { first: null, recent: 0, year: 0 });
          if (slot.first == null || String(r.d) < slot.first) slot.first = String(r.d);
          if (n > endN - R.RECENT_DAYS) slot.recent += Number(r.n);
          if (n > endN - R.BASELINE_DAYS) slot.year += Number(r.n);
        }
        out.postsByKey = { end: trend.anchor, keys };
      }
    }
  }

  out.ready = out.metrics.some((m) => m.ready);
  return out;
}

/**
 * postsAnchorOf(...) → the day the posts windows end on: the newest SOCIAL
 * capture in scope (a sweep reads the post lists on the days it captures) or
 * the newest post, whichever is later; capped at `asOfDate`. Never the wall
 * clock — see the header's PARTIAL PERIODS. Streaming captures do not count:
 * they run on their own schedule (and on Macs that never sweep) and say
 * nothing about whether new posts were looked for.
 */
function postsAnchorOf(db, src, accountId, { inScope, asOfDate, cap, capP, postRows }) {
  const bases = new Map(db.prepare(
    'SELECT platform_key, base_platform FROM account_platforms WHERE account_id = ?',
  ).all(accountId).map((r) => [r.platform_key, r.base_platform]));
  const lastSnaps = db.prepare(
    `SELECT platform_key, MAX(snapshot_date) AS d FROM ${src} WHERE account_id = ?${cap} GROUP BY platform_key`,
  ).all(accountId, ...capP);
  let best = null;
  for (const r of lastSnaps) {
    if (!r.d || !inScope(r.platform_key)) continue;
    if (isStreamingBase(bases.get(r.platform_key) || r.platform_key)) continue;
    const d = String(r.d).slice(0, 10);
    if (!best || d > best) best = d;
  }
  for (const r of postRows) {
    const d = String(r.d).slice(0, 10);
    if (asOfDate && d > asOfDate) continue;
    if (!best || d > best) best = d;
  }
  return best || asOfDate || null;
}

function latestValue(list, streaming) {
  for (let i = list.length - 1; i >= 0; i -= 1) {
    const r = list[i];
    if (streaming) {
      const ml = Number(r.monthly_listeners);
      const l = Number(r.listeners);
      if (ml > 0) return ml;
      if (l > 0) return l;
    } else if (r.followers != null && Number.isFinite(Number(r.followers))) {
      return Number(r.followers);
    }
  }
  return null;
}

module.exports = {
  LONG_TREND_RULES,
  compareAverages,
  baselineWindow,
  gaugeTrend,
  levelTrend,
  flowTrend,
  longTrendsFromDb,
  _dayNum: dayNum,
};
