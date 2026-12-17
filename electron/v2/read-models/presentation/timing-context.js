'use strict';

// presentation/timing-context.js — jumps and timing notes (K22 / K23)
// (optimize-16 wave 0b, unit 0.12, 2026-09-25). DESIGN-1.6 §4.5.
//
// What this module may say about posts next to a move: that they were posted
// AROUND THE SAME TIME, BETWEEN THESE READINGS, or AFTER one. Never why the
// number moved. The banned verbs (drove, caused, because, thanks to, boosted,
// led to) are linted over every sentence built here
// (tests/opt-w0b-u12-timing-context.test.js).
//
//   postsInInterval  posts published after the base reading's capture instant
//                    and no later than the new reading's (`published_at >
//                    base.at` and `≤ new.at`). A reading with no capture time
//                    counts to the end of its day, and the timing precision
//                    widens by a day.
//   baseRate         computed PER INTERVAL over one stated window: the weekly
//                    intervals (usual.js's chained anchors) in the 12 weeks
//                    before the base reading; how many had posts, how many of
//                    those had no unusual move, and the largest weekly move in
//                    the window. Fewer than 3 intervals with posts → "too few
//                    earlier posts to judge".
//   timingNote       the K23 sentence parts: the lead ("Posted between the
//                    Sep 14 and Sep 21 readings (timing only, ±7 days): …")
//                    and the base-rate sentence (shown under an ⓘ), plus
//                    `parts` for surfaces that write their own sentence
//                    (Present brief, report cover, folded post cards):
//                    "around the same time as the Sep 15 reel", the timing
//                    precision ("±7 days"), the inline caveat ("timing only;
//                    readings are a week apart") and the base rate, with the
//                    count of intervals with posts that had no unusual move
//                    (K23). 2026-09-25 w0bi.
//   jumpWords        "Unusual jump: +8,851 in the week to Sep 21 (a usual week
//                    is about +18)" and the share ("96%", "about 96%" or
//                    "nearly all" for rounded inputs — never an exact share
//                    from rounded numbers).
//
// The renderer twin is the third block of
// renderer/social/adapters/_shared/usual.js (byte-identical between the mirror
// markers). Pure: no DB, no clock, no DOM.

const {
  _uDay, prepareReadings, weeklyHops, judge,
} = require('./usual');
const {
  wDay, wSigned, wCount, usualValueText, platformName,
} = require('./usual-words');

// (begin mirror — keep identical)
const TIMING_RULES = Object.freeze({
  BASE_RATE_WEEKS: 12,
  BASE_RATE_MIN_WITH_POSTS: 3,
  LIST_POSTS_MAX: 3,
});

const BANNED_CAUSAL_VERBS = Object.freeze(['drove', 'caused', 'because', 'thanks to', 'boosted', 'led to']);
const ALLOWED_TIMING_PHRASES = Object.freeze(['around the same time', 'between these readings', 'after']);

const POST_TYPE_WORDS = Object.freeze({
  reel: 'reel', image: 'photo', photo: 'photo', picture: 'photo', video: 'video', short: 'short',
  shorts: 'short', carousel: 'carousel', album: 'carousel', sidecar: 'carousel', story: 'story',
  live: 'live video', clip: 'clip', text: 'post', status: 'post', link: 'post',
});

const _T_BANNED_RE = new RegExp('\\b(' + BANNED_CAUSAL_VERBS.map((v) => v.replace(/ /g, '\\s+')).join('|') + ')\\b', 'i');

/** causalVerbIn(text) → the first banned causal verb found, or null. */
function causalVerbIn(text) {
  const m = _T_BANNED_RE.exec(String(text == null ? '' : text));
  return m ? m[1].toLowerCase().replace(/\s+/g, ' ') : null;
}

/** postTypeWord('image') → "photo"; unknown or missing → "post". */
function postTypeWord(type) {
  const k = String(type == null ? '' : type).toLowerCase().trim();
  return POST_TYPE_WORDS[k] || 'post';
}

