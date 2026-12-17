// screens/present/view.js — the Present stage (DESIGN-1.6 §5.7).
//
// 2026-09-25 optimize-16 w2b2 (u28). Pure HTML strings: no window.api, no
// await, no value computed. Every figure, date, delta and sentence printed
// here is a field the deck serializer wrote (electron/v2/report/deck.js); this
// file only lays them out on a 16:9 stage and escapes them. (The Followers
// slides' weekly bars and their words come from components/stage-chart.js
// weeklyForAccount, 2026-09-27 optimize-16 w2c.)
//
// THE STAGE. Letterboxed 16:9 (`.pr-frame`), every size in stage-height units
// (`--pr-sh`, 30-present.css), safe area 5.6% top/bottom and 4.2% sides. Type
// scale in % of stage height: hero 14 · display (name) 13 · tile 9 · panel 4.6
// · headline 5.3 (two lines max, balanced) · delta 3.5 / end labels 4.1 ·
// floor 2.7 for everything that defines a mark · 2.1 only for provenance and
// the slide count. Stage Dark / Stage Light tokens, remembered per output
// display (theme.js). NO glass, NO backdrop blur, no fills under 30%, no
// gradients, no legends.
//
// MOTION (30-present.css, on the five speeds): a dissolve (out --dur, in
// --dur-slow after a --dur-micro offset), then ONE build per slide on
// Streaming trend and Followers: this week's segment draws in over
// --dur-chart after the dissolve settles; the end dot and its label arrive as
// it ends. Reduce Motion: a --dur-fast crossfade and no builds. The JS mirror
// is presentTimings() in handlers.js. Thumbnails,
// the Rehearse sorter and the speaker sheet always show the resting state.

import { escapeHtml, sentenceCap } from '../../lib.js';
import { icon } from '../../icons.js';
import { stageLine, stageBars, stageWeekly, weeklyForAccount } from '../../components/stage-chart.js';
import { weeklyMode } from '../../components/weekly-bars.js';
import { pillPosition, hasBuild } from './model.js';
import { SLIDES as STREAMING_SLIDES } from './slides/streaming.js';
import { SLIDES as POSTS_SLIDES } from './slides/posts.js';
import { SLIDES as FOLLOWERS_SLIDES } from './slides/followers.js';
import { SLIDES as FIGURE_SLIDES } from './slides/figures.js';

const e = escapeHtml;

// Typography only: a month and its day never break across lines on stage.
const _MONTH_DAY = /\b(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec) (\d)/g;
function _nb(text) {
  return e(String(text == null ? '' : text)).replace(_MONTH_DAY, '$1\u00a0$2');
}


// ── small parts ─────────────────────────────────────────────────────────────

function _tri(dir) {
  if (dir !== 'up' && dir !== 'down') return '';
  // Direction triangle at 0.55 cap height, in --pr-ink-2 (never the only
  // signal: the word "Up"/"Down" follows it).
  return `<svg class="pr-tri" viewBox="0 0 10 10" aria-hidden="true" focusable="false"><path d="${dir === 'up' ? 'M5 1.5 9 8.5H1z' : 'M5 8.5 9 1.5H1z'}"/></svg>`;
}

/**
 * _delta(d, cls, mode) — the serializer's delta words, never recomputed.
 *   'line'  the one-line form ("▲ Up 362 (16.5%) since Sep 12 · 8 days earlier")
 *   'split' head on one line, its basis beneath ("since Sep 12 · 8 days earlier")
 *   'span'  head plus the span ("over 8 days") when the date is in the headline
 *   'head'  head only (the basis is printed once elsewhere on the slide)
 */
function _delta(d, cls = 'pr-delta', mode = 'line') {
  if (!d || !(d.text || d.head)) return '';
  const head = d.head || d.text;
  let main = d.text || head;
  let sub = '';
  if (mode === 'split') { main = head; sub = d.basis || ''; }
  else if (mode === 'span') { main = d.span && d.dir ? head + ' ' + d.span : (d.text || head); }
  else if (mode === 'head') { main = head; }
  return `<p class="${cls}" data-dir="${e(d.dir || 'none')}">${_tri(d.dir)}<span>${_nb(main)}</span></p>`
    + (sub ? `<p class="pr-delta-basis">${_nb(sub)}</p>` : '');
}

function _foot(ctx, extra = '') {
  const prov = [ctx.artistName, ctx.weekText, extra].filter(Boolean).join(' · ');
  return `<footer class="pr-foot"><span class="pr-prov">${e(prov)}</span>`
    + `<span class="pr-count">${e(ctx.countText || '')}</span></footer>`;
}

