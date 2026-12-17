// screens/content/post-nav.js — moving between posts on the post page (1.6
// post page, owner-approved round 2/3 of .sa-work/mocks/content-audience;
// 2026-09-27 owner: one grid→post model).
//
//   header  the "Hide list"/"Show list" toggle (left of ‹ Content) · ‹ Content
//           · "3 of 24" · ‹ › arrows · the key hint (↑↓ / J K, Esc)
//   rail    the FULL grid list in the grid's current filter / sort / artist
//           order, ALWAYS shown (never hidden by width): cover or a designed
//           fallback tile, platform logos + @handle, the lead upload's big
//           figure (never a sum), a date chip; the current post highlighted.
//           It narrows instead of disappearing — 280px, or 232px once the
//           content pane (a container query on the page, not the viewport)
//           drops under 1200px — and can be collapsed with the toggle, which
//           is remembered in the persisted content state until changed again.
//           The rail keeps its scroll (data-scroll-preserve) and the handler
//           scrolls the current row into view after a move.
//
// Pure string rendering, escaped, delegated data-action only.
import { escapeHtml } from '../../lib.js';
import { coverSlot } from '../../cover-slots.js';
import { fmtCount } from '../../lib/passport-format.js';
import { platformLogo } from '../../components/figure-kit.js';
import { publishShort, pickGroupCover } from '../../adapters/content-adapter.js';
import { button, iconButton, coverTile, artistHue } from '../../components/kit/index.js';
import { titleOf } from './post-page.js';
import { icon } from '../../icons.js';

const e = escapeHtml;

/** navIndex(groups, sel) → { at (0-based, -1 none), total, prev, next } (postIds). Pure. */
export function navIndex(groups, sel) {
  const list = Array.isArray(groups) ? groups : [];
  const at = sel ? list.findIndex((g) => g.key === sel.key) : -1;
  const id = (g) => (g && g.first ? String(g.first.postId) : null);
  return {
    at,
    total: list.length,
    prev: at > 0 ? id(list[at - 1]) : null,
    next: at >= 0 && at < list.length - 1 ? id(list[at + 1]) : null,
  };
}

function _tile(g, mediaCache, artistName) {
  const cached = pickGroupCover(g, mediaCache).src;
  if (cached) {
    return `<img src="${e(cached)}" alt="" loading="lazy" decoding="async">`;
  }
  // 1.9 Plan D Content Task 13a (note 38): the fallback is the kit cover tile
  // (K15), the post title's first letter on the artist's colour, the same tile
  // the post page header draws. The old platform-hue tile is gone (law C-6);
  // the platform marks stay on the row, beside the handle. Never an error
  // sentence in a 44px tile.
  return coverTile({ title: titleOf(g.caption), artworkUrl: null, artistColor: artistName ? artistHue(artistName) : undefined });
}

function _figure(g) {
  const lead = g.lead || g.first;
  const key = lead.views != null ? 'views' : (lead.likes != null ? 'likes' : null);
  if (!key) return '<span class="ctnt-pm__fig ctnt-quiet">no figures yet</span>';
  return `<span class="ctnt-pm__fig"><span class="n">${e(fmtCount(lead[key]))}</span> <span class="ctnt-pm__noun">${e(key)}</span></span>`;
}

function _handle(p) {
  return p && p.handle ? `@${String(p.handle).replace(/^@/, '')}` : '';
}

export function renderPostRail(groups, sel, ctx) {
  const mediaCache = (ctx && ctx.mediaCache) || {};
  const artistName = ctx && ctx.artistName ? String(ctx.artistName) : '';
  const rows = groups.map((g) => {
    const on = sel && g.key === sel.key;
    const lead = g.lead || g.first;
    const logos = g.bps.slice(0, 4).map((bp) => platformLogo(bp, 13)).join('');
    const date = publishShort(g.first) || '';
    return `<li><button type="button" class="ctnt-pm__row${on ? ' is-cur' : ''}" data-action="pick" data-i="${e(String(g.first.postId))}"`
      + `${on ? ' aria-current="true"' : ''} data-pm-row="${e(String(g.first.postId))}">`
      + `<span class="ctnt-pm__tile">${coverSlot(g.covers || g.cover, () => _tile(g, mediaCache, artistName), mediaCache)}</span>`
      + '<span class="ctnt-pm__body">'
      + `<span class="ctnt-pm__who"><span class="ctnt-pm__logos" aria-hidden="true">${logos}</span><span class="ctnt-pm__h">${e(_handle(lead) || lead.pk)}</span></span>`
      + `<span class="ctnt-pm__line">${_figure(g)}${date ? `<span class="ctnt-pm__date n">${e(date)}</span>` : ''}</span>`
      + '</span></button></li>';
  }).join('');
  return `<nav class="ctnt-pm__rail" aria-label="Posts in the grid’s order" data-scroll-preserve="content-pm-rail">`
    + `<p class="ctnt-pm__railhd"><span>In the grid’s order</span></p>`
    + `<ul class="ctnt-pm__list">${rows}</ul></nav>`;
}

// Task 13 (note 37): the back link and the prev/next arrows are kit buttons
// (K1). An arrow with no post that way is off and carries no data-pm-dir, so
// J/K find nothing to press.
// The chevrons are the app's icon set (icons.js, note 37): no hand-drawn icon.
const CHEV_PREV = icon('chevron-left');
const CHEV_NEXT = icon('chevron-right');

export function renderPostNavHead(groups, sel, railHidden) {
  const n = navIndex(groups, sel);
  const arrow = (dir, id, label, icon) => iconButton({
    icon, label, kind: 'quiet', size: 'sm',
    action: id ? 'pick' : null,
    disabled: !id,
    dataAttrs: id ? { i: id, 'pm-dir': dir } : null,
  });
  // The rail toggle sits left of ‹ Content (2026-09-27 owner: one grid→post
  // model — the rail is never hidden by width, only by this button). Task 13a:
  // a quiet kit button (K1); aria-pressed is true while the list is shown.
  const toggle = `<span class="ctnt-pm__railtoggle">${button({
    label: railHidden ? 'Show list' : 'Hide list', kind: 'quiet', size: 'sm',
    action: 'content-pm-rail-toggle', pressed: !railHidden,
  })}</span>`;
  const back = button({ label: 'Content', icon: CHEV_PREV, kind: 'quiet', size: 'sm', action: 'content-pm-back', ariaLabel: 'Back to Content' });
  return '<div class="ctnt-pm__head">'
    + toggle
    + `<span class="ctnt-pm__back">${back}</span>`
    + '<span class="ctnt-pm__keys" aria-hidden="true"><kbd>↑</kbd><kbd>↓</kbd> or <kbd>J</kbd><kbd>K</kbd> next · <kbd>Esc</kbd> back</span>'
    + (n.at >= 0 ? `<span class="ctnt-pm__pos n">${e(`${n.at + 1} of ${n.total}`)}</span>` : '')
    + `<span class="ctnt-pm__arrows">${arrow('prev', n.prev, 'Previous post', CHEV_PREV)}${arrow('next', n.next, 'Next post', CHEV_NEXT)}</span>`
    + '</div>';
}
