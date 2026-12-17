// components/stage-chart.js — the Present stage's marks (DESIGN-1.6 §5.7).
//
// 2026-09-25 optimize-16 w2b2 (u28). Three drawings, all on the chart
// kernel's geometry (components/chart-kernel.js: dayNum, xScale, yDomain with
// the K13 minimum y-span, MAX_JOIN_DAYS), never a fork of it:
//   stageLine      a weekly series: segments joined only up to MAX_JOIN_DAYS,
//                  a hatched, labelled gap beyond it (no line through it), the
//                  x-domain cropped to the first reading (never a hatched
//                  lead-in), a static end dot with a ring and its label, and
//                  THE ONE BUILD: this week's segment as its own path, drawn
//                  in by CSS after the dissolve settles (30-present.css).
//   stageBars      one service's weekly gains from zero (K11), past bars at
//                  55%, the latest at full strength with its value labelled;
//                  a week with no reading is a hatched stub, never a 0 bar.
//   stageEvidence  the Best post evidence: two bars from zero when the ratio
//                  exceeds 20; else a dot per earlier post (a dot-stack with
//                  0 and max ticks, no track line) when the deck carries the
//                  peers' values, or the peers' range until it does.
//
// THE STAGE NEVER COMPUTES A VALUE. Every label printed here is a string the
// deck serializer (electron/v2/report/deck.js) wrote; this file only maps
// numbers to positions. No glass, no blur, no gradient, no legend (§5.7).
// Geometry: an SVG in a 0–100 box (preserveAspectRatio none, non-scaling
// strokes) for lines; dots, labels and hatches are HTML positioned in %, so
// type stays in stage-height units (--pr-sh) whatever the box's shape.

import { escapeHtml } from '../lib.js';
import { dayNum, xScale, yDomain, MAX_JOIN_DAYS, weeklyBarText, weeklyChange, weeklyHeroText } from './chart-kernel.js';
import { fmtSigned, APPROX, THIN } from '../lib/passport-format.js';

const Y_TOP = 8;      // % of the plot kept above the highest mark
const Y_BOTTOM = 92;  // % line for the domain floor

function _n(v) { return typeof v === 'number' && Number.isFinite(v) ? v : null; }
function _r2(v) { return Math.round(v * 100) / 100; }

/**
 * planLine(points, opts) → { segments:[[{x,y,date,value}]], gaps:[{x0,x1,from,to}],
 *   end:{x,y}, domain } | null. Pure (tests read it).
 */
export function planLine(points, { buildFrom = null, breakAt = null } = {}) {
  const pts = (Array.isArray(points) ? points : [])
    .map((p) => ({ date: p && p.date, value: _n(p && p.value), dn: dayNum(p && p.date) }))
    .filter((p) => p.value != null && p.dn != null)
    .sort((a, b) => a.dn - b.dn);
  if (pts.length < 2) return null;
  const dom = yDomain(pts.map((p) => p.value), { mode: 'line', latest: pts[pts.length - 1].value });
  if (!dom) return null;
  const xs = xScale({ fromDay: pts[0].dn, toDay: pts[pts.length - 1].dn, x0: 0, x1: 100 });
  const y = (v) => Y_BOTTOM - ((v - dom.lo) / ((dom.hi - dom.lo) || 1)) * (Y_BOTTOM - Y_TOP);
  const placed = pts.map((p) => ({ ...p, x: xs.x(p.dn), y: y(p.value) }));
  const segments = [];
  const gaps = [];
  const brk = breakAt ? dayNum(breakAt) : null;
  let cur = [placed[0]];
  for (let i = 1; i < placed.length; i += 1) {
    const a = placed[i - 1];
    const b = placed[i];
    if (b.dn - a.dn > MAX_JOIN_DAYS) {
      segments.push(cur);
      gaps.push({ x0: a.x, x1: b.x, from: a.date, to: b.date });
      cur = [b];
    } else if (brk != null && a.dn < brk && b.dn >= brk) {
      // ↻ a source switch: never joined across (§4.9).
      segments.push(cur);
      cur = [b];
    } else {
      cur.push(b);
    }
  }
  segments.push(cur);
  const bf = Number.isInteger(buildFrom) && buildFrom >= 0 && buildFrom < placed.length - 1 ? buildFrom : null;
  // The build is only honest when its two readings are joined (no gap).
  const buildOk = bf != null && placed[placed.length - 1].dn - placed[bf].dn <= MAX_JOIN_DAYS
    && !(brk != null && placed[bf].dn < brk && placed[placed.length - 1].dn >= brk);
  return {
    placed,
    segments,
    gaps,
    build: buildOk ? { from: placed[bf], to: placed[placed.length - 1] } : null,
    breakDay: brk,
    end: placed[placed.length - 1],
    domain: dom,
  };
}

