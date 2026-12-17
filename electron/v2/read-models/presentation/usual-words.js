'use strict';

// presentation/usual-words.js — the plain sentences for Rule W and "usual"
// (optimize-16 wave 0b, unit 0.12, 2026-09-25). DESIGN-1.6 §4.3–§4.4.
//
// Every word here is built from a usual.js result; nothing is typed by hand
// and nothing is ported from a mock generator. The renderer twin is the
// second block of renderer/social/adapters/_shared/usual.js (byte-identical
// between the mirror markers; tests/opt-w0b-u12-parity.test.js).
//
// The ladder (§4.4), decided on the per-week move — never an 8-day change
// against a weekly usual. The ratio is the printed change's own per-week rate,
// so the phrase never contradicts the number beside it. For a rounded change
// the band must hold across the whole step-aware interval [lo, hi]; when the
// rounding spans two bands the phrase only names the usual ("A usual week is
// about +620."), so rounding never makes a week look bigger or smaller than
// the readings can prove.
//   ratio 0.67–1.5            "about usual (a usual week is +18)"
//   1.5–2.5                   "higher than a usual week (+18)"
//   ≥ 2.5 and ≤ 10            "about 3.7× a usual week (+18)"
//   > 10, usual ≈ 0, or a
//     non-unusual sign flip   "A usual week is about +18."
//   sign reversal + unusual   "a reversal: a usual week is about −45"
//   below 0.67                "about 40% below a usual week (+18)"
//   rolling                   "within / larger than a usual week's swing (±85)"
//   rounded, interval spans
//     two bands               "A usual week is about +620." (names the usual)
//   too new                   "Not enough history to say what is usual yet (2 of 4)"
//   rounded, all hops within
//     one step                "a usual week is smaller than YouTube's rounding (nearest 10)"
// "turned up / down" (turnWord) exists only when the move is unusual.
//
// Numbers: U+2212 minus, grouped thousands, integers for usual and ranges,
// two significant figures for multiples. Dates: "Sep 21", the year only when
// it differs from `refYear` (default: the year of the newest reading).
// Pure: no clock, no DOM.

const { _uNum } = require('./usual');

// (begin mirror — keep identical)
const WORDS_MINUS = '−';
const WORDS_MONTHS = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
const PLATFORM_NAMES = Object.freeze({
  instagram: 'Instagram', facebook: 'Facebook', tiktok: 'TikTok', youtube: 'YouTube',
  youtubemusic: 'YouTube Music', spotify: 'Spotify', applemusic: 'Apple Music', apple: 'Apple Music',
  amazon: 'Amazon Music', pandora: 'Pandora', soundcloud: 'SoundCloud', twitch: 'Twitch',
});

function _wGroup(n) {
  const s = String(Math.round(Math.abs(n)));
  return s.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** wSigned(n) → "+8,851" · "−269" · "0" (rounded to a whole number). */
function wSigned(n) {
  const v = _uNum(n);
  if (v == null) return null;
  const r = Math.round(v);
  if (r === 0) return '0';
  return (r > 0 ? '+' : WORDS_MINUS) + _wGroup(r);
}

/** wCount(n) → "27,951". */
function wCount(n) {
  const v = _uNum(n);
  if (v == null) return null;
  return (Math.round(v) < 0 ? WORDS_MINUS : '') + _wGroup(v);
}

/** wRatio(r) → two significant figures: "3.7×", "12×", "220×". */
function wRatio(r) {
  const v = _uNum(r);
  if (v == null) return null;
  const p = Number(Math.abs(v).toPrecision(2));
  return (p >= 100 ? _wGroup(p) : (p < 10 ? p.toFixed(1) : String(p))) + '×';
}

/** wDay('2026-09-21', refYear) → "Sep 21" · "Sep 21, 2025". */
function wDay(date, refYear) {
  const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(date == null ? '' : date));
  if (!m) return null;
  const y = Number(m[1]);
  const out = WORDS_MONTHS[Number(m[2]) - 1] + ' ' + Number(m[3]);
  return refYear != null && Number(refYear) !== y ? out + ', ' + y : out;
}

