// components/chart-core.js — shared chart primitives with ZERO imports from
// other chart-*.js files (chart-lines.js, chart-bars.js, chart-grids.js all
// import from here; this module must never import from them, or from
// charts.js/charts-extra.js, to keep the dependency direction one-way).
//
// Renderer law: vanilla JS/ESM, HTML-string rendering, escapeHtml() every
// interpolated string. Numbers in SVG geometry via Number(...).toFixed(n).
//
// 1.9 Plan B, Task 18: emptyState below draws the kit's one empty state
// (components/kit/empty.js, imported as kitEmptyState). The kit is pure (it
// imports only from components/kit/ and lib/passport-format.js), so this
// module still loads on its own in tests with no DOM and no icon set.
import { escapeHtml } from '../lib.js';
import { emptyState as kitEmptyState } from './kit/empty.js';

// ─── emptyState (CONTRACT: outermost element always class="chart-empty") ────
const _EMPTY_COPY = {
  'no-history':   { headline: 'Not enough history yet', sub: 'Each sweep adds a point to this chart.' },
  'no-platforms': { headline: 'No data for the selected platforms', sub: 'Turn on a platform to see this chart.' },
  'narrow-window':{ headline: 'Date range too narrow', sub: 'Widen the date range to see this chart.' },
  'no-data':      { headline: 'No data yet', sub: '' },
};

// 1.9 Plan B, Task 18 (ruling R84): the body is the kit's one empty state
// inside the unchanged root (`.chart-empty` with data-empty-reason and
// role="status", or `.empty-state` for variant 'block'). `headline` is the
// line, `sub` the note, `ctaLabel` + `ctaAction` the one button. What each
// older input does now:
//   icon, iconHtml — accepted and ignored: the one design has no icon tile.
//   height         — kept: min-height on the .chart-empty root, so the empty
//                    state still fills the plot's height.
//   actionsHtml    — kept: TRUSTED caller HTML after the kit block, inside the
//                    .empty-state root (block variant only, as before).
//   className      — kept: extra classes on the .empty-state root (block only).
//   subMuted       — accepted and ignored: the note is always the quiet line.
//   variant        — kept: 'block' picks the .empty-state root.
// A wrapper never throws on a live screen (R55): with no headline and no sub
// the root is empty.
function _kitBody(headline, sub, action) {
  const h = headline == null ? '' : String(headline).trim();
  const s = sub == null ? '' : String(sub).trim();
  const line = h || s;
  return line ? kitEmptyState({ line, note: h ? s : '', action }) : '';
}

export function emptyState({
  reason = 'no-data',
  headline,
  sub,
  ctaLabel,
  ctaAction,
  icon: iconName = 'bar-chart',
  height,
  variant,
  iconHtml,
  subMuted = false,
  actionsHtml = '',
  className = '',
} = {}) {
  void iconName; void iconHtml; void subMuted;
  if (variant === 'block') {
    const cls = className ? ` ${escapeHtml(className)}` : '';
    return `<div class="empty-state${cls}" role="status">${_kitBody(headline, sub, null)}${actionsHtml}</div>`;
  }
  const copy = _EMPTY_COPY[reason] || _EMPTY_COPY['no-data'];
  const h = headline !== undefined ? headline : copy.headline;
  const s = sub !== undefined ? sub : copy.sub;
  const heightStyle = height ? ` style="min-height:${Number(height).toFixed(0)}px"` : '';
  const action = ctaLabel && ctaAction ? { label: ctaLabel, action: ctaAction } : null;
  return `<div class="chart-empty" data-empty-reason="${escapeHtml(reason)}" role="status"${heightStyle}>`
    + _kitBody(h, s, action)
    + `</div>`;
}

