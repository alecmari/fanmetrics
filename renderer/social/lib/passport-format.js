// lib/passport-format.js — THE FORMAT KERNEL: one date, number, window and
// absence system for every surface (DESIGN-1.6 §4.2, §1.1; unit 0.6).
//
// Every number and date the app prints is formatted here. `lib.js` and
// `adapters/_shared/format.js` delegate to this module and keep their exported
// names, so existing callers get these rules without screen changes. New code
// imports from here directly.
//
// PURE. No DOM, no HTML, no `window`, no Node, no imports (lib.js and
// format.js both import this file, so it must import neither). The only
// ambient input is the wall clock, and every function that reads it accepts
// `opts.now` so tests and callers can pin it.
//
// ── The rules, in one place ─────────────────────────────────────────────────
// DATES (seven formats). A dash means a WINDOW (a covered period), an arrow
// means a COMPARISON (from one reading to another).
//   fmtDay      Sep 21 · Sep 21, 2025       year only when not the current year
//   fmtMoment   Sep 21, 4:01 PM             "CT" only when asked (About card)
//   fmtWindow   Aug 24 – Sep 20 · Sep 1–20  thin-spaced en dash across months
//   fmtCompare  Sep 14 → Sep 21 · 7 days    never collapsed
//   fmtAge      Sep 21 · 4 days ago         one ladder, always with the date
//   fmtDayOnly  ~Sep 19 (day only)          also relative-time estimates
//   fmtAxis     Jul 1 · Jan 2026            calendar boundaries only
//   fmtAxisTicks  Dec 28, 2025 · Jan 4, 2026 · Jan 11   thinned capture ticks:
//               the year only at a year boundary, never on every tick
// DAY BASIS. Central time (America/Chicago), COPY-LEVEL ONLY: G-D13 was not
// adopted structurally, so this module never changes how a stored day is
// filed. A bare `YYYY-MM-DD` is printed exactly as stored. An instant (a
// timestamp with a time) is printed on the Central calendar, because that is
// the owner's clock and the day readings are filed on. A timestamp at exactly
// UTC midnight is how several stores encode a bare day, so it is read as that
// day rather than shifted to the previous Central evening. Surfaces say
// "Days are Central time" (`DAY_BASIS_NOTE`) in footers and the About card.
// LOCALE (release-18). Numbers are grouped and pointed for the user's region:
// the renderer calls `setFormatLocale(navigator.language)` once at boot (the
// browser's language is Electron's app.getLocale), and anything unusable falls
// back to en-US. Digits stay Latin (JetBrains Mono numerals), the compact
// ladder keeps its K / M / B, and month names stay the product's English copy.
// Relative ages ("4 days ago") come from Intl.RelativeTimeFormat (`fmtRelative`,
// the one ladder) — English words, as all product copy is, in the user's
// English region when they have one.
// NUMBERS. Exact in headlines (36,802). Compact (36.8K) only at micro size,
// with the full value available to the caller. Percent to one decimal. "≈"
// for a value the platform rounded. "No measurable change" below a rounding
// step. U+2212 for every minus sign.
// ABSENCE. "—" plus a reason from a fixed list (`ABSENT_REASONS`), with short
// forms for cells. An absent value is never 0: every numeric formatter here
// returns the absent form for null, undefined, '', NaN, ±Infinity, booleans,
// arrays, objects and typed nulls, and prints "0" only for a real 0.

// ── glyphs ──────────────────────────────────────────────────────────────────

/** The absent mark. Never used as prose punctuation. */
export const ABSENT = '\u2014';
/** U+2212 MINUS SIGN. A hyphen is not a minus. */
export const MINUS = '\u2212';
/** U+2009 THIN SPACE: after "≈" and around a cross-month window dash. */
export const THIN = '\u2009';
/** U+2013 EN DASH: a window. */
export const EN_DASH = '\u2013';
/** The comparison arrow: from one reading to another. */
export const ARROW = '\u2192';
/** The platform-rounded mark. */
export const APPROX = '\u2248';

export const MONTHS = Object.freeze([
  'Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec',
]);

/** The copy-level day basis (G-D13 not adopted structurally). */
export const DAY_TZ = 'America/Chicago';
/** The footer / About-card sentence that names the basis. */
export const DAY_BASIS_NOTE = 'Days are Central time';
/** The zone abbreviation printed only in the About card. */
export const DAY_TZ_ABBR = 'CT';

/** The two words a change can be instead of a number. */
export const NO_CHANGE = 'No change';
export const NO_MEASURABLE_CHANGE = 'No measurable change';

const DAY_MS = 86_400_000;
const EN_US = 'en-US';

// ── locale (release-18) ─────────────────────────────────────────────────────
// Module state, not ambient: this file never reads `navigator` itself, so it
// stays pure and every test is deterministic in en-US unless it opts in.
let _locale = EN_US;
let _decSep = '.';
let _RTF = null;

/**
 * resolveFormatLocale(tag) → a BCP 47 tag Intl supports for numbers, or
 * 'en-US' for anything missing, malformed or unsupported.
 */
export function resolveFormatLocale(tag) {
  if (typeof tag !== 'string' || !tag.trim()) return EN_US;
  try {
    const hit = Intl.NumberFormat.supportedLocalesOf([tag.trim()])[0];
    return hit || EN_US;
  } catch (_) {
    return EN_US;
  }
}

/** setFormatLocale(tag) → the locale now in force (see resolveFormatLocale). */
export function setFormatLocale(tag) {
  const next = resolveFormatLocale(tag);
  if (next !== _locale) {
    _locale = next;
    _NF.clear();
    _RTF = null;
    _decSep = '.';
    try {
      const part = new Intl.NumberFormat(_locale, { numberingSystem: 'latn' }).formatToParts(1.5).find((x) => x.type === 'decimal');
      if (part && part.value) _decSep = part.value;
    } catch (_) { /* keep '.' */ }
  }
  return _locale;
}