// A reading's capture instant in ms, and whether only its day is known.
function _tInstant(r) {
  const at = r && r.at != null ? String(r.at) : '';
  if (/^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}/.test(at)) {
    const t = Date.parse(at.replace(' ', 'T'));
    if (Number.isFinite(t)) return { ms: t, dayOnly: false };
  }
  const d = _uDay(r && (r.date || at));
  if (d == null) return null;
  return { ms: (d + 1) * 86400000 - 1, dayOnly: true };
}

function _tPostMs(p) {
  const s = p && (p.publishedAt != null ? p.publishedAt : p.published_at);
  if (s == null || s === '') return null;
  const t = Date.parse(String(s).replace(' ', 'T'));
  return Number.isFinite(t) ? t : null;
}

// §4.2: the day basis is America/Chicago. A post's day and precision follow
// post-performance publishInfo exactly: a bare date or a UTC-midnight stamp is
// known only to its written day ('day'); a stamp with a millisecond fraction
// was worked back from a relative label ('estimated', printed "~Sep 16"); a
// Central-midnight stamp is 'day'; anything else is 'exact'. Every instant is
// filed on its Central calendar day (Elias Thorne's YouTube short 1646, published
// 03:01Z Sep 16 = 10:01 PM Sep 15 Central, is "the Sep 15 short").
let _tCtFmt = null;
function _tCentral(ms) {
  if (!_tCtFmt) {
    _tCtFmt = new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit',
      hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
    });
  }
  const o = {};
  for (const part of _tCtFmt.formatToParts(new Date(ms))) o[part.type] = part.value;
  return { day: o.year + '-' + o.month + '-' + o.day, midnight: (+o.hour % 24) === 0 && +o.minute === 0 && +o.second === 0 };
}

function _tPublish(p, t) {
  const s = String(p && (p.publishedAt != null ? p.publishedAt : p.published_at)).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return { day: s, precision: 'day' };
  if (/T00:00(:00(\.0+)?)?(Z|[+-]00:?00)$/.test(s)) return { day: s.slice(0, 10), precision: 'day' };
  const c = _tCentral(t);
  if (t % 1000 !== 0) return { day: c.day, precision: 'estimated' };
  return { day: c.day, precision: c.midnight ? 'day' : 'exact' };
}

/**
 * postsInInterval(posts, base, next) → { posts, undated, dayOnly }
 * `posts` [{ id, publishedAt | published_at, type | post_type, caption? }] for
 * ONE account; base / next are readings ({ date, at }). Returned posts are
 * ascending by publish time: { id, publishedAt, date (Central day), precision
 * ('exact' | 'day' | 'estimated'), type, typeWord, caption }.
 */
function postsInInterval(posts, base, next) {
  const a = _tInstant(base);
  const b = _tInstant(next);
  const out = { posts: [], undated: 0, dayOnly: !!((a && a.dayOnly) || (b && b.dayOnly)) };
  if (!a || !b) return out;
  const list = [];
  for (const p of (Array.isArray(posts) ? posts : [])) {
    if (!p) continue;
    const t = _tPostMs(p);
    if (t == null) { out.undated += 1; continue; }
    if (t > a.ms && t <= b.ms) list.push([t, p]);
  }
  list.sort((x, y) => x[0] - y[0]);
  out.posts = list.map(([t, p]) => {
    const type = p.type != null ? p.type : p.post_type;
    const pub = _tPublish(p, t);
    return {
      id: p.id == null ? null : p.id,
      publishedAt: new Date(t).toISOString(),
      date: pub.day,
      precision: pub.precision,
      type: type == null ? null : String(type),
      typeWord: postTypeWord(type),
      caption: p.caption == null ? null : String(p.caption),
    };
  });
  return out;
}

