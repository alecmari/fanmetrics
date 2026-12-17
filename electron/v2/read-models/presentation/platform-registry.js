'use strict';

// Streaming platform registry — THE one list of streaming services, their
// labels and their aliases (numbers-17 unit U1, 2026-10-12).
//
// ONE DEFINITION, TWO RUNTIMES. Everything between the mirror markers below is
// mirrored byte-for-byte into renderer/social/adapters/_shared/platform-registry.js
// (only `export` differs), because the renderer cannot `require` a
// main-process module. tests/numbers17-u1-platform-registry.test.js fails when
// one side changes alone — edit BOTH or neither.
//
// Rules (owner ruling 2026-10-12):
//   • `apple` and `applemusic` are ONE platform (canonical key `applemusic`,
//     the key release_metric_points stores);
//   • `youtube` (the video platform) and `youtubemusic` (YouTube Music) are
//     SEPARATE platforms — never fold one into the other;
//   • a multi-account suffix (`spotify_2`) is kept: a second account is a
//     second counter, so folding never merges two accounts.
// Pure: no require, no DB, no clock.

// ── mirror of electron/v2/read-models/presentation/platform-registry.js ─────
// (begin mirror — keep identical)
const STREAMING_PLATFORMS = Object.freeze([
  Object.freeze({ key: 'spotify', label: 'Spotify', aliases: Object.freeze([]) }),
  Object.freeze({ key: 'applemusic', label: 'Apple Music', aliases: Object.freeze(['apple']) }),
  Object.freeze({ key: 'amazon', label: 'Amazon Music', aliases: Object.freeze(['amazonmusic']) }),
  Object.freeze({ key: 'youtubemusic', label: 'YouTube Music', aliases: Object.freeze([]) }),
  Object.freeze({ key: 'youtube', label: 'YouTube', aliases: Object.freeze([]) }),
  Object.freeze({ key: 'pandora', label: 'Pandora', aliases: Object.freeze([]) }),
  Object.freeze({ key: 'soundcloud', label: 'SoundCloud', aliases: Object.freeze([]) }),
]);

const STREAMING_PLATFORM_KEYS = Object.freeze(STREAMING_PLATFORMS.map((p) => p.key));