/** formatLocale() → the locale every formatter here uses. */
export function formatLocale() {
  return _locale;
}

// A '.'-pointed string (toFixed / toPrecision) in the locale's decimal mark.
function _localDec(s) {
  return _decSep === '.' ? s : s.replace('.', _decSep);
}

// ── the typed null ──────────────────────────────────────────────────────────

/**
 * typedNull(reason, detail) → a frozen absent value that carries WHY.
 *
 * Use it wherever a value can be missing, so the reason travels with the gap
 * instead of being guessed at the render site. Every formatter in this module
 * treats a typed null as absent, and `toNumber` returns `null` for it, so it
 * can never be summed or printed as 0.
 */
export function typedNull(reason, detail = null) {
  return Object.freeze({ absent: true, reason: reason == null ? null : String(reason), detail });
}

/** isTypedNull(v) → true for a value made by `typedNull`. */
export function isTypedNull(v) {
  return v != null && typeof v === 'object' && v.absent === true;
}

/**
 * toNumber(v) → a finite number, or `null`.
 *
 * THE coercion gate. Deliberately not `Number(v)`: `Number(null)`,
 * `Number('')`, `Number(false)` and `Number([])` are all 0, which turns a
 * missing value into a measured zero. Only a real finite number, or a
 * non-empty string that parses as one, is a number here.
 */