/** timingPrecisionDays(base, next) → days between the readings (+1 when a capture time is unknown). */
function timingPrecisionDays(base, next) {
  const a = _uDay(base && base.date);
  const b = _uDay(next && next.date);
  if (a == null || b == null) return null;
  const ia = _tInstant(base);
  const ib = _tInstant(next);
  return (b - a) + ((ia && ia.dayOnly) || (ib && ib.dayOnly) ? 1 : 0);
}

/**
 * baseRate(points, posts, usual, opts) → the per-interval base rate for the
 * hop that ends on the newest reading, over the 12 weeks before its base.
 *   → { window: { from, to, weeks }, intervals, withPosts, withPostsNoJump,
 *       maxHop, maxHopWithPosts, enough, list }
 * `usual` (usual.js usualFor) judges each earlier interval; without one,
 * withPostsNoJump is null.
 */
function baseRate(points, posts, usual, opts) {
  const o = opts || {};
  const weeks = o.weeks == null ? TIMING_RULES.BASE_RATE_WEEKS : o.weeks;
  const cmp = usual && usual.comparison ? usual.comparison : null;
  const out = {
    window: null, intervals: 0, withPosts: 0, withPostsNoJump: null, maxHop: null,
    maxHopWithPosts: null, enough: false, list: [],
  };
  const baseDate = cmp && cmp.ok && cmp.base ? cmp.base.date : null;
  if (!baseDate) return out;
  const { list } = prepareReadings(points, o);
  let bi = -1;
  for (let i = list.length - 1; i >= 0; i -= 1) if (list[i].date === baseDate) { bi = i; break; }
  if (bi < 0) return out;
  const { hops } = weeklyHops(list, bi, { kind: o.kind, maxHops: Infinity, lookbackDays: weeks * 7 });
  const byDate = new Map(list.map((r) => [r.date, r]));
  let noJump = 0;
  for (const h of hops) {
    const a = byDate.get(h.from);
    const b = byDate.get(h.to);
    const inside = postsInInterval(posts, a, b).posts;
    let unusual = null;
    if (usual && usual.ok) {
      unusual = !!judge({
        ok: true, kind: usual.kind, perWeek: h.perWeek, perWeekLo: h.perWeekLo, perWeekHi: h.perWeekHi,
        new: { value: b.value, step: b.step },
      }, usual).unusual;
    }
    const row = { from: h.from, to: h.to, days: h.days, change: h.change, perWeek: h.perWeek, posts: inside.length, unusual };
    out.list.push(row);
    if (inside.length) {
      out.withPosts += 1;
      if (unusual === false) noJump += 1;
      if (!out.maxHopWithPosts || Math.abs(h.perWeek) > Math.abs(out.maxHopWithPosts.perWeek)) out.maxHopWithPosts = row;
    }
    if (!out.maxHop || Math.abs(h.perWeek) > Math.abs(out.maxHop.perWeek)) out.maxHop = row;
  }
  out.intervals = hops.length;
  out.withPostsNoJump = usual && usual.ok ? noJump : null;
  if (hops.length) {
    const from = hops[hops.length - 1].from;
    out.window = { from, to: baseDate, weeks: Math.round((_uDay(baseDate) - _uDay(from)) / 7) };
  }
  out.enough = out.withPosts >= TIMING_RULES.BASE_RATE_MIN_WITH_POSTS;
  return out;
}

function _tJoin(items) {
  if (items.length <= 1) return items.join('');
  return items.slice(0, -1).join(', ') + ' and ' + items[items.length - 1];
}

function _tRefYear(c, opts) {
  if (opts && opts.refYear != null) return Number(opts.refYear);
  return c && c.new ? Number(String(c.new.date).slice(0, 4)) : null;
}

// A post's day in a phrase: "Sep 15", or "~Sep 16" when it was estimated.
function _tPostDay(p, refYear) {
  return (p && p.precision === 'estimated' ? '~' : '') + wDay(p.date, refYear);
}

