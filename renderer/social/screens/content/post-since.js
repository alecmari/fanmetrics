// screens/content/post-since.js — the post page's primary figure, "Since it
// was posted", and its "Every capture" table (1.6 post page, owner-approved
// round 3: .sa-work/mocks/content-audience/post-page.html + NOTES.md).
//
//   Since it was posted — one row per UPLOAD (logo + @handle; never summed),
//     each on its own scale. x = time since posting (shared across rows);
//     every capture is a real dot; a gap longer than 3× the median interval is
//     dashed and labelled "no reading · N d"; a hatch before the first reading
//     means "not read yet". Left of each chart: "+X since first reading",
//     first → latest, the span and capture count, and the last interval with a
//     ≈ per-day chip. Metric chips (Views/Likes/Comments/Shares, + Saves where
//     stored — a chip draws only the uploads that have it) and range chips
//     (First 48 h · 7 d · 30 d · 90 d · All), the range named in the header.
//   Every capture — a segmented control (logo + @handle) over ONE table:
//     Capture · Age · value · Change vs previous capture. Latest 7, "All N".
//     Absent is "—", never 0.
//
// 1.9 Plan D Content Task 15: the Metric, Range and Upload pills are the kit
// segmented control (K2); a capture that did not read the metric breaks the
// line (one stroked run either side, a quiet mark on the baseline, never a
// point at 0); calendar events (shows, press) sit on the age axis; the tray
// carries the What-else window; Every capture is the kit table (K12) with one
// source card per reading.
//
// All data shaping is adapters/post-captures.js (pure, tested). Pure string
// rendering, escaped, delegated data-action only.
import { escapeHtml } from '../../lib.js';
import { fmtCount, fmtDay, fmtSigned, fmtMoment, APPROX, ABSENT } from '../../lib/passport-format.js';
import { platformLogo, accountLabel, infoTip } from '../../components/figure-kit.js';
import { rovingGroupAttr } from '../../core/roving-tabindex.js';
import {
  METRICS, RANGES, rangeOf, metricOf, capturesFor, hasMetric, originOf, seriesOf, inRange,
  segmentsOf, spanLabel, summaryOf, stepRows, yDomain, firstWindowShare, FIRST_WINDOW_HOURS,
} from '../../adapters/post-captures.js';
// release-18 insights (fix round 2): the finding-first headline over the chart.
import { findingHeadline } from '../../adapters/_shared/finding-headline.js';
import { segmented } from '../../components/kit/segmented.js';
import { table } from '../../components/kit/table.js';
import { emptyState, skeleton } from '../../components/kit/empty.js';
import { button } from '../../components/kit/button.js';
import { sourceTrigger } from '../../components/kit/source-card.js';
import { eventMarkersSvg } from '../../components/chart-events.js';
import { peekCalendarMarkers } from '../../components/chart-marker-sources.js';
import { sourceCardId } from '../../adapters/_shared/source-card.js';
import { platformName } from '../../adapters/_shared/passport.js';

const e = escapeHtml;
const STEPS_SHOWN = 7;

// Plot geometry (viewBox units; the svg scales to its column's width).
const W = 720;
const H = 132;
const PAD = { l: 8, r: 64, t: 18, b: 14 };

function _handle(p) {
  return p.handle ? `@${String(p.handle).replace(/^@/, '')}` : '';
}

function _age(days) {
  if (days == null) return ABSENT;
  if (days < 2) return `${Math.max(0, Math.round(days * 24))} h`;
  return `day ${Math.floor(days)}`;
}

function _ageShort(days) {
  if (days < 2) return `${Math.round(days * 24)} h`;
  return `${Math.round(days)} d`;
}

/** The uploads' capture lists, keyed by postId. */
export function uploadCaptures(g, page) {
  const details = page && page.details instanceof Map ? page.details : new Map();
  return g.uploads.map((p) => {
    const d = details.get(Number(p.postId)) || details.get(p.postId) || null;
    const { list, source } = capturesFor(p, d);
    return { p, list, source, origin: originOf(p.publishedAt, list) };
  });
}

