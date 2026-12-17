// screens/music/release/page-model.js — the numbers of the 1.6 release page
// (DESIGN-1.6 §1.5, §5.4 "Release page"; optimize-16 w2c, unit 2.3,
// 2026-09-27).
//
// PURE. No DOM, no IPC, no wall clock (the caller passes `today`). Inputs are
// the release detail VM already on ctx (ctx.releaseDetailPage) and the
// Catalog report already on ctx (ctx.discography.report, report-model.js) —
// the page adds no read of its own.
//
// THE PAGE LEADS WITH THE COMBINED STREAMS (owner ruling 2026-10-12: "gains
// should be added and shown as a cumulative 'this is how many streams we got'
// and then also showing us the breakdown per platform"):
//   1. combined     — ONE gained figure = Σ each service's gain over ITS OWN
//                     window (combinedGain), and the all-services lifetime
//                     total (combinedLifetime), each with the services it
//                     covers, the span range, "N of M tracks" and the
//                     data-through dates; then the per-platform breakdown
//                     (lifetime, gain, span, data-through) beside it;
//   2. Spotify      — its own change judged against its usual week, and
//                     Spotify's OWN 7-day figure as a labelled CROSS-CHECK
//                     (never part of the sum, never the primary number);
//   3. lanes        — the same change for every service, one row each;
//   4. placements   — approvals, deduplicated, with their dates;
//   5. lifetime     — each service's own all time.

// Where each figure comes from
//   lane change   the read model's one weekly definition (presentation/
//                 weekly-streams.js) forwarded as vm.lanesWeekly.perPlatform:
//                 latest reading minus the last reading at or before the
//                 7-day window start, per service; dead lanes, joined lanes,
//                 basis changes (Apple restatements) and unconfirmed drops are
//                 named, never a +0.
//   usual         adapters/_shared/usual.js usualFor over that service's own
//                 captured readings (kind 'cumulative', after its last basis
//                 change), judged with judge() and worded with ladderPhrase()
//                 — the definitions the Catalog report and Today use.
//   own 7-day     Spotify's stored "last 7 days" figure (report row.week) and
//                 its Rule W prior (row.prior).
//   week N        whole weeks since the release day, counted to the change's
//                 end day (the data date, never today).

import { dayKey, daysApart, fmtSigned, fmtCount } from '../../../lib/passport-format.js';
import { sameStreamingPlatform, streamingPlatformOrder, streamingPlatformLabel, combinedLine, lifetimeLineRead,
  isRoundedRow, isScrapeDayPlatform, APPROX } from '../../../adapters/_shared/platform-registry.js';
import { guardRoundedGain } from '../catalog/report-model.js';
import { stableSort } from '../../../adapters/table-sort.js';
import { appleSourceKey, sourceLabel, sourceMetricWord } from '../../../lib/source-labels.js';
import { usualFor, judge, ladderPhrase, usualSentence, materialityFloor, usualValueText, PLATFORM_NAMES } from '../../../adapters/_shared/usual.js';

export const RELEASE_PAGE_RULES = Object.freeze({
  WEEK_N_MAX: 26,           // "week N" is printed while the release is this young
  MOMENTUM_WEEKS: 26,       // the Per week chart shows at most this many weeks
  TOP_APPROVALS: 5,         // placements: approvals listed
  STALE_DAYS: 10,           // a service's newest reading older than this is named
});

// Service names and order come from the shared registry (youtube and
// youtubemusic are separate services; apple folds into applemusic).
// The two Apple sources are NOT one service here: 'applemusic' counts monthly
// listeners (imported), 'apple' counts 28-day streams (see lib/source-labels.js).
// `noun` stays 'plays' for both Apple keys: the combined-total "counts plays,
// not streams" footnote (release/page.js) and its tests key off it. The exact
// metric word rides beside it as `metric` ('streams' | 'monthly listeners').
const SERVICE_NOUN = Object.freeze({ applemusic: 'plays', apple: 'plays', soundcloud: 'plays' });
const PITCH_PLATFORM_NAMES = Object.freeze({
  dailyplaylists: 'Daily Playlists', submithub: 'SubmitHub', groover: 'Groover',
});