export function toNumber(v) {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/** isAbsent(v) → true when `toNumber(v)` would be null. */
export function isAbsent(v) {
  return toNumber(v) === null;
}

/**
 * orAbsent(v, reason, detail) → the number, or a typed null with `reason`.
 * The adapter-side way to say "this might be missing, and here is why".
 */
export function orAbsent(v, reason, detail = null) {
  const n = toNumber(v);
  return n === null ? (isTypedNull(v) ? v : typedNull(reason, detail)) : n;
}

// ── the absent vocabulary ───────────────────────────────────────────────────
//
// DESIGN-1.6 §4.2. Each reason has a full form (sentences, About card, tile
// sub-lines) and a short form of three words or fewer (cells). Vars:
//   platform, type (post type, singular), step (next capture step), date
//   (ISO or display), cause, k (readings so far).
// A missing var drops its clause rather than printing a placeholder.

function _v(vars, key) {
  const x = vars && vars[key];
  return x == null || x === '' ? null : String(x);
}
function _date(vars) {
  const d = _v(vars, 'date');
  if (!d) return null;
  const shown = fmtDay(d, vars && vars.now != null ? { now: vars.now } : undefined);
  return shown === ABSENT ? d : shown;
}

export const ABSENT_REASONS = Object.freeze({
  not_collected: Object.freeze({
    full: () => 'not collected by this app',
    short: () => 'not collected',
  }),
  not_a_metric: Object.freeze({
    full: (v) => 'not a metric on ' + (_v(v, 'platform') || 'this platform'),
    short: (v) => 'not on ' + (_v(v, 'platform') || 'platform'),
  }),
  not_for_post_type: Object.freeze({
    full: (v) => (_v(v, 'platform') || 'the platform') + " doesn't report this"
      + (_v(v, 'type') ? ' for ' + _v(v, 'type') + 's' : ''),
    short: () => 'not reported',
  }),
  platform_silent: Object.freeze({
    full: () => "the platform didn't report it",
    short: () => 'not reported',
  }),
  not_captured_yet: Object.freeze({
    full: (v) => 'not captured yet' + (_v(v, 'step') ? ' · next: ' + _v(v, 'step') : ''),
    short: () => 'not captured yet',
  }),
  capture_omits: Object.freeze({
    full: () => "this capture doesn't include it",
    short: () => 'not in capture',
  }),
  window_unrecorded: Object.freeze({
    full: () => 'window not recorded',
    short: () => 'window unknown',
  }),
  stopped: Object.freeze({
    full: (v) => 'collection stopped' + (_date(v) ? ' ' + _date(v) : '')
      + (_v(v, 'cause') ? ' (' + _v(v, 'cause') + ')' : ''),
    short: (v) => 'stopped' + (_date(v) ? ' ' + _date(v) : ''),
  }),
  no_posts_read: Object.freeze({
    full: () => 'opened the page, found no posts',
    short: () => 'no posts found',
  }),
  held_back: Object.freeze({
    full: () => 'held back: failed a check',
    short: () => 'held back',
  }),
  removed: Object.freeze({
    full: () => 'removed by the team',
    short: () => 'removed',
  }),
  source_changed: Object.freeze({
    full: (v) => 'measure changed' + (_date(v) ? ' ' + _date(v) : ''),
    short: () => 'measure changed',
  }),
  too_little_history: Object.freeze({
    full: (v) => 'not enough history yet' + (_v(v, 'k') ? ' (' + _v(v, 'k') + ' of 4)' : ''),
    short: () => 'too new',
  }),
});

export const ABSENT_REASON_KEYS = Object.freeze(Object.keys(ABSENT_REASONS));

/**
 * absentReason(reason, vars, { short }) → the reason words, or `null` for a
 * reason outside the fixed list (the caller then prints the bare dash — an
 * invented reason is worse than none).
 * `reason` may also be a typed null; its `detail` object supplies the vars.
 */
export function absentReason(reason, vars = null, { short = false } = {}) {
  let key = reason;
  let v = vars;
  if (isTypedNull(reason)) {
    key = reason.reason;
    if (v == null && reason.detail && typeof reason.detail === 'object') v = reason.detail;
  }
  const entry = key != null && Object.prototype.hasOwnProperty.call(ABSENT_REASONS, key)
    ? ABSENT_REASONS[key] : null;
  if (!entry) return null;
  return (short ? entry.short : entry.full)(v || {});
}

/**
 * fmtAbsent(reason, vars, { short }) → "— not collected by this app", or "—"
 * alone when there is no known reason. Plain text for exports, copy and aria
 * labels; the styled two-part form is `components/absence.js` (unit 1.8).
 */
export function fmtAbsent(reason = null, vars = null, opts = {}) {
  const words = absentReason(reason, vars, opts);
  return words ? ABSENT + ' ' + words : ABSENT;
}

// ── numbers ─────────────────────────────────────────────────────────────────

function _absentOut(opts) {
  return opts && Object.prototype.hasOwnProperty.call(opts, 'absent') ? opts.absent : ABSENT;
}

// A printed zero is unsigned: -0, and a tiny negative that rounds away at
// display precision ("-0", "-0.0"), print "0" — a sign on nothing is a claim.
function _isZeroText(s) {
  // Any one decimal mark (release-18: "0,0" in a comma-decimal locale).
  return /^[-+\u2212]?0(?:[^\d]0*)?$/.test(s);
}

function _minus(s) {
  if (s.charAt(0) !== '-') return s;
  return _isZeroText(s) ? s.slice(1) : MINUS + s.slice(1);
}

// 2026-09-27 perf: one cached Intl.NumberFormat per precision (toLocaleString
// builds a formatter on every call; identical output, ~40× cheaper).
// release-18: in the locale in force (setFormatLocale), Latin digits.
const _NF = new Map();
function _grouped(n, maxFrac = 3, minFrac = 0) {
  const key = maxFrac + ':' + minFrac;
  let f = _NF.get(key);
  if (!f) {
    f = new Intl.NumberFormat(_locale, { maximumFractionDigits: maxFrac, minimumFractionDigits: minFrac, numberingSystem: 'latn' });
    _NF.set(key, f);
  }
  return f.format(n);
}

/**
 * fmtCount(v, { absent, unit }) → "36,802" (exact, grouped, verbatim).
 * The headline register. Absent → "—" (or `opts.absent`). Negative → "−269"
 * (U+2212). Zero, including -0, → "0".
 */
export function fmtCount(v, opts = {}) {
  const n = toNumber(v);
  if (n === null) return _absentOut(opts);
  return _minus(_grouped(n)) + (opts.unit ? ' ' + opts.unit : '');
}

function _trimFrac(s) {
  if (s.indexOf('.') < 0) return s;
  return s.replace(/0+$/, '').replace(/\.$/, '');
}

/**
 * compactCore(n) → the compact ladder for a finite number (no absent handling).
 * One decimal at K, two at M and B, fractional trailing zeros trimmed (the
 * integer part never is: 10,000,000 is 10M). Each rung starts where the rung
 * below would round up to 1000 of itself (999,950 → 1M, never 1000K).
 */
function _compactCore(v) {
  const a = Math.abs(v);
  let s;
  if (a >= 999_995_000) s = _localDec(_trimFrac((v / 1_000_000_000).toFixed(v % 1_000_000_000 === 0 ? 0 : 2))) + 'B';
  else if (a >= 999_950) s = _localDec(_trimFrac((v / 1_000_000).toFixed(v % 1_000_000 === 0 ? 0 : 2))) + 'M';
  else if (a >= 1_000) s = _localDec(_trimFrac((v / 1_000).toFixed(v % 1_000 === 0 ? 0 : 1))) + 'K';
  else s = _grouped(v);
  return _minus(s);
}

/**
 * fmtCompact(v, { absent, unit }) → "36.8K".
 * MICRO SIZE ONLY (menu bar, axis ticks, grid badges), always shown with its
 * unit and platform, and the caller keeps the exact value reachable (title,
 * About card, screen-reader text). Absent → "—" (or `opts.absent`).
 */
export function fmtCompact(v, opts = {}) {
  const n = toNumber(v);
  if (n === null) return _absentOut(opts);
  return _compactCore(n) + (opts.unit ? ' ' + opts.unit : '');
}

/**
 * fmtRounded(v, { display, absent, unit }) → "≈ 13K".
 * For a value the PLATFORM rounded. Shows the platform's own string when one
 * was stored (`display`, e.g. "13K"), else the compact form of the number.
 */
export function fmtRounded(v, opts = {}) {
  const shown = typeof opts.display === 'string' && opts.display.trim() !== ''
    ? opts.display.trim()
    : (toNumber(v) === null ? null : _compactCore(toNumber(v)));
  if (shown === null) return _absentOut(opts);
  return APPROX + THIN + shown + (opts.unit ? ' ' + opts.unit : '');
}

/**
 * fmtSigned(v, { absent, compact }) → "+8,851", "−269", "0" (0 is unsigned).
 * A value that prints as zero at display precision (0.0001) is unsigned too.
 */
export function fmtSigned(v, opts = {}) {
  const n = toNumber(v);
  if (n === null) return _absentOut(opts);
  const body = opts.compact ? _compactCore(Math.abs(n)) : _grouped(Math.abs(n));
  if (_isZeroText(body)) return '0';
  if (n > 0) return '+' + body;
  if (n < 0) return MINUS + body;
  return body;
}

/**
 * fmtPct(p, { signed, rounded, absent }) → "2.4%".
 *
 * `p` is already a percentage (2.43 means 2.43%). One decimal. A non-zero
 * value under 0.05% prints "<0.1%" without a sign; an exact 0 prints "0%".
 * `rounded` (a change between two platform-rounded values) prints a whole
 * percent with the mark: "≈ +7%".
 */
export function fmtPct(p, opts = {}) {
  const n = toNumber(p);
  if (n === null) return _absentOut(opts);
  if (n === 0) return (opts.rounded ? APPROX + THIN : '') + '0%';
  const signOf = (x) => (opts.signed ? (x > 0 ? '+' : MINUS) : (x < 0 ? MINUS : ''));
  if (opts.rounded) {
    const whole = Math.round(Math.abs(n));
    return APPROX + THIN + (whole === 0 ? '' : signOf(n)) + _grouped(whole) + '%';
  }
  if (Math.abs(n) < 0.05) return '<0.1%';
  // Exactly one decimal in the locale's own mark ("2.0%", "2,0%"); the percent
  // sign stays attached, as the product writes it.
  const fixed = _grouped(Math.round(Math.abs(n) * 10) / 10, 1, 1);
  return signOf(n) + fixed + '%';
}

/**
 * fmtRatio(r, { absent }) → "220×", "3.0×", "12×"; near-simple fractions in
 * words: 0.47× → "about half" (also "about a third", "about a quarter").
 * Two significant figures. A ratio under 0.01 prints "<0.01×" (2026-09-25
 * w0bi: two significant figures of 1e-9 leaked exponent notation, "1e-9×").
 */
export function fmtRatio(r, opts = {}) {
  const n = toNumber(r);
  if (n === null || n < 0) return _absentOut(opts);
  if (n > 0 && n < 1) {
    if (n >= 0.45 && n <= 0.55) return 'about half';
    if (n >= 0.31 && n <= 0.36) return 'about a third';
    if (n >= 0.23 && n <= 0.27) return 'about a quarter';
  }
  if (n === 0) return '0×';
  if (n < 0.01) return '<0.01×';
  const p = n.toPrecision(2);
  const v = Number(p);
  if (v >= 100) return _grouped(Math.round(v)) + '×';
  // toPrecision never uses exponent notation for 0.01 ≤ n < 100.
  return _localDec(p) + '×';
}

/**
 * fmtAvg(avg, n, { noun, minN }) → "80.7 over 18 posts", or `null` when the
 * sample is under `minN` (10) or either figure is absent: no average line.
 */
export function fmtAvg(avg, n, { noun = 'posts', minN = 10 } = {}) {
  const a = toNumber(avg);
  const k = toNumber(n);
  if (a === null || k === null || k < minN) return null;
  return _minus(_grouped(Math.round(a * 10) / 10, 1)) + ' over ' + _grouped(k) + ' ' + noun;
}

/**
 * inferStep(value, { display, platform }) → the rounding step of a value the
 * platform rounded, or `null` when it cannot be inferred.
 *   * From the platform's own string when stored: "13K" → 1,000, "13.4K" →
 *     100, "1.2M" → 100,000.
 *   * Else 100, or 1,000 at 10,000 and above for YouTube Music.
 */
export function inferStep(value, { display = null, platform = null } = {}) {
  if (typeof display === 'string') {
    const m = /^\s*[≈~]?\s*[\d,]+(?:\.(\d+))?\s*([KMB])\s*$/i.exec(display);
    if (m) {
      const unit = { K: 1e3, M: 1e6, B: 1e9 }[m[2].toUpperCase()];
      const dec = m[1] ? m[1].length : 0;
      return unit / Math.pow(10, dec);
    }
  }
  const n = toNumber(value);
  if (n === null) return null;
  const p = String(platform || '').toLowerCase().replace(/[\s-]+/g, '_');
  if ((p === 'youtube_music' || p === 'youtubemusic' || p === 'ytm') && Math.abs(n) >= 10_000) return 1000;
  return 100;
}

/**
 * describeChange({ from, to, rounded, step, platform, toDisplay }) →
 *   { kind, delta, pct, valueText, pctText, text }
 *
 * The text of one change between two same-source readings (the arrow and
 * colour belong to deltaChip, unit 1.8). `kind`:
 *   'absent'       either end missing — `text` is null, nothing is guessed
 *   'same'         both exact and equal — "No change"
 *   'unmeasurable' rounded, and the change is under one rounding step —
 *                  "No measurable change"
 *   'up' / 'down'  a real change
 * Small-base rule: when the comparison value is under 100 the percent is
 * dropped and the base named instead: "+109 vs 77".
 * A change between rounded values carries "≈" and a whole percent.
 */
export function describeChange({ from, to, rounded = false, step = null, platform = null, toDisplay = null } = {}) {
  const a = toNumber(from);
  const b = toNumber(to);
  if (a === null || b === null) {
    return { kind: 'absent', delta: null, pct: null, valueText: null, pctText: null, text: null };
  }
  const delta = b - a;
  if (rounded) {
    const s = toNumber(step) ?? inferStep(b, { display: toDisplay, platform });
    if (s !== null && Math.abs(delta) < s) {
      return { kind: 'unmeasurable', delta, pct: null, valueText: null, pctText: null, text: NO_MEASURABLE_CHANGE };
    }
  }
  if (delta === 0) {
    return { kind: rounded ? 'unmeasurable' : 'same', delta, pct: 0, valueText: null, pctText: null,
      text: rounded ? NO_MEASURABLE_CHANGE : NO_CHANGE };
  }
  // A difference too small to print (float noise, 1000 → 1000.0001) is not
  // an "up": it is below the display step, so it is no measurable change.
  if (fmtSigned(delta) === '0') {
    return { kind: 'unmeasurable', delta, pct: null, valueText: null, pctText: null, text: NO_MEASURABLE_CHANGE };
  }
  const kind = delta > 0 ? 'up' : 'down';
  const valueText = (rounded ? APPROX + THIN : '') + fmtSigned(delta);
  if (Math.abs(a) < 100) {
    return { kind, delta, pct: null, valueText, pctText: null, text: valueText + ' vs ' + fmtCount(a) };
  }
  const pct = (delta / a) * 100;
  const pctText = fmtPct(pct, { signed: true, rounded });
  // In the combined text the leading "≈" already marks the whole statement as
  // approximate, so the percent inside the brackets drops its own mark.
  const inner = rounded ? fmtPct(pct, { signed: true, rounded: true }).replace(APPROX + THIN, '') : pctText;
  return { kind, delta, pct, valueText, pctText, text: valueText + ' (' + inner + ')' };
}

// ── dates: parsing ──────────────────────────────────────────────────────────

const _dtfCache = new Map();
function _dtf(tz) {
  let f = _dtfCache.get(tz);
  if (!f) {
    f = new Intl.DateTimeFormat(EN_US, {
      timeZone: tz, year: 'numeric', month: 'numeric', day: 'numeric',
      hour: 'numeric', minute: '2-digit', hourCycle: 'h23',
    });
    _dtfCache.set(tz, f);
  }
  return f;
}

function _validDay(y, m, d) {
  if (m < 1 || m > 12 || d < 1) return false;
  const t = new Date(Date.UTC(y, m - 1, d));
  return t.getUTCFullYear() === y && t.getUTCMonth() === m - 1 && t.getUTCDate() === d;
}

const RE_DAY = /^(\d{4})-(\d{2})-(\d{2})$/;
const RE_ISO_TIME = /^(\d{4})-(\d{2})-(\d{2})[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.\d+)?)?(Z|[+-]\d{2}:?\d{2})?$/;