const STREAMING_ALIASES = Object.freeze(STREAMING_PLATFORMS.reduce((acc, p) => {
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
function foldStreamingPlatform(key) {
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
function baseStreamingPlatform(key) {
  return foldStreamingPlatform(key).replace(/_\d+$/, '');
}

/** isStreamingPlatform(key) → true for a known streaming service (any alias/suffix). */
function isStreamingPlatform(key) {
  return Object.prototype.hasOwnProperty.call(_STREAMING_BY_KEY, baseStreamingPlatform(key));
}

/** sameStreamingPlatform(a, b) → true when two keys name the same counter. */
function sameStreamingPlatform(a, b) {
  const fa = foldStreamingPlatform(a);
  return fa !== '' && fa === foldStreamingPlatform(b);
}

/**
 * streamingPlatformLabel(key) → 'Apple Music', 'Spotify (2)', …
 * Unknown keys are capitalised; '' for an empty key.
 */
function streamingPlatformLabel(key) {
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
function foldStreamingPlatforms(keys) {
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
function streamingPlatformOrder(key) {
  const i = STREAMING_PLATFORM_KEYS.indexOf(baseStreamingPlatform(key));
  return i < 0 ? STREAMING_PLATFORM_KEYS.length : i;
}

// Services whose counts are rounded at the source (YouTube Music shows "1.2K"
// style figures), so any figure built on them is approximate.
const _ROUNDED_SERVICES = Object.freeze({ youtubemusic: true });

/** isRoundedService(key) → true for a service whose counts are rounded (YouTube Music; any alias/suffix). */
function isRoundedService(key) {
  return Object.prototype.hasOwnProperty.call(_ROUNDED_SERVICES, baseStreamingPlatform(key));
}

// One spelling of the rounded-figure lead ("≈" + thin space) for every surface.
const APPROX_LEAD = '\u2248\u2009';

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
function combinedLine(combined) {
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
function lifetimeLine(lifetimeTotal) {
  if (!lifetimeTotal || typeof lifetimeTotal.value !== 'number' || !Number.isFinite(lifetimeTotal.value)) return null;
  const noun = lifetimeTotal.value === 1 ? 'stream' : 'streams';
  const t = lifetimeTotal.tracks;
  const tracks = t && Number.isInteger(t.total) && t.total > 0 && t.withReading < t.total
    ? `, ${t.withReading} of ${t.total} tracks` : '';
  return `${_approxLead(lifetimeTotal.platforms)}${_fmtCount(lifetimeTotal.value)} ${noun} ${_servicesPhrase(lifetimeTotal.coverage)}${tracks}${_throughPhrase(lifetimeTotal)}`;
}

// (end mirror)

// ── For-Artists services (main process only; NOT part of the renderer mirror) ─
// THE one main-process list of services with a for-Artists dashboard, whose
// audience is read as listeners, not followers (1.9 Plan E N3). reach.js, the
// trends read model and the freshness board ask isForArtistsService; none keeps
// its own copy. The one exception is audience-change.js: it still keeps a
// private list, and moves to this one in Plan D together with its renderer
// copy (Plan E, Task 4 ruling). Keys are canonical registry
// keys: `apple`/`amazonmusic` and `_N` suffixes fold through
// baseStreamingPlatform. SoundCloud and YouTube are follower/subscriber
// services and deliberately not here.
const FOR_ARTISTS_SERVICE_KEYS = Object.freeze(['spotify', 'applemusic', 'amazon', 'pandora']);
const _FOR_ARTISTS_SET = new Set(FOR_ARTISTS_SERVICE_KEYS);

/** isForArtistsService(key) → true for a for-Artists service (any alias/suffix/case). */
function isForArtistsService(key) {
  return _FOR_ARTISTS_SET.has(baseStreamingPlatform(key));
}

// ── Metric-row key fold (main process only; NOT part of the renderer mirror) ─
// THE one fold every read of release_metric_points goes through (numbers-17
// F-U2, owner ruling 2026-10-12): discography, stream-lift, the weekly brief,
// the deck and sheets-sync all call foldMetricPlatformKeys, so one release
// never counts a YouTube lane twice on one surface and once on another.
//
// 1. registry fold: `apple` → `applemusic`, multi-account suffix kept;
// 2. YouTube LINEAGE (conditional): `youtube` (video) and `youtubemusic` are
//    SEPARATE services, EXCEPT when, per (release, account suffix), the
//    `youtube` lane's NEWEST stream reading is strictly before the
//    `youtubemusic` lane's FIRST stream reading. That is a handoff — the
//    workbook import wrote YouTube Music counts under `youtube` (Elias Thorne:
//    10 releases, ending May 25 2026) and the API continues the SAME counts
//    under `youtubemusic` from Jun 1 — so the older rows are relabelled
//    `youtubemusic` and the lane is ONE counter. Two lanes read at the same
//    time are two services and stay apart (folding them would let a running
//    max invent a gain and swallow one service's lifetime). With no stream
//    reading on either side there is no evidence of a handoff: nothing folds.
// Rows are never rewritten in the DB; the array is updated in place (changed
// rows are replaced by copies) and returned.
const _YT_RE = /^(youtube|youtubemusic)(_\d+)?$/;

function _ytLineageKey(row, suffix) {
  return `${row.release_id == null ? '' : row.release_id}\u0000${suffix}`;
}

// Value-continuity guard: a handoff also needs the counts to CARRY ON. The
// first youtubemusic reading must sit between YT_HANDOFF_MIN × and
// YT_HANDOFF_MAX × the last youtube reading (the fixture's real handoffs are
// 1.0× and ~1.3×). A video lane that simply stopped being read, followed by a
// much smaller YouTube Music counter, is two services: folding would silently
// drop the video's lifetime from the total.
const YT_HANDOFF_MIN = 0.9;
const YT_HANDOFF_MAX = 2;

// opts.handoffs (array, optional) receives one entry per fold:
//   { release_id, suffix, from: 'youtube', to: 'youtubemusic', lastDay, firstDay, lastValue, firstValue }
function foldMetricPlatformKeys(rows, opts) {
  if (!Array.isArray(rows)) return rows;
  const handoffsOut = opts && Array.isArray(opts.handoffs) ? opts.handoffs : null;
  const ytNewest = new Map();   // (release, suffix) → { at, value } newest `youtube` stream reading
  const ytmFirst = new Map();   // (release, suffix) → { at, value } first `youtubemusic` stream reading
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const pk = r && r.platform_key;
    if (pk == null) continue;
    const folded = foldStreamingPlatform(pk);
    if (folded && folded !== pk) rows[i] = { ...r, platform_key: folded };
    const m = _YT_RE.exec(folded || '');
    if (!m) continue;
    if (r.streams == null || r.captured_at == null) continue;
    const at = String(r.captured_at);
    const key = _ytLineageKey(r, m[2] || '');
    if (m[1] === 'youtubemusic') {
      const cur = ytmFirst.get(key);
      if (cur === undefined || at < cur.at) ytmFirst.set(key, { at, value: Number(r.streams) });
    } else {
      const cur = ytNewest.get(key);
      if (cur === undefined || at > cur.at) ytNewest.set(key, { at, value: Number(r.streams) });
    }
  }
  if (!ytNewest.size || !ytmFirst.size) return rows;
  const handoff = new Set();
  for (const [key, newest] of ytNewest) {
    const first = ytmFirst.get(key);
    if (first === undefined || !(newest.at < first.at)) continue;
    const ratio = newest.value > 0 ? first.value / newest.value : null;
    if (ratio !== null && !(ratio >= YT_HANDOFF_MIN && ratio <= YT_HANDOFF_MAX)) continue;
    handoff.add(key);
    if (handoffsOut) {
      const [release_id, suffix] = key.split('\u0000');
      handoffsOut.push({ release_id, suffix, from: 'youtube', to: 'youtubemusic', lastDay: newest.at.slice(0, 10), firstDay: first.at.slice(0, 10), lastValue: newest.value, firstValue: first.value });
    }
  }
  if (!handoff.size) return rows;
  for (let i = 0; i < rows.length; i++) {
    const r = rows[i];
    const m = _YT_RE.exec((r && r.platform_key) || '');
    if (!m || m[1] !== 'youtube') continue;
    if (handoff.has(_ytLineageKey(r, m[2] || ''))) {
      rows[i] = { ...r, platform_key: `youtubemusic${m[2] || ''}` };
    }
  }
  return rows;
}

module.exports = {
  STREAMING_PLATFORMS,
  STREAMING_PLATFORM_KEYS,
  STREAMING_ALIASES,
  foldStreamingPlatform,
  baseStreamingPlatform,
  isStreamingPlatform,
  isRoundedService,
  sameStreamingPlatform,
  streamingPlatformLabel,
  foldStreamingPlatforms,
  streamingPlatformOrder,
  combinedLine,
  lifetimeLine,
  foldMetricPlatformKeys,
  APPROX_LEAD,
  FOR_ARTISTS_SERVICE_KEYS,
  isForArtistsService,
};
