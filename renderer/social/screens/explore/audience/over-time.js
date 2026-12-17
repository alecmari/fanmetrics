// screens/explore/audience/over-time.js — §5.5 item 3, "Followers over time"
// (optimize-16 w2a1, unit u26, 2026-09-25).
//
// Small multiples, one panel per account, grouped like Growing? (one grid per
// group, `repeat(min(n, 5), 1fr)`, so a row is never ragged). Every panel is
// drawn by the chart kernel (components/chart-kernel.js renderChart) on ITS
// OWN scale — the section says "Scales differ" once — over one shared window
// (the Window menu). The kernel keeps every rule: a gap over 10 days is a
// hatched band and never a line; a source switch ends one line and starts
// another, the earlier stretch muted and named in its own noun ("page likes");
// a reading the platform rounded is a hollow mark, and a fully rounded series
// is a stepped line. Posts are ticks under the axis, never a second line.
// The panel footer reserves two lines for what the chart cannot say in marks.
import { renderChart } from '../../../components/chart-kernel.js';
import { weeklyChange, renderWeeklyBars } from '../../../components/chart-kernel.js';
import { weeklyMode, weeklyFaces, weeklyToggle } from '../../../components/weekly-bars.js';
import { sourceGlyph, passportNumber } from '../../../components/passport.js';
import { fmtDay, fmtSigned, fmtWindow, APPROX, THIN } from '../../../lib/passport-format.js';
import { escapeHtml } from '../../../lib.js';
import { infoTip } from '../../../components/figure-kit.js';
import {
  sectionFrame, sectionError, quietLine, plural, accountName,
} from './common.js';
// release-18 insights: the finding-first headline and the long-trend rows.
import { findingHeadline } from '../../../adapters/_shared/finding-headline.js';
import { fmtCount } from '../../../lib/passport-format.js';
import { renderLongTrends } from './trends.js';
import { followerTotals } from '../../../adapters/explore-audience-overview.js';

const e = escapeHtml;

const CHEV = '<svg class="aud-chev" width="12" height="12" viewBox="0 0 12 12" aria-hidden="true" focusable="false"><path d="M3 4.5 6 7.5 9 4.5" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"/></svg>';

// The width a panel's chart is FIRST drawn at, before the page can measure
// its column. audience.js fitOverTime() redraws every chart at its measured
// column width (and again when the column changes), so the SVG is never
// stretched: axis type stays 12px at every width and in every group (§4.8
// caption floor; §6 "type never scales with width").
export const PANEL_W = 300;
export const PANEL_H = 112;
/** Plot height at ≥2000px of page width (§5.5: panels grow ~1.2× there). */
export const PANEL_H_WIDE = 134;
export const PANEL_WIDE_AT = 2000;

function panelChange(panel, o) {
  const w = panel.window;
  if (!w) return '';
  if (!w.ok) {
    if (w.sourceChanged && w.to) return `${panel.noun} counted from ${fmtDay(w.to.date, o)}`;
    return '';
  }
  if (w.change === 0) return w.rounded ? 'no measurable change' : 'no change';
  return `${w.rounded ? APPROX + THIN : ''}${fmtSigned(w.change)} since ${fmtDay(w.from.date, o)}`;
}

/** Round 4: "N wk not read" — whole weeks inside the capture gaps (a gap, never a dip). */
export function unreadWeeks(panel) {
  let days = 0;
  for (const g of (panel && Array.isArray(panel.gaps) ? panel.gaps : [])) {
    const a = Date.parse(`${String(g.from).slice(0, 10)}T00:00:00Z`);
    const b = Date.parse(`${String(g.to).slice(0, 10)}T00:00:00Z`);
    if (Number.isFinite(a) && Number.isFinite(b) && b > a) days += (b - a) / 86400000;
  }
  return Math.floor(days / 7);
}