// ─── The "so far" partial period (r18 Apple "Data" pattern) ─────────────────
// A bucket that is still filling is drawn lighter, under surface-coloured
// diagonal stripes, and tagged "so far". barChart (chart-bars.js) and the
// weekly-change bars (chart-kernel.js renderWeeklyBars) draw it from these,
// so the two read as one pattern.
export const SOFAR_WORD = 'so far';
export const SOFAR_FILL_OPACITY = 0.45;
/** sofarPattern(id) → the <pattern> for the stripes (wrap it in <defs>). */
export function sofarPattern(id) {
  return `<pattern id="${escapeHtml(String(id))}" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><line x1="0" y1="0" x2="0" y2="6" stroke="var(--sf-raised)" stroke-width="2" stroke-opacity="0.7"/></pattern>`;
}

// ─── THE AXIS RULE (Plan B, task 22) ─────────────────────────────────────────
// One rule for a chart's value axis; no chart keeps a private copy of it.
//   · Bars, and any chart of a quantity that can be compared by height, use
//     niceAxis (zero-based): the height IS the amount, so the floor is zero.
//   · A line of a level that never nears zero (followers, lifetime totals) uses
//     niceAxisRange: it fits the range so a real swing is visible.
// axisFor(kind, min, max, tickCount) applies the rule: kind 'amount' | 'level'.
// Step choice lives in niceStep(raw, ladder); two ladders exist on purpose:
//   NICE_LADDER (1, 2, 5, 10) here, and the kernel's own KERNEL_STEP_LADDER
//   (adds 2.5) in chart-kernel.js, which feeds yDomain.
//

// A step ladder: rows of [limit, step]; the first row whose limit the mantissa
// (raw / 10^floor(log10 raw), in [1, 10)) falls under gives the step.
// `inclusive` picks `<=` over `<`.
export const NICE_LADDER = Object.freeze({
  inclusive: false,
  rows: Object.freeze([[1.5, 1], [3, 2], [7, 5], [Infinity, 10]]),
});

export function niceStep(raw, ladder = NICE_LADDER) {
  if (!(raw > 0)) return 1;
  const pow = Math.pow(10, Math.floor(Math.log10(raw)));
  const m = raw / pow;
  for (const [limit, step] of ladder.rows) {
    if (ladder.inclusive ? m <= limit : m < limit) return step * pow;
  }
  return 10 * pow;
}

/**
 * axisFor(kind, min, max, tickCount) → { yMin, yMax, yTicks }
 *   'amount' → zero-based (niceAxis); 'level' → fitted range (niceAxisRange).
 * A missing or non-finite max (and min, for 'level') gives an empty axis, never
 * a 0-to-1 one. An unknown kind throws.
 */
export function axisFor(kind, min, max, tickCount = 4) {
  if (kind !== 'amount' && kind !== 'level') throw new Error(`axisFor: unknown kind "${kind}"`);
  const ok = (v) => typeof v === 'number' && Number.isFinite(v);
  if (!ok(max) || (kind === 'level' && !ok(min))) return { yMin: null, yMax: null, yTicks: [] };
  if (kind === 'amount') {
    const a = niceAxis(max, tickCount);
    return { yMin: 0, yMax: a.yMax, yTicks: a.yTicks };
  }
  return niceAxisRange(min, max, tickCount);
}

// ─── niceAxis (CONTRACT C-10..C-15) ──────────────────────────────────────────
// Build "nice" y-axis bounds + ticks from a numeric max.  Used by adapters so
// the renderer-side need not duplicate the math.
//
// CONTRACT: niceAxis(0) → { yMax:0, yTicks:[] }; shape is unchanged.
// B-10 FIX: boundary-stability clamp — trims excess ticks near integer
//   boundaries (e.g. max=1.001 with tickCount=4 was yielding too many ticks).
export function niceAxis(max, tickCount = 4) {
  if (!Number.isFinite(max) || max <= 0) return { yMax: 0, yTicks: [] };

  let step = niceStep(max / tickCount);

  let yMax = Math.ceil(max / step) * step;
  let yTicks = _buildTicks(yMax, step);

  // B-10: clamp excess ticks near integer boundaries.
  // If we somehow end up with too many ticks, widen the step.
  let iterations = 0;
  while (yTicks.length > tickCount + 2 && iterations < 3) {
    step = _nextNiceStep(step);
    yMax = Math.ceil(max / step) * step;
    yTicks = _buildTicks(yMax, step);
    iterations++;
  }

  return { yMax, yTicks };
}

