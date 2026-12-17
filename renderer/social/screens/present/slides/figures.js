// screens/present/slides/figures.js — Best post, The week ("Moved more than
// usual") and the All-artists roster, figure-first (deck-17 P2).
//
// Pure HTML strings. Nothing is computed here: every figure, window, bar and
// marker position is a field electron/v2/report/deck.js (or the roster model,
// screens/present/model.js) wrote; this file only lays them out and escapes
// them. Logos and colour carry the platform; sentences live behind the info
// mark (a tooltip on hover or focus), never in a paragraph on the stage.
// Styles: styles/31-present-figures.css.
//
// NO top-level await anywhere in this module graph (it would delay the module
// graph past DOMContentLoaded and boot a blank app).

import { escapeHtml, sentenceCap } from '../../../lib.js';
import { platformLogo } from '../../../components/figure-kit.js';
import { icon } from '../../../icons.js';

const e = escapeHtml;

const SAFE_SRC = /^(data:image\/|sa-cover:)/i;
const _MONTH_DAY = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d)/g;
const _nb = (t) => e(String(t == null ? '' : t)).replace(_MONTH_DAY, '$1 $2');

// ── shared parts ────────────────────────────────────────────────────────────

function _head(text) {
  return text ? `<h2 class="pr-headline">${_nb(text)}</h2>` : '';
}

function _foot(ctx, extra = '') {
  const prov = [ctx.artistName, ctx.weekText, extra].filter(Boolean).join(' · ');
  return `<footer class="pr-foot"><span class="pr-prov">${e(prov)}</span>`
    + `<span class="pr-count">${e(ctx.countText || '')}</span></footer>`;
}

function _tri(dir) {
  if (dir !== 'up' && dir !== 'down') return '';
  return `<svg class="pr-tri" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="${dir === 'up' ? 'M5 1.5 9 8.5H1z' : 'M5 8.5 9 1.5H1z'}"/></svg>`;
}

// Drop the words a caption repeats from its card label, even when the
// separator differs ("TikTok followers · @h" vs "TikTok followers on @h · as
// of Oct 5"), so the info mark does not say the label twice (design-17 U16).
function _unlabel(line, label) {
  const l = String(line || '');
  const words = String(label || '').toLowerCase().split(/[\s·,:;]+/).filter(Boolean);
  if (!words.length) return l;
  let rest = l;
  for (const w of words) {
    const m = rest.match(/^[\s·,:;-]*(?:on\s+)?(\S+)/i);
    if (!m || m[1].toLowerCase().replace(/[·,:;]+$/, '') !== w) return l;
    rest = rest.slice(m[0].length);
  }
  rest = rest.replace(/^[\s·,:;-]*(?:on\s+)?/i, '').replace(/^[\s·,:;-]+/, '').trim();
  return rest ? sentenceCap(rest) : l;
}

function _pf(platform) {
  return e(String(platform || '').toLowerCase().replace(/[^a-z0-9]/g, ''));
}

/** The info mark: every sentence of honesty lives here, one tooltip. */
function _info(lines, { align = 'right' } = {}) {
  const list = (Array.isArray(lines) ? lines : [lines]).map((t) => String(t == null ? '' : t).trim()).filter(Boolean);
  if (!list.length) return '';
  // One sentence per line; a line without its own stop gets one, so the
  // spoken label never runs two lines together ("…earlier A usual week…").
  const label = list.map((t) => (/[.!?:)]$/.test(t) ? t : t + '.')).join(' ');
  return `<span class="p2-info" data-align="${e(align)}" tabindex="0" role="note" aria-label="${e(label)}">ⓘ`
    + `<span class="p2-tip">${list.map((t) => `<span>${_nb(t)}</span>`).join('')}</span></span>`;
}

function _chip(text, kind) {
  return text ? `<span class="p2-chip"${kind ? ` data-k="${e(kind)}"` : ''}>${_nb(text)}</span>` : '';
}

/** The usual-range marker: a shaded band, a zero tick and a dot for this week. */
function _marker(m) {
  if (!m || typeof m.atPct !== 'number') return '';
  const n = (v) => (typeof v === 'number' && Number.isFinite(v) ? Math.round(v * 10) / 10 : 0);
  return `<span class="p2-mk" data-verdict="${e(m.verdict || 'within')}" role="img" aria-label="${e((m.verdictText || '') + (m.rangeText ? '. ' + m.rangeText : ''))}">`
    + (Array.isArray(m.bands) ? m.bands : [{ fromPct: m.fromPct, toPct: m.toPct }])
      .map((b) => `<i class="p2-mk-band" style="--from:${n(b.fromPct)};--to:${n(b.toPct)}"></i>`).join('')
    + `<i class="p2-mk-zero" style="--at:${n(m.zeroPct)}"></i>`
    + `<i class="p2-mk-dot" style="--at:${n(m.atPct)}"></i></span>`;
}

// ── a figure card (The week and the roster share it) ─────────────────────────