function _state(ctx, g, ups) {
  const key = String(g && g.first ? g.first.postId : '');
  const own = (v) => (v && v.key === key ? v.value : null);
  const savesAny = ups.some((u) => hasMetric(u.list, 'saves'));
  const metrics = METRICS.filter((m) => !m.optional || (m.key === 'saves' && savesAny));
  let metric = own(ctx && ctx.contentPpMetric);
  if (!metrics.some((m) => m.key === metric)) {
    // Default: views where any upload reads them, else likes.
    metric = ups.some((u) => hasMetric(u.list, 'views')) ? 'views' : 'likes';
  }
  const range = rangeOf(own(ctx && ctx.contentPpRange) || 'all').id;
  let upload = own(ctx && ctx.contentPpUpload);
  if (!ups.some((u) => String(u.p.postId) === String(upload))) upload = ups.length ? String(ups[0].p.postId) : null;
  const allCaps = own(ctx && ctx.contentPpAllCaps) === true;
  return { key, metrics, metric, range, upload, allCaps };
}

// The kit segmented (K2). The handlers read data-key with data-m / data-r
// (the segmented's value is the same key).
function _chips(st) {
  const m = segmented({
    action: 'content-pp-metric', ariaLabel: 'Metric', size: 'sm', current: st.metric,
    options: st.metrics.map((x) => ({ value: x.key, label: x.label, dataAttrs: { key: st.key, m: x.key } })),
  });
  const r = segmented({
    action: 'content-pp-range', ariaLabel: 'Range', size: 'sm', current: st.range,
    options: RANGES.map((x) => ({ value: x.id, label: x.label, dataAttrs: { key: st.key, r: x.id } })),
  });
  return `<div class="ctnt-since__ctl">${m}${r}</div>`;
}

const DAY_MS = 86400000;
const RE_DAY = /^\d{4}-\d{2}-\d{2}$/;
const _dayOf = (iso) => (iso ? String(iso).slice(0, 10) : null);

/**
 * sinceDayX(origin, xMax, xOfAge) -> (isoDay) -> x | null. A calendar day is
 * placed at its start's age since posting (a day before the posting day, or
 * past the axis, is null: the marker is dropped, never pinned to an edge).
 * Only an axis that starts at the publish time takes day markers.
 */
export function sinceDayX(origin, xMax, xOfAge) {
  return (day) => {
    if (!origin || origin.kind !== 'posted' || !RE_DAY.test(String(day || ''))) return null;
    const start = Date.parse(`${day}T00:00:00.000Z`);
    if (!Number.isFinite(start)) return null;
    if (String(day) < new Date(origin.t).toISOString().slice(0, 10)) return null;
    const age = Math.max(0, (start - origin.t) / DAY_MS);
    if (age > xMax) return null;
    return xOfAge(age);
  };
}

// ── one row's chart ─────────────────────────────────────────────────────────