function _num(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function _base(key) {
  return String(key || '').toLowerCase().replace(/_\d+$/, '');
}

export function serviceName(key) {
  const apple = sourceLabel(key, { short: true });
  if (apple) return apple;
  const k = _base(key);
  return streamingPlatformLabel(key) || PLATFORM_NAMES[k] || (key ? String(key) : 'Unknown service');
}

/** serviceMetric(key) → what the series counts, in words (Apple's two sources differ), or null. */
export function serviceMetric(key) {
  return sourceMetricWord(key);
}

export function serviceNoun(key) {
  return SERVICE_NOUN[_base(key)] || 'streams';
}

function _order(key) {
  return streamingPlatformOrder(key);
}

function _day(v) {
  if (v == null || v === '') return null;
  const s = String(v);
  // A bare stored day is that calendar day; an instant is filed by the one
  // day rule (passport-format dayKey, Central).
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  if (/^\d{4}-\d{2}-\d{2}T00:00:00(\.000)?Z$/.test(s)) return s.slice(0, 10);
  return dayKey(s);
}

/**
 * laneReadings(vm) → Map platformKey → [{ date, value }] — each service's
 * CAPTURED readings (carried-forward points are not readings; a null is no
 * reading, never 0). Reads the full unwindowed series (vm.sparkChart) when
 * present, else vm.chart.
 */
export function laneReadings(vm) {
  const src = vm && vm.sparkChart && Array.isArray(vm.sparkChart.dates) ? vm.sparkChart
    : (vm && vm.chart && Array.isArray(vm.chart.dates) ? vm.chart : null);
  const out = new Map();
  if (!src || !Array.isArray(src.series)) return out;
  for (const s of src.series) {
    if (!s || !s.platformKey || !Array.isArray(s.points)) continue;
    const measured = Array.isArray(s.measured) && s.measured.length === s.points.length ? s.measured : null;
    const byDay = new Map();
    s.points.forEach((v, i) => {
      if (measured && measured[i] === false) return;
      const n = _num(v);
      const day = _day(src.dates[i]);
      if (n == null || !day) return;
      byDay.set(day, n); // several captures on one day: the later one is kept
    });
    const list = Array.from(byDay.entries()).sort((a, b) => (a[0] < b[0] ? -1 : 1)).map(([date, value]) => ({ date, value }));
    // SoundCloud's leading zeros before its first non-zero reading are not
    // readings of this release (§5.4 "show as —").
    const firstLive = list.findIndex((p) => p.value > 0);
    out.set(s.platformKey, firstLive > 0 ? list.slice(firstLive) : (firstLive < 0 ? [] : list));
  }
  return out;
}

function _usualFrom(points, sinceDay) {
  const pts = sinceDay ? points.filter((p) => p.date >= sinceDay) : points;
  if (pts.length < 2) return { ok: false, k: 0, need: 4, reason: 'too_little_history' };
  return usualFor(pts, { kind: 'cumulative' });
}

/**
 * buildLanes(vm) → one row per service, Spotify first then by size of this
 * week's change. Every row: { key, name, noun, status, change, usual, words,
 * allTime, lastDay, basisChange }.
 *   status 'measured'    change = { from, to, days, abs, perWeek, current, prior, unusual, direction }
 *          'not_captured' no reading inside the week (lastDay says when)
 *          'joined'      first reading inside the week (a baseline, not a gain)
 *          'basis'       the service restated its count inside the week
 *          'unconfirmed' the newest reading dropped and waits for the next capture
 *          'none'        nothing in the weekly read (no second reading)
 */
export function paceChange(points, change) {
  if (!change || !(change.days > 0)) return null;
  const earlier = points.filter((p) => p.date <= change.from);
  if (earlier.length < 2) return null;
  const b = earlier[earlier.length - 1];
  const a = earlier[earlier.length - 2];
  const days = daysApart(a.date, b.date);
  if (!(days > 0) || days > RELEASE_PAGE_RULES.STALE_DAYS || change.days > RELEASE_PAGE_RULES.STALE_DAYS || b.value < a.value) return null;
  const prior = (b.value - a.value) / days;
  const current = change.abs / change.days;
  const dir = current > prior ? 'up' : current < prior ? 'down' : 'flat';
  const pct = prior > 0 ? Math.abs((current - prior) / prior * 100) : null;
  const size = pct == null ? '' : (pct < 0.1 ? 'under 0.1' : pct.toFixed(1)) + '% ';
  return { dir, pct, from: a.date, to: b.date,
    text: dir === 'flat' ? 'Weekly pace unchanged' : 'Weekly pace ' + size + (dir === 'up' ? 'higher' : 'lower') + (prior === 0 ? ' from zero' : ' than the prior interval') };
}

/**
 * laneVerdict(comparison, usual, judgement) → 'above' | 'below' | 'usual' |
 * 'nohistory' | 'unclear'. The chip on the lanes table is drawn from THIS and
 * nothing else, and it follows the same bands as ladderPhrase (usual.js), so
 * the chip and the words beside it can never disagree:
 *   nohistory  fewer than the needed weeks of history ("Not enough history")
 *   above      ratio above 1.5 (or an unusual move up)
 *   below      ratio under 0.67 (or an unusual move down / a reversal)
 *   usual      ratio 0.67 to 1.5 ("about usual"), or a week within the
 *              materiality floor of the usual one (usual.js materialityFloor)
 *   unclear    the words give only the baseline (usual week smaller than the
 *              platform's rounding, a median of zero, or an interval that
 *              straddles bands): no verdict is claimed.
 */
export function laneVerdict(c, u, j) {
  if (!u || !u.ok) return 'nohistory';
  if (!c || !c.ok) return 'unclear';
  if (u.allWithinStep) return 'unclear';
  const med = u.median;
  const unusualDir = j && j.unusual && j.direction ? j.direction : null;
  if (u.kind === 'rolling') {
    // "within a usual week's swing" is a plain Usual; "larger than" without an unusual
    // direction makes no claim.
    if (unusualDir) return unusualDir === 'up' ? 'above' : 'below';
    const inside = (x) => x != null && Math.abs(x) <= med;
    return med > 0 && inside(c.perWeek) && inside(c.perWeekLo) && inside(c.perWeekHi) ? 'usual' : 'unclear';
  }
  if (!(Math.round(med) !== 0)) return unusualDir === 'up' ? 'above' : unusualDir === 'down' ? 'below' : 'unclear';
  // The materiality floor usual.js judges with: a week within it of the usual
  // week (0 against a usual +1) is about usual, never "Below".
  if (!unusualDir && c.perWeek != null
    && Math.abs(c.perWeek - med) < materialityFloor(u.kind || 'cumulative', c.new ? c.new.value : null, med)) return 'usual';
  const band = (x) => { const r = x / med; return r < 0 ? 'reverse' : r > 10 ? 'far' : r > 1.5 ? 'above' : r >= 0.67 ? 'usual' : 'below'; };
  const lo = c.perWeekLo; const hi = c.perWeekHi;
  const b = band(c.perWeek);
  if (lo != null && hi != null && lo !== hi && (band(lo) !== b || band(hi) !== b)) return 'unclear';
  if (b === 'above') return 'above';
  if (b === 'below') return 'below';
  if (b === 'usual') return 'usual';
  if (b === 'reverse') return unusualDir ? (unusualDir === 'up' ? 'above' : 'below') : 'unclear';
  return unusualDir === 'down' ? 'below' : 'above'; // far above the usual week
}

export function buildLanes(vm) {
  const weekly = vm && vm.lanesWeekly ? vm.lanesWeekly : null;
  const table = Array.isArray(vm && vm.lanesTable) ? vm.lanesTable : [];
  const readings = laneReadings(vm);
  const keys = new Set();
  for (const r of table) if (r && r.platformKey) keys.add(r.platformKey);
  for (const k of readings.keys()) keys.add(k);
  const same = (a, b) => { try { return sameStreamingPlatform(a, b) || _base(a) === _base(b); } catch (_) { return _base(a) === _base(b); } };
  // Apple's two sources (apple = 28-day streams, applemusic = monthly listeners)
  // stay two lanes: an entry is matched on its own source first, and only falls
  // back to the folded service when the release carries just one Apple lane.
  const appleKinds = new Set(Array.from(keys).map(appleSourceKey).filter(Boolean));
  const find = (list, k) => {
    if (!Array.isArray(list)) return null;
    const kind = appleSourceKey(k);
    if (kind) {
      const own = list.find((x) => x && appleSourceKey(x.platform) === kind && _base(x.platform) === _base(k));
      if (own) return own;
      if (appleKinds.size > 1) return null;
    }
    return list.find((x) => x && same(x.platform, k)) || null;
  };
  const byPlatform = Array.isArray(vm && vm.lifetimeByPlatform) ? vm.lifetimeByPlatform : [];
  const rows = [];
  for (const key of keys) {
    const t = table.find((r) => r.platformKey === key) || {};
    const pts = readings.get(key) || [];
    const last = pts.length ? pts[pts.length - 1] : null;
    const lp = find(byPlatform, key);
    const row = {
      key, name: serviceName(key), noun: serviceNoun(key), metric: serviceMetric(key), status: 'none', change: null, usual: null, words: null,
      // The lifetime is the platform's latest non-null reading with ITS date.
      allTime: lp && _num(lp.lifetime) != null ? { n: _num(lp.lifetime), day: _day(lp.dataThrough) || (last ? last.date : null) }
        : (t.total != null ? { n: t.total, day: last ? last.date : null } : (last ? { n: last.value, day: last.date } : null)),
      lastDay: last ? last.date : null, firstDay: pts.length ? pts[0].date : null,
      basisChange: t.basisChange || null, source: t.source || null, readings: pts.length,
    };
    const per = weekly ? find(weekly.perPlatform, key) : null;
    const dead = weekly ? find(weekly.notCaptured, key) : null;
    const joined = weekly ? find(weekly.joined, key) : null;
    const basis = weekly ? find(weekly.basisChanged, key) : null;
    const pend = weekly ? find(weekly.unconfirmed, key) : null;
    const sinceDay = basis ? _day(basis.date) : (t.basisChange && t.basisChange.date ? _day(t.basisChange.date) : null);
    const u = _usualFrom(pts, sinceDay);
    row.usual = u && u.ok
      ? { ok: true, median: u.median, k: u.k, lo: u.lo, hi: u.hi, from: u.from, to: u.to, contiguous: u.contiguous }
      : { ok: false, k: (u && u.k) || 0, need: (u && u.need) || 4 };
    row.usualSentence = u ? usualSentence(u, { range: false }) : null;
    // numbers-17: the platform's own window — gain / fromDate / toDate /
    // spanDays / lifetime (the legacy abs / from / to / current still reads).
    const gainV = per ? (_num(per.gain) != null ? _num(per.gain) : _num(per.abs)) : null;
    // D14: a rounded service never gets a weekly change here, even when an
    // older writer sent its lane a gain (R1 review I1).
    // The key is read without separators so a 'youtube_music' spelling is
    // the same service (R3 review M4).
    const roundedLane = isRoundedRow({ platform: key, label: per && per.label })
      || isRoundedRow({ platform: _base(key).replace(/[\s_-]+/g, '') });
    if (per && gainV != null && !roundedLane) {
      const from = _day(per.fromDate || per.from);
      const to = _day(per.toDate || per.to);
      const days = _num(per.spanDays) != null ? _num(per.spanDays) : daysApart(from, to);
      const abs = gainV;
      const perWeek = days > 0 ? Math.round((abs / days) * 7) : null;
      row.status = 'measured';
      row.change = { from, to, days, abs, perWeek, current: _num(per.lifetime) != null ? _num(per.lifetime) : _num(per.current), prior: _num(per.priorLifetime) != null ? _num(per.priorLifetime) : _num(per.prior), unusual: false, direction: null };
      if (perWeek != null && u && u.ok) {
        const c = { ok: true, kind: 'cumulative', perWeek, perWeekLo: perWeek, perWeekHi: perWeek, change: abs, new: { value: row.change.current || 0, step: 0 } };
        const j = judge(c, u);
        row.change.unusual = !!j.unusual;
        row.change.direction = j.direction;
        const w = ladderPhrase(c, u, j);
        row.words = w ? w.charAt(0).toUpperCase() + w.slice(1) : null;
        row.verdict = laneVerdict(c, u, j);
        // Under the materiality floor the chip says Usual; the words agree.
        if (row.verdict === 'usual' && u.kind !== 'rolling' && !/^about usual/i.test(row.words || '')) {
          row.words = 'About usual (a usual week is ' + usualValueText(u) + ')';
        }
        // Beyond ten usual weeks ladderPhrase gives only the baseline; the chip claims
        // a direction, so the words say it too.
        if (u.kind !== 'rolling' && Math.round(u.median) !== 0 && row.words && (row.verdict === 'above' || row.verdict === 'below')
          && perWeek / u.median > 10) {
          row.far = true;
          row.words = (row.verdict === 'above' ? 'Far above' : 'Far below') + ' a usual week. ' + row.words;
        }
      }
      if (!row.verdict) row.verdict = laneVerdict(null, u, null);
      row.pace = paceChange(pts, row.change);
      if (to) row.lastDay = to > (row.lastDay || '') ? to : row.lastDay;
    } else if (per && (per.noGainReason === 'rounded-counts' || roundedLane) && !dead) {
      // D14: the service rounds its counts, so its lane has no weekly change
      // (the read model gives it none); the reason is named, the lifetime stays.
      // A stale one is named as stale below (the read model's order).
      row.status = 'rounded';
    } else if (pend) {
      row.status = 'unconfirmed';
      row.pending = { day: _day(pend.date), value: _num(pend.value), held: _num(pend.held) };
    } else if (basis) {
      row.status = 'basis';
      row.basis = { day: _day(basis.date), value: _num(basis.value), previous: _num(basis.previous), previousDay: _day(basis.previousDate) };
    } else if (joined) {
      row.status = 'joined';
      row.joined = { day: _day(joined.date), baseline: _num(joined.baseline) };
    } else if (dead) {
      row.status = 'not_captured';
      row.lastDay = _day(dead.lastCapture) || row.lastDay;
    } else if (per && per.noGainReason === 'prior-too-old') {
      row.status = 'prior_old';
    }
    rows.push(row);
  }
  rows.sort((a, b) => {
    if (_base(a.key) === 'spotify') return -1;
    if (_base(b.key) === 'spotify') return 1;
    const av = a.change ? a.change.abs : -Infinity;
    const bv = b.change ? b.change.abs : -Infinity;
    return (bv - av) || (_order(a.key) - _order(b.key));
  });
  return rows;
}

const EXCLUDED_WHY = Object.freeze({
  'not-read-recently': 'not read in the last week',
  'prior-too-old': 'earlier reading too old to compare',
  'rounded-counts': 'counts are rounded, so a weekly change is not measurable',
  'first-reading': 'first reading, nothing earlier to compare',
  'too-recent': 'earlier reading too recent to compare',
  restated: 'restated its count',
  'basis-changed': 'restated its count',
  'unconfirmed-drop': 'newest reading dropped; waiting to confirm',
  'no-reading': 'no reading',
});

function _why(reason) {
  return EXCLUDED_WHY[reason] || 'no earlier reading to compare';
}

// Rule 5 per row: "1 of 2 tracks" when this service read (or, for the gain,
// measured) fewer tracks than the album has; null when whole or not an album.
function _tracksNote(t, included) {
  if (!t || typeof t !== 'object') return null;
  const total = _num(t.total);
  if (!(total > 1)) return null;
  const read = _num(t.read);
  const measured = included ? _num(t.measured) : null;
  if (read != null && read < total) {
    return measured != null && measured < read
      ? `${read} of ${total} tracks (gain from ${measured})` : `${read} of ${total} tracks`;
  }
  return measured != null && measured < total ? `${measured} of ${total} tracks` : null;
}

/**
 * whenPhrase(day, today) -> "this week" only when the day is within the last
 * 7 days; otherwise the dated phrase "on Oct 3". One helper so the hero,
 * lanes and fold share the wording.
 */
export function whenPhrase(day, today) {
  const d = _day(day);
  if (!d) return 'recently';
  const t = _day(today);
  const ago = t ? daysApart(d, t) : null;
  if (ago != null && ago >= 0 && ago < 7) return 'this week';
  return `on ${fmtDayShort(d)}`;
}
const _MON = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'];
function fmtDayShort(d) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(d));
  return m ? `${_MON[Number(m[2]) - 1]} ${Number(m[3])}` : String(d);
}