function _pathD(list) {
  return list.map((p, i) => (i ? 'L' : 'M') + _r2(p.x) + ' ' + _r2(p.y)).join(' ');
}

/**
 * stageLine({ points, buildFrom, build, label, endLabel, gapLabels, platform,
 *   size }) → HTML. `build: true` marks the build path for its CSS draw-in
 * (the caller passes false for thumbnails, exports and Reduce Motion — the
 * resting state is what those show, §3.3). `gapLabels[i]` is the serializer's
 * text for gap i ("No capture Aug 31 – Sep 14").
 */
/**
 * planMarker(plan, marker) → { x, y } | null — where a pinned journal note's
 * leader lands: its own day on the x axis (never the value axis), meeting the
 * line where the line is drawn that day (linear between the two readings
 * around it). Outside the drawn span → null (the note is not drawn).
 */
export function planMarker(plan, marker) {
  if (!plan || !marker || !marker.date) return null;
  const dn = dayNum(marker.date);
  const pts = plan.placed || [];
  if (dn == null || !pts.length || dn < pts[0].dn || dn > pts[pts.length - 1].dn) return null;
  let i = pts.findIndex((p) => p.dn >= dn);
  if (i < 0) i = pts.length - 1;
  const b = pts[i];
  const a = i > 0 ? pts[i - 1] : b;
  const t = b.dn === a.dn ? 1 : (dn - a.dn) / (b.dn - a.dn);
  const x = a.x + (b.x - a.x) * t;
  const y = a.y + (b.y - a.y) * t;
  return { x, y };
}