function _buildTicks(yMax, step) {
  const ticks = [];
  for (let v = 0; v <= yMax + step * 1e-6; v += step) ticks.push(Math.round(v * 1000) / 1000);
  return ticks;
}

function _nextNiceStep(step) {
  // Advance to the next "nice" step: 1→2→5→10 scaled by the same power of 10.
  const pow = Math.pow(10, Math.floor(Math.log10(step)));
  const m = step / pow;
  if (m < 1.5) return 2 * pow;
  if (m < 3) return 5 * pow;
  if (m < 7) return 10 * pow;
  return 20 * pow;
}

// ─── capTicks — "about four gridlines" (r18 charts, Apple Data: restrained axes)
// A chart reads at a glance with the floor rule plus about four gridlines on
// familiar steps. capTicks(ticks, maxLines) NEVER halves an ordinary axis:
//
//   · up to maxLines + 1 rules above the floor is "about four" — returned
//     unchanged (the same array). This is what niceAxis(max, 4) produces
//     (floor + 5 at most), so every existing niceAxis(…, 4) chart is untouched.
//   · a denser, evenly stepped list is re-stepped to S = k × step, the smallest
//     familiar step (mantissa 1, 2, 2.5, 4 or 5 — never 3, 15 or 75) that fits
//     the limit. The interior rules sit on MULTIPLES OF S, counted from zero —
//     not from the lowest tick — so a signed axis keeps its zero rule and an
//     off-zero floor (1150…1450) keeps round labels (1200, 1300, 1400). The two
//     extremes are always kept: the floor is the base rule and the top keeps
//     the axis peak labelled.
//   · an axis that starts or ends AT zero is anchored there: it only re-steps
//     when its other end lands on the new step too (0…80 → 0, 20, …, 80; never
//     0, 2, 4, 6, 7).
//   · if no such S exists (uneven ticks, or nothing familiar fits), the list is
//     returned unchanged — a few extra rules beat an unlabelled top or an odd
//     step.
// Only RULES are chosen here; the caller's y-scale (yMax) is never touched.
export const GRIDLINE_CAP = 4;
const _FAMILIAR_MANTISSA = [1, 2, 2.5, 4, 5];
function _isFamiliarStep(step) {
  if (!(step > 0) || !Number.isFinite(step)) return false;
  const pow = Math.pow(10, Math.floor(Math.log10(step) + 1e-9));
  const m = step / pow;
  return _FAMILIAR_MANTISSA.some((f) => Math.abs(m - f) < 1e-6 * f);
}
function _onStep(t, S) {
  const q = t / S;
  return Math.abs(q - Math.round(q)) < 1e-6;
}
export function capTicks(ticks, maxLines = GRIDLINE_CAP) {
  if (!Array.isArray(ticks)) return [];
  const lines = Math.max(1, Math.floor(Number(maxLines) || GRIDLINE_CAP));
  const limit = lines + 2; // floor + "about" maxLines (one extra allowed)
  if (ticks.length <= limit) return ticks;
  const fin = ticks.map(Number).filter(Number.isFinite).sort((a, b) => a - b);
  if (fin.length <= limit) return ticks;
  const n = fin.length;
  const step = fin[1] - fin[0];
  if (!(step > 0)) return ticks;
  // Only an evenly stepped list can be re-stepped honestly.
  for (let i = 2; i < n; i++) {
    if (Math.abs((fin[i] - fin[i - 1]) - step) > Math.abs(step) * 1e-6) return ticks;
  }
  const lo = fin[0];
  const hi = fin[n - 1];
  const zeroAnchored = Math.abs(lo) < step * 1e-6 || Math.abs(hi) < step * 1e-6;
  for (let k = 2; k < n; k++) {
    const S = k * step;
    if (!_isFamiliarStep(S)) continue;            // must stay familiar
    const loOn = _onStep(lo, S);
    const hiOn = _onStep(hi, S);
    if (zeroAnchored && !(loOn && hiOn)) continue; // a zero end re-steps only whole
    const out = [lo];
    for (let i = 1; i < n - 1; i++) if (_onStep(fin[i], S)) out.push(fin[i]);
    out.push(hi);
    if (out.length > limit) continue;             // must fit
    if (out.length < 3) continue;                 // keep at least one interior rule
    return out;
  }
  return ticks;
}

