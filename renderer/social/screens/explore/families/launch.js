// screens/explore/families/launch.js — U15 (2026-09-24 optimize-16), family:
// LAUNCH CURVES.
//
// THE QUESTION: "How did each release start, over its first {8 / 12 weeks}?"
// Every release's CUMULATIVE streams, aligned so day 0 is its own release day,
// one line per release. The latest release is drawn in colour; the rest of the
// catalog is drawn quiet, with the catalog median at each week mark dashed on
// top. The answer sentence says where the latest launch stands against it.
//
// THE READS (one async boundary, the loader below):
//   · `window.api.v2.discography.load` — the catalog, through the SAME read
//     path every Music surface uses, so Apple's "X - Single" / "X - EP"
//     phantom duplicates are already folded into "X" (discography-read-model
//     item 22) and album/EP groups arrive as one row. A phantom is never a
//     second launch curve.
//   · `window.api.v2.discography.releaseDetail` per release — the dated,
//     per-service capture series (the catalog spark carries no dates, so it
//     cannot be aligned at day 0).
//     Capped newest-first at LAUNCH_RELEASE_CAP; the rest are COUNTED.
//
// THE HONESTY RULES (each one counted on the canvas and in the rail):
//   1 · A line starts at the first day its services were captured. A release
//       whose capture began after launch starts late, and says so ("from day
//       45") — it is never back-filled to day 0.
//   2 · Services join the capture set at different times. Summing a service
//       from the day it joins would draw its whole back-catalog as one
//       day's growth, so a release's line counts only the services captured
//       inside the window, and starts once all of those are in. A service
//       first captured after the window is named as left out.
//   3 · A release's value at week N is its reading on day 7N (±1 day), or the
//       straight line between the two readings either side of it when those
//       are no more than MARK_MAX_GAP_DAYS apart — cumulative streams only go
//       up, so that value is bounded by two real readings. A wider gap gives
//       no value. The median at week N is taken over releases CAPTURED FROM
//       LAUNCH only (a late starter's early weeks are unknown, and letting it
//       join mid-curve made the median jump), and needs MEDIAN_MIN of them.
//   4 · The latest release is compared to the median of the OTHER releases,
//       at the last week mark both have. Streaming is artist-level: no persona.
//
// Co-occurrence of shape, never a cause: a launch curve says how streams
// accumulated, not why.

import { escapeHtml, formatFullNumber, formatCompactNumber } from '../../../lib.js';
import { fmtPct } from '../../../lib/passport-format.js';
import { lineChart, niceAxis } from '../../../components/charts.js';
import { noData, routeAbsence } from '../../../components/absence.js';
import { registerPopKeys, popKicker, popBody, popMeta } from '../../../components/popover-content.js';
import { registerFamilyBody, registerEvidenceBody } from '../view.js';
import { defaultParams, paramLabel } from '../families.js';
import { unanswerable, value, plural, platformName } from '../answer-shape.js';
import { renderAnswerRegister, withFoot } from '../answer-register.js';
import { famWhy } from './growth.js';
import { sect, fact, excl, disclosure } from '../evidence.js';

// ── 0 · CONSTANTS ───────────────────────────────────────────────────────────

export const LAUNCH_WEEKS = Object.freeze(['8', '12']);
/** Releases measured in one pass (newest first); the rest are counted. */
export const LAUNCH_RELEASE_CAP = 24;
/** A reading this close to day 7N IS the week-N value. */
export const MARK_TOL_DAYS = 1;
/** Interpolate across at most this gap between two real readings. */
export const MARK_MAX_GAP_DAYS = 21;
/** The fewest releases a median point may stand on. */
export const MEDIAN_MIN = 3;
/** A line that starts after this day is labelled as a late start. */
export const LATE_START_DAYS = 7;
/** Lines drawn at most (the latest is always one of them). */
const CHART_CAP = 14;
const DAY_MS = 86400000;
const FETCH_BATCH = 4;

// ── 1 · THE ⓘ BODIES ────────────────────────────────────────────────────────