export function stageLine({ points, buildFrom = null, build = false, label = '', endLabel = '', gapLabels = [], platform = '', size = 'hero', startLabel = '', breakAt = null, breakText = '', marker = null } = {}) {
  const plan = planLine(points, { buildFrom, breakAt });
  if (!plan) return '';
  // Base line: every segment, with the build segment's last hop removed when
  // the build runs (it is drawn by its own path).
  const segs = plan.segments.map((s) => s.slice());
  if (plan.build) {
    const last = segs[segs.length - 1];
    if (last.length >= 2 && last[last.length - 1] === plan.end) last.pop();
  }
  const pre = (seg) => plan.breakDay != null && seg[seg.length - 1].dn < plan.breakDay;
  const base = segs.filter((s) => s.length >= 2)
    .map((s) => `<path class="pr-line${pre(s) ? ' pr-line--pre' : ''}" d="${_pathD(s)}"/>`).join('');
  const brkX = plan.breakDay != null ? (plan.placed.find((p) => p.dn >= plan.breakDay) || null) : null;
  const breakMark = brkX
    ? `<span class="pr-break" style="left:${_r2(brkX.x)}%">${breakText ? `<span class="pr-break-label">${escapeHtml(breakText)}</span>` : ''}</span>`
    : '';
  const lone = segs.filter((s) => s.length === 1 && s[0] !== plan.end)
    .map((s) => `<i class="pr-dot pr-dot--lone" style="left:${_r2(s[0].x)}%;top:${_r2(s[0].y)}%"></i>`).join('');
  const buildPath = plan.build
    ? `<path class="pr-line pr-line--build${build ? ' is-building' : ''}" pathLength="1" d="${_pathD([plan.build.from, plan.build.to])}"/>`
    : '';
  const gaps = plan.gaps.map((g, i) => `<span class="pr-gap" style="left:${_r2(g.x0)}%;width:${_r2(Math.max(0.5, g.x1 - g.x0))}%">`
    + (gapLabels[i] ? `<span class="pr-gap-label">${escapeHtml(gapLabels[i])}</span>` : '') + '</span>').join('');
  const e = plan.end;
  const endSide = e.x > 70 ? ' pr-end--left' : '';
  const endDot = `<i class="pr-dot pr-dot--end${build && plan.build ? ' is-building' : ''}" style="left:${_r2(e.x)}%;top:${_r2(e.y)}%"></i>`
    + (endLabel ? `<span class="pr-end${endSide}${build && plan.build ? ' is-building' : ''}" style="left:${_r2(e.x)}%;top:${_r2(e.y)}%">${escapeHtml(endLabel)}</span>` : '');
  // The first reading's own label sits at the first point (below it when the
  // line starts high, above it when it starts low), so it reads as that mark.
  const f = plan.placed[0];
  const axis = startLabel
    ? `<span class="pr-axis pr-axis--start${f.y < 50 ? ' is-below' : ''}" style="left:${_r2(f.x)}%;top:${_r2(f.y)}%">${escapeHtml(startLabel)}</span>`
    : '';
  // A pinned journal note (opt-in per note, at most one per chart, §5.7): an
  // initial and the note's first line (≤ 40 characters) in --pr-ink-2 above
  // the plot, with a hairline leader down to the line on its day.
  const mk = planMarker(plan, marker);
  const markerHtml = mk
    ? `<span class="pr-mark-note${mk.x > 60 ? ' is-left' : ''}" style="left:${_r2(mk.x)}%;--pr-mk-y:${_r2(mk.y)}%">`
      + '<i class="pr-mark-leader" aria-hidden="true"></i>'
      + `<span class="pr-mark-text"><b class="pr-mark-initial">${escapeHtml(String(marker.initial || '').slice(0, 1))}</b>${escapeHtml(String(marker.label || ''))}</span>`
      + '</span>'
    : '';
  const aria = label + (mk && marker.label ? '. Note on ' + (marker.dayText || marker.date) + ': ' + marker.label : '');
  return `<figure class="pr-chart pr-chart--${escapeHtml(size)}" data-pf="${escapeHtml(platform || '')}" role="img" aria-label="${escapeHtml(aria)}">`
    + '<div class="pr-plot">'
    + gaps
    + `<svg class="pr-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">${base}${buildPath}</svg>`
    + markerHtml + lone + breakMark + endDot + axis
    + '</div></figure>';
}

/**
 * planWeekly(model) → { bars:[{ x, w, top, h, loss, current, muted, flat, text }],
 *   gaps:[{ x0, x1 }], zero, band:{ top, h }|null, usual:number|null, switches:[x] } | null
 * The stage geometry of a chart-kernel weeklyChange() model, in % of the plot
 * (pure; tests read it). Heights from zero (K11); a gap is a span, never a bar.
 */
