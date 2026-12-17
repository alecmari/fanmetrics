// components/chart-lines.js — sparkline & multi-series line chart engine.
//
// Phase 2: B-02/B-07/B-08/B-09/B-20/E-06/E-07 fixes applied.
//
// CONTRACT (AUDIT §C): sparkline, lineChart keep their exact signatures,
// option keys, and return semantics. 19 call sites must work byte-compatibly.
// New options carry backwards-compatible defaults.
//
// Renderer law: vanilla JS/ESM, pure string functions — no DOM, no fetch.
// escapeHtml() every interpolated string.  Numbers in SVG coordinates via
// Number(...).toFixed(n) — never user text in a coordinate.
import { escapeHtml, getPlatformMeta } from '../lib.js';
import { fmtCount } from '../lib/passport-format.js';
import { hitTarget, _hitIndices, _markerIndices, platformStroke, _deriveChartKeyFromOpts, emptyState, capTicks } from './chart-core.js';
// THE TRACE (components/chart-trace.js) — Honest Gap hatch + the ONE SPINE
// today marker. One-way dependency: chart-trace.js imports only lib.js +
// chart-core.js, so chart-lines.js → chart-trace.js adds no cycle.
import { honestGapBands, todayMarkerSvg } from './chart-trace.js';
// U10-08: the canonical platform paint table (mirror of
// styles/06-platform-hues.css). §3's collision resolver used to be blind to it
// — see the _colorHue / _applyTreatment comments below. platform-palette.js
// imports nothing, so this adds no cycle.
import { pfPaintHue, pfDash, PF_TOKEN_KEYS } from '../platform-palette.js';
// U15 (2026-09-24 optimize-16): calendar-date placement (one mapping shared by
// linked hover, event markers and the pace line) + the marker/pace drawing.
// Both import only lib.js / chart-dates.js — no cycle back into this file.
import { isoDay, isoDayMs, msToIsoDay, allIsoDates, dateAxis, DAY_MS } from './chart-dates.js';
import { eventMarkersSvg, resolveTarget, paceStatus, paceSvg } from './chart-events.js';

// ─── sparkBaseline — dashed placeholder for <2 points (B-20) ─────────────────
/**
 * sparkBaseline({ w, h }) — returns a dashed baseline placeholder SVG.
 * Callers opt in; sparkline() itself still returns '' for <2 points (CONTRACT).
 */
export function sparkBaseline({ w = 160, h = 40 } = {}) {
  const mid = (h / 2).toFixed(1);
  const x2 = (w - 4).toFixed(1);
  return `<svg class="spark spark-empty" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" width="${w}" height="${h}" aria-hidden="true"><line x1="4" y1="${mid}" x2="${x2}" y2="${mid}" stroke="var(--rule-strong)" stroke-dasharray="2 3"/></svg>`;
}

// ─── sparkline (CONTRACT C-01/C-04/C-05/C-06/C-07/C-18/C-19) ────────────────
// Small sparkline.  `points` is an array of numbers.
//
// B-02 FIX: preserveAspectRatio="xMidYMid meet" (was "none").
//   Container-fit: width/height attrs provide the intrinsic aspect ratio;
//   CSS `.spark{display:block;max-width:100%;height:auto}` lets it scale without
//   distortion.
//
// B-09 FIX: sparkline hit-targets r=9 (was r=6) to close hover gaps at MAX_HITS.
//
// B-20 NOTE: still returns '' for <2 finite points (CONTRACT).  Callers wanting
//   a dashed-baseline placeholder call sparkBaseline() (this module).
//
// E-07 FIX: ariaHidden option for decorative sparks.
//
// fill=true: 18% vertical gradient per §8.3 (was flat 16% block).
export function sparkline(points, {
  color = 'var(--accent)',
  w = 160,
  h = 40,
  dots = false,
  sw = 2.5,
  fill = false,
  labels = null,
  name = '',
  valueFmt = (v) => fmtCount(v), // 2026-09-25 w0bi: kernel count (U+2212 minus)
  ariaHidden = false,    // E-07: decorative spark → aria-hidden, no role/label
  chartKey: ckOpt = null,
  inspectable = false,   // W-INT-6: opt-in data-inspect on this spark's hit-targets —
                        // CONTRACT default false (byte-identical). Pass true only when
                        // the caller wraps this spark in data-action="lens-open" (e.g.
                        // Today's goal-spark) — never on a purely decorative sparkline.
  // `breakOnGaps` — DELETED (optimize-16 w0b u10, 2026-09-25; AUDIT-PLAN
  // theme I, gap1-01/gap1-13). The honest path is now the ONLY path: a null /
  // non-finite entry stays an axis position and LIFTS THE PEN, contiguous
  // observed runs are stroked separately, and a lone observation between two
  // gaps is a dot. Callers that still pass `breakOnGaps: true` (music catalog,
  // release) get exactly what they asked for; the key is simply ignored.
  dates = null,         // optional ISO day per index (u10): when EVERY entry is a
                        // readable day, x is spaced by DATE (K5), not by index.
                        // Absent → index spacing, byte-identical to before.
  gaps = [],            // [{ startFrac, endFrac, reason }] — the hatched Honest Gap bands,
                        // derived by the CALLER from its own missing captures (see
                        // chart-trace.js deriveGapSpans()). This function never guesses
                        // them. Absent/[] → byte-identical output.
} = {}) {
  const raw = Array.isArray(points) ? points : [];
  // THE HONEST DEFAULT (u10, 2026-09-25). A missing capture (null, undefined,
  // '', NaN, a non-numeric string) is an ABSENCE: it is never coerced to 0
  // (Number(null) === 0 used to dive the trace to the floor) and never
  // silently bridged. For an all-finite series the output is byte-identical
  // to the legacy path: one run, one <path>, the same coordinates.
  const pts = raw.map((v) => (v === null || v === undefined || v === '' || typeof v === 'boolean' || !Number.isFinite(Number(v)) ? null : Number(v)));
  const observed = pts.filter((v) => v != null);
  if (observed.length < 2) return '';  // CONTRACT: return '' for <2 points
  const hasHole = observed.length !== pts.length;

  // K11 (u10 fix round, 2026-09-25): a filled wash starts at ZERO, so a
  // `fill` spark's domain always includes 0 and the wash closes to the zero
  // line, never to the series minimum (which drew a rise from nothing). An
  // unfilled spark keeps its own scale (K16: shape only).
  const min = fill ? Math.min(0, ...observed) : Math.min(...observed);
  const max = fill ? Math.max(0, ...observed) : Math.max(...observed);
  const span = (max - min) || 1;
  const pad = 4;
  // K5: date spacing when the caller hands one readable day per point.
  const dayMs = Array.isArray(dates) && dates.length === pts.length
    ? dates.map((d) => (typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d) ? Date.parse(d.slice(0, 10) + 'T00:00:00Z') : NaN))
    : null;
  const byDate = dayMs && dayMs.every(Number.isFinite) && dayMs[dayMs.length - 1] > dayMs[0];
  const X = byDate
    ? (i) => pad + ((dayMs[i] - dayMs[0]) / (dayMs[dayMs.length - 1] - dayMs[0])) * (w - pad * 2)
    : (i) => pad + (pts.length > 1 ? (i / (pts.length - 1)) : 0.5) * (w - pad * 2);
  const Y = (v) => (h - pad) - ((v - min) / span) * (h - pad * 2);

  // One <path> per contiguous observed run, never joined across a null. A
  // run of length 1 is a DOT — drawing a segment from a lone observation
  // would invent a direction the data does not have.
  const runs = [];
  let run = [];
  for (let i = 0; i < pts.length; i += 1) {
    if (pts[i] != null) { run.push(i); } else if (run.length) { runs.push(run); run = []; }
  }
  if (run.length) runs.push(run);
  const runD = (r) => r.map((i, k) => `${k === 0 ? 'M' : 'L'}${X(i).toFixed(1)} ${Y(pts[i]).toFixed(1)}`).join(' ');
  const d = runs.length === 1 && runs[0].length === pts.length ? runD(runs[0]) : '';
  const runSvg = runs.map((r) => {
    if (r.length === 1) {
      const i = r[0];
      return `<circle class="spark-lone" cx="${X(i).toFixed(1)}" cy="${Y(pts[i]).toFixed(1)}" r="${(Number(sw) * 0.9).toFixed(1)}" fill="${escapeHtml(color)}"/>`;
    }
    return `<path d="${runD(r)}" fill="none" stroke="${escapeHtml(color)}" stroke-width="${sw}" stroke-linecap="round" stroke-linejoin="round"/>`;
  }).join('');

  // THE TRACE / Honest Gap (chart-trace.js): hatched bands across the spans the
  // series does NOT cover, emitted FIRST so the hatch sits behind the data it
  // qualifies. `showReasons:false` — a card-sized trace has no room for the mono
  // reason, and honestGapBands() still puts it in a <title> for hover + AT.
  // No wrapper needed: honestGapBands() puts both its <defs> and each band in
  // their own `.honest-gap` groups, which is where the --gap-hatch-* recipe
  // layer is declared (styles/10-charts.css).
  const hatchSvg = (Array.isArray(gaps) && gaps.length)
    ? honestGapBands({
      gaps,
      padL: pad,
      plotW: w - pad * 2,
      padT: pad,
      plotH: h - pad * 2,
      showReasons: false,
    })
    : '';

  // Area fill (§8.3, B-12): 18%→0 vertical linear gradient (unique id per render).
  // Refused when the series has a hole: a continuous wash under a broken
  // stroke would paint straight across the very gap the stroke refused to cross.
  let fillSvg = '';
  if (fill && !hasHole) {
    const uid = _uidCounter++;
    const gradId = `spark-grad-${uid}`;
    fillSvg = `<defs><linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">`
      + `<stop offset="0%" stop-color="color-mix(in srgb, ${escapeHtml(color)} 30%, transparent)"/>`
      + `<stop offset="100%" stop-color="transparent"/>`
      + `</linearGradient></defs>`
      + `<path d="${d} L${X(pts.length - 1).toFixed(1)} ${Y(0).toFixed(1)} L${X(0).toFixed(1)} ${Y(0).toFixed(1)} Z" fill="url(#${gradId})" stroke="none"/>`;
  }

  // Dots: radius 2px per §8.4. A null position gets NO dot — an absent capture
  // must never gain a mark that reads as an observation.
  const dotsSvg = dots
    ? pts.map((v, i) => (v == null ? '' : `<circle cx="${X(i).toFixed(1)}" cy="${Y(v).toFixed(1)}" r="2" fill="${escapeHtml(color)}"/>`)).join('')
    : '';

  // Hit-targets: r=9 (B-09 fix).
  // W-INT-6: rovingSparkCounter mirrors lineChart()'s own per-series ordinal
  // (see that function's matching comment) — a 0-based count over only the
  // hit-targets this sparkline actually emits.
  const sparkHits = _hitIndices(pts.length);
  let rovingSparkCounter = -1;
  const hitSvg = pts.map((v, i) => {
    if (!sparkHits.has(i)) return '';
    if (v == null) return '';  // no hover target over an absence
    rovingSparkCounter += 1;
    return hitTarget(X(i), Y(v), valueFmt(v), labels && labels[i] != null ? labels[i] : '', name, color, 9, inspectable, inspectable ? rovingSparkCounter : null);
  }).join('');

  // E-07: aria attributes.
  let ariaAttrs;
  if (ariaHidden) {
    ariaAttrs = ' aria-hidden="true"';
  } else if (name) {
    ariaAttrs = ` role="img" aria-label="${escapeHtml(name)} trend"`;
  } else {
    ariaAttrs = ' aria-hidden="true"';
  }

  const chartKeyAttr = ckOpt ? ` data-chart-key="${escapeHtml(String(ckOpt))}"` : '';

  // B-02: preserveAspectRatio="xMidYMid meet".
  // CONTRACT: for an all-finite series hatchSvg is '' and runSvg is the one
  // legacy <path>, so this emits the exact legacy byte sequence
  // (fill → single path → dots → hits).
  const strokeSvg = runSvg;
  return `<svg class="spark" viewBox="0 0 ${w} ${h}" preserveAspectRatio="xMidYMid meet" width="${w}" height="${h}"${ariaAttrs}${chartKeyAttr}>${hatchSvg}${fillSvg}${strokeSvg}${dotsSvg}${hitSvg}</svg>`;
}

