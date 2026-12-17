// components/charts-svg.js — THE INLINE-SVG CHART PRIMITIVES. NO LIBRARIES.
//
// Unit U-13 (overnight renderer port, W0-B). Contract: `ELEVATED-APP.html:4137`
// (JS 6 · CHART PRIMITIVES — `linePath`, `multiLine`, `sparkArea`, `donut`),
// plus `sparkLine` at `ELEVATED-APP.html:5776` (the Music catalog rail) and
// `fmixDonutSVG` / `fmixLegend` / `fmixResidual` at `TODAY-REFINED.html:5632`.
// Register S6: "inline SVG chart primitives, no libraries. Keep this."
//
// THIS FILE DOES NOT REPLACE THE EXISTING CHART FAMILY. `chart-*.js`, `charts.js`
// and `charts-extra.js` (11 modules) and `styles/10-charts.css` belong to the
// surfaces the port is not rebuilding. This is a NEW, SMALL primitive set that
// sits beside them (port map §U-13, "Do not touch the existing chart family").
// Where a convention already exists over there it is REUSED, not re-invented —
// most importantly the `measured[]` forward-fill convention (`chart-lines.js:359`).
//
// THE FOUR LAWS THAT DECIDE EVERY LINE BELOW
//
//   H-4  NO INTERPOLATION ACROSS GAPS, EVER. A capture gap is a BREAK in the
//        line. There is no code path in this file that can bridge one: the pen
//        lifts and the next point starts a new subpath, so the emitted `d`
//        carries two `M` commands and no segment spans the gap.
//   H-2  NEVER RENDER A FAKE ZERO. NULL is not 0. A non-finite point is not
//        plotted at height zero — it lifts the pen, exactly like a gap. A
//        carried-forward point (`measured[i] === false`) is DRAWN DASHED, so a
//        forward-filled span can never read as a fresh measurement.
//   H-11 COMPACT IS ALWAYS BACKED BY AN EXACT VALUE, and EVERY CHART CARRIES AN
//        EXACT-RECORD PATH. Every chart function in this file emits a `<table>`
//        of the exact numbers it drew and points the drawing at it with
//        `aria-describedby`. There is no exported way to get a chart without
//        one — that is what makes the law mechanical rather than aspirational.
//   W9   CHARTS DRAW IN DEVICE-PIXEL SPACE. One SVG user unit is one CSS pixel
//        (explicit `width`/`height` matching the `viewBox`, no non-uniform
//        `preserveAspectRatio` stretch), and every emitted coordinate is snapped
//        to a multiple of 0.5 by `snapPx`. A 0.5 offset is an integer device
//        pixel at 2x and a crisp stroke centre at 1x, so neither raster shows a
//        half-lit seam.
//
//   A9   NEVER PUT GLASS OVER A CHART CANVAS. Charts live on Z5, opaque, always.
//        `.sx-canvas` carries no glass class and no `backdrop-filter`.
//
// L2 — THIS MODULE NEVER FABRICATES A POINT. It draws whatever series it is
// handed. Handed nothing, it returns the EMPTY STRING so the caller renders its
// own typed-absent state (U-09 owns that copy; this file owns no prose about
// missing data and must not grow any).
//
// Renderer law: vanilla ESM, pure string rendering, no DOM, no `await`, no
// `window.api`, no inline `on*` handlers. Every interpolated value is escaped.
import { escapeHtml } from '../lib.js';
import { exact, compact, figureHTML } from '../adapters/_shared/format.js';
import { daysBetween } from '../adapters/_shared/dataset-clock.js';
import { COVERAGE_LABEL } from '../lib/typed-null.js';
import { fmtPct } from '../lib/passport-format.js';

// ── constants ───────────────────────────────────────────────────────────────

/** The contract's plot padding for a full chart (`multiLine`, ELEVATED-APP:4155). */
export const SX_PAD = 6;

/** The contract's plot padding for a spark (`sparkArea` 3, `sparkLine` 1). */
export const SX_SPARK_PAD = 3;

/**
 * THE LEGEND OVERFLOW POLICY, and the number that decides it.
 *
 * `multiLine` accepts N series. The LEGEND caps at six rows, because — the
 * contract's own reason — "a seventh legend row does not fit the card's own
 * budget". The seventh series onward is still DRAWN and is still named, in the
 * residual line and in the exact record; it is the legend row that is dropped,
 * never the series. `donut` caps at the same six (`fmixCap`, TODAY-REFINED:5631:
 * "six legend rows beside a 168px donut is what 267px of body holds").
 */
export const SX_LEGEND_CAP = 6;

/** The row count at which the overflow policy engages. Stated so a caller can test for it. */
export const SX_LEGEND_OVERFLOW_AT = SX_LEGEND_CAP + 1;

/** The label gutter that makes bar/label overlap structurally impossible (B5). */
export const SX_BAR_GUTTER = 58;

// ── device-pixel space (W9) ─────────────────────────────────────────────────

/**
 * snapPx(v) → the nearest half-pixel, or `0` for a non-number.
 *
 * The whole of W9 in one function. A multiple of 0.5 CSS px is an integer
 * device pixel at devicePixelRatio 2 and the centre of a device pixel at 1, so
 * a 1px hairline lands fully lit on both rasters instead of being split across
 * two rows at half intensity.
 */
export function snapPx(v) {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 0;
  return Math.round(n * 2) / 2;
}

