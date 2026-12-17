// screens/today/unusual-review.js — the Unusual moves review (1.9 Plan D,
// Today T11). "Review N ›" on the Unusual moves tile opens this sheet.
//
// WHAT IT LISTS (widgets/desk-unusual.js unusualReviewModel, the brief
// already read on this Mac; nothing is read here): the lead card (a post: its
// multiplier, its views and the usual line, the caption as a quote and Open
// post; an account: its change, level, usual line and Readings), every other
// ranked move with its Readings or Open post door, and every "also unusual"
// row with its Open action. N on the button is the number of rows listed;
// moves the read model counted but does not name are said in one line. No bar
// is drawn here: a row carries its figure, never a height. The door to What
// else happened for the brief's week stays in the sheet's foot.
//
// The content is the brief band's old row renderers (git 39cd3823,
// brief-view.js _leadCardHTML, _accountCardHTML, _alsoRowHTML) rebuilt on kit
// pieces (card, tray, stat, platform tile, button); none of the band's
// classes come back.
//
// ONE SHEET HOST. openSheetHost (components/sheet-host.js) in
// #today-sheet-root on <body>: a modal layer, Escape closes it and focus goes
// back to "Review N" (re-found by its action after a repaint). Its close
// action `today-unusual-review-close` and the open action are Today route
// actions. Every figure keeps its source card (handed to the host), its
// window and its artist (numAttrs). Names and titles are escaped; the
// owner's own words (a caption, a release title) are quotes.

import * as kit from '../../components/kit/index.js';
import { openSheetHost } from '../../components/sheet-host.js';
import { numAttrs } from '../../components/number-menu.js';
import { registerRouteActions } from '../../core/events.js';
import { sourceCardFrom } from '../../adapters/_shared/source-card.js';
import { exact } from '../../adapters/_shared/format.js';
import { escapeHtml } from '../../lib.js';
import { fmtDay, fmtRounded, fmtSigned } from '../../lib/passport-format.js';
import { unusualReviewModel, unusualFromContext } from './widgets/desk-unusual.js';
import { deskContext } from './desk-context.js';
import { deskPlatformTile } from './platform-mark.js';
import { activeWorkspaceId, workspaces } from './workspace.js';

export const REVIEW_ROOT_ID = 'today-sheet-root';
export const REVIEW_SHEET_ID = 'today-unusual-review';
const OPEN_ACTION = 'today-unusual-review';
const TITLE = 'Unusual moves';
const RE_DAY = /^\d{4}-\d{2}-\d{2}$/;

const isNum = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));
const plural = (n, one, many) => n + ' ' + (n === 1 ? one : many);
const kebab = (k) => String(k).replace(/([a-z0-9])([A-Z])/g, '$1-$2').toLowerCase();

let _host = null;

function platformTileOf(k) {
  const id = (k && k.platform) || 'platform';
  const label = (k && k.platformName) || String(id);
  return deskPlatformTile(id, { label, size: 20 });
}

// The read model's door as a kit button; its params as data-* (kebab case).
function doorButton(door, label) {
  if (!door || !door.route) return '';
  const dataAttrs = { route: String(door.route) };
  const params = door.params && typeof door.params === 'object' ? door.params : {};
  for (const [k, v] of Object.entries(params)) {
    const name = kebab(k);
    if (!/^[a-z0-9-]+$/.test(name) || name === 'route' || v == null || typeof v === 'object') continue;
    dataAttrs[name] = String(v);
  }
  return kit.button({ label: label + ' ›', kind: 'plain', size: 'sm', action: 'route', dataAttrs,
    ariaLabel: door.label ? String(door.label) : undefined });
}

function spanWords(week) {
  return week ? fmtDay(week.from) + ' → ' + fmtDay(week.to) : 'this week';
}

// One source card per figure, collected for the host (never the screen's).
function cardFor(cards, id, { dataThrough = null, rounded = false } = {}) {
  const card = sourceCardFrom(
    { dataThrough: RE_DAY.test(String(dataThrough || '')) ? dataThrough : null, precision: rounded ? 'rounded' : 'exact', basis: 'window' },
    { id },
  );
  if (!card) return null;
  cards.set(id, card);
  return id;
}