function _spanLabel(days, mn, mx) {
  if (mn != null && mx != null && mn !== mx) return `${mn}\u2013${mx} days`;
  const d = days != null ? days : (mn != null ? mn : null);
  return d != null ? `${d} ${d === 1 ? 'day' : 'days'}` : null;
}

/**
 * buildCombined(vm) → the release's HEADLINE streams, or null when the read
 * model carried none (numbers-17, owner ruling 2026-10-12):
 *   { gain, headline, qualifier, gainLine, thisWeek, noGainWhy, pct,
 *     lifetime, lifetimeText, lifetimeLine, tracksPartial,
 *     rows: [{ key, name, noun, lifetime, dataThrough, gain, spanDays, fromDate, toDate,
 *              perWeek (only when the span is not 7), included, why }],
 *     excluded: [{ name, why }], spotifyCheck, historyMayDiffer }
 * Never sums anything itself: gain = combinedGain.gain, lifetime =
 * combinedLifetime.value. "this week" only when every span is the window.
 */
export function buildCombined(vm) {
  if (!vm) return null;
  const by = Array.isArray(vm.lifetimeByPlatform) ? vm.lifetimeByPlatform : [];
  // A rounded service never counts in the gain, even from an older writer (D14).
  const g = vm.combinedGain && typeof vm.combinedGain === 'object' ? guardRoundedGain(vm.combinedGain, by) : null;
  const lt = vm.combinedLifetime && typeof vm.combinedLifetime === 'object' ? vm.combinedLifetime : null;
  if (!g && !lt && !by.length) return null;
  const gain = g ? _num(g.gain) : null;
  const lifetime = lt ? _num(lt.value) : null;
  const tc = vm.tracksCoverage && typeof vm.tracksCoverage === 'object' ? vm.tracksCoverage : null;
  const tracksPartial = tc && _num(tc.of) > 0 && _num(tc.n) < _num(tc.of) ? `${_num(tc.n)} of ${_num(tc.of)} tracks` : null;
  const line = g ? combinedLine(g) : null;
  const rows = by.map((p) => {
    const rounded = isRoundedRow(p);
    const included = !rounded && p.included === true && _num(p.gain) != null;
    const spanDays = included ? _num(p.spanDays) : null;
    const perWeek = included && spanDays !== 7 && _num(p.perWeek) != null ? Math.round(_num(p.perWeek)) : null;
    return {
      key: p.platform, name: p.label || serviceName(p.platform), noun: serviceNoun(p.platform), metric: serviceMetric(p.platform),
      lifetime: _num(p.lifetime), dataThrough: _day(p.dataThrough), lifetimeFrom: _day(p.lifetimeFrom),
      tracksBehind: _num(p.tracksBehind), tracksRead: _num(p.tracksRead),
      // YouTube Music counts are rounded: ≈. Scrape-day services: "read" a day.
      rounded, scrapeDay: isScrapeDayPlatform(p),
      gain: included ? _num(p.gain) : null,
      spanDays, spanMin: included ? _num(p.spanMinDays) : null, spanMax: included ? _num(p.spanMaxDays) : null,
      fromDate: included ? _day(p.fromDate) : null, toDate: included ? _day(p.toDate) : null,
      spanLabel: included ? _spanLabel(spanDays, _num(p.spanMinDays), _num(p.spanMaxDays)) : null,
      perWeek, included,
      tracksNote: _tracksNote(p.tracks, included),
      why: included ? null : _why(rounded ? 'rounded-counts' : (p.excludedReason || p.noGainReason)),
      // 1.9 Plan D Releases Task 3: the service's own reading facts, for its
      // source card (null when the read model sent none).
      sourceFacts: p.sourceFacts && typeof p.sourceFacts === 'object' ? p.sourceFacts : null,
    };
  }).sort((a, b) => (b.lifetime || 0) - (a.lifetime || 0) || streamingPlatformOrder(a.key) - streamingPlatformOrder(b.key));
  const gainApprox = gain != null && rows.some((r) => r.included && r.rounded);
  const lifeApprox = lifetime != null && rows.some((r) => r.lifetime != null && r.rounded);
  const lifeLine = lt ? lifetimeLineRead(lt) : null;
  const sp = by.find((p) => p && _base(p.platform) === 'spotify' && p.spotifyOwn7d && _num(p.spotifyOwn7d.value) != null);
  const noGainWhy = gain != null ? null
    : (rows.length && rows.every((r) => !r.included)
      ? `No service has an earlier reading to compare yet (${Array.from(new Set(rows.map((r) => r.why))).join('; ')})`
      : 'No gain to report yet');
  return {
    gain,
    gainApprox,
    lifeApprox,
    headline: gain != null ? `${gainApprox ? APPROX : ''}${fmtSigned(gain)} ${Math.abs(gain) === 1 ? 'stream' : 'streams'}` : null,
    qualifier: line ? line.replace(/^\S+ streams? /, '') : null,
    gainLine: line,
    thisWeek: !!(g && g.everySpanIsWindow),
    noGainWhy,
    pct: g ? _num(g.pct) : null,
    lifetime,
    lifetimeText: lifetime != null ? `${lifeApprox ? APPROX : ''}${fmtCount(lifetime)}` : null,
    lifetimeLine: lifeLine,
    tracksPartial,
    rows,
    excluded: rows.filter((r) => !r.included).map((r) => ({ name: r.name, why: r.why })),
    spotifyCheck: sp ? {
      value: _num(sp.spotifyOwn7d.value), day: _day(sp.spotifyOwn7d.day), fromDay: _day(sp.spotifyOwn7d.fromDay),
      label: sp.spotifyOwn7d.label || 'Spotify\u2019s own 7-day figure',
    } : null,
    historyMayDiffer: vm.historyMayDifferFromHeadline === true,
  };
}