function _plot(u, pts, xMax, st, markers) {
  const dom = yDomain(pts);
  const iw = W - PAD.l - PAD.r;
  const ih = H - PAD.t - PAD.b;
  const x = (age) => PAD.l + (xMax > 0 ? Math.min(1, age / xMax) : 0) * iw;
  const y = (v) => PAD.t + (1 - (v - dom.lo) / (dom.hi - dom.lo)) * ih;
  const r1 = (n) => Math.round(n * 10) / 10;
  const noun = metricOf(st.metric).label.toLowerCase();
  let out = '';
  // Not read yet: from posting to the first reading (only when the origin is
  // the publish time — with no publish time there is nothing before it).
  if (u.origin && u.origin.kind === 'posted' && pts[0].age > 0 && st.range === 'all') {
    const x0 = x(0); const x1 = x(pts[0].age);
    // 2026-09-27: a quiet dashed band on the baseline, not a full-height box
    // (the box dominated one-reading rows in the live check).
    if (x1 - x0 >= 2) {
      const yb = r1(PAD.t + ih - 3);
      out += `<line class="ctnt-since__hatch" x1="${r1(x0)}" x2="${r1(x1)}" y1="${yb}" y2="${yb}"><title>Not read yet</title></line>`;
      if (x1 - x0 >= 90) out += `<text class="ctnt-since__gapl" x="${r1((x0 + x1) / 2)}" y="${r1(PAD.t + ih - 10)}" text-anchor="middle">not read yet</text>`;
    }
  }
  const baseY = r1(PAD.t + ih);
  out += `<line class="ctnt-since__base" x1="${PAD.l}" x2="${W - PAD.r}" y1="${baseY}" y2="${baseY}"/>`;
  // Task 15: a capture that did not read this metric (null, never 0) breaks
  // the line there and is marked on the baseline in words.
  const r = rangeOf(st.range);
  const missed = (u.origin ? u.list : [])
    .filter((c) => c[st.metric] == null)
    .map((c) => ({ t: c.t, age: Math.max(0, (c.t - u.origin.t) / DAY_MS) }))
    .filter((c) => r.days == null || c.age <= r.days);
  // Runs: a solid stroke joins readings with no missed capture between them
  // and no long gap; a long gap stays the dashed, labelled segment.
  const runs = [[pts[0]]];
  for (const s of segmentsOf(pts)) {
    const broken = missed.some((c) => c.t > s.from.t && c.t < s.to.t);
    if (s.gap && !broken) {
      const a = { x: x(s.from.age), y: y(s.from.v) };
      const b = { x: x(s.to.age), y: y(s.to.v) };
      out += `<line class="ctnt-since__seg is-gap" x1="${r1(a.x)}" y1="${r1(a.y)}" x2="${r1(b.x)}" y2="${r1(b.y)}"/>`;
      if (b.x - a.x >= 56) {
        out += `<text class="ctnt-since__gapl" x="${r1((a.x + b.x) / 2)}" y="${r1(Math.min(a.y, b.y) - 6)}" text-anchor="middle">no reading · ${e(spanLabel(s.gapMs))}</text>`;
      }
    }
    if (s.gap || broken) runs.push([s.to]);
    else runs[runs.length - 1].push(s.to);
  }
  for (const run of runs) {
    const d = run.map((p, i) => `${i ? 'L' : 'M'}${r1(x(p.age))} ${r1(y(p.v))}`).join(' ');
    out += `<path class="ctnt-since__line since-line${run.length === 1 ? ' is-lone' : ''}" d="${d}"/>`;
  }
  for (const c of missed) {
    const mx = r1(x(c.age));
    out += `<line class="ctnt-since__miss" x1="${mx}" x2="${mx}" y1="${r1(PAD.t + ih - 6)}" y2="${baseY}"><title>Not read in this capture</title></line>`;
  }
  // Calendar events at their age since posting (readouts: hover names them).
  if (markers && markers.length) {
    const ev = eventMarkersSvg({ events: markers, xOf: sinceDayX(u.origin, xMax, x), baselineY: PAD.t + ih });
    out += ev.svg;
  }
  // Every capture is a real dot, and a Lens stop: a transparent .chart-hit
  // carries the reading (hover tip, click / i / Enter pins the Lens; the
  // roving group gives one Tab stop and arrow keys between captures).
  const who = _handle(u.p) || u.p.pk;
  let hits = '';
  pts.forEach((p, i) => {
    const last = i === pts.length - 1;
    const cx = r1(x(p.age)); const cy = r1(y(p.v));
    out += `<circle class="ctnt-since__dot${last ? ' is-last' : ''}" cx="${cx}" cy="${cy}" r="${last ? 4 : 2.6}" aria-hidden="true"/>`;
    const when = fmtMoment(p.at);
    const val = fmtCount(p.v);
    const prev = i > 0 ? pts[i - 1] : null;
    const pr = { i: p.at, d: when, v: val, n: noun, x: null, s: `${_age(p.age)} after posting`, c: prev ? `${fmtSigned(p.v - prev.v)} since the capture before (${spanLabel(p.t - prev.t)} earlier)` : 'First reading', u: null, k: 0 };
    hits += `<circle class="chart-hit" cx="${cx}" cy="${cy}" r="9" fill="transparent" data-cv="${e(val)}" data-cl="${e(when)}" data-cs="${e(who)}"`
      + ` data-cc="var(--accent)" data-iso="${e(p.at)}" data-inspect data-date="${e(when)}" data-pr="${e(JSON.stringify(pr))}"`
      + ` role="button" tabindex="${i === pts.length - 1 ? '0' : '-1'}" aria-label="${e(`${who}, ${when}: ${val} ${noun}`)}"></circle>`;
  });
  out += hits;
  out += `<text class="ctnt-since__yl" x="${W - PAD.r + 8}" y="${r1(y(dom.hi) + 4)}">${e(fmtCount(pts.length > 1 ? Math.max(...pts.map((p) => p.v)) : pts[0].v))}</text>`;
  if (pts.length > 1) out += `<text class="ctnt-since__yl" x="${W - PAD.r + 8}" y="${r1(y(dom.lo) + 4)}">${e(fmtCount(Math.min(...pts.map((p) => p.v))))}</text>`;
  const label = `${_handle(u.p) || u.p.pk}: ${pts.length} capture${pts.length === 1 ? '' : 's'} of ${noun}, on its own scale`;
  // r18 QA (axe nested-interactive): the plot holds focusable capture stops
  // (role=button circles), so it is a labelled group, not an image — an img's
  // children are presentational, and aria-hidden would hide focusable stops.
  return `<svg class="ctnt-since__svg" viewBox="0 0 ${W} ${H}" role="group" aria-label="${e(label)}">${out}</svg>`;
}