// ─── niceAxisRange — auto-fit a NON-zero y-domain around a data range ─────────
// niceAxis() always starts at 0, which FLATTENS a time-series whose values sit
// far from zero with small day-to-day movement (e.g. total reach hovering near
// 1.38M: a real ±5k swing is invisible on a 0→1.5M axis). niceAxisRange frames a
// "nice" [yMin, yMax] padded around [dataMin, dataMax] so the line fills the plot
// and the movement is visible. It stays HONEST because the tick LABELS carry the
// real values — the non-zero floor is shown, not hidden. As new highs/lows land,
// the domain re-fits automatically (it is recomputed from the windowed data each
// render). For a non-negative series whose padded floor would cross 0, yMin
// clamps to 0 (degrading gracefully to ~zero-based). Bad input → 0-based niceAxis.
//
// Returns { yMin, yMax, yTicks }.
export function niceAxisRange(dataMin, dataMax, tickCount = 4) {
  if (!Number.isFinite(dataMin) || !Number.isFinite(dataMax)) {
    const base = niceAxis(Number.isFinite(dataMax) ? Math.max(0, dataMax) : 0, tickCount);
    return { yMin: 0, yMax: base.yMax, yTicks: base.yTicks };
  }
  let lo = Math.min(dataMin, dataMax);
  let hi = Math.max(dataMin, dataMax);
  const nonNegative = lo >= 0;

  if (hi - lo <= 0) {
    // Flat series — synthesise a symmetric band so the line sits mid-plot.
    const band = hi !== 0 ? Math.abs(hi) * 0.05 : 1;
    lo = hi - band;
    hi += band;
  } else {
    // Pad ~18% on each side so the line breathes inside the plot.
    const pad = (hi - lo) * 0.18;
    lo -= pad;
    hi += pad;
  }
  if (nonNegative && lo < 0) lo = 0;

  // Nice step across the padded span; snap the bounds onto the step grid.
  const span = (hi - lo) || 1;
  const step = niceStep(span / Math.max(1, tickCount));

  const yMin = Math.floor(lo / step) * step;
  const yMax = Math.ceil(hi / step) * step;
  const yTicks = [];
  for (let v = yMin; v <= yMax + step * 1e-6; v += step) yTicks.push(Math.round(v * 1000) / 1000);
  return { yMin, yMax, yTicks };
}

// ─── platformStroke (CONTRACT C-17) ──────────────────────────────────────────
// Stroke color for a platform's chart line/sparkline.
//
// PX-agency-22 — this function used to delegate to `platformColor`, the IDENTITY
// channel, and its own comment asserted the opposite contract to the one
// components/platform.js states: "so a platform's line matches its legend dot /
// brand glyph everywhere". Two documented rules pointed opposite ways, and the
// app followed both — Apple Music rendered magenta in Source mix (paint channel)
// and red in the release chart (identity channel) two scrolls apart on the SAME
// route. The ruling that survives is platform.js's, because it is the one the
// data-visualization doctrine depends on: the `--pf-*` paint table is
// contrast-tuned per theme AND publishes a per-platform dash + mark shape, so a
// chart painted from it never leans on colour alone. Brand hex has no dash and no
// shape, and its red pileup (#FC3C44 / #FF0000 / #FF5500) is unresolvable.
//
// So: CHART SERIES paint from `--pf-*`; identity chips, dots and brand glyphs
// keep the brand hex. The brand hex rides along as the CSS fallback, so a
// platform with no paint token degrades to its own brand colour rather than to an
// undefined token — which is also what keeps this a total function (C-17: always
// returns a non-empty CSS colour string, including for unknown platform keys).
//
// `var(--pf-*)` is fully participating downstream, not an opaque string: the
// collision resolver's `_colorHue` resolves `--pf-*` tokens to their canonical
// hue (chart-lines.js, U10-08), so same-hue disambiguation still fires.
import { platformColor, platformPaintVar } from './platform.js';
export function platformStroke(platform) {
  return platformPaintVar(platform, platformColor(platform));
}

