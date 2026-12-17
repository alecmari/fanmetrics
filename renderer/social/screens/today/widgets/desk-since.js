// screens/today/widgets/desk-since.js — 1.9 Plan D, Today Task 11: Since your
// last capture (template `desk-since`).
//
// Always three stats, Followers, Streams, Listeners. The headline of every
// row is the change; a change the answer cannot give is the gap mark, with
// the level in words beside it ("Now 84,000 · No earlier reading."), never a
// level in the headline slot. Followers and Listeners are compared per
// platform (adapters/today-since-adapter.js, from each stat's `byPlatform`),
// never one summed figure; Streams is one row for the artist. At 1x1 each
// stat is one compact line with one platform change and "+N more",
// which opens the tile's source card (every platform's row is listed there);
// at 2x1 and 1x2 every platform row is drawn. Left-out reasons are said in
// words: one line, the rest behind the same card. The body's first line says
// the window between sittings in mono, "Nov 5 → Nov 9" from the answer's own
// fromDate and toDate ("Since Nov 5" when nothing newer was captured).
//
// The tile reads `v2:sinceLast:load` in its own load(), with no `since`. It
// starts nothing. Numbers roll only when a new answer for the same artist
// differs while Today is on screen (afterPaint, on a widget rerender).

import { registerWidget, widgetHTML } from '../board.js';
import * as kit from '../../../components/kit/index.js';
import { numAttrs } from '../../../components/number-menu.js';
import { escapeHtml } from '../../../lib.js';
import { fmtSigned } from '../../../lib/passport-format.js';
import { sourceCardFrom } from '../../../adapters/_shared/source-card.js';
import { loadSinceLast, SINCE_NOT_READ } from '../../../adapters/today-since-adapter.js';
import { deskContext, setDeskSourceCard } from '../desk-context.js';
import { deskPlatformTile } from '../platform-mark.js';
import { activeWorkspaceId, activeWorkspaceName, workspaces } from '../workspace.js';
import { motionAllowed } from '../../../core/view-transitions.js';
import { nodesFromMarkup } from '../../../core/markup-nodes.js';

export const SINCE_ID = 'desk-since';
const FIRST_LINE = 'Your next capture starts this comparison.';
const BROKEN = 'Couldn’t read what changed since your last capture.';
const NO_CAPTURE = 'No capture since then.';
// Live look 2026-11-17: a 1x1 tile at 1280 is about 190px wide inside its
// card, so a stat line holds one platform change and "+N more" (which opens
// the source card listing every platform). Wider sizes draw every row.
export const SINCE_COMPACT_CAP = 1;
const COMPACT_CAP = SINCE_COMPACT_CAP;

const signed = (v) => fmtSigned(v);
const cardIdFor = (accountId) => 'today-since-' + (accountId || 'artist');

function rowsSentence(vm) {
  const parts = [];
  for (const s of vm.stats) {
    const each = s.rows.map((r) => (s.perPlatform ? r.label + ' ' : '') + (r.change !== null ? signed(r.change) : (r.words || 'not read')));
    parts.push(s.label + ': ' + (each.length ? each.join(', ') : (s.words || 'not read')) + '.');
  }
  return parts.concat(vm.leftOutWords).join(' ');
}

function registerCard(vm, accountId) {
  const id = cardIdFor(accountId);
  const card = sourceCardFrom({ dataThrough: vm.toDate, precision: 'exact' }, { id, sentence: rowsSentence(vm) });
  setDeskSourceCard(id, card);
  return card ? id : null;
}

// Live look 2 follow-up: at 1x1 a gap says "Not read twice." (true: the stat
// was not read at both captures); the source card keeps the full sentence.
const gapWords = (words, ctx) => (!ctx.wide && words === SINCE_NOT_READ ? 'Not read twice.' : words);

function rowHTML(stat, r, ctx) {
  const tile = r.platformKey ? deskPlatformTile(r.platformKey, { label: r.label, size: 20 }) : '';
  if (r.change === null) {
    return '<span class="dk-since__pc is-gap">' + tile + kit.gapMark()
      + '<span class="dk-since__words">' + escapeHtml(gapWords(r.words, ctx)) + '</span></span>';
  }
  const label = stat.label + (r.platformKey ? ', ' + r.label : '') + ', ' + (ctx.artistName || 'this artist') + ', ' + (ctx.rangeWords || 'since the last capture');
  const attrs = numAttrs({
    ref: 'today-since:' + (ctx.accountId || 'artist') + ':' + stat.key + ':' + (r.platformKey || 'all') + ':' + (ctx.fromDate || '') + '..' + (ctx.toDate || ''),
    value: r.change,
    label,
    asOf: ctx.toDate,
    src: ctx.cardId,
    accountId: ctx.accountId || null,
  });
  const dir = r.change > 0 ? 'up' : (r.change < 0 ? 'down' : 'flat');
  const now = ctx.wide && r.now !== null ? '<span class="dk-since__now">' + escapeHtml('Now ' + kit.rollText(r.now)) + '</span>' : '';
  return '<span class="dk-since__pc" data-since-key="' + escapeHtml(stat.key + ':' + (r.platformKey || 'all')) + '"' + attrs + '>'
    + tile + '<span class="dk-since__n dk-since__n--' + dir + '">' + kit.rollMarkup(r.change, { format: signed }) + '</span>'
    + now + '</span>';
}