/** releaseWeekN(releaseDay, dataDay) → 1-based week of the release, or null. */
export function releaseWeekN(releaseDay, dataDay) {
  if (!releaseDay || !dataDay) return null;
  const d = daysApart(releaseDay, dataDay);
  if (d == null || d < 0) return null;
  return Math.floor(d / 7) + 1;
}

// Pitch dedupe key (§5.4 Pitching "Read side"): platform, curator without its
// "\nStandard" tier line, trimmed playlist.
function _pitchKey(p) {
  const cur = String(p.curatorName || '').split('\n')[0].trim().toLowerCase();
  const pl = String(p.playlistName || '').trim().toLowerCase();
  return [_base(p.platformKey), cur, pl].join('|');
}
const _RANK = { accepted: 3, rejected: 2, pending: 1 };

/**
 * buildPlacements(placements) → { approvals, playlists, awaiting, declined,
 *   pitched, top[], platforms[], latestDay } | null (nothing pitched).
 * One row per (platform, curator, playlist), status priority accepted >
 * rejected > pending. Followers are as the curator's dashboard showed them,
 * undated, and never added up.
 */
export function buildPlacements(placements) {
  const list = Array.isArray(placements) ? placements.filter(Boolean) : [];
  if (!list.length) return null;
  const byKey = new Map();
  for (const p of list) {
    const k = _pitchKey(p);
    const st = p.status === 'accepted' || p.status === 'rejected' ? p.status
      : (p.statusLabel === 'accepted' ? 'accepted' : (p.statusLabel === 'declined' ? 'rejected' : 'pending'));
    const cur = byKey.get(k);
    if (!cur || (_RANK[st] || 0) > (_RANK[cur.status] || 0)) byKey.set(k, { ...p, status: st });
  }
  const rows = Array.from(byKey.values());
  const approved = rows.filter((r) => r.status === 'accepted');
  const playlists = new Set(approved.map((r) => String(r.playlistName || '').trim().toLowerCase()).filter((x) => x && x !== '—'));
  const top = approved.slice().sort((a, b) => ((_num(b.followers) ?? -1) - (_num(a.followers) ?? -1))
    || String(b.dateResolved || '').localeCompare(String(a.dateResolved || '')))
    .slice(0, RELEASE_PAGE_RULES.TOP_APPROVALS)
    .map((r) => ({
      playlist: r.playlistName && r.playlistName !== '—' ? String(r.playlistName) : null,
      curator: r.curatorName ? String(r.curatorName).split('\n')[0].trim() : null,
      platform: PITCH_PLATFORM_NAMES[_base(r.platformKey)] || serviceName(r.platformKey),
      pitched: _day(r.datePitched),
      approvedBy: _day(r.dateResolved),
      followers: _num(r.followers),
    }));
  const platforms = Array.from(new Set(rows.map((r) => PITCH_PLATFORM_NAMES[_base(r.platformKey)] || serviceName(r.platformKey))));
  let latestDay = null;
  for (const r of rows) { const d = _day(r.dateResolved); if (d && (!latestDay || d > latestDay)) latestDay = d; }
  return {
    pitched: rows.length,
    approvals: approved.length,
    playlists: playlists.size,
    awaiting: rows.filter((r) => r.status === 'pending').length,
    declined: rows.filter((r) => r.status === 'rejected').length,
    top,
    more: Math.max(0, approved.length - top.length),
    platforms,
    latestDay,
  };
}