function panelFoot(panel, posts, o) {
  const parts = [];
  const wk = unreadWeeks(panel);
  if (wk > 0) parts.push(`${wk} wk not read`);
  for (const g of panel.gaps.slice(0, 2)) parts.push(`no capture ${fmtWindow(g.from, g.to, o)}`);
  if (panel.allRounded) parts.push(`${panel.platformName} rounds every reading: drawn as steps`);
  else if (panel.hollow) parts.push(`${panel.hollow} rounded reading${panel.hollow === 1 ? '' : 's'} drawn hollow`);
  if (panel.switchSource === 'unknown') {
    parts.push(`readings before ${panel.switchDate ? fmtDay(panel.switchDate, o) : 'the switch'} have no recorded source (muted)`);
  } else if (panel.switchNoun) {
    parts.push(`${panel.switchNoun} before ${panel.switchDate ? fmtDay(panel.switchDate, o) : 'the switch'}, muted`);
  }
  // w2a1i (1.5 G-FB): the owner's hidden span, said where the line is drawn.
  if (panel.hiddenNote) parts.push(panel.hiddenNote);
  return parts.join(' · ');
}

/** One footer anatomy: the post count on one line, every caveat behind an ⓘ. */
function panelFootHtml(panel, posts, o) {
  const count = posts.length ? plural(posts.length, 'post', 'posts') : 'no posts in the window';
  const notes = panelFoot(panel, posts, o);
  return `<p class="aud-panel__foot"><span class="aud-panel__posts">${e(count)}</span>`
    + `${notes ? infoTip(notes, { label: 'About this chart' }) : ''}</p>`;
}

/** The posts drawn as ticks under one panel's axis (timing only). */
export function panelPosts(panel, range, postsFor) {
  return postsFor(panel.platformKey)
    .filter((p) => !range || !range.from || String(p.publishedAt).slice(0, 10) >= range.from)
    .map((p) => ({ date: p.publishedAt }));
}

/**
 * panelChart(panel, { range, posts, now, width, height, mode }) → the panel's
 * two faces, both drawn by the kernel at `width` × `height` (CSS px = SVG
 * units): the weekly change (bars, the default since 2026-09-27 optimize-16
 * w2c: each week's gain on a zero line, the account's usual week as a faint
 * band, this week highlighted) and the running total (the line). The
 * section's switch (weeklyToggle, family 'followers') shows one or the other.
 */
export function panelChart(panel, { range = null, posts = [], now = null, width = PANEL_W, height = PANEL_H, mode = weeklyMode('followers') } = {}) {
  // Only the face on screen is drawn (the line costs ~3× the bars); the other
  // is a placeholder audience.js fitOverTime fills when the switch shows it.
  const drawLine = () => renderChart(panel.series, {
    width,
    height,
    window: range && range.from ? { from: range.from, to: range.to } : null,
    posts,
    legend: false,
    footer: false,
    table: false,
    now,
  });
  if (mode === 'total') return weeklyFaces('followers', mode, { bars: null, total: drawLine() });
  const cmp = panel.passport && panel.passport.compare ? panel.passport.compare : null;
  let bars = '';
  try {
    const m = weeklyChange(panel.series, {
      window: range && range.from ? { from: range.from, to: range.to } : null,
      usual: cmp && cmp.usual && cmp.usual.median != null ? cmp.usual : null,
      platform: panel.platformKey,
      now,
    });
    if (m.ok && m.bars.length) bars = renderWeeklyBars(m, { width, height, footer: false, table: false });
  } catch (_) { bars = ''; }
  return weeklyFaces('followers', mode, bars ? { bars, total: null } : { bars: '', total: drawLine() });
}

/**
 * The measure-switch label (§5.5 item 3): on a panel whose earlier stretch
 * counted page likes, the first reading in the new measure is labelled "first
 * reading as followers". The kernel has no per-point label, so this is an
 * overlay the page positions on that reading's mark once the chart is drawn
 * at its measured width (audience.js fitOverTime); until then it is hidden,
 * and the ↻ chip and the footer carry the switch.
 */
function firstLabel(panel) {
  if (panel.switchSource !== 'og_likes' || !panel.switchDate) return '';
  return `<span class="aud-panel__first" data-aud-first="${e(panel.switchDate)}" hidden>${e(`first reading as ${panel.noun}`)}</span>`;
}

// The first-reading label belongs to the line face (it marks a reading).
function _withFirst(chart, label) {
  if (!label) return chart;
  const at = chart.indexOf('<div class="ck-wk-face" data-wk-face="total"');
  if (at < 0 || chart.indexOf('data-wk-face="total" data-wk-pending') >= 0) return chart + label;
  const end = chart.lastIndexOf('</div></div>');
  return end > at ? chart.slice(0, end) + label + chart.slice(end) : chart + label;
}

