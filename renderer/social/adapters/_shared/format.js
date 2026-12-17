// adapters/_shared/format.js — the number, date and movement registers.
//
// Unit U-08 (overnight renderer port, W0-A). Three laws land here:
//
//   H-11  Compact abbreviations (`1.24M`) are ALWAYS backed by an exact
//         accessible value; every chart has an exact-record path.
//   A29   A date NEVER wraps.  (`pr()` / `dsp()` / `nw()` are the mechanism.)
//   H-9   The movement statement is 4-PART AND INSEPARABLE: exact value +
//         signed absolute change + signed % + interval.
//         e.g. `18,412 followers · +312 (+1.7%) · Mar 2 → Mar 15 · 13 days
//         · 12/14 expected captures`
//
// TWO REGISTERS, AND KEEPING THEM APART IS THE POINT.
//   exact()   — the HEADLINE register. Full, grouped, verbatim. Every figure a
//               surface leads with prints through this.
//   compact() — the AXIS / LEGEND register only. The artifact is explicit:
//               "Compact axis/legend numerals. Never used for the headline
//               figure — that one is always printed in full, verbatim."
// `figureHTML()` is the door between them: it will not emit a compact numeral
// without the exact one beside it in the accessibility tree.
//
// Renderer law: vanilla JS/ESM, pure functions, no DOM reads, no fetch, no Node.
// HTML-emitting helpers escape every interpolated value.
//
// 2026-09-25 optimize-16 w0b (unit 0.6): THE FORMAT KERNEL is now
// `lib/passport-format.js` (DESIGN-1.6 §4.2). Every number and date below
// DELEGATES to it; this file keeps its exported names, its `null` contracts
// and its HTML helpers (`nw`, `dsp`, `pr`, `figureHTML`). What changed for
// callers, on purpose:
//   * every number prints U+2212 for a minus (`−269`, `−1.5K`), and
//     `compact` stays identical to lib.js `formatCompactNumber`;
//   * compact uses uppercase `K` (`36.8K`), matching the platforms' own strings;
//   * `signedPct().text` is one decimal (`+1.7%`), `<0.1%` below 0.05%;
//   * a platform-rounded figure is marked `≈ 13K` (thin space), not `~13K`;
//   * the display date carries a comma before a year (`Aug 4, 2025`);
//   * the movement interval is the comparison form (`Mar 2 → Mar 15 · 13 days`),
//     and a base from 1 to 99 prints the base instead of a percent
//     (`+109 vs 77`); a measured-zero base still refuses with reason 'zero'.
import { escapeHtml, formatCompactNumber } from '../../lib.js';
import { datasetYear, daysBetween } from './dataset-clock.js';
import { isRounded } from './provenance.js';
import {
  MONTHS as KERNEL_MONTHS, APPROX, THIN, ARROW,
  toNumber, fmtCount, fmtSigned, fmtPct, fmtDay,
} from '../../lib/passport-format.js';

/** The non-breaking space A29 is enforced with. */
const NBSP = '&nbsp;';

/** Month abbreviations for the display date register. */
export const MONS = KERNEL_MONTHS;

// ── numbers ─────────────────────────────────────────────────────────────────

/**
 * _num(x) → a finite number, or NaN.
 *
 * THE ONE COERCION GATE, and every numeric export below goes through it. The
 * reason it is not `Number(x)` is the A5 law: `Number(null)`, `Number('')`,
 * `Number([])` and `Number(false)` are all **0**, so a bare `Number()` turns a
 * MISSING value into a MEASURED ZERO — silently merging the two states the
 * register says must never merge, in the one place a reviewer would not look.
 * Only a real number, or a non-empty string that parses as one, is a number
 * here. (Caught by U-08's own probe: `signedPct(5, null)` reported `reason:
 * 'zero'` — "the baseline was measured at zero" — for a baseline that was
 * simply absent.)
 */
function _num(x) {
  const v = toNumber(x); // the kernel's gate: null for anything that is not a number
  return v === null ? NaN : v;
}