function _axis(xMax, originKind) {
  const iw = W - PAD.l - PAD.r;
  const cands = [0, 2, 7, 14, 30, 60, 90, 180, 365].filter((d) => d <= xMax);
  if (xMax > 0 && !cands.includes(Math.round(xMax))) cands.push(xMax);
  const ticks = cands.filter((d, i, a) => i === 0 || (d - a[i - 1]) / (xMax || 1) * iw >= 38);
  const lab = (d) => (d === 0 ? (originKind === 'first-reading' ? 'first reading' : 'posted') : _ageShort(d));
  const out = ticks.map((d) => {
    // A unitless fraction; the CSS scales it.
    const f = (PAD.l + (xMax > 0 ? d / xMax : 0) * iw) / W;
    return `<span class="ctnt-since__tick" style="--x:${Math.round(f * 10000) / 10000}">${e(lab(d))}</span>`;
  }).join('');
  return `<div class="ctnt-since__axis" aria-hidden="true"><span></span><span></span><div class="ctnt-since__ticks">${out}</div></div>`;
}

function _figures(u, all, pts, sum, st) {
  const noun = metricOf(st.metric).label.toLowerCase();
  const read = all.length;
  const partial = u.list.length > read
    ? `<p class="ctnt-since__sub">${e(noun)} on ${e(String(read))} of ${e(String(u.list.length))} captures</p>` : '';
  if (!sum) {
    return `<div class="ctnt-since__figs"><p class="ctnt-since__none">No ${e(noun)} reading in ${e(rangeOf(st.range).label === 'All' ? 'any capture' : `the ${rangeOf(st.range).label.replace(/^First /, 'first ')}`)}.</p>${partial}</div>`;
  }
  if (sum.count === 1) {
    return '<div class="ctnt-since__figs">'
      + `<p class="ctnt-since__big n">${e(fmtCount(sum.last.v))}</p><p class="ctnt-since__sub">${e(noun)} · one reading, ${e(_age(sum.last.age))}</p>`
      + '<p class="ctnt-since__sub">The line starts at the next capture.</p>'
      + partial + '</div>';
  }
  const li = sum.lastInterval;
  const perDay = li && li.perDay != null ? `<span class="ctnt-since__rate" title="The last interval’s change scaled to one day, rounded">${APPROX} ${e(fmtSigned(li.perDay))} / day</span>` : '';
  const tone = sum.delta > 0 ? ' is-up' : (sum.delta < 0 ? ' is-down' : '');
  return '<div class="ctnt-since__figs">'
    + `<p class="ctnt-since__big n${tone}">${e(fmtSigned(sum.delta))}</p>`
    + '<p class="ctnt-since__sub">since first reading</p>'
    + `<p class="ctnt-since__ft n">${e(fmtCount(sum.first.v))} → <strong>${e(fmtCount(sum.last.v))}</strong></p>`
    + `<p class="ctnt-since__sub">${e(_age(sum.fromAge))} → ${e(_age(sum.toAge))} · ${e(String(sum.count))} captures</p>`
    + (li ? `<p class="ctnt-since__sub">last interval ${e(fmtSigned(li.delta))} in ${e(spanLabel(li.ms))} ${perDay}</p>` : '')
    + partial + '</div>';
}

