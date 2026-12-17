'use strict';

// ---------------------------------------------------------------------------
// optimize-16 w2b2 u211 (2026-09-25) — the menu bar's FIGURES, pure.
//
// DESIGN-1.6 §1.7 / §5.9 "Menu bar" / G-MB; AUDIT-PLAN "Menu bar and Mac
// notifications". Every value the menu bar prints comes out of one of the
// shared presentation definitions, never a copy of its own:
//
//   * STREAMS — presentation/weekly-streams.js (unit 0.1), run PER SERVICE over
//     that service's lanes only, ending on that service's own newest reading
//     ("Spotify · 7 days to Sep 20"), so a service is never measured in
//     another service's window. numbers-17 (owner ruling 2026-10-12): the
//     per-service rows are the BREAKDOWN; combinedWeek() adds each service's
//     own-window gain into the one headline ("+3,210 streams across 5
//     services, over 7–9 days") and the cumulative lifetime beside it.
//   * AUDIENCE — the dashboard card's `change7d` (presentation/
//     audience-change.js, unit 0.3): same-source, dated both ends, rounded
//     ends marked. Each row names the persona that owns the account (decision
//     22: "Elias Thorne III · Instagram") and the platform's real measure
//     (monthly listeners are never "followers"; a rolling gauge reads
//     "vs {date}", never "gained", K17).
//   * CAPTURES — presentation/collection/capture-queue.js (unit 0.13),
//     read-only, summarised to one line.
//
// No Electron, no DB, no wall clock: arguments in, plain objects out.
// ---------------------------------------------------------------------------

const WS = require('../v2/read-models/presentation/weekly-streams');
const { streamServiceLabel } = require('../v2/report/provenance');
const U = require('../v2/read-models/presentation/usual');
const {
  foldStreamingPlatform, streamingPlatformLabel, combinedLine, lifetimeLine, isRoundedService,
} = require('../v2/read-models/presentation/platform-registry');
const { AUDIENCE_ROUNDING } = require('../v2/read-models/weekly-brief-read-model');

const isNum = (n) => typeof n === 'number' && Number.isFinite(n);
const str = (v) => (typeof v === 'string' && v.length ? v : null);
const DAY_MS = 86400000;

// Rule W (DESIGN-1.6 §4.3): a weekly base is 6–8 days back; past 8 days a
// window is "over N days" with a per-week figure (format.js). A "vs" is
// printed only between two such weeks OF THE SAME LENGTH ("two faces of one
// metric on one screen must use the same basis"): an 8-day window against a
// 6-day one overstates the week-on-week jump (Elias Thorne's Spotify on the
// clone: +4,963 over 8 days vs +2,712 over 6 is +83% raw but +37% per day),
// and a 10-day window is never set against a 4-day one.
// 2026-09-25 optimize-16 w2b2 u211 fix round: equal spans required.
// 2026-09-27 W2 integration: two 6–8-day weeks of DIFFERENT lengths are still
// compared, but only as per-week rates (prev.basis 'perWeek'); equal spans
// compare totals (prev.basis 'total').
const aboutAWeek = (d) => Number.isInteger(d) && d >= 6 && d <= 8;
const sameWeek = (a, b) => aboutAWeek(a) && a === b;

function dayGap(a, b) {
  const x = Date.parse(`${a}T00:00:00Z`);
  const y = Date.parse(`${b}T00:00:00Z`);
  return Number.isFinite(x) && Number.isFinite(y) ? Math.round((y - x) / DAY_MS) : null;
}

// ── streams, per service ────────────────────────────────────────────────────

/**
 * serviceWeeks(lanes, { windowDays = 7 }?) → [{ platform, label, abs, fromDate,
 *   toDate, days, spanDays, perWeek, current, lifetime, dataThrough, endDay,
 *   prev, spotifyOwn7d }]   (+ a non-enumerable `.combined` on the array)
 *
 * One entry per service with a like-for-like gain in ITS OWN window: the
 * weekly-streams definition over that service's lanes (apple ≡ applemusic via
 * the registry; youtube ≠ youtubemusic), ending on its newest reading.
 * `abs` is the service's GAIN (kept under the old name for format.js);
 * `current`/`lifetime` is its CUMULATIVE lifetime reading and `dataThrough`
 * the day that reading is from; `days`/`spanDays` is the real span and
 * `perWeek` the per-7-day rate. `spotifyOwn7d` is Spotify's own 7-day figure,
 * a CROSS-CHECK only (never `abs`, never ranked on). `prev` is the window
 * before it (weeklyGainHistory bucket 1, platform grid) only when both are
 * clean single weeks — measured, not partial, both spanning 6–8 days (Rule W)
 * — else null. `prev.basis` is 'total' when the two spans are equal and
 * 'perWeek' when they differ. Services with no measured gain are left out
 * (absent is not zero); a measured 0 stays. A service that rounds its counts
 * (YouTube Music) has no weekly change (D14, 'rounded-counts'), so it has no
 * entry; its lifetime stays in `combined`. Order: largest lifetime first.
 *
 * The array's non-enumerable `combined` is `combinedWeek(lanes)`: the owner's
 * 2026-10-12 headline (all services' gains added, breakdown beside it).
 */
