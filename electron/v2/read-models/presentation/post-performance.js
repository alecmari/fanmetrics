'use strict';

// presentation/post-performance.js — THE post "vs usual" rule (optimize-16
// wave 1a, unit 0.14, 2026-09-25). DESIGN-1.6 §4.6.
//
// OWNER DEFECT. Three screens said three different things about one post: Ask
// and the report cover called the Instagram Voice reel "best against usual" at
// ×217 (latest views over the median of the latest views of recent reels, so
// the ages differ), Content led the same creative with Facebook ×357 (a
// same-age comparison), and a card took the best of four placements. This file
// is the one answer. Content (2.2), Today (2.1), Reports (2.8), Roster (2.10)
// and Ask take the ratio, its basis and its words from here, and
// electron/v2/report/outlier-rule.js counts and ranks with it.
//
// THE RULE (PERF_RULE below holds every constant).
//   * One upload is judged against the SAME account connection (platform_key),
//     the same post category (reel / video / post, post-type-category.js; an
//     Instagram 'video' with a /reel/ permalink is a reel, HARD-017), published
//     in the 90 days before it (its Central publish day − 90 … − 1). This is
//     the NAMED WINDOW, and every baseline states it and its size.
//   * METRIC: views where the platform reports views for that category;
//     otherwise likes, labelled "likes (Instagram doesn't report views for
//     photos)". A stored 0 views is a failed read, never a figure
//     (_metric-capability.js). Likes held at 0 for 10+ captures are "possibly
//     hidden" and are neither a figure nor a peer.
//   * THE FIGURE is the upload's latest measured value at or before `asOf`.
//     Its AGE is the time from publish to that capture.
//   * BASELINE 1, SAME AGE: each peer's measured value nearest to that age,
//     within ±35 % or ±2 days (whichever is wider), plus 1 day when either
//     publish date is only known to the day. Needs ≥ 5 peers. Values come from
//     post_metric_points and never from a capture after the figure's.
//   * BASELINE 2, AGES DIFFER: otherwise the median of the peers' latest
//     figures (≥ 5), labelled "ages differ", drawn muted with ≈, ranked after
//     every same-age ratio. It is never presented as same-age.
//   * NO BASELINE: otherwise nothing. The badge is hidden and `reasonText`
//     says why (the post page prints it).
//   * The ratio is figure / its own median — "ratios use their own base". Two
//     uploads of one post are never added, and a ratio is never taken of a
//     figure against another upload's baseline.
//   * LEAD UPLOAD and BEST VS USUAL are TWO fields of a grouped post
//     (orchestrator ruling (c), 2026-09-25 w1ai):
//       - `lead` is the fixed upload whose figures head the card: the one with
//         the LARGEST single-platform figure (views where any upload has
//         views, else likes; ties → earliest published, then lower id), the
//         same rule as Content's card figure (screens/content/posts.js
//         peakFigure). It is chosen by its figure, never by which ratio looks
//         best. The badge (`badge` / `leadBadge`) is ITS ratio. Voice clip:
//         Instagram, 4,221,780 views, "≈ 217×" ages differ.
//       - `best` is the upload with the highest SAME-AGE ratio (`bestBadge`),
//         and `bestText` says "best: Facebook 485×" when it is not the lead.
//     `first` is the earliest published upload (the card's first date). This
//     replaces DESIGN-1.6 §4.6's "lead = the earliest published upload", which
//     made Facebook (day-only Sep 14) head the Voice card while §5.3 line 804
//     heads it with Instagram's figure.
//   * "Best post" anywhere = the highest same-age ratio.
//   * PRINTED MULTIPLIER (ruling (b)): whole numbers under 1,000 ("485×",
//     never rounded to two significant figures, "490×"); two significant
//     figures under 10 ("3.4×", "0.30×"; a 1.6× is never shown as "2×", the
//     outlier line); "<0.01×" under 0.01; the format kernel's compact ladder
//     from 1,000 ("1.2K×"). multiplierText() is the one formatter for every
//     multiplier this module prints (chip, words, display, compact, bestText),
//     so the chip and its sentence never disagree. ratioText() stays the exact
//     mirror of passport-format fmtRatio (ruling (d)) for prose elsewhere.
//
// THE FIGURE THE DATA SUPPORTS WINS OVER THE MOCK (orchestrator ruling (a),
// 2026-09-25 w1ai). DESIGN-1.6 §4.6 prints the Facebook Voice upload as "357×
// usual (usual ≈ 1,380 at 7 days)". That number only comes out if the ±1 day
// for day-only dates is dropped: 5 peers, median 1,380. Applying the rule as
// §4.6 itself states it (Facebook's date is Central midnight, day-only, so the
// tolerance is ±3.45 days, not ±2.45) brings in three more videos (452, 283,
// 184 views): 8 peers, median 1,015.5, 492,630 / 1,015.5 = 485.1 → "485×".
// The rule is kept (PERF_RULE.impreciseExtraDays = 1); the spec example is the
// thing to correct (see the w1ai integrator A report's spec-correction note).
//   * "Needs attention" = the post's best measured upload is under half of its
//     usual.
//   * PUBLISH PRECISION. A bare date, UTC midnight or Central midnight is known
//     only to the day ('day'); a timestamp with a millisecond fraction was worked
//     back from a relative label such as "5d" ('estimated': only Facebook writes
//     these, the scraper subtracts from its clock). Neither is given invented
//     precision: its age is counted in whole Central days ("at 7 days", or "on
//     its first day"), never in hours.
//
// Pure functions plus one read-only loader (loadPostPerformance) that takes the
// db handle it is given. Nothing here writes, schedules or collects.