/**
 * parseWhen(input, { tz, basis }) → { dayOnly, y, m, d, hh, mm, ms } | null.
 *
 * `input` is a `YYYY-MM-DD` day, an ISO timestamp, epoch milliseconds or a
 * Date. A bare day is kept exactly as stored (`dayOnly: true`). A timestamp is
 * placed on the `tz` calendar (Central by default) — unless it is exactly UTC
 * midnight, the stores' encoding of a bare day, or `basis: 'literal'`, which
 * reads the date portion as written. Anything else → `null` (absent).
 */
export function parseWhen(input, { tz = DAY_TZ, basis = 'zone' } = {}) {
  if (input == null || input === '' || typeof input === 'boolean') return null;
  if (typeof input === 'string') {
    const s = input.trim();
    let m = RE_DAY.exec(s);
    if (m) {
      const y = +m[1]; const mo = +m[2]; const d = +m[3];
      return _validDay(y, mo, d) ? { dayOnly: true, y, m: mo, d, hh: null, mm: null, ms: Date.UTC(y, mo - 1, d) } : null;
    }
    m = RE_ISO_TIME.exec(s);
    if (m) {
      const y = +m[1]; const mo = +m[2]; const d = +m[3];
      if (!_validDay(y, mo, d)) return null;
      const utcMidnight = +m[4] === 0 && +m[5] === 0 && (!m[6] || +m[6] === 0)
        && m[7] != null && /^(Z|[+-]00:?00)$/.test(m[7]);
      if (basis === 'literal' || utcMidnight) {
        return { dayOnly: true, y, m: mo, d, hh: null, mm: null, ms: Date.UTC(y, mo - 1, d) };
      }
    }
    const t = Date.parse(s);
    if (!Number.isFinite(t)) return null;
    return _zoned(t, tz);
  }
  if (typeof input === 'number') {
    if (!Number.isFinite(input) || input <= 0) return null;
    return _zoned(input, tz);
  }
  if (input instanceof Date) {
    const t = input.getTime();
    return Number.isFinite(t) ? _zoned(t, tz) : null;
  }
  return null;
}

