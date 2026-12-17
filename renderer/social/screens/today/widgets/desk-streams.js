// screens/today/widgets/desk-streams.js — 1.9 Plan D, Today Task 4: the
// Streams gained hero tile (template `desk-streams`).
//
// ONE ARTIST. The headline is the read model's own combined gain
// (`combinedGain.gain`, each service over its own dates, added by the read
// model, never here), on the inverse plane, with:
//   · the span it covers, in mono ("Nov 8 → Nov 15", from combinedGain's
//     fromDate / toDate; no dates, no span words);
//   · how many services were counted ("5 of 6 services counted");
//   · "Services were read over different spans." when not every span is the
//     window, with each service's own span in the source card;
//   · the services left out, in words ("YouTube Music left out: its counts
//     are rounded.");
//   · twelve weekly bars (renderWeeklyBars, annotate off, gaps hatched), at
//     2x2 only;
//   · the change against the prior week, as the stat's chip, only when the
//     last two bars are both full weeks; otherwise words, never a chip.
//   · A rounded service never adds into a bar or the chip (review C1). The
//     bars and the chip come from the card's `countedGainSpark` (Task 7: the
//     catalog spark over counted services only, on the same sparkDates), so
//     the bars count the same services as the headline. When the read model
//     left services out (`countedGainSparkLeftOut`) the bars stay and one line
//     names them ("Bars leave out YouTube Music: its counts are rounded.").
//     Only when the counted spark has nothing to draw, or a card carries no
//     counted spark and a rounded service is in the readings (the combined
//     spark adds every lane), are no bars and no chip drawn, with one
//     sentence ("No weekly bars: YouTube Music’s counts are rounded.").
// No streams read (no combinedGain, or the honest-empty catalog card with
// `value: 0`) is a gap and one line, never 0.
//
// ALL ARTISTS (shell `activeArtistId` null; Decision 5): compared rows in the
// workspace's declared order, each with its own gain or gap, span and source.
// Never a total, never one artist chosen silently. "and N more" opens the
// sidebar's artist switch; a row's name picks that artist.
//
// Every number carries numAttrs with its artist (`accountId`) and a ref and
// label that name its window. Every popover trigger is press-only.
//
// No window.api, no wall clock. The only DOM it touches is the hero card the
// board hands heroAfterPaint (Task 4b: the number roll and the bar move).

import { registerWidget, widgetHTML } from '../board.js';
import * as kit from '../../../components/kit/index.js';
import { numAttrs } from '../../../components/number-menu.js';
import { weeklyChange, renderWeeklyBars } from '../../../components/chart-kernel.js';
import { chartWindowFor } from '../../../core/scope-state.js';
import { windowChip } from '../../../components/window-chip.js';
import { fmtDay } from '../../../lib/passport-format.js';
import { escapeHtml } from '../../../lib.js';
import { activeWorkspaceId, activeWorkspaceName, workspaces } from '../workspace.js';
import { deskContext, setDeskSourceCard } from '../desk-context.js';
import { sourceCardFrom } from '../../../adapters/_shared/source-card.js';
import { loadCatalogCard } from '../../../adapters/today-brief-adapter.js';
import { isRoundedService } from '../../../adapters/_shared/platform-registry.js';
import { peekCalendarMarkers } from '../../../components/chart-marker-sources.js';
import { motionAllowed } from '../../../core/view-transitions.js';
import { nodesFromMarkup } from '../../../core/markup-nodes.js';

export const HERO_ID = 'desk-streams';
export const HERO_CHART = 'today-streams';
const BARS_OPTS = Object.freeze({ annotate: false, table: false, footer: false, summary: false });
// The last weekly model drawn per artist, so the bars can be drawn again at
// the plane's own size after a paint (fitHeroBars).
const _barsInput = new Map();
const ARROW = ' → ';
const SERIES = 'streams_total';

const REASON_WORDS = Object.freeze({
  rounded: 'its counts are rounded',
  'rounded-counts': 'its counts are rounded',
  'not-read-recently': 'it was not read recently',
  'first-reading': 'it has only one reading so far',
  'unconfirmed-drop': 'its drop is not confirmed yet',
  'basis-changed': 'its count changed basis',
});
const isRounded = (r) => r === 'rounded' || r === 'rounded-counts';
const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const isDay = (d) => typeof d === 'string' && /^\d{4}-\d{2}-\d{2}/.test(d);

