// screens/present/slides/streaming.js — the STREAMING slides of the weekly deck
// in the team's meeting order (docs/v5-redesign/DECK-MEETING-ORDER-17.md,
// items 1 to 4): stream-total, stream-cumulative, stream-weekly-spike,
// stream-songs.
//
// Pure HTML strings. Nothing is computed here: every figure, share, bar
// height and plot position is a field electron/v2/report/deck-streaming.js
// wrote; this file lays them out on the 16:9 stage and escapes them. A missing
// value prints a dash or "not captured", never 0. Honesty wording sits behind
// the ⓘ (a tooltip on hover or focus) or in a small chip, never a paragraph.
// Styles: styles/31-present-streaming.css (tokens only).

import { escapeHtml } from '../../../lib.js';
import { icon } from '../../../icons.js';
import { platformLogo } from '../../../components/figure-kit.js';

const e = escapeHtml;

const TOKEN = /^pf-[a-z0-9]+$/;
const SAFE_SRC = /^(data:image\/|sa-cover:)/i;
const _MONTH_DAY = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d)/g;
const _nb = (t) => e(String(t == null ? '' : t)).replace(_MONTH_DAY, '$1 $2');
const DASH = '—';

/** A validated platform paint: `var(--pf-<key>)`, else the stage's neutral ink. */
function _hue(token) { return TOKEN.test(String(token || '')) ? `var(--${token})` : 'var(--pr-ink-2)'; }
/** A number clamped for a style value (never NaN into CSS). */
function _n(v, lo = 0, hi = 100) {
  const x = Number(v);
  return Number.isFinite(x) ? Math.max(lo, Math.min(hi, x)) : lo;
}
const _has = (v) => v != null && v !== '';

// ── shared parts ────────────────────────────────────────────────────────────

function _head(text) { return text ? `<h2 class="pr-headline">${_nb(text)}</h2>` : ''; }

