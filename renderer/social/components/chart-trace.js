// components/chart-trace.js — THE TRACE: the shared evidence layer of the
// chart kit (GROUND-TRUTH-DIGEST §2.12, DATA-VISUALIZATION-SYSTEM §3/§8).
//
// The digest ratifies ONE public data-reading concept, in three parts:
//   Level    — the observed signal (chart-lines.js already owns this).
//   Movement — exact value + signed absolute change + signed % + interval,
//              "4-part and INSEPARABLE" (movementStatement below).
//   Evidence — the Capture Cadence Rail + the Honest Gap + a provenance line
//              (captureCadenceRail / honestGapBands / evidenceLine below).
//
// WHY THIS MODULE EXISTS: before this file, none of these primitives existed
// anywhere in the kit — Timeline, Explore and the Music release dossier each
// carried an in-file comment ADMITTING the gap and each was about to hand-roll
// its own. Every one of them is a named hard law, so it is built ONCE here and
// the screens call helpers instead of copying markup.
//
// DEPENDENCY DIRECTION (same one-way law as chart-core.js): this module imports
// ONLY from ../lib.js and ./chart-core.js. chart-lines.js imports FROM here;
// this module must never import from it, or from charts.js, or a cycle
// appears.
//
// Renderer law: vanilla JS/ESM, pure string functions — no DOM, no fetch.
// escapeHtml() every interpolated string. Numbers in SVG geometry via
// Number(...).toFixed(n) — never user text in a coordinate.
import { escapeHtml } from '../lib.js';
import { fmtCount } from '../lib/passport-format.js';

// ─── Honest Gap hatch geometry ───────────────────────────────────────────────
// The CSS side of the ritual (COMPONENT-CODEX "New tokens requested": the
// --gap-hatch-* family) is a COMPONENT-RECIPE alias layer declared on
// `.honest-gap` in styles/10-charts.css, because :root token declarations live
// in 00-base.css which this cluster does not own. See that block for the exact
// :root promotion the token owner should make.
//
// SVG cannot read a CSS custom property into a `patternTransform` angle or a
// `<pattern>` width, so the GEOMETRY of the hatch is these two constants and
// the COLOR comes from the tokens. Both sides use 6px / 45° so the SVG chart
// hatch, the table-cell hatch and the coverage-strip hatch look like one asset.
export const GAP_HATCH_SIZE = 6;
export const GAP_HATCH_ANGLE = 45;

// Module-level UID counter for unique <pattern> ids (mirrors chart-lines.js's
// own _uidCounter — charts are pure string functions and this is the one
// permitted module-level mutable: an incrementing integer, not DOM state).
let _uid = 0;

