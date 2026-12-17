// adapters/_shared/platform-registry.js — the renderer twin of THE ONE
// streaming platform registry (numbers-17 unit U1, 2026-10-12).
//
// The definition lives in electron/v2/read-models/presentation/platform-registry.js
// (main process). The region between the mirror markers below is a
// byte-for-byte mirror of it (only `export` differs), because the renderer
// cannot `require` a main-process module.
// tests/numbers17-u1-platform-registry.test.js fails when one side changes
// alone — edit BOTH or neither.
//
// apple and applemusic are one platform; youtube (video) and youtubemusic are
// separate platforms. Labels returned here are plain text: escape them where
// they are interpolated into markup.
//
// Renderer law: vanilla ESM, pure, no DOM, no fetch, no Node, no clock.

// ── mirror of electron/v2/read-models/presentation/platform-registry.js ─────
// (begin mirror — keep identical)
export const STREAMING_PLATFORMS = Object.freeze([
  Object.freeze({ key: 'spotify', label: 'Spotify', aliases: Object.freeze([]) }),
  Object.freeze({ key: 'applemusic', label: 'Apple Music', aliases: Object.freeze(['apple']) }),
  Object.freeze({ key: 'amazon', label: 'Amazon Music', aliases: Object.freeze(['amazonmusic']) }),
  Object.freeze({ key: 'youtubemusic', label: 'YouTube Music', aliases: Object.freeze([]) }),
  Object.freeze({ key: 'youtube', label: 'YouTube', aliases: Object.freeze([]) }),
  Object.freeze({ key: 'pandora', label: 'Pandora', aliases: Object.freeze([]) }),
  Object.freeze({ key: 'soundcloud', label: 'SoundCloud', aliases: Object.freeze([]) }),
]);

export const STREAMING_PLATFORM_KEYS = Object.freeze(STREAMING_PLATFORMS.map((p) => p.key));

export const STREAMING_ALIASES = Object.freeze(STREAMING_PLATFORMS.reduce((acc, p) => {
  for (const a of p.aliases) acc[a] = p.key;
  return acc;
}, {}));

const _STREAMING_BY_KEY = STREAMING_PLATFORMS.reduce((acc, p) => {
  acc[p.key] = p;
  return acc;
}, {});

/**
 * foldStreamingPlatform(key) → canonical key | ''
 *
 * Lower-cases, folds an alias to its canonical key (`apple` → `applemusic`)
 * and keeps a multi-account suffix (`apple_2` → `applemusic_2`). Unknown keys
 * pass through lower-cased (never dropped, never guessed). `youtube` and
 * `youtubemusic` stay separate.
 */
export function foldStreamingPlatform(key) {
  if (key == null) return '';
  const raw = String(key).trim().toLowerCase();
  if (!raw) return '';
  const m = /^(.*?)(_\d+)?$/.exec(raw);
  const base = m ? m[1] : raw;
  const suffix = m && m[2] ? m[2] : '';
  const canonical = Object.prototype.hasOwnProperty.call(STREAMING_ALIASES, base) ? STREAMING_ALIASES[base] : base;
  return canonical + suffix;
}

/** baseStreamingPlatform(key) → canonical key without an account suffix. */
export function baseStreamingPlatform(key) {
  return foldStreamingPlatform(key).replace(/_\d+$/, '');
}

/** isStreamingPlatform(key) → true for a known streaming service (any alias/suffix). */
export function isStreamingPlatform(key) {
  return Object.prototype.hasOwnProperty.call(_STREAMING_BY_KEY, baseStreamingPlatform(key));
}

/** sameStreamingPlatform(a, b) → true when two keys name the same counter. */
export function sameStreamingPlatform(a, b) {
  const fa = foldStreamingPlatform(a);
  return fa !== '' && fa === foldStreamingPlatform(b);
}

/**
 * streamingPlatformLabel(key) → 'Apple Music', 'Spotify (2)', …
 * Unknown keys are capitalised; '' for an empty key.
 */
export function streamingPlatformLabel(key) {
  const folded = foldStreamingPlatform(key);
  if (!folded) return '';
  const base = folded.replace(/_\d+$/, '');
  const entry = _STREAMING_BY_KEY[base];
  const name = entry ? entry.label : base.charAt(0).toUpperCase() + base.slice(1);
  const alt = /_(\d+)$/.exec(folded);
  return alt ? `${name} (${alt[1]})` : name;
}

/**
 * foldStreamingPlatforms(keys) → canonical keys, de-duplicated, first-seen order.
 * ['apple', 'applemusic', 'youtube', 'youtubemusic'] → ['applemusic', 'youtube', 'youtubemusic'].
 */