const POP_PREFIX = 'xp:launch:';
function popArg(v) { return encodeURIComponent(v == null ? '' : String(v)); }
export function launchPopKey(kind, ...args) {
  return POP_PREFIX + [popArg(kind)].concat(args.map(popArg)).join(':');
}
registerPopKeys({
  [POP_PREFIX]: (rest) => {
    const kind = String(rest || '').split(':')[0];
    if (kind === 'align') {
      return popKicker('why the lines start where they do')
        + popBody('Day 0 is each release’s own release date. A line begins at the first day its '
          + 'services were captured — for a release captured from launch that is day 0–7; for one '
          + 'the app started watching later, it is later, and the line says so.')
        + popMeta('Nothing is drawn for the days before capture began. The streams from those days '
          + 'are still inside the cumulative figure, because the platforms report lifetime totals.');
    }
    if (kind === 'median') {
      return popKicker('what the dashed line is')
        + popBody('At each week mark, the middle value of every other release that was captured '
          + `from its launch. It needs at least ${MEDIAN_MIN} releases; with fewer, that week has no `
          + 'median point.')
        + popMeta(`A release's week-N value is its reading on that day, or the straight line between `
          + `the readings either side when they are at most ${MARK_MAX_GAP_DAYS} days apart. Releases `
          + 'whose capture began after launch are drawn but kept out of the median.');
    }
    return '';
  },
});

// ── 2 · THE LOADER (the one async boundary) ─────────────────────────────────

function _num(v) {
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/**
 * loadLaunchFamilyVM(accountId) →
 * ```
 * { unread, catalogSize, capped, noDate,
 *   releases: [{ id, title, date, isGroup, unread, dates:[iso], series:[{ platformKey, points:[number|null] }] }] }
 * ```
 * `null` = no artist selected. A release whose detail read fails keeps its
 * row with `unread: true` (counted, never drawn as "no streams").
 */
export async function loadLaunchFamilyVM(accountId) {
  if (!accountId) return null;
  const api = typeof window !== 'undefined' ? window.api : null;
  const d = api && api.v2 && api.v2.discography;
  const empty = { unread: true, catalogSize: 0, capped: 0, noDate: 0, releases: [] };
  if (!d || typeof d.load !== 'function' || typeof d.releaseDetail !== 'function') return empty;
  let raw = null;
  try { raw = await d.load(accountId); } catch (_) { return empty; }
  const rows = raw && Array.isArray(raw.releases) ? raw.releases : null;
  if (!rows) return empty;

  const dated = [];
  let noDate = 0;
  for (const r of rows) {
    const id = r && r.id != null ? String(r.id) : null;
    const title = r && typeof r.title === 'string' ? r.title : '';
    if (!id || !title) continue;
    const date = r.releaseDate == null ? null : String(r.releaseDate).slice(0, 10);
    if (!date) { noDate += 1; continue; }
    dated.push({ id, title, date, isGroup: r.isGroup === true });
  }
  dated.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const capped = Math.max(0, dated.length - LAUNCH_RELEASE_CAP);
  const picked = dated.slice(0, LAUNCH_RELEASE_CAP);

  const releases = [];
  for (let i = 0; i < picked.length; i += FETCH_BATCH) {
    const batch = picked.slice(i, i + FETCH_BATCH);
    // eslint-disable-next-line no-await-in-loop
    const got = await Promise.all(batch.map(async (rel) => {
      try {
        const det = await d.releaseDetail(accountId, rel.id);
        const chart = det && det.chart ? det.chart : null;
        const dates = chart && Array.isArray(chart.xLabels) ? chart.xLabels.map(String) : [];
        const series = chart && Array.isArray(chart.series)
          ? chart.series.map((s) => ({
            platformKey: String(s.platformKey || ''),
            points: (Array.isArray(s.points) ? s.points : []).map(_num),
          }))
          : [];
        return { ...rel, unread: !det, dates, series };
      } catch (_) {
        return { ...rel, unread: true, dates: [], series: [] };
      }
    }));
    releases.push(...got);
  }
  return { unread: false, catalogSize: rows.length, capped, noDate, releases };
}

// ── 3 · THE DERIVATION (pure) ───────────────────────────────────────────────

function _dayMs(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(s || ''));
  if (!m) return null;
  const t = Date.parse(`${m[1]}-${m[2]}-${m[3]}T00:00:00Z`);
  return Number.isFinite(t) ? t : null;
}

