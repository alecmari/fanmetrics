// components/chart-bars.js — bar/donut/funnel chart primitives.
//
// All primitives are pure string functions (no DOM, no fetch, no side effects
// beyond the module-level _uid-style counters).
//
// Renderer law: vanilla JS/ESM, HTML-string rendering, escapeHtml() every
// interpolated string.  Numbers in SVG geometry via Number(...).toFixed(n).
import { escapeHtml } from '../lib.js';
import { fmtCount, fmtPct } from '../lib/passport-format.js';
import { emptyState, niceAxis, hitAttrs, capTicks, GRIDLINE_CAP, sofarPattern, SOFAR_WORD, SOFAR_FILL_OPACITY } from './chart-core.js';
import { placeLabel } from './label-place.js';
import { exact } from '../adapters/_shared/format.js';

// ─── barChart — vertical bars ────────────────────────────────────────────────
/**
 * barChart({ data, width, height, padL, padR, padT, padB, yMax, yTicks, yFmt,
 *   grouped, valueLabels, colorAt, ariaLabel, chartKey, animate,
 *   aggregate, average, previous, annotate, partial, maxGridlines }) → string
 *
 * data = [{ label, value, color? }] or (grouped) [{ label, values:[{value,color,name}] }]
 *
 * r18 charts — the Apple "Data" kernel patterns (single-series bars only; a
 * grouped chart ignores the five options below). Every option is OFF unless
 * the caller opts in, so an existing call renders exactly as before:
 *
 *   aggregate   'sum' declares each bar a per-period SUM (posts per day, reach
 *               per day). It turns `average` on by default — an average of
 *               sums is a meaningful "typical period"; an average of rates or
 *               levels is not, so nothing else turns it on.
 *   average     true | false (default: aggregate === 'sum'). A dashed rule at
 *               the mean of the drawn, COMPLETE periods, labelled
 *               "avg <compact value>". A partial last period never counts.
 *   previous    [number|null] aligned with `data` (or [{ value }]): the
 *               previous period, drawn as a grey ghost at 50% just behind each
 *               current bar, with a "Previous period" legend entry. A null
 *               entry draws no ghost (absent is never 0).
 *   annotate    true → pin the largest complete bar; an integer → pin that
 *               index. The value is printed above the bar without a hover.
 *   partial     true → the LAST bucket is still filling: drawn lighter and
 *               hatched, tagged "so far", and left out of the average and of
 *               the automatic annotation.
 *
 * Two behaviours are defaults (Apple "restrained axes" / "gaps stay gaps"):
 *   · at most `maxGridlines` (4) gridlines above the floor — a denser tick
 *     list keeps the floor and every k-th tick (capTicks, chart-core.js);
 *   · a null / undefined / non-finite value is a GAP: no bar, no hover target,
 *     a hollow baseline tick — never a fake zero-height bar.
 *
 * Accessibility: when any of the above has something to say, the SVG carries a
 * <desc> with the exact numbers (average, the pinned point, the partial period,
 * the previous period, the gaps). The caller's aria-label is unchanged.
 */