/**
 * exact(n) → the full grouped figure, or `null`.
 *
 * `null` — never `'0'`, never `'—'` — for anything that is not a finite number.
 * H-2 (FLOOR) forbids rendering a fake zero, and a formatter that coerces
 * `null` to `0` is the single easiest way to ship one. The caller decides what
 * absence looks like (U-09's typed-absent engine); this function's job is to
 * refuse rather than to guess.
 */
export function exact(n) {
  return fmtCount(n, { absent: null });
}

/**
 * compact(n) → `1.24M` / `18.4K` / `412`, or `null`.
 *
 * 2026-09-25 optimize-16 w0b: the ladder now lives in the format kernel
 * (`lib/passport-format.js` `fmtCompact`), uppercase `K`; it stays identical
 * to lib.js `formatCompactNumber` (U+2212 minus).
 * The history below describes the same ladder.
 *
 * Ported from the contract's `kfmt` (TODAY-REFINED.html:2635-2640): two decimal
 * places at M, one at k, trailing zeros trimmed, lowercase `k`.
 *
 * RECORDED DEVIATION (L1) — D-U08-3, a correctness fix, not a redesign.
 * The artifact's trailing-zero trim on the M branch is `.replace(/\.?0+$/,'')`,
 * which strips trailing zeros from the INTEGER part too. `kfmt(10000000)`
 * therefore returns `'1M'` — ten million printed as one million. Verified
 * against the artifact's own expression: `(10000000/1000000).toFixed(0)` is
 * `'10'`, and `/\.?0+$/` matches its final `0`. The port trims the fractional
 * part only. Every other value the artifact's version prints is unchanged.
 *
 * SD-U08-2 (resolved 2026-09-24): the artifact had no `B` rung, so 1.24 billion
 * printed as `1240M`; a `B` rung now exists. Each rung starts where the rung
 * below would round up to 1000 (999,950 prints `1M`, never `1000k`).
 *
 * 2026-09-24 optimize-16 C2: this is now THE app-wide compact ladder. The
 * implementation lives in `lib.js`'s `formatCompactNumber` (moved there so
 * lib.js need not import this file — format.js already imports lib.js), and
 * `compact()` delegates to it. Same output, same `null` contract.
 */
export function compact(n) {
  return formatCompactNumber(n);
}

/**
 * signed(n) → the exact figure with an explicit sign, or `null`.
 * Kernel `fmtSigned`: `+8,851`, `−269` (U+2212). Zero prints as `0`,
 * unsigned — a flat interval is not a gain.
 */
export function signed(n) {
  return fmtSigned(n, { absent: null });
}

/** signedCompact(n) → the same, in the axis/legend register. */
export function signedCompact(n) {
  return fmtSigned(n, { absent: null, compact: true });
}

/**
 * signedPct(change, base) → { pct, text, reason }
 *
 * THE TYPED PERCENT. It returns `null` when a percentage is not defined — never
 * `NaN`, never `Infinity`, never `0%`.
 *
 *   reason `null`      — `pct` is a real number and `text` is `+1.72%`
 *   reason `'zero'`    — the baseline is a MEASURED ZERO. A percentage against
 *                        zero is undefined; the zero itself is a data state,
 *                        not an error, and the caller says so.
 *   reason `'missing'` — there is no usable baseline, or no change. This is an
 *                        ABSENT capture, not a zero, and the two never merge.
 *
 * A5 / U-09: `'zero'` and `'missing'` are the two reasons U-09's typed-null
 * engine (`relPct` and family) also types. U-09 depends on U-08 — build on THIS
 * function rather than writing a second implementation of the same distinction;
 * unifying four of those is the whole of register A6.
 */
export function signedPct(change, base) {
  const c = _num(change);
  const b = _num(base);
  if (!Number.isFinite(c) || !Number.isFinite(b)) return { pct: null, text: null, reason: 'missing' };
  if (b === 0) return { pct: null, text: null, reason: 'zero' };
  const pct = (c / b) * 100;
  if (!Number.isFinite(pct)) return { pct: null, text: null, reason: 'missing' };
  return { pct, text: fmtPct(pct, { signed: true }), reason: null };
}