export function planWeekly(model) {
  if (!model || !model.ok || !Array.isArray(model.bars) || !model.bars.length) return null;
  const u = model.usual && model.usual.ok ? model.usual : null;
  const vals = [0];
  for (const b of model.bars) if (b.state !== 'gap' && _n(b.height) != null) vals.push(b.height);
  if (u) for (const v of [u.lo, u.hi, u.median]) if (_n(v) != null) vals.push(v);
  const dom = yDomain(vals, { mode: 'bar' });
  if (!dom) return null;
  const xs = xScale({ fromDay: model.fromDay, toDay: model.toDay, x0: 0, x1: 100 });
  const y = (v) => Y_BOTTOM - ((v - dom.lo) / ((dom.hi - dom.lo) || 1)) * (Y_BOTTOM - Y_TOP);
  const zero = y(0);
  const bars = [];
  const gaps = [];
  for (const b of model.bars) {
    const x0 = xs.x(b.fromDay);
    const x1 = xs.x(b.toDay);
    if (b.state === 'gap') { gaps.push({ x0, x1, from: b.from, to: b.to }); continue; }
    const pad = Math.min(0.6, (x1 - x0) * 0.12);
    const yv = y(b.height);
    bars.push({
      x: _r2(x0 + pad),
      w: _r2(Math.max(0.4, x1 - x0 - 2 * pad)),
      top: _r2(Math.min(yv, zero)),
      h: _r2(Math.max(0.5, Math.abs(zero - yv))),
      loss: b.height < 0,
      current: !!b.current,
      muted: !!b.muted,
      flat: !!b.unmeasurable,
      normalised: b.state === 'normalised',
      text: weeklyBarText(b),
    });
  }
  const band = u && _n(u.lo) != null && _n(u.hi) != null
    ? { top: _r2(y(Math.max(u.lo, u.hi))), h: _r2(Math.max(0.4, y(Math.min(u.lo, u.hi)) - y(Math.max(u.lo, u.hi)))) } : null;
  return {
    bars,
    gaps,
    zero: _r2(zero),
    band,
    usual: u && _n(u.median) != null ? _r2(y(u.median)) : null,
    switches: (model.switches || []).map((w) => _r2(xs.x(dayNum(w.date)))).filter((x) => x != null),
  };
}

// Platforms whose counts are rounded when stored (usual.js rounding kinds).
const _ROUNDING = Object.freeze({ youtube: 'sig3', youtubemusic: 'k_display' });

/**
 * weeklyForAccount(account) → { model, heroText, endLabel, usualLabel } | null
 * The weekly-change face of one deck Followers account (2026-09-27 w2c): the
 * chart kernel's weeklyChange over the stored readings the serializer put on
 * the account (Rule W and the one usual — adapters/_shared/usual.js, the
 * byte-identical mirror of the main-process rule), 12 weeks, and the words
 * the hero prints ("+8,851 this week · a usual week is about +18").
 * null → no bars to draw (fewer than two readings); the line is drawn instead.
 */
export function weeklyForAccount(a) {
  if (!a || !Array.isArray(a.points) || a.points.length < 2) return null;
  const base = String(a.platform || '').toLowerCase().replace(/_\d+$/, '');
  let m;
  try {
    m = weeklyChange(a.points, { metricKind: 'level', platform: a.platform || null, noun: a.noun || 'followers', rounding: _ROUNDING[base] || null, weeks: 12 });
  } catch (_) {
    return null;
  }
  if (!m.ok || !m.bars.length) return null;
  const u = m.usual && m.usual.ok && m.usual.median != null ? m.usual : null;
  return {
    model: m,
    // "this week" is only honest over a 7-day span (deck-17): a 6- or 8-day
    // span says its own length.
    heroText: (() => {
      const t = weeklyHeroText(m, { platform: a.platform });
      const d = m.current && m.current.state === 'week' ? Number(m.current.days) : 7;
      return d === 7 ? t : t.replace(' this week', ' over ' + d + ' days').replace(/\ba usual week\b/, 'a usual week');
    })(),
    endLabel: m.current ? weeklyBarText(m.current).split(' over ')[0] : '',
    usualLabel: u ? 'usual ' + (u.stepAware ? APPROX + THIN : '') + fmtSigned(Math.round(u.median)) : '',
  };
}

/**
 * stageWeekly({ model, build, label, platform, size, endLabel, usualLabel,
 *   gapLabels }) → HTML: the weekly-change face of a Followers chart on stage
 * (2026-09-27 optimize-16 w2c; the default since the owner's ruling). Bars on
 * a zero line (gain in the mark colour, loss in --pr-loss, never amber), the
 * usual week as a faint band, this week at full strength and the rest at
 * 60%, a gap hatched and dated. THE ONE BUILD: this week's bar grows from
 * the zero line after the dissolve (`build: true`; thumbnails, exports and
 * Reduce Motion pass false and show the resting state, §3.3). Labels sit in
 * the plot's right gutter (hero) and never over a bar.
 */