function joinNames(list) {
  if (list.length <= 1) return list[0] || '';
  return list.slice(0, -1).join(', ') + ' and ' + list[list.length - 1];
}

function spanOf(cg) {
  const from = cg && isDay(cg.fromDate) ? cg.fromDate.slice(0, 10) : null;
  const to = cg && isDay(cg.toDate) ? cg.toDate.slice(0, 10) : null;
  return { from, to, words: from && to ? fmtDay(from) + ARROW + fmtDay(to) : '' };
}

// The rounded services in the readings, by label, in the card's own order.
// The combined catalog spark (`spark`, measuredGainSpark) adds every lane's
// step, rounded services included, so a card with no `countedGainSpark` and a
// rounded service anywhere in the readings keeps the bars and the prior-week
// chip off (review C1). Named by the read model's reason or by the registry.
function roundedIn(card, cg, excluded) {
  const names = [];
  const add = (label) => { const l = String(label || 'A service'); if (!names.includes(l)) names.push(l); };
  for (const e of excluded) if (isRounded(e.reason) || isRoundedService(e.platform)) add(e.label);
  const inc = cg && Array.isArray(cg.includedPlatforms) ? cg.includedPlatforms : [];
  for (const k of inc) if (isRoundedService(k && typeof k === 'object' ? k.platform : k)) add(k && typeof k === 'object' ? (k.label || k.platform) : k);
  const lp = card && Array.isArray(card.lifetimeByPlatform) ? card.lifetimeByPlatform : [];
  for (const p of lp) {
    if (!p) continue;
    if (isRounded(p.excludedReason) || isRounded(p.noGainReason) || isRoundedService(p.platform)) add(p.label || p.platform);
  }
  return names;
}

// The weekly bars' series: the counted spark when the card carries one
// (Task 7), else the combined spark. A null point is a gap, never 0.
function sparkPoints(card) {
  const dates = card && Array.isArray(card.sparkDates) ? card.sparkDates : [];
  const counted = card && Array.isArray(card.countedGainSpark);
  const spark = counted ? card.countedGainSpark : (card && Array.isArray(card.spark) ? card.spark : []);
  return { counted, points: dates.map((d, i) => ({ date: d, value: spark[i] })).filter((p) => isNum(p.value)) };
}

function weeklyOf(points, { weeks = 12, window: win = null } = {}) {
  const opts = { metricKind: 'cumulative', noun: 'streams', weeks };
  if (win && isDay(win.from) && isDay(win.to)) opts.window = { from: win.from, to: win.to };
  return weeklyChange(points, opts);
}

const roundedWords = (names) => (names.length === 1 ? 'its counts are' : 'their counts are') + ' rounded';

/**
 * heroModel(card, { weeks, window }) -> { state, gain, approx, span, counted,
 * spansDiffer, excluded, weekly, prior, barsNote }. See the header.
 */
