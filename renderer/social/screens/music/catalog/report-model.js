// screens/music/catalog/report-model.js — the Catalog report's numbers
// (DESIGN-1.6 §5.4 "Catalog report", "Rail"; §4.3 Rule W; §4.4 usual).
// optimize-16 w2a1, unit u24-catalog, 2026-09-25.
//
// PURE. No DOM, no IPC, no wall clock (the caller passes `today`). Input is the
// per-song Spotify readings (read model `loadSpotifyReadings`: one row per
// release per capture with the lifetime counter and Spotify's OWN 7-day
// figure) plus the catalog VM's releases (for titles, albums and dates).
// Output is data only: numbers, days and the reason behind every absence. The
// view formats; nothing here writes a sentence a reader sees except the
// `reason` keys, which the view maps to words.
//
// WHAT EACH FIGURE IS
//   week      Spotify's own "last 7 days" figure at the catalog's newest
//             Spotify capture day (`endDay`). An album sums the tracks that
//             report that day; fewer than all → `partial {n, of}` (◐), never
//             silently complete.
//   prior     the same figure at Rule W's base day: the newest Spotify capture
//             day at least 6 days before `endDay` (§4.3), summed over the SAME
//             tracks. Any of those tracks missing on the base day → no prior.
//   allTime   Spotify's lifetime counter at the newest day on which every
//             track of the release has one (Spotify only — never a cross-
//             service sum, §1.5 "Release page leader").
//   intervals the per-week rate between consecutive Spotify captures (our
//             calculation: change ÷ days × 7). < 4 days = short, > 10 days =
//             gap; both are shown (hatched) and never tinted.
//   usual     §4.4 through adapters/_shared/usual.js (the one definition the
//             release page also uses), kind 'cumulative'. The row's "A usual
//             week" column is the usual AS OF the newest capture. Each heat
//             cell is judged against the usual AS OF THAT INTERVAL'S END
//             (usualFor over the series up to that capture), so the hop being
//             judged is never inside its own usual (§4.4 "The hop being judged
//             is excluded") and a past step is never re-judged against a
//             usual that already contains it. A cell is tinted only when
//             judge() calls its interval unusual against that usual.
//             (Fix round 2026-09-25: one row-wide usual used to judge every
//             column, so Amber Signal's Aug 17 → Aug 23 step (784 a week
//             against a usual of about 42 then) went untinted and unreported.)
//
// Absent is never zero: a missing reading is null with a reason.
//
// numbers-17 U3 (owner ruling 2026-10-12): THE HEADLINE IS NO LONGER SPOTIFY'S
// 7-DAY FIGURE. Every row carries `streams` (streamsFacts below), built from the
// release's own combinedGain / combinedLifetime / lifetimeByPlatform (read model
// U2): the combined streams GAINED (each service over its own window) with the
// per-service breakdown beside it, and the combined LIFETIME total. Rows rank by
// the combined gain. Spotify's own 7-day figure (`week`, `prior`) stays on the
// row as a labelled CROSS-CHECK only, and `allTime` is Spotify's counter for the
// heat table; neither ranks anything. Heat intervals/usual remain a Spotify-only
// view of Spotify's lifetime counter, named as such.

import { dayKey, daysApart, fmtCount, fmtSigned, fmtDay } from '../../../lib/passport-format.js';
import {
  foldStreamingPlatform, streamingPlatformLabel, streamingPlatformOrder, combinedLine,
  isRoundedRow, isScrapeDayPlatform, APPROX, trackLag, lifetimeLineRead,
} from '../../../adapters/_shared/platform-registry.js';
import { usualFor, judge } from '../../../adapters/_shared/usual.js';

export const CATALOG_RULES = Object.freeze({
  BASE_MIN_DAYS: 6,     // Rule W (§4.3)
  SHORT_DAYS: 4,        // < 4 days: short interval (§4.4, §4.9)
  GAP_DAYS: 10,         // > 10 days: gap (§4.3, §4.9)
  HEAT_INTERVALS: 8,    // "Last 8 captures"
  HEAT_INTERVALS_WIDE: 12, // ≥ 2200 container (§5.4, §6)
  STRONG_RATIO: 2.5,    // the second tint step: "about N× a usual week" (§4.4 ladder)
  MOVED_MAX: 5,         // Needs attention: at most this many "moved more than usual" items
  AGREE_RATIO: 0.10,    // "Spotify's own 7-day figure agrees": within 10% of our per-week figure
  AGREE_DAYS: [6, 8],   // … and only over an interval that is itself about a week
  STALE_AFTER_DAYS: 7,  // a service's data older than this is raised in Needs attention
  FLOOR_PLAYS_WEEK: 100,   // §4.4 plays floor … (w2a1i: applied to the distance from usual)
  FLOOR_USUAL_SHARE: 0.10, // … max(100/week, 10% of usual weekly plays)
});