function _zoned(ms, tz) {
  const parts = {};
  for (const p of _dtf(tz || DAY_TZ).formatToParts(new Date(ms))) parts[p.type] = p.value;
  return {
    dayOnly: false, y: +parts.year, m: +parts.month, d: +parts.day,
    hh: +parts.hour % 24, mm: +parts.minute, ms,
  };
}

/** dayKey(input, opts) → the `YYYY-MM-DD` of `input` on the Central calendar, or null. */
export function dayKey(input, opts = {}) {
  const w = parseWhen(input, opts);
  if (!w) return null;
  return w.y + '-' + String(w.m).padStart(2, '0') + '-' + String(w.d).padStart(2, '0');
}

function _dayNum(w) {
  return Math.round(Date.UTC(w.y, w.m - 1, w.d) / DAY_MS);
}

function _nowMs(opts) {
  const n = opts && opts.now;
  if (n == null) return Date.now();
  if (typeof n === 'number') return n;
  const t = n instanceof Date ? n.getTime() : Date.parse(String(n));
  return Number.isFinite(t) ? t : Date.now();
}

/**
 * The year a date must differ from to print its year. `opts.currentYear`
 * wins when given (a string or number; `null` means "unknown", which prints
 * the year always, because suppressing it would be a guess). Otherwise the
 * Central year of `opts.now` (default: the wall clock).
 */
function _currentYear(opts) {
  if (opts && Object.prototype.hasOwnProperty.call(opts, 'currentYear')) {
    const cy = opts.currentYear;
    return cy == null ? null : Number(cy);
  }
  return _zoned(_nowMs(opts), (opts && opts.tz) || DAY_TZ).y;
}

function _showYear(w, opts) {
  if (opts && opts.year === 'always') return true;
  if (opts && opts.year === 'never') return false;
  const cy = _currentYear(opts);
  return cy === null || w.y !== cy;
}

function _md(w) {
  return MONTHS[w.m - 1] + ' ' + w.d;
}

function _time(w) {
  const h12 = w.hh % 12 === 0 ? 12 : w.hh % 12;
  return h12 + ':' + String(w.mm).padStart(2, '0') + ' ' + (w.hh < 12 ? 'AM' : 'PM');
}