function _wRefYear(u, opts) {
  if (opts && opts.refYear != null) return Number(opts.refYear);
  const c = u && u.comparison ? u.comparison : u;
  const d = c && c.new ? c.new.date : null;
  return d ? Number(String(d).slice(0, 4)) : null;
}

/** platformName('youtubemusic') → "YouTube Music" (unknown keys pass through). */
function platformName(key) {
  const k = String(key == null ? '' : key).toLowerCase().replace(/_\d+$/, '');
  return PLATFORM_NAMES[k] || (key == null ? null : String(key));
}

/** usualValueText(u) → "+18" · "±85" (rolling) · null when there is no usual. */
function usualValueText(u) {
  if (!u || !u.ok) return null;
  if (u.kind === 'rolling') return '±' + _wGroup(u.median);
  return wSigned(u.median);
}

/**
 * rangeClause(u) → "the last 8 weeks ran −7 to +68" when the hops are the
 * last k back-to-back weeks; otherwise "8 weekly changes since Jul 13 ran −5 to +10".
 */
function rangeClause(u, opts) {
  if (!u || !u.k) return null;
  const lo = wSigned(u.lo);
  const hi = wSigned(u.hi);
  const span = lo === hi ? 'were all ' + lo : 'ran ' + lo + ' to ' + hi;
  if (u.contiguous) return 'the last ' + u.k + (u.k === 1 ? ' week ' : ' weeks ') + span;
  return u.k + (u.k === 1 ? ' weekly change since ' : ' weekly changes since ') + wDay(u.from, _wRefYear(u, opts)) + ' ' + span;
}

function _wRoundingClause(u, opts) {
  const name = platformName(opts && opts.platform) || 'the platform';
  return 'a usual week is smaller than ' + name + '’s rounding (nearest ' + _wGroup(u.step) + ')';
}

/**
 * usualSentence(u, opts) → the tile / card / About-card sentence:
 *   "A usual week is about +18 (the last 8 weeks ran −7 to +68)"
 *   "A usual week moves about ±85 (the last 8 weeks ran −147 to +148)"
 *   "Not enough history to say what is usual yet (2 of 4)"
 *   "A usual week is smaller than YouTube's rounding (nearest 10)"
 * opts: { platform, refYear, range: false to drop the range clause }
 */
function usualSentence(u, opts) {
  const o = opts || {};
  if (!u) return null;
  if (!u.ok) return 'Not enough history to say what is usual yet (' + (u.k || 0) + ' of ' + (u.need || 4) + ')';
  if (u.allWithinStep) {
    const c = _wRoundingClause(u, o);
    return c.charAt(0).toUpperCase() + c.slice(1);
  }
  const head = u.kind === 'rolling'
    ? 'A usual week moves about ' + usualValueText(u)
    : 'A usual week is about ' + usualValueText(u);
  if (o.range === false) return head;
  const r = rangeClause(u, o);
  return r ? head + ' (' + r + ')' : head;
}

// The ladder band of a ratio (move / usual).
function _wBand(r) {
  if (r < 0) return 'reverse';
  if (r > 10) return 'far';
  if (r >= 2.5) return 'multiple';
  if (r > 1.5) return 'higher';
  if (r >= 0.67) return 'about';
  return 'below';
}

// True when a rounded change's interval reaches past its own point's band.
function _wSpansBands(c, bandOf) {
  const lo = c.perWeekLo;
  const hi = c.perWeekHi;
  if (lo == null || hi == null || lo === hi) return false;
  const b = bandOf(c.perWeek);
  return bandOf(lo) !== b || bandOf(hi) !== b;
}

/**
 * ladderPhrase(comparison, usual, judgement, opts) → the §4.4 phrase, or null
 * when the change itself is not comparable. The first letter is lower case
 * except for the sentence forms ("A usual week is about …", "Not enough …").
 */