function _num(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

/** The calendar day of a stored release date ('2026-11-13T00:00:00Z' is Nov 13, not a UTC instant). */
export function releaseDay(v) {
  const s = typeof v === 'string' ? v.trim() : '';
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

// ── streams facts: the combined gain, the combined lifetime, the breakdown ───
// numbers-17 U3. One normalised shape for a release / album / the catalog,
// read from the read model's combinedGain, combinedLifetime and
// lifetimeByPlatform (U2). Nothing here sums across services except by
// reading the combined fields the read model already built; the catalog
// totals below add per-release figures service by service.

const NO_GAIN_ORDER = Object.freeze(['unconfirmed-drop', 'basis-changed', 'prior-too-old', 'rounded-counts', 'first-reading', 'too-recent', 'not-read-recently']);
const NO_GAIN_SHORT = Object.freeze({
  'first-reading': 'no earlier reading',
  'too-recent': 'earlier reading too recent',
  'prior-too-old': 'earlier reading too old',
  'rounded-counts': 'rounded counts',
  'basis-changed': 'counted a new way',
  'unconfirmed-drop': 'drop not confirmed',
  'not-read-recently': 'not read recently',
  'no-reading': 'no reading',
});
const NO_GAIN_LONG = Object.freeze({
  'first-reading': 'only one reading so far, so there is nothing to compare yet',
  'too-recent': 'the earlier reading is too recent to compare',
  'prior-too-old': 'the earlier reading is too old to compare',
  'rounded-counts': 'the service rounds its counts, so a weekly change is not measurable',
  'basis-changed': 'the service changed how it counts, so older readings are not comparable',
  'unconfirmed-drop': 'the latest count is lower and not confirmed yet',
  'not-read-recently': 'the service has not been read in the last week',
  'no-reading': 'no streaming reading on file yet',
});

/** Why a figure is absent, in words ('first-reading' → "no earlier reading"). */
export function noGainShort(reason) { return NO_GAIN_SHORT[reason] || 'no earlier reading'; }
export function noGainLong(reason) { return NO_GAIN_LONG[reason] || NO_GAIN_LONG['first-reading']; }

/** Short service name for tight places ("Apple Music" → "Apple"). */
export function shortPlatformLabel(label) {
  const l = String(label || '');
  if (l === 'YouTube Music') return 'YT Music';
  return l.replace(/ Music$/, '');
}

/**
 * guardRoundedGain(cg, lbp) → the combined gain with every rounded service
 * taken back out (rule D14). The read model already leaves YouTube Music out
 * of the weekly gain, but a reader Mac can be fed by an older writer whose row
 * arrives `included: true` with a `gain`: the floor law holds on the screen
 * itself. Returns `cg` untouched when no rounded row arrived counted.
 */
export function guardRoundedGain(cg, lbp) {
  if (!cg || typeof cg !== 'object') return cg;
  const rows = (Array.isArray(lbp) ? lbp : []).filter(Boolean);
  const leaked = rows.filter((p) => isRoundedRow(p) && p.included === true && _num(p.gain) != null);
  if (!leaked.length) return cg;
  const kept = rows.filter((p) => !isRoundedRow(p) && p.included === true && _num(p.gain) != null);
  const out = { ...cg };
  out.gain = kept.length ? kept.reduce((s, p) => s + _num(p.gain), 0) : null;
  const spans = kept.map((p) => [_num(p.spanMinDays != null ? p.spanMinDays : p.spanDays), _num(p.spanMaxDays != null ? p.spanMaxDays : p.spanDays)])
    .filter(([a, b]) => a != null && b != null);
  out.spanRange = spans.length ? { min: Math.min(...spans.map((s) => s[0])), max: Math.max(...spans.map((s) => s[1])) } : null;
  out.everySpanIsWindow = spans.length > 0 && spans.every(([a, b]) => a === 7 && b === 7);
  const rates = kept.map((p) => _num(p.perWeek));
  out.perWeek = out.gain != null && rates.every((r) => r != null) ? rates.reduce((s, r) => s + r, 0) : null;
  const froms = kept.map((p) => p.fromDate).filter(Boolean).map(String).sort();
  const tos = kept.map((p) => p.toDate).filter(Boolean).map(String).sort();
  out.fromDate = froms[0] || null;
  out.toDate = tos.length ? tos[tos.length - 1] : null;
  if (cg.coverage && Number.isInteger(cg.coverage.of)) out.coverage = { ...cg.coverage, n: kept.length };
  const leakedKeys = new Set(leaked.map((p) => foldStreamingPlatform(p.platform)));
  const isLeaked = (x) => leakedKeys.has(foldStreamingPlatform(x && typeof x === 'object' ? x.platform : x));
  if (Array.isArray(cg.includedPlatforms)) out.includedPlatforms = cg.includedPlatforms.filter((x) => !isLeaked(x));
  if (Array.isArray(cg.breakdown)) out.breakdown = cg.breakdown.filter((x) => !isLeaked(x));
  const ex = Array.isArray(cg.excludedPlatforms) ? cg.excludedPlatforms.filter((x) => !isLeaked(x)) : [];
  out.excludedPlatforms = ex.concat(leaked.map((p) => ({ platform: p.platform, label: p.label || streamingPlatformLabel(p.platform), reason: 'rounded-counts' })));
  // The tracks phrase counts only the kept services (R1 review M1): a rounded
  // service counts in nothing weekly. The union of tracks the kept services
  // measured is not recoverable from per-service counts, so `measured` is a gap.
  if (cg.tracks && typeof cg.tracks === 'object') {
    const ms = kept.map((p) => _num(p.tracks && p.tracks.measured)).filter((n) => n != null);
    out.tracks = ms.length
      ? { ...cg.tracks, measured: null, complete: false, perService: { min: Math.min(...ms), max: Math.max(...ms) } }
      : null;
  }
  // A share of the old sum says nothing about the guarded one.
  out.pct = null;
  return out;
}

function _platformFacts(p) {
  const key = foldStreamingPlatform(p && p.platform);
  // A rounded service never has a weekly change, whatever the row says (D14).
  const rounded = isRoundedRow(p);
  const gain = rounded ? null : _num(p && p.gain);
  const included = !rounded && !!(p && p.included) && gain != null;
  const tr = p && p.tracks && typeof p.tracks === 'object' ? p.tracks : null;
  return {
    platform: key,
    label: (p && p.label) || streamingPlatformLabel(key),
    lifetime: _num(p && p.lifetime),
    dataThrough: p && p.dataThrough ? String(p.dataThrough).slice(0, 10) : null,
    // The oldest track's newest reading on this service (< dataThrough when
    // some tracks lag): "through X (some tracks through Y)".
    lifetimeFrom: p && p.lifetimeFrom ? String(p.lifetimeFrom).slice(0, 10) : null,
    // YouTube Music counts are rounded by the source: figures print with ≈.
    rounded,
    // Scrape-day service: its date is the day the scrape ran ("read Oct 8").
    scrapeDay: isScrapeDayPlatform(p),
    gain: included ? gain : null,
    included,
    spanMin: included ? _num(p.spanMinDays != null ? p.spanMinDays : p.spanDays) : null,
    spanMax: included ? _num(p.spanMaxDays != null ? p.spanMaxDays : p.spanDays) : null,
    perWeek: included ? _num(p.perWeek) : null,
    fromDate: included && p.fromDate ? String(p.fromDate).slice(0, 10) : null,
    toDate: included && p.toDate ? String(p.toDate).slice(0, 10) : null,
    reason: included ? null : (rounded ? 'rounded-counts' : ((p && (p.excludedReason || p.noGainReason)) || 'first-reading')),
    tracks: tr ? { read: _num(tr.read), measured: _num(tr.measured), total: _num(tr.total) } : null,
    spotifyOwn7d: p && p.spotifyOwn7d && _num(p.spotifyOwn7d.value) != null
      ? { value: _num(p.spotifyOwn7d.value), day: p.spotifyOwn7d.day || null, fromDay: p.spotifyOwn7d.fromDay || null }
      : null,
  };
}

function _pickReason(list) {
  for (const r of NO_GAIN_ORDER) if (list.includes(r)) return r;
  return list.length ? list[0] : 'no-reading';
}

/**
 * streamsFacts(rel) → facts | null
 *
 * `rel` is a catalog VM release (or album, or album member) carrying the read
 * model's combinedGain, combinedLifetime, lifetimeByPlatform and
 * tracksCoverage. null when none of them is present (an older VM): the caller
 * says "not loaded", never zero.
 *
 * facts = {
 *   scope: 'all',
 *   gain, gainReason,           // combined streams gained (null + a reason, never 0)
 *   span: {min,max}|null, everySpanIsWindow, perWeek, fromDate, toDate,
 *   services: {n,of}|null,      // services the gain covers
 *   excluded: [{platform,label,reason}],
 *   gainTracks: {min,max,of}|null,   // only when some track lacks a gain
 *   lifetime,                   // combined all-services cumulative total | null
 *   lifeServices: {n,of}|null, lifeThrough: {from,to}|null,
 *   lifeTracks: {n,of}|null,    // only when some track lacks a reading
 *   platforms: [platformFacts], // the breakdown, gaining services first
 *   spotifyOwn7d: {value,day,fromDay}|null,   // CROSS-CHECK only
 *   gainLine, lifeLine,         // the shared one-line wordings (platform-registry)
 * }
 */
export function streamsFacts(rel) {
  if (!rel || typeof rel !== 'object') return null;
  const lbp = Array.isArray(rel.lifetimeByPlatform) ? rel.lifetimeByPlatform : null;
  const cg = rel.combinedGain && typeof rel.combinedGain === 'object' ? guardRoundedGain(rel.combinedGain, lbp) : null;
  const cl = rel.combinedLifetime && typeof rel.combinedLifetime === 'object' ? rel.combinedLifetime : null;
  if (!cg && !cl && !lbp) return null;
  // The real adapter always sends lifetimeByPlatform (an empty array when the
  // release has no streaming reading at all): that is "nothing read", not facts.
  if (!(lbp && lbp.length) && (!cg || _num(cg.gain) == null) && (!cl || _num(cl.value) == null)) return null;
  const platforms = (lbp || []).filter(Boolean).map(_platformFacts).sort((a, b) => {
    if (a.included !== b.included) return a.included ? -1 : 1;
    if (a.included) return (b.gain - a.gain) || (streamingPlatformOrder(a.platform) - streamingPlatformOrder(b.platform));
    return ((b.lifetime || 0) - (a.lifetime || 0)) || (streamingPlatformOrder(a.platform) - streamingPlatformOrder(b.platform));
  });
  const gain = cg ? _num(cg.gain) : null;
  const excluded = cg && Array.isArray(cg.excludedPlatforms)
    ? cg.excludedPlatforms.map((x) => ({ platform: foldStreamingPlatform(x.platform), label: x.label || streamingPlatformLabel(x.platform), reason: x.reason || 'first-reading' }))
    : platforms.filter((p) => !p.included).map((p) => ({ platform: p.platform, label: p.label, reason: p.reason }));
  const sr = cg && cg.spanRange && _num(cg.spanRange.min) != null ? { min: _num(cg.spanRange.min), max: _num(cg.spanRange.max) } : null;
  const gt = cg && cg.tracks && typeof cg.tracks === 'object' ? cg.tracks : null;
  let gainTracks = null;
  if (gain != null && gt && !gt.complete && Number.isInteger(gt.total) && gt.total > 0) {
    const ps = gt.perService && Number.isInteger(gt.perService.min) ? gt.perService : null;
    const min = ps ? ps.min : _num(gt.measured);
    const max = ps ? ps.max : min;
    if (min != null && min < gt.total) gainTracks = { min, max, of: gt.total };
  }
  const lifetime = cl ? _num(cl.value) : null;
  const lt = cl && cl.tracks && typeof cl.tracks === 'object' ? cl.tracks : null;
  const cov = rel.tracksCoverage && typeof rel.tracksCoverage === 'object' ? rel.tracksCoverage : null;
  let lifeTracks = null;
  if (lt && Number.isInteger(lt.total) && lt.total > 0 && lt.withReading < lt.total) lifeTracks = { n: lt.withReading, of: lt.total };
  else if (!lt && cov && Number.isInteger(cov.of) && cov.of > 1 && cov.n < cov.of) lifeTracks = { n: cov.n, of: cov.of };
  const sp = platforms.find((p) => p.platform === 'spotify' && p.spotifyOwn7d);
  return {
    scope: 'all',
    // A sum that includes a rounded service is itself approximate.
    gainApprox: gain != null && platforms.some((p) => p.included && p.rounded),
    lifeApprox: lifetime != null && platforms.some((p) => p.lifetime != null && p.rounded),
    lifeSomeFrom: null, // the shared lifetime line names lagging services and tracks
    lifeScrape: false,
    gain,
    gainReason: gain != null ? null : (platforms.length ? _pickReason(excluded.map((x) => x.reason).concat(platforms.map((p) => p.reason).filter(Boolean))) : 'no-reading'),
    span: sr,
    everySpanIsWindow: !!(cg && cg.everySpanIsWindow),
    perWeek: cg ? _num(cg.perWeek) : null,
    fromDate: cg && cg.fromDate ? String(cg.fromDate).slice(0, 10) : null,
    toDate: cg && cg.toDate ? String(cg.toDate).slice(0, 10) : null,
    services: cg && cg.coverage && Number.isInteger(cg.coverage.of) ? { n: cg.coverage.n, of: cg.coverage.of } : null,
    excluded,
    gainTracks,
    lifetime,
    lifeServices: cl && cl.coverage && Number.isInteger(cl.coverage.of) ? { n: cl.coverage.n, of: cl.coverage.of } : null,
    lifeThrough: cl && cl.dataThroughTo ? { from: cl.dataThroughFrom || cl.dataThroughTo, to: cl.dataThroughTo } : null,
    lifeTracks,
    platforms,
    spotifyOwn7d: sp ? sp.spotifyOwn7d : null,
    gainLine: cg ? combinedLine(cg) : null,
    lifeLine: cl ? lifetimeLineRead(cl) : null,
  };
}

/**
 * factsFor(facts, platform) → the same shape scoped to ONE service, or null
 * when the release has no reading on it. `platform` null/'all' returns the
 * combined facts untouched. apple and applemusic are one service.
 */
export function factsFor(facts, platform) {
  if (!facts) return null;
  if (!platform || platform === 'all') return facts;
  const key = foldStreamingPlatform(platform);
  const p = facts.platforms.find((x) => x.platform === key);
  if (!p) return null;
  const tr = p.tracks;
  const gainTracks = p.included && tr && Number.isInteger(tr.total) && tr.total > 1 && Number.isInteger(tr.measured) && tr.measured < tr.total
    ? { min: tr.measured, max: tr.measured, of: tr.total } : null;
  const lifeTracks = tr && Number.isInteger(tr.total) && tr.total > 1 && Number.isInteger(tr.read) && tr.read < tr.total
    ? { n: tr.read, of: tr.total } : null;
  return {
    scope: key,
    gain: p.gain,
    gainReason: p.included ? null : p.reason,
    span: p.included ? { min: p.spanMin, max: p.spanMax } : null,
    everySpanIsWindow: p.included && p.spanMin === 7 && p.spanMax === 7,
    perWeek: p.perWeek,
    fromDate: p.fromDate,
    toDate: p.toDate,
    services: null,
    excluded: [],
    gainTracks,
    lifetime: p.lifetime,
    lifeServices: null,
    lifeThrough: p.dataThrough ? { from: p.dataThrough, to: p.dataThrough } : null,
    lifeSomeFrom: trackLag(p) ? p.lifetimeFrom : null,
    lifeSomeWho: trackLag(p) ? trackLag(p).who : null,
    lifeScrape: !!p.scrapeDay,
    gainApprox: p.gain != null && !!p.rounded,
    lifeApprox: p.lifetime != null && !!p.rounded,
    lifeTracks,
    platforms: [p],
    spotifyOwn7d: p.spotifyOwn7d,
    gainLine: null,
    lifeLine: null,
  };
}

/** The services present on at least one release, in registry order: [{ platform, label }]. */
export function availablePlatforms(releases) {
  const seen = new Map();
  const visit = (r) => {
    const f = r && r.streams !== undefined ? r.streams : streamsFacts(r);
    if (f) for (const p of f.platforms) if (p.platform && !seen.has(p.platform)) seen.set(p.platform, p.label);
    for (const m of (Array.isArray(r && r.members) ? r.members : [])) visit(m);
  };
  for (const r of (Array.isArray(releases) ? releases : [])) visit(r);
  return Array.from(seen.entries())
    .map(([platform, label]) => ({ platform, label }))
    .sort((a, b) => (streamingPlatformOrder(a.platform) - streamingPlatformOrder(b.platform)) || a.platform.localeCompare(b.platform));
}

const _plural = (n, one, many) => (n === 1 ? one : many);

/**
 * factsText(f) → the words for one facts object. Plain text; escape on use.
 *   gain        "+3,210"
 *   gainStreams "+3,210 streams"
 *   span        "this week" (only when every span is the 7-day window) | "over 9 days" | "over 7–9 days"
 *   rate        "≈ 1,030 per 7 days" when the span is not 7 days
 *   services    "across 5 services" | "across 4 of 5 services" (combined only)
 *   tracks      "5 of 11 tracks" | "5–8 of 11 tracks"
 *   notIncluded "Not included: Apple Music (no earlier reading)"
 *   noGain      "No gain yet: only one reading so far, ..."
 *   lifetime    "381,774"   lifeServices "across 7 services"   lifeTracks "10 of 11 tracks"
 *   lifeThrough "through Oct 8"
 */
export function factsText(f) {
  if (!f) return null;
  const has = f.gain != null;
  const r = f.span;
  let span = '';
  if (has && r) {
    if (f.everySpanIsWindow) span = 'this week';
    else if (r.min === r.max) span = `over ${r.min} ${_plural(r.min, 'day', 'days')}`;
    else span = `over ${r.min}–${r.max} days`;
  }
  const rate = has && !f.everySpanIsWindow && f.perWeek != null ? `≈ ${fmtCount(Math.round(f.perWeek))} per 7 days` : '';
  let services = '';
  if (f.scope === 'all' && has && f.services) {
    services = f.services.n === f.services.of
      ? `across ${f.services.of} ${_plural(f.services.of, 'service', 'services')}`
      : `across ${f.services.n} of ${f.services.of} services`;
  }
  const t = f.gainTracks;
  const tracks = t ? (t.min === t.max ? `${t.min} of ${t.of} tracks` : `${t.min}–${t.max} of ${t.of} tracks`) : '';
  const notIncluded = f.scope === 'all' && has && f.excluded && f.excluded.length
    ? `Not included: ${f.excluded.map((x) => `${x.label} (${noGainShort(x.reason)})`).join(', ')}` : '';
  let lifeServices = '';
  if (f.lifeServices && f.lifetime != null) {
    lifeServices = f.lifeServices.of && f.lifeServices.n < f.lifeServices.of
      ? `across ${f.lifeServices.n} of ${f.lifeServices.of} services`
      : `across ${f.lifeServices.n} ${_plural(f.lifeServices.n, 'service', 'services')}`;
  }
  // "through Oct 3–5 (YouTube through May 25)" from the shared lifetime line,
  // else "through Oct 8" / "read Oct 8" for one service; then the tracks that
  // lag their own service: "(some tracks through Sep 28)".
  let lifeThrough = '';
  const lt = f.lifeThrough && f.lifeThrough.to ? f.lifeThrough : null;
  if (lt) {
    const line = typeof f.lifeLine === 'string' ? f.lifeLine : '';
    const at = line.search(/, (through|read) /);
    lifeThrough = f.scope === 'all' && at >= 0 ? line.slice(at + 2) : `${f.lifeScrape ? 'read' : 'through'} ${fmtDay(lt.to)}`;
    if (f.lifeSomeFrom && f.lifeSomeFrom < lt.to) {
      const some = `${f.lifeSomeWho || 'some tracks'} through ${fmtDay(f.lifeSomeFrom)}`;
      lifeThrough = lifeThrough.endsWith(')') ? `${lifeThrough.slice(0, -1)}; ${some})` : `${lifeThrough} (${some})`;
    }
  }
  const ap = (on) => (on ? APPROX : '');
  return {
    gain: has ? `${ap(f.gainApprox)}${fmtSigned(f.gain)}` : null,
    gainStreams: has ? `${ap(f.gainApprox)}${fmtSigned(f.gain)} ${Math.abs(f.gain) === 1 ? 'stream' : 'streams'}` : null,
    approxGain: has && !!f.gainApprox,
    approxLife: f.lifetime != null && !!f.lifeApprox,
    span, rate, services, tracks, notIncluded,
    noGain: has ? '' : `No gain yet: ${noGainLong(f.gainReason)}`,
    noGainShort: has ? '' : noGainShort(f.gainReason),
    lifetime: f.lifetime != null ? `${ap(f.lifeApprox)}${fmtCount(f.lifetime)}` : null,
    lifeServices,
    lifeTracks: f.lifeTracks ? `${f.lifeTracks.n} of ${f.lifeTracks.of} tracks` : '',
    lifeThrough,
  };
}

/** One chip per service: { platform, label, short, value, span, title, included }. */
export function breakdownChips(f) {
  if (!f) return [];
  return f.platforms.map((p) => {
    const span = p.included && p.spanMin != null
      ? (p.spanMin === p.spanMax ? `${p.spanMin} ${_plural(p.spanMin, 'day', 'days')}` : `${p.spanMin}–${p.spanMax} days`) : '';
    const ap = p.rounded ? APPROX : '';
    const value = p.included ? `${ap}${fmtSigned(p.gain)}` : null;
    const lifetime = p.lifetime != null ? `${ap}${fmtCount(p.lifetime)} in total${p.dataThrough ? ` ${p.scrapeDay ? 'read' : 'through'} ${fmtDay(p.dataThrough)}` : ''}` : '';
    const title = p.included
      ? `${p.label}: ${value} over ${span}${p.perWeek != null && !(p.spanMin === 7 && p.spanMax === 7) ? ` (≈ ${fmtCount(Math.round(p.perWeek))} per 7 days)` : ''}${p.fromDate && p.toDate ? `, ${fmtDay(p.fromDate)} to ${fmtDay(p.toDate)}` : ''}. ${lifetime}`
      : `${p.label}: no gain yet, ${noGainShort(p.reason)}. ${lifetime}`;
    return {
      platform: p.platform, label: p.label, short: shortPlatformLabel(p.label), value, span,
      reason: p.included ? null : noGainShort(p.reason), included: p.included, title: title.trim(),
      lifetime: p.lifetime, dataThrough: p.dataThrough, scrapeDay: !!p.scrapeDay, rounded: !!p.rounded,
      // VISUAL-FIRST-17 (components/service-viz.js): the numeric gain for the
      // stacked bar and the freshness state for the logo ring.
      gain: p.included ? p.gain : null,
      state: !p.included && p.reason === 'not-read-recently' ? 'stale' : 'current',
    };
  });
}

/**
 * catalogStreams(rows, platform) → the whole catalog's cumulative figures:
 * the sum of each top-level release's own combined gain / lifetime, service by
 * service, with the per-service breakdown. null when no row carries streams.
 * `platform` scopes it to one service. Upcoming rows never count.
 */
export function catalogStreams(rows, platform = null) {
  const list = (Array.isArray(rows) ? rows : []).filter((r) => r && r.streams && !r.upcoming);
  if (!list.length) return null;
  const by = new Map();
  let gain = null; let lifetime = null; let measured = 0; let read = 0; let considered = 0;
  let spanMin = null; let spanMax = null; let thrFrom = null; let thrTo = null; let rateSum = 0; let everySeven = true;
  let gainApprox = false; let lifeApprox = false;
  for (const row of list) {
    const f = factsFor(row.streams, platform);
    if (!f) continue;
    considered += 1;
    if (f.lifetime != null) { lifetime = (lifetime || 0) + f.lifetime; read += 1; }
    if (f.gain != null) {
      gain = (gain || 0) + f.gain; measured += 1;
      if (f.span) { spanMin = spanMin == null ? f.span.min : Math.min(spanMin, f.span.min); spanMax = spanMax == null ? f.span.max : Math.max(spanMax, f.span.max); }
      rateSum += f.perWeek != null ? f.perWeek : f.gain;
      if (!f.everySpanIsWindow) everySeven = false;
      if (f.gainApprox) gainApprox = true;
    }
    if (f.lifetime != null && f.lifeApprox) lifeApprox = true;
    for (const p of f.platforms) {
      if (!p.platform) continue;
      if (!by.has(p.platform)) by.set(p.platform, { platform: p.platform, label: p.label, gain: null, lifetime: null, releasesGained: 0, releasesRead: 0, spanMin: null, spanMax: null, dataThrough: null, lifetimeFrom: null, rounded: !!p.rounded, scrapeDay: !!p.scrapeDay, reason: null });
      const b = by.get(p.platform);
      if (p.lifetime != null) { b.lifetime = (b.lifetime || 0) + p.lifetime; b.releasesRead += 1; }
      if (p.dataThrough && (!b.dataThrough || p.dataThrough > b.dataThrough)) b.dataThrough = p.dataThrough;
      // The oldest track-level reading day (the minimum day), so a service
      // whose tracks lag prints "(some tracks through Y)".
      const from = p.lifetimeFrom || p.dataThrough;
      if (from && (!b.lifetimeFrom || from < b.lifetimeFrom)) b.lifetimeFrom = from;
      if (!p.included && p.reason && !b.reason) b.reason = p.reason;
      if (p.included) {
        b.gain = (b.gain || 0) + p.gain; b.releasesGained += 1;
        b.spanMin = b.spanMin == null ? p.spanMin : Math.min(b.spanMin, p.spanMin);
        b.spanMax = b.spanMax == null ? p.spanMax : Math.max(b.spanMax, p.spanMax);
      }
      if (p.dataThrough) { if (!thrFrom || p.dataThrough < thrFrom) thrFrom = p.dataThrough; if (!thrTo || p.dataThrough > thrTo) thrTo = p.dataThrough; }
    }
  }
  if (!considered) return null;
  const services = Array.from(by.values()).sort((a, b) => ((b.gain == null ? -Infinity : b.gain) - (a.gain == null ? -Infinity : a.gain))
    || ((b.lifetime || 0) - (a.lifetime || 0)) || (streamingPlatformOrder(a.platform) - streamingPlatformOrder(b.platform)));
  const gained = services.filter((s) => s.gain != null);
  const scopeKey = platform && platform !== 'all' ? foldStreamingPlatform(platform) : 'all';
  const withLife = services.filter((s) => s.lifetime != null);
  // The same shared line a release prints, so the catalog names lagging
  // services the same way ("through Oct 3–5 (YouTube through May 25)").
  const lifeLine = scopeKey === 'all' && lifetime != null && thrTo
    ? lifetimeLineRead({
      value: lifetime,
      coverage: { n: withLife.length, of: services.length },
      dataThroughFrom: thrFrom,
      dataThroughTo: thrTo,
      platforms: withLife.map((s) => ({ platform: s.platform, label: s.label })),
      dataThroughByPlatform: withLife.filter((s) => s.dataThrough).map((s) => ({ platform: s.platform, label: s.label, dataThrough: s.dataThrough, lifetimeFrom: s.lifetimeFrom })),
    })
    : null;
  const single = scopeKey !== 'all' ? services[0] : null;
  return {
    scope: scopeKey,
    gain,
    gainApprox: gain != null && gainApprox,
    lifeApprox: lifetime != null && lifeApprox,
    lifeLine,
    lifeSomeFrom: scopeKey === 'all' ? null : (single && trackLag(single) ? single.lifetimeFrom : null),
    lifeSomeWho: scopeKey === 'all' ? null : (single && trackLag(single) ? trackLag(single).who : null),
    lifeScrape: !!(single && single.scrapeDay),
    span: gain != null && spanMin != null ? { min: spanMin, max: spanMax } : null,
    everySpanIsWindow: gain != null && everySeven && spanMin === 7 && spanMax === 7,
    perWeek: gain != null ? Math.round(rateSum) : null,
    services: { n: gained.length, of: services.length },
    lifetime,
    lifeServices: { n: services.filter((s) => s.lifetime != null).length, of: services.length },
    lifeThrough: thrTo ? { from: thrFrom, to: thrTo } : null,
    releases: { gained: measured, read, of: considered },
    byService: services,
  };
}

/**
 * indexReadings(readings) → Map releaseId → Map day → { day, at, streams, own7d }.
 * Several captures on one day keep the latest non-null value of each field
 * (a later capture that read nothing never erases an earlier one).
 */
export function indexReadings(readings) {
  const byRelease = new Map();
  const rows = (Array.isArray(readings) ? readings : []).filter((r) => r && r.releaseId && r.at)
    .slice().sort((a, b) => (String(a.at) < String(b.at) ? -1 : String(a.at) > String(b.at) ? 1 : 0));
  for (const r of rows) {
    const day = dayKey(String(r.at));
    if (!day) continue;
    if (!byRelease.has(r.releaseId)) byRelease.set(r.releaseId, new Map());
    const days = byRelease.get(r.releaseId);
    const cur = days.get(day) || { day, at: null, streams: null, own7d: null };
    const s = _num(r.streams);
    const o = _num(r.own7d);
    if (s != null) cur.streams = s;
    if (o != null) cur.own7d = o;
    cur.at = String(r.at);
    days.set(day, cur);
  }
  return byRelease;
}

function _sortedDays(set) {
  return Array.from(set).sort();
}

// Members of a catalog row: an album's tracks, else the release itself.
function _memberIds(rel) {
  const ms = Array.isArray(rel && rel.members) ? rel.members.filter((m) => m && m.id) : [];
  return rel && rel.isGroup && ms.length ? ms.map((m) => String(m.id)) : [String(rel.id)];
}

// Sum of one field over `ids` on `day`; null unless EVERY id has it.
function _sumAll(idx, ids, day, field) {
  let sum = 0;
  for (const id of ids) {
    const d = idx.get(id);
    const r = d ? d.get(day) : null;
    const v = r ? r[field] : null;
    if (v == null) return null;
    sum += v;
  }
  return sum;
}

function _reporting(idx, ids, day, field) {
  return ids.filter((id) => {
    const d = idx.get(id);
    const r = d ? d.get(day) : null;
    return !!(r && r[field] != null);
  });
}

/** Rule W's base: the newest day in `days` at least 6 days before `endDay`. */
export function ruleWBase(days, endDay) {
  if (!endDay) return null;
  for (let i = days.length - 1; i >= 0; i -= 1) {
    const d = days[i];
    if (d >= endDay) continue;
    const gap = daysApart(d, endDay);
    if (gap != null && gap >= CATALOG_RULES.BASE_MIN_DAYS) return d;
  }
  return null;
}

// The per-week class of one interval against the row's usual (judge() is the
// §4.4 test; the tint has two steps above usual and one below).
function _classify(iv, u, level) {
  if (iv.perWeek == null) return null;
  if (iv.short || iv.gap) return 'hatched';
  if (iv.change < 0) return 'revised';
  if (!u || !u.ok) return 'unjudged';
  const c = {
    ok: true, kind: 'cumulative', perWeek: iv.perWeek, perWeekLo: iv.perWeek, perWeekHi: iv.perWeek,
    change: iv.change, new: { value: level, step: 0 },
  };
  const j = judge(c, u);
  if (!j.known || !j.unusual) return 'usual';
  // w2a1i (2026-09-25): judge() reads direction from the SIGN of perWeek and
  // tests its materiality floor against |perWeek|. Every cumulative rate is
  // positive, so a week far BELOW usual came out 'up' (The Daydreamer
  // Jul 4→11: 244 a week against a usual of 1,135 was tinted above). Here the
  // direction is the side of usual the week sits on, and the §4.4 plays floor
  // (max(100/week, 10% of usual)) applies to the DISTANCE from usual, so a
  // week 4–6% above usual (Inspiration (Live), 526 → 548 against 525) is
  // never "moved more than usual".
  const med = Number(u.median) || 0;
  const dist = iv.perWeek - med;
  if (Math.abs(dist) < movedFloor(med)) return 'usual';
  if (dist < 0) return 'below';
  const strong = med > 0 ? iv.perWeek / med >= CATALOG_RULES.STRONG_RATIO : true;
  return strong ? 'above2' : 'above1';
}

/** §4.4 plays floor, applied to the distance from usual: max(100/week, 10% of usual). */
export function movedFloor(usualMedian) {
  return Math.max(CATALOG_RULES.FLOOR_PLAYS_WEEK, CATALOG_RULES.FLOOR_USUAL_SHARE * Math.abs(Number(usualMedian) || 0));
}

/** 'above' | 'below' | null: the side of usual a classed interval sits on. */
export function clsSide(cls) {
  if (cls === 'above1' || cls === 'above2') return 'above';
  if (cls === 'below') return 'below';
  return null;
}

/**
 * buildCatalogReport({ releases, readings, today, maxIntervals }) → report | null
 *
 * `releases` — the catalog VM's releases (album rows carry `members`).
 * `readings` — loadSpotifyReadings(...).readings.
 * `today`    — 'YYYY-MM-DD' (Central) for the countdown only; never used to
 *              judge a figure.
 * Returns null when there is no Spotify reading at all (the view then says so).
 */
export function buildCatalogReport({ releases = [], readings = [], today = null, maxIntervals = CATALOG_RULES.HEAT_INTERVALS_WIDE } = {}) {
  const rels = (Array.isArray(releases) ? releases : []).filter((r) => r && r.id);
  const idx = indexReadings(readings);
  const lifeDays = new Set();
  const ownDays = new Set();
  for (const days of idx.values()) {
    for (const r of days.values()) {
      if (r.streams != null) lifeDays.add(r.day);
      if (r.own7d != null) ownDays.add(r.day);
    }
  }
  const lifeList = _sortedDays(lifeDays);
  const ownList = _sortedDays(ownDays);
  const todayDay = releaseDay(today);

  // Upcoming: dated after today (the countdown is about now, not about data).
  const upcoming = rels
    .map((r) => ({ r, day: releaseDay(r.releaseDate) }))
    .filter((x) => x.day && todayDay && x.day > todayDay)
    .sort((a, b) => (a.day < b.day ? -1 : 1))
    .map((x) => ({
      id: String(x.r.id), title: x.r.title || null, releaseType: x.r.releaseType || null,
      releaseDay: x.day, daysTo: daysApart(todayDay, x.day), artworkUrl: x.r.artworkUrl || null,
    }));
  const upcomingIds = new Set(upcoming.map((u) => u.id));

  // The report stands on the streams facts (every service), not on Spotify
  // alone: an artist with only Apple readings still has gains and totals.
  const anyStreams = rels.some((r) => streamsFacts(r));
  if (!idx.size && !anyStreams) {
    return {
      ok: false, reason: 'no_spotify_readings', endDay: null, baseDay: null, lifeEndDay: null,
      rows: [], columns: [], catalog: null, catalogStreams: null, upcoming, moved: [], today: todayDay,
    };
  }

  const endDay = ownList.length ? ownList[ownList.length - 1] : null;
  const baseDay = ruleWBase(ownList, endDay);
  const lifeEndDay = lifeList.length ? lifeList[lifeList.length - 1] : null;

  // Heat columns: the newest (maxIntervals + 1) lifetime capture days.
  const colDays = lifeList.slice(-(maxIntervals + 1));
  const columns = [];
  for (let i = 1; i < colDays.length; i += 1) {
    const days = daysApart(colDays[i - 1], colDays[i]);
    columns.push({
      from: colDays[i - 1], to: colDays[i], days,
      short: days != null && days < CATALOG_RULES.SHORT_DAYS,
      gap: days != null && days > CATALOG_RULES.GAP_DAYS,
    });
  }

  const idsByRow = new Map();
  const rows = rels.map((rel) => {
    const ids = _memberIds(rel);
    idsByRow.set(String(rel.id), ids);
    const onSpotify = ids.some((id) => idx.has(id));
    const of = ids.length;
    const row = {
      id: String(rel.id),
      title: rel.title || null,
      isGroup: !!rel.isGroup,
      trackCount: rel.isGroup ? of : null,
      releaseType: rel.releaseType || null,
      releaseDay: releaseDay(rel.releaseDate),
      artworkUrl: rel.artworkUrl || null,
      upcoming: upcomingIds.has(String(rel.id)),
      onSpotify,
      // numbers-17 U3: the headline facts (combined gain, lifetime, breakdown).
      streams: streamsFacts(rel),
      // Spotify's own 7-day figure: a labelled CROSS-CHECK, never ranked.
      week: null,
      weekReason: null,
      prior: null,
      priorReason: null,
      allTime: null,
      intervals: [],
      usual: null,
    };
    if (!onSpotify) {
      row.weekReason = row.upcoming ? 'upcoming' : 'not_on_spotify';
      return row;
    }
    // This week (Spotify's own 7-day figure) and its Rule W prior.
    if (endDay) {
      const rep = _reporting(idx, ids, endDay, 'own7d');
      if (rep.length) {
        const n = _sumAll(idx, rep, endDay, 'own7d');
        row.week = { n, day: endDay, partial: rep.length < of ? { n: rep.length, of } : null, ids: rep };
        if (!baseDay) row.priorReason = 'no_earlier';
        else {
          const p = _sumAll(idx, rep, baseDay, 'own7d');
          if (p == null) row.priorReason = 'no_earlier';
          else row.prior = { n: p, day: baseDay, days: daysApart(baseDay, endDay) };
        }
      } else {
        row.weekReason = 'none_on_day';
      }
    } else {
      row.weekReason = 'no_own_figure';
    }
    // All time: the newest day every track has a lifetime reading.
    for (let i = lifeList.length - 1; i >= 0; i -= 1) {
      const n = _sumAll(idx, ids, lifeList[i], 'streams');
      if (n != null) { row.allTime = { n, day: lifeList[i] }; break; }
    }
    // The lifetime series (all tracks present) → usual + intervals.
    const series = [];
    for (const d of lifeList) {
      const n = _sumAll(idx, ids, d, 'streams');
      if (n == null) continue;
      const pt = { date: d, value: n };
      if (ids.length > 1) {
        pt.parts = {};
        for (const id of ids) pt.parts[id] = idx.get(id).get(d).streams;
      }
      series.push(pt);
    }
    const u = series.length >= 2 ? usualFor(series, { kind: 'cumulative' }) : null;
    row.usual = u ? {
      ok: !!u.ok, median: u.ok ? u.median : null, k: u.k || 0, need: u.need || 4,
      lo: u.lo, hi: u.hi, from: u.from, to: u.to,
    } : { ok: false, median: null, k: 0, need: 4, lo: null, hi: null, from: null, to: null };
    const byDay = new Map(series.map((p) => [p.date, p.value]));
    // The usual as of each capture day (memoised: one usualFor per end day).
    const asOf = new Map();
    const usualAsOf = (day) => {
      if (!asOf.has(day)) {
        const upTo = series.filter((p) => p.date <= day);
        asOf.set(day, upTo.length >= 2 ? usualFor(upTo, { kind: 'cumulative' }) : null);
      }
      return asOf.get(day);
    };
    row.intervals = columns.map((col) => {
      const a = byDay.has(col.from) ? byDay.get(col.from) : null;
      const b = byDay.has(col.to) ? byDay.get(col.to) : null;
      const iv = { from: col.from, to: col.to, days: col.days, short: col.short, gap: col.gap,
        a, b, change: null, perWeek: null, cls: null, reason: null, usual: null };
      if (a == null || b == null) { iv.reason = 'not_in_capture'; return iv; }
      iv.change = b - a;
      iv.perWeek = col.days > 0 ? Math.round((iv.change / col.days) * 7) : null;
      const ui = usualAsOf(col.to);
      iv.usual = ui ? { ok: !!ui.ok, median: ui.ok ? ui.median : null, k: ui.k || 0, need: ui.need || 4 } : null;
      iv.cls = _classify(iv, ui, b);
      return iv;
    });
    return row;
  });

  // Order: the combined streams gained, then the combined total, then title
  // (the Streams list, the heat table and the default rail sort share it).
  const ranked = rows.slice().sort(compareRows('week'));

  // The whole catalog on Spotify: the songs reporting on endDay, and the SAME
  // songs on the base day. Songs, not rows — an album's tracks count once.
  let catalog = null;
  if (endDay) {
    const allIds = [];
    for (const [id, days] of idx.entries()) if (days.size) allIds.push(id);
    const rep = allIds.filter((id) => { const r = idx.get(id).get(endDay); return !!(r && r.own7d != null); });
    const n = rep.length ? _sumAll(idx, rep, endDay, 'own7d') : null;
    const songsOnSpotify = allIds.length;
    let prior = null;
    let priorReason = null;
    // When the songs reporting on the two days differ, the like-for-like
    // comparison is the songs with a figure on BOTH days, stated as such.
    let common = null;
    if (!baseDay) priorReason = 'no_earlier';
    else {
      const p = _sumAll(idx, rep, baseDay, 'own7d');
      if (p == null) {
        priorReason = 'not_same_songs';
        const both = rep.filter((id) => { const r = idx.get(id).get(baseDay); return !!(r && r.own7d != null); });
        if (both.length) {
          common = {
            songs: both.length,
            n: _sumAll(idx, both, endDay, 'own7d'),
            prior: _sumAll(idx, both, baseDay, 'own7d'),
            day: endDay, baseDay, days: daysApart(baseDay, endDay),
          };
        }
      } else prior = { n: p, day: baseDay, days: daysApart(baseDay, endDay) };
    }
    catalog = {
      week: { n, day: endDay, songs: rep.length, of: songsOnSpotify, partial: rep.length < songsOnSpotify },
      prior,
      priorReason,
      common,
      releases: rows.filter((r) => r.week).length,
    };
  }

  // Needs attention → "Moved more than usual": each unusual interval in the
  // last HEAT_INTERVALS columns, one single step per item, newest first.
  const shownFrom = Math.max(0, columns.length - CATALOG_RULES.HEAT_INTERVALS);
  const moved = [];
  for (const row of ranked) {
    const ivs = row.intervals;
    for (let i = ivs.length - 1; i >= shownFrom; i -= 1) {
      const iv = ivs[i];
      if (iv.cls !== 'above1' && iv.cls !== 'above2' && iv.cls !== 'below') continue;
      // A run of unusual steps in one direction is ONE item: report its first
      // step, and name how far it went on (the "and again to … by …" clause).
      // w2a1i: the run's direction is the side of usual (clsSide), never the
      // sign of the rate — a far-below-usual week 'fell', it never 'rose'.
      const side = clsSide(iv.cls);
      const up = side === 'above';
      const prevCls = i > shownFrom ? ivs[i - 1].cls : null;
      if (prevCls && clsSide(prevCls) === side) continue;
      const prev = i > 0 ? ivs[i - 1] : null;
      let j = i + 1;
      while (j < ivs.length && clsSide(ivs[j].cls) === side) j += 1;
      // The run's most extreme step after the first ("and again to 1,526 by
      // Aug 30"): named only when it goes further than the first step.
      let peak = i;
      for (let k = i + 1; k < j; k += 1) {
        const pw = ivs[k].perWeek;
        if (pw != null && (up ? pw > ivs[peak].perWeek : pw < ivs[peak].perWeek)) peak = k;
      }
      const last = ivs[peak];
      // Spotify's own "last 7 days" figure on the day the sentence ends on,
      // for the SAME tracks (null unless every one of them has it that day).
      const own = _sumAll(idx, idsByRow.get(row.id) || [row.id], last.to, 'own7d');
      const agreeDays = last.days != null && last.days >= CATALOG_RULES.AGREE_DAYS[0] && last.days <= CATALOG_RULES.AGREE_DAYS[1];
      const agrees = own != null && last.perWeek != null && agreeDays
        && Math.abs(own - last.perWeek) <= CATALOG_RULES.AGREE_RATIO * Math.max(Math.abs(last.perWeek), 1);
      moved.push({
        releaseId: row.id, title: row.title, direction: up ? 'up' : 'down',
        from: iv.from, to: iv.to, perWeek: iv.perWeek,
        prev: prev && prev.perWeek != null ? { perWeek: prev.perWeek, days: prev.days, gap: prev.gap, short: prev.short } : null,
        again: peak > i ? { perWeek: last.perWeek, to: last.to } : null,
        // The run went on (still off its usual) past the step named last.
        through: j - 1 > peak ? ivs[j - 1].to : null,
        // The usual the step was judged against (as of its own end day).
        usual: iv.usual && iv.usual.ok ? iv.usual.median : null,
        own: own != null ? { n: own, day: last.to, agrees } : null,
      });
    }
  }
  moved.sort((a, b) => (a.to < b.to ? 1 : a.to > b.to ? -1 : 0));

  return {
    ok: true, reason: null, endDay, baseDay, lifeEndDay, today: todayDay,
    rows: ranked, columns, catalog, upcoming,
    catalogStreams: catalogStreams(ranked, null),
    moved: moved.slice(0, CATALOG_RULES.MOVED_MAX), movedTotal: moved.length,
  };
}

/**
 * compareRows(sort, platform) → a comparator for report rows.
 *   'week'    the combined streams GAINED ↓ (no gain sinks), then the combined
 *             total ↓. With `platform`, that one service's gain and total.
 *             (Name kept for stored sorts; Spotify's own 7-day figure no
 *             longer ranks anything.)
 *   'total'   the combined lifetime total ↓
 *   (any other key, including the legacy initial 'streams', ranks like 'week')
 *   'newest'  release day ↓ (undated sinks)
 *   'az'      title, locale-aware
 */
export function compareRows(sort, platform = null) {
  const title = (a, b) => String(a.title || '').localeCompare(String(b.title || ''), undefined, { sensitivity: 'base' });
  const num = (v) => (v == null ? -Infinity : v);
  const gainOf = (r) => { const f = factsFor(r && r.streams, platform); return f ? f.gain : null; };
  const lifeOf = (r) => { const f = factsFor(r && r.streams, platform); return f ? f.lifetime : null; };
  if (sort === 'az') return title;
  if (sort === 'newest') {
    return (a, b) => {
      const x = a.releaseDay || '';
      const y = b.releaseDay || '';
      if (x !== y) return x < y ? 1 : -1;
      return title(a, b);
    };
  }
  if (sort === 'total') {
    return (a, b) => (num(lifeOf(b)) - num(lifeOf(a))) || title(a, b);
  }
  return (a, b) => (num(gainOf(b)) - num(gainOf(a))) || (num(lifeOf(b)) - num(lifeOf(a))) || title(a, b);
}