export function stageWeekly({ model, build = false, label = '', platform = '', size = 'hero', endLabel = '', usualLabel = '', gapLabels = [], marker = null, breakText = '' } = {}) {
  const plan = planWeekly(model);
  if (!plan) return '';
  // A pinned journal note (§5.7): on its own day, its leader meeting the zero
  // line (bars have no line to meet). Outside the drawn weeks → not drawn.
  let markerHtml = '';
  const md = marker && marker.date ? dayNum(marker.date) : null;
  if (md != null && md >= model.fromDay && md <= model.toDay) {
    const mx = _r2(((md - model.fromDay) / ((model.toDay - model.fromDay) || 1)) * 100);
    markerHtml = `<span class="pr-mark-note${mx > 60 ? ' is-left' : ''}" style="left:${mx}%;--pr-mk-y:${plan.zero}%">`
      + '<i class="pr-mark-leader" aria-hidden="true"></i>'
      + `<span class="pr-mark-text"><b class="pr-mark-initial">${escapeHtml(String(marker.initial || '').slice(0, 1))}</b>${escapeHtml(String(marker.label || ''))}</span>`
      + '</span>';
  }
  const aria = label + (markerHtml && marker.label ? '. Note on ' + (marker.dayText || marker.date) + ': ' + marker.label : '');
  const bars = plan.bars.map((b) => `<span class="pr-wk-bar${b.loss ? ' is-loss' : ''}${b.current ? ' is-current' : ''}${b.muted ? ' is-muted' : ''}`
    + `${b.flat ? ' is-flat' : ''}${b.normalised ? ' is-normalised' : ''}${b.current && build ? ' is-building' : ''}"`
    + ` style="left:${b.x}%;width:${b.w}%;top:${b.flat ? _r2(plan.zero - 0.6) : b.top}%;height:${b.flat ? 1.2 : b.h}%" aria-hidden="true"></span>`).join('');
  const gaps = plan.gaps.map((g, i) => `<span class="pr-gap pr-gap--wk" style="left:${_r2(g.x0)}%;width:${_r2(Math.max(0.5, g.x1 - g.x0))}%">`
    + (gapLabels[i] ? `<span class="pr-gap-label">${escapeHtml(gapLabels[i])}</span>` : '') + '</span>').join('');
  const band = plan.band ? `<span class="pr-wk-band" style="top:${plan.band.top}%;height:${plan.band.h}%" aria-hidden="true"></span>` : '';
  const cur = plan.bars.find((b) => b.current);
  const curY = cur ? (cur.loss ? cur.top + cur.h : cur.top) : null;
  // The usual's label stands aside when it would touch this week's label
  // (the hero line already says the usual in words).
  const usualFits = usualLabel && (curY == null || !endLabel || Math.abs(curY - plan.usual) >= 12);
  const usual = plan.usual != null
    ? `<span class="pr-wk-usual" style="top:${plan.usual}%" aria-hidden="true"></span>`
      + (usualFits ? `<span class="pr-wk-lab pr-wk-lab--usual" style="top:${plan.usual}%">${escapeHtml(usualLabel)}</span>` : '')
    : '';
  const curLab = cur && endLabel
    ? `<span class="pr-wk-lab pr-wk-lab--cur${build ? ' is-building' : ''}" style="top:${_r2(curY)}%">${escapeHtml(endLabel)}</span>` : '';
  // ↻ A source switch: a solid rule, the older measure's bars muted, and the
  // serializer's words on the newest rule ("↻ measure changed Sep 21").
  const sw = plan.switches.map((x, i) => `<span class="pr-break" style="left:${x}%">`
    + (i === 0 && breakText ? `<span class="pr-break-label">${escapeHtml(breakText)}</span>` : '') + '</span>').join('');
  return `<figure class="pr-chart pr-chart--${escapeHtml(size)} pr-chart--weekly" data-pf="${escapeHtml(platform || '')}" role="img" aria-label="${escapeHtml(aria)}">`
    + '<div class="pr-plot">'
    + band + gaps
    + `<span class="pr-wk-zero" style="top:${plan.zero}%" aria-hidden="true"></span>`
    + usual + bars + sw + markerHtml + curLab
    + '</div></figure>';
}