function serviceWeeks(lanes, opts) {
  const windowDays = opts && Number.isInteger(opts.windowDays) && opts.windowDays > 0 ? opts.windowDays : 7;
  const byService = new Map();
  for (const lane of (Array.isArray(lanes) ? lanes : [])) {
    if (!lane || !str(lane.platform)) continue;
    const key = foldStreamingPlatform(lane.platform);
    if (!byService.has(key)) byService.set(key, []);
    byService.get(key).push(lane);
  }
  const out = [];
  for (const [platform, ls] of byService) {
    if (isRoundedService(platform)) continue;
    const endDay = WS.newestDay(ls);
    if (!endDay) continue;
    const w = WS.weeklyStreamsChange(ls, { windowDays, endDay });
    const p = (w.perPlatform || []).find((x) => x && foldStreamingPlatform(x.platform) === platform) || (w.perPlatform || [])[0];
    if (!p || !isNum(p.gain) || !p.fromDate || !p.toDate) continue;
    const days = isNum(p.spanDays) ? p.spanDays : dayGap(p.fromDate, p.toDate);
    let prev = null;
    const hist = WS.weeklyGainHistory(ls, { windowDays, endDay, grid: 'platform' });
    const b1 = hist && typeof hist.get === 'function' ? hist.get(1) : null;
    const bp = b1 && Array.isArray(b1.perPlatform) ? b1.perPlatform[0] : null;
    const pDays = bp && isNum(bp.spanDays) ? bp.spanDays : (b1 && b1.fromDate && b1.toDate ? dayGap(b1.fromDate, b1.toDate) : null);
    const b1gain = b1 && b1.combined && isNum(b1.combined.gain) ? b1.combined.gain : (bp && isNum(bp.gain) ? bp.gain : null);
    if (b1 && isNum(b1gain) && !b1.partial && aboutAWeek(days) && aboutAWeek(pDays)
      && b1.perPlatform.every((x) => x.weeks === 1)) {
      // Equal spans: the two totals. Unequal 6–8-day spans: both as a rate
      // per week, labelled "/week" — never two raw totals over different spans.
      prev = { abs: b1gain, fromDate: b1.fromDate, toDate: b1.toDate, days: pDays, basis: sameWeek(days, pDays) ? 'total' : 'perWeek' };
    }
    out.push({
      platform,
      label: streamServiceLabel(platform),
      abs: p.gain,
      fromDate: p.fromDate,
      toDate: p.toDate,
      days,
      spanDays: days,
      perWeek: isNum(p.perWeek) ? p.perWeek : null,
      current: isNum(p.lifetime) ? p.lifetime : null,
      lifetime: isNum(p.lifetime) ? p.lifetime : null,
      dataThrough: p.dataThrough || endDay,
      endDay,
      prev,
      spotifyOwn7d: p.spotifyOwn7d || null,
      tracks: p.tracks || null,
    });
  }
  out.sort((a, b) => (b.current || 0) - (a.current || 0) || (a.platform < b.platform ? -1 : 1));
  Object.defineProperty(out, 'combined', { value: combinedWeek(lanes, opts), enumerable: false });
  return out;
}

/**
 * combinedWeek(lanes, { windowDays = 7 }?) → {
 *   gain, gainText, gainLine, lifetime, lifetimeLine, coverage, spanRange,
 *   everySpanIsWindow, tracks, services: [breakdown row], excluded: [..],
 *   spotifyOwn7d } | null
 *
 * Owner ruling 2026-10-12: ONE combined "this is how many streams we got"
 * (each service's gain over its own window, added) with the per-service
 * breakdown beside it, plus the combined lifetime. `gainLine` is the shared
 * registry wording ("+3,210 streams across 4 of 5 services, over 7–9 days");
 * it never says "this week" and names missing services via `excluded`.
 * Spotify's own 7-day figure is carried as `spotifyOwn7d` only, never summed.
 * null when there is no lifetime reading at all.
 */
