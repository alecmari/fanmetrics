// screens/content/review.js — the review region under the dot strip (1.9 Plan
// D, Content Task 11). One disclosure, closed by default:
//
//   "To review: 12 marked removed, all time · 3 possible duplicates"
//
// Opening it lists the posts marked removed (platform, publish day, the
// caption as a quote, "Marked removed on Nov 2"; there is no restore: that
// would change stored data, and the owner's task O13 stays the owner's) and
// the possible duplicates (each suggestion's uploads, with Merge and Not the
// same for a Mac that may write; a reader sees the lists and no buttons).
//
// The counts come from one call (adapters/content-removed-adapter.js
// loadReviewFacts) and the duplicates listed are the suggestions that call
// answered. A count that could not be read is null and its half of the line
// is left out; with nothing to review (both 0 or unread) no region is drawn,
// never an empty state. The saved-vs-profile coverage table is not part of
// this region (design review M6): it is its own line above (posts.js).
//
// Renderer law: pure string rendering, escapeHtml on every interpolation,
// delegated data-action only.
import { escapeHtml } from '../../lib.js';
import { button } from '../../components/kit/button.js';
import { skeleton } from '../../components/kit/empty.js';
import { fmtCount, fmtDay } from '../../lib/passport-format.js';
import { platformName } from '../../adapters/_shared/passport.js';
import { canRegroup } from '../../adapters/content-adapter.js';

export const REVIEW_ID = 'content-review';
export const REVIEW_BODY_ID = 'content-review-body';
export const REVIEW_PAGE = 50;

const _n = (v) => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** reviewLine({ removed, duplicates }) -> "To review: …" or null when there is nothing to say. */
export function reviewLine(counts) {
  const c = counts || {};
  const parts = [];
  const rm = _n(c.removed);
  const dup = _n(c.duplicates);
  // C11 (review M-11): the removed count is all-time while the page is
  // windowed, so the line says its window.
  if (rm) parts.push(`${fmtCount(rm)} marked removed, all time`);
  if (dup) parts.push(`${fmtCount(dup)} possible duplicate${dup === 1 ? '' : 's'}`);
  return parts.length ? `To review: ${parts.join(' · ')}` : null;
}

function _plat(pk) {
  return escapeHtml(platformName(pk) || pk || 'Unknown account');
}

function _day(iso) {
  return iso ? fmtDay(iso, { absent: '' }) : '';
}

function _removedRow(p) {
  const day = _day(p.publishedAt);
  const gone = _day(p.removedAt);
  // tabindex -1: out of the Tab order, but "Show more" can move focus to the
  // first newly shown row (C11, review M-8).
  return '<li class="ctnt-review__row" data-removed-row tabindex="-1">'
    + `<span class="ctnt-review__meta"><span class="ctnt-review__plat">${_plat(p.platform)}</span>`
    + (day ? ` <span class="ctnt-review__day n">${escapeHtml(day)}</span>` : '')
    + '</span>'
    + `<q class="ctnt-review__cap">${escapeHtml(p.caption || 'Untitled post')}</q>`
    + `<span class="ctnt-review__when">${gone ? `Marked removed on ${escapeHtml(gone)}` : 'Marked removed'}</span>`
    + '</li>';
}

function _removedPart(ctx, rv) {
  if (!_n(rv.removed)) return '';
  const list = ctx && ctx.contentReviewRemoved;
  const head = '<h4 class="ctnt-review__h">Marked removed</h4>';
  let body;
  if (!list || list.accountId !== rv.accountId || list.status === 'loading') {
    body = '<div class="ctnt-review__sk" role="status" aria-busy="true"><span class="pp-vh">Reading the removed posts</span>'
      + `${skeleton({ kind: 'rows', rows: Math.min(_n(rv.removed), 4) })}</div>`;
  } else if (list.status === 'error' || !Array.isArray(list.posts)) {
    body = `<p class="ctnt-review__err">The removed posts could not be read just now. ${button({ label: 'Retry', kind: 'quiet', size: 'sm', action: 'content-review-retry' })}</p>`;
  } else {
    const rows = list.posts.map(_removedRow).join('');
    const more = list.posts.length < list.total
      ? `<div class="ctnt-review__more"><span class="ctnt-review__shown n">Showing ${escapeHtml(fmtCount(list.posts.length))} of ${escapeHtml(fmtCount(list.total))}</span>`
        + (list.more === 'loading'
          ? button({ label: 'Reading…', kind: 'plain', size: 'sm', disabled: true, offFocusable: true, dataAttrs: { 'review-more': 'reading' } })
          : button({ label: 'Show more', kind: 'plain', size: 'sm', action: 'content-review-more', dataAttrs: { 'review-more': 'ready' } }))
        + (list.more === 'error' ? '<span class="ctnt-review__err">The next removed posts could not be read just now.</span>' : '')
        + '</div>'
      : '';
    body = `<ul class="ctnt-review__list">${rows}</ul>${more}`;
  }
  return `<div class="ctnt-review__part" data-review-removed>${head}${body}</div>`;
}