export function foldStreamingPlatforms(keys) {
  const out = [];
  const seen = new Set();
  for (const k of (Array.isArray(keys) ? keys : [])) {
    const f = foldStreamingPlatform(k);
    if (!f || seen.has(f)) continue;
    seen.add(f);
    out.push(f);
  }
  return out;
}

/** streamingPlatformOrder(key) → registry index (unknown keys sort last). */
export function streamingPlatformOrder(key) {
  const i = STREAMING_PLATFORM_KEYS.indexOf(baseStreamingPlatform(key));
  return i < 0 ? STREAMING_PLATFORM_KEYS.length : i;
}

// Services whose counts are rounded at the source (YouTube Music shows "1.2K"
// style figures), so any figure built on them is approximate.
const _ROUNDED_SERVICES = Object.freeze({ youtubemusic: true });

/** isRoundedService(key) → true for a service whose counts are rounded (YouTube Music; any alias/suffix). */
export function isRoundedService(key) {
  return Object.prototype.hasOwnProperty.call(_ROUNDED_SERVICES, baseStreamingPlatform(key));
}

// One spelling of the rounded-figure lead ("≈" + thin space) for every surface.
export const APPROX_LEAD = '\u2248\u2009';

// '≈ ' (thin-spaced) when any listed service (key or { platform }) is a rounded one, else ''.
function _approxLead(list) {
  const rounded = Array.isArray(list) && list.some((k) => isRoundedService(k && typeof k === 'object' ? k.platform : k));
  return rounded ? APPROX_LEAD : '';
}

function _fmtCount(n) {
  return Math.round(Math.abs(n)).toLocaleString('en-US');
}

function _servicesPhrase(cov) {
  const n = cov && Number.isInteger(cov.n) ? cov.n : 0;
  const of = cov && Number.isInteger(cov.of) ? cov.of : n;
  const noun = of === 1 ? 'service' : 'services';
  return n === of ? `across ${of} ${noun}` : `across ${n} of ${of} ${noun}`;
}

const _MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// 'YYYY-MM-DD' → 'Oct 4' (with ', 2025' when its year differs from refDay's).
function _fmtDay(day, refDay) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day || ''));
  if (!m) return '';
  const ref = /^(\d{4})/.exec(String(refDay || ''));
  const base = `${_MONTHS[Number(m[2]) - 1]} ${Number(m[3])}`;
  return ref && ref[1] !== m[1] ? `${base}, ${m[1]}` : base;
}

// Rule 5 for a combined gain: '' when every included service measured every
// track, else ', 5 of 11 tracks' or ', 5–11 of 11 tracks per service'.
function _combinedTracksPhrase(t) {
  if (!t || !Number.isInteger(t.total) || t.total <= 0 || t.complete) return '';
  const r = t.perService;
  if (!r || !Number.isInteger(r.min)) return '';
  if (r.min >= t.total) return '';
  return r.min === r.max
    ? `, ${r.min} of ${t.total} tracks`
    : `, ${r.min}\u2013${r.max} of ${t.total} tracks per service`;
}

/**
 * combinedLine(combined) →
 *   '+3,210 streams across 4 of 5 services, over 7–9 days[, 5–11 of 11 tracks per service]' | null
 *
 * The one wording of the owner's rule 4 (2026-10-12) for a combined gain
 * (weekly-streams combineWeekly / weeklyGainHistory bucket `combined`): the
 * sum, which services it covers ("N of M" when any is left out), the span
 * range and, when any included service measured fewer than every track,
 * "N of M tracks" (rule 5). Never says "this week"; null when there is no
 * gain (say why from excludedPlatforms instead of printing 0).
 */
export function combinedLine(combined) {
  if (!combined || typeof combined.gain !== 'number' || !Number.isFinite(combined.gain)) return null;
  const sign = combined.gain < 0 ? '\u2212' : '+';
  const noun = Math.abs(combined.gain) === 1 ? 'stream' : 'streams';
  const r = combined.spanRange;
  const span = !r ? '' : (r.min === r.max ? `, over ${r.min} ${r.min === 1 ? 'day' : 'days'}` : `, over ${r.min}\u2013${r.max} days`);
  return `${_approxLead(combined.includedPlatforms)}${sign}${_fmtCount(combined.gain)} ${noun} ${_servicesPhrase(combined.coverage)}${span}${_combinedTracksPhrase(combined.tracks)}`;
}

function _dayN(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(day || ''));
  return m ? Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000 : null;
}