export function heroModel(card, { weeks = 12, window: win = null } = {}) {
  const cg = card && card.combinedGain && typeof card.combinedGain === 'object' ? card.combinedGain : null;
  const gain = cg && isNum(cg.gain) ? Number(cg.gain) : null;
  const included = cg && Array.isArray(cg.includedPlatforms) ? cg.includedPlatforms : [];
  const excludedIn = cg && Array.isArray(cg.excludedPlatforms) ? cg.excludedPlatforms : [];
  const excluded = excludedIn.filter(Boolean).map((e) => {
    const label = String(e.label || e.platform || 'A service');
    return { label, platform: e.platform || null, reason: e.reason || null, words: label + ' left out: ' + (REASON_WORDS[e.reason] || 'no change could be measured') + '.' };
  });
  let state = 'ok';
  if (gain === null) state = excluded.length && excluded.every((e) => isRounded(e.reason)) ? 'rounded-only' : 'none';
  const of = included.length + excluded.length;
  const counted = { n: included.length, of, words: of ? included.length + ' of ' + of + (of === 1 ? ' service' : ' services') + ' counted' : '' };
  const series = sparkPoints(card);
  const leftOut = series.counted && Array.isArray(card.countedGainSparkLeftOut)
    ? card.countedGainSparkLeftOut.filter(Boolean).map(String) : [];
  // No bars: a counted spark with nothing to draw while services were left
  // out, or no counted spark and a rounded service in the readings.
  const rounded = series.counted
    ? (series.points.length ? [] : (leftOut.length ? leftOut : roundedIn(card, cg, excluded)))
    : roundedIn(card, cg, excluded);
  const weekly = rounded.length ? null : weeklyOf(series.points, { weeks, window: win });
  const barsNote = weekly && leftOut.length ? 'Bars leave out ' + joinNames(leftOut) + ': ' + roundedWords(leftOut) + '.' : null;
  const bars = weekly && Array.isArray(weekly.bars) ? weekly.bars : [];
  const last = bars[bars.length - 1] || null;
  const prev = bars[bars.length - 2] || null;
  let prior;
  if (rounded.length) {
    prior = { change: null, words: 'No weekly bars: ' + joinNames(rounded) + (rounded.length === 1 ? '’s counts are' : ' counts are') + ' rounded.' };
  } else if (last && prev && last.state === 'week' && prev.state === 'week' && isNum(last.change) && isNum(prev.change) && !last.approx && !prev.approx) {
    // Review I4: the chip is a change of the headline, so it shows only when
    // the last bar IS the headline: the same span and the same gain. The bars
    // can count a service the headline left out (its prior read too long
    // ago); then the chip would contradict the number above it.
    const sp = spanOf(cg);
    const same = sp.from && sp.to && String(last.from).slice(0, 10) === sp.from && String(last.to).slice(0, 10) === sp.to
      && gain !== null && Number(last.change) === gain;
    prior = same
      ? { change: Number(last.change) - Number(prev.change), words: null }
      : { change: null, words: 'No change shown: the last bar and the headline are not the same readings.' };
  } else {
    prior = { change: null, words: 'No change shown: last week has no full reading.' };
  }
  return {
    state,
    gain,
    // Rounded services are left out of the gain by the read model, so a
    // counted gain is exact; "≈" is never invented here.
    approx: false,
    span: spanOf(cg),
    counted,
    spansDiffer: !!cg && gain !== null && cg.everySpanIsWindow === false,
    excluded,
    weekly,
    prior,
    // One line under the bars naming the services they leave out; null when none.
    barsNote,
    weDates: { from: (card && card.sparkDates && card.sparkDates[0]) || null, to: (card && card.sparkDates && card.sparkDates[card.sparkDates.length - 1]) || null },
  };
}

/**
 * heroRowsModel(cardsByArtist, { artists, cap }) -> { rows, more }. Rows in the
 * declared order of `artists`, at most `cap`; `more` counts the rest.
 * A card `{ error }` is that row's failed read.
 */
export function heroRowsModel(cardsByArtist, { artists = [], cap = 3 } = {}) {
  const list = Array.isArray(artists) ? artists.filter((a) => a && a.id != null) : [];
  const n = Math.max(1, Number(cap) || 3);
  const cards = cardsByArtist && typeof cardsByArtist === 'object' ? cardsByArtist : {};
  const rows = list.slice(0, n).map((a) => {
    const card = cards[a.id];
    if (card && card.error !== undefined && !card.key) {
      return { artistId: String(a.id), artistName: String(a.name || ''), gain: null, span: spanOf(null), state: 'error' };
    }
    const m = heroModel(card || null, { weeks: 12 });
    return { artistId: String(a.id), artistName: String(a.name || ''), gain: m.gain, span: m.span, state: m.state, counted: m.counted };
  });
  return { rows, more: Math.max(0, list.length - rows.length) };
}

// ── drawing ──────────────────────────────────────────────────────────────────

function cardIdFor(artistId, all) { return all ? HERO_CHART + '-' + artistId : HERO_CHART; }

function sourceSentence(m, card) {
  const parts = [];
  if (m.counted.words) parts.push(m.counted.words + '.');
  for (const e of m.excluded) parts.push(e.words);
  if (m.spansDiffer) {
    const lp = card && Array.isArray(card.lifetimeByPlatform) ? card.lifetimeByPlatform : [];
    const own = lp.filter((p) => p && p.included !== false && isDay(p.fromDate) && isDay(p.toDate))
      .map((p) => String(p.label || p.platform) + ': ' + fmtDay(p.fromDate) + ARROW + fmtDay(p.toDate));
    parts.push('Services were read over different spans.' + (own.length ? ' ' + own.join('; ') + '.' : ''));
  }
  return parts.join(' ');
}

function registerCard(id, m, card) {
  const sc = sourceCardFrom(
    { dataThrough: m.span.to, precision: 'exact', basis: 'window' },
    { id, sentence: sourceSentence(m, card) },
  );
  setDeskSourceCard(id, sc);
  return !!sc;
}