// ── first-48 h share bar (B6 #40) ─────────────────────────────────────────

/** One upload's "first 48 h" share bar: a filled fraction, or "—" with its reason behind ⓘ. */
export function renderShare48(u, metric) {
  const noun = metricOf(metric).label.toLowerCase();
  const r = firstWindowShare(u.list, metric, u.origin);
  const lab = `First ${FIRST_WINDOW_HOURS} h`;
  if (r.share == null) {
    return `<div class="ctnt-s48 is-none"><span class="ctnt-s48__lab">${e(lab)}</span>`
      + `<span class="ctnt-s48__v n">${ABSENT}</span>${infoTip(r.reason, { label: `${lab} share` })}</div>`;
  }
  const pct = Math.round(r.share * 100);
  const approx = r.interpolated ? APPROX : '';
  const why = `${approx}${fmtCount(Math.round(r.at48))} of ${fmtCount(r.total)} ${noun} (to the latest capture, ${fmtMoment(r.lastAt)}) arrived in the first ${FIRST_WINDOW_HOURS} hours.`
    + (r.interpolated ? ` Read between the real captures at ${fmtMoment(r.before.at)} and ${fmtMoment(r.after.at)}; never extrapolated.` : ' A capture fell exactly on 48 hours.');
  return `<div class="ctnt-s48"><span class="ctnt-s48__lab">${e(lab)}</span>`
    + `<span class="ctnt-s48__bar" role="img" aria-label="${e(`${approx}${pct}% of ${noun} in the first ${FIRST_WINDOW_HOURS} hours`)}"><span class="ctnt-s48__fill" style="--s:${Math.round(r.share * 1000) / 1000}"></span></span>`
    + `<span class="ctnt-s48__v n">${e(approx)}${e(String(pct))}%</span>${infoTip(why, { label: `${lab} share` })}</div>`;
}

// ── the finding-first headline (release-18 insights, fix round 2) ───────────

// "hour 5" · "day 14" — a point's age since posting (or the first reading).
function _ageWord(days) {
  if (days < 2) return `hour ${Math.max(0, Math.round(days * 24))}`;
  return `day ${Math.floor(days)}`;
}

// "the first 14 days" · "the first 30 hours" — a span from the start.
function _spanWord(days) {
  if (days < 2) {
    const h = Math.max(1, Math.round(days * 24));
    return `the first ${h} hour${h === 1 ? '' : 's'}`;
  }
  const d = Math.round(days);
  return `the first ${d} days`;
}

/**
 * sinceHeadline(drawn, metric) → the chart's finding, e.g. "Views are up 38%
 * from hour 5 to day 14: 12,400" (with " on @handle" when several uploads are
 * drawn), or — from a tiny first reading — "Views grew from 172 to 492,630
 * between hour 14 and day 7", or the plain title.
 *
 * The figure is ONE upload's own first and latest reading in the range shown —
 * the chart never adds uploads together, so neither does its headline. The
 * upload is the first drawn one (the lead) with two readings in range. No
 * honest base (one reading, a first reading of 0) → the plain title.
 */
export function sinceHeadline(drawn, metric) {
  const title = 'Since it was posted';
  const fallback = { headline: title, kicker: null, direction: null, pct: null };
  const list = Array.isArray(drawn) ? drawn : [];
  const lead = list.find((d) => d && Array.isArray(d.pts) && d.pts.length >= 2);
  if (!lead) return fallback;
  const sum = summaryOf(lead.pts);
  if (!sum || sum.count < 2 || !(sum.toAge > sum.fromAge)) return fallback;
  const m = metricOf(metric);
  const fromNow = sum.fromAge < 1 / 24;
  const period = fromNow ? `in ${_spanWord(sum.toAge)}` : `from ${_ageWord(sum.fromAge)} to ${_ageWord(sum.toAge)}`;
  const who = list.length > 1 ? _handle(lead.u.p) : '';
  // A tiny first reading (172 views at hour 14) makes any percentage
  // meaningless ("up 286,313%"): the helper then states the plain change,
  // "Views grew from 172 to 492,630 between hour 14 and day 7".
  return findingHeadline({
    title,
    subject: m.label,
    current: sum.last.v,
    previous: sum.first.v,
    period,
    between: fromNow ? period : `between ${_ageWord(sum.fromAge)} and ${_ageWord(sum.toAge)}`,
    note: who ? ` on ${who}` : '',
    value: `${fmtCount(sum.last.v)}${who ? ` on ${who}` : ''}`,
  });
}