/**
 * momentumIntervals(points, maxWeeks) → [{ from, to, v, source }] between
 * consecutive captured readings of ONE service, the newest `maxWeeks` weeks.
 * The kernel merges short intervals and marks long ones (K19).
 */
export function momentumIntervals(points, maxWeeks = RELEASE_PAGE_RULES.MOMENTUM_WEEKS) {
  const pts = Array.isArray(points) ? points : [];
  if (pts.length < 2) return [];
  const end = pts[pts.length - 1].date;
  const out = [];
  for (let i = 1; i < pts.length; i += 1) {
    const a = pts[i - 1];
    const b = pts[i];
    const age = daysApart(b.date, end);
    if (age != null && age > maxWeeks * 7) continue;
    // A drop in a lifetime counter is a restatement, not a week that lost
    // streams: it is left out of the bars (the lanes table names it).
    if (b.value < a.value) continue;
    out.push({ from: a.date, to: b.date, v: b.value - a.value, source: 'captured' });
  }
  return out;
}

/**
 * buildTracks(vm, catalogRelease) → an album's tracks, each with its COMBINED
 * gain (all services, each over its own window) and combined lifetime
 * (numbers-17); a member without combinedGain falls back to its Spotify
 * figures (combined:false). null for a single.
 *   [{ id, title, n, combined, week: { abs, from, to } | null, allTime: { n, day } | null }]
 */