function combinedWeek(lanes, opts) {
  const windowDays = opts && Number.isInteger(opts.windowDays) && opts.windowDays > 0 ? opts.windowDays : 7;
  const ls = (Array.isArray(lanes) ? lanes : []).filter((l) => l && str(l.platform));
  if (!ls.length) return null;
  // Each platform is its own window end inside weeklyStreamsChange (no endDay).
  const w = WS.weeklyStreamsChange(ls, { windowDays });
  const c = w && w.combined;
  if (!c || (c.gain == null && !c.lifetime)) return null;
  const sp = (w.perPlatform || []).find((x) => x && x.spotifyOwn7d);
  return {
    gain: isNum(c.gain) ? c.gain : null,
    gainText: isNum(c.gain) ? (c.gain < 0 ? '\u2212' : '+') + Math.abs(c.gain).toLocaleString('en-US') : null,
    gainLine: combinedLine(c),
    lifetime: c.lifetime && isNum(c.lifetime.value) ? c.lifetime.value : null,
    lifetimeLine: lifetimeLine(c.lifetime),
    coverage: c.coverage,
    spanRange: c.spanRange,
    everySpanIsWindow: !!c.everySpanIsWindow,
    tracks: c.tracks,
    services: c.breakdown || [],
    excluded: c.excludedPlatforms || [],
    spotifyOwn7d: sp ? sp.spotifyOwn7d : null,
  };
}

// ── audience, per account ───────────────────────────────────────────────────

const ROLLING = new Set(['monthly_listeners', 'listeners']);
const MEASURE_NOUN = Object.freeze({
  followers: 'followers',
  subscribers: 'subscribers',
  monthly_listeners: 'monthly listeners',
  listeners: 'listeners',
});

// DISPLAY-STEP RULE (2026-09-27 optimize-16 W2 integration, u211): a change
// is "≈" when either end is a reading that sits exactly on the platform's
// display grid and records no precision. The dashboard card's change7d.rounded
// (presentation/audience-change.js markChangeExactness) only knows the K/M
// steps from 10,000 up and needs exact-tagged readings in the same series as
// evidence, so YouTube's three-significant-figure subscriber counts ("6.26K")
// were printed exact: Elias Thorne's YouTube 6,260 (Sep 14) → 6,720 (Sep 21)
// read "+460" here and "≈ +460" on Today. The platform's display rounding is
// Today's own table (weekly-brief AUDIENCE_ROUNDING: YouTube 'sig3', YouTube
// Music 'k_display'); its step is usual.stepFor, the largest display step for
// that size; the evidence is the value itself being a multiple of that step
// (an API-exact 6,263 is not) with no 'exact'/'graph' tag.
function displayRounded(base, reading) {
  const rounding = AUDIENCE_ROUNDING[base];
  if (!rounding || !reading || !isNum(reading.value)) return false;
  const src = typeof reading.source === 'string' ? reading.source.trim().toLowerCase() : '';
  if (src === 'exact' || src === 'graph') return false;
  const step = U.stepFor(reading.value, rounding);
  return step > 0 && reading.value % step === 0;
}

function cardMeasure(c) {
  const m = (c && c.change7d && str(c.change7d.measure)) || (c && str(c.measure));
  return m && MEASURE_NOUN[m] ? m : null;
}

/**
 * audienceRows(cards, { personaByKey, artistName }) → [{ accountKey,
 *   platform, who, measure, noun, rolling, delta, from, to, approx, size }]
 *
 * One row per ACCOUNT (never summed across accounts or platforms) with a
 * measured same-source change. `who` is the persona that owns the account
 * (personaByKey: platform_key → persona name), else the artist. A card whose
 * measure is unnamed, or whose change is absent (e.g. "source-changed"), is
 * left out — a number that cannot say what it counts is not printed. Order:
 * largest absolute move first.
 */