// ── the section ─────────────────────────────────────────────────────────────

function newestAt(ups) {
  let best = null;
  for (const u of ups) for (const c of u.list) if (best == null || c.t > best.t) best = c;
  return best ? best.at : null;
}

function oldestAt(ups) {
  let best = null;
  for (const u of ups) for (const c of u.list) if (best == null || c.t < best.t) best = c;
  return best ? best.at : null;
}

function oldestPublish(ups) {
  let best = null;
  for (const u of ups) {
    if (u.origin && u.origin.kind === 'posted' && (best == null || u.origin.t < best)) best = u.origin.t;
  }
  return best == null ? null : new Date(best).toISOString();
}

export function renderSince(g, page, ctx) {
  const ups = uploadCaptures(g, page);
  const st = _state(ctx, g, ups);
  const loading = !page || page.status === 'loading';
  const withAny = ups.filter((u) => u.list.length);
  // The finding sits under the head row; with one, the h3 is drawn as its
  // small kicker (styles/26-r18-insights.css). Set once the rows are known.
  let finding = '';
  const hd = (meta) => '<div class="ctnt-sec__hd ctnt-since__hd"><h3 id="content-since-h">Since it was posted</h3>'
    + (meta[0] || meta.length > 1 ? '<span class="ctnt-sec__meta">'
      + (meta[0] ? `<span class="fk-chip">${e(meta[0])}</span>` : '')
      + (meta.length > 1 ? infoTip(`${meta.slice(1).join(', ')}.`, { label: 'Since it was posted, explained' }) : '')
      + '</span>' : '')
    + (withAny.length ? _chips(st) : '') + '</div>'
    + (finding ? `<p class="ins-headline ctnt-since__finding">${e(finding)}</p>` : '');
  // CONTENT-LL item 7: the post's own window (its earliest posting day to the
  // day of its latest reading) is on the whole Since section, so W opens What
  // else happened from anywhere in it, also when the chosen figure is not
  // stored for an upload and no card is drawn.
  const accountId = (page && page.accountId) || (ctx && ctx.activeArtistId) || null;
  const lastDay = _dayOf(newestAt(ups));
  const firstDay = _dayOf(oldestPublish(ups)) || _dayOf(oldestAt(ups));
  const we = firstDay && lastDay && firstDay <= lastDay
    ? ` data-we-from="${e(firstDay)}" data-we-to="${e(lastDay)}"${accountId ? ` data-we-account="${e(String(accountId))}"` : ''}` : '';
  const wrap = (meta, inner) => `<section class="ctnt-sec ctnt-since${finding ? ' ctnt-since--finding' : ''}" aria-labelledby="content-since-h"${we}>${hd(meta)}${inner}</section>`;
  if (!withAny.length) {
    if (loading) return wrap([], `<div class="ctnt-since__card" aria-busy="true">${skeleton({ kind: 'chart' })}</div>`);
    return wrap([], emptyState({
      line: 'No readings for this post yet.',
      action: { label: 'Open Connections', action: 'route', dataAttrs: { route: 'connections' } },
    }));
  }
  const drawn = [];
  const without = [];
  for (const u of ups) {
    if (!hasMetric(u.list, st.metric)) { without.push(u); continue; }
    const all = seriesOf(u.list, st.metric, u.origin);
    drawn.push({ u, all, pts: inRange(all, st.range) });
  }
  const r = rangeOf(st.range);
  const maxAge = Math.max(0, ...drawn.map((d) => (d.pts.length ? d.pts[d.pts.length - 1].age : 0)));
  const xMax = r.days != null ? r.days : Math.max(1, maxAge);
  const inView = drawn.flatMap((d) => d.pts);
  const meta = [];
  if (inView.length) {
    const lo = inView.reduce((a, b) => (a.t < b.t ? a : b));
    const hi = inView.reduce((a, b) => (a.t > b.t ? a : b));
    meta.push(`${r.days == null ? 'All captures' : r.label} · ${fmtDay(lo.at)} → ${fmtDay(hi.at)}`);
  } else {
    meta.push(r.days == null ? 'All captures' : r.label);
  }
  meta.push('each upload on its own scale', 'never added together');
  const found = sinceHeadline(drawn, st.metric);
  if (found.kicker) finding = found.headline;
  // The post's life on the calendar: the earliest posting day to the day of
  // the latest reading. Markers are peeked (primed by handlers.js
  // _ensurePage); not read yet is nothing drawn, never "no events".
  const markers = accountId && firstDay && lastDay ? (peekCalendarMarkers(accountId, firstDay, lastDay) || []) : [];
  const rows = drawn.map((d) => {
    const sum = summaryOf(d.pts);
    const who = `<div class="ctnt-since__who">${accountLabel(d.u.p.pk, d.u.p.handle)}`
      + (d.u.p.typeLabel ? `<span class="ctnt-since__type">${e(d.u.p.typeLabel)}</span>` : '') + renderShare48(d.u, st.metric) + '</div>';
    const plot = d.pts.length
      ? `<div class="ctnt-since__plot" data-action="lens-open"${rovingGroupAttr()}>${_plot(d.u, d.pts, xMax, st, markers)}</div>`
      : '<div class="ctnt-since__plot"></div>';
    return `<li class="ctnt-since__row">${who}${_figures(d.u, d.all, d.pts, sum, st)}${plot}</li>`;
  }).join('');
  const originKind = drawn.some((d) => d.u.origin && d.u.origin.kind === 'posted') ? 'posted' : 'first-reading';
  const missing = without.length
    ? `<p class="ctnt-since__missing">${e(metricOf(st.metric).label)} not stored for ${without.map((u) => e(_handle(u.p) || u.p.pk)).join(', ')}.</p>` : '';
  const fromHistory = ups.some((u) => u.source === 'history' && u.list.length);
  const foot = `<p class="ctnt-sec__foot">Every dot is a capture (hover for its time). A dashed stretch is a gap over 3× the usual interval between captures: nothing was read there.${fromHistory ? (loading ? ' Reading every capture…' : ' One reading per day shown; the per-capture read did not answer.') : ''}</p>`;
  return wrap(meta, (drawn.length
    ? `<div class="ctnt-since__card"${we}><ul class="ctnt-since__rows">${rows}</ul>${_axis(xMax, originKind)}</div>` : '')
    + missing + foot);
}