export function buildTracks(vm, catalogRelease) {
  if (!vm || !vm.isGroup) return null;
  const members = catalogRelease && Array.isArray(catalogRelease.members) && catalogRelease.members.length
    ? catalogRelease.members : (Array.isArray(vm.members) ? vm.members : []);
  return members.filter((x) => x && x.id != null).map((x, i) => {
    const base = { id: String(x.id), title: x.title || 'Untitled track', n: i + 1 };
    const lbp = Array.isArray(x.lifetimeByPlatform) ? x.lifetimeByPlatform : [];
    const g = x.combinedGain && typeof x.combinedGain === 'object' ? guardRoundedGain(x.combinedGain, lbp) : null;
    if (g || (x.combinedLifetime && typeof x.combinedLifetime === 'object')) {
      // numbers-17: the track's own combined gain and lifetime (all services,
      // each over its own window); null = no reading (a dash, never 0).
      const lt = x.combinedLifetime && typeof x.combinedLifetime === 'object' ? x.combinedLifetime : null;
      const life = lt ? _num(lt.value) : _num(x.totalNum);
      const gain = g ? _num(g.gain) : null;
      return {
        ...base,
        combined: true,
        week: gain != null ? { abs: gain, from: _day(g.fromDate), to: _day(g.toDate), span: g.spanRange || null, line: combinedLine(g), approx: false } : null,
        allTime: life != null ? { n: life, day: lt ? _day(lt.dataThroughTo) : null, approx: lbp.some((p) => p && _num(p.lifetime) != null && isRoundedRow(p)) } : null,
      };
    }
    const per = x.weekly && Array.isArray(x.weekly.perPlatform)
      ? x.weekly.perPlatform.find((p) => p && _base(p.platform) === 'spotify') : null;
    const abs = per ? (_num(per.gain) != null ? _num(per.gain) : _num(per.abs)) : null;
    const cur = per ? (_num(per.lifetime) != null ? _num(per.lifetime) : _num(per.current)) : null;
    const to = per ? (per.toDate || per.to) : null;
    return {
      ...base,
      combined: false,
      week: abs != null ? { abs, from: _day(per.fromDate || per.from), to: _day(to) } : null,
      allTime: cur != null ? { n: cur, day: _day(to) } : null,
    };
  });
}