// A long headline keeps its lead clause as the one-line title; the rest (the
// serializer's own words, unchanged) moves to the slide's meta line.
function _splitHead(text, { colon = false } = {}) {
  const t = String(text || '');
  const cap = sentenceCap;
  if (colon) {
    const c = t.indexOf(': ');
    if (t.length > 40 && c >= 8) return { title: t.slice(0, c), detail: cap(t.slice(c + 2)) };
  }
  const i = t.indexOf(', ');
  if (t.length <= 56 || i < 12) return { title: t, detail: '' };
  return { title: t.slice(0, i), detail: cap(t.slice(i + 2)) };
}

// Drop leading ' · ' segments whose words the headline already says.
function _unhead(line, headline) {
  const h = String(headline || '').toLowerCase();
  const parts = String(line || '').split(' · ');
  while (parts.length > 1 && parts[0].toLowerCase().split(/[^a-z0-9]+/).filter(Boolean).every((w) => h.includes(w))) parts.shift();
  const out = parts.join(' · ');
  return sentenceCap(out);
}

// Drop a leading repeat of `lead` (a figure or a label) from a line, with its
// separator, so the same words are not printed twice on one slide.
function _unlead(line, lead) {
  const l = String(line || ''); const k = String(lead || '').trim();
  if (!k || !l.toLowerCase().startsWith(k.toLowerCase())) return l;
  const rest = l.slice(k.length).replace(/^\s*(?:[·\u00b7;:,-]|\bstreams\b|\bplays\b|\bviews\b)?\s*/i, '').trim();
  return rest ? sentenceCap(rest) : l;
}

function _head(text, cls = 'pr-headline') {
  return text ? `<h2 class="${cls}">${_nb(text)}</h2>` : '';
}

// ── slides ──────────────────────────────────────────────────────────────────

function slideCover(s, ctx) {
  return `<div class="pr-safe pr-cover">`
    + `<p class="pr-kicker">${e([ctx.orgName, s.kicker].filter(Boolean).join(' · '))}</p>`
    + '<i class="pr-accent-rule" aria-hidden="true"></i>'
    + `<h1 class="pr-display">${e(s.artistName)}</h1>`
    + (s.periodText ? `<p class="pr-period">${e(s.periodText)}</p>` : '')
    + (s.sourcesLine ? `<p class="pr-line-floor${s.stale ? ' is-stale' : ''}">${e(s.sourcesLine)}</p>` : '')
    + '</div>' + _foot({ ...ctx, artistName: '', weekText: '' });
}

function _statusGlyph(status) {
  // A status glyph beside the coverage line: a filled check when complete, an
  // open circle when something is missing (shape plus the words, never colour
  // alone).
  return status === 'complete'
    ? '<svg class="pr-glyph" viewBox="0 0 12 12" aria-hidden="true"><path d="M2.5 6.5 5 9l4.5-6" fill="none" stroke="currentColor" stroke-width="1.6"/></svg>'
    : '<svg class="pr-glyph" viewBox="0 0 12 12" aria-hidden="true"><circle cx="6" cy="6" r="4.2" fill="none" stroke="currentColor" stroke-width="1.4"/></svg>';
}

function slideStreaming(s, ctx) {
  // "New streams between readings" is the same on most rows: print it once
  // for the slide and keep a row's own status only when it differs.
  const counts = new Map();
  (s.rows || []).forEach((r) => counts.set(r.statusText, (counts.get(r.statusText) || 0) + 1));
  let common = ''; let best = 1;
  counts.forEach((n, t) => { if (n > best) { best = n; common = t; } });
  const rows = (s.rows || []).map((r) => `<div class="pr-stream-platform" data-dir="${e(r.dir)}">
    <h3>${e(r.name)}</h3><p class="pr-stream-value n">${e(r.valueText)}</p>
    <p class="pr-stream-basis">${e(r.basisText)}</p>${r.statusText && r.statusText !== common ? `<p class="pr-stream-status">${e(r.statusText)}</p>` : ''}
  </div>`).join('');
  const h = _splitHead(s.headline);
  return `<div class="pr-safe pr-streaming">${_head(h.title)}`
    + (h.detail ? `<p class="pr-sub pr-meta">${_nb(h.detail)}</p>` : '')
    + `<div class="pr-stream-platforms">${rows}</div>`
    + (common ? `<p class="pr-sub">${e(common)}</p>` : '')
    + (s.note ? `<p class="pr-fine">${e(s.note)}</p>` : '')
    + '</div>' + _foot(ctx);
}

// The start label sits on the side the line leaves away from: below the first
// point when the line climbs, above it when the line falls (kept inside the
// plot). stageLine only knows the vertical position, so this is placed here.
function _clearStart(html, points) {
  const pts = (points || []).filter((p) => p && typeof p.value === 'number');
  const m = /<span class="pr-axis pr-axis--start( is-below)?" style="left:([\d.]+)%;top:([\d.]+)%">/.exec(html || '');
  if (!m || pts.length < 2) return html;
  const y = Number(m[3]);
  const far = pts[Math.min(2, pts.length - 1)].value;
  const rising = far > pts[0].value;
  const below = rising ? y <= 70 : y < 30;
  return html.replace(m[0], `<span class="pr-axis pr-axis--start${below ? ' is-below' : ''}" style="left:${m[2]}%;top:${m[3]}%">`);
}