/** A 1px hairline wants its CENTRE on a half pixel, whatever the raster. */
function snapHair(v) {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : 0;
  return Math.floor(n) + 0.5;
}

// ── input hygiene ───────────────────────────────────────────────────────────

/**
 * num(v) → a finite number, or `null`.
 *
 * `null` is the answer for `null`, `undefined`, `''`, a boolean, a non-numeric
 * string and `NaN`. NOTHING here coerces an absence to zero — H-2 is a FLOOR,
 * and a formatter that returns 0 for "no capture" is the cheapest way to break it.
 */
function num(v) {
  if (v === null || v === undefined || typeof v === 'boolean') return null;
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}

/**
 * safeColor(c) → a colour string that can only ever paint.
 *
 * The contract passes caller-supplied colour strings straight into `stroke=` /
 * `fill=` behind `esc()`. Escaping stops the attribute from breaking out, but it
 * does not stop `url(https://…)` from becoming a network fetch out of a paint
 * property. This allowlist keeps the artifact's four real forms — a token, a
 * LOCAL paint-server reference, a literal colour function, a hex — and falls
 * back to the first chart hue for anything else. Not a redesign: the drawn
 * result for every value the artifact actually passes is unchanged.
 */
function safeColor(c) {
  const s = String(c == null ? '' : c).trim();
  if (!s) return 'var(--series-1)';
  if (/^var\(\s*--[A-Za-z0-9_-]+\s*(,[^()]*)?\)$/.test(s)) return s;
  if (/^url\(#[A-Za-z0-9_-]+\)$/.test(s)) return s;
  if (/^#[0-9A-Fa-f]{3,8}$/.test(s)) return s;
  if (/^(oklch|oklab|lch|lab|hsl|hsla|rgb|rgba|color-mix)\([^;<>"']*\)$/.test(s)) return s;
  if (/^[A-Za-z]+$/.test(s)) return s;
  return 'var(--series-1)';
}

/** A DOM id fragment that cannot escape an attribute or collide with markup. */
function sxid(uid) {
  const s = String(uid == null ? '' : uid).replace(/[^A-Za-z0-9_-]/g, '-');
  return s || 'sx';
}

let _autoUid = 0;
/**
 * The per-call id seed. A caller SHOULD pass its own stable `uid` (the contract's
 * `fmixDonutSVG(d, uid)` does exactly this); when it does not, ids stay unique
 * within a render so two charts on one screen cannot describe each other.
 */
function nextUid(uid) {
  if (uid != null && String(uid) !== '') return sxid(uid);
  _autoUid += 1;
  return 'sx' + _autoUid;
}

// ── the plot scale ──────────────────────────────────────────────────────────

/**
 * The contract's scale, hardened in exactly two places.
 *
 *   - min/max are taken over the FINITE values only, so one absent capture
 *     cannot drag the floor of the chart to zero.
 *   - a single-point series centres instead of dividing by `(n - 1) === 0`.
 *     The artifact's `i / (pts.length - 1)` is `0/0 → NaN` there, and a NaN
 *     coordinate prints into the `d` attribute as the literal text `NaN`.
 */
function scaleOf(values, w, h, pad, domain) {
  const fin = values.filter((v) => v !== null);
  // A SHARED DOMAIN IS WHAT MAKES "N SERIES ON ONE AXIS" TRUE. Without it every
  // series would be normalised to its own min/max and two lines drawn at the
  // same height would be claiming a comparison the numbers do not support.
  // `multiLine` computes the domain once over every series and hands it down.
  const dmin = domain && num(domain.min) !== null ? Number(domain.min) : null;
  const dmax = domain && num(domain.max) !== null ? Number(domain.max) : null;
  const max = dmax !== null ? dmax : fin.length ? Math.max.apply(null, fin) : 0;
  const min = dmin !== null ? dmin : fin.length ? Math.min.apply(null, fin) : 0;
  const span = max - min || 1;
  const innerW = Math.max(0, w - pad * 2);
  const innerH = Math.max(0, h - pad * 2);
  return {
    ok: fin.length > 0,
    min,
    max,
    span,
    X: (i, n) => snapPx(n > 1 ? pad + (i / (n - 1)) * innerW : pad + innerW / 2),
    Y: (v) => snapPx(h - pad - ((v - min) / span) * innerH),
  };
}

/**
 * Where the pen must lift. THE ONE PLACE H-4 IS DECIDED.
 *
 * Three independent break sources, unioned:
 *   `gapAt` / `gaps[]` — the contract's own explicit gap index. That index is
 *       not drawn at all (`ELEVATED-APP:4147` does `continue`), so the gap stays
 *       visible as a hole rather than being closed up.
 *   a non-finite value — an absent capture breaks the line for the same reason a
 *       declared gap does (H-2). It is never plotted at the floor.
 *   `dates[]` + `maxGapDays` — THE EXPLICIT GAP LIMIT. Two captures further apart
 *       than the limit are not a line, they are two lines. This is the form the
 *       port map names, and it is why a sparse series cannot quietly render as a
 *       clean trend: distance in TIME breaks the stroke even when the sample
 *       indices are adjacent.
 */
function breaksOf(values, o) {
  const skip = new Set();
  const lift = new Set();
  if (o.gapAt !== null && o.gapAt !== undefined) skip.add(Number(o.gapAt));
  if (Array.isArray(o.gaps)) o.gaps.forEach((g) => skip.add(Number(g)));
  for (let i = 0; i < values.length; i += 1) if (values[i] === null) skip.add(i);
  const dates = Array.isArray(o.dates) ? o.dates : null;
  const limit = num(o.maxGapDays);
  if (dates && limit !== null && limit > 0) {
    for (let i = 1; i < values.length; i += 1) {
      const d = daysBetween(dates[i - 1], dates[i]);
      if (d !== null && Math.abs(d) > limit) lift.add(i);
    }
  }
  return { skip, lift };
}

/** measured[i] === false means "carried forward, not measured that day". */
function measuredOf(o, n) {
  return Array.isArray(o.measured) && o.measured.length === n ? o.measured : null;
}

// ── 1 · linePath ────────────────────────────────────────────────────────────

/**
 * linePath(pts, w, h, pad, opts) → the `d` attribute. THE GAP IS A BREAK.
 *
 * Contract-compatible: the fifth argument may still be the artifact's bare
 * `gapAt` index (`linePath(pts, w, h, pad, 7)`), and for that call the emitted
 * string is the artifact's own — same pen model, same `M`/`L` sequence, same one
 * decimal place.
 *
 * `opts`:
 *   `gapAt` / `gaps[]`  declared capture gaps; the index is skipped entirely.
 *   `dates[]` + `maxGapDays`  THE GAP LIMIT: a spacing over the limit breaks.
 *   `measured[]`  index-aligned booleans; `false` = carried forward.
 *   `select`  `'all'` (default) · `'measured'` · `'carried'`.
 *
 * `select` is how a chart draws the forward-fill split (H-2): the measured
 * segments go in a solid path, the carried ones in a dashed path, and the union
 * of the two is exactly the `'all'` line — no segment is drawn twice and none is
 * dropped. Under `'measured'` / `'carried'` only WANTED SEGMENTS are emitted, so
 * an unselected point leaves no stray zero-length subpath behind to render as a
 * dot under `stroke-linecap="round"`.
 */
export function linePath(pts, w, h, pad, opts) {
  const o =
    opts === null || opts === undefined
      ? {}
      : typeof opts === 'number' || typeof opts === 'string'
        ? { gapAt: opts }
        : opts;
  const values = (Array.isArray(pts) ? pts : []).map(num);
  const n = values.length;
  if (!n) return '';
  const s = scaleOf(values, w, h, num(pad) === null ? SX_PAD : Number(pad), o.domain);
  if (!s.ok) return '';
  const { skip, lift } = breaksOf(values, o);
  const measured = measuredOf(o, n);
  const select = o.select === 'measured' || o.select === 'carried' ? o.select : 'all';
  const carried = (i) => (measured ? measured[i] === false : false);
  const wanted = (a, b) => {
    if (select === 'all') return true;
    const c = carried(a) || carried(b);
    return select === 'carried' ? c : !c;
  };

  // The artifact's pen model, kept verbatim for `select: 'all'`.
  if (select === 'all') {
    let d = '';
    let pen = false;
    for (let i = 0; i < n; i += 1) {
      if (skip.has(i)) {
        pen = false;
        continue;
      }
      if (lift.has(i)) pen = false;
      d += (pen ? 'L' : 'M') + s.X(i, n).toFixed(1) + ' ' + s.Y(values[i]).toFixed(1) + ' ';
      pen = true;
    }
    return d.trim();
  }

  // Segment model, for the measured/carried split.
  let d = '';
  let open = false;
  let prev = -1;
  for (let i = 0; i < n; i += 1) {
    if (skip.has(i)) {
      prev = -1;
      open = false;
      continue;
    }
    if (lift.has(i)) {
      prev = -1;
      open = false;
    }
    if (prev >= 0 && wanted(prev, i)) {
      if (!open) {
        d += 'M' + s.X(prev, n).toFixed(1) + ' ' + s.Y(values[prev]).toFixed(1) + ' ';
        open = true;
      }
      d += 'L' + s.X(i, n).toFixed(1) + ' ' + s.Y(values[i]).toFixed(1) + ' ';
    } else {
      open = false;
    }
    prev = i;
  }
  return d.trim();
}

// ── the exact-record path (H-11) ────────────────────────────────────────────

/**
 * exactRecord(spec) → the table every chart in this file is described by.
 *
 * H-11's second clause — "every chart has an exact-record path" — is mechanical
 * here: the chart functions call this, put its id in their `aria-describedby`,
 * and there is no exported way to obtain the drawing without it.
 *
 * EVERY CELL PRINTS THROUGH `exact()`, the headline register. An abbreviation is
 * for an axis and a legend; the record is the place the real number lives.
 * A cell with no finite value prints the shared coverage vocabulary's
 * "Not captured" — NOT a zero, NOT a dash of unclear meaning.
 *
 * `spec.visible` drops `sr-only`, so a surface that wants the table on the face
 * (the "table route") gets the same markup without a second implementation.
 */
export function exactRecord({
  id,
  caption = '',
  rowHead = '',
  columns = [],
  rows = [],
  visible = false,
} = {}) {
  const cls = 'sx-rec' + (visible ? '' : ' sr-only');
  const head =
    '<tr><th scope="col">' +
    escapeHtml(rowHead) +
    '</th>' +
    columns.map((c) => '<th scope="col">' + escapeHtml(String(c == null ? '' : c)) + '</th>').join('') +
    '</tr>';
  const body = rows
    .map((r) => {
      const cells = (Array.isArray(r.values) ? r.values : []).map((v) => {
        const e = exact(v);
        return '<td>' + (e === null ? escapeHtml(COVERAGE_LABEL['not-captured']) : escapeHtml(e)) + '</td>';
      });
      return (
        '<tr><th scope="row">' +
        escapeHtml(String(r.label == null ? '' : r.label)) +
        '</th>' +
        cells.join('') +
        '</tr>'
      );
    })
    .join('');
  return (
    '<table class="' +
    cls +
    '" id="' +
    escapeHtml(id) +
    '"><caption>' +
    escapeHtml(caption) +
    '</caption><thead>' +
    head +
    '</thead><tbody>' +
    body +
    '</tbody></table>'
  );
}

/** Row labels for a series: the supplied dates, else the 1-based sample index. */
function pointLabels(o, n) {
  const dates = Array.isArray(o.dates) ? o.dates : null;
  const out = [];
  for (let i = 0; i < n; i += 1) {
    const d = dates && dates[i] != null ? String(dates[i]) : '';
    out.push(d || String(i + 1));
  }
  return out;
}

// ── 2 · multiLine ───────────────────────────────────────────────────────────

/**
 * multiLine(series, w, h, opts) → N series on ONE axis, gaps drawn as breaks.
 *
 * `series`: `[{ k, c, pts, gapAt?, gaps?, measured?, dates? }]` — the contract's
 * own shape (`k` name, `c` colour, `pts` values), extended only with the two
 * honesty inputs the laws require.
 *
 * What the drawing says out loud:
 *   - the shaded band is a CAPTURE GAP, and the line is BROKEN there rather than
 *     drawn through it, because no capture exists to draw;
 *   - a dashed span is CARRIED FORWARD, not measured that day;
 *   - the legend stops at six rows and the residual line says how many series it
 *     did not list and names them in the record.
 *
 * Returns `''` when there is nothing real to draw. The caller renders its own
 * typed-absent state; this module has no opinion about the words.
 *
 * RECORDED DEVIATION (L1) — D-U13-2. The artifact's default `aria-label` is the
 * literal sentence "Follower capture series, three accounts, capture gap shown as
 * a break". "Three accounts" is true of the mockup's sample data and of nothing
 * else, so the default is COMPOSED from the real counts. The caller's own
 * `label` still wins, verbatim.
 */
export function multiLine(series, w, h, opts) {
  const o =
    opts === null || opts === undefined
      ? {}
      : typeof opts === 'string'
        ? { label: opts }
        : opts;
  const list = (Array.isArray(series) ? series : [])
    .map((s) => {
      const values = (Array.isArray(s && s.pts) ? s.pts : []).map(num);
      return { raw: s || {}, values, name: String((s && s.k) != null ? s.k : ''), color: safeColor(s && s.c) };
    })
    .filter((s) => s.values.some((v) => v !== null));
  if (!list.length) return '';

  const pad = num(o.pad) === null ? SX_PAD : Number(o.pad);
  const width = num(w) === null ? 300 : Number(w);
  const height = num(h) === null ? 150 : Number(h);
  const all = list.reduce((a, s) => a.concat(s.values), []);
  // ONE AXIS. The domain is computed once over every series and handed to every
  // series' path, so a point at a given height means the same number on every
  // line on this chart.
  const s0 = scaleOf(all, width, height, pad);
  const domain = { min: s0.min, max: s0.max };
  const maxLen = list.reduce((a, s) => Math.max(a, s.values.length), 0);

  const grid = [0, 0.5, 1]
    .map((t) => {
      const y = snapHair(pad + t * (height - pad * 2));
      return (
        '<line x1="' + snapHair(pad) + '" x2="' + snapHair(width - pad) + '" y1="' + y + '" y2="' + y +
        '" stroke="var(--grid)" stroke-width="1" shape-rendering="crispEdges"/>'
      );
    })
    .join('');

  // The capture-gap bands. One per declared gap index, on the series' own X
  // spacing, so a gap in a short series does not print at a long series' pitch.
  const bands = list
    .map((s) => {
      const marks = [];
      if (s.raw.gapAt !== null && s.raw.gapAt !== undefined) marks.push(Number(s.raw.gapAt));
      if (Array.isArray(s.raw.gaps)) s.raw.gaps.forEach((g) => marks.push(Number(g)));
      const n = s.values.length;
      const sc = scaleOf(s.values, width, height, pad, domain);
      return marks
        .filter((i) => Number.isFinite(i) && i >= 0 && i < n)
        .map(
          (i) =>
            '<rect class="sx-gap" x="' + snapPx(sc.X(i, n) - 5) + '" y="' + snapHair(pad) +
            '" width="10" height="' + snapPx(height - pad * 2) + '" shape-rendering="crispEdges"/>',
        )
        .join('');
    })
    .join('');

  const lines = list
    .map((s, si) => {
      const n = s.values.length;
      const base = {
        gapAt: s.raw.gapAt,
        gaps: s.raw.gaps,
        dates: s.raw.dates || o.dates,
        maxGapDays: s.raw.maxGapDays === undefined ? o.maxGapDays : s.raw.maxGapDays,
        measured: s.raw.measured,
        domain,
      };
      const hasCarried = measuredOf(base, n) !== null && base.measured.some((m) => m === false);
      const wStroke = si === 0 ? 2 : 1.5;
      const stroke = (d, carriedSeg) =>
        d
          ? '<path class="sx-line' + (carriedSeg ? ' sx-line--carried' : '') + '" d="' + escapeHtml(d) +
            '" fill="none" stroke="' + escapeHtml(s.color) + '" stroke-width="' + wStroke +
            '" stroke-linejoin="round" stroke-linecap="round"' +
            (carriedSeg ? ' stroke-dasharray="4 3"' : '') + '/>'
          : '';
      if (!hasCarried) {
        return stroke(linePath(s.values, width, height, pad, base), false);
      }
      return (
        stroke(linePath(s.values, width, height, pad, { ...base, select: 'measured' }), false) +
        stroke(linePath(s.values, width, height, pad, { ...base, select: 'carried' }), true)
      );
    })
    .join('');

  const uid = nextUid(o.uid);
  const recId = 'sxrec-' + uid;
  const label =
    o.label != null && String(o.label) !== ''
      ? String(o.label)
      : list.length +
        (list.length === 1 ? ' captured series' : ' captured series') +
        ', up to ' + maxLen + (maxLen === 1 ? ' sample' : ' samples') +
        ', one axis. Capture gaps are drawn as breaks in the line.';

  const labels = pointLabels(o, maxLen);
  const recRows = [];
  for (let i = 0; i < maxLen; i += 1) {
    recRows.push({ label: labels[i], values: list.map((s) => (i < s.values.length ? s.values[i] : null)) });
  }
  const record = exactRecord({
    id: recId,
    caption: o.caption != null ? String(o.caption) : label,
    rowHead: o.rowHead != null ? String(o.rowHead) : 'Capture',
    columns: list.map((s) => s.name),
    rows: recRows,
    visible: !!o.recordVisible,
  });

  const shown = list.slice(0, SX_LEGEND_CAP);
  const rest = list.slice(SX_LEGEND_CAP);
  const legend =
    '<ul class="sx-leg">' +
    shown
      .map(
        (s) =>
          '<li class="sx-leg-row"><span class="sx-sw" style="background:' + escapeHtml(s.color) +
          '"></span><span class="sx-leg-n">' + escapeHtml(s.name) + '</span></li>',
      )
      .join('') +
    (o.gapLegend === false
      ? ''
      : '<li class="sx-leg-row sx-leg-row--gap"><span class="sx-sw sx-sw--gap"></span>' +
        '<span class="sx-leg-n">capture gap</span></li>') +
    '</ul>';
  const residual = rest.length
    ? '<p class="sx-resid">' +
      escapeHtml(
        rest.length +
          (rest.length === 1 ? ' further series is drawn but not listed here: ' : ' further series are drawn but not listed here: ') +
          rest.map((s) => s.name).join(', ') +
          '. Every one of them is in the record below with its exact values.',
      ) +
      '</p>'
    : '';

  return (
    '<figure class="sx sx--multi">' +
    '<div class="sx-canvas"><svg width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height +
    '" role="img" aria-label="' + escapeHtml(label) + '" aria-describedby="' + escapeHtml(recId) + '">' +
    grid + bands + lines +
    '</svg></div>' +
    legend +
    residual +
    record +
    '</figure>'
  );
}

// ── 3 · sparkArea ───────────────────────────────────────────────────────────

/**
 * sparkArea(pts, w, h, opts) → the filled micro-series.
 *
 * The SVG itself stays `aria-hidden` exactly as the artifact draws it — a spark
 * beside a printed figure is decoration for a pointer and noise for a screen
 * reader. The EXACT RECORD is what carries it into the accessibility tree, so
 * H-11 is satisfied by the record rather than by narrating a squiggle.
 *
 * K11 (optimize-16 w0b u10 fix round, 2026-09-25): A FILLED AREA STARTS AT
 * ZERO. The y-domain of an area always includes 0 (a caller `domain` is
 * widened to include it; no option turns this off), and the wash closes to
 * the zero line. It used to close to the series MINIMUM, which paints a
 * 344,620 → 347,337 follower series as a mountain rising from nothing: the
 * area's height is read as the amount, so the floor must be a real zero. A
 * spark that must show shape on its own scale (K16) is a line: use
 * sparkLine() or chart-kernel.js renderSpark(), never a fill. Gaps break the
 * line and the fill together.
 */
export function sparkArea(pts, w, h, opts) {
  return _spark(pts, w, h, opts, true);
}

// ── 4 · sparkLine ───────────────────────────────────────────────────────────

/**
 * sparkLine(pts, w, h, c, opts) → the Music catalog rail's 16-week form.
 *
 * Contract signature kept (`ELEVATED-APP:5776` passes the colour positionally),
 * including its refusal: FEWER THAN TWO POINTS DRAWS NOTHING. One capture is not
 * a trend, and a single-point spark is a line with no information that reads as
 * one with plenty.
 */
export function sparkLine(pts, w, h, c, opts) {
  const o = opts === null || opts === undefined ? {} : opts;
  return _spark(pts, w, h, { ...o, color: o.color != null ? o.color : c }, false);
}

function _spark(pts, w, h, opts, area) {
  const o = opts === null || opts === undefined ? {} : opts;
  const values = (Array.isArray(pts) ? pts : []).map(num);
  const fin = values.filter((v) => v !== null);
  if (fin.length < 2) return '';
  const width = num(w) === null ? 160 : Number(w);
  const height = num(h) === null ? 16 : Number(h);
  const pad = num(o.pad) === null ? (area ? SX_SPARK_PAD : 1) : Number(o.pad);
  const color = safeColor(o.color);
  const n = values.length;

  // K11: an area's domain always contains zero, and the wash closes to it.
  let domain = o.domain;
  if (area) {
    const fin2 = values.filter((v) => v !== null);
    const dmin = domain && num(domain.min) !== null ? Number(domain.min) : Math.min.apply(null, fin2);
    const dmax = domain && num(domain.max) !== null ? Number(domain.max) : Math.max.apply(null, fin2);
    domain = { min: Math.min(0, dmin), max: Math.max(0, dmax) };
  }
  const base = {
    domain,
    gapAt: o.gapAt,
    gaps: o.gaps,
    dates: o.dates,
    maxGapDays: o.maxGapDays,
    measured: o.measured,
  };
  const measured = measuredOf(base, n);
  const hasCarried = measured !== null && measured.some((m) => m === false);
  const solid = hasCarried
    ? linePath(values, width, height, pad, { ...base, select: 'measured' })
    : linePath(values, width, height, pad, base);
  const dashed = hasCarried ? linePath(values, width, height, pad, { ...base, select: 'carried' }) : '';

  // The fill closes each DRAWN subpath to the floor on its own, so a gap is a
  // hole in the fill too rather than a wedge spanning it.
  let fill = '';
  if (area) {
    const floor = scaleOf(values, width, height, pad, domain).Y(0);   // the zero line (K11)
    fill = solid
      .split('M')
      .filter((seg) => seg.trim() !== '')
      .map((seg) => {
        const body = 'M' + seg.trim();
        const coords = body.match(/-?\d+(?:\.\d+)?\s-?\d+(?:\.\d+)?/g) || [];
        if (coords.length < 2) return '';
        const first = coords[0].split(/\s+/)[0];
        const last = coords[coords.length - 1].split(/\s+/)[0];
        return (
          '<path class="sx-area" d="' + escapeHtml(body + ' L' + last + ' ' + floor + ' L' + first + ' ' + floor + ' Z') +
          '" fill="' + escapeHtml(color) + '"/>'
        );
      })
      .join('');
  }

  const strokeW = area ? 2 : 1.5;
  const paths =
    (solid
      ? '<path class="sx-line" d="' + escapeHtml(solid) + '" fill="none" stroke="' + escapeHtml(color) +
        '" stroke-width="' + strokeW + '" stroke-linejoin="round" stroke-linecap="round"/>'
      : '') +
    (dashed
      ? '<path class="sx-line sx-line--carried" d="' + escapeHtml(dashed) + '" fill="none" stroke="' +
        escapeHtml(color) + '" stroke-width="' + strokeW +
        '" stroke-linejoin="round" stroke-linecap="round" stroke-dasharray="4 3"/>'
      : '');

  const uid = nextUid(o.uid);
  const recId = 'sxrec-' + uid;
  const labels = pointLabels(o, n);
  const name = o.name != null ? String(o.name) : 'Series';
  const record = exactRecord({
    id: recId,
    caption:
      o.caption != null
        ? String(o.caption)
        : name + ', ' + n + (n === 1 ? ' sample' : ' samples') + ', exact captured values.',
    rowHead: o.rowHead != null ? String(o.rowHead) : 'Capture',
    columns: [name],
    rows: values.map((v, i) => ({ label: labels[i], values: [v] })),
    visible: !!o.recordVisible,
  });

  return (
    '<span class="sx sx--spark' + (area ? ' sx--area' : '') + '">' +
    '<span class="sx-canvas"><svg width="' + width + '" height="' + height + '" viewBox="0 0 ' + width + ' ' + height +
    '" aria-hidden="true" focusable="false">' + fill + paths + '</svg></span>' +
    record +
    '</span>'
  );
}

// ── 5 · donut ───────────────────────────────────────────────────────────────

/** The contract's percent register: never print `0.0%` for a share that exists. */
function pctText(f) {
  const p = (num(f) === null ? 0 : Number(f)) * 100;
  if (p > 0 && p < 0.1) return '<0.1%';
  // 2026-09-25 optimize-16 w0bi: kernel fmtPct (one decimal, U+2212 minus).
  return fmtPct(p);
}

/** An annular sector, drawn by hand. No library is loaded for this and none is added. */
function arcPath(cx, cy, R, r, a0, a1) {
  const pt = (rad, ang) => [(cx + rad * Math.cos(ang)).toFixed(2), (cy + rad * Math.sin(ang)).toFixed(2)];
  const laf = a1 - a0 > Math.PI ? 1 : 0;
  const o0 = pt(R, a0);
  const o1 = pt(R, a1);
  const i1 = pt(r, a1);
  const i0 = pt(r, a0);
  return (
    'M' + o0[0] + ' ' + o0[1] +
    ' A' + R + ' ' + R + ' 0 ' + laf + ' 1 ' + o1[0] + ' ' + o1[1] +
    ' L' + i1[0] + ' ' + i1[1] +
    ' A' + r + ' ' + r + ' 0 ' + laf + ' 0 ' + i0[0] + ' ' + i0[1] + ' Z'
  );
}

/**
 * donut(rows, size, opts) → the share ring, its capped legend, and its residual.
 *
 * Ported from `fmixDonutSVG` / `fmixLegend` / `fmixResidual`
 * (`TODAY-REFINED.html:5632-5712`), which is the form the port map names.
 *
 * `rows`: `[{ k, v, c, alt?, id?, at? }]` — name, value, colour, an optional
 * `alt` flag that hatches the slice (same platform, second persona), an id for
 * the pattern, and an optional capture date.
 *
 * THREE THINGS THIS FUNCTION REFUSES TO DO:
 *   - draw with no denominator. A total of zero has no shares, so it returns
 *     `''` and the caller states that condition itself.
 *   - draw a slice for a non-finite value. An absent capture is not a 0% wedge.
 *   - imply that six rows is all there is. Past the cap the residual line says
 *     HOW MANY are not listed, WHAT THEY HOLD BETWEEN THEM, and WHAT SHARE that
 *     is — and every one of them is still in the exact record.
 *
 * A lone slice draws as a full RING (an arc from an angle to itself draws
 * nothing), the artifact's own special case, kept.
 */
export function donut(rows, size, opts) {
  const o = opts === null || opts === undefined ? {} : opts;
  const list = (Array.isArray(rows) ? rows : [])
    .map((r, i) => ({
      name: String((r && r.k) != null ? r.k : ''),
      v: num(r && r.v),
      color: safeColor(r && r.c),
      alt: !!(r && r.alt),
      id: sxid((r && r.id) != null ? r.id : 'r' + i),
      at: r && r.at != null ? String(r.at) : '',
    }))
    .filter((r) => r.v !== null && r.v > 0);
  if (!list.length) return '';
  const total = list.reduce((a, r) => a + r.v, 0);
  if (!total) return '';

  const W = num(size) === null ? 190 : Number(size);
  const C = W / 2;
  const R = C - 2;
  const r0 = R * 0.705;
  const uid = nextUid(o.uid);
  const recId = 'sxrec-' + uid;

  const defs = list
    .filter((s) => s.alt)
    .map(
      (s) =>
        '<pattern id="sxh-' + uid + '-' + s.id + '" width="6" height="6" patternUnits="userSpaceOnUse" ' +
        'patternTransform="rotate(45)"><rect width="7" height="7" fill="' + escapeHtml(s.color) + '"/>' +
        '<rect class="sx-hatch" width="1.3" height="7"/></pattern>',
    )
    .join('');

  const single = list.length === 1;
  let ang = -Math.PI / 2;
  const slices = list
    .map((s) => {
      const frac = s.v / total;
      const sweep = frac * Math.PI * 2;
      const gap = Math.min(0.018, sweep * 0.14);
      const a0 = ang + gap / 2;
      const a1 = ang + sweep - gap / 2;
      ang += sweep;
      const fill = s.alt ? 'url(#sxh-' + uid + '-' + s.id + ')' : s.color;
      const d = single
        ? 'M' + C + ' ' + (C - R) + ' A' + R + ' ' + R + ' 0 1 1 ' + (C - 0.01).toFixed(2) + ' ' + (C - R) +
          ' Z M' + C + ' ' + (C - r0) + ' A' + r0 + ' ' + r0 + ' 0 1 0 ' + (C - 0.01).toFixed(2) + ' ' + (C - r0) + ' Z'
        : arcPath(C, C, R, r0, a0, a1);
      const aria =
        s.name + ', ' + (exact(s.v) || '') + (s.at ? ', captured ' + s.at : '') + ', ' +
        pctText(frac).replace('<', 'under ') + ' of this mix';
      return (
        '<path class="sx-slice" d="' + escapeHtml(d) + '" fill="' + escapeHtml(fill) + '"' +
        (single ? ' fill-rule="evenodd"' : '') + ' aria-label="' + escapeHtml(aria) + '"></path>'
      );
    })
    .join('');

  const cap = num(o.legendCap) === null ? SX_LEGEND_CAP : Math.max(0, Number(o.legendCap));
  const shown = list.slice(0, cap);
  const rest = list.slice(cap);
  const legend = cap
    ? '<ul class="sx-leg sx-leg--donut">' +
      shown
        .map(
          (s) =>
            '<li class="sx-leg-row"><span class="sx-sw' + (s.alt ? ' sx-sw--alt' : '') + '" style="background:' +
            escapeHtml(s.color) + '"></span><span class="sx-leg-n">' + escapeHtml(s.name) + '</span>' +
            '<span class="sx-leg-v">' + figureHTML(s.v) + '</span>' +
            '<span class="sx-leg-d">' + escapeHtml(pctText(s.v / total) + ' of this mix') + '</span></li>',
        )
        .join('') +
      '</ul>'
    : '';
  const residual = rest.length
    ? '<p class="sx-resid">' +
      escapeHtml(
        rest.length + (rest.length === 1 ? ' smaller row is' : ' smaller rows are') +
          ' not drawn in this list. They hold ' + (exact(rest.reduce((a, x) => a + x.v, 0)) || '') +
          ' between them, ' + pctText(rest.reduce((a, x) => a + x.v, 0) / total) +
          ' of this mix; every one of them is in the record below.',
      ) +
      '</p>'
    : cap === 0
      ? '<p class="sx-resid">' +
        escapeHtml(
          'This size draws the ring only. All ' + list.length + ' rows are in the record below with their exact values.',
        ) +
        '</p>'
      : '';

  const label =
    o.label != null && String(o.label) !== ''
      ? String(o.label)
      : 'Share of ' + (exact(total) || '') + ' across ' + list.length + (list.length === 1 ? ' row' : ' rows') + '.';
  const record = exactRecord({
    id: recId,
    caption: o.caption != null ? String(o.caption) : label,
    rowHead: o.rowHead != null ? String(o.rowHead) : 'Row',
    columns: [o.valueHead != null ? String(o.valueHead) : 'Exact value'],
    rows: list.map((s) => ({ label: s.name + (s.at ? ' · captured ' + s.at : ''), values: [s.v] })),
    visible: !!o.recordVisible,
  });

  return (
    '<figure class="sx sx--donut">' +
    '<div class="sx-canvas"><svg width="' + W + '" height="' + W + '" viewBox="0 0 ' + W + ' ' + W +
    '" role="img" aria-label="' + escapeHtml(label) + '" aria-describedby="' + escapeHtml(recId) + '">' +
    (defs ? '<defs>' + defs + '</defs>' : '') + slices +
    '</svg></div>' +
    legend +
    residual +
    record +
    '</figure>'
  );
}

// ── the two shared bar rules ────────────────────────────────────────────────

/**
 * barTrack(rows, opts) → the bar family, and the two rules it exists to enforce.
 *
 * RULE 1 — BARS MEASURE AGAINST A ZERO BASELINE, AND THEREFORE ACCEPT EXACTLY
 * ONE SERIES. A bar's length is read from zero; two series sharing one track
 * would be two lengths read from one origin, which is not a comparison, it is a
 * coincidence of geometry. A row that hands this function an array of values
 * gets ONE bar — its first value — and nothing invented for the rest. There is
 * no multi-series bar form in this module by design, not by omission.
 *
 * RULE 2 — LABELS NEVER SHARE PIXELS WITH BARS (B5). The artifact's own words:
 * "A label may not be positioned over a drawing, so the track is now a
 * two-column GRID: a fixed 58px left gutter that holds the label, and the bar's
 * own column beside it. Overlap is not avoided here, it is made structurally
 * impossible." That fix lives in the MARKUP, in the grid the CSS declares — not
 * in a measurement, not in a truncation, and not in a hope about label length.
 *
 * A row whose value is absent or negative draws NO BAR. The zero baseline cannot
 * encode either one, and drawing a zero-width bar would print a captured zero
 * that was never captured (H-2). The row keeps its gutter label and its exact
 * value, so the absence is visible rather than silently skipped.
 */
export function barTrack(rows, opts) {
  const o = opts === null || opts === undefined ? {} : opts;
  const list = (Array.isArray(rows) ? rows : []).map((r, i) => {
    const raw = r || {};
    const v = Array.isArray(raw.v) ? num(raw.v[0]) : num(raw.v);
    return {
      label: String(raw.label != null ? raw.label : ''),
      note: raw.note != null ? String(raw.note) : '',
      v,
      color: safeColor(raw.c),
      i,
    };
  });
  if (!list.length) return '';
  const drawable = list.filter((r) => r.v !== null && r.v >= 0);
  if (!drawable.length) return '';
  const max = Math.max.apply(null, drawable.map((r) => r.v)) || 1;

  const uid = nextUid(o.uid);
  const recId = 'sxrec-' + uid;
  const gutter = num(o.gutter) === null ? SX_BAR_GUTTER : Math.max(0, Number(o.gutter));
  const track = list
    .map((r) => {
      const bar =
        r.v !== null && r.v >= 0
          ? '<span class="sx-bar" style="width:' + ((r.v / max) * 100).toFixed(1) + '%;background:' +
            escapeHtml(r.color) + '"></span>'
          : '';
      return (
        '<div class="sx-trk-row">' +
        '<span class="sx-trk-l">' + escapeHtml(r.label) + '</span>' +
        '<span class="sx-trk-b">' + bar + '</span>' +
        (r.note ? '<span class="sx-trk-note">' + escapeHtml(r.note) + '</span>' : '') +
        '</div>'
      );
    })
    .join('');

  const record = exactRecord({
    id: recId,
    caption: o.caption != null ? String(o.caption) : 'Exact values behind this track, measured from zero.',
    rowHead: o.rowHead != null ? String(o.rowHead) : 'Row',
    columns: [o.valueHead != null ? String(o.valueHead) : 'Exact value'],
    rows: list.map((r) => ({ label: r.label, values: [r.v] })),
    visible: !!o.recordVisible,
  });

  return (
    '<figure class="sx sx--bars">' +
    '<div class="sx-trk" style="--sx-gutter:' + gutter + 'px">' + track + '</div>' +
    record +
    '</figure>'
  );
}

/**
 * axisLabel(v) → the AXIS/LEGEND register, and only that register.
 *
 * Re-exported through this module so a chart author reaches for the right one
 * without importing two formatters and picking wrong. `compact()` is for an axis
 * tick and a legend cell; the headline figure and the exact record print through
 * `exact()`. Returns `''` for a non-number so an axis never grows a fake `0`.
 */
export function axisLabel(v) {
  const c = compact(v);
  return c === null ? '' : c;
}