function numberHTML(m, { artistId, artistName, all, card, label, size = 'lg' }) {
  if (m.gain === null) {
    return kit.stat({ label, value: null, size, inverse: true });
  }
  const id = cardIdFor(artistId || 'one', all);
  const hasCard = registerCard(id, m, card);
  const who = artistName || activeWorkspaceName() || 'this artist';
  const windowWords = m.span.words || 'its own span';
  const attrs = numAttrs({
    ref: 'today-streams:' + (artistId || 'artist') + ':' + (m.span.from || '') + '..' + (m.span.to || ''),
    value: m.gain,
    label: 'Streams gained, ' + who + ', ' + windowWords,
    asOf: m.span.to,
    src: hasCard ? id : null,
    accountId: artistId || null,
    we: !all && m.weDates.from && m.weDates.to ? { from: m.weDates.from, to: m.weDates.to, series: SERIES, accountId: artistId || null } : null,
  });
  const delta = !all && m.prior.change !== null ? { value: m.prior.change } : null;
  return '<div class="dk-hero__num"' + attrs + '>'
    + kit.stat({ label, value: m.gain, delta, source: hasCard ? { id } : null, size, inverse: true })
    + '</div>';
}

/** The body of the one-artist hero. */
export function heroBodyHTML(card, { artistName, artistId, size = '2x2', scope = null, chartWindows = null } = {}) {
  const fallback = { from: null, to: null };
  const win = chartWindowFor({ scope, chartWindows }, HERO_CHART, fallback);
  const m = heroModel(card, { weeks: 12, window: win.source === 'screen' ? null : win });
  const who = artistName || activeWorkspaceName() || '';
  // Live look 2: the tile title already says "Streams gained"; the stat names
  // the artist the number is for (the number menu's label keeps the full words).
  const label = who || 'Streams gained';
  if (m.state !== 'ok') {
    const line = m.state === 'rounded-only'
      ? 'Only rounded services were read: no change shown.'
      : 'No streams read for this artist yet.';
    setDeskSourceCard(cardIdFor(artistId || 'one', false), null);
    return '<div class="dk-hero dk-hero--none">'
      + kit.stat({ label, value: null, size: 'lg', inverse: true })
      + '<p class="dk-hero__line">' + escapeHtml(line) + '</p>'
      + '</div>';
  }
  const words = [m.span.words, m.counted.words].filter(Boolean);
  // Calendar markers: Today primes the widest window once per screen
  // (desk-markers.js); the bars peek inside it. Not primed is no markers,
  // never an invented one.
  const markers = m.weekly ? (peekCalendarMarkers(artistId || null) || []) : [];
  // Live look 2026-11-17: the bars note is said once, above the plane (never
  // drawn over it), and not at all when the fact line above already names
  // every service the bars leave out.
  const saidAbove = new Set(m.excluded.length ? [m.excluded[0].label] : []);
  const leftOutBars = Array.isArray(card && card.countedGainSparkLeftOut) ? card.countedGainSparkLeftOut.map(String) : [];
  const barsNote = m.barsNote && !leftOutBars.every((n) => saidAbove.has(n)) ? m.barsNote : null;
  if (size === '2x2' && m.weekly) _barsInput.set(String(artistId || ''), { weekly: m.weekly, markers });
  const bars = size === '2x2' && m.weekly
    ? (barsNote ? '<p class="dk-hero__note">' + escapeHtml(barsNote) + '</p>' : '')
      + '<div class="dk-hero__bars">' + renderWeeklyBars(m.weekly, { ...BARS_OPTS, width: 420, height: 96, markers }) + '</div>'
    : '';
  return '<div class="dk-hero" data-artist="' + escapeHtml(String(artistId || '')) + '">'
    + numberHTML(m, { artistId, artistName: who, all: false, card, label })
    + (words.length ? '<p class="dk-hero__span mono">' + escapeHtml(words.join(' · ')) + '</p>' : '')
    + (m.spansDiffer ? '<p class="dk-hero__note">Services were read over different spans.</p>' : '')
    + (m.excluded.length ? '<p class="dk-hero__note">' + escapeHtml(m.excluded[0].words) + '</p>' : '')
    + (m.prior.words ? '<p class="dk-hero__note">' + escapeHtml(m.prior.words) + '</p>' : '')
    + (win.source !== 'screen' ? windowChip({ chartId: HERO_CHART, window: win, scope }) : '')
    + bars
    + '</div>';
}