const { classifyPostType } = require('../../db/helpers/post-type-category');
const { reportPlatformLabel } = require('../../report/platform-labels');

const PERF_RULE = Object.freeze({
  version: 1,
  windowDays: 90,
  minPeers: 5,
  ageTolFraction: 0.35,
  ageTolMinDays: 2,
  impreciseExtraDays: 1,
  needsAttentionBelow: 0.5,
  outlierMultiple: 2,
  hiddenLikesCaptures: 10,
});

const BASIS = Object.freeze({ SAME_AGE: 'same_age', AGES_DIFFER: 'ages_differ', NONE: 'none' });

const DAY_MS = 86400000;
const DAY_TZ = 'America/Chicago';
const THIN = '\u2009';
const EN_DASH = '\u2013';
const APPROX = '\u2248';
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

// Platforms (base) whose static posts never report a view count. Evidence
// (clone, 2026-09-25): instagram/image 1,674 metric points, not one view > 0;
// facebook/post 1,325, not one view > 0 (see _metric-capability.js).
const VIEWLESS_STATIC = Object.freeze({
  instagram: 'photos',
  facebook: 'photos and text posts',
});
// Base platforms with no per-post view metric at all.
const NO_VIEWS = new Set(['bluesky']);
// Streaming catalogs are releases, not posts: no "vs usual" here.
const CATALOG = new Set(['spotify', 'youtubemusic']);

// ── small helpers ────────────────────────────────────────────────────────────

function _num(v) {
  if (v == null || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

let _dtfCache = null;
function _ct(ms) {
  if (!_dtfCache) {
    _dtfCache = new Intl.DateTimeFormat('en-US', {
      timeZone: DAY_TZ, year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
  }
  const o = {};
  for (const p of _dtfCache.formatToParts(new Date(ms))) o[p.type] = p.value;
  return { y: +o.year, m: +o.month, d: +o.day, hh: +o.hour % 24, mm: +o.minute, ss: +o.second };
}

function _dayStr(y, m, d) {
  return y + '-' + String(m).padStart(2, '0') + '-' + String(d).padStart(2, '0');
}

function _dayNum(day) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(day || ''));
  if (!m) return null;
  return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / DAY_MS);
}

function _numDay(n) {
  return new Date(n * DAY_MS).toISOString().slice(0, 10);
}

function _instant(v) {
  if (v == null || v === '') return null;
  const t = Date.parse(String(v).replace(' ', 'T'));
  return Number.isFinite(t) ? t : null;
}

/** captureDay(capturedAt) → the Central calendar day of a capture instant. */
const _capDayCache = new Map();
function captureDay(capturedAt) {
  const t = typeof capturedAt === 'number' ? (Number.isFinite(capturedAt) ? capturedAt : null) : _instant(capturedAt);
  if (t == null) return null;
  // Central offsets are whole hours: the day is fixed within a UTC hour.
  const hourKey = Math.floor(t / 3600000);
  if (_capDayCache.has(hourKey)) return _capDayCache.get(hourKey);
  const c = _ct(t);
  const day = _dayStr(c.y, c.m, c.d);
  if (_capDayCache.size > 50000) _capDayCache.clear();
  _capDayCache.set(hourKey, day);
  return day;
}

// ── publish precision ────────────────────────────────────────────────────────

/**
 * publishInfo(publishedAt) → { day, ms, precision } | null.
 *   precision 'exact'     a real timestamp: age is measured in hours and days;
 *             'day'       a bare date, UTC midnight or Central midnight;
 *             'estimated' a timestamp with a millisecond fraction, worked back
 *                         from a relative label ("5d") by the scraper.
 * `day` is the Central calendar day (a bare date is kept as written). `ms` is
 * null unless precision is 'exact' or 'estimated'.
 */
const _pubCache = new Map();
function publishInfo(publishedAt) {
  if (publishedAt == null) return null;
  const s = String(publishedAt).trim();
  if (!s) return null;
  if (_pubCache.has(s)) {
    const hit = _pubCache.get(s);
    return hit && { ...hit };
  }
  const info = _publishInfo(s);
  if (_pubCache.size > 50000) _pubCache.clear();
  _pubCache.set(s, info);
  return info && { ...info };
}

function _publishInfo(s) {
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) {
    return _dayNum(s) == null ? null : { day: s, ms: null, precision: 'day' };
  }
  const ms = _instant(s);
  if (ms == null) return null;
  if (/T00:00(:00(\.0+)?)?(Z|[+-]00:?00)$/.test(s)) {
    return { day: s.slice(0, 10), ms: null, precision: 'day' };
  }
  const c = _ct(ms);
  const day = _dayStr(c.y, c.m, c.d);
  if (ms % 1000 !== 0) return { day, ms, precision: 'estimated' };
  if (c.hh === 0 && c.mm === 0 && c.ss === 0) return { day, ms: null, precision: 'day' };
  return { day, ms, precision: 'exact' };
}