/**
 * One measure: logo, name, the change as the hero, the reading, the window it
 * is over, and where it sits against the usual week. `t` is a week tile
 * (deck.js slideWeek) or an overview tile (model.js ownTile); both carry the
 * same fields for the same measure.
 */
function _card(t, { compact = false, info = [] } = {}) {
  if (!t || t.state === 'missing') {
    return `<div class="p2-card is-quiet${compact ? ' is-compact' : ''}" data-pf="${_pf(t && t.platform)}">`
      + `<div class="p2-card-top"><span class="p2-logo">${platformLogo(t && t.platform, compact ? 22 : 30)}</span>`
      + `<span class="p2-card-label">${e((t && t.label) || '')}</span></div>`
      + `<p class="p2-quiet">${e((t && t.subText) || 'Not captured')}</p></div>`;
  }
  const dir = t.dir || (t.delta && t.delta.dir) || null;
  const comparable = dir === 'up' || dir === 'down' || dir === 'flat';
  const pct = t.state ? t.pctText : (t.pctText || (t.delta && t.delta.head) || '');
  const hero = comparable
    ? `<p class="p2-pct n${t.underTenth ? ' is-under' : ''}" data-dir="${e(dir)}">${_tri(dir)}<span>${e(pct || '')}</span></p>`
    : `<p class="p2-pct is-words">${e(t.pctText || (t.delta && t.delta.text) || 'Not enough history yet')}</p>`;
  const windowText = t.windowText || null;
  const marker = comparable ? t.marker || null : null;
  const tipLines = [
    ...(info || []),
    marker && marker.rangeText ? marker.rangeText : null,
  ];
  return `<div class="p2-card${compact ? ' is-compact' : ''}" data-pf="${_pf(t.platform)}" data-dir="${e(dir || 'none')}">`
    + '<div class="p2-card-top">'
    + `<span class="p2-logo">${platformLogo(t.platform, compact ? 22 : 30)}</span>`
    + `<span class="p2-card-label">${e(compact ? String(t.label || '').split(' \u00b7 ')[0] : (t.label || ''))}</span>`
    + _info(tipLines)
    + '</div>'
    + hero
    + '<p class="p2-reading">'
    + (t.valueText ? `<span class="p2-val n">${e(t.valueText)}</span>` : '')
    + (windowText ? `<span class="p2-win">${e(windowText)}</span>` : '')
    + '</p>'
    + (marker ? `<div class="p2-usual">${_marker(marker)}${_chip(marker.verdictText, marker.verdict)}</div>` : '')
    + '</div>';
}

// ── The week: "Moved more than usual" ────────────────────────────────────────

function _movers(s) {
  // Only a mover above or below its usual range, with its figure, sits under
  // "Moved more than usual"; with none, the stage says so calmly.
  const list = (Array.isArray(s.movers) ? s.movers : [])
    .filter((m) => m && m.pctText && (m.verdict === 'above' || m.verdict === 'below'));
  if (!list.length) return `<p class="p2-calm">${e(s.calmText || 'Nothing moved outside the usual range')}</p>`;
  return '<ul class="p2-movers" aria-label="Moved more than usual">'
    + list.map((m) => {
      const num = m.pctText
        ? `<span class="p2-mover-pct n" data-dir="${e(m.dir || '')}">${_tri(m.dir)}${e(m.pctText)}</span>`
          + (m.windowText ? `<span class="p2-mover-win">${e(m.windowText)}</span>` : '') : '';
      const mark = _chip(m.verdictText, m.verdict);
      return `<li class="p2-mover" data-pf="${_pf(m.platform)}" title="${e(m.label || '')}">`
        + `<span class="p2-logo">${platformLogo(m.platform, 22)}</span><span class="p2-mover-name">${e(m.label || '')}</span>${num}${mark}</li>`;
    }).join('')
    + (s.moversMore ? `<li class="p2-mover is-more">+${e(String(s.moversMore))} more</li>` : '')
    + '</ul>';
}

function _statusGlyph(status) {
  return status === 'complete'
    ? '<svg class="pr-glyph" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.5 5 9l4.5-6" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>'
    : '<svg class="pr-glyph" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.2" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
}

function slideWeek(s, ctx) {
  const tiles = Array.isArray(s.tiles) ? s.tiles : [];
  const cards = tiles.map((t) => _card(t, {
    info: [_unlabel(t.passportLine, t.label), t.delta && t.delta.text ? t.delta.text : null],
  })).join('');
  const cov = s.coverage
    ? `<p class="p2-cov" data-status="${e(s.coverage.status)}">${_statusGlyph(s.coverage.status)}<span>${e(s.coverage.chip || '')}</span>`
      + _info([s.coverage.text, s.lanesLine, ...(s.missingTiles || [])], { align: 'left' }) + '</p>'
    : '';
  return '<div class="pr-safe p2-week">'
    + _head(s.headline)
    + _movers(s)
    + (tiles.length ? '<p class="p2-kicker">Key figures</p>' : '')
    + `<div class="p2-cards" data-count="${tiles.length}">${cards}</div>`
    + cov
    + '</div>' + _foot(ctx);
}