/**
 * figure(value, opts) → { ok, exact, compact, text, aria, rounded }
 *
 * The H-11 pairing, as data. `opts.unit` is appended to both registers so the
 * accessible value is a whole statement rather than a bare numeral.
 * `opts.source` is a raw provenance vocabulary: when it resolves to a rounded
 * origin BOTH registers carry the `~` (H-8), because an approximation stays an
 * approximation at every zoom level.
 *
 * `ok:false` with both registers `null` is the honest answer for a value that
 * is not a number. The caller renders U-09's typed-absent form.
 */
export function figure(value, { unit = '', source = null } = {}) {
  const e = exact(value);
  const c = compact(value);
  if (e === null || c === null) {
    return { ok: false, exact: null, compact: null, text: null, aria: null, rounded: false };
  }
  const rounded = source != null && isRounded(source);
  const suffix = unit ? ' ' + unit : '';
  // DESIGN-1.6 §1.1: the platform-rounded mark is "≈" + thin space (`~` is retired).
  const mark = (s) => (rounded ? APPROX + THIN + s : s);
  return {
    ok: true,
    exact: mark(e) + suffix,
    compact: mark(c) + suffix,
    text: mark(e) + suffix,
    aria: mark(e) + suffix,
    rounded,
  };
}

/**
 * figureHTML(value, opts) → the compact numeral WITH its exact value bound to it.
 *
 * This is the mechanical form of H-11. There is no way to call it and get a
 * compact numeral on its own: the exact figure always ships in the same span,
 * in `.sr-only` text for assistive technology and in `title` for a pointer.
 * `opts.register` chooses which one is VISIBLE (`'compact'` by default;
 * `'exact'` for a headline), and the other is still carried.
 *
 * Returns `''` for a non-number — an empty string, not a zero and not a dash,
 * so the caller's typed-absent state is what fills the slot.
 */
export function figureHTML(value, { unit = '', source = null, register = 'compact', className = '' } = {}) {
  const f = figure(value, { unit, source });
  if (!f.ok) return '';
  const visible = register === 'exact' ? f.exact : f.compact;
  const cls = className ? 'fig ' + className : 'fig';
  return '<span class="' + escapeHtml(cls) + '" title="' + escapeHtml(f.exact) + '">'
    + '<span aria-hidden="true">' + escapeHtml(visible) + '</span>'
    + '<span class="sr-only">' + escapeHtml(f.exact) + '</span>'
    + '</span>';
}

// ── dates: the display register, and A29 ────────────────────────────────────

/**
 * dspRaw(iso) → `Aug 4` / `Aug 4, 2025`, unescaped, unwrapped.
 *
 * Faces print the DISPLAY form; the ISO string stays in popovers, stamps and
 * every engine-facing byte. The year prints whenever it is NOT the dataset's
 * own year, because "Aug 4" for a 2025 capture is a false claim about which
 * August. When the dataset clock is unseeded the year ALWAYS prints — with no
 * dataset year to compare against, suppressing it would be a guess.
 *
 * A value that is not a bare ISO date is returned unchanged.
 */
export function dspRaw(iso) {
  const s = String(iso == null ? '' : iso);
  // S9 live-QA M2 defect 9 — a full ISO-8601 TIMESTAMP is a date too.
  // The pattern accepted only a bare `YYYY-MM-DD`, so a stored
  // `1995-08-01T00:00:00Z` (what the releases store holds) fell through the
  // guard and was printed raw on the Music release rail. The date portion is
  // read; the time portion is not invented into a local day, so no timezone
  // claim is made that the caller did not already make.
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ].*)?$/.exec(s);
  if (!m) return s;
  // Kernel `fmtDay` on the date portion as written (basis 'literal'), with the
  // DATASET year as "current" (unseeded → `null` → the year always prints).
  const out = fmtDay(m[1] + '-' + m[2] + '-' + m[3], { basis: 'literal', currentYear: datasetYear(), absent: null });
  return out === null ? s : out;
}