/** The body of the All artists hero: compared rows. */
export function deskStreamsAllRender(model) {
  const rows = (model && Array.isArray(model.rows) ? model.rows : []).map((r) => {
    const name = kit.button({ label: r.artistName || 'Artist', kind: 'quiet', size: 'sm', action: 'select-artist', dataAttrs: { 'artist-id': r.artistId } });
    let num;
    if (r.state === 'error') {
      num = '<span class="dk-row__fail">Couldn’t read this artist’s streams.</span>';
    } else {
      const m = { gain: r.gain, span: r.span, counted: r.counted || { words: '' }, excluded: [], spansDiffer: false, prior: { change: null }, weDates: {} };
      num = numberHTML(m, { artistId: r.artistId, artistName: r.artistName, all: true, card: null, label: 'Streams gained', size: 'md' });
    }
    return '<li class="dk-row" data-row>'
      + kit.artistAvatar({ name: r.artistName }, { size: 24, decorative: true })
      + '<span class="dk-row__who">' + name
      + (r.span && r.span.words ? '<span class="dk-row__span mono">' + escapeHtml(r.span.words) + '</span>' : '') + '</span>'
      + '<span class="dk-row__num">' + num + '</span>'
      + '</li>';
  }).join('');
  const more = model && model.more > 0
    ? '<div class="dk-hero__more">' + kit.button({ label: 'and ' + model.more + ' more', kind: 'plain', size: 'sm', action: 'chrome-wsmenu' }) + '</div>'
    : '';
  return '<div class="dk-hero dk-hero--all"><ul class="dk-rows" data-list-keys>' + rows + '</ul>' + more + '</div>';
}

// ── motion after a paint (Task 4b) ──────────────────────────────────────────
//
// heroAfterPaint(card, { patched }) runs after the board puts the hero card on
// the page: after a widget rerender (`patched: true`, handlers.js
// patchWidgetCard) and after a whole board paint (`patched: false`,
// mountBoard / rerenderBoard). It keeps what the last paint showed for the
// artist and, only while Today is visible and motion is full:
//   · rolls the number from the old value to the new (kit.rollTo), and only
//     on a widget rerender: a first paint or a full render never rolls;
//   · moves the bars from their old heights to the new over --dur-chart
//     (600), on a data or a scope change. The first paint sets the heights
//     with no move and marks the bars `data-settled`.
// Under Fades only, Instant and Reduce Motion the new value and heights are
// simply shown. Another artist's paint is not a change of this one.
let _painted = null; // { artistId, value, geo: [{ y, h }] }

function motionOn() {
  const d = typeof document !== 'undefined' ? document : null;
  if (!d || d.visibilityState !== 'visible') return false;
  try { return motionAllowed().kind === 'full'; } catch (_) { return false; }
}

function rollFrom(numHost, from, to) {
  const root = numHost && numHost.querySelector('.kit-roll');
  if (!root || !root.parentNode) return false;
  // Put the old value's digits back in place of the new markup, then roll.
  const old = nodesFromMarkup(kit.stat({ value: from }), root.ownerDocument);
  const oldRoot = old[0] && typeof old[0].querySelector === 'function' ? old[0].querySelector('.kit-roll') : null;
  if (!oldRoot) return false;
  oldRoot.parentNode.removeChild(oldRoot);
  root.parentNode.insertBefore(oldRoot, root);
  root.parentNode.removeChild(root);
  if (typeof oldRoot.getBoundingClientRect === 'function') oldRoot.getBoundingClientRect(); // commit the old digits
  return kit.rollTo(oldRoot, to) === true;
}

function moveBars(rects, from) {
  for (let i = 0; i < rects.length; i += 1) {
    const r = rects[i];
    r.style.transition = 'none';
    r.style.y = from[i].y + 'px';
    r.style.height = from[i].h + 'px';
  }
  if (rects[0] && typeof rects[0].getBoundingClientRect === 'function') rects[0].getBoundingClientRect();
  for (let i = 0; i < rects.length; i += 1) {
    const r = rects[i];
    r.style.transition = 'y var(--dur-chart) var(--ease-standard), height var(--dur-chart) var(--ease-standard)';
    r.style.y = r.getAttribute('y') + 'px';
    r.style.height = r.getAttribute('height') + 'px';
  }
}