function slideTrend(s, ctx) {
  const chart = stageLine({
    points: s.points, buildFrom: s.buildFrom, build: ctx.build, platform: 'spotify',
    label: s.headline + '. ' + (s.rangeText || ''), endLabel: s.endLabel, startLabel: s.startLabel,
    gapLabels: (s.gaps || []).map((g) => g.text),
    marker: ctx.marker || null,
  });
  return '<div class="pr-safe pr-trend">'
    + _head(s.headline)
    + _delta(s.delta, 'pr-delta pr-delta--lead', 'span')
    + _clearStart(chart, s.points)
    + `<p class="pr-sub">${e(_unhead(s.unitLine || '', s.headline))}</p>`
    + '</div>' + _foot(ctx, s.rangeText || '');
}

function _rankRows(rows, { max = null, pf = '' } = {}) {
  const top = max != null ? max : Math.max(...rows.map((r) => (typeof r.value === 'number' ? Math.abs(r.value) : 0)), 1);
  return '<ol class="pr-rank">' + rows.map((r) => {
    const w = typeof r.value === 'number' && top > 0 ? Math.max(0.6, (Math.abs(r.value) / top) * 100) : 0;
    return `<li class="pr-rank-row" data-pf="${e(pf)}">`
      + `<span class="pr-rank-n n">${e(String(r.rank || ''))}</span>`
      + `<span class="pr-rank-name">${e(r.title || r.name || '')}`
      + (_unlead(r.basisText, r.valueText) ? `<span class="pr-rank-basis">${e(_unlead(r.basisText, r.valueText))}</span>` : '') + '</span>'
      + `<span class="pr-rank-bar" aria-hidden="true"><i style="width:${Math.round(w * 100) / 100}%"></i></span>`
      + `<span class="pr-rank-v n">${e(r.valueText || '—')}</span>`
      + '</li>';
  }).join('') + '</ol>';
}

function slideTopSongs(s, ctx) {
  const h = _splitHead(s.headline, { colon: true });
  return '<div class="pr-safe pr-list">'
    + _head(h.title)
    + (h.detail ? `<p class="pr-sub pr-meta">${_nb(h.detail)}</p>` : '')
    + _rankRows(s.rows || [], { pf: s.platform || '' })
    + `<p class="pr-sub">${e('Ranked by ' + (s.noun || 'streams gained'))}</p>`
    + (s.note ? `<p class="pr-fine">${e(s.note)}</p>` : '')
    + '</div>' + _foot(ctx);
}

function slideGeography(s, ctx) {
  return '<div class="pr-safe pr-list">'
    + _head(s.headline)
    + _rankRows(s.rows || [], { pf: s.platform || '' })
    + `<p class="pr-sub">${e([s.noun ? sentenceCap(s.noun) + ', ' + (s.windowText || '') : '', s.note].filter(Boolean).join(' · '))}</p>`
    + '</div>' + _foot(ctx, s.asOfText || '');
}

function slideComingUp(s, ctx) {
  const rows = (s.rows || []).map((r) => '<li class="pr-date-row">'
    + `<span class="pr-date n">${e(r.dayText || '')}</span>`
    + `<span class="pr-date-what"><span class="pr-date-kind">${e(r.kindWord || '')}</span><span class="pr-date-title">${e(r.title || '')}</span></span>`
    + '</li>').join('');
  return '<div class="pr-safe pr-coming">'
    + _head(s.headline || 'Coming up')
    + `<ol class="pr-dates" data-count="${(s.rows || []).length}">${rows}</ol>`
    + (s.caption ? `<p class="pr-sub">${e(s.caption)}</p>` : '')
    + '</div>' + _foot(ctx);
}

function slideRelease(s, ctx) {
  const panels = (s.services || []).slice(0, 6).map((svc) => '<div class="pr-svc" data-pf="' + e(svc.platform) + '">'
    + `<p class="pr-svc-name">${e(svc.name)}</p>`
    + stageBars({ bars: svc.bars, platform: svc.platform, label: svc.name + ': ' + (svc.lastText || ''), lastText: svc.lastValueText || '' })
    + `<p class="pr-svc-last">${e(svc.lastText || '')}</p>`
    + '</div>').join('');
  return '<div class="pr-safe pr-release">'
    + _head(s.headline)
    + `<p class="pr-sub">${e([s.dateText ? 'Released ' + s.dateText : '', s.daysSinceText].filter(Boolean).join(' · '))}</p>`
    + `<div class="pr-svcs" data-count="${(s.services || []).length}">${panels}</div>`
    + `<p class="pr-sub">${e([s.weeksText, s.note].filter(Boolean).join(' \u00b7 '))}</p>`
    + '</div>' + _foot(ctx);
}