/**
 * launchCurve(release, windowDays) → one release's aligned curve.
 * ```
 * { status: 'drawn'|'thin'|'late'|'notOut'|'noData'|'unread',
 *   points: [{ day, value }], startDay, lateStart, lastDay,
 *   leftOut: [platformKey] }   // services first captured after the window
 * ```
 * Pure; exported for tests.
 */
export function launchCurve(release, windowDays) {
  const out = { status: 'noData', points: [], markPoints: [], startDay: null, lateStart: false, lastDay: null, leftOut: [] };
  if (!release) return out;
  if (release.unread) { out.status = 'unread'; return out; }
  const rel = _dayMs(release.date);
  const dates = Array.isArray(release.dates) ? release.dates : [];
  const series = Array.isArray(release.series) ? release.series : [];
  if (rel === null || !dates.length || !series.length) return out;
  const days = dates.map((iso) => { const t = _dayMs(iso); return t === null ? null : Math.floor((t - rel) / DAY_MS); });
  if (!days.some((dd) => dd !== null && dd >= 0)) { out.status = 'notOut'; return out; }

  // Each service's first reading day (a pre-release reading counts as day 0:
  // it is already in by launch).
  const firstDay = series.map((s) => {
    for (let i = 0; i < s.points.length && i < days.length; i += 1) {
      if (s.points[i] !== null && days[i] !== null) return Math.max(0, days[i]);
    }
    return null;
  });
  const included = [];
  series.forEach((s, k) => {
    if (firstDay[k] === null) return;
    if (firstDay[k] <= windowDays) included.push(k);
    else out.leftOut.push(s.platformKey);
  });
  if (!included.length) { out.status = 'late'; out.startDay = Math.min(...firstDay.filter((v) => v !== null)); return out; }
  const start = Math.max(...included.map((k) => firstDay[k]));
  out.startDay = start;

  const byDay = new Map(); // day → value (the day's LAST capture wins)
  for (let i = 0; i < days.length; i += 1) {
    const dd = days[i];
    // Readings up to one interpolation gap past the window are kept for the
    // week-mark arithmetic (a mark near the window's end is bracketed by the
    // next real reading); only readings inside the window are drawn.
    if (dd === null || dd < start || dd > windowDays + MARK_MAX_GAP_DAYS) continue;
    let total = 0;
    let ok = true;
    for (const k of included) {
      const v = series[k].points[i];
      if (v === null || v === undefined) { ok = false; break; }
      total += v;
    }
    if (ok) byDay.set(dd, { total, iso: String(dates[i]).slice(0, 10) });
  }
  out.markPoints = Array.from(byDay.entries()).sort((a, b) => a[0] - b[0])
    .map(([day, v]) => ({ day, value: v.total, iso: v.iso }));
  out.points = out.markPoints.filter((q) => q.day <= windowDays);
  out.lateStart = start > LATE_START_DAYS;
  out.lastDay = out.points.length ? out.points[out.points.length - 1].day : null;
  out.status = out.points.length >= 2 ? 'drawn' : 'thin';
  return out;
}

/**
 * valueAtMark(points, k) → a curve's value at day 7k, or null.
 * A reading within ±MARK_TOL_DAYS is used as-is; otherwise the two readings
 * either side are joined by a straight line when they are at most
 * MARK_MAX_GAP_DAYS apart. Never extrapolated past the first/last reading.
 */
export function valueAtMark(points, k) {
  const target = k * 7;
  const pts = Array.isArray(points) ? points : [];
  let best = null;
  let bestD = Infinity;
  for (const p of pts) {
    const dd = Math.abs(p.day - target);
    if (dd <= MARK_TOL_DAYS && dd < bestD) { bestD = dd; best = p; }
  }
  if (best) return best.value;
  let a = null;
  let b = null;
  for (const p of pts) {
    if (p.day <= target && (!a || p.day > a.day)) a = p;
    if (p.day >= target && (!b || p.day < b.day)) b = p;
  }
  if (!a || !b || b.day - a.day > MARK_MAX_GAP_DAYS || b.day === a.day) return null;
  return a.value + ((target - a.day) / (b.day - a.day)) * (b.value - a.value);
}

function _median(list) {
  const s = list.slice().sort((a, b) => a - b);
  const m = Math.floor(s.length / 2);
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}