function panelHtml(panel, range, postsFor, o, now) {
  const posts = panelPosts(panel, range, postsFor);
  const chart = panelChart(panel, { range, posts, now });
  const ch = panelChange(panel, o);
  return `<article class="aud-panel" data-aud-panel="${e(panel.platformKey)}">`
    + `<header class="aud-panel__hd">${sourceGlyph(panel.passport.whose && panel.passport.whose.platform, { size: 'row' })}`
    + `<span class="aud-panel__who">${e(accountName(panel))}</span></header>`
    + `<p class="aud-panel__val"><span class="aud-panel__fig">${passportNumber(panel.passport, { size: 'row' })}<span class="aud-panel__noun">${e(panel.noun)}</span></span>`
    + `<span class="aud-panel__ch aud-chip n">${ch ? e(ch) : ''}</span></p>`
    + `<div class="aud-panel__chart" data-aud-fit="${PANEL_W}">${_withFirst(chart, firstLabel(panel))}</div>`
    + panelFootHtml(panel, posts, o)
    + '</article>';
}

const LEGEND = Object.freeze([
  ['capture', 'reading', '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="2.2" fill="currentColor"/></svg>'],
  ['rounded', 'rounded by the platform', '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><circle cx="5" cy="5" r="2.8" fill="none" stroke="currentColor" stroke-width="1.3"/></svg>'],
  ['switch', 'measure changed', '<svg width="12" height="10" viewBox="0 0 12 10" aria-hidden="true"><path d="M6 0v10" stroke="currentColor" stroke-width="1.5"/></svg>'],
  ['gap', 'no capture', '<svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true"><path d="M0 10 10 0M4 10 14 0M-4 10 6 0" stroke="currentColor" stroke-width="1" opacity=".7"/></svg>'],
  ['post', 'post published (timing only)', '<svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><path d="M5 3v6" stroke="currentColor" stroke-width="1.4"/></svg>'],
]);

// The bars face's key: only what the bars draw (2026-09-27 w2c).
const BARS_LEGEND = '<div class="aud-leg" aria-label="Chart key"><span class="aud-leg__g">Each week</span>'
  + '<span class="aud-leg__i aud-leg__i--gain"><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><rect x="2" y="2" width="6" height="8" rx="1" fill="currentColor"/></svg>gain</span>'
  + '<span class="aud-leg__i aud-leg__i--loss"><svg width="10" height="10" viewBox="0 0 10 10" aria-hidden="true"><rect x="2" y="0" width="6" height="8" rx="1" fill="var(--bad)"/></svg>loss</span>'
  + '<span class="aud-leg__i aud-leg__i--band"><svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true"><rect x="0" y="2" width="14" height="6" fill="var(--text-3)" fill-opacity=".22"/><path d="M0 5h14" stroke="currentColor" stroke-dasharray="3 2"/></svg>a usual week (the last weeks’ range)</span>'
  + '<span class="aud-leg__g">Breaks</span>'
  + '<span class="aud-leg__i aud-leg__i--gap"><svg width="14" height="10" viewBox="0 0 14 10" aria-hidden="true"><path d="M0 10 10 0M4 10 14 0M-4 10 6 0" stroke="currentColor" stroke-width="1" opacity=".7"/></svg>no capture (no bar)</span>'
  + '</div>';

function legendHtml(model) {
  const has = { capture: true, rounded: false, switch: false, gap: false, post: true };
  for (const g of model.groups) {
    for (const p of g.panels) {
      if (p.hollow) has.rounded = true;
      if (p.switched) has.switch = true;
      if (p.gaps.length) has.gap = true;
    }
  }
  const items = LEGEND.filter(([k]) => has[k]).map(([k, label, svg]) => `<span class="aud-leg__i aud-leg__i--${k}">${svg}${e(label)}</span>`);
  return `<div class="aud-leg" aria-label="Chart key"><span class="aud-leg__g">Readings</span>${items.slice(0, 2).join('')}`
    + (items.length > 2 ? `<span class="aud-leg__g">Breaks</span>${items.slice(2).join('')}` : '') + '</div>';
}