// 2026-09-27 optimize-16 w2c: the Followers slides draw each account's
// weekly change by default (the owner's ruling; the running-total line when
// the 'followers' family is switched to it in the app). The weekly model and
// its words come from components/stage-chart.js weeklyForAccount (the chart
// kernel's weeklyChange over the stored readings the serializer already put
// on the account); this file only places them.
function _account(a, { hero = false, build = false, heroBasis = null, marker = null, mode = 'bars' } = {}) {
  if (!a) return '';
  const gapTexts = (a.gaps || []).map((g) => g.text).filter(Boolean);
  const wa = mode === 'bars' ? weeklyForAccount(a) : null;
  const wk = wa ? wa.model : null;
  const chartLabel = `${a.platformName} ${a.noun}${a.handle ? ' on ' + a.handle : ''}, 12 weeks${gapTexts.length ? '; ' + gapTexts.join('; ') : ''}`;
  const chart = wk
    ? stageWeekly({
      model: wk, build: hero && build, platform: a.platform, size: hero ? 'hero' : 'small',
      label: chartLabel.replace(', 12 weeks', ', change each week, 12 weeks') + '. ' + wa.heroText,
      endLabel: hero ? wa.endLabel : '',
      usualLabel: hero ? wa.usualLabel : '',
      gapLabels: hero ? wk.bars.filter((b) => b.state === 'gap').map((b) => _gapText(a, b)) : [],
      marker: hero ? marker : null,
      breakText: a.switchText || '',
    })
    : stageLine({
      points: a.points, buildFrom: hero && a.points && a.points.length >= 2 ? a.points.length - 2 : null,
      build: hero && build, platform: a.platform, size: hero ? 'hero' : 'small',
      label: chartLabel,
      endLabel: hero ? a.endLabel : '', startLabel: hero ? a.startLabel : '',
      gapLabels: hero ? gapTexts : [],
      breakAt: a.switchAt || null, breakText: a.switchText || '',
      marker: hero ? marker : null,
    });
  // A small panel is too narrow to hang a date label under its hatch, so its
  // gaps (and a measure switch) are named on their own 2.7% line beneath the
  // chart — every hatched span on the slide says its dates (§5.7).
  const saysSwitch = a.delta && /measure changed/i.test(String(a.delta.text || a.delta.head || ''));
  const smallFacts = hero ? [] : [...gapTexts, saysSwitch ? '' : (a.switchText || '')].filter(Boolean);
  // The hero's lead line: this week and the usual week in one sentence, the
  // serializer's basis ("since Sep 14 · 7 days earlier") beneath it.
  const heroLead = wk && hero
    ? `<p class="pr-delta pr-delta--lead" data-dir="${e((a.delta && a.delta.dir) || 'none')}">${_tri(a.delta && a.delta.dir)}<span>${_nb(wa.heroText)}</span></p>`
      + (a.delta && a.delta.basis ? `<p class="pr-delta-basis">${_nb(a.delta.basis)}</p>` : '')
    : null;
  return `<div class="pr-acct${hero ? ' pr-acct--hero' : ''}" data-pf="${e(a.platform || '')}">`
    + (hero ? '<div class="pr-acct-text">' : '')
    + `<p class="pr-acct-name"><span class="pr-acct-pf">${e(a.platformName)}</span> <span class="pr-acct-handle">${e(a.handle || '')}</span></p>`
    + `<p class="pr-acct-value n">${e(a.valueText || '—')} <span class="pr-acct-noun">${e(a.noun || '')}</span></p>`
    + (hero
      ? (heroLead != null ? heroLead : _delta(a.delta, 'pr-delta pr-delta--lead', 'split'))
      : _delta(a.delta, 'pr-delta pr-delta--small', a.delta && a.delta.basis && a.delta.basis !== heroBasis ? 'split' : 'head'))
    + (hero ? (a.hiddenNote ? `<p class="pr-acct-note">${e(a.hiddenNote)}</p>` : '') + '</div>' : '')
    + chart
    + (smallFacts.length ? `<p class="pr-acct-gaps">${_nb(smallFacts.join(' \u00b7 '))}</p>` : '')
    + (!hero && a.hiddenNote ? `<p class="pr-acct-note">${e(a.hiddenNote)}</p>` : '')
    + '</div>';
}

/** A gap's dates: the serializer's own label for that span when it has one. */
function _gapText(a, b) {
  const g = (a.gaps || []).find((x) => x.from === b.from && x.to === b.to);
  return g && g.text ? g.text : '';
}