/** postsPhrase(posts, refYear) → "the Sep 15 reel and the ~Sep 16 video" · "4 posts, the first Sep 8 and the last Sep 14". */
function postsPhrase(list, refYear) {
  const ps = Array.isArray(list) ? list : [];
  if (!ps.length) return null;
  if (ps.length > TIMING_RULES.LIST_POSTS_MAX) {
    return ps.length + ' posts, the first ' + _tPostDay(ps[0], refYear) + ' and the last ' + _tPostDay(ps[ps.length - 1], refYear);
  }
  return _tJoin(ps.map((p) => 'the ' + _tPostDay(p, refYear) + ' ' + p.typeWord));
}

function _tApart(days) {
  if (days === 7) return 'a week';
  if (days === 14) return 'two weeks';
  if (days === 1) return 'a day';
  return days + ' days';
}

/**
 * timingNote(points, posts, usual, opts) → the K23 parts for the hop that
 * ends on the newest reading:
 *   { ok, interval: { from, to, days, precisionDays }, posts, undated,
 *     baseRate, lead, baseRateText, parts, context }
 *   parts         { phrase: 'around the same time as',
 *                   sameTime: "around the same time as the Sep 15 reel and the
 *                     Sep 17 photo" | null (no posts in the interval),
 *                   precisionDays: 7, precisionText: "±7 days",
 *                   caveat: "timing only; readings are a week apart",
 *                   baseRateText (as below),
 *                   noJumpText: "7 of those 8 had no unusual move." ·
 *                     "None of those 8 had an unusual move." | null }
 *   lead          "Posted between the Sep 14 and Sep 21 readings (timing only,
 *                 ±7 days): the Sep 15 reel and the Sep 17 photo."
 *                 "No posts on this account between the Sep 14 and Sep 21 readings."
 *   baseRateText  "In the 12 weeks before, 8 of 12 weekly intervals on this
 *                 account had posts, and the largest weekly move was +244."
 *                 · "Too few earlier posts to judge (2 of 12 weekly intervals
 *                 in the 12 weeks before had posts)."
 *   context       the passport's `context` block.
 */
function timingNote(points, posts, usual, opts) {
  const o = opts || {};
  const c = usual && usual.comparison ? usual.comparison : null;
  const out = {
    ok: false, interval: null, posts: [], undated: 0, baseRate: null, lead: null, baseRateText: null, parts: null,
    context: null,
  };
  if (!c || !c.ok) return out;
  const ry = _tRefYear(c, o);
  const inside = postsInInterval(posts, c.base, c.new);
  const precision = timingPrecisionDays(c.base, c.new);
  out.ok = true;
  out.interval = { from: c.base.date, to: c.new.date, days: c.days, precisionDays: precision };
  out.posts = inside.posts;
  out.undated = inside.undated;
  const between = 'between the ' + wDay(c.base.date, ry) + ' and ' + wDay(c.new.date, ry) + ' readings';
  const precisionText = '±' + precision + (precision === 1 ? ' day' : ' days');
  out.lead = inside.posts.length
    ? 'Posted ' + between + ' (timing only, ' + precisionText + '): ' + postsPhrase(inside.posts, ry) + '.'
    : 'No posts on this account ' + between + '.';
  const br = baseRate(points, posts, usual, o);
  out.baseRate = br;
  if (br.intervals) {
    const w = br.window.weeks;
    const inWeeks = 'in the ' + w + (w === 1 ? ' week' : ' weeks') + ' before';
    const counts = br.withPosts + ' of ' + br.intervals + ' weekly intervals';
    out.baseRateText = br.enough
      ? 'In the ' + w + (w === 1 ? ' week' : ' weeks') + ' before, ' + counts + ' on this account had posts, and the largest weekly move was ' + wSigned(br.maxHop.perWeek) + '.'
      : 'Too few earlier posts to judge (' + counts + ' ' + inWeeks + ' had posts).';
  } else {
    out.baseRateText = 'Too few earlier posts to judge (no earlier weekly readings).';
  }
  const dayOnly = !!inside.dayOnly;
  out.parts = {
    phrase: 'around the same time as',
    sameTime: inside.posts.length ? 'around the same time as ' + postsPhrase(inside.posts, ry) : null,
    precisionDays: precision,
    precisionText,
    caveat: 'timing only; readings are ' + _tApart(c.days) + ' apart' + (dayOnly ? ', capture time not recorded' : ''),
    baseRateText: out.baseRateText,
    noJumpText: br.enough && br.withPostsNoJump != null
      ? (br.withPostsNoJump === br.withPosts
        ? 'None of those ' + br.withPosts + ' had an unusual move.'
        : br.withPostsNoJump + ' of those ' + br.withPosts + ' had no unusual move.')
      : null,
  };
  out.context = {
    postsInInterval: inside.posts,
    baseRate: {
      intervals: br.intervals,
      withPosts: br.withPosts,
      withPostsNoJump: br.withPostsNoJump,
      maxHop: br.maxHop ? br.maxHop.perWeek : null,
      window: br.window,
      enough: br.enough,
    },
  };
  return out;
}