// ── Every capture ───────────────────────────────────────────────────────────

// The upload segmented (K2) takes two to five options in equal columns, each
// as wide as the widest label. Where that row could outgrow the post column at
// 1024 wide (many uploads, long handles) the same choice is quiet kit buttons
// that wrap, so nothing is ever cut by its frame.
const UPLOAD_SEG_BUDGET = 60; // columns x (longest label + its icon), in characters
function _uploadSwitch(ups, cur, st) {
  if (ups.length < 2) return '';
  const opt = (u) => ({ value: String(u.p.postId), label: _handle(u.p) || u.p.pk, icon: platformLogo(u.p.pk, 14), dataAttrs: { key: st.key, id: String(u.p.postId) } });
  const widest = Math.max(...ups.map((u) => (_handle(u.p) || u.p.pk || '').length));
  if (ups.length <= 5 && ups.length * (widest + 5) <= UPLOAD_SEG_BUDGET) {
    return `<div class="ctnt-caps__seg">${segmented({ action: 'content-pp-upload', ariaLabel: 'Upload', size: 'sm', current: String(cur.p.postId), options: ups.map(opt) })}</div>`;
  }
  return `<div class="ctnt-caps__seg" role="group" aria-label="Upload">${ups.map((u) => button({
    label: _handle(u.p) || u.p.pk, kind: 'quiet', size: 'sm', action: 'content-pp-upload', pressed: u === cur, dataAttrs: { key: st.key, id: String(u.p.postId) },
  })).join('')}</div>`;
}