// ─── hitAttrs / hitTarget — shared hover-target helpers ──────────────────────

/**
 * hitAttrs(value, label, name, color) — data-* fragment for putting the tooltip
 * protocol on a visible shape (rect/path/div) per §0.4.
 */
export function hitAttrs(value, label, name, color) {
  return ` data-cv="${escapeHtml(String(value ?? ''))}"` +
    (label ? ` data-cl="${escapeHtml(String(label))}"` : '') +
    (name  ? ` data-cs="${escapeHtml(String(name))}"` : '') +
    (color ? ` data-cc="${escapeHtml(String(color))}"` : '');
}

// A transparent, generously-sized circle that catches hover for one data point.
// Carries the formatted value + optional date label + series name + color in
// data-* attributes the shared chart tooltip reads.  Centralised so every chart
// gets identical hover behavior.
//
// W-INT-6 (INTERACTION-SPEC.md §3 the consistency contract): `inspectable`
// is an OPT-IN 8th param (default false — CONTRACT: every pre-existing call
// site stays byte-identical). Only pass true from a caller whose chart is
// ACTUALLY nested inside a `data-action="lens-open"` wrapper — stamping
// `data-inspect` on a point nobody can click into would be a dead affordance
// the spec's own "nothing is interactive-by-surprise" law forbids (§1.10,
// §3's inverse rule). `data-date` mirrors `data-cl` (the date label) under
// the contract's own literal attribute name (§3 rule 4: inspectable + time-
// anchored ⇒ SCOPABLE) — same value, formal name, no behavior change (the
// scope-brush drag itself reads the wrapper's own data-scope-dates, not this).
//
// `rovingIndex` (9th param, default null) is the roving-tabindex ordinal
// this point holds within its series (core/roving-tabindex.js, §5.2/§7
// W-INT-6). Only index 0 renders `tabindex="0"` at first paint — every other
// index renders `tabindex="-1"` — so a dense 40-point series never dumps 40
// real Tab stops onto the page (the exact "wall of affordances" §5.1 warns
// against); ArrowLeft/Right then move the SINGLE active stop between
// siblings (core/roving-tabindex.js's initRovingTabindex()). Ignored
// (renders nothing) when `inspectable` is false — roving tabindex is only
// ever layered on top of an already-inspectable point, never a bare hover
// target.
//
// `iso` (10th param, default null — U15 2026-09-24 optimize-16) is the point's
// calendar day ('YYYY-MM-DD'). When given it is stamped as `data-iso`, which is
// what linked hover (chart-link.js) matches across charts. Absent → the markup
// is byte-identical to before.
export function hitTarget(cx, cy, value, label, name, color, r = 9, inspectable = false, rovingIndex = null, iso = null) {
  const roving = inspectable && Number.isInteger(rovingIndex);
  // a11y (axe aria-command-name — caught by a live smoke pass the moment
  // roving:true shipped without this): a role="button" element MUST have an
  // accessible name. Mirrors chart-lines.js's own markerHit() precedent
  // (`aria-label="Zoom to ${name}: ${value}"`) rather than inventing a new
  // phrasing — "Inspect" is the correct verb here (this button opens the
  // Lens, it doesn't navigate/zoom).
  const ariaLabel = roving
    ? ` aria-label="${escapeHtml(`Inspect ${name || 'data point'}${label ? ` on ${label}` : ''}: ${value}`)}"`
    : '';
  return `<circle class="chart-hit" cx="${Number(cx).toFixed(1)}" cy="${Number(cy).toFixed(1)}" r="${r}" fill="transparent"`
    + ` data-cv="${escapeHtml(String(value))}"`
    + (label ? ` data-cl="${escapeHtml(String(label))}"` : '')
    + (name ? ` data-cs="${escapeHtml(String(name))}"` : '')
    + (color ? ` data-cc="${escapeHtml(String(color))}"` : '')
    + (inspectable ? ' data-inspect' : '')
    + (inspectable && label ? ` data-date="${escapeHtml(String(label))}"` : '')
    + (iso ? ` data-iso="${escapeHtml(String(iso))}"` : '')
    + (roving ? ` role="button" tabindex="${rovingIndex === 0 ? '0' : '-1'}"${ariaLabel}` : '')
    + `></circle>`;
}