// Module-level UID counter for unique gradient/defs ids (prevents collisions
// when multiple charts appear in a single render).  Charts are pure string fns;
// this counter is the one permitted module-level mutable (it is not DOM state,
// it is just an incrementing integer scoped to the JS module lifetime).
let _uidCounter = 0;

// ─── disambiguateSeries (§3 same-hue collision) ──────────────────────────────
// When two or more visible line series sit close on the hue wheel (e.g. the
// Apple #FC3C44 / YouTube #FF0000 / SoundCloud #FF5500 / YT-Music #FF0000 red
// pileup), their strokes are indistinguishable. This helper walks the series in
// order, clusters those within HUE_TOL° of an earlier series, and applies a
// per-cluster-position treatment so each line reads distinctly:
//   • 1st in a cluster  → unchanged
//   • 2nd               → dashed (the platform's own canonical
//                         `--pf-<p>-dash` from styles/06-platform-hues.css when
//                         the series names a platform that has one; otherwise
//                         the generic "6 3")
//   • 3rd               → +22% lightness lift (color-mix(in oklch, X 78%, var(--sf-raised)))
//   • 4th               → dash + lift
//   • 5th+              → cycle the same three treatments
// The treatment is recorded as `_dash` (boolean) and a lifted `color`; the legend
// reads the same computed style so its swatch matches its line.
//
// CONTRACT (charts-contract): this MUST be byte-identical for single-series and
// for distinct-hue series — when no two series collide, the input series array is
// returned UNCHANGED (same refs, no added fields). Colors that can't be reduced to
// a hue (CSS vars like var(--accent), named colors) are treated as "no hue" and
// never cluster, so var-colored multi-series (e.g. the C-03 contract chart) are
// untouched and any explicit caller `dashed` flag is preserved.
const HUE_TOL = 14;