// ── dates: the seven formats ────────────────────────────────────────────────
//
// Shared opts: `now`, `currentYear`, `year: 'auto' | 'always' | 'never'`,
// `tz` (default Central), `basis: 'zone' | 'literal'`, `absent`.

/** fmtDay(input, opts) → "Sep 21" · "Sep 21, 2025". */
export function fmtDay(input, opts = {}) {
  const w = parseWhen(input, opts);
  if (!w) return _absentOut(opts);
  return _md(w) + (_showYear(w, opts) ? ', ' + w.y : '');
}

/**
 * fmtMoment(input, { zone }) → "Sep 21, 4:01 PM" · "Sep 21, 2025, 4:01 PM".
 * `zone: true` appends " CT" (About card only). A bare day has no time, and
 * none is invented: it prints as `fmtDay`.
 */
export function fmtMoment(input, opts = {}) {
  const w = parseWhen(input, opts);
  if (!w) return _absentOut(opts);
  const day = _md(w) + (_showYear(w, opts) ? ', ' + w.y : '');
  if (w.dayOnly) return day;
  const zone = opts.zone ? ' ' + (opts.tz && opts.tz !== DAY_TZ ? opts.tz : DAY_TZ_ABBR) : '';
  return day + ', ' + _time(w) + zone;
}

/**
 * fmtWindow(from, to, opts) → the covered period.
 *   same month:     "Sep 1–20"             (en dash, no spaces)
 *   across months:  "Aug 24 – Sep 20"      (thin-spaced en dash)
 *   across years:   "Dec 20, 2025 – Jan 5"
 *   one day:        "Sep 21"
 * The year prints once, at the end, when the window is not in the current
 * year. `from` after `to` is not a window → absent.
 */
export function fmtWindow(from, to, opts = {}) {
  const a = parseWhen(from, opts);
  const b = parseWhen(to, opts);
  if (!a || !b) return _absentOut(opts);
  const da = _dayNum(a);
  const db = _dayNum(b);
  if (da > db) return _absentOut(opts);
  if (da === db) return fmtDay(to, opts);
  const endYear = _showYear(b, opts) ? ', ' + b.y : '';
  if (a.y !== b.y) {
    return _md(a) + ', ' + a.y + THIN + EN_DASH + THIN + _md(b) + endYear;
  }
  if (a.m === b.m) return _md(a) + EN_DASH + b.d + endYear;
  return _md(a) + THIN + EN_DASH + THIN + _md(b) + endYear;
}

/** daysApart(from, to, opts) → whole calendar days from `from` to `to`, or null. */
export function daysApart(from, to, opts = {}) {
  const a = parseWhen(from, opts);
  const b = parseWhen(to, opts);
  if (!a || !b) return null;
  return _dayNum(b) - _dayNum(a);
}

function _days(n) {
  return n === 1 ? '1 day' : _grouped(n) + ' days';
}

/**
 * fmtCompare(from, to, { gapAfterDays }) → "Sep 14 → Sep 21 · 7 days".
 * From one reading to another; never collapsed to a window form. Each end
 * follows the `fmtDay` year rule. `gapAfterDays` (Rule W uses 10) appends
 * " (gap)" when the readings are further apart than that.
 */
export function fmtCompare(from, to, opts = {}) {
  const a = parseWhen(from, opts);
  const b = parseWhen(to, opts);
  if (!a || !b) return _absentOut(opts);
  const n = _dayNum(b) - _dayNum(a);
  if (n < 0) return _absentOut(opts);
  const span = n === 0 ? 'same day' : _days(n);
  const gap = opts.gapAfterDays != null && n > opts.gapAfterDays ? ' (gap)' : '';
  return fmtDay(from, opts) + ' ' + ARROW + ' ' + fmtDay(to, opts) + ' · ' + span + gap;
}

/** The words under two minutes: a house phrase, not Intl's terse "now". */
export const JUST_NOW = 'just now';

// The product's copy is English, so the age WORDS stay English in every
// region (an English sentence never ends "vor 3 Stunden"); an English
// regional locale (en-GB, en-AU, …) is used as is.
function _rtfLocale() {
  return /^en(?:-|$)/i.test(_locale) ? _locale : 'en';
}

function _rtf() {
  if (!_RTF) {
    try {
      _RTF = new Intl.RelativeTimeFormat(_rtfLocale(), { numeric: 'auto', style: 'long' });
    } catch (_) {
      _RTF = new Intl.RelativeTimeFormat(EN_US, { numeric: 'auto', style: 'long' });
    }
  }
  return _RTF;
}

/**
 * fmtRelative(input, { now, maxDays, tz }) → the relative age in words, or
 * `null` when there is none to print (absent, older than `maxDays` — 60 by
 * default; pass Infinity for an elapsed label that never stops — or in the
 * future beyond clock skew). THE one ladder (release-18: the words come from
 * Intl.RelativeTimeFormat in the format locale, long style, numeric 'auto'):
 *   just now (< 2 min) · N minutes ago · N hours ago (< 24 hr) · yesterday ·
 *   N days ago.
 * A bare day has no time: "today", "yesterday", "N days ago".
 * Days are counted on the day basis (DAY_TZ), like every day label here.
 */