const _MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** Any ISO date left in a footer reads "Oct 5" (the year only when it is not this one's). */
function _noIso(text) {
  return String(text == null ? '' : text).replace(/\b(\d{4})-(\d{2})-(\d{2})\b/g, (m, y, mo, d) => {
    const i = Number(mo) - 1;
    return i >= 0 && i < 12 ? `${_MONTHS[i]} ${Number(d)}` : m;
  });
}

function _foot(ctx, extra = '') {
  const prov = _noIso([ctx.artistName, ctx.weekText, extra].filter(Boolean).join(' · '));
  return `<footer class="pr-foot"><span class="pr-prov">${e(prov)}</span>`
    + `<span class="pr-count">${e(ctx.countText || '')}</span></footer>`;
}

/** ⓘ — the honesty lines, behind a hover/focus tooltip. */
function _info(lines) {
  const list = (Array.isArray(lines) ? lines : []).filter(Boolean);
  if (!list.length) return '';
  return '<span class="pr-st-i" tabindex="0" role="note" aria-label="How these figures are measured">'
    + icon('info', { size: 20 })
    + `<span class="pr-st-tip"><ul>${list.map((l) => `<li>${e(l)}</li>`).join('')}</ul></span></span>`;
}

function _logo(platform) { return `<span class="pr-st-logo">${platformLogo(platform, 24)}</span>`; }

/** Coverage as filled and hollow service dots plus the words ("5 of 7 services"). */
function _coverage(cov) {
  if (!cov) return '';
  const dots = (cov.dots || []).map((d) => `<i class="pr-st-dot${d.filled ? ' is-on' : ''}" style="--h:${_hue(d.token)}"></i>`).join('');
  return `<p class="pr-st-cov" aria-label="${e(cov.text || '')}"><span class="pr-st-dots" aria-hidden="true">${dots}</span>`
    + `<span class="pr-st-covtext">${e(cov.text || '')}</span></p>`;
}

function _chip(text, mod = '') {
  return text ? `<span class="pr-st-chip${mod ? ' ' + mod : ''}">${e(text)}</span>` : '';
}

function _tri(dir) {
  if (dir !== 'up' && dir !== 'down') return '';
  return `<svg class="pr-tri" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="${dir === 'up' ? 'M5 1.5 9 8.5H1z' : 'M5 8.5 9 1.5H1z'}"/></svg>`;
}

// ── 1 · stream-total ────────────────────────────────────────────────────────

function slideStreamTotal(s, ctx) {
  const hero = s.hero || {};
  const segs = Array.isArray(s.segments) ? s.segments : [];
  const bar = segs.filter((g) => g.included && Number(g.share) > 0).map((g) => (
    `<i class="pr-st-seg" style="--h:${_hue(g.token)};flex-grow:${_n(g.share, 0, 1) * 1000}" title="${e(g.name)}"></i>`
  )).join('');
  const cols = segs.map((g) => `<li class="pr-st-col${g.included ? '' : ' is-off'}" style="--h:${_hue(g.token)}" data-pf="${e(g.platform)}">`
    + `<span class="pr-st-colbar" aria-hidden="true"></span>`
    + `${_logo(g.platform)}`
    + `<span class="pr-st-colname">${e(g.name)}</span>`
    + `<span class="pr-st-colval n">${g.included ? e(g.valueText || DASH) : DASH}</span>`
    + `<span class="pr-st-colsub">${e(g.included ? (g.spanText || '') : (g.statusText || ''))}</span>`
    + (g.throughText ? `<span class="pr-st-colsub">${e(g.throughText)}</span>` : '')
    + '</li>').join('');
  const life = s.lifetime && s.lifetime.valueText
    ? `<div class="pr-st-heroside"><p class="pr-st-mid n">${e(s.lifetime.valueText)}</p><p class="pr-st-unit">lifetime streams</p></div>`
    : '';
  return '<div class="pr-safe pr-st pr-st-total">'
    + `<div class="pr-st-top">${_head(s.headline || 'Streams gained')}${_info(s.info)}</div>`
    + '<div class="pr-st-hero">'
    + '<div class="pr-st-heromain">'
    + `<p class="pr-st-big n">${e(_has(hero.valueText) ? hero.valueText : DASH)}</p>`
    + `<p class="pr-st-unit">${e(hero.label || '')}${hero.perWeekText ? ` <span class="pr-st-soft">· ${e(hero.perWeekText)}</span>` : ''}</p>`
    + '</div>' + life + '</div>'
    + (bar ? `<div class="pr-st-bar" role="img" aria-label="Streams gained by service">${bar}</div>` : '')
    + `<ul class="pr-st-cols" data-count="${segs.length}">${cols}</ul>`
    + (hero.whyNone ? `<p class="pr-sub">${e(hero.whyNone)}</p>` : '')
    + `<div class="pr-st-covrow">${_coverage(s.coverage)}</div>`
    + '</div>' + _foot(ctx, s.throughText ? 'through ' + s.throughText : '');
}

// ── 2 · stream-cumulative ───────────────────────────────────────────────────

const VW = 1000;
const VH = 400;
const px = (x) => Math.round(_n(x, -0.5, 1.5) * VW * 10) / 10;
const py = (y) => Math.round((1 - _n(y, -0.5, 1.5)) * VH * 10) / 10;

function slideStreamCumulative(s, ctx) {
  const plot = s.plot || {};
  const total = Array.isArray(plot.total) ? plot.total : [];
  // Stacked layers only exist when the axis starts at zero; otherwise one line with a soft fill.
  const areas = (plot.areas || []).map((a) => {
    const pts = (a.top || []).map((p) => `${px(p[0])},${py(p[1])}`)
      .concat((a.bottom || []).slice().reverse().map((p) => `${px(p[0])},${py(p[1])}`));
    return `<polygon class="pr-st-area" points="${pts.join(' ')}" style="--h:${_hue(a.token)}"/>`;
  }).join('');
  const soft = !areas && total.length >= 2
    ? `<polygon class="pr-st-soft-fill" points="${px(total[0].x)},${VH} ${total.map((p) => `${px(p.x)},${py(p.y)}`).join(' ')} ${px(total[total.length - 1].x)},${VH}"/>` : '';
  const line = total.length >= 2
    ? `<polyline class="pr-st-line" points="${total.map((p) => `${px(p.x)},${py(p.y)}`).join(' ')}" fill="none"/>` : '';
  const dots = total.map((p) => `<i class="pr-st-pt${p.approx ? ' is-approx' : ''}" style="left:${_n(p.x * 100, 0, 100)}%;bottom:${_n(p.y * 100, 0, 100)}%" title="${e(_noIso((p.date || '') + ' ' + (p.valueText || '')))}"></i>`).join('');
  const yl = (plot.yTicks || []).map((t) => `<span class="pr-st-ytick n" style="bottom:${_n(t.y * 100, 0, 100)}%">${e(t.label || '')}</span>`).join('');
  const grid = (plot.yTicks || []).map((t) => `<line class="pr-st-grid" x1="0" x2="${VW}" y1="${py(t.y)}" y2="${py(t.y)}"/>`).join('');
  const xl = (plot.xTicks || []).map((t, i, all) => `<span class="pr-st-xtick${i === all.length - 1 ? ' is-last' : ''}" style="left:${_n(t.x * 100, 0, 100)}%">${_nb(t.label || '')}</span>`).join('');
  const earlier = s.earlier && s.earlier.text
    ? `<span class="pr-st-earlier">${icon('chevron-left', { size: 16 })}${_nb(s.earlier.text)}${s.earlier.sinceText ? ` <span class="pr-st-soft">· from ${_nb(s.earlier.sinceText)}</span>` : ''}</span>` : '';
  const empty = total.length < 2
    ? '<p class="pr-st-nototal">No aligned total yet</p>' : '';
  // The per-service breakdown: one column each, lifetime and share, in the platform's own hue.
  const bd = Array.isArray(s.breakdown) ? s.breakdown : [];
  const cols = bd.map((g) => `<li class="pr-st-col${g.inTotal ? '' : ' is-off'}" style="--h:${_hue(g.token)}" data-pf="${e(g.platform)}">`
    + '<span class="pr-st-colbar" aria-hidden="true"></span>'
    + `${_logo(g.platform)}`
    + `<span class="pr-st-colval n">${e(_has(g.lifetimeText) ? g.lifetimeText : DASH)}</span>`
    + `<span class="pr-st-colsub">${e(g.shareText || '')}</span></li>`).join('');
  const hero = s.hero || {};
  return '<div class="pr-safe pr-st pr-st-cum">'
    + `<div class="pr-st-top">${_head(s.headline || 'Lifetime streams')}${_info(s.info)}</div>`
    + `<div class="pr-st-herorow"><p class="pr-st-mid n">${e(_has(hero.valueText) ? hero.valueText : DASH)}</p><p class="pr-st-unit">${hero.label ? `<span class="pr-st-soft">${_nb(hero.label)}</span>` : 'streams'}</p>`
    + `${_chip(s.axisNote, 'is-soft')}${_coverage(s.coverage)}</div>`
    + '<div class="pr-st-plotwrap">'
    + `<div class="pr-st-ylabels">${yl}</div>`
    + '<div class="pr-st-plot">'
    + `<svg viewBox="0 0 ${VW} ${VH}" preserveAspectRatio="none" role="img" aria-label="Lifetime streams over time">${grid}${areas}${soft}${line}</svg>`
    + dots + earlier + empty
    + '</div>'
    + `<div class="pr-st-xlabels">${xl}</div>`
    + '</div>'
    + (cols ? `<ul class="pr-st-cols pr-st-cumcols" data-count="${bd.length}">${cols}</ul>` : '')
    + '</div>' + _foot(ctx, plot.rangeText ? 'chart ' + plot.rangeText : '');
}

// ── 3 · stream-weekly-spike ─────────────────────────────────────────────────

// The current week's figure sits right on top of its own bar (never lifted
// off it to dodge the usual line; it carries its own background).
function labBottom(w) {
  return Number(w.heightPct) || 0;
}

function slideStreamSpike(s, ctx) {
  const hero = s.hero || {};
  const weeks = Array.isArray(s.weeks) ? s.weeks : [];
  const u = s.usual;
  const band = u ? `<i class="pr-st-band" style="bottom:${_n(u.loPct)}%;height:${_n(u.hiPct - u.loPct)}%"></i>`
    + `<i class="pr-st-median" style="bottom:${_n(u.medianPct)}%"><span class="n">usual ${e(u.medianText || '')}</span></i>` : '';
  const bars = weeks.map((w, i) => {
    const has = w.gain != null && w.heightPct != null;
    const hatched = w.hatch != null ? w.hatch : w.longSpan;
    const cls = ['pr-st-bar12', w.current ? 'is-current' : '', w.partial ? 'is-partial' : '', hatched && !w.current ? 'is-long' : '', has ? '' : 'is-missing', w.sparse ? 'is-gap' : ''].filter(Boolean).join(' ');
    const showLabel = w.current || (weeks.length - 1 - i) % 2 === 0;
    return `<li class="${cls}" title="${e((w.label || '') + (has ? ': ' + w.valueText : (w.sparse ? ': too few readings' : ': not captured')))}">`
      + '<span class="pr-st-barv"></span>'
      + `<span class="pr-st-barcol">${has ? `<i style="height:${_n(w.heightPct)}%"></i>` : '<i class="pr-st-stub"></i>'}`
      + (w.current && has ? `<span class="pr-st-barlab n" style="bottom:${_n(labBottom(w))}%">${e(w.valueText || '')}</span>` : '') + '</span>'
      + `<span class="pr-st-barx">${showLabel ? _nb(w.endText || '') : ''}</span></li>`;
  }).join('');
  const stateMod = ['spike', 'usual', 'quiet'].includes(s.state) ? s.state : 'none';
  return '<div class="pr-safe pr-st pr-st-spike">'
    + `<div class="pr-st-top">${_head(s.headline || 'Weekly streams')}${_info(s.info)}</div>`
    + '<div class="pr-st-spikebody">'
    + '<div class="pr-st-spikehero">'
    + `<p class="pr-st-big n">${e(_has(hero.ratioText) ? hero.ratioText : DASH)}</p>`
    // ONE label under the ratio: "a usual week" already says a usual week, so
    // the state chip shows only when it adds a word (Spike, Quiet week, Not
    // enough weeks) or when there is no ratio to read.
    + (hero.unitText ? `<p class="pr-st-unit">${e(hero.unitText)}</p>` : '')
    + (stateMod === 'usual' && hero.unitText ? '' : `${_chip(s.stateText, 'is-state is-' + stateMod)}`)
    + `<p class="pr-st-spikeline n">${e(hero.gainText || '')}<span class="pr-st-soft"> · ${_nb(hero.weekText || '')}</span></p>`
    + `${_coverage(s.coverage)}</div>`
    + `<div class="pr-st-chart"><div class="pr-st-chartplot"><div class="pr-st-plane">${band}</div><ol class="pr-st-bars12" data-count="${weeks.length}">${bars}</ol></div></div>`
    + '</div></div>' + _foot(ctx, hero.label || '');
}

// ── 4 · stream-songs ────────────────────────────────────────────────────────

function _cover(r) {
  const src = typeof r.coverSrc === 'string' && SAFE_SRC.test(r.coverSrc) ? r.coverSrc : '';
  const initial = e(String(r.title || '?').trim().charAt(0).toUpperCase() || '?');
  return `<span class="pr-st-cover"><span class="pr-st-cover-tile" aria-hidden="true">${initial}</span>`
    + (src ? `<img src="${e(src)}" alt="" decoding="async">` : '') + '</span>';
}

function slideStreamSongs(s, ctx) {
  const rows = (Array.isArray(s.rows) ? s.rows : []).map((r) => {
    const chip = r.chip && r.chip.text
      ? `<span class="pr-st-chip is-${e(r.chip.kind || 'none')}${r.dir ? ' is-' + e(r.dir) : ''}">${_tri(r.dir)}${e(r.chip.text)}</span>` : '';
    const adds = r.playlistAdds ? `<span class="pr-st-chip is-soft" title="${e('through ' + (r.playlistAdds.through || ''))}">${e(r.playlistAdds.text || '')}</span>` : '';
    return '<li class="pr-st-song">'
      + _cover(r)
      + `<span class="pr-st-songname">${e(r.title || '')}</span>`
      + '<span class="pr-st-track" aria-hidden="true">'
      + `<i class="pr-st-fill" style="width:${_n(r.barPct)}%"></i>`
      + (r.tickPct != null ? `<i class="pr-st-tick" style="left:${_n(r.tickPct)}%"></i>` : '')
      + '</span>'
      + `<span class="pr-st-songval n">${e(_has(r.valueText) ? r.valueText : DASH)}</span>`
      + `<span class="pr-st-songchips">${chip}${adds}</span></li>`;
  }).join('');
  return '<div class="pr-safe pr-st pr-st-songs">'
    + `<div class="pr-st-top">${_head(s.headline || 'Songs against their own baseline')}${_info(s.info)}</div>`
    + `<p class="pr-st-key"><i class="pr-st-keyfill" aria-hidden="true"></i>${e(s.weekText || 'latest week')}<i class="pr-st-keytick" aria-hidden="true"></i>its own usual week</p>`
    + `<ol class="pr-st-songlist" data-count="${(s.rows || []).length}">${rows}</ol>`
    + (s.of > s.shown ? `<p class="pr-st-more">${e(`${s.shown} of ${s.of} songs, by gain`)}</p>` : '')
    + '</div>' + _foot(ctx, s.weekText || '');
}

export const SLIDES = Object.freeze({
  'stream-total': slideStreamTotal,
  'stream-cumulative': slideStreamCumulative,
  'stream-weekly-spike': slideStreamSpike,
  'stream-songs': slideStreamSongs,
});

export default SLIDES;