function slideFollowers(s, ctx) {
  const heroBasis = s.hero && s.hero.delta ? s.hero.delta.basis : null;
  const mode = weeklyMode('followers');
  const others = (s.others || []).map((a) => _account(a, { heroBasis, mode })).join('');
  return '<div class="pr-safe pr-followers">'
    + _head(s.headline)
    + '<div class="pr-acct-grid" data-others="' + (s.others || []).length + '">'
    + _account(s.hero, { hero: true, build: ctx.build, marker: ctx.marker || null, mode })
    + (others ? `<div class="pr-acct-row">${others}</div>` : '')
    + '</div>'
    + (s.moreCount ? `<p class="pr-sub">${e(`${s.moreCount} more ${s.moreCount === 1 ? 'account' : 'accounts'} under this name in the app`)}</p>` : '')
    + '</div>' + _foot(ctx, s.windowText || '');
}

function slideSources(s, ctx) {
  const through = (s.throughGroups || []).map((g) => `<li><span class="pr-src-date">${_nb(g.throughText)}</span><span class="pr-src-name">${e((g.labels || []).join(', '))}</span></li>`).join('');
  const notes = (s.notes || []).map((t) => `<li><span class="pr-note-glyph" aria-hidden="true">!</span><span>${e(t)}</span></li>`).join('');
  const standing = (s.standing || []).map((t, i) => `<li><span class="pr-note-glyph pr-note-glyph--neutral" aria-hidden="true">${i === 0 ? '↔' : '≠'}</span><span>${e(t)}</span></li>`).join('');
  const skipped = (s.skipped || []).map((t) => `<li><span class="pr-note-glyph" aria-hidden="true">–</span><span>${e(t)}</span></li>`).join('');
  return '<div class="pr-safe pr-sources">'
    + _head('Sources and limits')
    + '<div class="pr-src-cols">'
    + '<div class="pr-src-col">'
    + (s.coverage ? `<p class="pr-sub pr-coverage" data-status="${e(s.coverage.status)}">${_statusGlyph(s.coverage.status)}<span>${e(s.coverage.text)}</span></p>` : '')
    + `<ul class="pr-src-list">${through}</ul>`
    + '</div>'
    + '<div class="pr-src-col">'
    + `<ul class="pr-notes">${standing}${notes}${skipped}</ul>`
    + '</div></div>'
    + '</div>' + _foot(ctx);
}

function slideDivider(s, ctx) {
  return '<div class="pr-safe pr-divider">'
    + `<p class="pr-kicker">${e(`Artist ${s.index} of ${s.total}`)}</p>`
    + `<h1 class="pr-display">${e(s.name)}</h1>`
    + `<p class="pr-period">${e([s.weekText, s.slideCount ? s.slideCount + ' slides' : ''].filter(Boolean).join(' · '))}</p>`
    + (s.sourcesLine ? `<p class="pr-line-floor">${e(s.sourcesLine)}</p>` : '')
    + '</div><i class="pr-accent-band" aria-hidden="true"></i>' + _foot({ ...ctx, artistName: '', weekText: '' });
}

function slideState(s, ctx) {
  const title = s.state === 'refused' ? 'Nothing to present this week'
    : (s.state === 'empty' ? 'No slides this week' : 'This week’s slides could not be prepared');
  return '<div class="pr-safe pr-state">'
    + `<h2 class="pr-headline">${e(title)}</h2>`
    + `<p class="pr-sub">${e(s.why || '')}</p>`
    + `<p class="pr-sub">${e(s.state === 'error' ? 'Press R to try again, or Esc to leave.' : 'Press Esc to leave.')}</p>`
    + '</div>' + _foot(ctx);
}

const SLIDES_BASE = {
  cover: slideCover,
  'streaming-platforms': slideStreaming,
  release: slideRelease,
  trend: slideTrend,
  'top-songs': slideTopSongs,
  followers: slideFollowers,
  geography: slideGeography,
  'coming-up': slideComingUp,
  sources: slideSources,
  divider: slideDivider,
  state: slideState,
};

// 1.7 deck-17: merge the meeting-order renderers (static imports: a top-level
// await would delay the module graph past DOMContentLoaded and boot a blank app).
for (const map of [STREAMING_SLIDES, POSTS_SLIDES, FOLLOWERS_SLIDES, FIGURE_SLIDES]) {
  for (const [kind, fn] of Object.entries(map || {})) {
    if (typeof fn === 'function' && !Object.prototype.hasOwnProperty.call(SLIDES_BASE, kind)) SLIDES_BASE[kind] = fn;
  }
}
const SLIDES = Object.freeze(SLIDES_BASE);

/** The slide kinds this build draws (tests assert it covers the deck's kinds). */
export const SLIDE_KINDS = Object.freeze(Object.keys(SLIDES));

/**
 * renderSlide(entry, ctx) → one `<section class="pr-slide">`.
 * ctx: { index, total, orgName, anim:'in'|'out'|'', build, reduced, static }
 */
