// screens/content/peek.js — Peek on a post (1.9 Plan D, Content Task 7).
// Content owns the app's one `post` filler (shared "What the screen groups
// get", Peek row): Today's post rows reuse it.
//
//   fillPostPeek({ id, ctx }) -> { title, html, foot, sourceCards } | Promise of that
//   ensurePostPeek()          registers the filler once (idempotent); called by
//                             Content's route load, never at import (a test
//                             or another screen may own the registry first)
//
// A post in the loaded universe fills at once from it: cover, the caption as
// a quote, views / likes / comments as kit stats (each with its number host,
// and its source card when the upload carries sourceFacts), and "Open post"
// in the foot (Enter). A post the universe has not read is read once through
// content-peek-adapter.js; a null read is one line, never a made-up post.
// ⌘Z while Peek is open does nothing (Peek is a modal layer, shared decision
// 52); the undo toast's own button still works.

import { escapeHtml } from '../../lib.js';
import { button } from '../../components/kit/button.js';
import { emptyState } from '../../components/kit/empty.js';
import { registerPeek, peekKinds, closePeek } from '../../components/peek.js';
import { collectSourceCards } from '../../adapters/_shared/source-card.js';
import { platformName } from '../../adapters/_shared/passport.js';
import { publishShort, pickGroupCover } from '../../adapters/content-adapter.js';
import { loadPostForPeek } from '../../adapters/content-peek-adapter.js';
import { platformTile } from '../../components/post-tile.js';
import { fmtCount, fmtDay } from '../../lib/passport-format.js';
import { figureStat, postSourceEntries, postGroupsFor } from './posts.js';
import { initContentFilters } from './filters.js';

export const PEEK_OPEN_ACTION = 'content-peek-open-post';
export const PEEK_UNREAD_LINE = 'This post could not be read just now.';

const FIGS = ['views', 'likes', 'comments'];

function _cover(p, src) {
  if (src) return `<span class="ctnt-peek__cover"><img class="ctnt-peek__img" src="${escapeHtml(src)}" alt="" loading="lazy" decoding="async"></span>`;
  return `<span class="ctnt-peek__cover">${platformTile(p.bp || p.pk, p.typeLabel, { size: 28 })}</span>`;
}

function _body(p, coverSrc, accountId, dateWords) {
  const plat = platformName(p.pk) || p.bp || '';
  const cap = String(p.caption || '').trim();
  const stats = FIGS.map((k) => figureStat(p, k, { accountId, format: fmtCount })).join('');
  return '<div class="ctnt-peek">'
    + _cover(p, coverSrc)
    + '<div class="ctnt-peek__main">'
    + (cap ? `<blockquote class="ctnt-peek__cap"><q>${escapeHtml(cap)}</q></blockquote>` : '<p class="ctnt-peek__cap is-none">No caption</p>')
    + `<p class="ctnt-peek__meta">${escapeHtml([plat, dateWords].filter(Boolean).join(' · '))}</p>`
    + `<div class="ctnt-peek__stats">${stats}</div>`
    + '</div></div>';
}

function _foot(id) {
  return button({ label: 'Open post', kind: 'primary', size: 'sm', action: PEEK_OPEN_ACTION, dataAttrs: { post: String(id) } });
}

function _title(p) {
  const plat = platformName(p.pk) || p.bp || 'Post';
  return `${plat} post`;
}

function _fromUniverse(p, ctx) {
  const vm = ctx && ctx.contentUniverse;
  let coverSrc = null;
  const fs = (ctx && ctx.contentFilters) || initContentFilters();
  const { groups } = postGroupsFor(fs, vm);
  const g = groups.find((x) => x.uploads.some((u) => Number(u.postId) === Number(p.postId)));
  if (g) coverSrc = pickGroupCover(g, (ctx && ctx.mediaCache) || {}).src;
  else if (p.cover && ctx && ctx.mediaCache) {
    const v = ctx.mediaCache[p.cover];
    coverSrc = v && v !== 'pending' && v !== 'error' ? v : null;
  }
  return {
    title: _title(p),
    html: _body(p, coverSrc, vm && vm.accountId, publishShort(p) || ''),
    foot: _foot(p.postId),
    sourceCards: collectSourceCards(postSourceEntries([p])),
  };
}

// The read model's `post` in the universe's upload shape, for the same body.
function _fromDetail(d, id) {
  const latest = d.latest || {};
  const pk = String(d.platform || '');
  return {
    postId: Number(id), pk, bp: String(d.basePlatform || pk), caption: d.caption || '', typeLabel: d.postType || null,
    views: latest.views ?? null, likes: latest.likes ?? null, comments: latest.comments ?? null,
    capturedAt: latest.capturedAt || null, sourceFacts: latest.sourceFacts || null, publishedAt: d.publishedAt || null,
  };
}

/** fillPostPeek({ id, ctx }) -> the Peek view for upload `id`. See the header. */
export function fillPostPeek({ id, ctx } = {}) {
  const vm = ctx && ctx.contentUniverse;
  const p = vm && Array.isArray(vm.posts) ? vm.posts.find((u) => String(u.postId) === String(id)) : null;
  if (p) return _fromUniverse(p, ctx);
  const accountId = (ctx && ctx.activeArtistId) || (vm && vm.accountId) || null;
  return loadPostForPeek(accountId, id).then((d) => {
    if (!d) return { title: 'Post', html: emptyState({ line: PEEK_UNREAD_LINE }), foot: '', sourceCards: null };
    const u = _fromDetail(d, id);
    const day = u.publishedAt ? fmtDay(String(u.publishedAt).slice(0, 10)) : '';
    return {
      title: _title(u),
      html: _body(u, null, accountId, day),
      foot: _foot(u.postId),
      sourceCards: collectSourceCards(postSourceEntries([u])),
    };
  });
}

/** ensurePostPeek() -> registers the `post` filler unless it is there already. */
export function ensurePostPeek() {
  if (!peekKinds().includes('post')) registerPeek('post', fillPostPeek);
}

/** closePostPeek() -> closes Peek without moving focus (the post page takes it). */
export function closePostPeek() {
  return closePeek({ restoreFocus: false });
}