export function fmtRelative(input, opts = {}) {
  const w = parseWhen(input, opts);
  if (!w) return null;
  const maxDays = opts.maxDays == null ? 60 : Number(opts.maxDays);
  const nowMs = _nowMs(opts);
  const today = _zoned(nowMs, opts.tz || DAY_TZ);
  const dd = _dayNum(today) - _dayNum(w);
  const rtf = _rtf();
  if (w.dayOnly) {
    if (dd < 0 || dd > maxDays) return null;
    return rtf.format(-dd, 'day');
  }
  const diff = nowMs - w.ms;
  if (diff < 0) return diff > -10 * 60_000 ? JUST_NOW : null; // clock skew only
  const min = Math.floor(diff / 60_000);
  if (min < 2) return JUST_NOW;
  if (min < 60) return rtf.format(-min, 'minute');
  // Under a day, hours are more precise than the calendar ("2 hours ago" just
  // after midnight, not "yesterday"); a paired date carries the day.
  if (min < 24 * 60) return rtf.format(-Math.floor(min / 60), 'hour');
  const days = Math.max(1, dd);
  if (days > maxDays) return null;
  return rtf.format(-days, 'day');
}

/**
 * fmtAgeWords(input, { now }) → the relative half of an age (`fmtRelative`
 * with the 60-day stop). Print it only beside its date (`fmtAge` does both).
 */
export function fmtAgeWords(input, opts = {}) {
  return fmtRelative(input, { ...opts, maxDays: 60 });
}

/**
 * fmtDayOffset(n) → a whole-calendar-day offset in the one Intl ladder:
 * 0 "today", -1 "yesterday", 1 "tomorrow", -3 "3 days ago", 2 "in 2 days".
 * For surfaces that already hold a day count (no instant to hand fmtRelative).
 * null when n is not an integer.
 */
export function fmtDayOffset(n) {
  return fmtUnitOffset(n, 'day');
}

/**
 * fmtUnitOffset(n, unit) → the same ladder in 'day' | 'week' | 'month'
 * ("3 weeks ago", "in 2 months"). null for a non-integer or unknown unit.
 */
export function fmtUnitOffset(n, unit = 'day') {
  const v = Number(n);
  if (!Number.isInteger(v)) return null;
  if (unit !== 'day' && unit !== 'week' && unit !== 'month') return null;
  // -0 prints "today" either way; normalise so the sign never leaks.
  return _rtf().format(v === 0 ? 0 : v, unit);
}

/**
 * fmtAgoWords(input, { now }) → "5 minutes ago", "3 hours ago", "12 days ago"
 * with no 60-day stop — for a compact chip that has no room for the paired
 * date (put the date in its title). "just now" for a future instant (clock
 * skew); null when the instant is unreadable.
 */
export function fmtAgoWords(input, opts = {}) {
  if (!parseWhen(input, opts)) return null;
  return fmtRelative(input, { ...opts, maxDays: Infinity }) || JUST_NOW;
}

/** fmtAge(input, opts) → "Sep 21 · 4 days ago", or the date alone past 60 days. */
export function fmtAge(input, opts = {}) {
  const day = fmtDay(input, opts);
  if (!parseWhen(input, opts)) return day;
  const words = fmtAgeWords(input, opts);
  return words ? day + ' · ' + words : day;
}

/**
 * fmtDayOnly(input, { estimatedFrom }) → "~Sep 19 (day only)" for a date
 * known only to the day (spreadsheet posts, midnight-stored posts, run start
 * times standing in for dates), or "~Sep 16 · estimated from "5d"" for a date
 * worked back from a platform's relative label.
 */
export function fmtDayOnly(input, opts = {}) {
  const w = parseWhen(input, opts);
  if (!w) return _absentOut(opts);
  const day = '~' + _md(w) + (_showYear(w, opts) ? ', ' + w.y : '');
  const est = opts.estimatedFrom == null ? '' : String(opts.estimatedFrom).trim();
  return est ? day + ' · estimated from "' + est + '"' : day + ' (day only)';
}

/**
 * fmtAxis(input, { unit }) → a tick label on a calendar boundary.
 *   unit 'day'   → "Jul 1"
 *   unit 'month' → "Jul", and "Jan 2026" on a year boundary
 *                  (`withYear: true` → "Jul 2026" on every tick)
 *   unit 'year'  → "2026"
 */
export function fmtAxis(input, { unit = 'day', withYear = false, ...opts } = {}) {
  const w = parseWhen(input, opts);
  if (!w) return _absentOut(opts);
  if (unit === 'year') return String(w.y);
  if (unit === 'month') return MONTHS[w.m - 1] + (withYear || w.m === 1 ? ' ' + w.y : '');
  return _md(w);
}

/**
 * fmtMonth(input, opts) → "May" · "May 2025": a month named on its own (a
 * label, not an axis tick), with the fmtDay year rule — the year only when it
 * is not the current year.
 */
export function fmtMonth(input, opts = {}) {
  const w = parseWhen(input, opts);
  if (!w) return _absentOut(opts);
  return MONTHS[w.m - 1] + (_showYear(w, opts) ? ' ' + w.y : '');
}

/**
 * fmtAxisTicks(inputs, { unit, now, currentYear, absent }) → one label per
 * tick of an axis whose ticks are NOT on calendar boundaries (evenly thinned
 * capture dates). The year prints only at a year boundary (2026-09-25 w0bi):
 * on the first tick when its year is not the current year, and on the first
 * tick of every later year. Never on every tick.
 *   unit 'day'   → "Dec 28, 2025" · "Jan 4, 2026" · "Jan 11" · …
 *                  (all in the current year: "Sep 1" · "Sep 8" · …)
 *   unit 'month' → "Nov 2025" · "Dec" · "Jan 2026" · "Feb" · …
 * An unreadable input keeps its slot and prints the absent form.
 */