// Bound the number of transparent hover targets a series emits.  A dense series
// (e.g. an "all time" daily trends line) would otherwise add one SVG node per
// point per series and bloat the DOM.  Up to MAX_HITS indices get a hit-target;
// beyond that they're sampled evenly (first + last always included) so hover
// stays available across the whole series without the node blow-up.
export const MAX_HITS = 120;
export function _hitIndices(n) {
  const set = new Set();
  if (n <= 0) return set;
  if (n <= MAX_HITS) {
    for (let i = 0; i < n; i += 1) set.add(i);
    return set;
  }
  const step = (n - 1) / (MAX_HITS - 1);
  for (let k = 0; k < MAX_HITS; k += 1) set.add(Math.round(k * step));
  set.add(0); set.add(n - 1);
  return set;
}

// Compute the set of indices to show VISIBLE data-point markers at.
// For series with n ≤ MARKER_DENSE_CAP: every point gets a marker.
// For denser series: first, last, plus the global min and max indices only.
// This keeps dense charts (e.g. 365-day trends) from becoming beaded necklaces
// while still signalling that individual data points exist.
// The HOVER HITS are always on every point (bounded by _hitIndices); these
// markers are purely for visual discoverability.
export const MARKER_DENSE_CAP = 40;
export function _markerIndices(n, cap = MARKER_DENSE_CAP) {
  if (n <= 0) return new Set();
  if (n <= cap) {
    const set = new Set();
    for (let i = 0; i < n; i += 1) set.add(i);
    return set;
  }
  // Sparse: always show first + last + evenly-spaced sample (about every cap/2
  // points), so the user can see the overall cadence of real data points.
  const set = new Set([0, n - 1]);
  const step = Math.ceil(n / (cap / 2));
  for (let i = 0; i < n; i += step) set.add(i);
  return set;
}

// ─── chartKey — stable fingerprint (unified: union of both prior impls) ─────
// Two call shapes existed before this module:
//   chartKey(routeId, chartId, series)  — charts-extra.js public API, used by
//     screen adapters (dashboard/post-detail/trends/export) to build a stable
//     data-chart-key for the draw-in animation system.
//   _deriveChartKey(opts)               — charts.js-internal, used by
//     lineChart() itself when `animate:true` and no explicit chartKey option
//     is supplied; opts is the raw lineChart({ series, ... }) options object.
// Both build the identical per-series fingerprint string
// `${len}:${first}:${last}:${sum}` joined with ';' — they differ only in the
// prefix (`${routeId}|${chartId}|...` vs `linechart|...`) and in what they're
// handed (a series array directly vs an options object to destructure).
// Unified here as a single implementation with an internal fingerprint builder
// shared by both call shapes, so the two prefixes are preserved byte-for-byte.
function _seriesFingerprint(series) {
  return (Array.isArray(series) ? series : []).map((s) => {
    const p = s.points || [];
    return `${p.length}:${p[0] ?? ''}:${p[p.length - 1] ?? ''}:${p.reduce((a, b) => a + (+b || 0), 0)}`;
  }).join(';');
}

/**
 * chartKey(routeId, chartId, series) — stable fingerprint per §3.2.
 * series = [{ points: number[] }]
 */
export function chartKey(routeId, chartId, series) {
  return `${routeId}|${chartId}|${_seriesFingerprint(series)}`;
}

// Derive a stable chart key from lineChart's raw options object (§3.2). Used
// internally by lineChart() when animate:true and no explicit chartKey is
// passed. Kept as a distinct export (not part of the public chartKey surface)
// since its input shape (an options object) differs from chartKey's (routeId,
// chartId, series) — callers of the public API are unaffected.
export function _deriveChartKeyFromOpts(opts) {
  const { series = [] } = opts;
  return `linechart|${_seriesFingerprint(series)}`;
}