// Parse a color string to a hue in [0,360), or null when not derivable.
// Handles #RGB / #RRGGBB hex (→ HSL hue), oklch(L C H) (→ H directly) and
// `var(--pf-<platform>[, fallback])` (→ the canonical paint hue, U10-08). Any
// other form (other var(), rgb(), named) → null (skipped — never forced to
// cluster).
//
// U10-08 — WHY THE var(--pf-*) CASE EXISTS: this resolver was written when the
// only multi-series paint was components/platform.js's brand hex. Since then
// several surfaces paint from styles/06-platform-hues.css's `--pf-*` tokens
// instead, and those series were silently EXEMPT from collision detection —
// `var(...)` is unparseable, so two platforms sitting 13° apart on the canonical
// table rendered as two indistinguishable lines with the resolver reporting no
// collision. The palette knows each token's hue, so a `--pf-*` series is now a
// first-class participant. Every OTHER var() (--accent, --good, --chart-N,
// theme tokens whose value is only known to the document) still returns null,
// so the C-03 contract chart and every var-colored caller are untouched.
function _colorHue(color) {
  if (typeof color !== 'string') return null;
  const s = color.trim();
  // var(--pf-<token>) / var(--pf-<token>, <fallback>) — resolve through the
  // canonical table. The token name is matched against the fixed allow-list, so
  // an arbitrary `var(--pf-anything)` string can never fabricate a hue.
  const pf = s.match(/^var\(\s*--pf-([a-z]+)\s*[,)]/i);
  if (pf) {
    const token = pf[1].toLowerCase();
    return PF_TOKEN_KEYS.has(token) ? pfPaintHue(token) : null;
  }
  // oklch(L C H[ / a]) — third number is the hue in degrees.
  const ok = s.match(/^oklch\(\s*[\d.%]+\s+[\d.]+\s+([\d.]+)/i);
  if (ok) {
    const h = Number(ok[1]);
    return Number.isFinite(h) ? ((h % 360) + 360) % 360 : null;
  }
  // Hex.
  let hex = null;
  if (/^#[0-9a-f]{6}$/i.test(s)) hex = s.slice(1);
  else if (/^#[0-9a-f]{3}$/i.test(s)) hex = s.slice(1).split('').map((c) => c + c).join('');
  if (!hex) return null;
  const r = parseInt(hex.slice(0, 2), 16) / 255;
  const g = parseInt(hex.slice(2, 4), 16) / 255;
  const b = parseInt(hex.slice(4, 6), 16) / 255;
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const d = max - min;
  if (d === 0) return null; // achromatic (grey/black/white) — no meaningful hue
  let h;
  if (max === r) h = ((g - b) / d) % 6;
  else if (max === g) h = (b - r) / d + 2;
  else h = (r - g) / d + 4;
  h *= 60;
  return ((h % 360) + 360) % 360;
}

// Smallest angular distance between two hues, in degrees [0,180].
function _hueDist(a, b) {
  const diff = Math.abs(a - b) % 360;
  return diff > 180 ? 360 - diff : diff;
}

// Apply the cluster-position treatment to a series' color/dash. Position 0 →
// unchanged; 1 → dash; 2 → lift; 3 → dash+lift; then cycles (mod 4, position 0 of
// the cycle is never re-reached for a real collision since position 0 is the
// cluster anchor). Returns a NEW series object so the input is never mutated.
function _applyTreatment(sr, pos) {
  const dash = pos === 1 || pos === 3;
  const lift = pos === 2 || pos === 3;
  const next = { ...sr };
  if (dash) {
    next._dash = true;
    // U10-08: styles/06-platform-hues.css already assigns every platform a
    // UNIQUE `--pf-<p>-dash` pattern, specifically so a multi-platform chart
    // never leans on hue alone. This resolver used to invent a generic "6 3"
    // instead, so two different platforms dashed in two different clusters got
    // the SAME dash — the one thing the canonical table was designed to
    // prevent. When the series names a platform with a real canonical dash, use
    // it; otherwise keep "6 3" (via the null default at the render site).
    //   • `_dash` stays a strict boolean — the legend swatch API
    //     (chart-core.js legend(), `item.dash === true`) and the charts-contract
    //     tests both depend on that, and the legend's striped swatch is a
    //     generic "this line is dashed" mark, not a pattern reproduction.
    //   • Instagram's canonical dash is `none` (a solid line by design);
    //     pfDash() returns null for it, so a colliding Instagram series still
    //     gets the generic dash rather than being left visually unresolved.
    const canonical = sr.platform ? pfDash(sr.platform) : null;
    if (canonical) next._dashPattern = canonical;
  }
  if (lift && typeof sr.color === 'string') {
    // SANCTIONED FIX 2: lift toward the theme surface color, not literal white —
    // color-mix(in oklch, X 78%, white) baked a light-mode assumption into dark
    // themes (the "lift" pushed toward paper-white instead of the panel color).
    next.color = `color-mix(in oklch, ${sr.color} 78%, var(--sf-raised))`;
  }
  return next;
}

export function disambiguateSeries(series) {
  if (!Array.isArray(series) || series.length < 2) return series;
  const hues = series.map((s) => _colorHue(s && s.color));
  // Cluster index per series: each series joins the cluster of the first earlier
  // series within HUE_TOL°; otherwise it starts a new cluster.
  const clusterAnchor = []; // for each series → the anchor index of its cluster
  const clusterPos = [];    // position within the cluster (0 = anchor)
  const counts = new Map(); // anchor index → current member count
  for (let i = 0; i < series.length; i++) {
    const hi = hues[i];
    let anchor = i;
    if (hi != null) {
      for (let j = 0; j < i; j++) {
        if (hues[j] != null && clusterAnchor[j] === j && _hueDist(hi, hues[j]) < HUE_TOL) {
          anchor = j; break;
        }
      }
    }
    clusterAnchor[i] = anchor;
    const pos = counts.get(anchor) || 0;
    clusterPos[i] = pos;
    counts.set(anchor, pos + 1);
  }
  // No cluster reached ≥ 2 members → nothing collides → return the input UNCHANGED
  // (byte-identical guarantee for single-series / distinct-hue charts).
  let anyCollision = false;
  for (const c of counts.values()) { if (c >= 2) { anyCollision = true; break; } }
  if (!anyCollision) return series;
  return series.map((sr, i) => (clusterPos[i] > 0 ? _applyTreatment(sr, clusterPos[i] % 4) : sr));
}

// ─── forward-fill honesty (opt-in via series.measured) ───────────────────────
// A series MAY carry a `measured` boolean array index-aligned with its points:
//   measured[i] === true  → point i is a REAL (non-null) reading.
//   measured[i] === false → point i was carried forward from an earlier reading.
// When present, lineChart draws carried-forward run segments DASHED + lower
// opacity and places visible markers ONLY at real readings, so a flat run of
// forward-filled values is visibly distinct from measured data instead of reading
// as a fresh straight line. This is OPT-IN: a series WITHOUT a measured array (the
// trends screen, every legacy caller) renders byte-identically to before. The
// detection deliberately requires a non-empty array with at least one `false` —
// an empty array or an all-true array is a no-op (all points are real).
function _seriesHasCarried(sr) {
  return Array.isArray(sr.measured)
    && sr.measured.length === sr.points.length
    && sr.measured.some((m) => m === false);
}

// ─── per-point provenance dots (KIT ADDITION, Phase 3, D-2.2-3) ──────────────
// Renders one data-point dot as its provenance glyph shape instead of a plain
// filled circle: circle/ring/rect/rotated-rect/half via SVG, class prov-<key>.
// Unrecognized/absent provKey → the original plain filled circle (byte-identical
// to the pre-existing .ln-dot markup for every caller that doesn't opt in).
function _provDotSvg(provKey, cx, cy, r, color) {
  const x = Number(cx).toFixed(1);
  const y = Number(cy).toFixed(1);
  const rr = Number(r).toFixed(1);
  const c = escapeHtml(String(color));
  switch (provKey) {
    case 'rounded':
      return `<circle class="ln-dot prov-rounded" cx="${x}" cy="${y}" r="${rr}" fill="none" stroke="${c}"/>`;
    case 'manual': {
      const s = (Number(r) * 1.7).toFixed(1);
      const half = Number(r) * 0.85;
      return `<rect class="ln-dot prov-manual" x="${(Number(x) - half).toFixed(1)}" y="${(Number(y) - half).toFixed(1)}" width="${s}" height="${s}" fill="${c}"/>`;
    }
    case 'imported': {
      const s = (Number(r) * 1.3).toFixed(1);
      return `<rect class="ln-dot prov-imported" x="${(-s / 2).toFixed(1)}" y="${(-s / 2).toFixed(1)}" width="${s}" height="${s}" fill="${c}" transform="translate(${x} ${y}) rotate(45)"/>`;
    }
    case 'passive': {
      const uid = _uidCounter++;
      const id = `ln-prov-half-${uid}`;
      return `<g class="ln-dot prov-passive">`
        + `<defs><clipPath id="${id}"><rect x="${(Number(x) - Number(r)).toFixed(1)}" y="${(Number(y) - Number(r)).toFixed(1)}" width="${rr}" height="${(Number(r) * 2).toFixed(1)}"/></clipPath></defs>`
        + `<circle cx="${x}" cy="${y}" r="${rr}" fill="none" stroke="${c}"/>`
        + `<circle cx="${x}" cy="${y}" r="${rr}" fill="${c}" clip-path="url(#${id})"/>`
        + `</g>`;
    }
    case 'exact':
      return `<circle class="ln-dot prov-exact" cx="${x}" cy="${y}" r="${rr}" fill="${c}"/>`;
    default:
      return `<circle class="ln-dot" cx="${x}" cy="${y}" r="${rr}" fill="${c}"/>`;
  }
}

// ─── Monotone cubic Hermite path (Fritsch–Carlson algorithm) ─────────────────
// Builds an SVG path `d` string using monotone cubic interpolation.
// Properties:
//   - Passes through every data point exactly (Hermite knots).
//   - No overshoot at local extrema (monotone — unlike Catmull-Rom).
//   - null values in sr.points = "lift the pen" (level-shift gap convention); the
//     next non-null point begins a new M subpath rather than a connected segment.
//   - 2-point contiguous segments fall back to straight lines (degenerate cubic).
//   - Returns '' for empty or all-null series.
// Used by lineChart() for all non-measured, non-trailingPartial series (§7).
function _monotoneCubicPath(sr, Xs, Yf) {
  const pts = sr.points;
  if (!Array.isArray(pts) || pts.length === 0) return '';

  let d = '';
  let i = 0;
  while (i < pts.length) {
    if (pts[i] == null) { i++; continue; }

    // Collect contiguous non-null segment.
    const segStart = i;
    while (i < pts.length && pts[i] != null) i++;
    const segEnd = i - 1;
    const segLen = segEnd - segStart + 1;

    const xs = [], ys = [];
    for (let k = segStart; k <= segEnd; k++) {
      xs.push(Xs(sr, k));
      ys.push(Yf(pts[k]));
    }

    d += `M${xs[0].toFixed(1)} ${ys[0].toFixed(1)}`;
    if (segLen >= 3) {
      const m = _monotoneTangents(xs, ys);
      for (let k = 0; k + 1 < segLen; k++) {
        const dx = xs[k + 1] - xs[k];
        const cp1x = xs[k] + dx / 3;
        const cp1y = ys[k] + m[k] * dx / 3;
        const cp2x = xs[k + 1] - dx / 3;
        const cp2y = ys[k + 1] - m[k + 1] * dx / 3;
        d += ` C${cp1x.toFixed(1)} ${cp1y.toFixed(1)} ${cp2x.toFixed(1)} ${cp2y.toFixed(1)} ${xs[k + 1].toFixed(1)} ${ys[k + 1].toFixed(1)}`;
      }
    } else if (segLen === 2) {
      d += ` L${xs[1].toFixed(1)} ${ys[1].toFixed(1)}`;
    }
    // segLen === 1: isolated point — M only, no stroke.
  }
  return d;
}

// ─── connect-gaps path (opt-in via series.connectGaps, Fix #4) ───────────────
// Owner ruling: a streams-over-time series must connect its REAL points with one
// smooth monotone-cubic curve, SKIPPING missing days, rather than lifting the pen
// at every gap (the §7 default) or drawing a flat carried-forward plateau.
//
// A series opts in with `sr.connectGaps === true`. The "real" points are:
//   • when the series carries a `measured` array → the indices where
//     measured[i] === true (carried-forward points are the "missing days" to
//     skip). This is why, for a connectGaps series that ALSO has a measured
//     array, connectGaps WINS for path-building: the path connects the real
//     captures instead of drawing the measured/carried solid+dashed split
//     (_measuredSegments). The measured array still governs which DOTS render
//     (real captures only), so the markers stay honest.
//   • otherwise → the non-null indices (plain null = gap to skip).
// The surviving points keep their ORIGINAL index, so Xs(sr, i) reads the true
// per-point xFrac (or index position) for each — i.e. when a gap is dropped its
// x-position is dropped in lockstep and the kept points stay at their true
// calendar positions. Returns '' for <2 real points (can't honestly draw a line).
function _connectGapsRealIndices(sr) {
  const pts = Array.isArray(sr.points) ? sr.points : [];
  const hasMeasured = Array.isArray(sr.measured) && sr.measured.length === pts.length;
  const idxs = [];
  for (let i = 0; i < pts.length; i += 1) {
    if (pts[i] == null) continue;
    if (hasMeasured && sr.measured[i] !== true) continue;
    idxs.push(i);
  }
  return idxs;
}

// ─── pen lifts inside a connectGaps series (QA fix, PX-mid-6) ────────────────
// A connectGaps series skips axis positions where THIS metric has no reading —
// the metric wasn't re-read that day, but the day itself was covered by other
// captures, so a curve through the real readings is the honest picture.
//
// That is NOT true of a span where NOTHING was measured at all (the Timeline's
// "gap spacers"). Connecting across one of those would interpolate over a hole
// in the evidence, which is precisely what the §7 pen-lift convention exists to
// prevent. A series may therefore declare `penLifts: [axisIndex, …]`: positions
// the curve must BREAK at, however many real readings sit either side.
// Everything else it connects.
function _penLiftSet(sr) {
  const raw = sr && sr.penLifts;
  if (!raw) return null;
  const list = raw instanceof Set ? [...raw] : (Array.isArray(raw) ? raw : []);
  if (!list.length) return null;
  return new Set(list.map((i) => Number(i)).filter((i) => Number.isFinite(i)));
}

// The index runs the STROKE actually connects, in draw order — the single
// source of truth the area fill closes over so the two can never disagree.
//   • connectGaps → real readings, split wherever a declared pen lift falls
//     between two consecutive readings.
//   • otherwise   → contiguous non-null runs (the §7 null-lifts-the-pen default,
//     matching _monotoneCubicPath's own segmentation).
function _seriesRunIdxs(sr) {
  const pts = Array.isArray(sr.points) ? sr.points : [];
  if (sr && sr.connectGaps) {
    const idxs = _connectGapsRealIndices(sr);
    const lifts = _penLiftSet(sr);
    if (!lifts) return idxs.length ? [idxs] : [];
    const runs = [];
    let run = [];
    for (let k = 0; k < idxs.length; k += 1) {
      if (run.length) {
        let broken = false;
        for (let j = run[run.length - 1] + 1; j < idxs[k]; j += 1) {
          if (lifts.has(j)) { broken = true; break; }
        }
        if (broken) { runs.push(run); run = []; }
      }
      run.push(idxs[k]);
    }
    if (run.length) runs.push(run);
    return runs;
  }
  const runs = [];
  let run = [];
  for (let i = 0; i < pts.length; i += 1) {
    if (pts[i] != null) { run.push(i); } else if (run.length) { runs.push(run); run = []; }
  }
  if (run.length) runs.push(run);
  return runs;
}

// Monotone-cubic sub-path through one run of indices. Returns '' for <2 points
// (a lone reading is a dot, and a segment from it would invent a direction).
function _cubicThrough(sr, idxs, Xs, Yf) {
  if (idxs.length < 2) return '';
  const xs = idxs.map((i) => Xs(sr, i));
  const ys = idxs.map((i) => Yf(sr.points[i]));
  const n = xs.length;
  let d = `M${xs[0].toFixed(1)} ${ys[0].toFixed(1)}`;
  if (n >= 3) {
    const m = _monotoneTangents(xs, ys);
    for (let k = 0; k + 1 < n; k += 1) {
      const dx = xs[k + 1] - xs[k];
      const cp1x = xs[k] + dx / 3;
      const cp1y = ys[k] + m[k] * dx / 3;
      const cp2x = xs[k + 1] - dx / 3;
      const cp2y = ys[k + 1] - m[k + 1] * dx / 3;
      d += ` C${cp1x.toFixed(1)} ${cp1y.toFixed(1)} ${cp2x.toFixed(1)} ${cp2y.toFixed(1)} ${xs[k + 1].toFixed(1)} ${ys[k + 1].toFixed(1)}`;
    }
  } else {
    d += ` L${xs[1].toFixed(1)} ${ys[1].toFixed(1)}`;
  }
  return d;
}

function _connectGapsPath(sr, Xs, Yf) {
  return _seriesRunIdxs(sr)
    .map((run) => _cubicThrough(sr, run, Xs, Yf))
    .filter(Boolean)
    .join(' ');
}

// Compute monotone tangents via Fritsch–Carlson §2. Returns m[i] such that the
// cubic Hermite interpolant through the knots is monotone (no overshoot).
function _monotoneTangents(xs, ys) {
  const n = xs.length;
  if (n < 2) return Array(n).fill(0);

  // Secant slopes.
  const delta = new Array(n - 1);
  for (let i = 0; i < n - 1; i++) {
    const dx = xs[i + 1] - xs[i];
    delta[i] = dx === 0 ? 0 : (ys[i + 1] - ys[i]) / dx;
  }

  // Initial tangents: arithmetic mean of adjacent secants.
  const m = new Array(n);
  m[0] = delta[0];
  for (let i = 1; i < n - 1; i++) m[i] = (delta[i - 1] + delta[i]) / 2;
  m[n - 1] = delta[n - 2];

  // Enforce monotonicity (§2 of Fritsch & Carlson, 1980).
  for (let i = 0; i < n - 1; i++) {
    if (Math.abs(delta[i]) < 1e-10) {
      m[i] = 0;
      m[i + 1] = 0;
    } else {
      const alpha = m[i] / delta[i];
      const beta = m[i + 1] / delta[i];
      const s = alpha * alpha + beta * beta;
      if (s > 9) {
        const t = 3 / Math.sqrt(s);
        m[i] = t * alpha * delta[i];
        m[i + 1] = t * beta * delta[i];
      }
    }
  }
  return m;
}

// Build per-segment stroke paths for a measured-aware series. A segment (i → i+1)
// is SOLID only when BOTH endpoints are real measurements; any segment touching a
// carried-forward point is DASHED (the forward-fill is honest, not a real trend).
// Adjacent same-class segments are coalesced into one <path> so the output stays
// compact. Returns { solid: <path-d string>, dashed: <path-d string> } where each
// is a possibly-empty space-joined sequence of "Mx y Lx y" sub-paths.
function _measuredSegments(sr, Xs, Yf) {
  const pts = sr.points;
  const measured = sr.measured;
  let solid = '';
  let dashed = '';
  for (let i = 0; i + 1 < pts.length; i += 1) {
    const x1 = Xs(sr, i).toFixed(1);
    const y1 = Yf(pts[i]).toFixed(1);
    const x2 = Xs(sr, i + 1).toFixed(1);
    const y2 = Yf(pts[i + 1]).toFixed(1);
    const seg = `M${x1} ${y1} L${x2} ${y2}`;
    if (measured[i] === true && measured[i + 1] === true) {
      solid += (solid ? ' ' : '') + seg;
    } else {
      dashed += (dashed ? ' ' : '') + seg;
    }
  }
  return { solid, dashed };
}

// ─── lineChart (CONTRACT C-02/C-03/C-08/C-09) ────────────────────────────────
// Multi-series line chart.  Returns an honest empty placeholder string when
// every series is empty or when yMax ≤ 0 (B-07/B-08 fix).
//
// B-07/B-08 FIX: guard now includes `yMax <= 0` (all-zero data no longer
//   collapses to a flat invisible line).
//
// E-06 FIX: required aria-label (ariaLabel option, or derived from series).
//
// area fill: per-series `fill:true` emits a 18% gradient (§8.3, §2.3 areaChart policy).
export function lineChart(opts) {
  const {
    series = [],
    xLabels = [],
    yMax,
    yMin = 0,
    yTicks = [],
    yFmt = (v) => String(v),
    width = 760,
    height = 320,
    padL = 54,
    padR = 24,
    padT = 28,
    padB = 38,
    dots = true,
    // `right = null` — DUAL-AXIS OPTION DELETED (unit 10 banned-audit B3,
    // owner ruling 2026-07-25). It accepted `{ max, ticks, fmt }` and gave the
    // caller a second, independent y-scale: a `Yr` mapper, a tick column drawn
    // at the right margin, and a per-series opt-in onto it. The fix
    // wave removed the only CALL SITE (screens/content/post/view.js, now two
    // stacked lanes on one shared x-geometry) but left the primitive standing;
    // GROUND-TRUTH-DIGEST §Charts bans dual axes with NO carve-out, and a
    // dormant capability is how a banned pattern comes back — v5-design-gate
    // check 12 detector (c) was written specifically to fail on it, which is
    // why this file was held out of that gate's SCOPE_MANIFEST until now.
    // Sanctioned replacements: two stacked lanes sharing one x-geometry, an
    // indexed-100 overlay, or small multiples. Do not re-add this option.
    emptyLabel = 'Not enough data yet',
    emptyReason = null, // B-11: reason key → richer empty via emptyState()
    // `nonZeroBase` — DELETED (optimize-16 w0b u10, 2026-09-25; gap1-08). It
    // was declared and never read, so the floor policy lived in each caller.
    // The floor rule now lives in components/chart-kernel.js yDomain():
    // bars and areas start at zero (K11); a line above zero is labelled (K12).
    milestones = [],
    releases = [],      // 3.6 trends hub: [{frac,label,date?}] release markers (additive; [] = byte-identical output)
    placements = [],    // 3.7 trends: [{frac,label,date?}] playlist-placement markers (additive; [] = byte-identical)
    eventLine = null,   // 3.7 trends event zoom: {frac,label} — a solid accent line at the zoomed event
    pointLabels = [],
    xLabelFracs = [],   // Parallel to xLabels: per-label 0..1 date fractions for true calendar positioning.
                        // When non-empty, labels are placed at their true positions instead of evenly spaced.
                        // Old call sites pass nothing → empty array → evenly-spaced (byte-identical output).
    tipFmt = (v) => fmtCount(v), // 2026-09-25 w0bi: kernel count (U+2212 minus)
    ariaLabel = null,   // E-06: explicit aria-label
    chartKey: ckOpt = null,   // §3: caller key
    animate = false,          // §3: opt-in draw-in
    impact = null,      // KIT ADDITION (Phase 3, D-2.2-3): impact-window overlay.
                        // { startFrac, endFrac, anchorFrac, baselinePoints:[{frac,value}],
                        //   liftLabel, significant } — absent → byte-identical output
                        // (no-op; verified against the existing chart contract tests).
    inspectable = false, // W-INT-6 (INTERACTION-SPEC.md §3): opt-in — CONTRACT default
                        // false keeps every pre-existing call site byte-identical. Pass
                        // true ONLY when this chart is rendered inside a
                        // data-action="lens-open" wrapper (Explore overlay / Timeline
                        // overlay / Music release-detail today) — stamping data-inspect
                        // on an unreachable point would be a dead affordance.
    gaps = [],          // THE TRACE / Honest Gap (DIGEST §2.12, the "most protected
                        // asset"): [{ startFrac, endFrac, reason }] — a hatched band +
                        // mono reason across each span the data does NOT cover. The
                        // caller derives these from its own missing captures (see
                        // chart-trace.js deriveGapSpans()); this chart never guesses
                        // them. Absent/[] → byte-identical output.
    markers = 'auto',   // L02 / B163 (DESIGN-STANDARD §8: "points for OUTLIERS").
                        // 'auto' (default, byte-identical) keeps the historic
                        // `_markerIndices` sample. 'none' draws no per-sample
                        // marker at all — for a long daily series where the
                        // sampled beads turn a low-amplitude stretch into a
                        // dotted band and promise point-level reading the mark
                        // itself does not carry. The endpoint dot + value chip
                        // (`ln-last-dot`/`ln-last-label`, drawn below) is
                        // unaffected, so the series still ends in a real,
                        // labelled observation.
    // ── U15 (2026-09-24 optimize-16) — charts that answer questions ──────────
    dates = null,       // ISO day per x INDEX (index-aligned with points on the
                        // index axis). Stamps data-iso on every hover point and
                        // data-link-dates on the svg, so linked hover joins this
                        // chart to every other dated chart on the screen. When
                        // omitted, ISO `pointLabels` (length n) are used instead.
                        // Charts on a "day 0…N" axis simply pass nothing.
    xDomain = null,     // { start, end } ISO — the TRUE time span a caller's
                        // `xFracs` cover. Needed to place events / a pace line on
                        // an xFracs chart (the index axis uses `dates` instead).
    events = [],        // [{ date, kind, label, href?, action?, data? }] —
                        // kind ∈ post | pitch | playlist | note | release. Small
                        // glyphs on the x axis, stacked when they collide,
                        // hover card via chart-tooltip.js. Dates outside the
                        // chart's range are not drawn (counted on the svg as
                        // data-evt-offscreen). See chart-events.js.
    target = null,      // { value, byDate, fromDate?, fromValue?, label? } — a
                        // dashed pace line from (fromDate, fromValue) to
                        // (byDate, value) plus "On pace" / "Behind by N" against
                        // the first series' latest reading. fromDate/fromValue
                        // default to that series' first reading. Needs `dates`
                        // or `xDomain`; without either no line is drawn.
    today = null,       // ONE SPINE (DESIGN-SPEC "Timeline / the Spine"): { frac, label? }
                        // — the labeled vertical today marker. Callers compute frac ONCE
                        // via chart-trace.js todayFrac(startMs, endMs), which returns null
                        // (→ no marker) when today falls outside the window. Absent →
                        // byte-identical output.
  } = opts;

  // U15: `markers` historically takes 'auto' | 'none' (sample beads). An ARRAY
  // passed there is read as event markers — the brief's own spelling — and the
  // sample beads keep their default.
  const eventList = (Array.isArray(events) ? events : []).concat(Array.isArray(markers) ? markers : []);
  const beadMode = Array.isArray(markers) ? 'auto' : markers;

  // §3: disambiguate same-hue collisions (Apple/YouTube/SoundCloud/YT-Music red
  // pileup) AFTER filtering to plottable series, so hidden/empty lines never count
  // toward a cluster. Byte-identical when nothing collides (returns the input ref).
  const usable = disambiguateSeries(
    series.filter((s) => Array.isArray(s.points) && s.points.length >= 2),
  );

  // B-07/B-08 FIX: yMax <= 0 is now an empty condition (was only !isFinite).
  if (usable.length === 0 || !Number.isFinite(yMax) || yMax <= 0) {
    // B-11: if emptyReason is set, emit a richer empty tile.
    if (emptyReason) {
      return _inlineEmptyState(emptyReason);
    }
    return `<div class="chart-empty">${escapeHtml(emptyLabel)}</div>`;
  }

  const plotW = width - padL - padR;
  const plotH = height - padT - padB;
  const n = Math.max(...usable.map((s) => s.points.length));

  // Index-based x (fallback).  `Xs(sr, i)` prefers a per-point date fraction.
  const X = (i) => padL + (i / Math.max(1, n - 1)) * plotW;
  const Xs = (sr, i) => {
    if (Array.isArray(sr.xFracs) && Number.isFinite(sr.xFracs[i])) {
      const f = Math.max(0, Math.min(1, sr.xFracs[i]));
      return padL + f * plotW;
    }
    return X(i);
  };
  // ONE value→y mapper. There is deliberately no second one (B3).
  const Yl = (v) => padT + plotH - ((v - yMin) / ((yMax - yMin) || 1)) * plotH;

  // U15: the calendar behind the x axis, when the caller gave one. `axisDates`
  // is index-aligned with the INDEX axis; `dAxis` places any ISO day on it.
  const axisDates = (Array.isArray(dates) && dates.length)
    ? dates
    : ((Array.isArray(pointLabels) && pointLabels.length === n && allIsoDates(pointLabels)) ? pointLabels : null);
  const dAxis = dateAxis({ domain: xDomain, dates: axisDates, xAt: X, padL, plotW });
  const domMs = (xDomain && isoDayMs(xDomain.start) !== null && isoDayMs(xDomain.end) !== null
    && isoDayMs(xDomain.end) > isoDayMs(xDomain.start))
    ? { s: isoDayMs(xDomain.start), e: isoDayMs(xDomain.end) }
    : null;
  const isoAt = (sr, i) => {
    const own = Array.isArray(sr.dates) ? isoDay(sr.dates[i]) : null;
    if (own) return own;
    // A series on its own xFracs is NOT on the index axis, so index dates do
    // not describe it — its own `dates` can, or a caller-declared `xDomain`
    // (frac → the calendar day it stands for, rounded to the day).
    if (Array.isArray(sr.xFracs) && sr.xFracs.length) {
      if (!domMs || !Number.isFinite(sr.xFracs[i])) return null;
      const t = domMs.s + Math.max(0, Math.min(1, sr.xFracs[i])) * (domMs.e - domMs.s);
      return msToIsoDay(Math.round(t / DAY_MS) * DAY_MS);
    }
    return axisDates ? isoDay(axisDates[i]) : null;
  };
  let linkDates = false;

  let defs = '';
  let grid = '';
  const baseTick = yTicks.length ? Math.min(...yTicks.map(Number).filter(Number.isFinite)) : null;
  // r18 charts (Apple Data, "restrained axes"): about four gridlines above the
  // floor, on familiar steps. A caller's tick list that already fits is drawn
  // exactly as given; a denser one keeps the floor and every k-th tick. Only
  // the RULES are thinned — the y-scale (yMax / yMin) is untouched.
  for (const t of capTicks(yTicks)) {
    const y = Yl(t).toFixed(1);
    // U15 polish: the floor line reads as the baseline; the rest stay faint.
    const gcls = Number(t) === baseTick ? 'cgrid cgrid-base' : 'cgrid';
    grid += `<line class="${gcls}" x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}"/>`;
    grid += `<text x="${(padL - 10).toFixed(1)}" y="${y}" text-anchor="end" dominant-baseline="middle" class="chart-ax">${escapeHtml(yFmt(t))}</text>`;
  }
  // B3: the second tick column that used to be drawn at `width - padR + 10`
  // is gone with the option that fed it. One axis, one tick column.

  // A marker hover hit-circle: shared-tooltip data-* attrs (hover card).
  // Release markers only — other marker families render without a hit target.
  const markerHit = (x, y, value, dateStr, name, color) => (
    name === 'Release' ? hitTarget(Number(x), y, value, dateStr || '', name, color, 10) : ''
  );

  // Milestone marker lines + labels.
  let markerSvg = '';
  for (const m of milestones || []) {
    const frac = Math.max(0, Math.min(1, Number(m.frac)));
    if (!Number.isFinite(frac)) continue;
    const x = (padL + frac * plotW).toFixed(1);
    markerSvg += `<line x1="${x}" y1="${padT}" x2="${x}" y2="${(padT + plotH).toFixed(1)}" stroke="var(--rule-strong)" stroke-width="1" stroke-dasharray="2 4" class="chart-milestone"/>`;
    if (m.label) {
      // Anchor flips near the chart edges so a marker at frac≈1 ("Twitch
      // tracking began" on the latest snapshot) reads inward instead of
      // clipping off the right edge; mirrored for the left edge.
      const anchor = frac > 0.85 ? 'end' : (frac < 0.15 ? 'start' : 'middle');
      markerSvg += `<text x="${x}" y="${(padT - 8).toFixed(1)}" text-anchor="${anchor}" class="chart-ax chart-milestone-label">${escapeHtml(m.label)}</text>`;
    }
  }

  // Release markers (3.6 trends hub): a vertical accent line + a disc above the
  // plot, with the release title/date in a shared-tooltip hit target. Additive:
  // the default [] emits nothing, keeping the charts contract byte-identical.
  for (const r of releases || []) {
    const frac = Math.max(0, Math.min(1, Number(r.frac)));
    if (!Number.isFinite(frac)) continue;
    const x = (padL + frac * plotW).toFixed(1);
    markerSvg += `<line x1="${x}" y1="${padT}" x2="${x}" y2="${(padT + plotH).toFixed(1)}" stroke="var(--accent)" stroke-width="1" opacity="0.24" class="chart-release"/>`;
    markerSvg += `<rect x="${(Number(x) - 3).toFixed(1)}" y="${(padT - 8).toFixed(1)}" width="6" height="6" fill="var(--accent)" class="chart-release-flag"/>`;
    if (r.label) {
      // Tooltip via the shared .chart-hit mechanism: value = the release title,
      // label = the release date, series name = "Release".
      markerSvg += markerHit(x, padT - 6, r.label, r.date || '', 'Release', 'var(--accent)');
    }
  }

  // Placement markers (3.7): playlist placements as a third marker family — a
  // short dashed line in a distinct ramp color with a square cap. Additive.
  for (const p of placements || []) {
    const frac = Math.max(0, Math.min(1, Number(p.frac)));
    if (!Number.isFinite(frac)) continue;
    const x = padL + frac * plotW;
    const xs = x.toFixed(1);
    markerSvg += `<line x1="${xs}" y1="${padT}" x2="${xs}" y2="${(padT + plotH).toFixed(1)}" stroke="var(--chart-3)" stroke-width="1" stroke-dasharray="4 3" opacity="0.55" class="chart-placement"/>`;
    markerSvg += `<rect x="${(x - 2.6).toFixed(1)}" y="${(padT - 8.6).toFixed(1)}" width="5.2" height="5.2" fill="var(--chart-3)" class="chart-placement-dot"/>`;
    if (p.label) {
      markerSvg += markerHit(xs, padT - 6, p.label, p.date || '', 'Placement', 'var(--chart-3)');
    }
  }

  // Event-zoom center line (3.7): the anchored event, drawn solid and labeled.
  if (eventLine && Number.isFinite(Number(eventLine.frac))) {
    const frac = Math.max(0, Math.min(1, Number(eventLine.frac)));
    const x = (padL + frac * plotW).toFixed(1);
    markerSvg += `<line x1="${x}" y1="${(padT - 4).toFixed(1)}" x2="${x}" y2="${(padT + plotH).toFixed(1)}" stroke="var(--accent)" stroke-width="1.6" class="chart-event-line"/>`;
    if (eventLine.label) {
      markerSvg += `<text x="${x}" y="${(padT - 10).toFixed(1)}" text-anchor="middle" class="chart-ax chart-event-label">${escapeHtml(eventLine.label)}</text>`;
    }
  }

  // ONE SPINE today marker (chart-trace.js): drawn LAST among the markers so it
  // reads above the grid but under the data strokes, and labeled here — this is
  // the primary spine member, so the sibling event-lane / cadence-rail markers
  // render unlabeled (one "Today" per spine, not three stacked ones).
  if (today && Number.isFinite(Number(today.frac))) {
    markerSvg += todayMarkerSvg({
      frac: today.frac,
      padL,
      plotW,
      y1: padT,
      y2: padT + plotH,
      label: today.label || 'Today',
      labelY: Math.max(10, padT - 8),
    });
  }

  // HONEST GAP (chart-trace.js): hatched bands + mono reasons across the spans
  // the series does not cover. Drawn immediately after the gridlines and before
  // every data mark, so the hatch sits BEHIND the data it is qualifying and the
  // eye reads "nothing was measured here", never "the value was flat here".
  const gapSvg = honestGapBands({
    gaps,
    padL,
    plotW,
    padT,
    plotH,
  });

  // KIT ADDITION (Phase 3, D-2.2-3): impact-window overlay — a shaded band
  // between startFrac/endFrac, a vertical anchor line at anchorFrac, the
  // baseline projection as a dashed path (reusing the same dashed-segment
  // idiom as ln-carried/ln-partial elsewhere in this file), and an escaped
  // lift label near the band top. No-op (impactSvg stays '') when opts.impact
  // is absent — this keeps existing charts byte-identical (verified against
  // tests/charts-contract.test.js and friends).
  let impactSvg = '';
  if (impact && Number.isFinite(Number(impact.startFrac)) && Number.isFinite(Number(impact.endFrac))) {
    const sFrac = Math.max(0, Math.min(1, Number(impact.startFrac)));
    const eFrac = Math.max(0, Math.min(1, Number(impact.endFrac)));
    const bandX1 = padL + Math.min(sFrac, eFrac) * plotW;
    const bandX2 = padL + Math.max(sFrac, eFrac) * plotW;
    impactSvg += `<rect class="impact-band" x="${bandX1.toFixed(1)}" y="${padT.toFixed(1)}" width="${(bandX2 - bandX1).toFixed(1)}" height="${plotH.toFixed(1)}" fill="currentColor"/>`;

    if (Number.isFinite(Number(impact.anchorFrac))) {
      const aFrac = Math.max(0, Math.min(1, Number(impact.anchorFrac)));
      const ax = (padL + aFrac * plotW).toFixed(1);
      impactSvg += `<line x1="${ax}" y1="${padT.toFixed(1)}" x2="${ax}" y2="${(padT + plotH).toFixed(1)}" class="impact-anchor"/>`;
    }

    if (Array.isArray(impact.baselinePoints) && impact.baselinePoints.length >= 2) {
      const bpts = impact.baselinePoints
        .filter((p) => Number.isFinite(Number(p.frac)) && Number.isFinite(Number(p.value)))
        .map((p) => ({ x: padL + Math.max(0, Math.min(1, Number(p.frac))) * plotW, y: Yl(Number(p.value)) }));
      if (bpts.length >= 2) {
        const dBaseline = bpts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
        impactSvg += `<path class="impact-baseline" d="${dBaseline}" fill="none"/>`;
      }
    }

    if (impact.liftLabel) {
      // S3 QA bug 3 residual: a middle-anchored label whose band midpoint sits
      // near the window's left edge extends LEFT past the plot into the y-axis
      // tick zone. Clamp the anchor so the label's estimated half-width
      // (~6.5px/char at the axis type size) stays inside the plot on both
      // sides; on plots too narrow for the label, pin to the plot center.
      const labelHalf = Math.min(plotW / 2, (String(impact.liftLabel).length * 6.5) / 2);
      const rawMid = (bandX1 + bandX2) / 2;
      const lx = Math.max(padL + labelHalf, Math.min(rawMid, padL + plotW - labelHalf)).toFixed(1);
      // S3 F3: the label was positioned at padT-8 unconditionally — fine at
      // the chart's own default padT (28 → y=20), but a caller passing a
      // SHORT top pad (e.g. the Timeline overlay's padT:20 → y=12) puts the
      // label right at/above the chart's own top edge, clipping or
      // overlapping the y-axis ticks drawn at y=padT. Clamp the label to
      // never go above y=12 (SVG viewport top margin), and when padT is too
      // short to leave room above the plot (< 24), move the label INSIDE the
      // band's top instead of trying to float it above the chart — a
      // `--inside` modifier lets styles.css nudge it down/restyle without
      // another geometry branch here.
      const insideBand = padT < 24;
      const ly = insideBand ? (padT + 14).toFixed(1) : Math.max(12, padT - 8).toFixed(1);
      const sigClass = impact.significant ? ' impact-lift--significant' : '';
      const insideClass = insideBand ? ' impact-lift--inside' : '';
      impactSvg += `<text x="${lx}" y="${ly}" text-anchor="middle" class="chart-ax impact-lift${sigClass}${insideClass}">${escapeHtml(String(impact.liftLabel))}</text>`;
    }
  }

  // Fix #1: x-axis labels defend themselves against DUPLICATES and COLLISIONS
  // regardless of what the caller (or an upstream thinner) generated.
  //   (a) DEDUPE — a monthly-framed axis can emit the same month string in
  //       several consecutive ticks when many captures fall inside one month
  //       (e.g. "Jun ’26, Jun ’26, Jun ’26"); collapse each run of identical
  //       consecutive strings to its first occurrence.
  //   (b) COLLISION — estimate each label's half-width in viewBox units
  //       (.chart-ax is 11px; ~0.6em average glyph advance) and drop any interior
  //       label whose box would overlap the previous KEPT label. The first and
  //       last labels are always kept (the endpoint wins: when the final label
  //       would overlap already-kept neighbors, those neighbors are dropped so
  //       the axis endpoint always renders).
  let xlab = '';
  {
    const cand = xLabels.map((lab, i) => {
      // Use true date-fraction when caller supplied xLabelFracs (one true time axis).
      const frac = (Array.isArray(xLabelFracs) && Number.isFinite(xLabelFracs[i]))
        ? Math.max(0, Math.min(1, xLabelFracs[i]))
        : (i / Math.max(1, xLabels.length - 1));
      return { lab: String(lab), x: padL + frac * plotW };
    });
    // (0) SPARSE AXIS SUPPORT (B218 re-fix): a caller that owns a real tick
    //     POLICY (month/quarter majors) passes one entry per DATA POINT with
    //     '' at every non-tick index, so each surviving tick keeps its true
    //     x-fraction. Empty entries are axis holes, never labels — drop them
    //     before dedupe/collision so they cannot emit blank <text> nodes.
    //     Callers that pass only real labels are unaffected (byte-identical).
    const filled = cand.filter((c) => c.lab !== '');
    const deduped = filled.filter((c, i) => i === 0 || c.lab !== filled[i - 1].lab);
    const AX_FS = 12;       // .chart-ax font-size (styles/00-base.css; 12px caption floor, 1.6 W3)
    const GLYPH_ADV = 0.6;  // average glyph advance per char at that size
    const LABEL_GAP = 6;    // min gap between adjacent label boxes (viewBox units)
    const halfW = (s) => (s.length * AX_FS * GLYPH_ADV) / 2;
    const overlaps = (a, b) => (b.x - halfW(b.lab)) < (a.x + halfW(a.lab) + LABEL_GAP);
    const kept = [];
    deduped.forEach((c, i) => {
      if (kept.length === 0) { kept.push(c); return; }
      if (!overlaps(kept[kept.length - 1], c)) { kept.push(c); return; }
      if (i === deduped.length - 1) {
        // Endpoint wins: drop kept neighbors it collides with (never the first).
        while (kept.length > 1 && overlaps(kept[kept.length - 1], c)) kept.pop();
        kept.push(c);
      }
      // else: interior collision → skip this label.
    });
    const yPos = (height - padB + 20).toFixed(1);
    xlab = kept.map((c) => `<text x="${c.x.toFixed(1)}" y="${yPos}" text-anchor="middle" class="chart-ax">${escapeHtml(c.lab)}</text>`).join('');
  }

  let lines = '';
  let hits = '';
  // Fix #2: y-positions of already-placed endpoint value chips, so a second
  // series' chip staggers below a first one instead of stacking over it.
  const endpointLabelYs = [];

  for (const sr of usable) {
    const color = sr.color || platformStroke(sr.platform || '');
    // B3: this used to test a series' `axis` key against the right-hand scale
    // and swap in the `Yr` mapper. Every series resolves against the one axis
    // now; a series descriptor's `axis` key is ignored because it no longer
    // exists anywhere in the codebase.
    const Yf = Yl;
    const seriesName = sr.name || (sr.platform ? getPlatformMeta(sr.platform).name : '');

    // §7: monotone-cubic path with null-gap support (null = lift the pen).
    const d = _monotoneCubicPath(sr, Xs, Yf);

    // §7 Area fill: auto-on when ≤4 visible series; sr.fill===false opts a series
    // out; sr.fill===true forces fill regardless of series count.
    // U15 polish (2026-09-24 optimize-16): auto fill is for a SINGLE series
    // only. Two to four translucent washes stacked on each other muddied every
    // multi-series chart; one line with a soft gradient under it is the calm
    // default. sr.fill === true still forces a wash on any series.
    const autoFill = usable.length === 1;
    const doFill = sr.fill === true || (autoFill && sr.fill !== false);
    // THE FILL MAY NOT CLAIM MORE THAN THE STROKE (QA fix, PX-empty-8).
    //
    // This used to build ONE straight-line hull over every non-null point —
    // "clean closure even when the stroke path has null gaps", which is exactly
    // the defect: behind a stroke that deliberately lifts the pen across an
    // unmeasured span, a smooth unlabelled band ran continuously across that
    // same span. The fill asserted a shape for intervals the line had just
    // refused to interpolate, and it is the fill (a solid area, not a hairline)
    // that the eye reads as "the data was here". The stroke's honesty was
    // cosmetic; the chart still made the claim.
    //
    // The area now follows whatever the stroke actually draws: one closed
    // sub-path per span the stroke connects, with real holes where the stroke
    // has holes. `_seriesRunIdxs` returns those spans in stroke order.
    // K11 (u10 fix round, 2026-09-25): an area starts at zero. A plot whose
    // floor is above zero (yMin > 0) cannot show one, so no wash is drawn;
    // otherwise the wash closes to the zero line (the floor when yMin is 0).
    if (doFill && !(yMin > 0) && sr.points.some((v) => v != null)) {
      const runs = _seriesRunIdxs(sr).filter((run) => run.length >= 2);
      if (runs.length) {
        const uid = _uidCounter++;
        const gradId = `area-grad-${uid}`;
        const baseline = Yl(Math.min(0, yMax)).toFixed(1);
        defs += `<linearGradient id="${gradId}" x1="0" y1="0" x2="0" y2="1">`
          + `<stop offset="0%" stop-color="color-mix(in srgb, ${escapeHtml(color)} 14%, transparent)"/>`
          + `<stop offset="62%" stop-color="color-mix(in srgb, ${escapeHtml(color)} 4%, transparent)"/>`
          + `<stop offset="100%" stop-color="transparent"/>`
          + `</linearGradient>`;
        // U15 polish: the wash's top edge follows the SAME monotone curve the
        // stroke draws (it used to be a straight-segment hull, so the fill
        // poked out from under a curved line). Straight-segment strokes
        // (measured/carried split, trailing partial) keep the straight hull.
        const curved = !_seriesHasCarried(sr) && !sr.trailingPartial;
        const dArea = runs.map((run) => {
          const hull = curved
            ? _cubicThrough(sr, run, Xs, Yf)
            : run.map((k, j) => `${j === 0 ? 'M' : 'L'}${Xs(sr, k).toFixed(1)} ${Yf(sr.points[k]).toFixed(1)}`).join(' ');
          const x0 = Xs(sr, run[0]).toFixed(1);
          const xN = Xs(sr, run[run.length - 1]).toFixed(1);
          return `${hull} L${xN} ${baseline} L${x0} ${baseline} Z`;
        }).join(' ');
        lines += `<path class="ln-area" d="${dArea}" fill="url(#${gradId})" stroke="none"/>`;
      }
    }

    // §7 Level-shift flags: adapter inserts null at break indices and sets
    // sr.levelShiftBreaks=[{index,label}] so lineChart renders a small flag marker.
    if (Array.isArray(sr.levelShiftBreaks)) {
      for (const brk of sr.levelShiftBreaks) {
        const bx = Xs(sr, brk.index);
        lines += `<rect class="chart-shift-flag" x="${(bx - 4).toFixed(1)}" y="${padT.toFixed(1)}" width="8" height="8" fill="${escapeHtml(color)}" opacity="0.55"><title>${escapeHtml(brk.label || 'Tracking shift')}</title></rect>`;
      }
    }

    // §7 Stroke path: solid 2.25px, round caps/joins. An explicit caller `dashed`
    // keeps its "5 4" dash (compare overlays); §3 disambiguation `_dash` gets the
    // platform's own canonical `--pf-<p>-dash` when it has one (U10-08 —
    // `_dashPattern`, set by _applyTreatment), else the generic "6 3".
    // _dashPattern only ever holds a value from the fixed platform-palette
    // table — but a caller may also set the pair directly (screens/content/
    // posts.js does, from that same table), so it is escaped at this sink like
    // every other interpolated attribute. Palette patterns ("6 3", "8 3 2 3")
    // contain no escapable character, so existing output is byte-identical.
    const disambigDash = sr._dashPattern || '6 3';
    const dashAttr = sr.dashed ? 'stroke-dasharray="5 4"' : (sr._dash ? `stroke-dasharray="${escapeHtml(disambigDash)}"` : '');
    const carried = _seriesHasCarried(sr);
    if (sr.connectGaps) {
      // Fix #4: connectGaps WINS over the measured solid/dashed split and over
      // the §7 null pen-lift — one smooth monotone curve through the real
      // captures only, skipping missing/carried days at their true positions.
      // Markers below still honor `measured` (dots at real captures only).
      const dGaps = _connectGapsPath(sr, Xs, Yf);
      if (dGaps) {
        lines += `<path class="ln-path" d="${dGaps}" fill="none" stroke="${escapeHtml(color)}" stroke-width="${sr.sw || 2.25}" style="--sw:${Number(sr.sw) || 2.25}px" ${dashAttr} stroke-linecap="round" stroke-linejoin="round"/>`;
      }
    } else if (carried) {
      // Forward-fill honesty (opt-in): measured segments solid, carried dashed.
      const { solid, dashed } = _measuredSegments(sr, Xs, Yf);
      if (solid) {
        lines += `<path class="ln-path ln-measured" d="${solid}" fill="none" stroke="${escapeHtml(color)}" stroke-width="${sr.sw || 2.25}" style="--sw:${Number(sr.sw) || 2.25}px" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
      if (dashed) {
        lines += `<path class="ln-path ln-carried" d="${dashed}" fill="none" stroke="${escapeHtml(color)}" stroke-width="${sr.sw || 2.25}" style="--sw:${Number(sr.sw) || 2.25}px" stroke-dasharray="3 4" opacity="0.5" stroke-linecap="round" stroke-linejoin="round"/>`;
      }
    } else if (sr.trailingPartial && sr.points.length >= 2) {
      // Trailing partial: solid up to penultimate, dashed open tail for in-progress bucket.
      const dSolid = sr.points.slice(0, -1).map((v, i) => `${i === 0 ? 'M' : 'L'}${Xs(sr, i).toFixed(1)} ${Yf(v).toFixed(1)}`).join(' ');
      const lastIdx = sr.points.length - 1;
      const dTail = `M${Xs(sr, lastIdx - 1).toFixed(1)} ${Yf(sr.points[lastIdx - 1]).toFixed(1)} L${Xs(sr, lastIdx).toFixed(1)} ${Yf(sr.points[lastIdx]).toFixed(1)}`;
      lines += `<path class="ln-path" d="${dSolid}" fill="none" stroke="${escapeHtml(color)}" stroke-width="${sr.sw || 2.25}" style="--sw:${Number(sr.sw) || 2.25}px" ${dashAttr} stroke-linecap="round" stroke-linejoin="round"/>`;
      lines += `<path class="ln-path ln-partial" d="${dTail}" fill="none" stroke="${escapeHtml(color)}" stroke-width="${sr.sw || 2.25}" style="--sw:${Number(sr.sw) || 2.25}px" stroke-dasharray="4 3" opacity="0.55" stroke-linecap="round"/>`;
      lines += `<circle class="ln-partial-tip" cx="${Xs(sr, lastIdx).toFixed(1)}" cy="${Yf(sr.points[lastIdx]).toFixed(1)}" r="3" fill="none" stroke="${escapeHtml(color)}" stroke-width="1.8" opacity="0.55"/>`;
    } else {
      lines += `<path class="ln-path" d="${d}" fill="none" stroke="${escapeHtml(color)}" stroke-width="${sr.sw || 2.25}" style="--sw:${Number(sr.sw) || 2.25}px" ${dashAttr} stroke-linecap="round" stroke-linejoin="round"/>`;
    }

    // Dots: class="ln-dot" for animation targeting. Null-safe.
    //
    // KIT ADDITION (Phase 3, D-2.2-3): per-point provenance dots. A series MAY
    // carry a `prov` array index-aligned with `points` (the same parallel-array
    // idiom as `measured` above) whose entries are a provenance key ('exact'|
    // 'rounded'|'manual'|'imported'|'passive') — semantically this is the
    // per-point `points[i].prov` DESIGN-SPEC describes, expressed as a parallel
    // array so the numeric `points` array (used throughout this file's
    // arithmetic) is untouched. When present for a point, the plain circle is
    // replaced by that provenance's glyph shape (still filled with the
    // series' own color — D-2.2-4, shape carries the meaning, not color).
    // Absent `prov` (every existing caller) → byte-identical plain circles.
    if (dots && n <= 24) {
      lines += sr.points.map((v, i) => {
        if (v == null) return '';
        const provKey = Array.isArray(sr.prov) ? sr.prov[i] : null;
        return _provDotSvg(provKey, Xs(sr, i), Yf(v), sr.dotR || 2.6, color);
      }).join('');
    }

    // Visible data-point markers: class="ln-marker". Null-safe — skip null points.
    // Density cap (_markerIndices): dense series get a sparse sample so charts don't
    // become beaded necklaces; HOVER HITS stay on every point for tooltip access.
    if (!(dots && n <= 24) && beadMode !== 'none') {
      const useMeasured = carried;
      const markerIdx = useMeasured ? null : _markerIndices(sr.points.length);
      lines += sr.points.map((v, i) => {
        if (v == null) return '';
        const show = useMeasured ? (sr.measured[i] === true) : markerIdx.has(i);
        if (!show) return '';
        const cx = Xs(sr, i).toFixed(1);
        const cy = Yf(v).toFixed(1);
        return `<circle class="ln-marker" cx="${cx}" cy="${cy}" r="2.5" fill="${escapeHtml(color)}" stroke="var(--sf-raised)" stroke-width="1.5"/>`;
      }).join('');
    }

    // Transparent hover targets, bounded by _hitIndices. Null-safe.
    //
    // W-INT-6: `rovingCounter` is a per-series 0-based ordinal over ONLY the
    // hit-targets this series actually emits (skips nulls/unsampled indices
    // exactly like siblingEntries() in components/lens.js does when
    // computing the Lens's own step order) — so roving tabindex's "index 0
    // is the initial Tab stop" lines up with the FIRST real, focusable point
    // a keyboard user reaches, never an index that got skipped and rendered
    // nothing.
    const seriesHits = _hitIndices(sr.points.length);
    let rovingCounter = -1;
    hits += sr.points.map((v, i) => {
      if (!seriesHits.has(i) || v == null) return '';
      // U15: a series on its own xFracs may carry its OWN point labels (its
      // i-th point is not the chart's i-th x position — e.g. day-aligned launch
      // curves); they win over the chart-wide arrays.
      const lbl = (Array.isArray(sr.pointLabels) && sr.pointLabels[i] != null) ? sr.pointLabels[i]
        : pointLabels[i] != null ? pointLabels[i]
          : (xLabels.length === n ? xLabels[i] : '');
      rovingCounter += 1;
      const iso = isoAt(sr, i);
      if (iso) linkDates = true;
      return hitTarget(Xs(sr, i), Yf(v), tipFmt(v), lbl || '', seriesName, color, 9, inspectable, inspectable ? rovingCounter : null, iso);
    }).join('');

    // §7 Last-point emphasis: 3.5px dot + tnum end-value chip at the right edge.
    // Skipped for ≥5 series (too many would crowd the right margin — "mud" avoidance).
    if (usable.length <= 4) {
      let li = sr.points.length - 1;
      while (li >= 0 && sr.points[li] == null) li--;
      if (li >= 0) {
        const lx = Xs(sr, li);
        const ly = Yf(sr.points[li]);
        const labelText = tipFmt(sr.points[li]);
        // U15 polish: a soft halo under the endpoint so "where it is now" is the
        // first thing the eye lands on; the dot itself gains a surface ring so
        // it separates from the stroke it sits on.
        lines += `<circle class="ln-last-halo" cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="7" fill="${escapeHtml(color)}"/>`;
        lines += `<circle class="ln-last-dot" cx="${lx.toFixed(1)}" cy="${ly.toFixed(1)}" r="3.5" fill="${escapeHtml(color)}" stroke="var(--sf-raised)" stroke-width="1.5"/>`;
        // Fix #2a — CLAMP: the chip normally sits to the RIGHT of the dot
        // (start-anchored). When the dot is near the right edge the chip would
        // clip the viewBox, so flip it to the LEFT (end-anchored). Estimate the
        // chip width from the formatted string (.ln-last-label ≈ 11px, ~0.6em/char).
        const LBL_FS = 11, LBL_GLYPH = 0.6, LINE_H = 13;
        const estW = String(labelText).length * LBL_FS * LBL_GLYPH;
        // Flip only when the chip would actually run past the viewBox edge — a
        // short chip legitimately uses part of the padR margin (byte-compatible
        // with the pre-fix right placement); a wide one ("1.28M") would clip and
        // flips to the LEFT of the dot instead (the "17," cut-off evidence).
        const flip = (lx + 6 + estW) > (width - 2);
        // PX-mid-5 (second pass) — a flipped chip used to be end-anchored at
        // `lx - 6`, i.e. shoved to the LEFT of the endpoint and therefore fully
        // inside the plot, on top of the stroke that leads into it. End-anchoring
        // at the viewBox edge instead spends the whole right margin first, so as
        // much of the chip as the geometry allows lands OUTSIDE the plot. The
        // vertical clearance below does the rest.
        const tx = flip ? (width - 2) : lx + 6;
        const anchorAttr = flip ? ' text-anchor="end"' : '';
        // Fix #2b — STAGGER: when a previously-placed chip sits within one
        // line-height vertically, push this one down (greedy) so two series'
        // endpoint chips don't stack on top of each other / over the marker dot.
        // FW-REMEDIATION (2026-07-24, pixel gate) — Fix #2c, VERTICAL CLEARANCE:
        // a flipped chip is drawn to the LEFT of the last point, i.e. directly
        // on top of the stroke that leads into it (the gate photographed
        // Export's "24,752" sitting across its own series line and end dot).
        // Start it one line-height ABOVE the point so it clears the stroke,
        // clamped inside the plot's top padding. The un-flipped chip sits to
        // the right of the last point, past the end of the stroke, so it keeps
        // its baseline placement (byte-identical output for that path).
        // PX-mid-5 (second pass) — `Math.max(padT + LBL_FS, ly - LINE_H)` was the
        // bug: it clamps the lift at the top of the plot, so a chip whose endpoint
        // is NEAR THE TOP got no clearance at all. That is not an edge case — the
        // endpoint of a growth series IS the maximum, so it sits near the top by
        // construction. Measured on Export's "Reach over time" (width 760, padR 24,
        // last point at x 736, "140,801" ≈ 46px wide → flip): ty resolved to
        // padT + 11 = 27 against ly ≈ 30, i.e. a 3px offset, and the 4x crop shows
        // the blue stroke and two marker dots running straight through the digits.
        // Same shape on the release dossier's By-platform chart.
        //
        // So: choose the direction that HAS room. Above is preferred (it keeps the
        // reading order value-then-line); below is used when the endpoint is
        // top-pinned; and when neither side has a full line-height the chip takes
        // whichever side has more, rather than silently landing on the stroke.
        let ty = ly;
        if (flip) {
          const roomAbove = ly - (padT + LBL_FS);
          const roomBelow = (padT + plotH) - ly;
          if (roomAbove >= LINE_H) ty = ly - LINE_H;
          else if (roomBelow >= LINE_H) ty = ly + LINE_H;
          else ty = roomAbove >= roomBelow ? padT + LBL_FS : padT + plotH;
        }
        let guard = 0;
        while (guard < 8 && endpointLabelYs.some((py) => Math.abs(py - ty) < LINE_H)) { ty += LINE_H; guard += 1; }
        // Never push off the bottom of the plot. Falling back to `ly` here would
        // reinstate the exact overprint this fix removes, so a chip that runs out
        // of room downward walks back UP instead, one line-height at a time.
        while (ty > padT + plotH && ty - LINE_H > padT) ty -= LINE_H;
        endpointLabelYs.push(ty);
        // A11y H (2026-09-24 optimize-16): the chip keeps its series hue but CSS
        // mixes it toward --text through --ln-c (10-charts.css), because a
        // mid-L series colour as 11px text fell to 3.26:1 on the light card.
        lines += `<text class="ln-last-label" x="${tx.toFixed(1)}" y="${ty.toFixed(1)}"${anchorAttr} dominant-baseline="middle" fill="${escapeHtml(color)}" style="--ln-c:${escapeHtml(color)}">${escapeHtml(labelText)}</text>`;
      }
    }
  }

  // ── U15: goal pace (behind the data) + event markers (above it) ──────────
  let paceHtml = '';
  if (target && dAxis) {
    const lead = usable[0];
    const obs = [];
    for (let i = 0; i < lead.points.length; i += 1) {
      const v = lead.points[i];
      const iso = isoAt(lead, i);
      if (v != null && Number.isFinite(Number(v)) && iso) obs.push({ iso, value: Number(v) });
    }
    const tgt = resolveTarget(target, obs[0] || null);
    if (tgt) {
      const last = obs[obs.length - 1] || null;
      const status = last ? paceStatus(tgt, last.value, last.iso, (v) => tipFmt(v)) : null;
      paceHtml = paceSvg({
        target: tgt,
        xOfExtended: dAxis.xOfExtended,
        Y: Yl,
        padL,
        padT,
        plotW,
        plotH,
        status,
        clipId: `pace-clip-${_uidCounter++}`,
      });
    }
  }
  let eventHtml = '';
  let eventOffscreen = 0;
  if (eventList.length) {
    const ev = eventMarkersSvg({ events: eventList, xOf: dAxis ? dAxis.xOf : null, baselineY: padT + plotH });
    eventHtml = ev.svg;
    eventOffscreen = ev.offscreen;
  }

  // E-06 FIX: required aria-label (never bare role="img" with no label).
  const derivedLabel = ariaLabel || `${escapeHtml(usable[0]?.name || usable[0]?.platform || 'Trend')} over time`;
  const chartKeyStr = ckOpt || (animate ? _deriveChartKeyFromOpts(opts) : '');
  const chartKeyAttr = chartKeyStr ? ` data-chart-key="${escapeHtml(String(chartKeyStr))}"` : '';
  const animAttr = animate ? ' data-chart-anim="draw"' : '';
  const defsBlock = defs ? `<defs>${defs}</defs>` : '';
  // Nested-interactive a11y fix (axe nested-interactive / aria-hidden-focus):
  // W-INT-6 `inspectable` roving-tabindex hit-targets are focusable
  // `role="button" tabindex="0"` descendants INSIDE this <svg>. role="img"
  // asserts the whole subtree is a single non-interactive image, which axe
  // (correctly) flags as a focusable descendant trapped inside a
  // presentational-role container. role="group" keeps the same accessible
  // name (aria-label) but marks the svg as a container of independently-
  // focusable children instead — static (non-interactive) charts are
  // unaffected and keep role="img".
  const svgRole = inspectable ? 'group' : 'img';

  // SANCTIONED FIX 1: stamp the real pad values as data-* attrs so chart-hover.js
  // and chart-tooltip.js read the SVG's actual geometry instead of guessing via
  // hardcoded fallback constants (which drift whenever a caller passes non-default
  // padL/padR/padT/padB, e.g. the C-08/C-09 contract shapes above).
  const padAttrs = ` data-pad-l="${padL}" data-pad-r="${padR}" data-pad-t="${padT}" data-pad-b="${padB}"`;

  // L02 / A210 (DESIGN-STANDARD §8 "Hover/FOCUS readouts on every interactive
  // series"): a chart that emits hit targets is keyboard-readable — chart-
  // tooltip.js's onKeydown steps ← / → through the capture instants from this
  // focus stop and prints the same one-series readout the pointer path prints.
  // Charts with no hits stay unfocusable (nothing to step through), so this is
  // additive and never adds an empty tab stop.
  const kbdAttrs = hits ? ' tabindex="0" aria-keyshortcuts="ArrowLeft ArrowRight Home End"' : '';
  // L02 / B154: chart-fit.js keeps this SVG's TEXT at its declared CSS size no
  // matter what the plot is scaled to, and thins the x-axis labels that no
  // longer fit once they stop shrinking with the box. Opt-in marker so it never
  // touches an SVG that is not one of ours.
  const fitAttr = ' data-chart-fit="1"';

  // U15: linked hover opt-in (only when at least one hover point carries a
  // real calendar day) and the count of events that fell outside the window.
  const linkAttr = linkDates ? ' data-link-dates="1"' : '';
  const offAttr = eventOffscreen ? ` data-evt-offscreen="${eventOffscreen}"` : '';

  return `<svg class="linechart" viewBox="0 0 ${width} ${height}" width="100%" preserveAspectRatio="xMidYMid meet" role="${svgRole}" aria-label="${escapeHtml(derivedLabel)}"${chartKeyAttr}${animAttr}${padAttrs}${kbdAttrs}${fitAttr}${linkAttr}${offAttr}>${defsBlock}${grid}${gapSvg}${impactSvg}${markerSvg}${paceHtml}${lines}${xlab}${hits}${eventHtml}</svg>`;
}

// Internal shorthand used by lineChart when emptyReason is set.
function _inlineEmptyState(reason) {
  return emptyState({ reason });
}

// ─── areaChart — sugar over lineChart with fill:true ─────────────────────────
/**
 * areaChart(opts) — convenience wrapper: calls lineChart with fill:true on all
 * series.  Exported for symmetry; most callers use lineChart with per-series fill.
 *
 * Unlike the pre-refactor charts-extra.js version, this calls lineChart directly
 * (no registration slot / lazy binding needed — chart-lines.js owns both).
 */
export function areaChart(opts) {
  const { series = [], ...rest } = opts;
  return lineChart({ ...rest, series: series.map((s) => ({ ...s, fill: true })) });
}