// The figure's own window for its number menu (Today WB M-7): a move's
// readings window, a level's "to <date>", else the brief's week.
function figureSpan(m, { span = null, levelTo = null } = {}) {
  if (span) return String(span);
  if (RE_DAY.test(String(levelTo || ''))) return 'to ' + fmtDay(levelTo);
  return spanWords(m.week);
}

function figureHTML(m, { value, delta = null, label, asOf, rounded, cards, key, size = 'md', format, span = null, levelTo = null }) {
  if (!isNum(value)) return kit.stat({ label: '', value: null, size });
  const src = cardFor(cards, REVIEW_SHEET_ID + '-' + (m.artistId || 'artist') + '-' + key, { dataThrough: asOf, rounded });
  const attrs = numAttrs({
    ref: 'today-unusual-review:' + (m.artistId || 'artist') + ':' + key + ':' + (m.week ? m.week.from + '..' + m.week.to : ''),
    value: Number(value),
    label: label + ' (' + (m.artistName || 'this artist') + ', ' + figureSpan(m, { span, levelTo }) + ')',
    asOf: RE_DAY.test(String(asOf || '')) ? asOf : null,
    src,
    accountId: m.artistId || null,
    we: m.week ? { from: m.week.from, to: m.week.to, series: key, accountId: m.artistId || null } : null,
  });
  const fig = kit.stat({ label: '', value: Number(value), delta, size, source: src ? { id: src } : null,
    format: format || (rounded ? (v) => fmtRounded(v) : undefined) });
  return '<span class="uv-fig"' + attrs + '>' + fig + '</span>';
}

/** The read model's headline, with a typed release title drawn as a quote. */
function headlineWords(c) {
  const h = String(c.headline || c.sentence || '');
  const t = c.releaseTitle ? String(c.releaseTitle) : '';
  if (t && h.startsWith(t) && !h.startsWith('“')) return '“' + t + '”' + h.slice(t.length);
  return h;
}

function whoOf(k) {
  const acct = k && typeof k.account === 'string' ? k.account.trim() : '';
  const persona = k && typeof k.persona === 'string' ? k.persona.trim() : '';
  // A persona name is never drawn as a handle (the band's rule).
  return acct && acct.toLowerCase() !== persona.toLowerCase() ? acct : ((k && k.platformName) || '');
}

// The lead post (the band's _leadPostHTML, on kit pieces).
function leadPostHTML(c, m, cards) {
  const p = c.post || {};
  const fig = p.figure || {};
  const ratio = Number(p.ratio);
  const shown = p.badge && p.badge.text ? String(p.badge.text)
    : (Number.isFinite(ratio) ? (ratio >= 10 ? Math.round(ratio) : Math.round(ratio * 10) / 10) + '×' : '');
  const noun = fig.label || p.metricLabel || 'views';
  const usual = c.usualLine ? String(c.usualLine).replace(/^Usual:\s*/, 'usual ') : '';
  const views = isNum(fig.value)
    ? figureHTML(m, { value: fig.value, label: exact(fig.value) + ' ' + noun + ' on this post', asOf: fig.date, rounded: false,
      cards, key: c.id, format: (v) => exact(v) + ' ' + noun, size: 'sm', levelTo: fig.date })
    : '';
  const body = '<div class="uv-lead__head">' + platformTileOf(c.kicker)
    + '<span class="uv-who">' + escapeHtml(whoOf(c.kicker)) + '</span>'
    + (fig.date ? '<span class="uv-when mono">' + escapeHtml(noun + ' to ' + fmtDay(fig.date)) + '</span>' : '') + '</div>'
    + (p.caption ? '<p class="uv-quote">' + escapeHtml('“' + p.caption + '”') + '</p>' : '')
    + '<p class="uv-lead__x"><span class="uv-x mono">' + escapeHtml(shown) + '</span>'
    + '<span class="uv-lead__sub">' + views + (usual ? '<span class="uv-usual">' + escapeHtml(' · ' + usual) + '</span>' : '') + '</span></p>'
    + '<p class="uv-words">' + escapeHtml(headlineWords(c)) + '</p>'
    + '<div class="uv-doors">' + doorButton(c.door, 'Open post') + '</div>';
  return kit.card({ tag: 'article', cls: 'uv-lead', body, attrs: { 'data-review-row': String(c.id) } });
}