// ── the bars fit their plane (live look 2, 2026-11-17) ──────────────────────
//
// The plane's height is what the tile has left under the number and its
// lines, and it differs at every width and in edit mode. A fixed-viewBox SVG
// scaled to the plane's width took its height from its aspect, not from the
// plane, so the zero line, the bar feet and the axis labels fell below the
// frame. After a paint the bars are drawn again at the plane's own pixel size:
// the chart's chrome (top pad, axis band) is kept and the plot takes the rest,
// so a short plane draws a shorter chart, never a cut one. A plane too short
// for a plot that can still be read draws no bars at all.
export const HERO_MIN_PLOT = 28;
const FIT_ATTR = 'data-fit';

/** heroBarsGeometry(weekly, markers, { width, height }) -> { html, plotH } | null. */
export function heroBarsGeometry(weekly, markers, { width, height } = {}) {
  const w = Math.floor(Number(width));
  const h = Math.floor(Number(height));
  if (!weekly || !(w > 0) || !(h > 0)) return null;
  const opts = { ...BARS_OPTS, markers: Array.isArray(markers) ? markers : [], width: w };
  const probe = renderWeeklyBars(weekly, { ...opts, height: 100 });
  const vb = /viewBox="0 0 [\d.]+ ([\d.]+)"/.exec(probe);
  if (!vb) return null;
  const chrome = Number(vb[1]) - 100;
  const plotH = h - chrome;
  if (!(plotH >= HERO_MIN_PLOT)) return { html: '', plotH };
  return { html: renderWeeklyBars(weekly, { ...opts, height: plotH }), plotH };
}

function fitHeroBars(barsHost, artistId) {
  if (!barsHost || typeof barsHost.querySelector !== 'function') return false;
  const input = _barsInput.get(artistId);
  const w = Math.floor(Number(barsHost.clientWidth));
  const h = Math.floor(Number(barsHost.clientHeight));
  if (!input || !(w > 0) || !(h > 0)) return false;
  const key = w + 'x' + h;
  if (barsHost.getAttribute(FIT_ATTR) === key) return false;
  const g = heroBarsGeometry(input.weekly, input.markers, { width: w, height: h });
  if (!g) return false;
  const doc = barsHost.ownerDocument;
  while (barsHost.firstChild) barsHost.removeChild(barsHost.firstChild);
  for (const n of nodesFromMarkup(g.html, doc)) barsHost.appendChild(n);
  barsHost.setAttribute(FIT_ATTR, key);
  return true;
}

let _barsRO = null;
function watchBars(barsHost, artistId) {
  if (typeof ResizeObserver !== 'function' || !barsHost) return;
  if (!_barsRO) {
    _barsRO = new ResizeObserver((entries) => {
      for (const e of entries) {
        const host = e.target;
        if (!host.isConnected) { _barsRO.unobserve(host); continue; }
        const hero = host.closest ? host.closest('.dk-hero[data-artist]') : null;
        fitHeroBars(host, hero ? hero.getAttribute('data-artist') || '' : '');
      }
    });
  }
  _barsRO.observe(barsHost);
}

/** heroAfterLayout(card) -> true when the bars were drawn again (every paint, edit mode included). */
export function heroAfterLayout(card) {
  if (!card || typeof card.querySelector !== 'function') return false;
  const hero = card.querySelector('.dk-hero[data-artist]');
  const plane = hero ? hero.querySelector('.dk-hero__bars') : null;
  if (!plane) return false;
  const artistId = hero.getAttribute('data-artist') || '';
  const fitted = fitHeroBars(plane, artistId);
  watchBars(plane, artistId);
  return fitted;
}