/**
 * ageAt(pub, capturedAt) → { days, whole, precision } | null. capturedAt is
 * an ISO instant or epoch milliseconds.
 * Exact publish: fractional days between the instants. Otherwise whole Central
 * days from the publish day to the capture day (0 = captured the day it was
 * published). A capture before the publish is not an age (null), except under
 * a day of clock slop on an exact time, which reads as 0.
 */
function ageAt(pub, capturedAt) {
  if (!pub) return null;
  const cap = typeof capturedAt === 'number' ? (Number.isFinite(capturedAt) ? capturedAt : null) : _instant(capturedAt);
  if (cap == null) return null;
  if (pub.precision === 'exact') {
    const days = (cap - pub.ms) / DAY_MS;
    if (days < -1) return null;
    return { days: Math.max(0, days), whole: false, precision: 'exact' };
  }
  const days = _dayNum(captureDay(cap)) - _dayNum(pub.day);
  if (!Number.isFinite(days) || days < 0) return null;
  return { days, whole: true, precision: pub.precision };
}

/** ageWords(age) → "at 7 days" · "at 14 hours" · "on its first day"; null when unknown. */
function ageWords(age) {
  if (!age || !Number.isFinite(age.days)) return null;
  if (age.whole) {
    if (age.days === 0) return 'on its first day';
    return age.days === 1 ? 'at 1 day' : `at ${age.days} days`;
  }
  if (age.days < 1) {
    const h = Math.max(1, Math.round(age.days * 24));
    return h === 1 ? 'at 1 hour' : `at ${h} hours`;
  }
  const d = Math.round(age.days);
  return d === 1 ? 'at 1 day' : `at ${d} days`;
}

// ── type and metric ─────────────────────────────────────────────────────────

function _base(post) {
  const b = String((post && (post.basePlatform ?? post.base_platform ?? post.platform)) || '').toLowerCase();
  return b.replace(/_\d+$/, '');
}

function _connection(post) {
  return String((post && (post.platform ?? post.platform_key ?? post.basePlatform ?? post.base_platform)) || '').toLowerCase();
}

/**
 * categoryOf(post) → 'reel' | 'video' | 'post' | 'track' | null.
 * post-type-category.js, plus HARD-017: Instagram writes reels as 'video'
 * (media_type VIDEO), so an Instagram video with a /reel/ permalink is a reel.
 */
const _catCache = new WeakMap();
function categoryOf(post) {
  if (post && typeof post === 'object' && _catCache.has(post)) return _catCache.get(post);
  const cat = _categoryOf(post);
  if (post && typeof post === 'object') _catCache.set(post, cat);
  return cat;
}