/**
 * launchVM(raw, params) → the display model.
 * ```
 * { unread, weeks, weeksLabel, windowDays, catalogSize, capped, noDate,
 *   curves: [{ id, title, date, curve }],          // every measured release, newest first
 *   drawn: [...], latest: {...}|null,
 *   median: [{ week, value, n }],                    // excludes the latest
 *   compare: { week, latest, median, n, pct }|null,
 *   counts: { thin, late, notOut, noData, unread, lateStart },
 *   leftOut: [{ platformKey, releases }] }
 * ```
 */
export function launchVM(raw, params) {
  const p = (params && params.launch) || defaultParams().launch;
  const weeks = LAUNCH_WEEKS.indexOf(String(p.weeks)) >= 0 ? String(p.weeks) : LAUNCH_WEEKS[1];
  const windowDays = Number(weeks) * 7;
  const base = {
    unread: !!(raw && raw.unread),
    weeks,
    weeksLabel: paramLabel('launch', 'weeks', weeks) || `${weeks} weeks`,
    windowDays,
    catalogSize: raw && Number.isFinite(Number(raw.catalogSize)) ? Number(raw.catalogSize) : 0,
    capped: raw && Number.isFinite(Number(raw.capped)) ? Number(raw.capped) : 0,
    noDate: raw && Number.isFinite(Number(raw.noDate)) ? Number(raw.noDate) : 0,
    curves: [], drawn: [], latest: null, median: [], compare: null,
    counts: { thin: 0, late: 0, notOut: 0, noData: 0, unread: 0, lateStart: 0 },
    leftOut: [],
  };
  if (!raw || raw.unread) return base;
  const rels = (Array.isArray(raw.releases) ? raw.releases : []).slice()
    .sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  const leftOut = new Map();
  for (const r of rels) {
    const curve = launchCurve(r, windowDays);
    const row = { id: r.id, title: r.title, date: r.date, curve };
    base.curves.push(row);
    if (curve.status === 'drawn') {
      base.drawn.push(row);
      if (curve.lateStart) base.counts.lateStart += 1;
      for (const pk of curve.leftOut) leftOut.set(pk, (leftOut.get(pk) || 0) + 1);
    } else if (base.counts[curve.status] !== undefined) {
      base.counts[curve.status] += 1;
    }
  }
  base.leftOut = Array.from(leftOut.entries()).map(([platformKey, releases]) => ({ platformKey, releases }));
  // The latest = the newest release that is OUT (a pre-release row is not a launch yet).
  const latestRow = base.curves.find((c) => c.curve.status !== 'notOut') || null;
  base.latest = latestRow;
  // The median cohort: every OTHER release captured from launch (see rule 3).
  const others = base.drawn.filter((c) => (!latestRow || c.id !== latestRow.id) && !c.curve.lateStart);
  for (let k = 1; k <= Number(weeks); k += 1) {
    const vals = others.map((c) => valueAtMark(c.curve.markPoints, k)).filter((v) => v !== null);
    if (vals.length >= MEDIAN_MIN) base.median.push({ week: k, value: _median(vals), n: vals.length });
  }
  if (latestRow && latestRow.curve.status === 'drawn') {
    for (let k = Number(weeks); k >= 1; k -= 1) {
      const lv = valueAtMark(latestRow.curve.markPoints, k);
      const med = base.median.find((m) => m.week === k);
      if (lv !== null && med) {
        base.compare = {
          week: k, latest: lv, median: med.value, n: med.n,
          pct: med.value > 0 ? Math.round(((lv - med.value) / med.value) * 100) : null,
        };
        break;
      }
    }
  }
  return base;
}

// ── 4 · THE ANSWER (pure) ───────────────────────────────────────────────────

function _lastMarkReached(points, weeks) {
  for (let k = Number(weeks); k >= 1; k -= 1) {
    const v = valueAtMark(points, k);
    if (v !== null) return { week: k, value: v };
  }
  return null;
}