export function heroAfterPaint(card, { patched = false } = {}) {
  const out = { rolled: false, moved: false };
  if (!card || typeof card.querySelector !== 'function') return out;
  const hero = card.querySelector('.dk-hero[data-artist]');
  if (!hero) { _painted = null; return out; }
  const artistId = hero.getAttribute('data-artist') || '';
  const plane = hero.querySelector('.dk-hero__bars');
  if (plane) { out.fitted = fitHeroBars(plane, artistId); watchBars(plane, artistId); }
  const numHost = hero.querySelector('.dk-hero__num');
  const value = numHost ? numHost.getAttribute('data-num-value') : null;
  const barsHost = hero.querySelector('.dk-hero__bars');
  const rects = barsHost ? Array.from(barsHost.querySelectorAll('rect.ck-wk__bar')) : [];
  const geo = rects.map((r) => ({ y: Number(r.getAttribute('y')), h: Number(r.getAttribute('height')) }));
  const prev = _painted && _painted.artistId === artistId ? _painted : null;
  if (prev && motionOn()) {
    if (patched && isNum(value) && isNum(prev.value) && Number(prev.value) !== Number(value)) {
      out.rolled = rollFrom(numHost, Number(prev.value), Number(value));
    }
    const changed = prev.geo.length === geo.length && geo.length > 0
      && geo.some((g, i) => g.y !== prev.geo[i].y || g.h !== prev.geo[i].h)
      && geo.every((g) => Number.isFinite(g.y) && Number.isFinite(g.h));
    if (changed) { moveBars(rects, prev.geo); out.moved = true; }
  }
  if (barsHost && !barsHost.hasAttribute('data-settled')) barsHost.setAttribute('data-settled', '');
  _painted = { artistId, value, geo };
  return out;
}

/** Test seam. */
export function resetHeroPaintForTest() { _painted = null; }

function headActions() {
  return kit.button({ label: 'Open Releases ›', kind: 'quiet', size: 'sm', action: 'route', dataAttrs: { route: 'music' } });
}

const capFor = (size) => (size === '2x1' ? 2 : 3);

registerWidget(HERO_ID, {
  title: 'Streams gained',
  sub: 'Streams gained across services, with the span each number covers.',
  cat: 'Catalog',
  sizes: ['2x1', '2x2'],
  defaultSize: '2x2',
  multi: false,
  quiet: false,
  inverse: true,
  headActions,
  afterPaint: heroAfterPaint,
  afterLayout: heroAfterLayout,
  async load(cfg, api) {
    const ctx = deskContext();
    const accountId = api && api.accountId ? String(api.accountId) : activeWorkspaceId();
    if (ctx.activeArtistId === null && workspaces().length > 1) {
      const artists = workspaces().map((w) => ({ id: String(w.id), name: w.name }));
      const shown = artists.slice(0, capFor(api && api.size));
      const settled = await Promise.allSettled(shown.map((a) => loadCatalogCard(a.id)));
      const cards = {};
      shown.forEach((a, i) => {
        cards[a.id] = settled[i].status === 'fulfilled' ? settled[i].value : { error: String((settled[i].reason && settled[i].reason.message) || 'read failed') };
      });
      return { mode: 'all', artists, cards };
    }
    const card = await loadCatalogCard(accountId);
    return { mode: 'one', artistId: accountId, card };
  },
  render(cfg, item, data) {
    const ctx = deskContext();
    const size = (item && item.size) || '2x2';
    if (data && data.mode === 'all') {
      return deskStreamsAllRender(heroRowsModel(data.cards, { artists: data.artists, cap: capFor(size) }));
    }
    const artistId = data && data.artistId ? String(data.artistId) : activeWorkspaceId();
    const ws = workspaces().filter((w) => String(w.id) === String(artistId))[0];
    return heroBodyHTML(data ? data.card : null, {
      artistId, artistName: ws ? ws.name : activeWorkspaceName(), size, scope: ctx.scope, chartWindows: ctx.chartWindows,
    });
  },
});

/**
 * deskStreamsRender(card, { artistName, artistId, size, error }) -> the whole
 * framed tile for one artist, as the board draws it in view mode (a test and
 * kit-page seam). `error` draws the failed-read face.
 */
export function deskStreamsRender(card, { artistName = 'Juniper Vale', artistId = 'a', size = '2x2', error } = {}) {
  const item = { iid: HERO_ID + '#1', tpl: HERO_ID, size, cfg: {} };
  const entry = error !== undefined
    ? { phase: 'error', value: null, error: String(error) }
    : { phase: 'ready', value: { mode: 'one', artistId, card, artistName }, error: null };
  // The render reads the artist's name from the workspace list; the seam
  // passes it through the body directly.
  if (entry.phase === 'ready') {
    const body = heroBodyHTML(card, { artistName, artistId, size });
    return widgetHTML(item, { c: 0, r: 0, w: 2, h: size === '2x2' ? 2 : 1 }, { data: { [item.iid]: entry } }, body);
  }
  return widgetHTML(item, { c: 0, r: 0, w: 2, h: 2 }, { data: { [item.iid]: entry } });
}