export function renderSlide(entry, ctx = {}) {
  if (!entry || !entry.slide) return '';
  const s = entry.slide;
  const fn = SLIDES[s.kind] || slideState;
  const n = (ctx.index || 0) + 1;
  const total = ctx.total || 1;
  const weekText = entry.weekText || ctx.weekText || '';
  const inner = fn(s, {
    ...ctx,
    artistName: entry.artistName || '',
    weekText,
    countText: n + ' / ' + total,
    build: !!ctx.build && hasBuild(s),
    // A pinned journal note for this slide's chart (opt-in, Rehearse).
    marker: typeof ctx.markerFor === 'function' ? ctx.markerFor(entry) : null,
  });
  const anim = ctx.anim ? ' is-' + ctx.anim : '';
  return `<section class="pr-slide pr-slide--${e(s.kind)}${anim}" aria-roledescription="slide"`
    + ` aria-label="${e(`${n} of ${total}: ${s.title || s.kind}`)}"${ctx.anim === 'out' ? ' aria-hidden="true" inert' : ''}`
    + ` data-slide-key="${e(entry.key || s.key || '')}">${inner}</section>`;
}

// ── the stage ───────────────────────────────────────────────────────────────

function _pill(model, session, ui) {
  const at = session.index || 0;
  const total = model.order.total;
  const theme = session.theme === 'light' ? 'light' : 'dark';
  return '<div class="pr-pill" role="toolbar" aria-label="Presentation controls">'
    + `<button type="button" class="pr-pill-btn" data-action="present-prev" aria-label="Previous slide"${at <= 0 ? ' disabled' : ''}>${icon('chevron-left', { size: 18 })}</button>`
    + `<span class="pr-pill-pos n" aria-hidden="true">${e(pillPosition(model.order, at))}</span>`
    + `<button type="button" class="pr-pill-btn" data-action="present-next" aria-label="Next slide"${at >= total - 1 ? ' disabled' : ''}>${icon('chevron-right', { size: 18 })}</button>`
    + '<span class="pr-pill-sep" aria-hidden="true"></span>'
    + `<button type="button" class="pr-pill-btn pr-pill-text" data-action="present-theme" aria-keyshortcuts="L" aria-label="${e(theme === 'dark' ? 'Dark room theme; switch to Lit room' : 'Lit room theme; switch to Dark room')}">${e(theme === 'dark' ? 'Dark room' : 'Lit room')}</button>`
    + (ui.canRoster ? `<button type="button" class="pr-pill-btn pr-pill-text" data-action="present-roster" aria-pressed="${session.mode === 'roster' ? 'true' : 'false'}">${e(session.mode === 'roster' ? 'All artists' : 'This artist')}</button>` : '')
    + `<button type="button" class="pr-pill-btn pr-pill-text" data-action="present-rehearse">Rehearse</button>`
    + `<button type="button" class="pr-pill-btn pr-pill-text" data-action="present-exit" aria-keyshortcuts="Escape">Exit</button>`
    + '</div>';
}

const KEY_HELP = Object.freeze([
  ['→  Space  Page Down  N  ↓', 'Next'],
  ['←  Page Up  P  ↑  ⇧Space', 'Back'],
  ['Home  End', 'First or last slide'],
  ['A number, then Return', 'Go to a slide'],
  ['] [', 'Next or previous artist (all artists)'],
  ['B or .   W', 'Blank the screen black or white'],
  ['L', 'Dark room or Lit room'],
  ['⇧L', 'Loop through all artists (13 s a slide)'],
  ['R', 'Try again after an error'],
  ['Esc', 'Un-blank, then leave'],
]);

function _help() {
  return '<div class="pr-help" role="dialog" aria-label="Presentation keys">'
    + '<h2 class="pr-help-title">Keys</h2><dl class="pr-help-list">'
    + KEY_HELP.map(([k, v]) => `<dt>${e(k)}</dt><dd>${e(v)}</dd>`).join('')
    + '</dl><p class="pr-help-foot">Press ? or Esc to close.</p></div>';
}

function _navigator(model, session) {
  const typed = String(session.typed || '');
  if (!typed) return '';
  const i = Number(typed) - 1;
  const hit = Number.isInteger(i) && model.order.slides[i] ? model.order.slides[i] : null;
  return '<div class="pr-navigator" role="status">'
    + `<span class="pr-nav-n n">${e(typed)}</span>`
    + `<span class="pr-nav-t">${e(hit ? (hit.slide.title || '') + (hit.artistName && model.order.chapters.length ? ' · ' + hit.artistName : '') : 'No slide ' + typed)}</span>`
    + (hit ? '<span class="pr-nav-k">Return to go</span>' : '')
    + '</div>';
}

