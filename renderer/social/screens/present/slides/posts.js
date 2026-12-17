// screens/present/slides/posts.js — the SOCIAL POSTS slides of the weekly deck
// in the team's meeting order (docs/v5-redesign/DECK-MEETING-ORDER-17.md,
// items 6 to 8): posts-recent, post-history, post-comments.
//
// Pure HTML strings. Nothing is computed here: every figure, delta, date and
// line position is a field electron/v2/report/deck-posts.js wrote; this file
// lays them out on the 16:9 stage and escapes them. Styles: 31-present-posts.css.
//
// THUMBNAILS. `coverSrc` is the warmed sa-cover:// reference the adapter
// attaches (adapter.js warmDeckCovers). A raw CDN `coverUrl` is never put in an
// <img>. A post with no `coverSrc` draws a logo tile in its platform hue with
// the caption's first words: never a blank image, never a broken one. The tile
// always sits under the <img>, so a cover that fails to load shows the tile.

import { escapeHtml } from '../../../lib.js';
import { icon } from '../../../icons.js';
import { platformLogo } from '../../../components/figure-kit.js';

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

const PHOTO_GLYPH = '<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" '
  + 'stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="4" width="18" height="16" rx="2"/>'
  + '<circle cx="9" cy="10" r="1.6"/><path d="m21 16-5-5-8 8"/></svg>';

function _typeGlyph(kind) {
  if (kind === 'reel') return icon('film', { size: 16 });
  if (kind === 'video') return icon('play', { size: 16 });
  if (kind === 'photo') return PHOTO_GLYPH;
  return '';
}

function _pf(p) { return e(String((p && p.basePlatform) || '').toLowerCase().replace(/[^a-z0-9]/g, '')); }

/** The thumbnail: image over a logo tile. `size` is 'tile' | 'small'. */
function _thumb(p, size = 'tile') {
  const src = p && typeof p.coverSrc === 'string' && SAFE_SRC.test(p.coverSrc) ? p.coverSrc : '';
  const kind = e((p && p.typeKind) || 'unknown');
  const fallback = '<span class="pp-fallback">'
    + `<span class="pp-fallback-logo">${platformLogo(p && p.platform, 28)}</span>`
    + (size === 'tile' && p && p.captionLead ? `<span class="pp-fallback-words">${e(p.captionLead)}</span>` : '')
    + '</span>';
  const img = src ? `<img class="pp-img" src="${e(src)}" alt="" decoding="async">` : '';
  const badge = src ? `<span class="pp-badge pp-badge--logo">${platformLogo(p && p.platform, 18)}</span>` : '';
  const glyph = _typeGlyph(p && p.typeKind);
  const type = glyph ? `<span class="pp-badge pp-badge--type" title="${e((p && p.typeWord) || '')}">${glyph}</span>` : '';
  return `<div class="pp-thumb pp-thumb--${size}" data-kind="${kind}" data-pf="${_pf(p)}" data-cover="${src ? 'on' : 'off'}">`
    + fallback + img + badge + (size === 'tile' ? type : '') + '</div>';
}

function _chip(text, dir) {
  return text ? `<span class="pp-chip" data-dir="${e(dir || 'none')}">${e(text)}</span>` : '';
}

const METRIC_ICON = { views: 'eye', likes: 'heart', comments: 'message-square' };

// ── posts-recent ────────────────────────────────────────────────────────────

function _metricRow(f) {
  const said = f.label + ' ' + (f.exactText || f.valueText)
    + (f.deltaText ? ', ' + (f.deltaDir === 'up' ? 'up ' : 'down ') + f.deltaText.replace(/^[+−]/, '') + ' ' + (f.sinceText || '') : '');
  return `<li class="pp-metric" data-k="${e(f.key)}" aria-label="${e(said.trim())}" title="${e(f.exactText || '')}">`
    + `<span class="pp-mi">${icon(METRIC_ICON[f.key] || 'eye', { size: 16 })}</span>`
    + `<span class="pp-mv n">${e(f.valueText || '')}</span>`
    + _chip(f.deltaText, f.deltaDir)
    + '</li>';
}

function _tile(p) {
  const hasDelta = (p.figures || []).some((f) => f.deltaText);
  const meta = [p.publishedText, p.typeWord].filter(Boolean).join(' · ');
  const body = p.notCaptured
    ? '<p class="pp-notcap"><span class="pp-notcap-logo">' + platformLogo(p.platform, 16) + '</span><span>not captured</span></p>'
    : `<ul class="pp-metrics">${(p.figures || []).map(_metricRow).join('')}</ul>`;
  return `<article class="pp-tile" data-pf="${_pf(p)}" data-post="${e(p.postId)}">`
    + _thumb(p, 'tile')
    + '<div class="pp-info">'
    + `<p class="pp-meta">${_nb(meta)}</p>`
    + (p.caption ? `<p class="pp-cap">${e(p.caption)}</p>` : '')
    + body
    + (hasDelta && p.sinceText ? `<p class="pp-since">${_nb(p.sinceText)}</p>` : (p.asOfText ? `<p class="pp-since">${_nb(p.asOfText)}</p>` : ''))
    + '</div></article>';
}

function slidePostsRecent(s, ctx) {
  const posts = Array.isArray(s.posts) ? s.posts : [];
  const rows = posts.length <= 3 ? 1 : 2;
  return '<div class="pr-safe pp-recent">'
    + _head(s.headline || s.title)
    + (s.moreCount ? `<p class="pr-sub">${e('+' + s.moreCount + (s.moreCount === 1 ? ' more post' : ' more posts') + ' in the window')}</p>` : '')
    + `<div class="pp-grid" data-rows="${rows}" data-count="${posts.length}">${posts.map(_tile).join('')}</div>`
    + '</div>' + _foot(ctx);
}

