// screens/today/widgets/desk-unusual.js — 1.9 Plan D, Today Task 9: Unusual
// moves (template `desk-unusual`).
//
// SMALL BARS, ONE PER MOVE. The moves are the weekly brief's own ranked cards
// for the board's artist (today-brief-adapter.js `briefs[].brief.cards`, the
// read model's cross-kind ranking by `distance`; the composed
// `whatChanged.{ top, more }` when the per-artist brief is not there). A
// bar's height is the move's `distance`: how many times the move clears its
// own unusual bar (weekly-brief-read-model.js `_distance`, its rank basis).
// Moves of different kinds are never set on one raw-count axis. The farthest
// move is in accent, and its own line is drawn under the bars: the read
// model's headline (a release title the person typed drawn as a quote) and
// its change chip. Words are the read model's; no cause word is built here.
//
// An "also unusual" row of the brief carries no `distance` (the read model's
// `_alsoRow`), so it has no height to draw: it is counted in "Review N ›" and
// is not drawn here. What changed › Audience (desk-changed.js
// unusualFromBrief) leaves out exactly the audience moves drawn here, so a
// move is never in both tiles and never in neither.
//
// "Review N ›" in the head (N: every row the review lists for this artist,
// every ranked card and every also-unusual row) opens the tile's own review
// sheet (screens/today/unusual-review.js, T11), which keeps the door to "What
// else happened" for the brief's week; the tile and each bar carry
// data-we-from / data-we-to (and a bar its series), so W on a focused bar
// opens What else happened directly. Nothing here starts a capture, a sync or a read: the tile has no load() and draws the
// brief already read on this Mac. A failed brief read is a gap in words.
//
// No DOM, no window.api.

import { registerWidget, widgetHTML } from '../board.js';
import * as kit from '../../../components/kit/index.js';
import { numAttrs } from '../../../components/number-menu.js';
import { escapeHtml } from '../../../lib.js';
import { fmtDay, fmtRounded } from '../../../lib/passport-format.js';
import { sourceCardFrom } from '../../../adapters/_shared/source-card.js';
import { isRoundedServiceKey } from '../../../adapters/_shared/platform-registry.js';
import { deskContext, setDeskSourceCard } from '../desk-context.js';
import { activeWorkspaceId, workspaces } from '../workspace.js';

export const UNUSUAL_ID = 'desk-unusual';
const EMPTY_LINE = 'No unusual moves in the latest captures.';
const HEIGHT_NOTE = 'Height: how far past its usual range.';
const RE_DAY = /^\d{4}-\d{2}-\d{2}$/;

const arr = (v) => (Array.isArray(v) ? v : []);
const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const idOf = (c) => (c && (c.id != null ? String(c.id) : (c.key != null ? String(c.key) : '')));
// A rounded service (YouTube Music, any spelling) states no weekly change, so
// its move is never an unusual move (Today WB I-1). Read from the card's
// platform, its kicker, or the service in a `streams:` / `release:` /
// `audience:` ref. YouTube itself (rounded subscriber counts) is not one.
const SERVICE_REF = /^(?:streams|release|audience):([^:]+)/;
function isRoundedMove(c) {
  const k = c && c.kicker && typeof c.kicker === 'object' ? c.kicker : {};
  if (isRoundedServiceKey(c && c.platform) || isRoundedServiceKey(k.platform)) return true;
  const m = SERVICE_REF.exec(idOf(c));
  return !!(m && isRoundedServiceKey(m[1]));
}
const listed = (c) => c && idOf(c) && !isRoundedMove(c);
const sameArtist = (c, artistId) => artistId == null || c.artistId == null || String(c.artistId) === String(artistId);

function weekOf(brief) {
  const w = brief && brief.week;
  if (w && RE_DAY.test(String(w.from || '')) && RE_DAY.test(String(w.to || ''))) return { from: String(w.from), to: String(w.to) };
  return null;
}