function moreHTML(n, cardId) {
  if (!(n > 0)) return '';
  const label = '+' + n + ' more';
  return '<span class="dk-since__more">' + (cardId ? kit.sourceTrigger({ id: cardId, label }) : escapeHtml(label)) + '</span>';
}

function statHTML(s, ctx) {
  const rows = ctx.wide ? s.rows : s.rows.slice(0, COMPACT_CAP);
  const more = s.rows.length - rows.length;
  const body = rows.length
    ? rows.map((r) => rowHTML(s, r, ctx)).join('') + moreHTML(more, ctx.cardId)
    : '<span class="dk-since__pc is-gap">' + kit.gapMark() + '<span class="dk-since__words">' + escapeHtml(gapWords(s.words, ctx)) + '</span></span>';
  return '<li class="dk-since__stat" data-stat="' + s.key + '">'
    + '<span class="dk-since__label">' + escapeHtml(s.label) + '</span>'
    + '<span class="dk-since__rows">' + body + '</span></li>';
}

/** deskSinceBody(vm, { size, accountId, artistName, allArtists }) -> the tile's body. */
export function deskSinceBody(vm, { size = '1x1', accountId = null, artistName = null, allArtists = false } = {}) {
  if (!vm || typeof vm !== 'object') {
    return '<div class="wload" data-absence="loading" role="status"><span class="kit-vh">Loading</span>'
      + kit.skeleton({ kind: 'rows', rows: 3 }) + '</div>';
  }
  const scopeNote = allArtists && artistName ? '<p class="dk-since__for">' + escapeHtml('For ' + artistName + '.') + '</p>' : '';
  if (vm.state === 'error') {
    return '<div class="wfail-face" data-absence="section-error">' + scopeNote
      + kit.banner({ tone: 'broken', live: true, text: BROKEN }) + '</div>';
  }
  if (vm.state === 'first') {
    setDeskSourceCard(cardIdFor(accountId), null);
    return '<div class="dk-since dk-since--first">' + scopeNote + kit.emptyState({ line: FIRST_LINE }) + '</div>';
  }
  const cardId = registerCard(vm, accountId);
  const ctx = {
    wide: size === '2x1' || size === '1x2', accountId, artistName, cardId,
    rangeWords: vm.rangeWords, fromDate: vm.fromDate, toDate: vm.toDate,
  };
  // Live look 2 follow-up: no reason line ends in an ellipsis, and the tile
  // title never shares its line with the dates: the window between the two
  // captures is the body's first line. A wide tile says the first left-out
  // reason in full (it wraps). A 1x1 tile has no room for a reason line: the
  // first line says how many services were left out ("2 left out"), and that
  // trigger opens the source card, which gives every reason in full.
  const n = Array.isArray(vm.leftOutNames) && vm.leftOutNames.length ? vm.leftOutNames.length : vm.leftOutWords.length;
  let left = '';
  let count = '';
  if (vm.leftOutWords.length && ctx.wide) {
    left = '<p class="dk-since__left"><span>' + escapeHtml(vm.leftOutWords[0]) + '</span>' + moreHTML(vm.leftOutWords.length - 1, cardId) + '</p>';
  } else if (n > 0) {
    const words = n + ' left out';
    count = '<span class="dk-since__more">' + (cardId ? kit.sourceTrigger({ id: cardId, label: words }) : escapeHtml(words)) + '</span>';
  }
  const range = vm.rangeWords ? '<span class="dk-since__range mono">' + escapeHtml(vm.rangeWords) + '</span>' : '';
  const top = range || count ? '<p class="dk-since__top">' + range + count + '</p>' : '';
  const none = vm.newCaptures === 0 ? '<p class="dk-since__note">' + NO_CAPTURE + '</p>' : '';
  return '<div class="dk-since dk-since--' + (ctx.wide ? 'wide' : 'compact') + '" data-artist="' + escapeHtml(accountId || '') + '">' + scopeNote
    + top + '<ul class="dk-since__stats" aria-label="Since your last capture">' + vm.stats.map((s) => statHTML(s, ctx)).join('') + '</ul>'
    + left + none + '</div>';
}

