'use strict';

// electron/v2/report/deck-streaming.js — deck-17 U2 (2026-10-12).
//
// The STREAMING part of the weekly deck, in the team's meeting order
// (docs/v5-redesign/DECK-MEETING-ORDER-17.md, items 1-4):
//
//   build(db, doc, brief, ctx) → [stream-total, stream-cumulative,
//                                 stream-weekly-spike, stream-songs]
//
// Each entry is a slide object of plain fields, or `{ skip, kind, title }`
// when there is nothing honest to show (deck.js lists it on Sources). The
// renderer (renderer/social/screens/present/slides/streaming.js) computes
// nothing: shares, bar heights and plot coordinates are all fields here.
//
// THE NUMBERS RULE (owner 2026-10-12, numbers-17). The headline is ONE combined
// gain (each service's gain over its OWN dates, added) beside the combined
// lifetime, with the per-service breakdown and an honest coverage ("N of M
// services"). Spotify's own 7-day figure is a labelled cross-check only. The
// words "this week" are written only when every span is exactly the window
// (`everySpanIsWindow`). Absent is never zero, and nothing is carried forward.
//
// DATA. Everything reads the stored `release_metric_points` through the same
// normalizer and lane builder the catalog uses (discography-read-model
// _normalizeStreams + weekly-streams.lanesFromPoints), so a lower reading (a
// restatement) is never a loss and a service joining is never growth.

const W = require('../read-models/presentation/usual-words');
const WS = require('../read-models/presentation/weekly-streams');
const {
  foldStreamingPlatform, streamingPlatformLabel, streamingPlatformOrder, isRoundedService,
} = require('../read-models/presentation/platform-registry');
const { median } = require('../read-models/_interval-stats');
const SAME_AGE = require('../read-models/release-same-age');
const { PERF_RULE } = require('../read-models/presentation/post-performance');

const DAY_MS = 86400000;
const EN = '–';
const THIN = ' ';

/** Weeks the spike chart shows, and the fewest prior weeks that make a "usual". */
const SPIKE_WEEKS = 12;
const MIN_PRIOR_WEEKS = 4;
/** Prior weeks behind a song's own baseline; a release younger than this is ranked by same-age. */
const SONG_BASELINE_WEEKS = 8;
const MAX_SONGS = 6;
/** A total point needs a stored reading from every included service within this many days. */
const ALIGN_DAYS = 7;
/** A lane not read for this long is "not read recently" and stays out of a cumulative series. */
const LIVE_LANE_DAYS = 14;
/** The cumulative chart never reaches back further than this. */
const CHART_DAYS = 365;
/** A song row is "up" or "down" only beyond this band around its own baseline. */
const FLAT_BAND = 0.15;
const PLAYLIST_FRESH_DAYS = 35;
/** A week is a reading gap when it is under this fraction of the usual week. */
const SPARSE_FRACTION = 0.1;
/** A bar is hatched when at least this share of its rate was scaled from a longer span. */
const HATCH_SHARE = 0.25;

// ── small helpers ───────────────────────────────────────────────────────────