function audienceRows(cards, ctx) {
  const personaByKey = (ctx && ctx.personaByKey) || {};
  const artistName = ctx && str(ctx.artistName);
  const rows = [];
  for (const c of (Array.isArray(cards) ? cards : [])) {
    if (!c || !isNum(c.delta7dAbs)) continue;
    const measure = cardMeasure(c);
    const ch = c.change7d || null;
    const from = ch && ch.from && str(ch.from.date) ? ch.from : null;
    const to = ch && ch.to && str(ch.to.date) ? ch.to : null;
    if (!measure || !from || !to) continue;
    const key = str(c.platform) || str(c.basePlatform);
    const base = str(c.basePlatform) || key;
    if (!key || !base) continue;
    rows.push({
      accountKey: key,
      platform: base,
      who: str(personaByKey[key]) || artistName,
      measure,
      noun: MEASURE_NOUN[measure],
      rolling: ROLLING.has(measure),
      delta: c.delta7dAbs,
      from: { date: from.date, value: isNum(from.value) ? from.value : null },
      to: { date: to.date, value: isNum(to.value) ? to.value : null },
      approx: !!ch.rounded || displayRounded(base, ch.from) || displayRounded(base, ch.to),
      size: Math.abs(c.delta7dAbs),
    });
  }
  rows.sort((a, b) => b.size - a.size || (a.accountKey < b.accountKey ? -1 : 1));
  return rows;
}

// ── captures (G-MB) ─────────────────────────────────────────────────────────

/**
 * captureName(item) → what to capture, in a few words, from the queue item's
 * own `where` (its last step): "Apple Music for Artists › Trends" → "Apple
 * Music Trends"; "… › Your Music › a song" → "Apple Music song pages";
 * "Pandora AMP › Catalog › a track" → "Pandora track pages"; "SubmitHub › My
 * Songs" → "SubmitHub My Songs". Falls back to the service name.
 * 2026-09-27 optimize-16 W2 integration (u211): the line used to name only
 * services, so "5 to do" sat beside 4 names (Apple Music's two captures
 * collapsed into one).
 */
function captureName(it) {
  const service = str(it && it.service);
  const where = str(it && it.where);
  const steps = where ? where.split('›').map((x) => x.trim()).filter(Boolean) : [];
  const last = steps.length > 1 ? steps[steps.length - 1] : null;
  if (!service) return last;
  if (!last) return service;
  const page = /^an? (song|track|release|video|post)$/i.exec(last);
  if (page) return `${service} ${page[1].toLowerCase()} pages`;
  return `${service} ${last}`;
}

/**
 * captureSummary(queue) → { count, names[], services[], closing: string|null,
 *   emptyLine: string|null } | null
 *
 * The capture queue (unit 0.13) as one read-only line: how many gestures are
 * queued and WHAT each one captures (one name per item, the queue's own rank
 * order, so the count and the names always agree; a name shared by two items
 * reads "Name (2)"). `services` is kept for callers that group by service.
 * The status line is carried only when a data window closes this week. null
 * when the queue is unreadable (never "nothing to do").
 */
function captureSummary(queue) {
  if (!queue || !Array.isArray(queue.items) || !queue.now) return null;
  const services = [];
  const counts = new Map();
  for (const it of queue.items) {
    const s = it && str(it.service);
    if (s && !services.includes(s)) services.push(s);
    const n = captureName(it) || 'one capture';
    counts.set(n, (counts.get(n) || 0) + 1);
  }
  const names = Array.from(counts.entries()).map(([n, k]) => (k > 1 ? `${n} (${k})` : n));
  return {
    count: queue.items.length,
    names,
    services,
    closing: queue.status && queue.status.closingThisWeek && str(queue.status.line) ? queue.status.line : null,
    emptyLine: queue.items.length === 0 ? (str(queue.emptyLine) || 'Nothing to capture this week.') : null,
  };
}

// ── the click-through target of a finding (mirror of the bell's) ────────────

/**
 * findingRoute(f) → 'connections' | 'music' | 'explore'. The SAME route the
 * in-app bell row opens (renderer/social/adapters/findings-adapter.js
 * `_actionOf`; pinned equal by tests/opt-w2-u211-outbound-parity.test.js):
 * a route, never a remedy.
 */
function findingRoute(f) {
  if (f && f.detectorId === 'relative-staleness') return 'connections';
  if (f && typeof f.metric === 'string' && f.metric.indexOf('streams:') === 0) return 'music';
  return 'explore';
}

module.exports = { serviceWeeks, combinedWeek, audienceRows, captureSummary, captureName, findingRoute, dayGap, sameWeek, displayRounded };