// ── the release page's two sortable tables (1.9 Plan D Releases, Task 8) ────
// Pure: a new array, the input untouched. A gap (no value) sorts last in both
// directions; ties keep the input order. A rounded or left-out service has no
// gain, so it sorts with the gaps under Gained.
export const SERVICE_SORT_KEYS = Object.freeze(['service', 'gained', 'total', 'span', 'read']);
export const TRACK_SORT_KEYS = Object.freeze(['trackNo', 'gained', 'total']);
export const SERVICES_SORT_DEFAULT = Object.freeze({ key: 'gained', dir: 'desc' });
export const TRACKS_SORT_DEFAULT = Object.freeze({ key: 'trackNo', dir: 'asc' });

const _dirOf = (sort) => (sort && sort.dir === 'asc' ? 'asc' : 'desc');

/** sortServices(rows, sort) -> the combined rows in the table's order. */
export function sortServices(rows, sort = SERVICES_SORT_DEFAULT) {
  const list = Array.isArray(rows) ? rows : [];
  const key = sort && SERVICE_SORT_KEYS.includes(sort.key) ? sort.key : SERVICES_SORT_DEFAULT.key;
  const dir = sort && SERVICE_SORT_KEYS.includes(sort.key) ? _dirOf(sort) : SERVICES_SORT_DEFAULT.dir;
  if (key === 'service') return stableSort(list, (r) => (r && r.name) || null, dir, { localeCompare: true });
  if (key === 'total') return stableSort(list, (r) => (r && r.lifetime != null ? r.lifetime : null), dir);
  if (key === 'span') return stableSort(list, (r) => (r && r.included && r.spanDays != null ? r.spanDays : null), dir);
  if (key === 'read') return stableSort(list, (r) => (r && r.dataThrough) || null, dir);
  return stableSort(list, (r) => (r && r.included && !r.rounded && r.gain != null ? r.gain : null), dir);
}

/** sortTracks(rows, sort) -> an album's tracks in the table's order. */
export function sortTracks(rows, sort = TRACKS_SORT_DEFAULT) {
  const list = Array.isArray(rows) ? rows : [];
  const key = sort && TRACK_SORT_KEYS.includes(sort.key) ? sort.key : TRACKS_SORT_DEFAULT.key;
  const dir = sort && TRACK_SORT_KEYS.includes(sort.key) ? _dirOf(sort) : TRACKS_SORT_DEFAULT.dir;
  if (key === 'gained') return stableSort(list, (r) => (r && r.week && r.week.abs != null ? r.week.abs : null), dir);
  if (key === 'total') return stableSort(list, (r) => (r && r.allTime && r.allTime.n != null ? r.allTime.n : null), dir);
  return stableSort(list, (r) => (r && r.n != null ? r.n : null), dir);
}

/**
 * sameAgeLine(sameAge) → { text, tip } | null — 1.6 B6 #26. The read model
 * (electron/v2/read-models/release-same-age.js) ranks this release's Spotify
 * streams in week K of its life against every other release's week K. Fewer
 * than 3 comparables (or a malformed block) → null: no rank is printed.
 * One platform, one metric, one window, all named; ≈ on an interpolated figure.
 */