function _day(v) {
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(String(v == null ? '' : v));
  return m ? m[1] : null;
}
function _dn(day) {
  const t = Date.parse(`${day}T00:00:00Z`);
  return Number.isFinite(t) ? Math.round(t / DAY_MS) : null;
}
function _dayOf(n) { return new Date(n * DAY_MS).toISOString().slice(0, 10); }
function _num(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
function _round(n, p = 1000) { return Math.round(n * p) / p; }
function _pct(n) { return _round(Math.max(0, Math.min(1, n)) * 100, 100); }
function _wd(day, refYear) { return day ? W.wDay(day, refYear) : null; }
function _count(n) { return _num(n) == null ? null : W.wCount(n); }
function _signed(n) { return _num(n) == null ? null : W.wSigned(n); }

/** `--pf-<token>` name for a streaming platform (applemusic paints as apple). */
function colourToken(platform) {
  const k = foldStreamingPlatform(platform);
  if (!k) return null;
  return 'pf-' + (k === 'applemusic' ? 'apple' : k);
}

/** A combined week's gain per 7 days (= the gain when every span is the window). */
function _perWeekOf(c) {
  if (!c) return null;
  if (c.everySpanIsWindow) return _num(c.gain);
  return _num(c.perWeek) != null ? c.perWeek : _num(c.gain);
}

function _skip(kind, title, why) { return { skip: why, kind, title }; }

function _quantile(sorted, q) {
  if (!sorted.length) return null;
  const pos = (sorted.length - 1) * q;
  const lo = Math.floor(pos);
  const hi = Math.ceil(pos);
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (pos - lo);
}

// ── data: the artist's lanes ────────────────────────────────────────────────

/**
 * loadLanes(db, accountId, endDay) → { byRelease: Map<id, lane[]>, lanes: lane[], endDay }
 * One normalized lane set per release (every service), readings up to endDay.
 */
function loadLanes(db, accountId, endDay) {
  const DRM = require('../read-models/discography-read-model');
  const cap = _day(endDay);
  let rows = [];
  const full = `SELECT p.release_id, p.platform_key, p.captured_at, p.streams, p.source, p.payload_json
      FROM release_metric_points p JOIN releases r ON r.id = p.release_id
     WHERE r.account_id = ? AND p.streams IS NOT NULL ${cap ? 'AND substr(p.captured_at, 1, 10) <= ?' : ''}
     ORDER BY p.captured_at ASC`;
  const bare = `SELECT p.release_id, p.platform_key, p.captured_at, p.streams
      FROM release_metric_points p JOIN releases r ON r.id = p.release_id
     WHERE r.account_id = ? AND p.streams IS NOT NULL ${cap ? 'AND substr(p.captured_at, 1, 10) <= ?' : ''}
     ORDER BY p.captured_at ASC`;
  const args = cap ? [String(accountId), cap] : [String(accountId)];
  try { rows = db.prepare(full).all(...args); } catch (_) {
    try { rows = db.prepare(bare).all(...args); } catch (_e) { rows = []; }
  }
  rows = DRM._aliasMetricPlatformKeys(rows);
  let verdicts = null;
  try { verdicts = DRM._accountAppleVerdicts(db, accountId, cap); } catch (_) { verdicts = null; }
  const grouped = new Map();
  for (const r of rows) {
    if (!grouped.has(r.release_id)) grouped.set(r.release_id, []);
    grouped.get(r.release_id).push(r);
  }
  const byRelease = new Map();
  const lanes = [];
  for (const [id, rs] of grouped) {
    let points = [];
    try { points = DRM._normalizeStreams(rs, { appleVerdicts: verdicts }); } catch (_) { points = []; }
    const ls = WS.lanesFromPoints(points, id);
    if (!ls.length) continue;
    byRelease.set(id, ls);
    lanes.push(...ls);
  }
  return { byRelease, lanes, endDay: WS.newestDay(lanes) };
}

// ── 1 · stream-total ────────────────────────────────────────────────────────

function _segments(rows, ref) {
  const sorted = rows.slice().sort((a, b) => streamingPlatformOrder(a.platform) - streamingPlatformOrder(b.platform));
  const sum = sorted.reduce((a, r) => a + (r.included && _num(r.gain) > 0 ? r.gain : 0), 0);
  return sorted.map((r) => ({
    platform: r.platform,
    name: r.name,
    token: colourToken(r.platform),
    included: !!r.included,
    gain: r.included ? r.gain : null,
    valueText: r.included ? r.valueText : null,
    share: r.included && sum > 0 ? _round(Math.max(0, r.gain) / sum, 10000) : 0,
    spanText: r.included ? r.spanText : null,
    spanDays: r.included ? r.spanDays : null,
    through: r.dataThrough || null,
    throughText: r.dataThrough ? 'through ' + _wd(r.dataThrough, ref) : null,
    lifetime: r.lifetime,
    lifetimeText: r.lifetimeText,
    // Why a service has no gain: said as a word, never a 0.
    statusText: r.included ? null : (r.statusText || 'No comparison yet'),
  }));
}

function buildTotal(doc) {
  const kind = 'stream-total';
  const title = 'Streaming total';
  const deck = require('./deck');
  const base = deck.slideStreaming(doc);
  if (!base || base.skip) return _skip(kind, title, (base && base.skip) || 'Streaming: no comparable readings by platform.');
  const c = base.combined || {};
  const through = base.rows.map((r) => r.dataThrough).filter(Boolean).sort().pop() || null;
  const ref = through ? Number(through.slice(0, 4)) : null;
  const segments = _segments(base.rows, ref);
  const incl = segments.filter((s) => s.included);
  const everySpanIsWindow = !!c.everySpanIsWindow;
  const cov = (() => {
    const of = segments.length;
    const n = incl.length;
    const dots = segments.map((s) => ({ platform: s.platform, token: s.token, filled: s.included }));
    return { n, of, text: n === of ? 'All ' + of + (of === 1 ? ' service' : ' services') : n + ' of ' + of + ' services', dots };
  })();
  // The span as a word: "this week" only when every span IS the window.
  const windowText = c.figure == null ? null : (everySpanIsWindow ? 'this week' : (c.spanText || null));
  const info = [];
  if (c.spanText) info.push('Each service is measured between its own two readings: ' + (everySpanIsWindow ? 'every span is 7 days.' : c.spanText + '.'));
  for (const s of segments) {
    if (s.included && s.throughText) info.push(s.name + ': ' + (s.spanText || '') + (s.throughText ? ', ' + s.throughText : ''));
    else if (!s.included) info.push(s.name + ': ' + s.statusText + (s.throughText ? ', ' + s.throughText : ''));
  }
  if (base.spotifyCheck) info.push(base.spotifyCheck.text);
  // (No "the total is approximate" note: a service that rounds its counts is
  // never an included segment (D14), so the total never holds a rounded part.)
  return {
    key: kind, kind, title,
    headline: c.figure != null ? 'Streams gained' : 'Streaming',
    hero: {
      figure: c.figure,
      valueText: c.valueText || null,
      label: windowText,
      perWeekText: c.perWeekText || null,
      whyNone: c.whyNone || null,
    },
    combined: {
      figure: c.figure, valueText: c.valueText || null, spanText: c.spanText || null,
      perWeekText: c.perWeekText || null, everySpanIsWindow,
    },
    lifetime: base.lifetime ? { figure: base.lifetime.figure, valueText: base.lifetime.valueText } : null,
    segments,
    coverage: cov,
    spotifyCheck: base.spotifyCheck ? { label: base.spotifyCheck.label, value: base.spotifyCheck.value, valueText: _count(base.spotifyCheck.value) } : null,
    through, throughText: through ? _wd(through, ref) : null,
    info,
  };
}

// ── 2 · stream-cumulative ───────────────────────────────────────────────────

/**
 * serviceSeries(lanes) → { points: [{ day, value }] (epoch days ASC), lanes, stale }
 *
 * One service's cumulative lifetime over time, from REAL readings only:
 *   · only lanes read within LIVE_LANE_DAYS of the service's newest reading count
 *     (a lane read last in May is "not read recently" and cannot hold the series);
 *   · only the lane's newest basis segment counts (a restatement starts a new level);
 *   · the series begins once every live lane has entered (a track joining is
 *     coverage, not growth), and a day counts only when EVERY live lane has a
 *     reading within a day of it. Nothing is carried forward.
 */
function serviceSeries(lanes) {
  const usable = [];
  let newest = null;
  for (const lane of lanes) {
    const rs = lane.readings.filter((r) => !r.pending);
    if (!rs.length) continue;
    const lastSeg = rs[rs.length - 1].seg;
    const seg = rs.filter((r) => r.seg === lastSeg).map((r) => ({ day: _dn(r.day), value: r.value }));
    if (!seg.length || seg.some((r) => r.day == null)) continue;
    usable.push(seg);
    const last = seg[seg.length - 1].day;
    if (newest == null || last > newest) newest = last;
  }
  const live = usable.filter((seg) => seg[seg.length - 1].day >= newest - LIVE_LANE_DAYS);
  const stale = usable.length - live.length;
  if (!live.length) return { points: [], lanes: 0, stale };
  const entered = Math.max(...live.map((seg) => seg[0].day));
  const days = new Set();
  for (const seg of live) for (const r of seg) if (r.day >= entered) days.add(r.day);
  const points = [];
  for (const d of Array.from(days).sort((a, b) => a - b)) {
    if (points.length && d - points[points.length - 1].day <= 1) continue;
    let sum = 0;
    let ok = true;
    for (const seg of live) {
      let best = null;
      for (const r of seg) if (Math.abs(r.day - d) <= 1 && (!best || Math.abs(r.day - d) < Math.abs(best.day - d))) best = r;
      if (!best) { ok = false; break; }
      sum += best.value;
    }
    if (ok) points.push({ day: d, value: sum });
  }
  return { points, lanes: live.length, stale };
}

/** A round step (1, 2 or 5 × 10^k) at least `raw`. */
function _niceStep(raw) {
  const mag = Math.pow(10, Math.floor(Math.log10(Math.max(raw, 1))));
  return [1, 2, 5, 10].map((m) => m * mag).find((v) => v >= raw) || mag * 10;
}

/**
 * _niceAxis(lo, hi, raise) → { floor, top, step }: a y-axis whose floor, top and
 * every tick are multiples of one round step, so the labels read 350,000 / 360,000
 * and the line fills the plot. `raise` false (no aligned total) keeps the zero floor.
 */
function _niceAxis(lo, hi, raise) {
  const range = Math.max(hi - lo, 1);
  const rawFloor = raise ? lo - range * 0.15 : 0;
  const rawTop = hi + range * 0.08;
  const step = _niceStep(Math.max(rawTop - Math.max(rawFloor, 0), 1) / 3);
  const floor = rawFloor <= 0 ? 0 : Math.floor(rawFloor / step) * step;
  const top = Math.max(Math.ceil(rawTop / step) * step, floor + step);
  return { floor, top, step };
}

function buildCumulative(total, data) {
  const kind = 'stream-cumulative';
  const title = 'Lifetime streams';
  if (!total || total.skip) return _skip(kind, title, 'Lifetime streams: no streaming total to plot.');
  if (!data || !data.lanes.length) return _skip(kind, title, 'Lifetime streams: no stored readings by service.');
  const includedKeys = new Set(total.segments.filter((s) => s.included).map((s) => s.platform));
  const byPlatform = new Map();
  for (const lane of data.lanes) {
    if (!byPlatform.has(lane.platform)) byPlatform.set(lane.platform, []);
    byPlatform.get(lane.platform).push(lane);
  }
  const series = [];
  for (const [platform, ls] of byPlatform) {
    const s = serviceSeries(ls);
    if (s.points.length >= 2) series.push({ platform, ...s });
  }
  series.sort((a, b) => streamingPlatformOrder(a.platform) - streamingPlatformOrder(b.platform));
  if (!series.length) return _skip(kind, title, 'Lifetime streams: no service has two like-for-like readings yet.');
  const endN = Math.max(...series.map((s) => s.points[s.points.length - 1].day));
  const startLimit = endN - CHART_DAYS;

  // The aligned total: only on days where EVERY service in it has a stored
  // reading within ALIGN_DAYS (release-same-age.valueAtDay reads the value).
  const inTotal = series.filter((s) => includedKeys.has(s.platform));
  const totalPts = [];
  if (inTotal.length) {
    const startAt = Math.max(...inTotal.map((s) => s.points[0].day), startLimit);
    const cand = new Set();
    for (const s of inTotal) for (const p of s.points) if (p.day >= startAt) cand.add(p.day);
    for (const d of Array.from(cand).sort((a, b) => a - b)) {
      const parts = [];
      let approx = false;
      let ok = true;
      for (const s of inTotal) {
        const near = Math.min(...s.points.map((p) => Math.abs(p.day - d)));
        const v = near <= ALIGN_DAYS ? SAME_AGE.valueAtDay(s.points, d) : null;
        if (!v) { ok = false; break; }
        if (v.approx) approx = true;
        parts.push({ platform: s.platform, value: v.value });
      }
      if (!ok) continue;
      totalPts.push({ day: d, value: parts.reduce((a, p) => a + p.value, 0), approx, parts });
    }
  }
  const notInTotal = total.segments.filter((s) => s.included && !inTotal.some((x) => x.platform === s.platform)).map((s) => s.name);

  // Plot space: x = date (0..1), y = streams (0..1 within a stated axis floor).
  // Crop to the span the aligned total covers (the trend), else the readings' own span.
  const xMin = totalPts.length >= 2 ? totalPts[0].day : Math.min(totalPts.length ? totalPts[0].day : Infinity, ...series.map((s) => Math.max(s.points[0].day, startLimit)));
  const xMax = totalPts.length >= 2 ? totalPts[totalPts.length - 1].day : endN;
  const xSpan = Math.max(1, xMax - xMin);
  const levels = totalPts.length ? totalPts.map((p) => p.value) : series.flatMap((s) => s.points.filter((p) => p.day >= xMin).map((p) => p.value));
  const lo = Math.min(...levels);
  const hi = Math.max(...levels);
  const axis = _niceAxis(lo, hi, totalPts.length > 0);
  const yFloor = axis.floor;
  const yTop = axis.top;
  const ySpan = Math.max(1, yTop - yFloor);
  const X = (d) => _round((d - xMin) / xSpan, 10000);
  const Y = (v) => _round((v - yFloor) / ySpan, 10000);
  const ref = Number(_dayOf(xMax).slice(0, 4));

  // Per service: where its REAL readings fall on the time axis (a strip of
  // dots under the plot). No value is drawn between them.
  const lines = series.map((s) => {
    const inRange = s.points.filter((p) => p.day >= xMin);
    return {
      platform: s.platform, name: streamingPlatformLabel(s.platform), token: colourToken(s.platform),
      included: includedKeys.has(s.platform), inTotal: inTotal.includes(s),
      xs: inRange.map((p) => X(p.day)), count: inRange.length,
      through: _dayOf(s.points[s.points.length - 1].day),
      throughText: 'through ' + _wd(_dayOf(s.points[s.points.length - 1].day), ref),
      lanesNote: s.stale ? s.stale + (s.stale === 1 ? ' track' : ' tracks') + ' not read recently' : null,
    };
  });

  // Stacked area under the total line, in registry order, on the aligned dates.
  const areas = [];
  // A stack on a raised axis would hide the lower layers, so areas draw only from a zero axis.
  if (totalPts.length >= 2 && yFloor === 0) {
    const order = inTotal.map((s) => s.platform);
    const below = totalPts.map(() => 0);
    for (const pk of order) {
      const top = totalPts.map((p, i) => below[i] + p.parts.find((x) => x.platform === pk).value);
      areas.push({
        platform: pk, token: colourToken(pk),
        top: totalPts.map((p, i) => [X(p.day), Y(top[i])]),
        bottom: totalPts.map((p, i) => [X(p.day), Y(below[i])]),
      });
      top.forEach((v, i) => { below[i] = v; });
    }
  }
  const last = totalPts[totalPts.length - 1] || null;
  // History from before the combined total existed (fewer services then): a marker, never a line.
  const earlierSeries = totalPts.length >= 2 ? series.filter((s) => s.points.some((p) => p.day < xMin - ALIGN_DAYS)) : [];
  const earlier = earlierSeries.length ? {
    names: earlierSeries.map((s) => streamingPlatformLabel(s.platform)),
    since: _dayOf(Math.min(...earlierSeries.map((s) => s.points[0].day))),
    sinceText: _wd(_dayOf(Math.min(...earlierSeries.map((s) => s.points[0].day))), ref),
    text: earlierSeries.length <= 2
      ? 'Earlier: ' + earlierSeries.map((s) => streamingPlatformLabel(s.platform)).join(', ') + ' only'
      : 'Earlier: ' + earlierSeries.length + ' of ' + inTotal.length + ' services',
  } : null;
  // Per-service lifetime, from the SAME rows the total slide prints.
  const lifeSum = total.segments.reduce((a, g) => a + (_num(g.lifetime) > 0 ? g.lifetime : 0), 0);
  const breakdown = total.segments.map((g) => ({
    platform: g.platform, name: g.name, token: g.token, inTotal: inTotal.some((x) => x.platform === g.platform),
    lifetime: _num(g.lifetime), lifetimeText: g.lifetimeText || (_num(g.lifetime) != null ? _count(g.lifetime) : null),
    share: _num(g.lifetime) > 0 && lifeSum > 0 ? _round(g.lifetime / lifeSum, 10000) : 0,
    shareText: _num(g.lifetime) > 0 && lifeSum > 0 ? (g.lifetime / lifeSum < 0.01 ? '<1%' : Math.round((g.lifetime / lifeSum) * 100) + '%') : null,
  }));
  const xTicks = (() => {
    const n = 4;
    return Array.from({ length: n + 1 }, (_, i) => {
      const d = Math.round(xMin + (xSpan * i) / n);
      return { x: X(d), label: _wd(_dayOf(d), ref) };
    });
  })();
  const yTicks = (() => {
    const out = [];
    for (let v = yFloor; v <= yTop + 1e-9; v += axis.step) out.push({ y: Y(v), label: _count(Math.round(v)) });
    return out;
  })();
  const endParts = last && inTotal.length > 1 ? last.parts.map((p) => ({
    platform: p.platform, token: colourToken(p.platform), share: _round(p.value / last.value, 10000),
    name: streamingPlatformLabel(p.platform),
  })) : [];
  const info = [
    'A total is drawn only on dates where every service in it has a stored reading within ' + ALIGN_DAYS + ' days; between two readings the value is a straight line between them, never carried forward.',
    'Dots with a hollow centre sit on a date one service was not read, so its value is read between its neighbouring readings.',
    'Each service line starts once all of its tracks had been read, so a track joining never shows as growth.',
    ...(yFloor > 0 ? ['The vertical axis starts at ' + _count(Math.round(yFloor)) + ', not zero.'] : []),
  ];
  if (earlier) info.push('Before ' + _wd(_dayOf(xMin), ref) + ' only ' + earlier.names.join(', ') + ' had like-for-like readings (the other services had not been read yet), so that history is not drawn as part of the total.');
  if (last && total.lifetime && _num(total.lifetime.figure) != null && Math.round(last.value) !== total.lifetime.figure) {
    info.push('The big number is the lifetime total (' + total.lifetime.valueText + '), the same as the total slide. The line ends on ' + _wd(_dayOf(last.day), ref) + ', the last date every service shares, at ' + _count(Math.round(last.value)) + '.');
  }
  if (notInTotal.length) info.push('Not in the total (no aligned readings): ' + notInTotal.join(', ') + '.');
  return {
    key: kind, kind, title,
    headline: 'Lifetime streams',
    // ONE lifetime number: the same figure the total slide prints. The plotted
    // line ends on the last date every service shares, which can sit a few
    // hundred streams below it; the ⓘ says so.
    hero: total.lifetime && _num(total.lifetime.figure) != null
      ? { valueText: total.lifetime.valueText, figure: total.lifetime.figure, label: total.throughText ? 'through ' + total.throughText : 'lifetime' }
      : (last
        ? { valueText: _count(Math.round(last.value)), label: 'on ' + _wd(_dayOf(last.day), ref), figure: Math.round(last.value) }
        : { valueText: null, label: 'no aligned total yet', figure: null }),
    earlier, breakdown,
    lifetime: total.lifetime,
    end: last ? { matchesLifetime: !!(total.lifetime && total.lifetime.figure === Math.round(last.value)), date: _dayOf(last.day), dateText: _wd(_dayOf(last.day), ref), value: Math.round(last.value), valueText: _count(Math.round(last.value)), x: X(last.day), y: Y(last.value) } : null,
    plot: {
      xMin: _dayOf(xMin), xMax: _dayOf(xMax), yFloor: Math.round(yFloor), yTop: Math.round(yTop), xTicks, yTicks,
      lines, areas, endParts,
      rangeText: _wd(_dayOf(xMin), ref) + EN + _wd(_dayOf(xMax), ref),
      total: totalPts.map((p) => ({ x: X(p.day), y: Y(p.value), date: _dayOf(p.day), valueText: _count(Math.round(p.value)), approx: p.approx })),
    },
    coverage: {
      n: inTotal.length, of: total.segments.length,
      text: inTotal.length + ' of ' + total.segments.length + ' services in the total',
      dots: total.segments.map((s) => ({ platform: s.platform, token: s.token, filled: inTotal.some((x) => x.platform === s.platform) })),
    },
    axisNote: yFloor > 0 ? 'axis starts at ' + _count(Math.round(yFloor)) : null,
    reconcileText: null,
    info,
  };
}

// ── 3 · stream-weekly-spike ─────────────────────────────────────────────────

function buildSpike(data) {
  const kind = 'stream-weekly-spike';
  const title = 'Weekly streams';
  if (!data || !data.lanes.length) return _skip(kind, title, 'Weekly streams: no stored readings by service.');
  const hist = WS.weeklyGainHistory(data.lanes, { windowDays: 7, endDay: data.endDay });
  const cur = hist.get(0);
  if (!cur || !cur.combined || _num(cur.combined.gain) == null) return _skip(kind, title, 'Weekly streams: no service has two readings a week apart in the latest week.');
  const ref = Number(String(data.endDay).slice(0, 4));
  const weeks = [];
  const oldest = Math.min(SPIKE_WEEKS - 1, Math.max(...hist.keys()));
  for (let b = oldest; b >= 0; b -= 1) {
    const row = hist.get(b);
    const c = row && row.combined;
    const rawGain = c && _num(c.gain) != null ? c.gain : null;
    // Normalised to 7 days (the combined per-7-day rate; equals the gain when every span is the window).
    const gain = rawGain == null ? null : (_num(c.perWeek) != null ? c.perWeek : rawGain);
    const end = row && row.windowEnd ? row.windowEnd : _dayOf(_dn(data.endDay) - 7 * b);
    const start = row && row.windowStart ? row.windowStart : _dayOf(_dn(end) - 7);
    weeks.push({
      bucket: b, current: b === 0, weekStart: start, weekEnd: end,
      label: _wd(start, ref) + EN + _wd(end, ref),
      endText: _wd(end, ref),
      gain, rawGain, valueText: gain == null ? null : (c.everySpanIsWindow ? '' : '≈ ') + _signed(Math.round(gain)),
      coverage: c && c.coverage ? { n: c.coverage.n, of: c.coverage.of } : null,
      partial: !!(c && c.coverage && c.coverage.n < c.coverage.of),
      everySpanIsWindow: !!(c && c.everySpanIsWindow),
      longSpan: !!(c && rawGain != null && !c.everySpanIsWindow),
      hatch: false, sparse: false, estShare: 0,
    });
    // How much of the week's rate was scaled up from a span longer than 7 days.
    // A service that rounds its counts has no per-week rate (D14; weekly-streams
    // gives it none) and is never counted here.
    const pps = (row && Array.isArray(row.perPlatform) ? row.perPlatform : []).filter((p) => p && !isRoundedService(p.platform));
    const rateAll = pps.reduce((a, p) => a + (_num(p.perWeek) != null ? Math.max(0, p.perWeek) : 0), 0);
    const rateEst = pps.reduce((a, p) => a + (_num(p.perWeek) != null && !(p.spanMinDays === 7 && p.spanMaxDays === 7) ? Math.max(0, p.perWeek) : 0), 0);
    const w = weeks[weeks.length - 1];
    w.estShare = rateAll > 0 ? _round(rateEst / rateAll, 100) : 0;
    // A hatch marks a bar that is mostly an estimate; a small scaled share keeps the bar solid (the ≈ still shows).
    w.hatch = !w.current && w.longSpan && w.estShare >= HATCH_SHARE;
  }
  // A near-zero week next to normal ones is a reading gap (a service not captured
  // that week), not a quiet week: drawn as a gap and kept out of the usual.
  {
    const all = weeks.filter((w) => !w.current && w.gain != null).map((w) => w.gain);
    if (all.length >= MIN_PRIOR_WEEKS) {
      const m0 = median(all);
      if (m0 > 0) for (const w of weeks) if (!w.current && w.gain != null && w.gain < SPARSE_FRACTION * m0) { w.sparse = true; w.gain = null; w.valueText = null; }
    }
  }
  const prior = weeks.filter((w) => !w.current && w.gain != null).map((w) => w.gain);
  const enough = prior.length >= MIN_PRIOR_WEEKS;
  const med = enough ? median(prior) : null;
  const sorted = prior.slice().sort((a, b) => a - b);
  const bandLo = enough ? _quantile(sorted, 0.25) : null;
  const bandHi = enough ? _quantile(sorted, 0.75) : null;
  const curWeek = weeks[weeks.length - 1];
  const curGain = curWeek.gain;
  const ratio = enough && med > 0 && curGain != null ? curGain / med : null;
  let state = 'not-enough-weeks';
  if (ratio != null) state = ratio >= PERF_RULE.outlierMultiple ? 'spike' : (ratio <= PERF_RULE.needsAttentionBelow ? 'quiet' : 'usual');
  const stateText = { spike: 'Spike', usual: 'Usual week', quiet: 'Quiet week', 'not-enough-weeks': 'Not enough weeks' }[state];
  const top = Math.max(1, ...weeks.map((w) => (w.gain == null ? 0 : w.gain)), bandHi || 0);
  for (const w of weeks) w.heightPct = w.gain == null ? null : _pct(Math.max(0, w.gain) / top);
  const coverage = cur.combined.coverage;
  const info = [
    'Each bar is one calendar week of combined gains: every service’s gain between its own readings in that week, added, and scaled to 7 days when a service’s readings were further apart than that.',
    'The usual week is the median of the ' + prior.length + ' weeks before it' + (enough ? '; the band spans the middle half of them.' : ' (it needs ' + MIN_PRIOR_WEEKS + ').'),
    'Spike means ' + PERF_RULE.outlierMultiple + '× the usual week or more; quiet means half of it or less.',
  ];
  if (weeks.some((w) => w.partial)) info.push('A week where a service was not read counts only the services that were read, so it can understate.');
  if (weeks.some((w) => w.hatch)) info.push('A hatched bar is mostly scaled to 7 days from a longer span (a service was read late), so it is an estimate.');
  if (weeks.some((w) => w.sparse)) info.push('A gap is a week with too few readings to count (under a tenth of a usual week); it is left out of the usual.');
  return {
    key: kind, kind, title,
    headline: 'Weekly streams',
    state, stateText,
    hero: {
      ratio: ratio == null ? null : _round(ratio, 100),
      ratioText: ratio == null ? null : W.wRatio(ratio),
      unitText: ratio == null ? null : 'a usual week',
      gainText: curWeek.valueText,
      weekText: weeks[weeks.length - 1].label,
      label: cur.combined.everySpanIsWindow ? 'this week' : 'per 7 days, week to ' + curWeek.endText,
    },
    weeks,
    usual: enough ? {
      median: Math.round(med), medianText: _count(Math.round(med)),
      medianPct: _pct(med / top), loPct: _pct(bandLo / top), hiPct: _pct(bandHi / top),
      weeksUsed: prior.length,
    } : null,
    coverage: coverage ? { n: coverage.n, of: coverage.of, text: coverage.n === coverage.of ? 'All ' + coverage.of + ' services read' : coverage.n + ' of ' + coverage.of + ' services read' } : null,
    info,
  };
}

// ── 4 · stream-songs ────────────────────────────────────────────────────────

function _ordinalWord(rank, ordinal) { return ordinal || String(rank); }

function _latestPlaylistAdds(db, releaseId, endDay) {
  try {
    const r = db.prepare(`SELECT playlist_adds, captured_at FROM release_metric_points
       WHERE release_id = ? AND playlist_adds IS NOT NULL AND substr(captured_at, 1, 10) <= ?
       ORDER BY captured_at DESC LIMIT 1`).get(String(releaseId), endDay);
    if (!r || !Number.isFinite(Number(r.playlist_adds))) return null;
    const day = _day(r.captured_at);
    if (!day || _dn(endDay) - _dn(day) > PLAYLIST_FRESH_DAYS) return null;
    return { value: Number(r.playlist_adds), day };
  } catch (_) { return null; }
}

function _songList(accountId) {
  try {
    const DRM = require('../read-models/discography-read-model');
    const d = DRM.loadDiscography(accountId, {});
    return (d.releases || []).filter((r) => r && !r.isGroup);
  } catch (_) { return []; }
}

function buildSongs(db, data, ctx) {
  const kind = 'stream-songs';
  const title = 'Songs against their own baseline';
  if (!data || !data.byRelease.size) return _skip(kind, title, 'Songs: no stored readings by song.');
  const endDay = data.endDay;
  const ref = Number(String(endDay).slice(0, 4));
  const songs = _songList(ctx.accountId);
  const rows = [];
  for (const song of songs) {
    const lanes = data.byRelease.get(song.id);
    if (!lanes || !lanes.length) continue;
    const hist = WS.weeklyGainHistory(lanes, { windowDays: 7, endDay });
    const cur = hist.get(0);
    if (!cur || !cur.combined || _num(cur.combined.gain) == null) continue;
    // Per 7 days (the same normalisation as the weekly-streams slide): a service
    // read 14 days apart contributes half its gain, so the bar is one week's worth.
    const rawGain = cur.combined.gain;
    const gain = _perWeekOf(cur.combined);
    const approx = !cur.combined.everySpanIsWindow;
    const relDay = _day(song.releaseDate);
    const ageDays = relDay ? _dn(endDay) - _dn(relDay) : null;
    // A release dated after the latest reading has not come out yet.
    if (ageDays != null && ageDays < 0) continue;
    const young = ageDays != null && ageDays < SONG_BASELINE_WEEKS * 7;
    const prior = [];
    for (let b = 1; b <= SONG_BASELINE_WEEKS; b += 1) {
      const row = hist.get(b);
      const g = row && row.combined && _num(row.combined.gain) != null ? _perWeekOf(row.combined) : null;
      if (g != null) prior.push(g);
    }
    let baseline = null;
    if (!young && prior.length >= MIN_PRIOR_WEEKS) baseline = Math.round(median(prior));
    let chip = { kind: 'none', text: null };
    let ratio = null;
    let dir = null;
    if (baseline != null && baseline > 0) {
      ratio = gain / baseline;
      dir = ratio >= 1 + FLAT_BAND ? 'up' : (ratio <= 1 - FLAT_BAND ? 'down' : 'flat');
      chip = { kind: 'ratio', text: W.wRatio(ratio) + ' its usual', dir };
    } else if (young) {
      let rank = null;
      try { rank = SAME_AGE.sameAgeRank(db, ctx.accountId, song.id); } catch (_) { rank = null; }
      chip = rank && rank.ok
        ? { kind: 'sameAge', text: _ordinalWord(rank.rank, rank.ordinal) + '-best start of ' + rank.of, rank: rank.rank, of: rank.of, week: rank.week }
        : { kind: 'new', text: 'New release' };
    } else {
      chip = { kind: 'none', text: 'Not enough weeks' };
    }
    const adds = _latestPlaylistAdds(db, song.id, endDay);
    rows.push({
      releaseId: song.id, title: song.title, artworkUrl: song.artworkUrl || null,
      // The adapter's cover warming reads `coverUrl` and attaches `coverSrc`.
      coverUrl: song.artworkUrl || null,
      releaseDate: relDay, young,
      gain, rawGain, approx,
      valueText: (approx ? '≈ ' : '') + _signed(Math.round(gain)),
      baseline: baseline == null ? null : { value: Math.round(baseline), text: _count(Math.round(baseline)), weeksUsed: prior.length },
      ratio: ratio == null ? null : _round(ratio, 100),
      dir, chip,
      playlistAdds: adds ? { value: adds.value, text: _count(adds.value) + ' playlist adds', through: _wd(adds.day, ref) } : null,
      coverage: cur.combined.coverage ? { n: cur.combined.coverage.n, of: cur.combined.coverage.of } : null,
    });
  }
  if (!rows.length) return _skip(kind, title, 'Songs: no song has two readings a week apart in the latest week.');
  rows.sort((a, b) => b.gain - a.gain || (a.title < b.title ? -1 : 1));
  const top = rows.slice(0, MAX_SONGS);
  const scale = Math.max(1, ...top.map((r) => Math.max(r.gain, r.baseline ? r.baseline.value : 0)));
  for (const r of top) {
    r.barPct = _pct(Math.max(0, r.gain) / scale);
    r.tickPct = r.baseline ? _pct(r.baseline.value / scale) : null;
  }
  const weekEnd = _dayOf(_dn(endDay));
  const anyApprox = top.some((r) => r.approx);
  return {
    key: kind, kind, title,
    headline: 'Songs against their own baseline',
    weekText: (anyApprox ? 'Per 7 days, week to ' : 'Week to ') + _wd(weekEnd, ref),
    rows: top,
    shown: top.length, of: rows.length,
    info: [
      'Each bar is the song’s combined gain in the latest calendar week (every service between its own readings, added), scaled to 7 days when a service’s readings were further apart than that (marked ≈).',
      'The tick is the song’s own median weekly gain, on the same per-7-day basis, over the ' + SONG_BASELINE_WEEKS + ' weeks before it; it needs ' + MIN_PRIOR_WEEKS + ' of them.',
      'A song under ' + SONG_BASELINE_WEEKS + ' weeks old has no baseline yet: it is ranked by Spotify streams in the same week of life against the other releases.',
      'Up or down means more than ' + Math.round(FLAT_BAND * 100) + '% away from its baseline.',
    ],
  };
}

// ── entry ───────────────────────────────────────────────────────────────────

/**
 * build(db, doc, brief, ctx) → [stream-total, stream-cumulative, stream-weekly-spike, stream-songs]
 * ctx: { accountId, ... }. Never throws: a failing builder becomes a {skip}.
 */
function build(db, doc, brief, ctx = {}) {
  const guard = (kind, title, fn) => {
    try { return fn(); } catch (err) { return _skip(kind, title, title + ': could not be built.'); }
  };
  const total = guard('stream-total', 'Streaming total', () => buildTotal(doc));
  let data = null;
  try {
    if (db && ctx.accountId) {
      const cap = _day(brief && brief.week && brief.week.to);
      data = loadLanes(db, ctx.accountId, cap);
    }
  } catch (_) { data = null; }
  return [
    total,
    guard('stream-cumulative', 'Lifetime streams', () => buildCumulative(total, data)),
    guard('stream-weekly-spike', 'Weekly streams', () => buildSpike(data)),
    guard('stream-songs', 'Songs against their own baseline', () => buildSongs(db, data, ctx)),
  ];
}

module.exports = {
  build, buildTotal, buildCumulative, buildSpike, buildSongs, serviceSeries, loadLanes, colourToken,
  SPIKE_WEEKS, MIN_PRIOR_WEEKS, SONG_BASELINE_WEEKS, MAX_SONGS, ALIGN_DAYS,
};