function moveOf(c) {
  const change = c.change && typeof c.change === 'object' && isNum(c.change.value) ? c.change : null;
  const level = c.readings && c.readings.new && isNum(c.readings.new.value) ? Number(c.readings.new.value) : null;
  return {
    id: idOf(c),
    kind: String(c.kind || ''),
    distance: Number(c.distance),
    headline: String(c.headline || c.sentence || ''),
    releaseTitle: c.releaseTitle ? String(c.releaseTitle) : null,
    level,
    asOf: c.readings && c.readings.new && RE_DAY.test(String(c.readings.new.date || '')) ? String(c.readings.new.date) : null,
    change: change ? Number(change.value) : null,
    rounded: !!(change && change.rounded),
  };
}

/**
 * unusualModel(brief, { artistId, artistName, allArtists }) ->
 *   { state: 'ok' | 'unread' | 'loading', moves, total, week, artistId, artistName, allArtists }.
 * `brief` is the composed Today brief VM; `moves` are this artist's ranked
 * cards that carry a distance, farthest first; `total` every move the read
 * model counted for the artist (the Review count).
 */
export function unusualModel(brief, { artistId = null, artistName = null, allArtists = false } = {}) {
  const base = { moves: [], total: 0, week: null, artistId, artistName, allArtists: !!allArtists };
  if (brief === undefined || brief === null) return { ...base, state: 'loading' };
  if (brief.error) return { ...base, state: 'unread' };
  const failed = arr(brief.errors).filter((e) => e && (artistId == null || String(e.artistId) === String(artistId)));
  const own = artistId == null ? null : arr(brief.briefs).find((b) => b && String(b.artistId) === String(artistId));
  const name = artistName || (own && own.artistName) || (failed[0] && failed[0].artistName) || null;
  if (failed.length || (own && !(own.brief && own.brief.ok))) return { ...base, artistName: name, state: 'unread' };
  const { cards, also, week } = reviewListOf(brief, own, artistId);
  const moves = cards.filter((c) => c && isNum(c.distance) && Number(c.distance) > 0 && idOf(c)).map(moveOf);
  moves.sort((a, b) => b.distance - a.distance);
  // T11: "Review N" counts the rows the review lists (every card and every
  // also-unusual row), so N is what the person finds when they open it.
  return { ...base, artistName: name, state: 'ok', moves, total: cards.length + also.length, week };
}

// The rows the review lists for one artist: every ranked card, then every
// "also unusual" row (ranks 5 to 8 and the ones past rank 8 the read model
// still names), and how many it counted but does not name. The one list the
// tile, its bars, "Review N", the sheet and What changed › Audience read: a
// rounded service's move is left out here, so they can never disagree.
function reviewListOf(brief, own, artistId) {
  if (own) {
    const b = own.brief;
    const seen = new Set();
    const also = arr(b.alsoUnusual).concat(arr(b.moreUnusualList))
      .filter((r) => listed(r) && !seen.has(idOf(r)) && seen.add(idOf(r)));
    const named = arr(b.moreUnusualList).length;
    return {
      cards: arr(b.cards).filter(listed),
      also,
      notListed: Math.max(0, (Number(b.moreUnusual) || 0) - named),
      week: weekOf(b),
    };
  }
  // No per-artist brief: the composed list, this artist's rows only.
  const wc = brief.whatChanged && typeof brief.whatChanged === 'object' ? brief.whatChanged : {};
  return {
    cards: [wc.top].concat(arr(wc.more)).filter((c) => listed(c) && sameArtist(c, artistId)),
    also: arr(wc.also).filter((c) => listed(c) && sameArtist(c, artistId)),
    notListed: 0,
    week: weekOf(brief),
  };
}

/**
 * unusualReviewModel(brief, { artistId, artistName, allArtists }) ->
 *   { state, lead, moves, also, count, notListed, week, artistId, artistName, allArtists }.
 * What "Review N" opens (screens/today/unusual-review.js draws it): the lead
 * card, every other card in rank order, every also-unusual row. `count` is
 * the rows listed (the N on the button). Read from the brief already on this
 * Mac; nothing is read here.
 */