/**
 * stageBars({ bars:[{ gain, weekEnd, label, valueText }], label, platform })
 * One service's weekly gains from zero. `valueText` is printed on the latest
 * bar only; `label` (per bar) is the serializer's week label.
 */
export function stageBars({ bars, label = '', platform = '', lastText = '' } = {}) {
  const list = Array.isArray(bars) ? bars : [];
  if (!list.length) return '';
  const vals = list.map((b) => _n(b && b.gain)).filter((v) => v != null);
  const dom = yDomain(vals.length ? vals : [0], { mode: 'bar' });
  const hi = dom ? dom.hi || 1 : 1;
  const lastIdx = list.length - 1;
  const cols = list.map((b, i) => {
    const g = _n(b && b.gain);
    const isLast = i === lastIdx;
    if (g == null) {
      return `<span class="pr-bar pr-bar--none${isLast ? ' is-last' : ''}" aria-hidden="true"><i class="pr-bar-stub"></i></span>`;
    }
    const h = Math.max(0.8, (g / hi) * 100);
    return `<span class="pr-bar${isLast ? ' is-last' : ''}" aria-hidden="true"><i class="pr-bar-fill" style="height:${_r2(h)}%"></i>`
      + (isLast && lastText ? `<span class="pr-bar-value">${escapeHtml(lastText)}</span>` : '') + '</span>';
  }).join('');
  return `<figure class="pr-bars" data-pf="${escapeHtml(platform || '')}" role="img" aria-label="${escapeHtml(label)}">`
    + `<div class="pr-bars-plot">${cols}</div></figure>`;
}

/**
 * stageEvidence(evidence) — the Best post evidence (§5.7):
 *   mode 'bars'  → two bars from zero ("usual video 1,137" as a hairline bar,
 *                  "this video 154,657" full), plus the peers' range line;
 *   mode 'range' → a 0–max scale with the peers' range as a hairline band,
 *                  the usual as a tick and this post as a dot; 0 and max
 *                  ticks, no track line. (A dot per peer needs the peers'
 *                  values, which post-performance does not yet expose.)
 */
/**
 * planDots(values, post, bins) → { max, cols:[{ x, n }], post:{ x } } — one
 * dot per earlier post, stacked where values share a column (a dot-stack, no
 * track line). Pure; exported for tests.
 */
export function planDots(values, post, bins = 24) {
  const vs = (Array.isArray(values) ? values : []).map(_n).filter((v) => v != null && v >= 0);
  const p = _n(post);
  const max = Math.max(p != null ? p : 0, ...vs, 0) || 1;
  const cols = new Map();
  for (const v of vs) {
    const k = Math.min(bins - 1, Math.floor((v / max) * bins));
    cols.set(k, (cols.get(k) || 0) + 1);
  }
  return {
    max,
    cols: [...cols.entries()].sort((a, b) => a[0] - b[0]).map(([k, n]) => ({ x: _r2(((k + 0.5) / bins) * 100), n })),
    post: p != null ? { x: _r2((p / max) * 100) } : null,
  };
}