// Rule 1 data-through phrase: ', through Oct 5' / ', through Oct 3–5' for the
// services read within a week of the newest, then every service whose newest
// reading is older than that, by name: ' (YouTube through May 25)'.
function _throughPhrase(lt) {
  const to = lt.dataThroughTo;
  const toN = _dayN(to);
  if (toN == null) return '';
  const parts = (Array.isArray(lt.dataThroughByPlatform) ? lt.dataThroughByPlatform : [])
    .filter((p) => p && _dayN(p.dataThrough) != null);
  const recent = parts.filter((p) => toN - _dayN(p.dataThrough) < 7);
  const lag = parts.filter((p) => toN - _dayN(p.dataThrough) >= 7)
    .map((p) => `${p.label || p.platform} through ${_fmtDay(p.dataThrough, to)}`);
  // A service read recently overall can still hold tracks whose own newest
  // reading is old (SoundCloud: 5 of 10 tracks last read May 25). The
  // platform's oldest reading (lifetimeFrom) names them.
  for (const p of recent) {
    const lf = p.lifetimeFrom;
    if (!lf || _dayN(lf) == null || toN - _dayN(lf) < 7) continue;
    const behind = Number.isInteger(p.tracksBehind) && p.tracksBehind > 0 ? p.tracksBehind : null;
    const of = Number.isInteger(p.tracksRead) && p.tracksRead > 0 ? p.tracksRead : null;
    const who = behind && of ? `${behind} of ${of} tracks` : 'some tracks';
    lag.push(`${p.label || p.platform} ${who} through ${_fmtDay(lf, to)}`);
  }
  let from = recent.reduce((m, p) => (!m || p.dataThrough < m ? p.dataThrough : m), null) || to;
  if (!parts.length && lt.dataThroughFrom && lt.dataThroughFrom < to) {
    if (toN - _dayN(lt.dataThroughFrom) < 7) from = lt.dataThroughFrom;
    else lag.push(`some services through ${_fmtDay(lt.dataThroughFrom, to)}`);
  }
  let range = _fmtDay(to, to);
  if (from < to) {
    const sameMonth = from.slice(0, 7) === to.slice(0, 7);
    range = sameMonth ? `${_fmtDay(from, to)}\u2013${Number(to.slice(8, 10))}` : `${_fmtDay(from, to)}\u2013${_fmtDay(to, to)}`;
  }
  return `, through ${range}${lag.length ? ` (${lag.join(', ')})` : ''}`;
}

/**
 * lifetimeLine(lifetimeTotal) →
 *   '381,774 streams across 7 services, 10 of 11 tracks, through Oct 4 (YouTube through May 25)' | null
 *
 * The combined all-services cumulative total, with its service count,
 * "N of M tracks" whenever a track has no reading (rule 5) and its
 * data-through date, naming every service whose newest reading is older
 * (rule 1).
 */
export function lifetimeLine(lifetimeTotal) {
  if (!lifetimeTotal || typeof lifetimeTotal.value !== 'number' || !Number.isFinite(lifetimeTotal.value)) return null;
  const noun = lifetimeTotal.value === 1 ? 'stream' : 'streams';
  const t = lifetimeTotal.tracks;
  const tracks = t && Number.isInteger(t.total) && t.total > 0 && t.withReading < t.total
    ? `, ${t.withReading} of ${t.total} tracks` : '';
  return `${_approxLead(lifetimeTotal.platforms)}${_fmtCount(lifetimeTotal.value)} ${noun} ${_servicesPhrase(lifetimeTotal.coverage)}${tracks}${_throughPhrase(lifetimeTotal)}`;
}

// (end mirror)

/**
 * isRoundedServiceKey(key) → isRoundedService under any spelling a stored key
 * may carry: `youtubemusic`, `youtubeMusic`, `youtube_music`, and an account
 * suffix (`youtube_music_2`). The underscore before a letter is folded; a
 * numeric suffix is left to baseStreamingPlatform. (1.9 Plan D Today T11,
 * one helper for Since your last capture and What changed. Outside the
 * mirror: the main module has no twin of it.)
 */
export function isRoundedServiceKey(key) {
  if (key == null) return false;
  const k = String(key && typeof key === 'object' ? key.platform : key);
  if (!k) return false;
  return isRoundedService(k) || isRoundedService(k.replace(/_(?=[a-z])/gi, ''));
}

// ── renderer-only helpers (outside the mirror; the main process has no use) ──

const _key = (x) => (x && typeof x === 'object' ? x.platform || x.platformKey || x.key : x);

/**
 * isRoundedRow(row) → true for a breakdown row that is a rounded service
 * (isRoundedService above, on the row's key), so its lifetime figure, and any
 * sum that includes it, prints "≈". It is true whether or not the row is in
 * the weekly gain: a rounded service is always left out of the gain (D14,
 * 'rounded-counts'), yet its lifetime still shows and is still rounded. A gain
 * sum checks `included` itself. A row labelled "YouTube Music" is one even
 * when the read model filed it under the bare `youtube` key (a lane alias).
 */