/**
 * renderStage(model, session, ui) → the full-viewport Present layer.
 *   model   { order } from buildRunningOrder, or null while loading
 *   session { index, prevIndex, theme, blank, help, typed, loop, mode, state, why }
 *   ui      { orgName, reduced, animate, build, canRoster }
 */
export function renderStage(model, session = {}, ui = {}) {
  const theme = session.theme === 'light' ? 'light' : 'dark';
  const head = `<div class="pr-stage" data-pr-theme="${theme}" data-reduced="${ui.reduced ? '1' : '0'}"`
    + ` role="region" aria-roledescription="presentation" aria-label="Present this week"${session.blank ? ` data-blank="${e(session.blank)}"` : ''}>`;
  const frameOpen = '<div class="pr-frame" data-action="present-advance">';
  if (!model || session.state === 'loading') {
    return head + frameOpen
      + '<div class="pr-slide pr-slide--loading is-static"><div class="pr-safe pr-state">'
      + '<p class="pr-loading">Preparing this week’s slides…</p></div></div>'
      + '</div>' + _pill({ order: { total: 0, slides: [], chapters: [] } }, session, ui) + '</div>';
  }
  const total = model.order.total;
  const at = Math.min(Math.max(0, session.index || 0), Math.max(0, total - 1));
  const cur = model.order.slides[at];
  const prev = ui.animate && Number.isInteger(session.prevIndex) && session.prevIndex !== at
    ? model.order.slides[session.prevIndex] : null;
  const base = { total, orgName: ui.orgName || '', reduced: !!ui.reduced, markerFor: model.markerFor || null };
  const slides = (prev ? renderSlide(prev, { ...base, index: session.prevIndex, anim: 'out' }) : '')
    + renderSlide(cur, { ...base, index: at, anim: ui.animate ? 'in' : 'static', build: ui.build && !ui.reduced && !session.built });
  const live = `<p class="sr-only" aria-live="polite">${e(`Slide ${at + 1} of ${total}: ${cur && cur.slide ? cur.slide.title || '' : ''}`)}</p>`;
  const loopBar = session.loop ? `<i class="pr-loop" data-paused="${session.loopPaused ? '1' : '0'}" aria-hidden="true"></i>` : '';
  return head + frameOpen + slides + '</div>'
    + (session.blank ? '<div class="pr-blank" aria-hidden="true"></div>' : '')
    + _navigator(model, session)
    + (session.help ? _help() : '')
    + loopBar
    + _pill(model, session, ui)
    + live
    + '</div>';
}

// ── Rehearse ────────────────────────────────────────────────────────────────

/**
 * renderRehearse(model, session, ui) → the Present layer opened as a window:
 * a 16:9 thumbnail sorter (the same slide renderer, resting state, in stage
 * units scaled by container) plus notes at reading width for the selected
 * slide. Notes are auto-seeded by the deck serializer (deck.notes).
 */
export function renderRehearse(model, session = {}, ui = {}) {
  const theme = session.theme === 'light' ? 'light' : 'dark';
  if (!model) {
    return `<div class="pr-rehearse" data-pr-theme="${theme}"><p class="pr-rh-loading">Preparing this week’s slides…</p></div>`;
  }
  const total = model.order.total;
  const at = Math.min(Math.max(0, session.index || 0), Math.max(0, total - 1));
  const thumbs = model.order.slides.map((entry, i) => `<li class="pr-thumb-item">`
    + `<button type="button" class="pr-thumb${i === at ? ' is-on' : ''}" data-action="present-select" data-index="${i}" aria-pressed="${i === at ? 'true' : 'false'}" aria-label="${e(`Slide ${i + 1}: ${entry.slide.title || ''}`)}">`
    + `<span class="pr-thumb-stage pr-stage" data-pr-theme="${theme}" aria-hidden="true" inert><span class="pr-frame">${renderSlide(entry, { total, index: i, orgName: ui.orgName || '', anim: 'static', markerFor: model.markerFor || null })}</span></span>`
    + '</button>'
    + `<span class="pr-thumb-cap"><span class="n">${i + 1}</span> ${e(entry.slide.title || '')}</span>`
    + '</li>').join('');
  const cur = model.order.slides[at];
  const noteList = (model.notesFor(cur) || []).map((t) => `<li>${e(t)}</li>`).join('');
  const journal = _rehearseJournal(typeof model.journalFor === 'function' ? model.journalFor(cur) : null);
  return `<div class="pr-rehearse" data-pr-theme="${theme}" role="region" aria-label="Rehearse">`
    + '<header class="pr-rh-head">'
    + `<h1 class="pr-rh-title">Rehearse <span class="pr-rh-sub">${e([model.artistLabel, model.weekText].filter(Boolean).join(' · '))}</span></h1>`
    + '<div class="pr-rh-actions">'
    + `<button type="button" class="btn" data-action="present-print-notes">Print speaker sheet</button>`
    + `<button type="button" class="btn primary" data-action="present-from-here" data-index="${at}">${icon('play', { size: 14 })}Present from slide ${at + 1}</button>`
    + `<button type="button" class="btn" data-action="present-exit">Close</button>`
    + '</div></header>'
    + '<div class="pr-rh-body">'
    + `<ol class="pr-thumbs" data-scroll-preserve="present-thumbs">${thumbs}</ol>`
    + '<aside class="pr-rh-notes" aria-label="Speaker notes" data-scroll-preserve="present-notes">'
    + `<h2 class="pr-rh-notes-title">Notes · slide ${at + 1}: ${e(cur ? cur.slide.title || '' : '')}</h2>`
    + journal
    + (noteList ? `<h3 class="pr-rh-sub-title">From the report</h3><ul class="pr-rh-note-list">${noteList}</ul>` : '<p class="pr-rh-none">No notes for this slide.</p>')
    + '<p class="pr-rh-hint">Notes are written from the report itself: what each number counts, what it is compared with, and its limits.</p>'
    + '</aside></div></div>';
}