// The shown table: the chosen upload, metric and rows (latest 7, or all).
function _capsModel(g, page, ctx) {
  const all = uploadCaptures(g, page);
  const ups = all.filter((u) => u.list.length);
  if (!ups.length) return null;
  const st = _state(ctx, g, all);
  const cur = ups.find((u) => String(u.p.postId) === String(st.upload)) || ups[0];
  const rows = stepRows(cur.list, st.metric, cur.origin);
  const shown = st.allCaps ? rows : rows.slice(0, STEPS_SHOWN);
  return { ups, st, cur, rows, shown, m: metricOf(st.metric) };
}

const _capCardId = (cur, metric, at) => sourceCardId('cap', cur.p.postId, metric, at);

/**
 * everyCaptureSourceEntries(g, page, ctx) -> collectSourceCards entries, one
 * per reading the Every capture table shows (a gap has none). What a stored
 * capture row records is its time; the rest of the card says "Not recorded"
 * rather than borrowing the latest reading's facts.
 */
export function everyCaptureSourceEntries(g, page, ctx) {
  const mdl = g && page ? _capsModel(g, page, ctx) : null;
  if (!mdl) return [];
  const who = _handle(mdl.cur.p) || mdl.cur.p.pk;
  return mdl.shown.filter((r) => r.v != null).map((r) => ({
    id: _capCardId(mdl.cur, mdl.st.metric, r.at),
    facts: { source: null, capturedAt: r.at, capturedBy: null, dataThrough: null, dataThroughBasis: null, precision: null, basis: null },
    platform: platformName(mdl.cur.p.pk) || null,
    sentence: `${mdl.m.label} for ${who}, as this capture read it.`,
  }));
}

export function renderEveryCapture(g, page, ctx) {
  const mdl = _capsModel(g, page, ctx);
  if (!mdl) return '';
  const { ups, st, cur, rows, shown, m } = mdl;
  const who = _handle(cur.p) || cur.p.pk;
  const tone = (n) => (n > 0 ? ' is-up' : (n < 0 ? ' is-down' : ''));
  const body = table({
    id: 'content-caps-table',
    caption: { text: `Every capture of ${who}, newest first`, hidden: true },
    columns: [
      { key: 'at', label: 'Capture' },
      { key: 'age', label: 'Age' },
      { key: 'v', label: m.label, align: 'end' },
      { key: 'change', label: 'Change vs previous capture', align: 'end' },
    ],
    rows: shown.map((r) => ({
      id: `${cur.p.postId}-${r.at}`,
      cells: {
        at: fmtMoment(r.at),
        age: r.age == null ? null : _age(r.age),
        v: r.v == null ? null : { html: sourceTrigger({ id: _capCardId(cur, st.metric, r.at), label: fmtCount(r.v), inRow: true }) },
        change: r.change == null ? null : { html: `<span class="ctnt-caps__chg${tone(r.change)}">${e(fmtSigned(r.change))}</span>` },
      },
    })),
    empty: { line: `No ${m.label.toLowerCase()} reading in any capture of ${who}.` },
  });
  const more = rows.length > STEPS_SHOWN
    ? `<button type="button" class="ctnt-link" data-action="content-pp-allcaps" data-key="${e(st.key)}" aria-expanded="${st.allCaps}">${st.allCaps ? 'Latest 7' : `All ${rows.length}`}</button>` : '';
  return '<section class="ctnt-sec ctnt-caps" aria-labelledby="content-caps-h">'
    + '<div class="ctnt-sec__hd"><h3 id="content-caps-h">Every capture</h3>'
    + `<span class="fk-chip">${e(st.allCaps || rows.length <= STEPS_SHOWN ? `all ${rows.length}` : `latest ${STEPS_SHOWN} of ${rows.length}`)} · ${e(m.label.toLowerCase())}</span>${more}</div>`
    + _uploadSwitch(ups, cur, st)
    + `<div class="ctnt-caps__card">${body}</div></section>`;
}