/**
 * shareWords(share, rounded) → "96%" · "about 96%" / "nearly all" (rounded).
 */
function shareWords(share, rounded) {
  if (share == null || !Number.isFinite(share)) return null;
  const pct = Math.round(share * 100);
  if (!rounded) return pct + '%';
  return pct >= 95 ? 'nearly all' : 'about ' + pct + '%';
}

/**
 * jumpWords(jump, opts) → null unless jump.isJump (never for a rolling
 * gauge); else { glyph: '⚑', headline, share, shareText }
 *   headline  "Unusual jump: +8,851 in the week to Sep 21 (a usual week is about +18)"
 *             "Unusual jump: ≈ +460 in the week to Sep 21 (a usual week is smaller
 *             than YouTube’s rounding, nearest 10)"
 *             A hop over 8 days: "… over 10 days to Sep 24 (about +N a week; …)".
 *   shareText "96% of the change over the last 90 days came between these two readings."
 * opts: { platform, refYear }
 */
function jumpWords(jump, opts) {
  const o = opts || {};
  if (!jump || !jump.isJump) return null;
  const c = jump.comparison;
  const u = jump.usual;
  const ry = _tRefYear(c, o);
  const approx = c.rounded ? '\u2248\u2009' : '';
  const usualText = u.allWithinStep
    ? 'a usual week is smaller than ' + (platformName(o.platform) || 'the platform') + '\u2019s rounding, nearest ' + wCount(u.step)
    : 'a usual week is about ' + usualValueText(u);
  const when = c.over
    ? 'over ' + c.days + ' days to ' + wDay(c.new.date, ry) + ' (about ' + wSigned(c.perWeek) + ' a week; ' + usualText + ')'
    : 'in the week to ' + wDay(c.new.date, ry) + ' (' + usualText + ')';
  const share = shareWords(jump.share, jump.rounded);
  return {
    glyph: '⚑',
    headline: 'Unusual jump: ' + approx + wSigned(c.change) + ' ' + when,
    share,
    shareText: share
      ? share.charAt(0).toUpperCase() + share.slice(1) + ' of the change over the last 90 days came between these two readings.'
      : null,
  };
}
// (end mirror)

module.exports = {
  TIMING_RULES,
  BANNED_CAUSAL_VERBS,
  ALLOWED_TIMING_PHRASES,
  POST_TYPE_WORDS,
  causalVerbIn,
  postTypeWord,
  postsInInterval,
  timingPrecisionDays,
  baseRate,
  postsPhrase,
  timingNote,
  shareWords,
  jumpWords,
};