function ladderPhrase(c, u, j, opts) {
  const o = opts || {};
  if (!c || !c.ok) return null;
  if (!u || !u.ok) return 'Not enough history to say what is usual yet (' + ((u && u.k) || 0) + ' of ' + ((u && u.need) || 4) + ')';
  if (u.allWithinStep) return _wRoundingClause(u, o);
  const S = usualValueText(u);
  if (u.kind === 'rolling') {
    const swingBand = (x) => (Math.abs(x) > u.median ? 'larger' : 'within');
    if (_wSpansBands(c, swingBand)) return 'A usual week moves about ' + S + '.';
    return (swingBand(c.perWeek) === 'larger' ? 'larger than' : 'within') + ' a usual week’s swing (' + S + ')';
  }
  const unusual = !!(j && j.unusual);
  if (Math.round(u.median) === 0) return 'A usual week is about ' + S + '.';
  if (_wSpansBands(c, (x) => _wBand(x / u.median))) return 'A usual week is about ' + S + '.';
  const r = c.perWeek / u.median;
  if (r < 0) return unusual ? 'a reversal: a usual week is about ' + S : 'A usual week is about ' + S + '.';
  if (r > 10) return 'A usual week is about ' + S + '.';
  if (r >= 2.5) return 'about ' + wRatio(r) + ' a usual week (' + S + ')';
  if (r > 1.5) return 'higher than a usual week (' + S + ')';
  if (r >= 0.67) return 'about usual (a usual week is ' + S + ')';
  return 'about ' + Math.round((1 - r) * 100) + '% below a usual week (' + S + ')';
}

/** turnWord(judgement) → "turned up" · "turned down" · null (only when unusual). */
function turnWord(j) {
  if (!j || !j.unusual || !j.direction) return null;
  return j.direction === 'up' ? 'turned up' : 'turned down';
}

/**
 * changeText(comparison, opts) → Rule W's printed change.
 *   "+8,851 vs 27,951 · Sep 14"
 *   "+362 vs 2,196 · Sep 12" (6 to 8 days apart: no "over")
 *   "+362 vs 2,196 · Sep 11, over 9 days (about +282 a week)"
 *   "≈ +1,809 vs 488,933 · Sep 13, over 11 days (about +1,151 a week) (gap)"
 *   "No measurable change vs 6,260 · Sep 14" (rounded, smaller than one step;
 *     a change of a full step prints "≈ +10 vs 6,260 · Aug 5")
 *   "Not comparable: measure changed Sep 21; −2 vs Sep 21 (first reading as followers)"
 *   "Not enough history yet" when there is no reading ≥ 6 days earlier.
 * opts: { noun, refYear }. A rounded change carries "≈".
 */
function changeText(c, opts) {
  const o = opts || {};
  if (!c) return null;
  const ry = _wRefYear(c, o);
  if (!c.ok) {
    if (c.switch) {
      let s = 'Not comparable: measure changed ' + wDay(c.switch.date, ry);
      const ss = c.switch.sinceSwitch;
      if (ss) {
        s += '; ' + wSigned(ss.change) + ' vs ' + wDay(ss.from.date, ry)
          + (o.noun ? ' (first reading as ' + o.noun + ')' : ' (first reading after the change)');
      }
      return s;
    }
    return 'Not enough history yet';
  }
  // A display-rounded base carries ≈ like the change does ("≈ +460 vs ≈ 6,260").
  const basis = ' vs ' + (c.base && c.base.step > 0 ? '≈ ' : '') + wCount(c.base.value) + ' · ' + wDay(c.base.date, ry);
  if (c.withinRounding) return 'No measurable change' + basis;
  let s = (c.rounded ? '≈ ' : '') + wSigned(c.change) + basis;
  if (c.over) s += ', over ' + c.days + ' days (about ' + wSigned(c.perWeek) + ' a week)';
  if (c.gap) s += ' (gap)';
  return s;
}
// (end mirror)

module.exports = {
  PLATFORM_NAMES,
  wSigned,
  wCount,
  wRatio,
  wDay,
  platformName,
  usualValueText,
  rangeClause,
  usualSentence,
  ladderPhrase,
  turnWord,
  changeText,
};