// ── post-history ────────────────────────────────────────────────────────────

const PLOT_X0 = 3;
const PLOT_W = 94;
const PLOT_Y0 = 10;
const PLOT_H = 80;
function _px(fx) { return Math.round((PLOT_X0 + Number(fx) * PLOT_W) * 100) / 100; }
function _py(fy) { return Math.round((PLOT_Y0 + (1 - Number(fy)) * PLOT_H) * 100) / 100; }

function _plot(ser) {
  const lines = (ser.runs || []).map((run) => {
    if (run.length < 2) return '';
    return `<polyline class="pp-line" points="${run.map((pt) => _px(pt.fx) + ',' + _py(pt.fy)).join(' ')}"/>`;
  }).join('');
  const pts = ser.points || [];
  const dots = pts.map((pt, i) => pt.dot === false ? '' : `<i class="pp-dot${i === pts.length - 1 ? ' pp-dot--now' : ''}" style="left:${_px(pt.fx)}%;top:${_py(pt.fy)}%"></i>`).join('');
  return '<div class="pp-plot">'
    + `<svg class="pp-svg" viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false"><line class="pp-base" x1="0" y1="${PLOT_Y0 + PLOT_H}" x2="100" y2="${PLOT_Y0 + PLOT_H}"/>${lines}</svg>`
    + dots + '</div>';
}

function _series(ser, post) {
  const was = ser.was || {};
  const stale = ser.lastDayText && post.lastDayText && ser.lastDayText !== post.lastDayText;
  return `<section class="pp-ser" data-k="${e(ser.key)}" aria-label="${e(ser.label + ' ' + (ser.hero.exactText || ser.hero.valueText) + ', ' + (was.text || ''))}">`
    + '<div class="pp-ser-top">'
    + `<span class="pp-ser-label">${icon(METRIC_ICON[ser.key] || 'eye', { size: 16 })}<span>${e(ser.label)}</span></span>`
    + `<span class="pp-hero n" title="${e(ser.hero.exactText || '')}">${e(ser.hero.valueText || '')}</span>`
    + (stale ? `<span class="pp-asof">${_nb('as of ' + ser.lastDayText)}</span>` : '')
    + '</div>'
    + `<p class="pp-was">${_nb(was.text || '')}${_chip(ser.deltaText, ser.deltaDir)}</p>`
    + _plot(ser)
    + `<p class="pp-axis"><span>${_nb(post.firstDayText || '')}</span><span>${_nb(post.lastDayText || '')}</span></p>`
    + '</section>';
}

function _histCard(p) {
  const meta = [p.publishedText, p.typeWord].filter(Boolean).join(' · ');
  return `<article class="pp-hcard" data-pf="${_pf(p)}" data-post="${e(p.postId)}">`
    + '<header class="pp-hhead">'
    + _thumb(p, 'small')
    + '<div class="pp-hmeta">'
    + `<p class="pp-meta">${_nb(meta)}</p>`
    + (p.caption ? `<p class="pp-cap pp-cap--one">${e(p.caption)}</p>` : '')
    + '</div></header>'
    + (p.series || []).map((ser) => _series(ser, p)).join('')
    + '</article>';
}

function slidePostHistory(s, ctx) {
  const posts = Array.isArray(s.posts) ? s.posts : [];
  return '<div class="pr-safe pp-history">'
    + _head(s.headline || s.title)
    + `<div class="pp-hgrid" data-count="${posts.length}">${posts.map(_histCard).join('')}</div>`
    + '</div>' + _foot(ctx);
}

// ── post-comments ───────────────────────────────────────────────────────────

function _quote(c) {
  const post = c.post || {};
  const ref = { ...post, platform: c.platform, basePlatform: c.basePlatform, coverSrc: c.coverSrc || post.coverSrc };
  return `<figure class="pp-quote" data-pf="${_pf(c)}" data-comment="${e(c.commentId)}">`
    + '<div class="pp-quote-top">'
    + `<span class="pp-qlogo">${platformLogo(c.platform, 20)}</span>`
    + `<span class="pp-likes" title="${e(c.likes)}">${icon('heart', { size: 16 })}<span class="n">${e(c.likesText || '')}</span></span>`
    + '</div>'
    + `<blockquote class="pp-text">${e(c.text || '')}</blockquote>`
    + '<figcaption class="pp-qfoot">'
    + _thumb(ref, 'small')
    + '<span class="pp-qwho">'
    + (c.author ? `<span class="pp-author">${e(c.author)}</span>` : '')
    + `<span class="pp-qon">${_nb([c.postedText, post.caption ? 'on “' + post.caption + '”' : ''].filter(Boolean).join(' · '))}</span>`
    + '</span></figcaption></figure>';
}

function slidePostComments(s, ctx) {
  const list = Array.isArray(s.comments) ? s.comments : [];
  return '<div class="pr-safe pp-comments">'
    + _head(s.headline || s.title)
    + `<div class="pp-qgrid" data-count="${list.length}">${list.map(_quote).join('')}</div>`
    + '</div>' + _foot(ctx);
}

export const SLIDES = Object.freeze({
  'posts-recent': slidePostsRecent,
  'post-history': slidePostHistory,
  'post-comments': slidePostComments,
});

export default SLIDES;