// ─── geoRamp / geoRampByRank — choropleth density ramps ──────────────────────

/**
 * geoRamp(value, min, max) → 'geo-1'|'geo-2'|'geo-3'|'geo-4'
 * Maps a value in [min,max] to a density class by quartile.  §2.13.
 */
/**
 * thinAxisLabels(labels, fracs, maxCount) — width-aware x-axis label
 * decimation (live-qa S2 finding: full-width label sets collide inside
 * ~284px small-multiple panels). Keeps the FIRST and LAST labels and samples
 * the interior evenly; returns { labels, fracs } index-aligned. Pure; never
 * mutates inputs. maxCount < 2 clamps to 2 (first + last).
 */
export function thinAxisLabels(labels, fracs, maxCount) {
  const ls = Array.isArray(labels) ? labels : [];
  const fs = Array.isArray(fracs) ? fracs : [];
  const n = Math.min(ls.length, fs.length);
  const max = Math.max(2, Math.floor(Number(maxCount) || 0));
  if (n <= max) return { labels: ls.slice(0, n), fracs: fs.slice(0, n) };
  const idxs = [0];
  const interior = max - 2;
  for (let k = 1; k <= interior; k++) {
    idxs.push(Math.round((k * (n - 1)) / (max - 1)));
  }
  idxs.push(n - 1);
  const seen = new Set();
  const outL = [];
  const outF = [];
  for (const i of idxs) {
    if (seen.has(i)) continue;
    seen.add(i);
    outL.push(ls[i]);
    outF.push(fs[i]);
  }
  return { labels: outL, fracs: outF };
}

export function geoRamp(value, min, max) {
  const f = (Number(value) - min) / ((max - min) || 1);
  if (f < 0.25) return 'geo-1';
  if (f < 0.50) return 'geo-2';
  if (f < 0.75) return 'geo-3';
  return 'geo-4';
}

/**
 * geoRampByRank(index, count) — rank-based variant for the existing choropleth.
 * Replaces `lvN` class names with `geo-N` so they track --geo-* tokens.
 */
export function geoRampByRank(index, count) {
  if (count <= 1) return 'geo-4';
  return 'geo-' + Math.min(4, Math.max(1, Math.ceil(((count - index) / count) * 4)));
}

// ─── legend / chartShell / loadingSkeleton / errorState — chart-shell UI ─────
// Generic layout helpers with no dependency on any specific chart primitive;
// they live here (not chart-bars/chart-lines/chart-grids) since every chart
// family uses them and chart-core is the zero-cross-import base module.

/**
 * legend(items, { action, size }) → string
 *
 * items = [{ label, color, shape?='dot', on?=true, action?, value? }]
 */
export function legend(items, {
  action = null,
  size = 9,
} = {}) {
  let html = '';
  items.forEach((item) => {
    const color = escapeHtml(String(item.color || 'var(--text-3)'));
    const lbl = escapeHtml(String(item.label || ''));
    const shape = item.shape === 'sq' ? 'sq' : 'dot';
    const on = item.on !== false;
    const itemAction = item.action || action;
    // §3: a series the chart dashed (disambiguateSeries `_dash`/`dash`) gets a
    // matching dashed swatch so the legend reads the same as its line. The lifted
    // color (if any) already rides on item.color. dash → a striped background; the
    // swatch is otherwise the solid color.
    const dash = item.dash === true;
    const bg = dash
      ? `repeating-linear-gradient(90deg, ${color} 0 4px, transparent 4px 6px)`
      : color;
    const swatch = `<span class="chart-legend-sw ${shape}${dash ? ' dashed' : ''}" style="width:${size}px;height:${size}px;background:${bg};display:inline-block;flex-shrink:0"></span>`;
    const labelSpan = `<span class="t-caption" style="color:var(--text-2)">${lbl}</span>`;
    const valueSpan = item.value !== undefined
      ? `<span class="t-caption" style="color:var(--text-3);margin-left:4px">${escapeHtml(String(item.value))}</span>`
      : '';
    if (itemAction) {
      html += `<button class="chart-legend-item" type="button" aria-pressed="${on ? 'true' : 'false'}" data-action="${escapeHtml(String(itemAction))}" data-legend-key="${lbl}">${swatch}${labelSpan}${valueSpan}</button>`;
    } else {
      html += `<span class="chart-legend-item">${swatch}${labelSpan}${valueSpan}</span>`;
    }
  });
  return `<div class="chart-legend">${html}</div>`;
}