export function unusualReviewModel(brief, scope = {}) {
  const vm = unusualModel(brief, scope);
  const out = { state: vm.state, lead: null, moves: [], also: [], count: 0, notListed: 0, week: vm.week,
    artistId: vm.artistId, artistName: vm.artistName, allArtists: vm.allArtists };
  if (vm.state !== 'ok') return out;
  const own = vm.artistId == null ? null : arr(brief.briefs).find((b) => b && String(b.artistId) === String(vm.artistId));
  const list = reviewListOf(brief, own, vm.artistId);
  out.lead = list.cards[0] || null;
  out.moves = list.cards.slice(1);
  out.also = list.also;
  out.count = list.cards.length + list.also.length;
  out.notListed = list.notListed;
  return out;
}

// ── drawing ──────────────────────────────────────────────────────────────────

const weAttrs = (week, accountId, series) => (week
  ? ' data-we-from="' + escapeHtml(week.from) + '" data-we-to="' + escapeHtml(week.to) + '"'
    + (series ? ' data-we-series="' + escapeHtml(series) + '"' : '')
    + (accountId ? ' data-we-account="' + escapeHtml(accountId) + '"' : '')
  : '');

/** The read model's headline, with a typed release title drawn as a quote. */
function lineWords(m) {
  const h = m.headline;
  if (m.releaseTitle && h.startsWith(m.releaseTitle) && !h.startsWith('“')) {
    return '“' + m.releaseTitle + '”' + h.slice(m.releaseTitle.length);
  }
  return h;
}

// One source card for the figure (T11 M-U2), as What changed registers one per
// row: the move's last reading day, rounded for a rounded service, its window.
function registerMoveCard(m, vm) {
  const id = UNUSUAL_ID + '-' + (vm.artistId || 'artist') + '-' + m.id;
  const card = sourceCardFrom(
    { dataThrough: m.asOf || null, precision: m.rounded ? 'rounded' : 'exact', basis: 'window' },
    { id },
  );
  setDeskSourceCard(id, card);
  return card ? id : null;
}

function chipHTML(m, vm) {
  if (m.change === null) return '';
  const week = vm.week;
  const span = week ? fmtDay(week.from) + ' → ' + fmtDay(week.to) : 'this week';
  const src = registerMoveCard(m, vm);
  // The menu carries the figure the eye sees: the level, with the change as
  // its chip (T11 M-U2). No level read: the menu falls back to the change.
  const attrs = numAttrs({
    ref: 'today-unusual:' + (vm.artistId || 'artist') + ':' + m.id + ':' + (week ? week.from + '..' + week.to : ''),
    value: m.level !== null ? m.level : m.change,
    label: (m.headline || m.id) + ' (' + (vm.artistName || 'this artist') + ', ' + span + ')',
    asOf: m.asOf,
    src,
    accountId: vm.artistId || null,
    we: week ? { from: week.from, to: week.to, series: m.id, accountId: vm.artistId || null } : null,
  });
  const fig = kit.stat({
    label: '', value: m.level, delta: { value: m.change, rounded: m.rounded },
    format: m.rounded ? (v) => fmtRounded(v) : undefined,
    source: src ? { id: src } : null,
  });
  return '<span class="dk-um__chip"' + attrs + '>' + fig + '</span>';
}