/**
 * nw(text) → escaped, and UNBREAKABLE.
 *
 * A29's mechanism. Two belts, deliberately: the `.nd` class is the contract's
 * own nowrap hook, and every interior space becomes a non-breaking space so the
 * run holds together whether or not `.nd` has a stylesheet rule yet. U-08 owns
 * no CSS partial, so the entity is what actually enforces the law tonight —
 * see SD-U08-4.
 */
export function nw(text) {
  const s = escapeHtml(text == null ? '' : text);
  return '<span class="nd">' + s.replace(/ /g, NBSP) + '</span>';
}

/** dsp(iso) → a date as it may appear on a face: display form, escaped, unbreakable. */
export function dsp(iso) {
  return nw(dspRaw(iso));
}

/**
 * The tokens `pr()` protects: a bare ISO date, or an already-composed display
 * date with an optional year.
 */
export const DATE_TOKEN =
  /\d{4}-\d{2}-\d{2}|(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s\d{1,2}(?:,?\s\d{4})?/g;

/**
 * pr(sentence) → FACE PROSE: escaped, dates converted to the display register,
 * every date unbreakable.
 *
 * The one place a full sentence prints on a face is an empty/absent-state
 * block, and those sentences name capture dates. This escapes the string,
 * converts every ISO token in it to the display form, and makes each one
 * unbreakable — IN THAT ORDER, so a date can never be split by the wrap and can
 * never appear in two registers on the same card.
 *
 * The ISO spelling survives untouched wherever it belongs: notes, stamps and
 * popovers do not pass through here.
 */
export function pr(sentence) {
  return escapeHtml(sentence == null ? '' : sentence).replace(DATE_TOKEN, (m) => {
    const shown = /^\d{4}-/.test(m) ? dspRaw(m) : m;
    return '<span class="nd">' + shown.replace(/ /g, NBSP) + '</span>';
  });
}

/**
 * prText(sentence) → pr() as PLAIN TEXT, for a renderer that escapes for
 * itself (the kit's empty state, components/kit/empty.js): the same dates in
 * the same display register, each kept unbreakable by U+00A0 between its
 * words instead of a `.nd` span. Not escaped — the caller escapes.
 */
export function prText(sentence) {
  return String(sentence == null ? '' : sentence).replace(DATE_TOKEN, (m) => {
    const shown = /^\d{4}-/.test(m) ? dspRaw(m) : m;
    return shown.replace(/ /g, '\u00a0');
  });
}

// ── movement: 4 parts, inseparable ──────────────────────────────────────────

/**
 * The four parts, named. Exported as DOCUMENTATION of what the statement owes,
 * not as an accessor — there is deliberately no way to render one of them.
 */
export const MOVEMENT_PARTS = Object.freeze(['value', 'change', 'percent', 'interval']);

/**
 * movementStatement(spec) → { ok, text, html, reason }
 *
 * H-9. The statement is 4-PART AND INSEPARABLE, and inseparability is enforced
 * by this returning the WHOLE thing or nothing: when any required part cannot
 * be computed honestly, `ok` is `false`, `text`/`html` are `null`, and `reason`
 * names the part that is missing. There is no partial render, because a
 * movement shown without its interval, or a change shown without its baseline
 * percentage, is the misleading half of a true statement.
 *
 * spec = {
 *   value,                 the exact END value
 *   unit,                  'followers' — appended to the value
 *   change,                the signed absolute change
 *   base,                  the baseline the percent is against; defaults to
 *                          value − change (the START value)
 *   from, to,              interval ends, ISO dates
 *   observed, expected,    optional 5th clause: `12/14 expected captures`
 * }
 *
 * Reasons: 'value' · 'change' · 'interval' · and the two typed percent reasons
 * 'zero' (a measured zero baseline) and 'missing' (no usable baseline) passed
 * straight through from `signedPct`, so the caller can say WHICH kind of
 * silence it is rather than printing one blank for both (A5).
 */
export function movementStatement({
  value, unit = '', change, base, from, to, observed, expected,
} = {}) {
  const refuse = (reason) => ({ ok: false, text: null, html: null, reason });

  const vExact = exact(value);
  if (vExact === null) return refuse('value');

  const cSigned = signed(change);
  if (cSigned === null) return refuse('change');

  // The baseline defaults to the START value. It is derived only when BOTH ends
  // are real numbers — deriving it from a coerced `null` would manufacture the
  // measured-zero baseline `_num` exists to prevent.
  const baseline = base === undefined || base === null
    ? (Number.isFinite(_num(value)) && Number.isFinite(_num(change)) ? _num(value) - _num(change) : null)
    : base;
  // DESIGN-1.6 §4.2 small-base rule: under 100 the percent is noise, so the
  // change names its base instead ("+109 vs 77"). A missing baseline still
  // refuses (A5: 'missing' is not a small base), and so does a MEASURED-ZERO
  // baseline (reason 'zero', as before the kernel): "+14 vs 0" / "0 vs 0"
  // would present a first reading as a movement.
  const bNum = _num(baseline);
  let changeTxt;
  if (Number.isFinite(bNum) && bNum !== 0 && Math.abs(bNum) < 100) {
    changeTxt = cSigned + ' vs ' + exact(bNum);
  } else {
    const pct = signedPct(change, baseline);
    if (pct.text === null) return refuse(pct.reason);
    changeTxt = cSigned + ' (' + pct.text + ')';
  }

  const elapsed = daysBetween(from, to);
  if (elapsed === null) return refuse('interval');

  // The comparison form (kernel `fmtCompare`): "Mar 2 → Mar 15 · 13 days".
  const span = elapsed === 0 ? 'same day' : Math.abs(elapsed) === 1 ? elapsed + ' day' : elapsed + ' days';
  const fromTxt = dspRaw(from);
  const toTxt = dspRaw(to);

  const parts = [
    vExact + (unit ? ' ' + unit : ''),
    changeTxt,
    fromTxt + ' ' + ARROW + ' ' + toTxt + ' · ' + span,
  ];
  const htmlParts = [
    escapeHtml(vExact + (unit ? ' ' + unit : '')),
    escapeHtml(changeTxt),
    nw(fromTxt) + ' ' + ARROW + ' ' + nw(toTxt) + ' · ' + escapeHtml(span),
  ];

  // The optional fifth clause. It prints only when the DENOMINATOR is known:
  // an expected-capture count the caller cannot supply must not be implied by
  // omission (CAP-40/41), and `observed` alone would read as a total.
  const obs = Number(observed);
  const exp = Number(expected);
  if (Number.isFinite(obs) && Number.isFinite(exp) && exp > 0) {
    const clause = obs + '/' + exp + ' expected captures';
    parts.push(clause);
    htmlParts.push(escapeHtml(clause));
  }

  return { ok: true, text: parts.join(' · '), html: htmlParts.join(' · '), reason: null };
}

/**
 * rateStatement({ change, from, to }) → { ok, text, reason }
 *
 * H-9's second sentence, for a bar that spans an interval rather than a point:
 * "A 13-day bar reads `+312 over 13 days · +24/day`." Same refusal contract as
 * `movementStatement` — a per-day rate over an interval that cannot be measured
 * is not a rate.
 */
export function rateStatement({ change, from, to } = {}) {
  const c = _num(change);
  if (!Number.isFinite(c)) return { ok: false, text: null, reason: 'change' };
  const elapsed = daysBetween(from, to);
  if (elapsed === null) return { ok: false, text: null, reason: 'interval' };
  if (elapsed === 0) return { ok: false, text: null, reason: 'zero-span' };
  const dayWord = Math.abs(elapsed) === 1 ? 'day' : 'days';
  const perDay = c / elapsed;
  const rounded = perDay > 0 ? Math.floor(perDay) : Math.ceil(perDay);
  return {
    ok: true,
    text: signed(c) + ' over ' + elapsed + ' ' + dayWord + ' · ' + signed(rounded) + '/day',
    reason: null,
  };
}