// A ranked move that is not a post (the band's _accountCardHTML, on kit
// pieces): its change as the chip on its newer reading, the readings window,
// the usual line, and Readings.
function moveBody(c, m, cards) {
  const ch = c.change && typeof c.change === 'object' && isNum(c.change.value) ? c.change : null;
  const nw = c.readings && c.readings.new;
  const level = nw && isNum(nw.value) ? Number(nw.value) : null;
  const fig = level !== null || ch
    ? figureHTML(m, {
      value: level !== null ? level : ch.value,
      delta: level !== null && ch ? { value: Number(ch.value), rounded: !!ch.rounded } : null,
      label: headlineWords(c) || String(c.id), asOf: nw && nw.date, rounded: !!(ch && ch.rounded), cards, key: c.id,
      span: c.readings && c.readings.text ? c.readings.text : null, levelTo: level !== null && !ch && nw ? nw.date : null,
    })
    : '';
  const sub = [c.readings && c.readings.text, c.usualLine].filter(Boolean).join(' · ');
  return '<div class="uv-row__head">' + platformTileOf(c.kicker) + '<span class="uv-who">' + escapeHtml(whoOf(c.kicker)) + '</span>' + fig + '</div>'
    + '<p class="uv-words">' + escapeHtml(headlineWords(c)) + '</p>'
    + (sub ? '<p class="uv-sub">' + escapeHtml(sub) + '</p>' : '');
}

function leadHTML(c, m, cards) {
  if (c.kind === 'post' && c.post) return leadPostHTML(c, m, cards);
  return kit.card({ tag: 'article', cls: 'uv-lead', attrs: { 'data-review-row': String(c.id) },
    body: moveBody(c, m, cards) + '<div class="uv-doors">' + doorButton(c.door, 'Readings') + '</div>' });
}

function moveRowHTML(c, m, cards) {
  const post = c.kind === 'post' && c.post;
  const body = post
    ? '<div class="uv-row__head">' + platformTileOf(c.kicker) + '<span class="uv-who">' + escapeHtml(whoOf(c.kicker)) + '</span></div>'
      + '<p class="uv-words">' + escapeHtml(headlineWords(c)) + '</p>'
    : moveBody(c, m, cards);
  return '<li class="uv-row" data-row tabindex="-1" data-review-row="' + escapeHtml(String(c.id)) + '">'
    + body + '<div class="uv-doors">' + doorButton(c.door, post ? 'Open post' : 'Readings') + '</div></li>';
}

// An "also unusual" row (the band's _alsoRowHTML): handle or title, its own
// signed change, the read model's sentence and window, and Open.
function alsoRowHTML(r, m, cards) {
  const k = r.kicker || {};
  const acct = typeof k.account === 'string' ? k.account.trim() : '';
  const persona = typeof k.persona === 'string' ? k.persona.trim() : '';
  const handle = acct && acct.toLowerCase() !== persona.toLowerCase() ? acct : '';
  const name = handle || (r.releaseTitle ? '“' + r.releaseTitle + '”' : (k.platformName || 'Unusual move'));
  const ch = r.change && typeof r.change === 'object' && isNum(r.change.value) ? r.change : null;
  const fig = ch
    ? figureHTML(m, { value: ch.value, label: (r.sentence || name) + ', change', asOf: null, rounded: !!ch.rounded, cards, key: r.id,
      format: (v) => (ch.rounded ? '≈ ' : '') + fmtSigned(v), size: 'sm' })
    : '';
  return '<li class="uv-row uv-row--also" data-row tabindex="-1" data-review-row="' + escapeHtml(String(r.id)) + '">'
    + '<div class="uv-row__head">' + platformTileOf(k) + '<span class="uv-who">' + escapeHtml(name) + '</span>' + fig + '</div>'
    + (r.sentence ? '<p class="uv-words">' + escapeHtml(String(r.sentence)) + '</p>' : '')
    + (r.sub ? '<p class="uv-sub">' + escapeHtml(String(r.sub)) + '</p>' : '')
    + '<div class="uv-doors">' + doorButton(r.door, 'Open') + '</div></li>';
}

/**
 * unusualReviewView(model) -> { title, body, foot, sourceCards, live }: what
 * the sheet host paints. Pure; `sourceCards` is a Map of this sheet's cards.
 */