export function launchAnswer(raw, params) {
  const v = launchVM(raw, params);
  if (v.unread) {
    return unanswerable('The release catalog could not be read.',
      'This is an unreadable read, not an empty catalog — no launch is compared rather than a '
      + 'comparison that might be missing releases.');
  }
  if (!v.curves.length) {
    return unanswerable('No release has a release date on record yet.',
      v.noDate
        ? `${formatFullNumber(v.noDate)} release${v.noDate === 1 ? '' : 's'} carry no release date, `
          + 'so there is no day 0 to align them at.'
        : 'The catalog holds no releases to align.');
  }
  const L = v.latest;
  if (!L) {
    return unanswerable('No release is out yet.',
      'Every dated release in the catalog is dated after its latest capture, so none has a launch to draw.');
  }
  if (L.curve.status !== 'drawn') {
    const why = L.curve.status === 'late'
      ? `Its capture began on day ${L.curve.startDay}, after the first ${v.weeksLabel}.`
      : L.curve.status === 'thin'
        ? `It has fewer than two captures inside its first ${v.weeksLabel}.`
        : 'Its detail could not be read.';
    return unanswerable(`${L.title}’s first ${v.weeksLabel} were not captured closely enough to draw.`,
      `${why} ${formatFullNumber(v.drawn.length)} other release${v.drawn.length === 1 ? '' : 's'} `
      + `${v.drawn.length === 1 ? 'is' : 'are'} drawn below for reference.`);
  }
  const c = v.compare;
  const asOf = L.curve.points.length ? L.curve.points[L.curve.points.length - 1].iso : null;
  if (!c) {
    const reached = _lastMarkReached(L.curve.markPoints, v.weeks);
    const pt = reached || { week: null, value: L.curve.points[L.curve.points.length - 1].value };
    return value({
      sentence: `${L.title} reached ${formatFullNumber(pt.value)} streams`
        + (pt.week ? ` by week ${pt.week}` : ` by day ${L.curve.lastDay}`),
      val: pt.value,
      unit: `streams since release · too few earlier releases were captured that early to compare `
        + `(a median needs ${MEDIAN_MIN})`,
      asOf,
      series: L.curve.points.map((q) => [q.day, q.value]),
      prov: 'Cumulative streams across the services captured in this window, aligned at the release date.',
    });
  }
  const dir = c.pct === null ? '' : (c.pct > 0 ? `${fmtPct(c.pct)} ahead of` : c.pct < 0 ? `${fmtPct(Math.abs(c.pct))} behind` : 'level with');
  return value({
    sentence: `${L.title} reached ${formatFullNumber(c.latest)} streams by week ${c.week}`
      + (dir ? ` — ${dir} the catalog median` : ''),
    val: c.latest,
    unit: `streams by week ${c.week} · median of ${formatFullNumber(c.n)} earlier `
      + `${plural(c.n, 'release', 'releases')}: ${formatFullNumber(Math.round(c.median))}`,
    asOf,
    series: L.curve.points.map((q) => [q.day, q.value]),
    prov: `Each line is one release’s cumulative streams, day 0 = its release date. Week ${c.week} `
      + `is each release’s reading on day ${c.week * 7}, or the line between the readings either side `
      + `(at most ${MARK_MAX_GAP_DAYS} days apart). The median uses releases captured from launch. `
      + 'How streams accumulated, not why.',
  });
}

// ── 5 · THE RENDER ──────────────────────────────────────────────────────────