/** deskUnusualBody(vm, { size }) -> the tile's body. */
export function deskUnusualBody(vm, { size = '1x1' } = {}) {
  const m = vm && typeof vm === 'object' ? vm : { state: 'loading' };
  if (m.state === 'loading') {
    return '<div class="wload" data-absence="loading" role="status"><span class="kit-vh">Loading</span>'
      + kit.skeleton({ kind: 'tile' }) + '</div>';
  }
  const scopeNote = m.allArtists && m.artistName
    ? '<p class="dk-um__for">' + escapeHtml('For ' + m.artistName + '.') + '</p>' : '';
  if (m.state === 'unread') {
    const who = m.artistName ? ' for ' + m.artistName : '';
    return '<div class="dk-um dk-um--gap">' + scopeNote
      + kit.stat({ label: 'Unusual moves', value: null })
      + '<p class="dk-um__note">' + escapeHtml('Unusual moves could not be read' + who + '.') + '</p></div>';
  }
  const tileWe = weAttrs(m.week, m.artistId, null);
  if (!m.moves.length) {
    return '<div class="dk-um dk-um--none"' + tileWe + '>' + scopeNote
      + kit.emptyState({ line: EMPTY_LINE })
      + (m.total > 0 ? '<p class="dk-um__note">' + escapeHtml('Each one is listed in the review.') + '</p>' : '')
      + '</div>';
  }
  const max = m.moves[0].distance;
  const bars = m.moves.map((mv, i) => {
    const h = Math.max(0.04, mv.distance / max).toFixed(3);
    return '<li class="dk-um__bar' + (i === 0 ? ' is-accent' : '') + '" data-row tabindex="' + (i === 0 ? '0' : '-1') + '"'
      + ' data-move="' + escapeHtml(mv.id) + '"' + weAttrs(m.week, m.artistId, mv.id)
      + ' aria-label="' + escapeHtml(mv.headline || mv.id) + '" style="--h:' + h + '"></li>';
  }).join('');
  const top = m.moves[0];
  return '<div class="dk-um dk-um--' + (size === '2x1' ? 'wide' : 'square') + '"' + tileWe + '>' + scopeNote
    + '<ul class="dk-um__bars" data-list-keys aria-label="Unusual moves, farthest first">' + bars + '</ul>'
    + '<p class="dk-um__note">' + HEIGHT_NOTE + '</p>'
    + '<div class="dk-um__line"><p class="dk-um__words">' + escapeHtml(lineWords(top)) + '</p>' + chipHTML(top, m) + '</div>'
    + '</div>';
}

/**
 * deskUnusualHead(vm) -> "Review N ›", or ''. It opens the tile's own review
 * sheet (screens/today/unusual-review.js, T11), which lists every move and
 * keeps the door to What else happened for the week.
 */
export function deskUnusualHead(vm) {
  if (!vm || vm.state !== 'ok' || !(vm.total > 0)) return '';
  const dataAttrs = vm.week ? { 'we-from': vm.week.from, 'we-to': vm.week.to } : {};
  if (vm.artistId) dataAttrs['review-account'] = vm.artistId;
  return kit.button({
    label: 'Review ' + vm.total + ' ›', kind: 'plain', size: 'sm', action: 'today-unusual-review', dataAttrs,
    ariaLabel: 'Review ' + vm.total + ' unusual ' + (vm.total === 1 ? 'move' : 'moves'),
  });
}

/** The board's artist: the chosen one, else the board's own workspace. */
function boardScope() {
  const ctx = deskContext();
  const artistId = ctx.activeArtistId || activeWorkspaceId() || null;
  const ws = artistId ? workspaces().filter((w) => String(w.id) === String(artistId))[0] : null;
  return {
    artistId,
    artistName: ws ? ws.name : null,
    allArtists: ctx.activeArtistId === null && workspaces().length > 1,
  };
}

/** unusualFromContext() -> the model for the board, from the desk context. */
export function unusualFromContext() {
  return unusualModel(deskContext().brief, boardScope());
}

registerWidget(UNUSUAL_ID, {
  title: 'Unusual moves',
  sub: 'Moves past their usual range this week, farthest first.',
  cat: 'Catalog',
  sizes: ['1x1', '2x1'],
  defaultSize: '2x1',
  multi: false,
  quiet: false,
  headActions() { return deskUnusualHead(unusualFromContext()); },
  render(cfg, item) {
    const b = deskContext().brief;
    if (b && b.error) {
      return '<div class="wfail-face" data-absence="section-error">'
        + kit.banner({ tone: 'broken', live: true, text: 'Couldn’t read unusual moves.' }) + '</div>';
    }
    return deskUnusualBody(unusualFromContext(), { size: (item && item.size) || '1x1' });
  },
});

/** deskUnusualRender(vm, { size }) -> the framed tile (a test and kit-page seam). */
export function deskUnusualRender(vm, { size = '1x1' } = {}) {
  const item = { iid: UNUSUAL_ID + '#1', tpl: UNUSUAL_ID, size, cfg: {} };
  return widgetHTML(item, { c: 0, r: 0, w: size === '2x1' ? 2 : 1, h: 1 }, {}, deskUnusualBody(vm, { size }));
}