// The partial-period hatch id is derived from the chart's own content, never a
// module counter, so the same data renders byte-identical markup every time
// (string-equality caches and snapshots stay stable). Two identical charts on
// one page share an id, which is harmless: the pattern body is identical.
function _barHash(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(36);
}
// Words inside a chart label are set in the UI face (Hanken), numerals stay in
// the .chart-ax mono face: one <tspan class="bar-word"> per word run.
function _barWord(text) {
  return `<tspan class="bar-word">${escapeHtml(text)}</tspan>`;
}
function _barNum(v) {
  if (v === null || v === undefined || v === '' || typeof v === 'boolean') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
export function barChart({
  data = [],
  width = 480,
  height = 220,
  padL = 40,
  padR = 12,
  padT = 16,
  padB = 28,
  yMax: yMaxOpt = null,
  yTicks: yTicksOpt = null,
  yFmt = (v) => fmtCount(v),
  grouped = false,
  valueLabels = false,
  colorAt = (i) => `var(--chart-${(i % 6) + 1})`,
  ariaLabel = null,
  chartKey: ckOpt = null,
  animate = false,
  aggregate = null,
  average = undefined,
  previous = null,
  annotate = false,
  partial = false,
  maxGridlines = GRIDLINE_CAP,
} = {}) {
  if (data.length === 0) {
    return emptyState({ reason: 'no-data' });
  }

  const single = !grouped;
  // Raw values: null is a GAP (absent), never 0. Negative values still clamp
  // to a zero-height bar as before (the bar kit is zero-floored).
  const vals = single ? data.map((d) => _barNum(d && d.value)) : [];
  const prevVals = single && Array.isArray(previous)
    ? data.map((_d, i) => {
      const p = previous[i];
      return _barNum(p !== null && typeof p === 'object' ? p.value : p);
    })
    : null;
  const hasPrev = !!(prevVals && prevVals.some((v) => v !== null));
  const partialIdx = single && partial === true && data.length > 0 ? data.length - 1 : -1;
  const complete = vals
    .map((v, i) => ({ v, i }))
    .filter((o) => o.v !== null && o.i !== partialIdx);
  const avgOn = single && (average === true || (average === undefined && aggregate === 'sum'));
  // The average is of the TRUE values (a negative stays negative) so the
  // <desc> never contradicts the arithmetic; the rule is only drawn when it
  // lands on the zero-floored plot (avg >= 0).
  const avg = avgOn && complete.length ? complete.reduce((a, o) => a + o.v, 0) / complete.length : null;
  const hasNegative = single && vals.some((v) => v !== null && v < 0);
  let annIdx = -1;
  if (single && Number.isInteger(annotate) && annotate >= 0 && annotate < data.length && vals[annotate] !== null) {
    annIdx = annotate;
  } else if (single && annotate === true && complete.length) {
    // "The highest" must be a bar the reader can SEE: a zero-floored kit draws
    // every value <= 0 at zero height, so only a positive maximum is pinned.
    const best = complete.reduce((b, o) => (o.v > b.v ? o : b), complete[0]);
    if (best.v > 0) annIdx = best.i;
  }

  // Compute allValues for y-scale.
  const allValues = grouped
    ? data.flatMap((d) => (d.values || []).map((sv) => Math.max(0, Number(sv.value) || 0)))
    : vals.map((v) => Math.max(0, v || 0)).concat(hasPrev ? prevVals.map((v) => Math.max(0, v || 0)) : []);

  // Derive nice axis if not provided.
  let yMax, yTicks;
  if (yMaxOpt !== null && yTicksOpt !== null) {
    yMax = yMaxOpt;
    yTicks = yTicksOpt;
  } else {
    const rawMax = Math.max(0, ...allValues);
    ({ yMax, yTicks } = niceAxis(rawMax, 4));
  }

  // Room above the plot for the legend / pinned label / "so far" tag. Only an
  // opted-in chart moves; a default chart keeps the caller's padT exactly.
  // With a legend AND a tag above a bar, the tag gets its own row under the
  // legend row so a full-height last bar's "so far" / pin never lands inside
  // the "Previous period" key.
  const needsHead = hasPrev || annIdx >= 0 || partialIdx >= 0;
  const hasTag = annIdx >= 0 || partialIdx >= 0;
  const headH = hasPrev ? (hasTag ? 50 : 34) : 26;
  const padTop = needsHead ? Math.max(padT, headH) : padT;
  // Lowest baseline a tag may take: below the legend row (baseline 15, 12px
  // text) when there is one, else the top margin.
  const tagFloor = hasPrev ? 30 : 12;
  const plotW = width - padL - padR;
  const plotH = height - padTop - padB;
  const baseline = padTop + plotH;
  const slotW = plotW / (data.length || 1);
  // Gap ratio 0.35: barW = slot / 1.35, gap = slot * 0.35 / 1.35
  const barW = slotW / 1.35;
  const yAt = (v) => baseline - ((Math.max(0, v) / (yMax || 1)) * plotH);

  let gridSvg = '';
  for (const t of capTicks(yTicks, maxGridlines)) {
    const y = (padTop + plotH - ((t / (yMax || 1)) * plotH)).toFixed(1);
    gridSvg += `<line class="cgrid" x1="${padL}" y1="${y}" x2="${width - padR}" y2="${y}" stroke="var(--grid)" stroke-width="1" stroke-dasharray="3 4"/>`;
    gridSvg += `<text x="${(padL - 6).toFixed(1)}" y="${y}" text-anchor="end" dominant-baseline="middle" class="chart-ax">${escapeHtml(yFmt(t))}</text>`;
  }

  const hatchId = partialIdx >= 0
    ? `bar-sofar-${_barHash(JSON.stringify([width, height, String(ckOpt || ''), vals, data.map((d) => String(d && d.label || ''))]))}`
    : '';
  // The partial period's hatch: surface-coloured diagonal stripes laid over
  // the lighter bar, so "still filling" reads by texture, not colour alone.
  const defsSvg = hatchId
    ? `<defs>${sofarPattern(hatchId)}</defs>`
    : '';

  let ghostSvg = '';
  let barsSvg = '';
  let overSvg = '';
  const gapLabels = [];
  // Highest painted y (smallest number) per slot — bar, ghost, value label,
  // pin and tag — so the average label can be placed where nothing is drawn.
  const slotTop = data.map(() => Infinity);
  const markTop = (i, y) => { if (y < slotTop[i]) slotTop[i] = y; };
  data.forEach((d, di) => {
    const slotX = padL + di * slotW;
    if (grouped && Array.isArray(d.values)) {
      const subCount = d.values.length || 1;
      const subW = barW / subCount;
      const innerGap = subW * 0.15;
      const subBarW = Math.max(1, subW - innerGap);
      d.values.forEach((sv, si) => {
        const v = Math.max(0, Number(sv.value) || 0);
        const color = sv.color || colorAt(si);
        const bh = (v / (yMax || 1)) * plotH;
        const bx = slotX + (slotW - barW) / 2 + si * subW;
        const by = baseline - bh;
        const lbl = String(d.label || '');
        const nm = String(sv.name || '');
        barsSvg += `<rect class="bar chart-hit" x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${subBarW.toFixed(1)}" height="${Math.max(0, bh).toFixed(1)}" rx="4" fill="${escapeHtml(color)}"${hitAttrs(yFmt(v), lbl, nm, color)}></rect>`;
        if (valueLabels && v > 0) {
          barsSvg += `<text x="${(bx + subBarW / 2).toFixed(1)}" y="${(by - 3).toFixed(1)}" text-anchor="middle" class="chart-ax t-num-sm">${escapeHtml(yFmt(v))}</text>`;
        }
      });
      barsSvg += `<text x="${(slotX + slotW / 2).toFixed(1)}" y="${(baseline + 16).toFixed(1)}" text-anchor="middle" class="chart-ax">${escapeHtml(String(d.label || ''))}</text>`;
    } else {
      const raw = vals[di];
      const color = d.color || colorAt(di);
      const bx = slotX + (slotW - barW) / 2;
      const lbl = String(d.label || '');
      const isPartial = di === partialIdx;
      // Ghost (previous period): grey at 50%, nudged right so both bars stay
      // readable; drawn first so it sits BEHIND the current bar.
      const pv = hasPrev ? prevVals[di] : null;
      if (pv !== null) {
        const gy = yAt(pv);
        if (baseline - gy > 0) markTop(di, gy);
        ghostSvg += `<rect class="bar-ghost" x="${(bx + barW * 0.15).toFixed(1)}" y="${gy.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, baseline - gy).toFixed(1)}" rx="4" fill="var(--text-3)" fill-opacity="0.5" aria-hidden="true"/>`;
      }
      if (raw === null) {
        // Gaps stay gaps: no bar, no hover target, a hollow tick on the floor.
        gapLabels.push(lbl);
        barsSvg += `<line class="bar-gap" x1="${(bx + 1).toFixed(1)}" y1="${(baseline - 1).toFixed(1)}" x2="${(bx + barW - 1).toFixed(1)}" y2="${(baseline - 1).toFixed(1)}" stroke="var(--text-3)" stroke-width="1" stroke-dasharray="2 2" aria-hidden="true"/>`;
      } else {
        const v = Math.max(0, raw);
        const by = yAt(v);
        const bh = baseline - by;
        if (bh > 0) markTop(di, by);
        if (valueLabels && v > 0) markTop(di, by - 15);
        const cv = yFmt(v) + (isPartial ? ' ' + SOFAR_WORD : '') + (pv !== null ? ` (previous period ${yFmt(pv)})` : '');
        const cls = isPartial ? 'bar bar--partial chart-hit' : 'bar chart-hit';
        const fillOp = isPartial ? ` fill-opacity="${SOFAR_FILL_OPACITY}"` : '';
        barsSvg += `<rect class="${cls}" x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(0, bh).toFixed(1)}" rx="4" fill="${escapeHtml(color)}"${fillOp}${hitAttrs(cv, lbl, '', color)}></rect>`;
        if (isPartial && bh > 0) {
          barsSvg += `<rect class="bar-hatch" x="${bx.toFixed(1)}" y="${by.toFixed(1)}" width="${barW.toFixed(1)}" height="${bh.toFixed(1)}" rx="4" fill="url(#${hatchId})" aria-hidden="true"/>`;
        }
        if (valueLabels && v > 0) {
          barsSvg += `<text x="${(bx + barW / 2).toFixed(1)}" y="${(by - 3).toFixed(1)}" text-anchor="middle" class="chart-ax t-num-sm">${escapeHtml(yFmt(v))}</text>`;
        }
        // The pinned point and the "so far" tag sit above the bar, outside it.
        const tagNum = di === annIdx && !(valueLabels && v > 0) ? yFmt(v) : '';
        const cx = bx + barW / 2;
        if (di === annIdx) {
          overSvg += `<circle class="bar-pin" cx="${cx.toFixed(1)}" cy="${by.toFixed(1)}" r="3" fill="var(--text)" aria-hidden="true"/>`;
          markTop(di, by - 3);
        }
        if (tagNum || isPartial) {
          const ty = Math.max(tagFloor, by - (valueLabels && v > 0 ? 17 : 6) - (di === annIdx ? 2 : 0));
          const tcls = di === annIdx ? 'chart-ax bar-annot' : 'chart-ax bar-sofar';
          markTop(di, ty - 12);
          const body = escapeHtml(tagNum) + (tagNum && isPartial ? ' ' : '') + (isPartial ? _barWord(SOFAR_WORD) : '');
          overSvg += `<text x="${cx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="middle" class="${tcls}" aria-hidden="true">${body}</text>`;
        }
      }
      barsSvg += `<text x="${(slotX + slotW / 2).toFixed(1)}" y="${(baseline + 16).toFixed(1)}" text-anchor="middle" class="chart-ax">${escapeHtml(lbl)}</text>`;
    }
  });

  // Average rule: dashed, labelled just above the line. The label is printed
  // in the AXIS's units (yFmt) at one digit finer than the tick step, so a
  // posts-per-day chart reads "avg 4.7", never "avg 4.667", and a percentage
  // axis gets a percentage. It goes at the right end unless something is
  // painted there (a bar taller than the average, its pin or "so far" tag),
  // then the left end; if both ends are busy it stays right and relies on its
  // surface-coloured halo (CSS paint-order) to stay legible over a bar.
  let avgSvg = '';
  if (avg !== null && avg >= 0) {
    const ay = yAt(avg);
    const avgNum = yFmt(_roundToAxis(avg, yTicks));
    const avgText = 'avg ' + avgNum;
    const ty = Math.max(12, ay - 4);
    const tw = avgText.length * 7.5 + 4; // 12px mono ≈ 7.2px per glyph
    // The painted region of each slot ([slotTop, baseline], ghost included)
    // is a mark the label must not cover; the label's foot is ty + 3. Same
    // placement rule as the weekly bars' labels (components/label-place.js):
    // right end, else left end, else (both busy) the right end on its halo.
    const avoid = data.map((_d, i) => {
      const sx0 = padL + i * slotW + (slotW - barW) / 2;
      return { x0: sx0, y0: slotTop[i], x1: sx0 + barW * 1.15 + 2, y1: baseline };   // the ghost sits 15% to the right
    }).filter((r) => Number.isFinite(r.y0));
    const rightX = width - padR;
    const leftX = padL + 2;
    const pick = placeLabel({
      cands: [{ x: rightX, y: ty, anchor: 'end' }, { x: leftX, y: ty, anchor: 'start' }],
      w: tw, h: 15, avoid: avoid.map((r) => ({ ...r, y0: r.y0 + 0.75 })), gap: 0, fallback: 'first',   // box foot ty + 3.75 → the foot rule ty + 3
    });
    const side = pick.index === 1 ? 'start' : 'end';
    const tx = side === 'end' ? rightX : leftX;
    avgSvg = `<line class="bar-avg" x1="${padL}" y1="${ay.toFixed(1)}" x2="${width - padR}" y2="${ay.toFixed(1)}" stroke="var(--text-2)" stroke-width="1" stroke-dasharray="4 3" aria-hidden="true"/>`
      + `<text class="chart-ax bar-avg-label" x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="${side}" aria-hidden="true">${_barWord('avg')} ${escapeHtml(avgNum)}</text>`;
  }

  // Legend: only when a ghost is drawn ("Previous period" needs a key).
  let legendSvg = '';
  if (hasPrev) {
    const lx = width - padR;
    const tw = 'Previous period'.length * 7;
    legendSvg = `<g class="bar-legend" aria-hidden="true"><rect x="${(lx - tw - 16).toFixed(1)}" y="6" width="10" height="10" rx="2" fill="var(--text-3)" fill-opacity="0.5"/>`
      + `<text class="chart-ax" x="${lx.toFixed(1)}" y="15" text-anchor="end">${_barWord('Previous period')}</text></g>`;
  }

  // Exact record for assistive tech: everything drawn above in exact numbers.
  const descParts = [];
  if (avg !== null) {
    descParts.push(`Average ${exact(Math.round(avg * 100) / 100)} per period across ${complete.length} complete period${complete.length === 1 ? '' : 's'}${partialIdx >= 0 ? ', excluding the partial last period' : ''}.`);
  }
  if (annIdx >= 0) {
    descParts.push(`Marked: ${String(data[annIdx].label || '')} ${exact(vals[annIdx])}${annotate === true ? ' (the highest)' : ''}.`);
  }
  if (hasNegative) {
    descParts.push('Values below zero are drawn at zero height.');
  }
  if (partialIdx >= 0 && vals[partialIdx] !== null) {
    descParts.push(`${String(data[partialIdx].label || '')} is still in progress: ${exact(vals[partialIdx])} so far.`);
  }
  if (hasPrev) {
    descParts.push('Previous period: ' + data.map((d, i) => `${String(d.label || '')} ${prevVals[i] === null ? 'no data' : exact(prevVals[i])}`).join(', ') + '.');
  }
  if (gapLabels.length) {
    descParts.push('No data for ' + gapLabels.join(', ') + '.');
  }
  const descSvg = descParts.length ? `<desc>${escapeHtml(descParts.join(' '))}</desc>` : '';

  const keyAttr = ckOpt ? ` data-chart-key="${escapeHtml(String(ckOpt))}"` : '';
  const animAttr = animate ? ' data-chart-anim="draw"' : '';
  const lbl = ariaLabel || 'Bar chart';
  return `<svg class="barchart" viewBox="0 0 ${width} ${height}" width="100%" preserveAspectRatio="xMidYMid meet" role="img" aria-label="${escapeHtml(lbl)}"${keyAttr}${animAttr}>${descSvg}${defsSvg}${gridSvg}${ghostSvg}${barsSvg}${avgSvg}${overSvg}${legendSvg}</svg>`;
}

// ─── hBarChart — horizontal bars (age/city/gender pattern) ───────────────────
/**
 * hBarChart({ data, width, barH, gap, max, trackBg, colorAt, showValue,
 *   ariaLabel, chartKey, animate }) → string   (HTML, not SVG)
 *
 * data = [{ label, value, valueLabel?, color?, isMax? }]
 */
export function hBarChart({
  data = [],
  width = 360,
  barH = 18,
  gap = 8,
  max: maxOpt = null,
  trackBg = 'var(--bg-2)',
  colorAt = (i) => `var(--chart-${(i % 6) + 1})`,
  showValue = true,
  ariaLabel = null,
  chartKey: ckOpt = null,
  animate = false,
} = {}) {
  if (data.length === 0) {
    return emptyState({ reason: 'no-data' });
  }

  const rawMax = maxOpt !== null
    ? maxOpt
    : Math.max(1, ...data.map((d) => Math.max(0, Number(d.value) || 0)));

  const keyAttr = ckOpt ? ` data-chart-key="${escapeHtml(String(ckOpt))}"` : '';
  const animAttr = animate ? ' data-chart-anim="draw"' : '';
  const lbl = ariaLabel || 'Distribution';

  let rows = '';
  data.forEach((d, i) => {
    const v = Number(d.value) || 0;
    // HONEST LENGTH (PX-empty-10). This used to be `Math.max(4, …)`: a 4% floor
    // on the TRACK, which on the Audience screen's 448px track is a hard 17.9px
    // minimum — so a 2.2% share and a 1.4% share both painted the same 18px bar
    // and the picture stopped encoding the number beside it. A distribution bar
    // whose length does not vary with its value is a decoration, not a chart.
    //
    // The length is now the true proportion. Legibility is protected by a
    // 2px `min-width` on the FILL instead (below): a hairline that keeps a
    // small-but-real value from vanishing, without ever being wide enough to
    // make two different values look equal (2px of a 448px track is 0.45%,
    // an order of magnitude below the smallest share these charts plot).
    // A genuine zero keeps a zero-width bar — absence still reads as absence.
    const pct = Math.max(0, Math.min(100, rawMax > 0 ? (v / rawMax) * 100 : 0));
    const minW = v > 0 ? 'min-width:2px;' : '';
    const color = d.color || colorAt(i);
    const isMaxClass = d.isMax ? ' top' : '';
    const dispLabel = d.valueLabel != null ? String(d.valueLabel) : String(v);
    const rowLabel = escapeHtml(String(d.label || ''));
    const valHtml = showValue ? `<span class="hbar-val t-num-sm">${escapeHtml(dispLabel)}</span>` : '';
    rows += `<div class="hbar-row" style="display:flex;align-items:center;gap:${gap}px;margin-bottom:${gap}px">`
      + `<span class="hbar-lab t-label" style="min-width:80px;color:var(--text-2)">${rowLabel}</span>`
      + `<div class="hbar-track" style="flex:1;background:${escapeHtml(trackBg)};border-radius:var(--r-sm);height:${Number(barH).toFixed(0)}px;overflow:hidden">`
      + `<div class="hbar-fill${isMaxClass} chart-hit" style="width:${pct.toFixed(1)}%;${minW}height:100%;background:${escapeHtml(color)};border-radius:var(--r-sm)"${hitAttrs(dispLabel, d.label || '', d.name || '', color)}></div>`
      + `</div>`
      + valHtml
      + `</div>`;
  });

  return `<div class="hbarchart" role="img" aria-label="${escapeHtml(lbl)}"${keyAttr}${animAttr} style="width:${Number(width).toFixed(0)}px">${rows}</div>`;
}

// ─── stackedBar — single horizontal stacked track ────────────────────────────
/**
 * stackedBar({ segments, width, height, colorAt, inlineLabelMinPct,
 *   ariaLabel, chartKey, animate }) → string   (HTML)
 *
 * segments = [{ label, value, pct?, color?, name? }]
 */
export function stackedBar({
  segments = [],
  width = 320,
  height = 16,
  colorAt = (i) => `var(--chart-${(i % 6) + 1})`,
  inlineLabelMinPct = 12,
  ariaLabel = null,
  chartKey: ckOpt = null,
  animate = false,
} = {}) {
  if (segments.length === 0) {
    return emptyState({ reason: 'no-data' });
  }

  const sum = segments.reduce((a, s) => a + Math.max(0, Number(s.value) || 0), 0) || 1;
  const keyAttr = ckOpt ? ` data-chart-key="${escapeHtml(String(ckOpt))}"` : '';
  const animAttr = animate ? ' data-chart-anim="draw"' : '';

  // Build aria label from segments.
  const autoLabel = segments.map((s) => {
    const pct = s.pct !== undefined ? Number(s.pct) : ((Number(s.value) || 0) / sum);
    return `${escapeHtml(String(s.label || ''))} ${fmtPct(pct * 100)}`;
  }).join(', ');
  const lbl = ariaLabel || autoLabel;

  let segs = '';
  segments.forEach((s, i) => {
    const pct = s.pct !== undefined ? Math.max(0, Number(s.pct)) : Math.max(0, (Number(s.value) || 0) / sum);
    const pctPct = (pct * 100).toFixed(2);
    const color = s.color || colorAt(i);
    const segLabel = escapeHtml(String(s.label || ''));
    const name = escapeHtml(String(s.name || s.label || ''));
    const value = s.pct !== undefined ? fmtPct(s.pct * 100) : String(s.value ?? '');
    const inlineLabel = (pct * 100) >= inlineLabelMinPct
      ? `<span style="font-size:12px;color:var(--sf-raised);white-space:nowrap;overflow:hidden;padding:0 4px;pointer-events:none">${segLabel}</span>`
      : '';
    segs += `<span class="bar-seg chart-hit" style="width:${pctPct}%;background:${escapeHtml(color)};display:inline-flex;align-items:center;overflow:hidden;height:100%"${hitAttrs(value, s.label || '', name, color)}>${inlineLabel}</span>`;
  });

  return `<div class="stackedbar" role="img" aria-label="${escapeHtml(lbl)}"${keyAttr}${animAttr}>`
    + `<div class="stack-track" style="height:${Number(height).toFixed(0)}px;border-radius:var(--r-sm);overflow:hidden;display:flex">${segs}</div>`
    + `</div>`;
}

// ─── donut — ring chart with center label ─────────────────────────────────────
/**
 * donut({ segments, size, ringRatio, centerLabel, centerSub, colorAt, gapDeg,
 *   ariaLabel, chartKey, animate }) → string   (SVG)
 *
 * segments = [{ label, value, color?, name? }]
 */
export function donut({
  segments = [],
  size = 160,
  ringRatio = 0.32,
  centerLabel = '',
  centerSub = '',
  colorAt = (i) => `var(--chart-${(i % 6) + 1})`,
  gapDeg = 2,
  ariaLabel = null,
  chartKey: ckOpt = null,
  animate = false,
} = {}) {
  const sum = segments.reduce((a, s) => a + Math.max(0, Number(s.value) || 0), 0);
  if (sum <= 0 || segments.length === 0) {
    return emptyState({ reason: 'no-data' });
  }

  const cx = size / 2;
  const cy = size / 2;
  const r = size / 2 - 2;          // 2px breathing room
  const innerR = r * (1 - ringRatio); // = 0.68r at ringRatio=0.32
  const ringR = (r + innerR) / 2;    // mid-circle for stroke-based arc
  const strokeW = r - innerR;        // stroke-width = ring thickness

  const toRad = (deg) => (deg * Math.PI) / 180;

  let paths = '';
  let startDeg = -90; // 12 o'clock

  segments.forEach((s, i) => {
    const color = s.color || colorAt(i);
    const spanDeg = (Number(s.value) / sum) * 360 - gapDeg;
    if (spanDeg <= 0) return;
    const endDeg = startDeg + spanDeg;
    const large = spanDeg > 180 ? 1 : 0;

    const x1 = (cx + ringR * Math.cos(toRad(startDeg))).toFixed(2);
    const y1 = (cy + ringR * Math.sin(toRad(startDeg))).toFixed(2);
    const x2 = (cx + ringR * Math.cos(toRad(endDeg))).toFixed(2);
    const y2 = (cy + ringR * Math.sin(toRad(endDeg))).toFixed(2);

    const name = escapeHtml(String(s.name || s.label || ''));
    const value = Number(s.value).toLocaleString();

    paths += `<path class="donut-seg chart-hit"`
      + ` d="M${x1},${y1} A${ringR.toFixed(2)},${ringR.toFixed(2)} 0 ${large},1 ${x2},${y2}"`
      + ` fill="none" stroke="${escapeHtml(color)}" stroke-width="${strokeW.toFixed(2)}"`
      + `${hitAttrs(value, s.label || '', name, color)}></path>`;

    startDeg = endDeg + gapDeg;
  });

  // Center label text
  const textY1 = (cy + (centerSub ? -6 : 0)).toFixed(1);
  const textY2 = (cy + 14).toFixed(1);
  const centerHtml = centerLabel
    ? `<text class="t-num-md" text-anchor="middle" dominant-baseline="middle" x="${cx.toFixed(1)}" y="${textY1}" fill="var(--text)">${escapeHtml(String(centerLabel))}</text>`
      + (centerSub ? `<text class="t-caption" text-anchor="middle" x="${cx.toFixed(1)}" y="${textY2}" fill="var(--text-3)">${escapeHtml(String(centerSub))}</text>` : '')
    : '';

  const altText = ariaLabel || _donutAltText(segments, sum);
  const keyAttr = ckOpt ? ` data-chart-key="${escapeHtml(String(ckOpt))}"` : '';
  const animAttr = animate ? ' data-chart-anim="draw"' : '';

  return `<svg class="donutchart" viewBox="0 0 ${size} ${size}" width="${size}" height="${size}" role="img" aria-label="${escapeHtml(altText)}"${keyAttr}${animAttr}>${paths}${centerHtml}</svg>`;
}

function _donutAltText(segments, sum) {
  return segments.map((s) => {
    return `${s.label || ''} ${fmtPct((Number(s.value) / sum) * 100)}`;
  }).join(', ');
}

// ─── funnel — playlisting pipeline ────────────────────────────────────────────
/**
 * funnel({ steps, ariaLabel, chartKey, animate }) → string   (HTML)
 *
 * steps = [{ label, count, name? }] in pipeline order.
 */
export function funnel({
  steps = [],
  ariaLabel = null,
  chartKey: ckOpt = null,
  animate = false,
} = {}) {
  if (steps.length === 0 || !steps[0] || steps[0].count <= 0) {
    return emptyState({ reason: 'no-data', headline: 'No pitches yet' });
  }

  const N = steps.length;
  const maxCount = steps[0].count || 1;
  const keyAttr = ckOpt ? ` data-chart-key="${escapeHtml(String(ckOpt))}"` : '';
  const animAttr = animate ? ' data-chart-anim="draw"' : '';
  const lbl = ariaLabel || _funnelAltText(steps);

  let html = '';
  steps.forEach((step, i) => {
    const w = Math.max(6, (step.count / maxCount) * 100);
    // Alpha ramp per §8.9: 4-step canonical mapping, else linear 0.35→1.0.
    const alpha = N === 4
      ? [0.35, 0.55, 0.75, 1.0][i]
      : 0.35 + 0.65 * (i / Math.max(1, N - 1));
    const bg = alpha >= 1
      ? 'var(--accent)'
      : `color-mix(in srgb, var(--accent) ${(alpha * 100).toFixed(0)}%, transparent)`;

    const lbl2 = escapeHtml(String(step.label || ''));
    const name = escapeHtml(String(step.name || step.label || ''));
    const count = Number(step.count);
    /* ── B228 (POLISH ITER-1, L10) · A FUNNEL NEEDS A COMMON BASELINE ─────────
       Measured before (1440, By-song cards): the steps carried the label AND
       the count INSIDE the bar, and the whole run was centred — `.funnel`'s
       own class sets `flex-direction:column; align-items:flex-start`, but this
       inline style set `align-items:center`, and an inline declaration always
       wins. "Middle of Nowhere" therefore drew its three stages at x=467 / 472
       / 556: three stages, three different left edges, so the one comparison a
       funnel exists to make could not be made by eye (DESIGN-STANDARD §8 — the
       mark is chosen deliberately; §3 — alignment carries meaning).
       Worse, the count could not fit a short bar: "Amber Signal"'s Accepted bar
       spanned x=878–909 (w=30) while its "12" rendered at x=943–956, 34px
       PAST the bar's right edge and against the card border — the same value
       rendering inside on one card and outside on the next (§3, clipped
       content; §8, an encoding must be uniform).
       Both are fixed structurally rather than by nudging: each step is now a
       LANE — label in a left column, the bar in a shared track that all stages
       start at, the value in a right gutter. Every bar therefore shares one
       left baseline, and the value sits outside-right for EVERY stage
       regardless of bar length, so it can never collide with or be clipped by
       its own bar. The bar's width still encodes the count and nothing else;
       the tag names, the width%, the alpha ramp and the hit attributes are all
       byte-identical to before. */
    const barStyle = `width:${w.toFixed(1)}%;background:${bg};border-radius:var(--r-lg)`;
    const bar = `<div class="fstep chart-hit" style="${barStyle}"${hitAttrs(count, step.label || '', name, 'var(--accent)')}></div>`;
    // A zero-count step keeps its `dim` marker (and its true count) — it is
    // rendered, never hidden.
    html += `<div class="fstep-lane${count <= 0 ? ' dim' : ''}">`
      + `<span class="fstep-lab t-label">${lbl2}</span>`
      + bar
      + `<span class="fstep-count t-num-md">${escapeHtml(String(count))}</span>`
      + `</div>`;
    // The pipeline connector survives the lane layout — it now points DOWN the
    // stack (rotated in CSS) instead of across a wrapping row.
    if (i < steps.length - 1) {
      html += `<span class="fstep-chevron" aria-hidden="true">›</span>`;
    }
  });

  return `<div class="funnel" role="img" aria-label="${escapeHtml(lbl)}"${keyAttr}${animAttr}>${html}</div>`;
}

function _funnelAltText(steps) {
  return steps.map((s) => `${s.label || ''} ${s.count}`).join(', ');
}

// ─── internal: round a value to about one digit finer than the tick step ────
// (the average label). Without ticks, two significant figures.
function _roundToAxis(v, ticks) {
  if (!Number.isFinite(v) || v === 0) return 0;
  const fin = Array.isArray(ticks) ? ticks.map(Number).filter(Number.isFinite).sort((a, b) => a - b) : [];
  let step = fin.length >= 2 ? fin[1] - fin[0] : 0;
  if (!(step > 0)) step = Math.pow(10, Math.floor(Math.log10(Math.abs(v))));
  // One digit finer than the step's rounded magnitude: step 0.5/1/2 → 0.1,
  // step 0.2 → 0.01, step 5/10/20 → 1, step 1000 → 100.
  const exp = Math.round(Math.log10(step)) - 1;
  const unit = Math.pow(10, exp);
  const r = Math.round(v / unit) * unit;
  return exp < 0 ? Number(r.toFixed(-exp)) : r;
}