export function fmtAxisTicks(inputs, opts = {}) {
  const unit = opts.unit === 'month' ? 'month' : 'day';
  const cy = _currentYear(opts);
  let prevY = null;
  return (Array.isArray(inputs) ? inputs : []).map((input) => {
    const w = parseWhen(input, opts);
    if (!w) return _absentOut(opts);
    const boundary = prevY === null ? (cy === null || w.y !== cy) : w.y !== prevY;
    prevY = w.y;
    if (unit === 'month') return MONTHS[w.m - 1] + (boundary ? ' ' + w.y : '');
    return _md(w) + (boundary ? ', ' + w.y : '');
  });
}

// ── as of / through ─────────────────────────────────────────────────────────

/**
 * The metric kinds whose value covers a window (verb "through").
 * `monthly_listeners` (2026-09-25 optimize-16 w1bi, unit 1.8): monthly
 * listeners whose window length was never stored. The clone DB holds 54
 * applemusic and 54 soundcloud monthly_listeners rows with no window_label;
 * `monthly_listeners_28d` would claim 28 days with no stored basis. It is
 * still a window (so "through"), but it names no day count.
 */
export const WINDOW_METRIC_KINDS = Object.freeze([
  'monthly_listeners_28d', 'monthly_listeners', 'listeners_7d', 'listeners_28d', 'listeners_365d',
]);

/** Every metric kind of the passport contract (DESIGN-1.6 §4.1). */
export const METRIC_KINDS = Object.freeze([
  'followers', 'subscribers', 'page_likes', 'fans', 'monthly_listeners_28d', 'monthly_listeners',
  'listeners_7d', 'listeners_28d', 'listeners_365d', 'plays', 'spins', 'views',
  'video_plays', 'streams', 'likes', 'saves', 'ratio', 'average',
]);

/**
 * basisVerb(kind) → "through" for a windowed metric kind, "as of" for
 * everything else. From `metric.kind`, never from the platform.
 */
export function basisVerb(kind) {
  return WINDOW_METRIC_KINDS.indexOf(String(kind || '')) >= 0 ? 'through' : 'as of';
}

/**
 * fmtAsOf({ kind, dataDate, capturedAt, lagNormalDays }, { withAge, now })
 *   → "as of Sep 21" · "through Sep 20" · "through Sep 20 · captured Sep 23"
 *
 * "captured {date}" is added only when the capture lag (days from the data
 * date to the capture) differs from the source's normal lag. With no normal
 * lag on record, a difference cannot be claimed, so nothing is added.
 * `withAge` adds the age: "as of Sep 21 · 4 days ago" (block heads).
 */
export function fmtAsOf({ kind, dataDate, capturedAt = null, lagNormalDays = null } = {}, opts = {}) {
  const day = fmtDay(dataDate, opts);
  if (!parseWhen(dataDate, opts)) return _absentOut(opts);
  let out = basisVerb(kind) + ' ' + day;
  if (opts.withAge) {
    const words = fmtAgeWords(dataDate, opts);
    if (words) out += ' · ' + words;
  }
  const normal = toNumber(lagNormalDays);
  const lag = capturedAt != null ? daysApart(dataDate, capturedAt, opts) : null;
  if (normal !== null && lag !== null && lag !== normal) out += ' · captured ' + fmtDay(capturedAt, opts);
  return out;
}

/**
 * dayBasisNote({ readings, posts }) → the footer line that names the day
 * basis each part of a block uses, e.g. "Readings: Central days · posts: UTC
 * days". With no argument, `DAY_BASIS_NOTE`.
 */
export function dayBasisNote(bases = null) {
  if (!bases) return DAY_BASIS_NOTE;
  const name = (b) => (b === 'utc' || b === 'UTC' ? 'UTC days' : 'Central days');
  const parts = [];
  if (bases.readings) parts.push('readings: ' + name(bases.readings));
  if (bases.posts) parts.push('posts: ' + name(bases.posts));
  if (!parts.length) return DAY_BASIS_NOTE;
  parts[0] = parts[0].charAt(0).toUpperCase() + parts[0].slice(1);
  return parts.join(' · ');
}

// ── copy lint (shared by tests over formatters and rendered HTML) ───────────

const MON = '(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)';
const DISPLAY_DATE = MON + ' \\d{1,2}(?:, \\d{4})?';

/**
 * formatLint(text, { window, metricKind }) → [{ rule, match }].
 *
 * The §4.2 lint, as data. Quoted spans (a platform's own label, e.g. "5d")
 * are ignored. Rules:
 *   iso-date · slash-date · bare-age · upper-month · hyphen-window ·
 *   arrow-window-suffix · to-in-window (with `window: true`) ·
 *   through-on-point (with a point `metricKind`)
 */
export function formatLint(text, { window = false, metricKind = null } = {}) {
  const s = String(text == null ? '' : text).replace(/"[^"]*"|“[^”]*”/g, '""');
  const out = [];
  const hit = (rule, re) => { const m = re.exec(s); if (m) out.push({ rule, match: m[0] }); };
  hit('iso-date', /\b\d{4}-\d{2}-\d{2}\b/);
  hit('slash-date', /\d{2}\/\d{2}/);
  hit('bare-age', /\b\d+(?:d|h|m|w)\b(?:\s+ago)?/);
  hit('upper-month', /\b(?:JAN|FEB|MAR|APR|MAY|JUN|JUL|AUG|SEP|OCT|NOV|DEC)\b/);
  hit('hyphen-window', new RegExp(DISPLAY_DATE + '\\s*-\\s*' + '(?:' + MON + ' )?\\d{1,2}\\b'));
  hit('arrow-window-suffix', new RegExp('→\\s*' + DISPLAY_DATE + '\\s*(?:\\(|·)?\\s*\\d+(?:-day|d)\\b'));
  if (window) hit('to-in-window', new RegExp('\\bto ' + MON + ' \\d'));
  if (metricKind != null && basisVerb(metricKind) === 'as of') hit('through-on-point', /\bthrough\b/);
  return out;
}