function _categoryOf(post) {
  const base = _base(post);
  if (!base) return null;
  const type = post && (post.postType ?? post.post_type);
  let cat = classifyPostType(base, type);
  const url = String((post && post.url) || '');
  if (base === 'instagram' && cat === 'video' && /\/reels?\//.test(url)) cat = 'reel';
  return cat;
}

const TYPE_WORDS = {
  reel: { instagram: ['reel', 'reels'], facebook: ['reel', 'reels'], youtube: ['Short', 'Shorts'], tiktok: ['video', 'videos'], twitch: ['clip', 'clips'] },
  video: {},
  post: { instagram: ['photo', 'photos'] },
};
const TYPE_DEFAULT = { reel: ['short video', 'short videos'], video: ['video', 'videos'], post: ['post', 'posts'], track: ['track', 'tracks'] };

/** typeWord(base, category, n) → "reel" · "reels" · "Shorts" · "photos" … */
function typeWord(base, category, n = 1) {
  const w = (TYPE_WORDS[category] && TYPE_WORDS[category][base]) || TYPE_DEFAULT[category] || ['post', 'posts'];
  return n === 1 ? w[0] : w[1];
}

/**
 * metricFor(post) → { key: 'views' | 'likes', noun, label, note } | null.
 * null for a streaming-catalog row (a release is not a post).
 */
function metricFor(post) {
  const base = _base(post);
  const cat = categoryOf(post);
  if (!base || !cat || cat === 'track' || CATALOG.has(base)) return null;
  const platform = reportPlatformLabel(base);
  if (NO_VIEWS.has(base)) {
    return { key: 'likes', noun: 'likes', label: `likes (${platform} doesn't report views)`, note: `${platform} doesn't report views` };
  }
  if (cat === 'post' && VIEWLESS_STATIC[base]) {
    const what = VIEWLESS_STATIC[base];
    return { key: 'likes', noun: 'likes', label: `likes (${platform} doesn't report views for ${what})`, note: `${platform} doesn't report views for ${what}` };
  }
  return { key: 'views', noun: 'views', label: 'views', note: null };
}

// A metric point's measured value for `metric`, or null (never 0 for views).
function _measured(point, metricKey) {
  if (!point) return null;
  const v = _num(point[metricKey]);
  if (v == null) return null;
  if (metricKey === 'views') return v > 0 ? v : null;
  return v >= 0 ? v : null;
}

// Likes held at 0 over ≥ 10 captures with never a positive value: possibly
// hidden by the account (DESIGN-1.6 §4.2) — neither a figure nor a peer.
function _likesHidden(points) {
  let zeros = 0;
  for (const p of points) {
    const v = _num(p && p.likes);
    if (v == null) continue;
    if (v > 0) return false;
    zeros += 1;
  }
  return zeros >= PERF_RULE.hiddenLikesCaptures;
}

// Parsed, time-sorted points per upload object, memoised: one loader read
// judges every upload against the same peers.
const _ptsCache = new WeakMap();
function _points(post) {
  if (post && typeof post === 'object' && _ptsCache.has(post)) {
    const hit = _ptsCache.get(post);
    if (hit.src === post.points) return hit.list;
  }
  const list = Array.isArray(post && post.points) ? post.points : [];
  const parsed = list
    .map((p) => ({ ...p, _t: _instant(p && (p.capturedAt ?? p.captured_at)) }))
    .filter((p) => p._t != null)
    .sort((a, b) => a._t - b._t);
  if (post && typeof post === 'object') _ptsCache.set(post, { src: post.points, list: parsed });
  return parsed;
}

function _median(values) {
  if (!values.length) return null;
  const v = values.slice().sort((a, b) => a - b);
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

/**
 * figureOf(post, metric, { asOfMs }) → { value, capturedAt, age } | null.
 * The latest measured value at or before asOf.
 */
function figureOf(post, metric, opts = {}) {
  if (!metric) return null;
  const pts = _points(post);
  if (metric.key === 'likes' && _likesHidden(pts)) return null;
  const cap = _num(opts.asOfMs);
  for (let i = pts.length - 1; i >= 0; i -= 1) {
    const p = pts[i];
    if (cap != null && p._t > cap) continue;
    const v = _measured(p, metric.key);
    if (v == null) continue;
    const capturedAt = new Date(p._t).toISOString();
    return { value: v, capturedAt, date: captureDay(capturedAt), age: ageAt(publishInfo(post.publishedAt ?? post.published_at), capturedAt) };
  }
  return null;
}

/** ageTolerance(targetAgeDays, imprecise) → the ± days a peer's age may differ. */
function ageTolerance(ageDays, imprecise) {
  const base = Math.max(PERF_RULE.ageTolFraction * ageDays, PERF_RULE.ageTolMinDays);
  return base + (imprecise ? PERF_RULE.impreciseExtraDays : 0);
}

// ── words ────────────────────────────────────────────────────────────────────

function _grouped(n) {
  return Math.round(n).toLocaleString('en-US');
}

// "about half" / "about a third" / "about a quarter" for a near-simple
// fraction (fmtRatio's words), else null.
function _fractionWords(n) {
  if (!(n > 0 && n < 1)) return null;
  if (n >= 0.45 && n <= 0.55) return 'about half';
  if (n >= 0.31 && n <= 0.36) return 'about a third';
  if (n >= 0.23 && n <= 0.27) return 'about a quarter';
  return null;
}

/**
 * ratioText(r) → passport-format fmtRatio(r), EXACTLY (orchestrator ruling
 * (d), 2026-09-25 w1ai): two significant figures ("490×", "3.0×", "0.30×"),
 * "about half" / "about a third" / "about a quarter", "0×", and "<0.01×" under
 * 0.01 (it used to leak exponent notation, "1e-7×"). null where fmtRatio would
 * print its absent mark. This module's own chip and sentences use
 * multiplierText() instead (ruling (b)).
 */
function ratioText(r) {
  const n = _num(r);
  if (n == null || n < 0) return null;
  const words = _fractionWords(n);
  if (words) return words;
  if (n === 0) return '0×';
  if (n < 0.01) return '<0.01×';
  const p = n.toPrecision(2);
  const v = Number(p);
  if (v >= 100) return _grouped(v) + '×';
  // toPrecision never uses exponent notation for 0.01 ≤ n < 100.
  return p + '×';
}

// The format kernel's compact ladder (passport-format _compactCore) for a
// non-negative number ≥ 1,000: one decimal at K, two at M and B, trailing
// fractional zeros trimmed; each rung starts where the one below would round
// up to 1000 of itself.
function _compact(v) {
  const trim = (s) => (s.indexOf('.') < 0 ? s : s.replace(/0+$/, '').replace(/\.$/, ''));
  if (v >= 999_995_000) return trim((v / 1_000_000_000).toFixed(v % 1_000_000_000 === 0 ? 0 : 2)) + 'B';
  if (v >= 999_950) return trim((v / 1_000_000).toFixed(v % 1_000_000 === 0 ? 0 : 2)) + 'M';
  return trim((v / 1_000).toFixed(v % 1_000 === 0 ? 0 : 1)) + 'K';
}

/**
 * multiplierText(r) → the multiplier this module prints (ruling (b)):
 *   0            "0×"
 *   under 0.01   "<0.01×"
 *   under 10     two significant figures: "0.30×", "1.6×", "3.0×", "9.3×"
 *   10 – 999     a whole number: "35×", "217×", "485×" (never "490×")
 *   1,000 +      the kernel's compact form: "1.2K×", "12.3K×", "1M×"
 * Never the "about half" words — those are the sentence's, not the chip's.
 */
function multiplierText(r) {
  const n = _num(r);
  if (n == null || n < 0) return null;
  if (n === 0) return '0×';
  if (n < 0.01) return '<0.01×';
  if (n < 10) {
    const p = n.toPrecision(2);
    if (Number(p) < 10) return p + '×';
  }
  const whole = Math.round(n);
  if (whole < 1000) return String(whole) + '×';
  return _compact(n) + '×';
}

// "485× usual" · "about half of usual" · "30% of usual" · "under 1% of usual"
// · "0% of usual". A multiple under 1 is spoken as a share, never "0×".
function _multipleOfUsual(r) {
  const n = _num(r);
  if (n == null || n < 0) return null;
  if (n >= 1) return `${multiplierText(n)} usual`;
  const words = _fractionWords(n);
  if (words) return `${words} of usual`;
  if (n === 0) return '0% of usual';
  if (n < 0.01) return 'under 1% of usual';
  return `${Number((n * 100).toPrecision(2))}% of usual`;
}

function _fmtDay(day, refYear) {
  const n = _dayNum(day);
  if (n == null) return null;
  const [y, m, d] = day.split('-').map(Number);
  return MONTHS[m - 1] + ' ' + d + (refYear != null && y !== refYear ? ', ' + y : '');
}

// passport-format fmtWindow's shape: "Jun 16 – Sep 13" (thin-spaced en dash),
// "Sep 1–20" inside one month.
function _fmtWindow(from, to, refYear) {
  const a = _dayNum(from);
  const b = _dayNum(to);
  if (a == null || b == null || a > b) return null;
  if (a === b) return _fmtDay(to, refYear);
  const [ya, ma, da] = from.split('-').map(Number);
  const [yb, mb, db] = to.split('-').map(Number);
  const endYear = refYear != null && yb !== refYear ? ', ' + yb : '';
  if (ya !== yb) return MONTHS[ma - 1] + ' ' + da + ', ' + ya + THIN + EN_DASH + THIN + MONTHS[mb - 1] + ' ' + db + endYear;
  if (ma === mb) return MONTHS[ma - 1] + ' ' + da + EN_DASH + db + endYear;
  return MONTHS[ma - 1] + ' ' + da + THIN + EN_DASH + THIN + MONTHS[mb - 1] + ' ' + db + endYear;
}

function _ageRangeWords(lo, hi, whole) {
  const f = (d) => (whole ? d : Math.round(d));
  const a = f(lo);
  const b = f(hi);
  if (a === b) return a === 1 ? '1 day old' : `${a} days old`;
  return `${a}${EN_DASH}${b} days old`;
}

/**
 * wordsFor(result, { refYear }) → every printed phrase for one upload, or
 * { badge: null, reasonText } when there is no baseline. The base is always
 * printed beside a multiple.
 */
function wordsFor(r, opts = {}) {
  const refYear = opts.refYear != null ? Number(opts.refYear)
    : (r && r.figure && r.figure.date ? Number(r.figure.date.slice(0, 4)) : null);
  if (!r || r.basis === BASIS.NONE || r.ratio == null) {
    return { badge: null, ratio: null, usual: null, display: null, compact: null, basisText: null, reasonText: r ? r.reasonText : null };
  }
  const b = r.baseline;
  const noun = r.metric.noun;
  const plural = typeWord(r.basePlatform, r.category, b.n);
  const platform = reportPlatformLabel(r.basePlatform);
  const win = _fmtWindow(b.window.from, b.window.to, refYear);
  const sameAge = r.basis === BASIS.SAME_AGE;
  const mult = _multipleOfUsual(r.ratio);
  // The multiplier as printed everywhere below (ruling (b), multiplierText):
  // the chip, its spoken words, the display line, the compact line and the
  // group's bestText all carry the SAME number ("485×").
  const ratio = multiplierText(r.ratio);
  const usualN = `${APPROX}${THIN}${_grouped(b.median)} ${noun}`;
  const at = sameAge ? ageWords(r.figure.age) : null;
  const usual = sameAge ? `usual ${usualN}${at ? ' ' + at : ''}` : `usual ${usualN}, ages differ`;
  // "about a third of usual" already says it is approximate: no second ≈.
  const approxMark = (t) => (/^about /.test(t) ? t : `${APPROX}${THIN}${t}`);
  // The card chip (DESIGN-1.6 line 802) shows the multiplier only ("485×"),
  // muted below 0.5× and always muted for "ages differ". `words` is the
  // spoken form for aria-label and tooltips ("485× usual").
  // (Changed 2026-09-25 optimize-16 w1a fix round: text was "357× usual" and
  // a same-age 0.3× was drawn at full strength.)
  const chip = ratio;
  const weak = r.ratio < PERF_RULE.needsAttentionBelow;
  const badge = sameAge
    ? { text: chip, words: mult, muted: weak, weak, approx: false, label: null }
    : { text: `${APPROX}${THIN}${chip}`, words: approxMark(mult), muted: true, weak, approx: true, label: 'ages differ' };
  const short = r.ratio >= 1 ? ratio : mult;
  const basisText = sameAge
    ? `Median of ${b.n} ${platform} ${plural} published ${win}, each read at ${_ageRangeWords(b.ageRange.lo, b.ageRange.hi, b.ageRange.whole)}.`
    : `Median of the latest figures of ${b.n} ${platform} ${plural} published ${win}. Their ages differ from this ${typeWord(r.basePlatform, r.category, 1)}'s.`;
  return {
    badge,
    ratio,
    usual,
    display: `${badge.words} (${usual})`,
    compact: `${sameAge ? short : approxMark(short)} · ${b.n} ${plural}, ${sameAge ? 'same age' : 'ages differ'}`,
    basisText,
    metricLabel: r.metric.label,
    reasonText: null,
  };
}

// ── the rule ─────────────────────────────────────────────────────────────────

function _none(out, reason, reasonText) {
  out.basis = BASIS.NONE;
  out.ratio = null;
  out.baseline = null;
  out.reason = reason;
  out.reasonText = reasonText;
  out.words = wordsFor(out);
  return out;
}

/**
 * postPerformance(post, peers, opts) → one upload's "vs usual".
 *   post / peers: { id, platform (connection key), basePlatform, postType, url,
 *     publishedAt, deletedAt?, points: [{ capturedAt, views, likes }] }
 *   `peers` is the same account's uploads (any platform, any date: this
 *   function applies the connection, category and window filters itself).
 *   opts.asOf — ISO instant or YYYY-MM-DD: no capture after it is read
 *   (a day means the exact end of that Central day, endOfCentralDay()).
 *
 * → { postId, platform, basePlatform, category, typeWord, metric, publish,
 *     figure, basis, ratio, baseline, reason, reasonText, words }
 *   baseline = { kind, median, n, peersInWindow, window: { from, to, days },
 *     ageRange?: { lo, hi, whole }, tolerance?, range: { lo, hi } }
 */
function postPerformance(post, peers, opts = {}) {
  const base = _base(post);
  const connection = _connection(post);
  const category = categoryOf(post);
  const metric = metricFor(post);
  const publish = publishInfo(post && (post.publishedAt ?? post.published_at));
  const out = {
    postId: post && post.id != null ? post.id : null,
    platform: connection || null,
    basePlatform: base || null,
    category: category || null,
    typeWord: category ? typeWord(base, category, 1) : null,
    metric,
    publish,
    figure: null,
    basis: BASIS.NONE,
    ratio: null,
    baseline: null,
    reason: null,
    reasonText: null,
    words: null,
    rule: PERF_RULE.version,
  };
  const platformName = reportPlatformLabel(base);
  if (!metric) return _none(out, 'not_a_post', 'No baseline: a release on a streaming service is not compared as a post.');
  if (!publish) return _none(out, 'undated', 'No baseline: the publish date was not captured, so the post has no age or window.');

  const asOfMs = _asOfMs(opts.asOf);
  const figure = figureOf(post, metric, { asOfMs });
  if (figure && !figure.age) {
    return _none(out, 'no_age', 'No baseline: the capture is dated before the publish date, so the post has no age to compare.');
  }
  if (!figure) {
    const why = metric.key === 'likes' && _likesHidden(_points(post))
      ? 'No baseline: likes read 0 on every capture, so they may be hidden.'
      : `No baseline: no ${metric.noun} were captured for this ${out.typeWord} yet.`;
    return _none(out, 'no_figure', why);
  }
  out.figure = figure;

  const pubDayN = _dayNum(publish.day);
  const winFrom = pubDayN - PERF_RULE.windowDays;
  const winTo = pubDayN - 1;
  const window = { from: _numDay(winFrom), to: _numDay(winTo), days: PERF_RULE.windowDays };
  const capMs = _instant(figure.capturedAt);

  const inWindow = [];
  for (const q of (Array.isArray(peers) ? peers : [])) {
    if (!q || (q.id != null && q.id === out.postId)) continue;
    if (q.deletedAt || q.deleted_at) continue;
    if (_connection(q) !== connection) continue;
    if (categoryOf(q) !== category) continue;
    const qp = publishInfo(q.publishedAt ?? q.published_at);
    if (!qp) continue;
    const qd = _dayNum(qp.day);
    if (qd < winFrom || qd > winTo) continue;
    inWindow.push({ q, qp });
  }

  // 1 · same age.
  const tAge = figure.age.days;
  const tImprecise = publish.precision !== 'exact';
  const sameAge = [];
  const latest = [];
  for (const { q, qp } of inWindow) {
    const pts = _points(q);
    if (metric.key === 'likes' && _likesHidden(pts)) continue;
    const imprecise = tImprecise || qp.precision !== 'exact';
    const tol = ageTolerance(tAge, imprecise);
    let best = null;
    let last = null;
    for (const p of pts) {
      if (p._t > capMs) continue;
      const v = _measured(p, metric.key);
      if (v == null) continue;
      last = { value: v, t: p._t };
      const a = ageAt(qp, p._t);
      if (!a) continue;
      const diff = Math.abs(a.days - tAge);
      if (diff > tol) continue;
      if (!best || diff < best.diff) best = { value: v, age: a.days, diff, whole: a.whole };
    }
    if (best) sameAge.push({ postId: q.id, ...best });
    if (last) latest.push({ postId: q.id, value: last.value });
  }

  const min = PERF_RULE.minPeers;
  let kind = null;
  let used = null;
  if (sameAge.length >= min) { kind = BASIS.SAME_AGE; used = sameAge; }
  else if (latest.length >= min) { kind = BASIS.AGES_DIFFER; used = latest; }

  if (!kind) {
    const k = latest.length;
    const words = typeWord(base, category, k === 1 ? 1 : 2);
    return _none(out, 'too_few_peers',
      `No baseline: ${k === 0 ? 'no' : 'only ' + k} earlier ${platformName} ${words} on this account with ${metric.noun} in the ${PERF_RULE.windowDays} days before it (${min} needed).`);
  }
  const values = used.map((u) => u.value);
  const median = _median(values);
  if (!(median > 0)) {
    return _none(out, 'usual_is_zero', `No baseline: the usual ${platformName} ${typeWord(base, category, 1)} here has 0 ${metric.noun}, so there is no multiple.`);
  }
  const sorted = values.slice().sort((a, b) => a - b);
  out.basis = kind;
  out.ratio = figure.value / median;
  out.baseline = {
    kind,
    median,
    n: used.length,
    peersInWindow: inWindow.length,
    window,
    range: { lo: sorted[0], hi: sorted[sorted.length - 1] },
    peerIds: used.map((u) => u.postId),
  };
  if (kind === BASIS.SAME_AGE) {
    const ages = used.map((u) => u.age);
    out.baseline.ageRange = { lo: Math.min(...ages), hi: Math.max(...ages), whole: used.every((u) => u.whole) };
    out.baseline.tolerance = ageTolerance(tAge, tImprecise);
    out.baseline.age = figure.age;
  }
  out.words = wordsFor(out, opts);
  return out;
}

function _asOfMs(asOf) {
  if (asOf == null || asOf === '') return null;
  if (typeof asOf === 'number') return Number.isFinite(asOf) ? asOf : null;
  const s = String(asOf);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return endOfCentralDay(s);
  return _instant(s);
}

/**
 * endOfCentralDay('YYYY-MM-DD') → the last millisecond of that Central day
 * (exact under both CDT and CST, including the DST-change days), or null.
 * Found as the first instant whose Central day is the NEXT day, minus 1 ms:
 * Central midnight is always 04:00–06:00 UTC, so we scan those hours.
 * (Fix 2026-09-25 optimize-16 w1a: a fixed +6 h ran an hour into the next day
 * under CDT, reading 00:xx CDT captures as "as of" the day before.)
 */
function endOfCentralDay(day) {
  const n = _dayNum(day);
  if (n == null) return null;
  const next = _numDay(n + 1);
  const base = (n + 1) * DAY_MS;
  // 03:00 UTC is still the old Central day under both offsets; Central offsets
  // are whole hours, so the first hour that reads as `next` is its midnight.
  for (let h = 3; h <= 7; h += 1) {
    const t = base + h * 3600000;
    if (captureDay(t) === next) return t - 1;
  }
  return null;
}

// ── ranking, best, attention ─────────────────────────────────────────────────

function _rank(r) {
  if (!r || r.ratio == null || !Number.isFinite(r.ratio)) return 2;
  return r.basis === BASIS.SAME_AGE ? 0 : 1;
}

/**
 * compareByUsual(a, b) — the one "Best vs usual" order: same-age ratios
 * (highest first), then ages-differ ratios (highest first), then no baseline.
 * Accepts results or group summaries (their `lead` is compared). Ties: 0.
 */
function compareByUsual(a, b) {
  const ra = a && a.lead !== undefined ? a.lead : a;
  const rb = b && b.lead !== undefined ? b.lead : b;
  const ka = _rank(ra);
  const kb = _rank(rb);
  if (ka !== kb) return ka - kb;
  if (ka === 2) return 0;
  return rb.ratio - ra.ratio;
}

/** bestOf(results) → the highest SAME-AGE ratio, or null. Never an ages-differ one. */
function bestOf(results) {
  let best = null;
  for (const r of (Array.isArray(results) ? results : [])) {
    if (!r || r.basis !== BASIS.SAME_AGE || r.ratio == null) continue;
    if (!best || r.ratio > best.ratio) best = r;
  }
  return best;
}

function _leadOrder(a, b) {
  const pa = a && a.publish;
  const pb = b && b.publish;
  if (!pa && !pb) return _idOrder(a, b);
  if (!pa) return 1;
  if (!pb) return -1;
  const da = _dayNum(pa.day);
  const dbn = _dayNum(pb.day);
  if (da !== dbn) return da - dbn;
  if (pa.precision === 'exact' && pb.precision === 'exact' && pa.ms !== pb.ms) return pa.ms - pb.ms;
  return _idOrder(a, b);
}

function _idOrder(a, b) {
  const ia = _num(a && a.postId);
  const ib = _num(b && b.postId);
  if (ia == null || ib == null) return 0;
  return ia - ib;
}

// The lead upload: the LARGEST single-platform figure — views when any upload
// has a views figure, else likes (Content's peakFigure rule) — ties and
// figureless groups falling back to publish order. Figures are compared to
// pick which upload heads the card; they are never added.
function _pickLead(byPublish) {
  const withFigure = (key) => byPublish.filter((r) => r.figure && r.metric && r.metric.key === key
    && Number.isFinite(r.figure.value));
  const pool = withFigure('views').length ? withFigure('views') : withFigure('likes');
  if (!pool.length) return byPublish[0] || null;
  // byPublish is already in publish order, so the first maximum wins ties.
  return pool.reduce((top, r) => (r.figure.value > top.figure.value ? r : top), pool[0]);
}

/**
 * groupPerformance(results) → one grouped post (a creative with uploads on
 * several platforms). `results` are postPerformance results of its uploads.
 *   lead          the fixed upload whose figures head the card: the largest
 *                 single-platform figure (views first, else likes; ties →
 *                 earliest published, then lower id). Never chosen by ratio.
 *   badge         lead.words.badge, or null (hidden) when the lead has none
 *   leadBadge     the same as badge (named for callers that show both)
 *   best          highest SAME-AGE ratio among the uploads ("best vs usual"),
 *                 or null — a separate field from lead (ruling (c))
 *   bestBadge     best.words.badge, or null
 *   bestText      "best: Facebook 485×" when best is not the lead, else null
 *   first         the earliest published upload (same Central day: the exact
 *                 earlier time, else the lower post id) — the card's first date
 *   needsAttention the best measured upload is under half of its usual
 *   uploads       every result, lead first, then by publish
 */
function groupPerformance(results) {
  const byPublish = (Array.isArray(results) ? results : []).filter(Boolean).slice().sort(_leadOrder);
  const lead = _pickLead(byPublish);
  const first = byPublish[0] || null;
  const best = bestOf(byPublish);
  const bestText = best && lead && best.postId !== lead.postId
    ? `best: ${reportPlatformLabel(best.basePlatform)} ${multiplierText(best.ratio)}`
    : null;
  const badgeOf = (r) => (r && r.words ? r.words.badge : null);
  return {
    lead,
    badge: badgeOf(lead),
    leadBadge: badgeOf(lead),
    best,
    bestBadge: badgeOf(best),
    bestText,
    first,
    needsAttention: needsAttention(byPublish),
    uploads: lead ? [lead, ...byPublish.filter((r) => r !== lead)] : byPublish,
  };
}

/**
 * needsAttention(results) → true when the best measured upload (same-age
 * first, else ages-differ) is under half of its usual; false when one is at or
 * over half; null when no upload has a baseline (unknown, never "fine").
 */
function needsAttention(results) {
  const ranked = (Array.isArray(results) ? results : [results]).filter(Boolean).slice().sort(compareByUsual);
  const top = ranked[0];
  if (!top || _rank(top) === 2) return null;
  return top.ratio < PERF_RULE.needsAttentionBelow;
}

// ── read-only loader ─────────────────────────────────────────────────────────

/**
 * loadPostPerformance(db, accountId, { postIds, asOf, platform }) →
 *   { ok, accountId, rule, asOf, results: [...] }
 * One read of the account's non-deleted social uploads and their metric
 * points, then the rule above for each requested upload (all of them when
 * postIds is absent). `platform` narrows which uploads are JUDGED, never the
 * peer set. The db handle is used read-only. Honest empty on no db.
 */
function loadPostPerformance(db, accountId, opts = {}) {
  const empty = { ok: false, accountId: accountId || null, rule: PERF_RULE, asOf: opts.asOf || null, results: [] };
  if (!db || !accountId) return empty;
  const catalog = [...CATALOG];
  const posts = db.prepare(`
    SELECT id, platform_key, base_platform, post_type, url, published_at
      FROM posts
     WHERE account_id = ? AND deleted_at IS NULL
       AND base_platform NOT IN (${catalog.map(() => '?').join(',')})
  `).all(accountId, ...catalog);
  // 1.9 N7: keeps the table, not post_metric_daily: the figure reads each capture at its own instant.
  const pts = db.prepare(`
    SELECT post_id, captured_at, views, likes
      FROM post_metric_points
     WHERE account_id = ?
  `).all(accountId);
  const byPost = new Map();
  for (const p of pts) {
    if (!byPost.has(p.post_id)) byPost.set(p.post_id, []);
    byPost.get(p.post_id).push({ capturedAt: p.captured_at, views: p.views, likes: p.likes });
  }
  const uploads = posts.map((r) => ({
    id: r.id,
    platform: r.platform_key,
    basePlatform: r.base_platform,
    postType: r.post_type,
    url: r.url,
    publishedAt: r.published_at,
    points: byPost.get(r.id) || [],
  }));
  const want = Array.isArray(opts.postIds) && opts.postIds.length ? new Set(opts.postIds.map(Number)) : null;
  const plats = Array.isArray(opts.platform) && opts.platform.length ? new Set(opts.platform.map((p) => String(p).toLowerCase())) : null;
  // Peers are only ever the same connection and category: bucket once.
  const buckets = new Map();
  for (const u of uploads) {
    const key = `${_connection(u)}|${categoryOf(u)}`;
    if (!buckets.has(key)) buckets.set(key, []);
    buckets.get(key).push(u);
  }
  const results = [];
  for (const u of uploads) {
    if (want && !want.has(Number(u.id))) continue;
    if (plats && !plats.has(String(u.platform).toLowerCase()) && !plats.has(String(u.basePlatform).toLowerCase())) continue;
    const peers = buckets.get(`${_connection(u)}|${categoryOf(u)}`) || [];
    results.push(postPerformance(u, peers, { asOf: opts.asOf, refYear: opts.refYear }));
  }
  return { ok: true, accountId, rule: PERF_RULE, asOf: opts.asOf || null, results };
}

module.exports = {
  PERF_RULE,
  BASIS,
  publishInfo,
  captureDay,
  ageAt,
  ageWords,
  ageTolerance,
  categoryOf,
  typeWord,
  metricFor,
  figureOf,
  ratioText,
  multiplierText,
  wordsFor,
  postPerformance,
  groupPerformance,
  compareByUsual,
  bestOf,
  needsAttention,
  loadPostPerformance,
  endOfCentralDay,
};