export function sameAgeLine(sa) {
  if (!sa || sa.ok !== true) return null;
  const rank = _num(sa.rank);
  const of = _num(sa.of);
  const week = _num(sa.week);
  const comparables = _num(sa.comparables);
  if (rank == null || of == null || week == null || comparables == null || comparables < 3 || rank < 1 || rank > of) return null;
  const ord = typeof sa.ordinal === 'string' && sa.ordinal ? sa.ordinal : String(rank);
  const best = rank === 1 ? 'Best' : `${ord} best`;
  const text = `${best} of ${of} releases at ${week} week${week === 1 ? '' : 's'} old (Spotify streams)`;
  const gain = _num(sa.gain);
  const median = _num(sa.median);
  const fmt = (n) => fmtCount(Math.round(n));
  const approx = sa.approx ? '≈' : '';
  const tip = `Spotify streams gained in week ${week} after release (days ${_num(sa.fromDay)}–${_num(sa.toDay)}), `
    + `compared with every other release's own week ${week}.`
    + (gain != null ? ` This release: ${approx}${fmt(gain)}.` : '')
    + (median != null ? ` Middle of the ${of}: ≈${fmt(median)}.` : '')
    + ' A value between two readings up to 21 days apart is read off the straight line between them. Other services are not counted. Says how it compares, not why.';
  return { text, tip };
}

/**
 * releaseChartSpan(vm, today) → { releaseDay, today, first } (Task 9): the
 * days the release gain chart can show — the release day, the page's today,
 * and the first Spotify reading (null when there is none). Pure.
 */
export function releaseChartSpan(vm, today = null) {
  let first = null;
  for (const [key, pts] of laneReadings(vm)) {
    if (_base(key) === 'spotify' && pts.length) { first = pts[0].date; break; }
  }
  return { releaseDay: _day(vm && vm.releaseDate), today: _day(today), first };
}

/**
 * buildReleasePageModel(vm, { report, today, catalogRelease }) → everything the page prints.
 */
export function buildReleasePageModel(vm, { report = null, today = null, catalogRelease = null, syncPlatforms = [] } = {}) {
  if (!vm || !vm.id) return null;
  const releaseDay = _day(vm.releaseDate);
  const todayDay = _day(today);
  const upcoming = !!(releaseDay && todayDay && releaseDay > todayDay);
  const lanes = buildLanes(vm);
  for (const lane of lanes) {
    // The sync entry is the 28-day-streams capture ('apple'); the imported
    // monthly-listeners lane ('applemusic') was not captured by that sync.
    const key = _base(lane.key);
    const capture = syncPlatforms.find((p) => _base(p.platformKey) === key);
    lane.capturedDay = capture ? _day(capture.lastSyncedAt) : null;
  }
  const combined = buildCombined(vm);
  if (combined) {
    // The day each service was last captured (sync) sits beside the day its
    // data runs through: a capture on Oct 5 can still carry data through Oct 3.
    for (const r of combined.rows) {
      const lane = lanes.find((l) => _base(l.key) === _base(r.key))
        || (appleSourceKey(r.key) ? null : lanes.find((l) => { try { return sameStreamingPlatform(l.key, r.key) || _base(l.key) === _base(r.key); } catch (_) { return false; } }));
      r.capturedDay = lane ? lane.capturedDay || null : null;
    }
  }
  const spotify = lanes.find((l) => _base(l.key) === 'spotify') || null;
  const row = report && Array.isArray(report.rows) ? report.rows.find((r) => String(r.id) === String(vm.id)) : null;
  const own = row && row.week ? {
    n: row.week.n, day: row.week.day, partial: row.week.partial || null,
    prior: row.prior ? { n: row.prior.n, day: row.prior.day, days: row.prior.days } : null,
  } : null;
  const dataDay = spotify && spotify.change ? spotify.change.to : (spotify ? spotify.lastDay : null);
  const weekN = releaseWeekN(releaseDay, dataDay);
  const readings = laneReadings(vm);
  const spotifyPts = spotify ? (readings.get(spotify.key) || []) : [];
  return {
    id: String(vm.id),
    title: vm.title || 'Untitled release',
    releaseType: vm.releaseType || null,
    releaseDay,
    upcoming,
    daysToRelease: upcoming ? daysApart(todayDay, releaseDay) : null,
    weekN: weekN != null && weekN <= RELEASE_PAGE_RULES.WEEK_N_MAX ? weekN : null,
    isGroup: !!vm.isGroup,
    combined,
    memberCount: _num(vm.memberCount),
    tracks: buildTracks(vm, catalogRelease),
    lead: spotify,
    own,
    lanes,
    others: lanes.filter((l) => l !== spotify),
    placements: buildPlacements(vm.placements),
    sameAge: sameAgeLine(vm.sameAge),
    momentum: {
      key: spotify ? spotify.key : null,
      points: spotifyPts.filter((p) => {
        const age = daysApart(p.date, spotifyPts.length ? spotifyPts[spotifyPts.length - 1].date : p.date);
        return age != null && age <= RELEASE_PAGE_RULES.MOMENTUM_WEEKS * 7;
      }),
      intervals: momentumIntervals(spotifyPts),
      // Task 9: every Spotify reading, for a chart window over the whole life.
      allPoints: spotifyPts,
    },
    today: todayDay,
  };
}