export function isRoundedRow(x) {
  if (isRoundedService(_key(x))) return true;
  return !!(x && typeof x === 'object' && x.label === 'YouTube Music');
}

/** The "≈" prefix (thin space after) for a rounded figure, '' otherwise. */
export const APPROX = '≈ ';

/**
 * isScrapeDayPlatform(keyOrRow) → true for a service whose capture time is the
 * day the scrape ran, not the day the data covers (YouTube Music, SoundCloud;
 * docs/RECENTER-2026-10-06.md). Their dates read "read Oct 8", never
 * "through Oct 8". (The release read model files YouTube Music's scraped
 * readings under `youtube` and stamps them source='api'; sourceIsCapture
 * below covers that.)
 */
export function isScrapeDayPlatform(x) {
  const b = baseStreamingPlatform(_key(x));
  return b === 'youtubemusic' || b === 'soundcloud';
}

/**
 * sourceIsCapture(platformKey, source) → true when a stored source='api' is
 * really a browser scrape (YouTube Music under `youtube`/`youtubemusic`,
 * SoundCloud): label it "From capture", never "From API".
 */
export function sourceIsCapture(platformKey, source, label) {
  if (String(source || '').toLowerCase() !== 'api') return false;
  const b = baseStreamingPlatform(platformKey);
  if (b === 'youtubemusic' || b === 'soundcloud') return true;
  // The release read model files YouTube Music's scraped readings under the
  // bare `youtube` key: only a row that says it is YouTube Music counts, so a
  // real YouTube Data API lane stored there is never mislabelled.
  return b === 'youtube' && label === 'YouTube Music';
}

/**
 * lifetimeLineRead(lifetimeTotal) → lifetimeLine, with scrape-day services
 * (YouTube Music, SoundCloud) saying "read <day>": when every service is one,
 * ', read Oct 8'; when mixed, the others keep ', through Oct 3–5' and the
 * scraped ones are named: '(YouTube Music read Oct 8)'.
 */
export function lifetimeLineRead(lt) {
  const line = lifetimeLine(lt);
  if (!line || !lt || !Array.isArray(lt.dataThroughByPlatform)) return line;
  const parts = lt.dataThroughByPlatform.filter((p) => p && p.dataThrough);
  const scrape = parts.filter((p) => isScrapeDayPlatform(p));
  if (!scrape.length) return line;
  const esc = (x) => String(x).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  if (scrape.length === parts.length) {
    // Every service is scrape-day: "read" everywhere, including the lag clause.
    let out = line.replace(', through ', ', read ');
    for (const p of scrape) {
      const name = p.label || p.platform;
      out = out.replace(new RegExp(`${esc(name)}( \\d+ of \\d+ tracks| some tracks)? through `, 'g'), `${name}$1 read `);
    }
    return out;
  }
  const others = parts.filter((p) => !isScrapeDayPlatform(p));
  const rest = lifetimeLine({ ...lt, dataThroughByPlatform: others, dataThroughFrom: others.reduce((m, p) => (!m || p.dataThrough < m ? p.dataThrough : m), null), dataThroughTo: others.reduce((m, p) => (!m || p.dataThrough > m ? p.dataThrough : m), null) });
  const ref = lt.dataThroughTo;
  const named = scrape.map((p) => {
    const lag = trackLag(p);
    return `${p.label || p.platform} read ${_fmtDay(p.dataThrough, ref)}${lag ? `; ${lag.who} last read ${_fmtDay(lag.from, ref)}` : ''}`;
  }).join(', ');
  return rest.endsWith(')') ? `${rest.slice(0, -1)}, ${named})` : `${rest} (${named})`;
}

/** A track-level lag is worth naming from this many days behind its service (the registry's own threshold). */
export const TRACK_LAG_DAYS = 7;

/**
 * trackLag(row) → { from, who } when some of a service's tracks were last read
 * TRACK_LAG_DAYS or more before the service's newest reading (row.lifetimeFrom
 * vs row.dataThrough), else null. `who` is "3 of 10 tracks" when the row
 * carries tracksBehind/tracksRead, else "some tracks".
 */
export function trackLag(row) {
  if (!row || typeof row !== 'object') return null;
  const a = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(row.lifetimeFrom || ''));
  const b = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(row.dataThrough || ''));
  if (!a || !b) return null;
  const d = (m) => Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 86400000;
  if (d(b) - d(a) < TRACK_LAG_DAYS) return null;
  const behind = Number.isInteger(row.tracksBehind) && row.tracksBehind > 0 ? row.tracksBehind : null;
  const of = Number.isInteger(row.tracksRead) && row.tracksRead > 0 ? row.tracksRead : null;
  return { from: row.lifetimeFrom, who: behind && of ? `${behind} of ${of} tracks` : 'some tracks' };
}