function _dotStack(ev, post, usual) {
  const plan = planDots(ev.values, post);
  const dots = plan.cols.map((c) => Array.from({ length: c.n }, (_, i) => `<i class="pr-ev-peer" style="left:${c.x}%;--pr-stack:${i}"></i>`).join('')).join('');
  const ux = _r2((usual / plan.max) * 100);
  return '<figure class="pr-evidence pr-evidence--dots" role="img" aria-label="'
    + escapeHtml(`${ev.postLabel || ''}; ${ev.usualLabel || ''}; ${ev.values.length} earlier posts${ev.rangeText ? '; ' + ev.rangeText : ''}`) + '">'
    + '<div class="pr-ev-scale">'
    + dots
    + `<i class="pr-ev-tick" style="left:${ux}%"></i><span class="pr-ev-tick-label" style="left:${ux}%">${escapeHtml(ev.usualLabel || '')}</span>`
    + (plan.post ? `<i class="pr-ev-dot" style="left:${plan.post.x}%"></i><span class="pr-ev-dot-label" style="left:${plan.post.x}%">${escapeHtml(ev.postLabel || '')}</span>` : '')
    + '<span class="pr-ev-end pr-ev-end--0">0</span>'
    + `<span class="pr-ev-end pr-ev-end--max">${escapeHtml(ev.maxText || '')}</span>`
    + '</div>'
    + (ev.rangeText ? `<figcaption class="pr-ev-range">${escapeHtml(ev.rangeText)}</figcaption>` : '')
    + '</figure>';
}

export function stageEvidence(ev = {}) {
  const post = _n(ev.post);
  const usual = _n(ev.usual);
  if (post == null || usual == null) return '';
  if (ev.mode === 'bars') {
    const max = Math.max(post, usual) || 1;
    const w = (v) => _r2(Math.max(0.35, (v / max) * 100));
    return '<figure class="pr-evidence pr-evidence--bars" role="img" aria-label="'
      + escapeHtml(`${ev.usualLabel || ''}; ${ev.postLabel || ''}`) + '">'
      + `<div class="pr-ev-row"><span class="pr-ev-label">${escapeHtml(ev.usualLabel || '')}</span><span class="pr-ev-track"><i class="pr-ev-bar pr-ev-bar--usual" style="width:${w(usual)}%"></i></span></div>`
      + `<div class="pr-ev-row"><span class="pr-ev-label pr-ev-label--post">${escapeHtml(ev.postLabel || '')}</span><span class="pr-ev-track"><i class="pr-ev-bar pr-ev-bar--post" style="width:${w(post)}%"></i></span></div>`
      + (ev.rangeText ? `<figcaption class="pr-ev-range">${escapeHtml(ev.rangeText)}</figcaption>` : '')
      + '</figure>';
  }
  if (ev.mode === 'dots' && Array.isArray(ev.values) && ev.values.length) {
    return _dotStack(ev, post, usual);
  }
  const lo = _n(ev.lo);
  const hi = _n(ev.hi);
  const max = Math.max(post, hi != null ? hi : usual, usual) || 1;
  const x = (v) => _r2((v / max) * 100);
  const band = lo != null && hi != null
    ? `<i class="pr-ev-band" style="left:${x(lo)}%;width:${_r2(Math.max(0.4, x(hi) - x(lo)))}%"></i>` : '';
  return '<figure class="pr-evidence pr-evidence--range" role="img" aria-label="'
    + escapeHtml(`${ev.postLabel || ''}; ${ev.usualLabel || ''}${ev.rangeText ? '; ' + ev.rangeText : ''}`) + '">'
    + '<div class="pr-ev-scale">'
    + band
    + `<i class="pr-ev-tick" style="left:${x(usual)}%"></i><span class="pr-ev-tick-label" style="left:${x(usual)}%">${escapeHtml(ev.usualLabel || '')}</span>`
    + `<i class="pr-ev-dot" style="left:${x(post)}%"></i><span class="pr-ev-dot-label" style="left:${x(post)}%">${escapeHtml(ev.postLabel || '')}</span>`
    + '<span class="pr-ev-end pr-ev-end--0">0</span>'
    + `<span class="pr-ev-end pr-ev-end--max">${escapeHtml(ev.rangeMaxText || '')}</span>`
    + '</div>'
    + (ev.rangeText ? `<figcaption class="pr-ev-range">${escapeHtml(ev.rangeText)}</figcaption>` : '')
    // 2026-09-27 (u28 integration): the band is a range, not a dot per peer —
    // said plainly (a serializer field; nothing is drawn for values we lack).
    + (ev.rangeNote ? `<p class="pr-ev-range pr-ev-note">${escapeHtml(ev.rangeNote)}</p>` : '')
    + '</figure>';
}