/**
 * chartShell({ title?, legend?, body, height?, ariaLabel? }) → string
 */
export function chartShell({
  title,
  legend: legendHtml,
  body,
  height,
  ariaLabel,
} = {}) {
  const heightStyle = height ? ` style="min-height:${Number(height).toFixed(0)}px"` : '';
  const titleHtml = title ? `<div class="card-title t-title">${escapeHtml(String(title))}</div>` : '';
  const legendBlock = legendHtml ? `<div class="chart-legend-wrap">${legendHtml}</div>` : '';
  const ariaAttr = ariaLabel ? ` aria-label="${escapeHtml(String(ariaLabel))}"` : '';
  return `<div class="chart-shell"${ariaAttr}${heightStyle}>${titleHtml}${legendBlock}<div class="chart-shell-body">${body || ''}</div></div>`;
}

/**
 * loadingSkeleton({ width?, height?, kind? }) → string
 * kind: 'line' | 'bars' | 'donut'
 */
export function loadingSkeleton({
  width,
  height = 200,
  kind = 'line',
} = {}) {
  const h = Number(height);
  const wStyle = width ? `width:${Number(width).toFixed(0)}px;` : 'width:100%;';
  let inner = '';
  if (kind === 'bars') {
    inner = Array.from({ length: 5 }, (_, i) => {
      const bh = 40 + (i % 3) * 20;
      return `<div style="flex:1;height:${bh}px;background:var(--bg-3);border-radius:var(--r-sm)"></div>`;
    }).join('');
    inner = `<div style="display:flex;align-items:flex-end;gap:6px;height:${h.toFixed(0)}px;padding:8px">${inner}</div>`;
  } else if (kind === 'donut') {
    const s = Math.min(h, 120);
    const sw = Math.round(s * 0.32 / 2);
    inner = `<div style="width:${s}px;height:${s}px;border-radius:50%;border:${sw}px solid var(--bg-3);margin:auto"></div>`;
  } else {
    // 'line': faint dashed baseline
    inner = `<svg width="100%" height="${h.toFixed(0)}" viewBox="0 0 200 ${h.toFixed(0)}" aria-hidden="true"><line x1="4" y1="${(h * 0.7).toFixed(0)}" x2="196" y2="${(h * 0.7).toFixed(0)}" stroke="var(--bg-3)" stroke-dasharray="3 4"/></svg>`;
  }
  return `<div class="chart-skeleton" style="${wStyle}height:${h.toFixed(0)}px" aria-busy="true" aria-label="Loading chart">${inner}</div>`;
}

/**
 * errorState({ message?, retryAction?, height? }) → string
 */
export function errorState({
  message,
  retryAction = 'chart-retry',
  height,
} = {}) {
  const heightStyle = height ? ` style="min-height:${Number(height).toFixed(0)}px"` : '';
  const msgHtml = message ? `<p class="t-body" style="color:var(--text-2)">${escapeHtml(String(message))}</p>` : '';
  const iconSvg = `<svg xmlns="http://www.w3.org/2000/svg" width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><path d="M12 9v4"/><path d="M12 17h.01"/></svg>`;
  return `<div class="chart-error chart-empty" data-empty-reason="error" role="status"${heightStyle}>`
    + `<div style="width:40px;height:40px;border-radius:var(--r-lg);background:color-mix(in srgb,var(--bad) 18%,transparent);display:flex;align-items:center;justify-content:center;color:var(--bad)">${iconSvg}</div>`
    + `<p class="t-title">Couldn&#x2019;t load this chart</p>`
    + msgHtml
    + `<button class="btn sm ghost" type="button" data-action="${escapeHtml(String(retryAction))}">Retry</button>`
    + `</div>`;
}