/**
 * deskSinceHead(vm) -> the window in mono ("Nov 5 → Nov 9" or "Since Nov 5"), or ''.
 * Live look 2 follow-up: no longer drawn in the tile head (it cut the title
 * at 1x1); the body draws the same words as its first line.
 */
export function deskSinceHead(vm) {
  if (!vm || vm.state !== 'ok' || !vm.rangeWords) return '';
  return '<span class="dk-since__range mono">' + escapeHtml(vm.rangeWords) + '</span>';
}

// ── the roll after a paint ──────────────────────────────────────────────────
let _painted = null; // { artistId, values: Map(key -> number) }

function motionOn() {
  const d = typeof document !== 'undefined' ? document : null;
  if (!d || d.visibilityState !== 'visible') return false;
  try { return motionAllowed().kind === 'full'; } catch (_) { return false; }
}

function rollFrom(host, from, to) {
  const root = host.querySelector('.kit-roll');
  if (!root || !root.parentNode) return false;
  const old = nodesFromMarkup(kit.rollMarkup(from, { format: signed }), root.ownerDocument);
  const oldRoot = old[0];
  if (!oldRoot || !oldRoot.classList || !oldRoot.classList.contains('kit-roll')) return false;
  root.parentNode.insertBefore(oldRoot, root);
  root.parentNode.removeChild(root);
  if (typeof oldRoot.getBoundingClientRect === 'function') oldRoot.getBoundingClientRect();
  return kit.rollTo(oldRoot, to, { format: signed }) === true;
}

/** sinceAfterPaint(card, { patched }) -> number of rows rolled. */
export function sinceAfterPaint(card, { patched = false } = {}) {
  if (!card || typeof card.querySelector !== 'function') return 0;
  const tile = card.querySelector('.dk-since[data-artist]');
  if (!tile) { _painted = null; return 0; }
  const artistId = tile.getAttribute('data-artist') || '';
  const hosts = Array.from(tile.querySelectorAll('[data-since-key][data-num-value]'));
  const values = new Map(hosts.map((h) => [h.getAttribute('data-since-key'), Number(h.getAttribute('data-num-value'))]));
  let rolled = 0;
  const prev = _painted && _painted.artistId === artistId ? _painted : null;
  if (prev && patched && motionOn()) {
    for (const h of hosts) {
      const k = h.getAttribute('data-since-key');
      const was = prev.values.get(k);
      const now = values.get(k);
      if (Number.isFinite(was) && Number.isFinite(now) && was !== now && rollFrom(h, was, now)) rolled += 1;
    }
  }
  _painted = { artistId, values };
  return rolled;
}

/** Test seam. */
export function resetSincePaintForTest() { _painted = null; }

function scope(accountId) {
  const ws = workspaces().filter((w) => String(w.id) === String(accountId))[0];
  return {
    artistName: ws ? ws.name : activeWorkspaceName(),
    allArtists: deskContext().activeArtistId === null && workspaces().length > 1,
  };
}

registerWidget(SINCE_ID, {
  title: 'Since your last capture',
  sub: 'Followers, streams and listeners between your last two captures.',
  cat: 'Accounts',
  sizes: ['1x1', '2x1', '1x2'],
  defaultSize: '1x1',
  multi: false,
  quiet: false,
  async load(cfg, api) {
    const accountId = api && api.accountId ? String(api.accountId) : activeWorkspaceId();
    return { accountId, vm: await loadSinceLast(accountId) };
  },
  render(cfg, item, data) {
    const d = data && typeof data === 'object' ? data : null;
    if (!d) return deskSinceBody(null);
    return deskSinceBody(d.vm, { size: (item && item.size) || '1x1', accountId: d.accountId, ...scope(d.accountId) });
  },
  afterPaint: sinceAfterPaint,
});

/** deskSinceRender(vm, { size, accountId }) -> the framed tile (a test and kit-page seam). */
export function deskSinceRender(vm, { size = '1x1', accountId = 'artist' } = {}) {
  const item = { iid: SINCE_ID + '#1', tpl: SINCE_ID, size, cfg: {} };
  const entry = { phase: 'ready', value: { accountId, vm }, error: null };
  return widgetHTML(item, { c: 0, r: 0, w: size === '2x1' ? 2 : 1, h: size === '1x2' ? 2 : 1 }, { data: { [item.iid]: entry } },
    deskSinceBody(vm, { size, accountId }));
}