function chartPanel(v) {
  if (!v.drawn.length) {
    return '<section class="xf-panel" aria-label="Launch curves">'
      + noData('No release has two captures inside this window, so no launch is drawn.',
        'A launch curve needs at least two captures after release day. Nothing is drawn to imply a shape.')
      + '</section>';
  }
  const latestId = v.latest ? v.latest.id : null;
  const latestDrawn = v.drawn.find((c) => c.id === latestId) || null;
  const rest = v.drawn.filter((c) => c.id !== latestId).slice(0, CHART_CAP - (latestDrawn ? 1 : 0));
  const W = v.windowDays;
  const dayLabel = (d) => (d === 0 ? 'Release day' : `Day ${d} (week ${Math.floor(d / 7)})`);
  const toSeries = (row, opts) => ({
    name: row.curve.lateStart ? `${row.title} (from day ${row.curve.startDay})` : row.title,
    points: row.curve.points.map((q) => q.value),
    xFracs: row.curve.points.map((q) => Math.max(0, Math.min(1, q.day / W))),
    pointLabels: row.curve.points.map((q) => dayLabel(q.day)),
    fill: false,
    ...opts,
  });
  const series = rest.map((row) => toSeries(row, { color: 'var(--text-3)', sw: 1.4, dotless: true }));
  if (v.median.length >= 2) {
    series.push({
      name: 'Catalog median',
      points: v.median.map((m) => m.value),
      xFracs: v.median.map((m) => (m.week * 7) / W),
      pointLabels: v.median.map((m) => `Week ${m.week} · median of ${m.n}`),
      color: 'var(--text-2)',
      dashed: true,
      sw: 2,
      fill: false,
    });
  }
  if (latestDrawn) series.push(toSeries(latestDrawn, { color: 'var(--accent)', sw: 2.75 }));
  const all = series.flatMap((s) => s.points).filter((n) => Number.isFinite(n));
  const axis = niceAxis(Math.max(1, ...all), 4);
  const step = Number(v.weeks) === 8 ? 2 : 3;
  const ticks = [];
  for (let k = 0; k <= Number(v.weeks); k += step) ticks.push(k);
  const body = lineChart({
    series,
    xLabels: ticks.map((k) => (k === 0 ? 'release' : `week ${k}`)),
    xLabelFracs: ticks.map((k) => (k * 7) / W),
    yMin: 0,
    yMax: axis.yMax,
    yTicks: axis.yTicks,
    yFmt: (n) => formatCompactNumber(n),
    height: 260,
    markers: 'none',
    dots: false,
    ariaLabel: `Cumulative streams over the first ${v.weeksLabel} after release for `
      + `${v.drawn.length} release${v.drawn.length === 1 ? '' : 's'}, aligned at release day`
      + (latestDrawn ? `, ${latestDrawn.title} highlighted` : ''),
    tipFmt: (n) => formatFullNumber(n),
  });
  const overflow = v.drawn.length - rest.length - (latestDrawn ? 1 : 0);
  // The key draws each line style itself (a tiny svg swatch), so it needs no
  // stylesheet of its own and always matches the strokes above it.
  const key = (stroke, w, dash) => `<svg width="16" height="6" viewBox="0 0 16 6" aria-hidden="true">`
    + `<line x1="1" y1="3" x2="15" y2="3" stroke="${stroke}" stroke-width="${w}" stroke-linecap="round"${dash ? ' stroke-dasharray="4 3"' : ''}/></svg> `;
  const legend = '<p class="xf-note">'
    + (latestDrawn ? `${key('var(--accent)', 2.5, false)}${escapeHtml(latestDrawn.title)} · ` : '')
    + (v.median.length >= 2 ? `${key('var(--text-2)', 2, true)}dashed = catalog median${famWhy(launchPopKey('median'), 'What the dashed line is')} · ` : '')
    + `${key('var(--text-3)', 1.5, false)}earlier releases</p>`;
  return '<section class="xf-panel" aria-label="Launch curves">'
    + '<header class="xf-phead">'
    + '<span class="xf-kicker">cumulative streams from release day'
    + famWhy(launchPopKey('align'), 'Why the lines start where they do') + '</span>'
    + '</header>'
    + '<div class="xf-liftchart">' + body + '</div>'
    + legend
    + (overflow > 0
      ? `<p class="xf-note">${escapeHtml(String(overflow))} older release${overflow === 1 ? '' : 's'} with a `
        + 'curve in this window not drawn — the median still includes them.</p>'
      : '')
    + '</section>';
}

function limitNotes(v) {
  const lines = [];
  const c = v.counts;
  if (c.lateStart) {
    const late = v.drawn.filter((r) => r.curve.lateStart).map((r) => `${r.title} (day ${r.curve.startDay})`);
    lines.push(`${late.length} ${plural(late.length, 'line starts', 'lines start')} late because capture began after release: ${late.join(', ')}.`);
  }
  if (c.late) lines.push(`${c.late} ${plural(c.late, 'release was', 'releases were')} first captured after week ${v.weeks}, so ${plural(c.late, 'it has', 'they have')} no launch to draw.`);
  if (c.thin) lines.push(`${c.thin} ${plural(c.thin, 'release has', 'releases have')} fewer than two captures in the window.`);
  if (c.notOut) lines.push(`${c.notOut} ${plural(c.notOut, 'release is', 'releases are')} dated after the latest capture — not out yet.`);
  if (c.unread) lines.push(`${c.unread} ${plural(c.unread, 'release', 'releases')} could not be read.`);
  if (v.leftOut.length) {
    lines.push(`Left out of the totals: ${v.leftOut.map((l) => `${platformName(l.platformKey)} (first captured after week ${v.weeks} on ${l.releases} ${plural(l.releases, 'release', 'releases')})`).join(', ')} — adding a service the day it joins would read as a jump in streams.`);
  }
  if (v.capped) lines.push(`${v.capped} older ${plural(v.capped, 'release is', 'releases are')} outside the ${LAUNCH_RELEASE_CAP} most recent measured in one pass.`);
  if (v.noDate) lines.push(`${v.noDate} ${plural(v.noDate, 'release carries', 'releases carry')} no release date, so there is no day 0 to align at.`);
  return lines.map((t) => `<p class="xf-excl">${escapeHtml(t)}</p>`).join('');
}