/**
 * _rehearseJournal(j) — the owner's own dated notes for this slide, ON TOP of
 * the seeded notes (§1.4 Q8). On a chart slide each note has a "Show on
 * stage" toggle (opt-in per note, at most one per chart). A journal that
 * could not be read says so; an empty one prints nothing.
 */
function _rehearseJournal(j) {
  if (!j) return '';
  if (j.read === false) return '<p class="pr-rh-none">Journal notes could not be read for these dates.</p>';
  if (!j.notes || !j.notes.length) return '';
  const rows = j.notes.map((n) => '<li class="pr-rh-jn">'
    + `<span class="pr-rh-jn-date n">${e(n.dayText || n.date || '')}</span>`
    + `<span class="pr-rh-jn-text">${e(n.label || '')}</span>`
    + (j.canPin
      ? `<button type="button" class="btn btn-sm pr-rh-pin" data-action="present-pin-note" data-note-id="${e(String(n.noteId))}" aria-pressed="${n.pinned ? 'true' : 'false'}">${e(n.pinned ? 'Shown on stage' : 'Show on stage')}</button>`
      : '')
    + '</li>').join('');
  return '<h3 class="pr-rh-sub-title">From your journal</h3>'
    + `<ul class="pr-rh-journal">${rows}</ul>`
    + (j.canPin ? '<p class="pr-rh-hint">One note can be shown on this chart, as an initial and its first line.</p>' : '');
}

/**
 * speakerSheetHtml(model, { title }) → a self-contained HTML document for the
 * existing export:save PDF path: one block per slide with its as-of, window
 * and notes. Resting state only (no motion, no build).
 */
export function speakerSheetHtml(model, { title = 'Speaker sheet' } = {}) {
  const blocks = (model && model.order ? model.order.slides : []).map((entry, i) => {
    const j = typeof model.journalFor === 'function' ? model.journalFor(entry) : null;
    const own = j && j.read !== false && Array.isArray(j.notes)
      ? j.notes.map((n) => `<li class="ss-own">${e((n.dayText || n.date || '') + ' · Your note: ' + (n.label || ''))}</li>`).join('') : '';
    const notes = own + (model.notesFor(entry) || []).map((t) => `<li>${e(t)}</li>`).join('');
    return '<section class="ss-slide">'
      + `<h2>${i + 1}. ${e(entry.slide.title || '')}${entry.artistName ? ' · ' + e(entry.artistName) : ''}</h2>`
      + `<p class="ss-meta">${e([entry.weekText || model.weekText || '', entry.slide.asOfText || ''].filter(Boolean).join(' · '))}</p>`
      + (notes ? `<ul>${notes}</ul>` : '<p class="ss-meta">No notes.</p>')
      + '</section>';
  }).join('');
  return '<!doctype html><html><head><meta charset="utf-8"><title>' + e(title) + '</title>'
    // The printer's 0.5in margin is the page margin; no second one (owner
    // 2026-10-12: less white space). Slides are separated by a hairline.
    + '<style>body{font:10.5pt/1.4 -apple-system,"Helvetica Neue",Arial,sans-serif;color:#111;margin:0}'
    + 'h1{font-size:16pt;margin:0 0 3mm}h2{font-size:12pt;margin:4mm 0 1mm;break-after:avoid}.ss-meta{color:#444;font-size:9pt;margin:0 0 1.5mm}'
    + '.ss-slide+.ss-slide{border-top:.5pt solid #d6d9de;padding-top:1mm}'
    + 'ul{margin:0;padding-left:5mm}li{margin:0 0 1.5mm}.ss-slide{break-inside:avoid}</style></head><body>'
    + `<h1>${e(title)}</h1>` + blocks + '</body></html>';
}