// ── All artists (the roster overview) ────────────────────────────────────────

function slideRoster(s, ctx) {
  const ov = s.overview || { rows: [], spansLine: null };
  const rows = (ov.rows || []).map((r) => {
    const tiles = (r.tiles || []);
    const body = tiles.length
      ? `<div class="p2-rcards">${tiles.map((t) => _card(t, { compact: true, info: [t.deltaText] })).join('')}</div>`
      : `<p class="p2-quiet">${e(r.why || 'No slides for this artist this week.')}</p>`;
    return '<section class="p2-rrow">'
      + '<header class="p2-rhead">'
      + `<h3 class="p2-rname">${e(r.name)}</h3>`
      + (r.weekText ? `<span class="p2-rweek">${_nb(r.weekText)}</span>` : '')
      + _chip(r.unusualChip, 'unusual')
      + _info([r.closing], { align: 'left' })
      + '</header>'
      + body
      + '</section>';
  }).join('');
  return '<div class="pr-safe p2-roster">'
    + '<div class="p2-roster-top">'
    + _head('All artists')
    + (ov.spansLine ? `<span class="p2-weeks">${_chip('Weeks differ')}${_info([ov.spansLine], { align: 'left' })}</span>` : '')
    + '</div>'
    + `<div class="p2-rrows" data-count="${(ov.rows || []).length}">${rows}</div>`
    + '</div>' + _foot({ ...ctx, artistName: '', weekText: '' });
}

// ── Best post ────────────────────────────────────────────────────────────────

const GLYPH = { reel: 'film', video: 'play' };

function _thumb(p, showWords = false) {
  const src = p && typeof p.coverSrc === 'string' && SAFE_SRC.test(p.coverSrc) ? p.coverSrc : '';
  const kind = e((p && p.typeKind) || 'unknown');
  const glyph = GLYPH[p && p.typeKind] ? `<span class="bp-type" title="${e((p && p.typeWord) || '')}">${icon(GLYPH[p.typeKind], { size: 18 })}</span>` : '';
  return `<div class="bp-thumb" data-kind="${kind}" data-pf="${_pf(p && p.basePlatform)}" data-cover="${src ? 'on' : 'off'}">`
    + '<span class="bp-fallback">'
    + `<span class="bp-fallback-logo">${platformLogo(p && p.platform, 56)}</span>`
    + (showWords && p && p.captionLead ? `<span class="bp-fallback-words">${e(p.captionLead)}</span>` : '')
    + '</span>'
    + (src ? `<img class="bp-img" src="${e(src)}" alt="" decoding="async">` : '')
    + (src ? `<span class="bp-badge">${platformLogo(p && p.platform, 22)}</span>` : '')
    + glyph
    + '</div>';
}

/** The hero metric against the usual: two bars from zero, labels in their own columns. */
function _barPair(b) {
  if (!b || !Array.isArray(b.rows) || !b.rows.length) return '';
  const rows = b.rows.map((r) => `<div class="bp-row" data-k="${e(r.key)}">`
    + `<span class="bp-row-label">${e(r.label)}</span>`
    + `<span class="bp-track"><i class="bp-bar" style="width:${r.pct}%"></i></span>`
    + `<span class="bp-row-val n">${e(r.valueText)}</span></div>`).join('');
  return `<div class="bp-pair" role="img" aria-label="${e(b.rows.map((r) => r.label + ' ' + r.valueText).join('; '))}">${rows}</div>`;
}

function slideBestPost(s, ctx) {
  const post = (Array.isArray(s.posts) && s.posts[0]) || s.post || null;
  return '<div class="pr-safe bp">'
    + '<div class="bp-top">' + _head(s.headline || 'Best post') + _info(s.infoLines || [s.rule]) + '</div>'
    + '<div class="bp-grid">'
    + _thumb(post, !s.caption)
    + '<div class="bp-main">'
    + `<p class="bp-kicker"><span class="p2-logo">${platformLogo(post && post.platform, 26)}</span><span>${_nb(s.kickerText || s.reference || '')}</span>`
    + (s.ageText ? _chip(s.ageText) : '') + '</p>'
    + '<p class="bp-hero-row">'
    + `<span class="bp-hero n">${e(s.heroText || '—')}</span>`
    + `<span class="bp-unit">${e(s.unitWord || '')}</span>`
    + (s.ratioBig ? `<span class="bp-ratio n">${e(s.ratioBig)}<span> usual</span></span>` : '')
    + '</p>'
    + _barPair(s.bars)
    + (s.caption ? `<p class="bp-cap">“${e(s.caption)}”</p>` : '')
    + '</div>'
    + '</div>'
    + '</div>' + _foot(ctx);
}

export const SLIDES = Object.freeze({
  'best-post': slideBestPost,
  week: slideWeek,
  roster: slideRoster,
});

export default SLIDES;