// _num / _clamp01 — the ONE numeric gate for this module. They deliberately
// reject null / undefined / '' rather than letting Number() coerce them to 0:
// "treating missing, private, unsupported, or pending as zero" is the first
// banned anti-pattern in DATA-VISUALIZATION-SYSTEM §15, and a coercing helper
// is exactly how that bug gets in (a null baseline would silently become a
// 0 baseline and print a confident percent off nothing).
function _num(v) {
  if (v === null || v === undefined || v === '') return null;
  if (typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function _clamp01(v) {
  const n = _num(v);
  if (n == null) return null;
  return Math.max(0, Math.min(1, n));
}

// ─── todayFrac — the ONE SPINE "today" x-position ────────────────────────────
/**
 * todayFrac(startMs, endMs, nowMs?) → 0..1 | null
 *
 * The x-fraction of "now" inside a chart's own time window, or null when the
 * window does not contain today. DESIGN-SPEC's ONE SPINE rule wants the today
 * marker "when today ∈ [startMs,endMs], omitted otherwise" — returning null
 * (rather than a clamped 0/1) is what makes the omission automatic: every
 * marker renderer below draws nothing for a null frac, so a historical window
 * never grows a fake "today" line at its edge.
 */
export function todayFrac(startMs, endMs, nowMs = Date.now()) {
  const s = _num(startMs);
  const e = _num(endMs);
  const n = _num(nowMs);
  if (s == null || e == null || n == null) return null;
  if (e <= s) return null;
  if (n < s || n > e) return null;
  return (n - s) / (e - s);
}

// ─── todayMarkerSvg — the labeled vertical "today" line ──────────────────────
/**
 * todayMarkerSvg({ frac, padL, plotW, y1, y2, label, labelY, showLabel }) → SVG string
 *
 * Shared by lineChart() and captureCadenceRail() so both spine members put
 * the marker on the SAME x. Returns '' for a null/absent frac (see
 * todayFrac). `showLabel:false` is for the subordinate spine member (the
 * rail) — the law wants ONE labeled marker per spine, not two stacked
 * "Today" strings.
 */
export function todayMarkerSvg({
  frac,
  padL = 0,
  plotW = 0,
  y1 = 0,
  y2 = 0,
  label = 'Today',
  labelY = null,
  showLabel = true,
} = {}) {
  const f = _clamp01(frac);
  if (f == null) return '';
  const x = (Number(padL) + f * Number(plotW)).toFixed(1);
  let out = `<line class="chart-today" x1="${x}" y1="${Number(y1).toFixed(1)}" x2="${x}" y2="${Number(y2).toFixed(1)}"><title>${escapeHtml(String(label))}</title></line>`;
  if (showLabel && label) {
    // Anchor flips near the edges so a marker at frac≈1 (the common case —
    // "today" is usually the right edge of a trailing window) reads inward
    // instead of clipping. Mirrors lineChart()'s own milestone-label clamp.
    const anchor = f > 0.85 ? 'end' : (f < 0.15 ? 'start' : 'middle');
    const ly = labelY == null ? Math.max(10, Number(y1) - 6) : Number(labelY);
    out += `<text class="chart-ax chart-today-label" x="${x}" y="${ly.toFixed(1)}" text-anchor="${anchor}">${escapeHtml(String(label))}</text>`;
  }
  return out;
}

// ─── honestGapBands — THE most protected identity asset ──────────────────────
/**
 * honestGapBands({ gaps, padL, plotW, padT, plotH, showReasons, reasonY }) → SVG string
 *
 * gaps = [{ startFrac, endFrac, reason?, days? }]
 *
 * Renders the hatched band + mono reason per missing span. Two laws are
 * enforced here so no adopter can get them wrong:
 *   • the band is drawn from the LAST OBSERVED x to the NEXT OBSERVED x — the
 *     span the data actually failed to cover, never a padded guess;
 *   • the reason is ALWAYS present in the DOM (as an SVG <title>, so screen
 *     readers and hover both get it) even when the band is too narrow to
 *     render visible text. "A blank, zero, or connected line is never a
 *     substitute" (COMPONENT-CODEX) — and neither is an unexplained hatch.
 *
 * Returns '' when there is nothing to draw, so `${honestGapBands(...)}` is a
 * no-op for every caller that has no gaps (the byte-identical guarantee).
 */
export function honestGapBands({
  gaps = [],
  padL = 0,
  plotW = 0,
  padT = 0,
  plotH = 0,
  showReasons = true,
  reasonY = null,
} = {}) {
  const list = Array.isArray(gaps) ? gaps : [];
  if (!list.length) return '';

  const bands = [];
  for (const g of list) {
    if (!g) continue;
    const a = _clamp01(g.startFrac);
    const b = _clamp01(g.endFrac);
    if (a == null || b == null) continue;
    const lo = Math.min(a, b);
    const hi = Math.max(a, b);
    const x1 = Number(padL) + lo * Number(plotW);
    const x2 = Number(padL) + hi * Number(plotW);
    const w = x2 - x1;
    if (!(w > 0)) continue; // a zero-width "gap" is not a gap
    bands.push({ x: x1, w, reason: g.reason == null ? 'no capture' : String(g.reason) });
  }
  if (!bands.length) return '';

  const patternId = `honest-gap-hatch-${_uid++}`;
  // The hatch: a token-colored 45° line pattern over a token-colored wash. Both
  // colors come from the --gap-hatch-* recipe layer (styles/10-charts.css), so
  // light/dark and accent-extreme themes re-tint it without touching this file.
  //
  // THE `<g class="honest-gap">` AROUND THE `<defs>` IS LOAD-BEARING, NOT TIDINESS.
  // 10-charts.css declares the --gap-hatch-* family ON `.honest-gap`, and custom
  // properties inherit DOWN the tree. This `<defs>` used to be emitted as a
  // SIBLING of the band groups, so the pattern's own children saw no such
  // declaration: `fill="var(--gap-hatch-bg)"` was invalid at computed-value time
  // and fell back to SVG's initial fill — BLACK. The signature honesty asset
  // rendered as an opaque slab that obliterated the data it exists to qualify.
  //
  // Three screens had already met this and each pasted a private copy of the
  // five declarations onto one of its own containers (`.tl-main` in
  // 20-timeline.css, `.expl-*` in 20-explore.css, `.trend-card` in
  // 20-release-detail.css), every one labelled TEMPORARY BRIDGE. Those bridges
  // fixed one surface each and left every other adopter latently broken — the
  // Music hero trace below is exactly the fourth surface they did not cover.
  // Wrapping the defs here fixes ALL of them from the kit, which is where the
  // bug always was; the three bridges become redundant redeclarations of
  // identical values and can be deleted by whoever owns those partials.
  const defs = `<g class="honest-gap"><defs><pattern id="${patternId}" width="${GAP_HATCH_SIZE}" height="${GAP_HATCH_SIZE}" patternUnits="userSpaceOnUse" patternTransform="rotate(${GAP_HATCH_ANGLE})">`
    + `<rect width="${GAP_HATCH_SIZE}" height="${GAP_HATCH_SIZE}" fill="var(--gap-hatch-bg)"/>`
    + `<line x1="0" y1="0" x2="0" y2="${GAP_HATCH_SIZE}" stroke="var(--gap-hatch-color)" stroke-width="1.25"/>`
    + `</pattern></defs></g>`;

  const y = Number(padT);
  const h = Number(plotH);
  // ~6.5px per char at the .chart-ax type size — the same estimate
  // lineChart()'s own label-collision pass uses. A band narrower than its
  // reason keeps the <title> and drops the visible text rather than spilling
  // the reason across neighbouring data.
  const CHAR_W = 6.2;
  const body = bands.map((b) => {
    const rect = `<rect class="honest-gap-band" x="${b.x.toFixed(1)}" y="${y.toFixed(1)}" width="${b.w.toFixed(1)}" height="${h.toFixed(1)}" fill="url(#${patternId})"/>`;
    const title = `<title>${escapeHtml(b.reason)}</title>`;
    const fits = showReasons && b.reason && (b.reason.length * CHAR_W) <= (b.w - 6);
    const ty = reasonY == null ? (y + h / 2) : Number(reasonY);
    const text = fits
      ? `<text class="honest-gap-reason" x="${(b.x + b.w / 2).toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" dominant-baseline="middle">${escapeHtml(b.reason)}</text>`
      : '';
    return `<g class="honest-gap" data-gap-reason="${escapeHtml(b.reason)}">${rect}${title}${text}</g>`;
  }).join('');

  return defs + body;
}

// ─── deriveGapSpans — turn a series' OWN nulls into honest gap spans ──────────
/**
 * deriveGapSpans({ points, measured, xFracs, reason, reasons }) → [{ startFrac, endFrac, reason, days }]
 *
 * This does NOT invent anything: a gap is a run of indices the series itself
 * reports as missing (`points[i] == null`, or `measured[i] !== true` when the
 * caller supplied the forward-fill honesty array chart-lines.js already reads).
 * The span runs from the last REAL observation to the next REAL observation —
 * exactly the interval the chart must not connect with an ordinary solid line.
 *
 * `reasons` is an optional index-aligned array of per-index reasons (a scrape
 * incident, an expired token); `reason` is the fallback. Adapters that know a
 * concrete cause should pass it — "no capture" is the honest floor, not a
 * target.
 */
export function deriveGapSpans({
  points = [],
  measured = null,
  xFracs = null,
  reason = 'no capture',
  reasons = null,
} = {}) {
  const pts = Array.isArray(points) ? points : [];
  const n = pts.length;
  if (n < 2) return [];
  const meas = Array.isArray(measured) && measured.length === n ? measured : null;
  const fr = Array.isArray(xFracs) && xFracs.length === n ? xFracs : null;
  const fracAt = (i) => {
    if (fr && Number.isFinite(Number(fr[i]))) return _clamp01(fr[i]);
    return i / (n - 1);
  };
  const missing = (i) => (pts[i] == null) || (meas ? meas[i] !== true : false);

  const out = [];
  let i = 0;
  while (i < n) {
    if (!missing(i)) { i += 1; continue; }
    const a = i;
    while (i < n && missing(i)) i += 1;
    const b = i - 1;
    // Anchor on the surrounding REAL observations when they exist; a leading or
    // trailing missing run has only one anchor and uses its own edge for the
    // other — never a fabricated point beyond the plotted window.
    const startIdx = a > 0 ? a - 1 : a;
    const endIdx = b + 1 < n ? b + 1 : b;
    const startFrac = fracAt(startIdx);
    const endFrac = fracAt(endIdx);
    if (startFrac == null || endFrac == null || endFrac <= startFrac) continue;
    const why = (Array.isArray(reasons) && reasons[a] != null) ? String(reasons[a]) : String(reason);
    out.push({ startFrac, endFrac, reason: why, days: (b - a) + 1 });
  }
  return out;
}

// ─── captureCadenceRail — the signature evidence surface ─────────────────────
/**
 * captureCadenceRail(opts) → HTML string
 *
 * "Mandatory on full time-series views; on-demand on cards" (DIGEST §2.12) and
 * "reflects server poll frequency" (round 5). It marks EVERY real capture /
 * poll timestamp the caller hands it and states expected-vs-actual.
 *
 * HARD RULE (brief task 1): this renderer NEVER synthesizes ticks from dot
 * density or from the series length. If the caller has no capture metadata it
 * gets an honest empty rail, not a plausible-looking one.
 *
 * ONE SPINE ALIGNMENT: pass the SAME `width`, `padL` and `padR` as the host
 * lineChart() and the rail's x-geometry is identical to the plot's — the rail
 * uses preserveAspectRatio="none" with an explicit height so its x-axis scales
 * linearly to the container width, exactly like the chart's own uniform scale
 * at width="100%".
 *
 * opts:
 *   captures  [{ frac, label?, state? }]  state: observed | delayed | pending | missed
 *   expected  number|null   expected capture count in this window
 *   gaps      [{ startFrac, endFrac, reason }]  (usually the same array the chart got)
 *   today     { frac, label? } | null
 *   width/height/padL/padR   geometry (match the host chart's width/padL/padR)
 *   label         row label, default 'Captures'
 *   cadenceLabel  dry cadence phrase from the caller, e.g. 'polled every 2h'
 *   emptyLabel    honest copy when captures is an empty array
 *   ariaLabel     override for the strip's accessible name
 *
 * Returns '' when `captures` is absent / not an array (nothing is known, so
 * nothing is claimed). An EMPTY array is different: the caller knows there were
 * zero captures, and that fact is rendered.
 */
export function captureCadenceRail({
  captures = null,
  expected = null,
  gaps = [],
  today = null,
  width = 760,
  height = 26,
  padL = 54,
  padR = 24,
  label = 'Captures',
  cadenceLabel = '',
  emptyLabel = 'No captures in this window',
  ariaLabel = null,
} = {}) {
  if (!Array.isArray(captures)) return '';

  const w = Number(width) || 760;
  const h = Number(height) || 26;
  const pl = Number(padL) || 0;
  const pr = Number(padR) || 0;
  const plotW = Math.max(1, w - pl - pr);
  const mid = h / 2;
  const tickTop = Math.max(1, mid - 6);
  const tickBottom = Math.min(h - 1, mid + 6);

  const marks = [];
  for (const c of captures) {
    if (!c) continue;
    const f = _clamp01(c.frac);
    if (f == null) continue;
    const state = ['observed', 'delayed', 'pending', 'missed'].includes(c.state) ? c.state : 'observed';
    marks.push({ x: pl + f * plotW, state, label: c.label == null ? '' : String(c.label) });
  }

  const gapSvg = honestGapBands({
    gaps,
    padL: pl,
    plotW,
    padT: 0,
    plotH: h,
    showReasons: false, // the reason belongs to the plot's band, not this strip
  });

  const baseline = `<line class="cad-base" x1="${pl.toFixed(1)}" y1="${mid.toFixed(1)}" x2="${(w - pr).toFixed(1)}" y2="${mid.toFixed(1)}"/>`;

  const ticks = marks.map((m) => {
    const x = m.x.toFixed(1);
    const title = m.label ? `<title>${escapeHtml(m.label)}</title>` : '';
    if (m.state === 'pending') {
      // Pending/delayed-settlement: an OPEN tick (DATA-VIZ §8.1's "open capture
      // tick"), never a filled one — the value is expected, not in hand.
      return `<circle class="cad-tick cad-tick--pending" cx="${x}" cy="${mid.toFixed(1)}" r="2.4" fill="none">${title}</circle>`;
    }
    if (m.state === 'missed') {
      // A capture that was expected and did not land: a short notch BELOW the
      // baseline, so a missed poll never reads as a shorter successful one.
      return `<line class="cad-tick cad-tick--missed" x1="${x}" y1="${mid.toFixed(1)}" x2="${x}" y2="${tickBottom.toFixed(1)}">${title}</line>`;
    }
    const cls = m.state === 'delayed' ? 'cad-tick cad-tick--delayed' : 'cad-tick cad-tick--observed';
    return `<line class="${cls}" x1="${x}" y1="${tickTop.toFixed(1)}" x2="${x}" y2="${tickBottom.toFixed(1)}">${title}</line>`;
  }).join('');

  const todayFracValue = today ? _clamp01(today.frac) : null;
  const todaySvg = todayFracValue == null ? '' : todayMarkerSvg({
    frac: todayFracValue,
    padL: pl,
    plotW,
    y1: 0,
    y2: h,
    label: today.label || 'Today',
    showLabel: false, // the plot above carries the ONE labeled marker
  });

  const observedCount = marks.filter((m) => m.state === 'observed' || m.state === 'delayed').length;
  const exp = _num(expected);
  const gapCount = Array.isArray(gaps) ? gaps.filter((g) => g && _clamp01(g.startFrac) != null).length : 0;

  const metaParts = [];
  if (!marks.length) {
    metaParts.push(String(emptyLabel));
  } else if (exp != null && exp > 0) {
    metaParts.push(`${fmtCount(observedCount)} of ${fmtCount(Math.round(exp))} expected captures`);
  } else {
    metaParts.push(`${fmtCount(observedCount)} ${observedCount === 1 ? 'capture' : 'captures'}`);
  }
  if (cadenceLabel) metaParts.push(String(cadenceLabel));
  if (gapCount > 0) metaParts.push(`${gapCount} ${gapCount === 1 ? 'gap' : 'gaps'}`);

  const aria = ariaLabel || `${label}: ${metaParts.join(', ')}`;
  const sep = '<span class="cad-sep" aria-hidden="true">·</span>';
  const metaHtml = metaParts.map((p) => `<span>${escapeHtml(p)}</span>`).join(sep);

  return `<div class="cadence-rail" data-cadence-rail="1">`
    + `<svg class="cadence-rail-track" viewBox="0 0 ${w} ${h}" width="100%" height="${h}" preserveAspectRatio="none" role="img" aria-label="${escapeHtml(aria)}" data-pad-l="${pl}" data-pad-r="${pr}" data-pad-t="0" data-pad-b="0">`
    + `${gapSvg}${baseline}${ticks}${todaySvg}`
    + `</svg>`
    + `<p class="cadence-rail-meta"><span class="cad-label">${escapeHtml(String(label))}</span>${sep}${metaHtml}</p>`
    + `</div>`;
}

// ─── cadenceUnknownNote — the honest refusal to draw a rail ──────────────────
/**
 * cadenceUnknownNote({ label, reason, note }) → HTML string
 *
 * The counterpart to captureCadenceRail()'s hard rule. The rail marks REAL
 * capture timestamps and nothing else, so a series whose points carry no
 * timestamps at all gets NO rail — captureCadenceRail() returns '' for it. But
 * silence is not honesty: a reader cannot tell "this surface forgot the rail"
 * from "this series genuinely has no capture times". This states the second
 * case out loud, in the rail's own mono register, so an absent rail is always
 * an explained absence.
 *
 * Use it ONLY when the caller positively knows the timestamps are missing.
 * When the caller simply has not looked, render nothing — an unasked question
 * is not an answer.
 */
export function cadenceUnknownNote({
  label = 'Captures',
  reason = 'no capture times in this series',
  note = '',
} = {}) {
  const facts = [String(reason)];
  if (note) facts.push(String(note));
  const sep = '<span class="cad-sep" aria-hidden="true">·</span>';
  const factHtml = facts.map((f) => `<span>${escapeHtml(f)}</span>`).join(sep);
  return `<p class="cadence-rail-meta cadence-rail-meta--unknown" data-cadence-rail="unknown">`
    + `<span class="cad-label">${escapeHtml(String(label))}</span>${sep}${factHtml}</p>`;
}

// ─── Movement statement — 4-part and INSEPARABLE ─────────────────────────────

function _signedNumber(n) {
  const v = _num(n);
  if (v == null) return null;
  // Mirrors components/ui.js deltaSpan()'s exact convention (U+2212 for
  // negatives, en-US grouping) so a Trace statement and a delta chip on the
  // same screen never render the same number two different ways.
  const sign = v < 0 ? '−' : '+';
  return `${sign}${fmtCount(Math.abs(v))}`;
}

// POLISH ITER-1 · L09 · B168 — `digits` also accepts the string 'auto', which
// applies Content's unified rate-rounding rule (one decimal below 10%, whole
// numbers at or above) instead of a fixed count. The numeric default (2) is
// UNCHANGED for every existing caller across the app; 'auto' is opt-in via
// `opts.pctDigits` in _movementParts below, so only a caller that asks for it
// (Content ▸ Comments' volume movement, wired in comment-intel-adapter.js)
// sees a different precision — no other screen's rendered percent moves.
function _signedPct(p, digits = 2) {
  const v = _num(p);
  if (v == null) return null;
  const d = digits === 'auto' ? (Math.abs(v) < 10 ? 1 : 0) : digits;
  const sign = v < 0 ? '−' : '+';
  return `${sign}${Math.abs(v).toFixed(d)}%`;
}

function _rateLabel(change, elapsedDays) {
  const c = _num(change);
  const d = _num(elapsedDays);
  if (c == null || d == null || d < 2) return null;
  const raw = c / d;
  const rounded = Math.abs(raw) >= 10 ? Math.round(raw) : Math.round(raw * 10) / 10;
  const s = _signedNumber(rounded);
  return s == null ? null : `${s}/day`;
}

/**
 * _movementParts(opts) — the one place the 4-part law is enforced. Both the
 * HTML renderer and the plain-text formatter below consume this, so they can
 * never disagree about what is honest to state.
 */
function _movementParts(opts = {}) {
  const {
    value,
    valueLabel = null,
    unit = '',
    previous = null,
    change = null,
    changePct = null,
    interval = null,
    fromLabel = '',
    toLabel = '',
    elapsedDays = null,
    capturesActual = null,
    capturesExpected = null,
    tone = null,
    noCompareLabel = 'no comparable earlier capture',
    pctDigits = 2,
  } = opts;

  const v = _num(value);
  if (v == null && !valueLabel) return null;

  const levelValue = valueLabel != null ? String(valueLabel) : fmtCount(v);
  const level = unit ? `${levelValue} ${unit}` : levelValue;

  // Absolute movement: explicit `change` wins; otherwise derive from a real
  // `previous` endpoint. NEVER derived from a missing endpoint.
  const prev = _num(previous);
  let abs = _num(change);
  if (abs == null && prev != null && v != null) abs = v - prev;

  // Interval: a caller-supplied string wins; otherwise it is built from two
  // REAL endpoint labels plus the elapsed duration. A missing endpoint means
  // there is no honest interval — and without an interval the law forbids
  // stating the movement at all.
  const days = _num(elapsedDays);
  let intervalText = interval ? String(interval) : null;
  if (!intervalText && fromLabel && toLabel && days != null) {
    intervalText = `${fromLabel} → ${toLabel}, ${Math.round(days)} elapsed ${Math.round(days) === 1 ? 'day' : 'days'}`;
  }

  if (abs == null || !intervalText) {
    // Refuse rather than emit half a statement. "Never show only +1.72%; the
    // absolute movement and the denominator matter" (DATA-VIZ §3.1) — the same
    // logic forbids an absolute change with no interval.
    return {
      level,
      change: null,
      pct: null,
      pctOmitted: null,
      interval: null,
      rate: null,
      captures: null,
      refusal: String(noCompareLabel),
      tone: null,
    };
  }

  // Percent "when mathematically responsible" — a zero (or absent) baseline has
  // no defined percent, and the kit says so instead of printing +Infinity%.
  let pct = null;
  let pctOmitted = null;
  const explicitPct = _num(changePct);
  if (explicitPct != null) {
    pct = _signedPct(explicitPct, pctDigits);
  } else if (prev != null && prev !== 0) {
    // Math.abs(prev) on the denominator: with a negative baseline the textbook
    // formula flips the sign so a RISE reads as a negative percent. Dividing by
    // the magnitude keeps the percent's sign equal to the movement's sign, which
    // is the only reading that matches the absolute change printed beside it.
    pct = _signedPct((abs / Math.abs(prev)) * 100, pctDigits);
  } else {
    pctOmitted = prev === 0 ? 'baseline-zero' : 'no-baseline';
  }

  const capA = _num(capturesActual);
  const capE = _num(capturesExpected);
  const captures = (capA != null && capE != null && capE > 0)
    ? `${fmtCount(Math.round(capA))} of ${fmtCount(Math.round(capE))} expected captures`
    : null;

  const resolvedTone = tone === 'pos' || tone === 'neg' ? tone : (abs > 0 ? 'pos' : abs < 0 ? 'neg' : null);

  return {
    level,
    change: _signedNumber(abs),
    pct,
    pctOmitted,
    interval: intervalText,
    rate: _rateLabel(abs, days),
    captures,
    refusal: null,
    tone: resolvedTone,
  };
}

/**
 * movementStatement(opts) → HTML string
 *
 * The canonical form (DIGEST §2.12):
 *   18,412 followers · +312 (+1.72%) · Mar 2 → Mar 15, 13 elapsed days · +24/day · 12/14 expected captures
 *
 * Returns '' when there is no level to state. When the movement cannot be
 * stated honestly (no comparable endpoint, or no real interval), the Level is
 * still shown and the movement clause is replaced by a dry refusal — never a
 * bare percent, never a fabricated interval.
 */
export function movementStatement(opts = {}) {
  const parts = _movementParts(opts);
  if (!parts) return '';
  const sep = '<span class="tm-sep" aria-hidden="true">·</span>';
  const bits = [`<span class="tm-level num">${escapeHtml(parts.level)}</span>`];

  if (parts.refusal) {
    bits.push(`<span class="tm-nocompare">${escapeHtml(parts.refusal)}</span>`);
  } else {
    const toneCls = parts.tone === 'neg' ? ' neg' : parts.tone === 'pos' ? ' pos' : '';
    let move = `<span class="tm-change num${toneCls}">${escapeHtml(parts.change)}</span>`;
    if (parts.pct) {
      move += ` <span class="tm-pct num">(${escapeHtml(parts.pct)})</span>`;
    } else if (parts.pctOmitted) {
      // Disclosure-not-caption: the dash is the surface, the reason is on the
      // element (title + data attr), not a sentence occupying data space.
      const why = parts.pctOmitted === 'baseline-zero'
        ? 'percent is undefined from a zero baseline'
        : 'percent needs an earlier value to divide by';
      move += ` <span class="tm-pct tm-pct--na" data-pct-omitted="${escapeHtml(parts.pctOmitted)}" title="${escapeHtml(why)}">(—)</span>`;
    }
    bits.push(move);
    bits.push(`<span class="tm-interval">${escapeHtml(parts.interval)}</span>`);
    if (parts.rate) bits.push(`<span class="tm-rate num">${escapeHtml(parts.rate)}</span>`);
    if (parts.captures) bits.push(`<span class="tm-captures num">${escapeHtml(parts.captures)}</span>`);
  }

  // ── SEPARATORS LEAD THEIR PART, THEY NEVER TRAIL ONE (LAND3 R-1) ──────────
  // `.trace-movement` is a wrapping flex row, so a separator emitted as its own
  // flex item is free to become the LAST item on a line — which is how the
  // Roster placards rendered `1,384,167 reach ·` with the interpunct orphaned
  // at the wrap. Binding each separator to the part that FOLLOWS it, inside one
  // `.tm-part` group, removes that break opportunity: the wrap can only happen
  // between groups, so a line now ends on a value and the next line opens
  // `· no earlier capture to compare`. On one line the rendering is unchanged —
  // `.tm-part` carries the same baseline alignment and gap as the row itself.
  const head = bits[0];
  const tail = bits.slice(1)
    .map((b) => `<span class="tm-part">${sep}${b}</span>`)
    .join('');
  return `<p class="trace-movement" data-trace="movement">${head}${tail}</p>`;
}

/**
 * formatMovement(opts) → plain string
 *
 * The same statement as text, for aria-labels, tooltips, export copy and
 * tests. Built from the same _movementParts() so the two can never drift.
 */
export function formatMovement(opts = {}) {
  const parts = _movementParts(opts);
  if (!parts) return '';
  if (parts.refusal) return `${parts.level} · ${parts.refusal}`;
  const move = parts.pct ? `${parts.change} (${parts.pct})` : `${parts.change} (—)`;
  const out = [parts.level, move, parts.interval];
  if (parts.rate) out.push(parts.rate);
  if (parts.captures) out.push(parts.captures);
  return out.join(' · ');
}

// ─── Evidence line — the ONE provenance door per chart/metric ─────────────────
/**
 * evidenceLine(opts) → HTML string
 *
 * "One provenance inspect affordance per chart/metric (Trace Evidence row);
 *  hover syncs evidence to the time slice; keyboard-reachable without
 *  per-numeral tab stops" (Q11 → A, DIGEST §2.12).
 *
 * Facts only (microcopy law: "UI rows carry FACTS only"). The inspect button
 * is rendered ONLY when the caller passes an action — nothing is
 * interactive-by-surprise.
 *
 * opts:
 *   captures / expected   actual + expected capture counts
 *   cadenceLabel          'polled every 2h'
 *   lastCaptureLabel      '2h ago'  (caller formats; the kit never guesses)
 *   gapCount              number of honest gaps in the window
 *   sources               ['Spotify', 'YouTube'] — capture sources, escaped
 *   note                  one extra dry fact
 *   inspectAction         data-action for the inspect door (opens the Lens)
 *   inspectLabel          button label, default 'Evidence'
 *   inspectAttrs          extra TRUSTED attribute string for the button
 *                         (e.g. ` data-metric-key="followers"`), caller-escaped
 */
export function evidenceLine({
  captures = null,
  expected = null,
  cadenceLabel = '',
  lastCaptureLabel = '',
  gapCount = 0,
  sources = [],
  note = '',
  inspectAction = null,
  inspectLabel = 'Evidence',
  inspectAttrs = '',
} = {}) {
  const facts = [];
  const capA = _num(captures);
  const capE = _num(expected);
  if (capA != null && capE != null && capE > 0) {
    facts.push(`${fmtCount(Math.round(capA))} of ${fmtCount(Math.round(capE))} expected captures`);
  } else if (capA != null) {
    facts.push(`${fmtCount(Math.round(capA))} ${Math.round(capA) === 1 ? 'capture' : 'captures'}`);
  }
  if (cadenceLabel) facts.push(String(cadenceLabel));
  if (lastCaptureLabel) facts.push(`last ${lastCaptureLabel}`);
  const gc = _num(gapCount) || 0;
  if (gc > 0) facts.push(`${gc} ${gc === 1 ? 'gap' : 'gaps'}`);
  const src = Array.isArray(sources) ? sources.filter(Boolean).map(String) : [];
  if (src.length) facts.push(src.join(', '));
  if (note) facts.push(String(note));

  if (!facts.length && !inspectAction) return '';

  const sep = '<span class="te-sep" aria-hidden="true">·</span>';
  const factHtml = facts.map((f) => `<span>${escapeHtml(f)}</span>`).join(sep);
  const button = inspectAction
    ? `<button class="trace-evidence-inspect" type="button" data-action="${escapeHtml(String(inspectAction))}" data-inspect${inspectAttrs}>${escapeHtml(String(inspectLabel))}</button>`
    : '';
  const gap = factHtml && button ? sep : '';
  return `<p class="trace-evidence" data-trace="evidence">${factHtml}${gap}${button}</p>`;
}

// ─── spineAttrs — the ONE SPINE grouping contract ────────────────────────────
/**
 * spineAttrs(id) → ' data-chart-spine="<id>"'
 *
 * Put this on the element that WRAPS every member of one spine (the metric
 * lineChart, the cadence rail). components/chart-hover.js reads it and paints
 * the SAME crosshair x into every SVG inside the wrapper, so the metric chart
 * and the evidence rail share one cursor instead of two independent ones. Leading space so it interpolates safely next to
 * other attributes.
 */
export function spineAttrs(id = 'spine') {
  return ` data-chart-spine="${escapeHtml(String(id))}"`;
}