export function renderLaunchBody(vm, ctx) {
  const params = (ctx && ctx.exploreParams) || defaultParams();
  const raw = vm && vm.families ? vm.families.launch : undefined;
  if (raw === undefined || raw === null) {
    return routeAbsence(noData(
      'The release catalog has not been read for this screen yet.',
      'Launch curves are drawn from each release’s own captures. Nothing is drawn until those reads land.',
    ));
  }
  const v = launchVM(raw, params);
  const ans = launchAnswer(raw, params);
  if (ans.kind === 'unanswerable') {
    return renderAnswerRegister(ans) + withFoot(v.drawn.length ? chartPanel(v) : '', limitNotes(v));
  }
  return renderAnswerRegister(ans) + withFoot(chartPanel(v), limitNotes(v));
}

// ── 6 · THE EVIDENCE RAIL ───────────────────────────────────────────────────

export function renderLaunchEvidence(vm, ctx) {
  const params = (ctx && ctx.exploreParams) || defaultParams();
  const raw = vm && vm.families ? vm.families.launch : undefined;
  if (raw === undefined || raw === null) {
    return sect('This calculation')
      + noData('The launch-curve analysis has not been read for this screen yet.',
        'No fact table is drawn for a calculation that has not run.');
  }
  const v = launchVM(raw, params);
  const facts = v.unread
    ? noData('The release catalog could not be read.', 'No counts are stated for a read that did not answer.')
    : fact('Window', `first ${v.weeksLabel} after release`)
      + fact('Releases measured', formatFullNumber(v.curves.length))
      + fact('Drawn', formatFullNumber(v.drawn.length))
      + fact('Median points', formatFullNumber(v.median.length));
  const exclusions = [];
  const c = v.counts;
  if (!v.unread) {
    if (c.lateStart) exclusions.push(excl(`${c.lateStart} ${plural(c.lateStart, 'line starts', 'lines start')} after day ${LATE_START_DAYS} — capture began after release`));
    if (c.late) exclusions.push(excl(`${c.late} first captured after the window — not drawn`));
    if (c.thin) exclusions.push(excl(`${c.thin} with fewer than two captures in the window — not drawn`));
    if (c.notOut) exclusions.push(excl(`${c.notOut} not out yet`));
    if (c.unread) exclusions.push(excl(`${c.unread} could not be read`));
    for (const l of v.leftOut) exclusions.push(excl(`${platformName(l.platformKey)} left out of ${l.releases} ${plural(l.releases, 'total', 'totals')} — first captured after the window`));
    if (v.capped) exclusions.push(excl(`${v.capped} older releases beyond the ${LAUNCH_RELEASE_CAP} measured`));
    if (v.noDate) exclusions.push(excl(`${v.noDate} with no release date`));
  }
  const calc = `<b>Cumulative streams</b> = the sum of every service captured inside the window, `
    + `from the day the last of them was first captured. <b>Week N</b> = the reading on day 7N, or the `
    + `line between the readings either side when at most ${MARK_MAX_GAP_DAYS} days apart. `
    + `<b>Median</b> = the middle value of the other releases captured from launch (at least `
    + `${MEDIAN_MIN}). Apple “- Single” / “- EP” duplicates are folded into their release first.`;
  return sect('This calculation')
    + facts
    + `<p class="xf-note">${calc}</p>`
    + disclosure('Limits & exclusions', exclusions.length || null,
      exclusions.length ? exclusions.join('') : excl('No exclusion applied to this run.'));
}

registerFamilyBody('launch', renderLaunchBody);
registerEvidenceBody('launch', renderLaunchEvidence);