/**
 * overTimeHeadline(m, o) → the section's finding, e.g. "Followers are up 3.1%
 * since Jul 22: 120,400 across 9 accounts", or the plain title.
 *
 * The figure is the SUM of the window's first and last same-source readings of
 * every social follower panel whose change is measurable (the panel's own
 * `window`, the same change its chip prints) and whose first reading falls in
 * the window's opening stretch — an account first read weeks into the window
 * would count its whole audience as growth. Streaming panels (monthly
 * listeners) and other nouns ("page likes", "subscribers") are a different
 * measure and are left out. A platform-rounded end marks the figure ≈.
 */
export function overTimeHeadline(m, o = {}) {
  const title = 'Followers over time';
  const fallback = { headline: title, kicker: null, direction: null, pct: null };
  // release-18 Audience overview: the sum lives in the overview adapter, so the
  // Followers tile and this headline can never state different figures.
  const t = followerTotals(m);
  if (!t) return fallback;
  const { now, then, n, rounded } = t;
  return findingHeadline({
    title,
    subject: 'Followers',
    current: now,
    previous: then,
    period: `since ${fmtDay(m.range.from, o)}`,
    value: `${rounded ? APPROX + THIN : ''}${fmtCount(now)}${n > 1 ? ` across ${n} accounts` : ''}`,
    // From a tiny base the helper says "Followers grew from A to B …" instead.
    fromText: `${rounded ? APPROX + THIN : ''}${fmtCount(then)}`,
    toText: `${rounded ? APPROX + THIN : ''}${fmtCount(now)}`,
    note: n > 1 ? ` across ${n} accounts` : '',
  });
}

export function renderOverTime(page, { now = null, o = {}, postsFor = () => [], trends = true } = {}) {
  const m = page.overTime;
  if (!m || m.state === 'unread') {
    return sectionFrame({ id: 'overtime', title: 'Followers over time', body: sectionError('the follower readings') });
  }
  if (m.state === 'empty') {
    return sectionFrame({ id: 'overtime', title: 'Followers over time', body: quietLine('No account has two readings in this window yet.') });
  }
  const range = m.range;
  const groups = m.groups.map((g) => {
    const cols = Math.min(g.panels.length, 5);
    return `<div class="aud-ot-group" data-aud-group="${e(g.key)}">`
      + `<h3 class="aud-ot-group__t">${e(g.name)}<span class="aud-chip aud-ot-group__s">${e(g.kind === 'streaming' ? 'whole artist' : plural(g.count, 'account', 'accounts'))}</span></h3>`
      + `<div class="aud-ot-grid" style="--aud-cols:${cols}">${g.panels.map((p) => panelHtml(p, range, postsFor, o, now)).join('')}</div>`
      + `<details class="aud-vat" data-aud-table="${e(g.key)}"><summary>${CHEV}View as table</summary><div class="aud-vat__body"></div></details>`
      + '</div>';
  }).join('');
  const mode = weeklyMode('followers');
  const key = weeklyFaces('followers', mode, { bars: BARS_LEGEND, total: legendHtml(m) });
  const foot = weeklyFaces('followers', mode, {
    bars: `<p class="aud-pnl__note">${e('Days are Central time · each bar is the change between two readings of the same source, a week apart · dashed: not a week apart, drawn per week · compare shapes, not heights.')}</p>`,
    total: `<p class="aud-pnl__note">${e('Days are Central time · lines join readings up to 10 days apart · compare shapes, not heights.')}</p>`,
  });
  const finding = overTimeHeadline(m, o);
  return sectionFrame({
    id: 'overtime',
    title: 'Followers over time',
    headline: finding.kicker ? finding.headline : '',
    updated: m.anchor || page.anchor || null,
    now,
    shared: [range && range.from ? fmtWindow(range.from, range.to, o) : null, 'each account on its own scale'],
    right: weeklyToggle('followers', mode, { label: 'Followers charts show' }) + '<span class="aud-scales">Scales differ</span>',
    body: `<div class="aud-pnl"><div class="aud-pnl__key">${key}</div>${groups}<div class="aud-pnl__foot">${foot}</div></div>`
      + (trends ? renderLongTrends(page.longTrends) : ''),
  });
}