export function unusualReviewView(m) {
  const cards = new Map();
  if (!m || m.state !== 'ok' || !m.lead) {
    const line = m && m.state === 'unread'
      ? 'Unusual moves could not be read' + (m.artistName ? ' for ' + m.artistName : '') + '.'
      : 'No unusual moves in the latest captures.';
    return { title: TITLE, body: kit.emptyState({ line }), foot: '', sourceCards: null, live: line };
  }
  const head = '<p class="uv-range mono">' + escapeHtml(spanWords(m.week)) + '</p>'
    + (m.allArtists && m.artistName ? '<p class="uv-for">' + escapeHtml('For ' + m.artistName + '.') + '</p>' : '');
  const moves = m.moves.length
    ? kit.tray({ id: REVIEW_SHEET_ID + '-moves', label: 'More moves',
      body: '<ul class="uv-list" data-list-keys aria-label="More moves">' + m.moves.map((c) => moveRowHTML(c, m, cards)).join('') + '</ul>' })
    : '';
  const also = m.also.length
    ? kit.tray({ id: REVIEW_SHEET_ID + '-also', label: 'Also unusual',
      body: '<ul class="uv-list" data-list-keys aria-label="Also unusual">' + m.also.map((r) => alsoRowHTML(r, m, cards)).join('') + '</ul>' })
    : '';
  const unlisted = m.notListed > 0
    ? '<p class="uv-note">' + escapeHtml(plural(m.notListed, 'more move past its usual range is', 'more moves past their usual range are') + ' not listed.') + '</p>'
    : '';
  const foot = m.week
    ? kit.button({ label: 'What else happened', kind: 'plain', size: 'sm', action: 'what-else-open',
      dataAttrs: { 'we-from': m.week.from, 'we-to': m.week.to, 'we-account': m.artistId || null } })
    : '';
  const who = m.artistName ? ' for ' + m.artistName : '';
  return {
    title: TITLE,
    body: '<div class="uv-sheet">' + head + leadHTML(m.lead, m, cards) + moves + also + unlisted + '</div>',
    foot,
    sourceCards: cards,
    live: plural(m.count, 'unusual move', 'unusual moves') + who + ', ' + spanWords(m.week) + '.',
  };
}

/** isUnusualReviewOpen() -> true while the review sheet is up. */
export function isUnusualReviewOpen() {
  return !!(_host && _host.isOpen());
}

/** closeUnusualReview({ restoreFocus = true }) -> true when it was open. */
export function closeUnusualReview({ restoreFocus = true } = {}) {
  const h = _host;
  _host = null;
  return h ? h.close({ restoreFocus }) : false;
}

// Focus goes back to "Review N": the button pressed while it is on the page,
// else the one the repaint drew in its place.
function openerFor(target) {
  return () => {
    if (target && target.isConnected !== false) return target;
    const doc = typeof document !== 'undefined' ? document : null;
    const again = doc && typeof doc.querySelector === 'function' ? doc.querySelector('[data-action="' + OPEN_ACTION + '"]') : null;
    return again || target;
  };
}

/** openUnusualReview({ opener, accountId }) -> true when the sheet opened. */
export function openUnusualReview({ opener = null, accountId = null } = {}) {
  const base = unusualFromContext();
  const artistId = accountId || base.artistId || activeWorkspaceId() || null;
  const ws = artistId ? workspaces().filter((w) => String(w.id) === String(artistId))[0] : null;
  const m = unusualReviewModel(deskContext().brief, {
    artistId, artistName: ws ? ws.name : base.artistName, allArtists: base.allArtists,
  });
  const view = unusualReviewView(m);
  const onClose = () => { if (_host && !_host.isOpen()) _host = null; };
  _host = openSheetHost({ rootId: REVIEW_ROOT_ID, id: REVIEW_SHEET_ID, opener: openerFor(opener), onClose, ...view });
  return !!_host;
}

const _close = (_t, _ctx, eventType) => {
  if (eventType && eventType !== 'click') return;
  closeUnusualReview();
};

registerRouteActions('today', {
  [OPEN_ACTION]: (target, _ctx, eventType) => {
    if (eventType && eventType !== 'click') return false;
    const own = target && typeof target.getAttribute === 'function' ? target.getAttribute('data-review-account') : null;
    return openUnusualReview({ opener: target, accountId: own || null });
  },
  // The kit sheet's close button and veil carry `<sheet id>-close`.
  [REVIEW_SHEET_ID + '-close']: _close,
});

/** Test seam: nothing open. */
export function __resetUnusualReviewForTest() {
  closeUnusualReview({ restoreFocus: false });
}