// C11 (review M-7): each row's buttons name their pair. A caption is the
// owner's words, cut to a sane length; with none, the platform and day.
// Plain text here; the kit button escapes its aria-label.
const NAME_CAP_MAX = 40;
function _memberName(m) {
  const cap = String((m && m.caption) || '').trim();
  if (cap) return `“${cap.length > NAME_CAP_MAX ? `${cap.slice(0, NAME_CAP_MAX - 1).trimEnd()}…` : cap}”`;
  const plat = platformName(m && m.platform) || (m && m.platform) || 'untitled';
  const day = _day(m && m.publishedAt);
  return `the ${plat} post${day ? ` from ${day}` : ''}`;
}

function _pairName(members) {
  const names = members.map(_memberName);
  if (names.length <= 1) return names.join('');
  return `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`;
}

function _dupRow(s, writes) {
  const members = Array.isArray(s.members) && s.members.length
    ? s.members
    : (Array.isArray(s.postIds) ? s.postIds.map((id) => ({ postId: id })) : []);
  const pair = _pairName(members);
  const ids = members.map((m) => m.postId).filter((id) => Number.isInteger(Number(id))).join(',');
  const cells = members.map((m) => {
    const day = _day(m.publishedAt);
    return '<li class="ctnt-review__m">'
      + `<span class="ctnt-review__meta"><span class="ctnt-review__plat">${_plat(m.platform)}</span>`
      + (day ? ` <span class="ctnt-review__day n">${escapeHtml(day)}</span>` : '')
      + '</span>'
      + `<q class="ctnt-review__cap">${escapeHtml(m.caption || 'Untitled post')}</q></li>`;
  }).join('');
  const actions = writes
    ? '<div class="ctnt-review__acts">'
      + button({ label: 'Merge', kind: 'plain', size: 'sm', action: 'content-merge', ariaLabel: `Merge ${pair}`, dataAttrs: { ids, reason: s.reason || '' } })
      + button({ label: 'Not the same', kind: 'quiet', size: 'sm', action: 'content-notsame', ariaLabel: `Not the same: ${pair}`, dataAttrs: { ids } })
      + '</div>'
    : '';
  return '<li class="ctnt-review__row ctnt-review__row--dup" data-dup-row>'
    + `<p class="ctnt-review__why">${escapeHtml(s.reason || 'Captions match')}</p>`
    + `<ul class="ctnt-review__ms">${cells}</ul>${actions}</li>`;
}

function _dupPart(ctx, rv) {
  if (!_n(rv.duplicates) || !Array.isArray(rv.suggestions)) return '';
  const writes = canRegroup(ctx);
  const foot = writes
    ? '<p class="ctnt-review__foot">Merging keeps each upload’s own figures. Grouping is saved on this Mac.</p>'
    : '<p class="ctnt-review__foot">Read-only: these are suggestions from matching captions. Nothing is grouped until someone confirms it.</p>';
  return '<div class="ctnt-review__part" data-review-dups><h4 class="ctnt-review__h">Possible duplicates</h4>'
    + `<ul class="ctnt-review__list">${rv.suggestions.map((s) => _dupRow(s, writes)).join('')}</ul>${foot}</div>`;
}

/** renderReview(ctx) -> the #content-review region, or '' when there is nothing to review. */
export function renderReview(ctx) {
  const rv = ctx && ctx.contentReview;
  if (!rv || rv.status !== 'ready' || rv.accountId !== (ctx.activeArtistId || null)) return '';
  const line = reviewLine(rv);
  if (!line) return '';
  const open = !!ctx.contentReviewOpen;
  const head = `<button type="button" class="ctnt-review__sum" data-action="content-review-open" aria-expanded="${open}" aria-controls="${REVIEW_BODY_ID}">`
    + `<span class="ctnt-review__line">${escapeHtml(line)}</span><span class="ctnt-review__chev" aria-hidden="true">›</span></button>`;
  const body = open
    ? `<div class="ctnt-review__body" id="${REVIEW_BODY_ID}">${_removedPart(ctx, rv)}${_dupPart(ctx, rv)}</div>`
    : '';
  return `<section class="ctnt-review${open ? ' is-open' : ''}" id="${REVIEW_ID}" aria-label="To review">${head}${body}</section>`;
}
