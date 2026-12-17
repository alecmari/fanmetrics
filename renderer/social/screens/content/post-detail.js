// screens/content/post-detail.js — U-30: LEVEL 3, ONE BUILDER, TWO HOSTS.
//
// CONTRACT: CONTENT-CALENDAR.html:1928-2007 (postDetailHead / figProvHTML /
// postDetailBody), :2075-2083 (renderRailPost), :950-965 (engOf / engWhy).
//
// The artifact states the design principle this file exists to enforce, in
// its own comment above the two functions:
//
//     "The calendar's level 3 and the table's row detail are the same pane.
//      There is no second implementation to drift: both call these two
//      functions."
//
// Splitting this into a calendar copy and a table copy is a defect, not an
// optimisation. Both hosts call renderRailPost().
//
// EVERY MISSING FIGURE IS A TYPED DASH WITH ITS OWN TOOLTIP REASON — never a
// bare 0, never 0.0% (H-2 / A28). engWhy() supplies the causes and they must
// not collapse into one another: "no capture reached this placement" and
// "this capture returned no view count" are different facts about the world,
// and a reader who cannot tell them apart cannot tell whether to go and
// capture something.
//
// Pure string rendering. No DOM, no await, no window.api, no wall clock, no
// inline on* handler. Everything interpolated that came from IPC — captions,
// handles, URLs, platform labels, post types — passes through escapeHtml.
//
// RECORDED DEVIATION (L1)
//   D-U30-7  figProvHTML() renders only its "capture date not recoverable"
//            branch. The artifact reads a per-placement dated capture history
//            (`p.m.hist`) and can therefore say "figures from the 4 Aug
//            capture — 5 days after it published". postHistory.load returns a
//            placement's LATEST figures with no dated history and no capture
//            timestamp, and adapters/content-calendar-adapter.js's session
//            ground truth (U-33) is not this pane's to read. So the pane says
//            exactly what it can support — that the day these figures were
//            read is not recoverable — instead of naming a day it cannot.
//            The artifact's own words for that branch are kept verbatim; the
//            extract-horizon clause, which needs the same missing history, is
//            omitted rather than guessed. Logged as CQ-U30-3.

import { escapeHtml, platformGlyph, getPlatformMeta } from '../../lib.js';
import { fmtPct } from '../../lib/passport-format.js';
import { coverSlot } from '../../cover-slots.js';
import { platformTile } from '../../components/post-tile.js';
import { exact } from '../../adapters/_shared/format.js';
import { toIsoDate } from '../../adapters/_shared/dataset-clock.js';
// 1.9 Plan D, Content Task 12a: level 3's pieces on the kit (the Back control,
// the cover, each figure as a stat in its number host with its source card).
import { button } from '../../components/kit/button.js';
import { coverTile } from '../../components/kit/tile.js';
import { stat } from '../../components/kit/stat.js';
import { GAP_LABEL } from '../../components/kit/roll.js';
import { numAttrs } from '../../components/number-menu.js';
import { sourceCardFrom, sourceCardId } from '../../adapters/_shared/source-card.js';
import { icon } from '../../icons.js';

const MONN = Object.freeze(['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']);
const MONFULL = Object.freeze(['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']);

export const NO_METRICS_REASON =
  'No metrics capture has reached this upload. It is on the record from the post extract, which carries dates, '
  + 'accounts and captions but no figures.';

const NO_COVER_REASON = 'A metrics capture reached this upload, but no cover image was stored for it.';

// W5-FIX-1: a cover IS on record but has not resolved through the
// main-process media:cover proxy/mediaCache yet (still fetching, or the
// fetch failed) — a different fact from NO_COVER_REASON above ("was not
// stored"), so it gets its own wording rather than falsely claiming absence.
const COVER_UNRESOLVED_REASON = 'A cover image is on record for this upload and is loading through the local '
  + 'cache. If this does not resolve, the proxy could not fetch it.';

// ---------------------------------------------------------------------------
// Engagement — per placement, NEVER across platforms (A27).
// ---------------------------------------------------------------------------

export function engOf(p) {
  if (!p || !p.hasMetrics) return null;
  if (p.views == null || p.views <= 0) return null;
  if (p.likes == null || p.comments == null) return null;
  return (p.likes + p.comments) / p.views;
}

// The distinct causes. They are separate sentences on purpose; collapsing any
// two of them into "not available" is the failure this function prevents.
export function engWhy(p) {
  if (!p || !p.hasMetrics) return NO_METRICS_REASON;
  if (p.views == null) return 'This capture returned no view count, so a rate has no denominator.';
  if (p.views === 0) return 'Views were captured as 0 — a real zero, but a rate cannot be divided by it.';
  if (p.likes == null) return 'This capture returned no like count.';
  if (p.comments == null) return 'This capture returned no comment count.';
  return '';
}

// POLISH ITER-1 · L09 · B168 — ONE rounding rule for a rate across Content: one
// decimal below 10%, whole numbers at or above. This function used to give
// TWO decimals below 10% and one at/above (3.41% / 11.2%), a third convention
// that disagreed with both the toolbar's whole-percent chips and the
// Comments movement statement (chart-trace.js's own _signedPct) — three
// different precisions for the same kind of number on one screen (B168).
export function engPct(e) {
  if (e == null || !Number.isFinite(e)) return null;
  // 2026-09-25 optimize-16 w0bi: the kernel's one-decimal rule supersedes B168's whole-at-10% rule.
  return fmtPct(e * 100);
}

// ---------------------------------------------------------------------------
// Caption handling — the artifact's boundary-aware condense() and clip().
// condense() strips hashtags and cuts at the strongest boundary before the
// limit, so a title never chops mid-word. clip() keeps the caption as posted.
// ---------------------------------------------------------------------------

// Cut at `n` UTF-16 units without splitting a surrogate pair.
function _cpSlice(t, n) {
  let out = t.slice(0, n);
  const last = out.charCodeAt(out.length - 1);
  if (last >= 0xd800 && last <= 0xdbff) out = out.slice(0, -1);
  return out;
}

export function condense(s, max) {
  let t = String(s == null ? '' : s).replace(/(^|[\s\p{P}])#(?!\d+(?:st|nd|rd|th)?(?![\p{L}\p{M}\p{N}_]))[\p{L}\p{M}\p{N}_]+/gu, '$1').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const head = _cpSlice(t, max + 1);
  const cutAt = (re) => {
    let last = -1;
    let m = re.exec(head);
    while (m) { last = m.index + m[0].length; m = re.exec(head); }
    return last;
  };
  let cut = cutAt(/[.!?…]["')\]]?\s/g);
  if (cut > max * 0.5) return head.slice(0, cut).trim();
  cut = cutAt(/[,;:—–|]\s/g);
  if (cut <= max * 0.5) cut = head.lastIndexOf(' ');
  if (cut <= 0) cut = _cpSlice(head, max).length;
  return `${head.slice(0, cut).replace(/[,;:—–|\s]+$/, '')}…`;
}

export function clip(s, max) {
  const t = String(s == null ? '' : s).trim();
  if (t.length <= max) return t;
  const cut = _cpSlice(t, max);
  const cl = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('! '), cut.lastIndexOf('? '));
  if (cl > max * 0.5) return cut.slice(0, cl + 1);
  const cm = Math.max(cut.lastIndexOf(', '), cut.lastIndexOf(' — '), cut.lastIndexOf('; '));
  if (cm > max * 0.5) return `${cut.slice(0, cm)}…`;
  const sp = cut.lastIndexOf(' ');
  return `${sp > 0 ? cut.slice(0, sp) : cut}…`;
}

function _platName(bp) {
  const meta = getPlatformMeta(bp);
  return (meta && meta.label) ? meta.label : String(bp || '');
}

function _handle(vm, pk) {
  // vm.handles is display-ready from the adapter (_handleDisplay): the `@` is
  // part of the string only when the stored value is genuinely an @handle.
  const h = (vm && vm.handles) ? vm.handles[pk] : null;
  return h ? String(h) : '';
}

// ---------------------------------------------------------------------------
// The head: title, identity line, and the three state chips.
// ---------------------------------------------------------------------------

export function postDetailHead(p, vm) {
  const title = condense(p.caption, 70) || clip(p.caption, 70);
  const e = engOf(p);
  const states = [`<span class="sc nc">${escapeHtml(_platName(p.bp))}</span>`];
  states.push(p.type
    ? `<span class="sc">${escapeHtml(p.type)}</span>`
    : '<span class="sc nc" title="This capture did not record a post type.">◌ type not recorded</span>');
  states.push(e != null
    ? `<span class="sc ok" title="(likes + comments) ÷ views, on this upload&#39;s own figures.">${escapeHtml(engPct(e))} engagement rate</span>`
    : `<span class="sc nc" title="${escapeHtml(engWhy(p))}">engagement rate not computable</span>`);

  const day = toIsoDate(p.d);
  const sub = day
    ? `${Number(day.slice(8, 10))} ${escapeHtml(MONN[Number(day.slice(5, 7)) - 1])} ${day.slice(0, 4)} · UTC`
    : '<span class="nd" title="This post carries no publish date on the record, so it cannot be placed on a day.">◌ no publish date</span>';
  const hnd = _handle(vm, p.pk);

  return `<div class="dttl">${escapeHtml(title)}</div>`
    + `<div class="dsub">${hnd ? `${escapeHtml(hnd)} · ` : ''}${sub}</div>`
    + `<div class="dstates">${states.join('')}</div>`;
}

// The figures panel's own date line — rendered by the SHARED builder, so both
// hosts carry it identically. See D-U30-7 in this file's header for why only
// the "not recoverable" branch can be honest here.
export function figProvHTML(p) {
  if (!p || !p.hasMetrics) return '';
  const why = 'This upload carries no dated capture history that this screen can read, so the day these figures '
    + 'were read is not recoverable from it.';
  return `<div class="figprov unk" title="${escapeHtml(why)}">`
    + '<span class="g" aria-hidden="true">◌</span>'
    + '<span>capture date not recoverable for this upload</span></div>';
}

// ---------------------------------------------------------------------------
// The body: cover, caption, the six figure cells, the real-post link.
// ---------------------------------------------------------------------------

// Task 12a: one figure, a kit stat (K13). A number sits in its number host
// (numAttrs names the artist) and, when the upload carries reading facts,
// opens its source card under post:<id> (the same card the grid and the table
// open). A missing figure is the kit gap mark, never 0, and keeps its reason
// in the gap's spoken name and the cell's title.
function _hasFacts(p) {
  return !!(p && p.postId != null && p.sourceFacts && typeof p.sourceFacts === 'object'
    && sourceCardFrom(p.sourceFacts, { id: 'probe' }));
}

function _gapStat(label, why) {
  const html = stat({ label, value: null })
    .replace(`aria-label="${GAP_LABEL}"`, `aria-label="${escapeHtml(`${GAP_LABEL}: ${why}`)}"`);
  return `<div class="ctnt-railfig" title="${escapeHtml(why)}">${html}</div>`;
}

function _figureCell(p, key, label, why, accountId) {
  const v = p[key];
  const n = v != null && Number.isFinite(Number(v)) ? Number(v) : null;
  if (n == null) return _gapStat(label, p.hasMetrics ? why : NO_METRICS_REASON);
  const src = _hasFacts(p) ? sourceCardId('post', p.postId) : null;
  const html = stat({ label, value: n, format: (x) => exact(x), source: src ? { id: src } : undefined });
  if (p.postId == null) return `<div class="ctnt-railfig">${html}</div>`;
  const plat = _platName(p.bp);
  const host = numAttrs({
    ref: `content:post:${p.postId}:${key}`, value: n, label: plat ? `${label}, ${plat}` : label,
    asOf: p.capturedAt || null, src, accountId,
  });
  return `<div class="ctnt-railfig"${host}>${html}</div>`;
}

// The detail hero, on its own so a resolving cover repaints exactly this much
// and nothing else (154-6 A1). ONE root element, always.
// Task 12a: a resolved cover is the kit cover tile (K15); one not resolved
// yet keeps the platform tile and says why.
function _detailHero(p, mediaCache) {
  const cachedCover = p.cover ? (mediaCache || {})[p.cover] : null;
  const hasCachedCover = cachedCover && cachedCover !== 'pending' && cachedCover !== 'error';
  return hasCachedCover
    ? `<div class="dhero">${coverTile({ title: p.caption || '', artworkUrl: cachedCover }, { size: 'lg' })}</div>`
    : `<div class="dhero dhero--tile" title="${escapeHtml(COVER_UNRESOLVED_REASON)}">${platformTile(p.bp || p.pk, p.typeLabel, { size: 32 })}</div>`;
}

// A caption as HTML with its hashtags marked. The RAW caption is split on
// hashtags FIRST and every piece is escaped on its own. Highlighting after
// escaping turned the `#39` inside an escaped apostrophe (`&#39;`) into a tag
// span, so "don't stop" rendered as "don&#39;t stop". With a capturing split,
// the odd pieces are exactly the hashtags. Shared with posts.js's side rail.
export function captionHtml(raw) {
  return String(raw == null ? '' : raw)
    .split(/(#\w+)/)
    .map((part, i) => (i % 2 === 1 ? `<span class="tag">${escapeHtml(part)}</span>` : escapeHtml(part)))
    .join('');
}

export function postDetailBody(p, mediaCache, { accountId = null } = {}) {
  const cap = captionHtml(p.caption);
  const hasCap = String(p.caption == null ? '' : p.caption).trim() !== '';
  const e = engOf(p);

  // W5-FIX-1: p.cover is a remote CDN URL (content-adapter.js's _toPost); the
  // renderer's CSP blocks a raw hotlink in <img src>, so it has to resolve
  // through the same media:cover proxy/mediaCache every other cover on this
  // screen already uses (posts.js's card + hero, table.js's row). The two
  // original branches here were byte-identical whenever p.cover was set
  // (hasMetrics didn't change the output), so they collapse into one — the
  // NEW branch this collapsing makes room for is "a cover is on record but
  // has not resolved yet", which could never happen before this fix (the raw
  // URL always rendered immediately, resolved or not).
  //
  // 154-6 A1: the resolved value is a `sa-cover://<sha1>` resource reference,
  // and the hero itself is a cover SLOT — one fragment, one root element, so
  // the proxy answering repaints the hero and nothing else. The section label
  // stays OUTSIDE the slot: a slot fragment must have exactly one root.
  const hero = p.cover
    ? `<div class="dsec">Post</div>${coverSlot(p.cover, () => _detailHero(p, mediaCache), mediaCache)}`
    : (p.hasMetrics
      ? `<div class="note" title="${escapeHtml(NO_COVER_REASON)}">◌ No cover image was stored for this upload.</div>`
      : '');

  const noMetricsNote = p.hasMetrics ? ''
    : `<div class="note note--tight" title="${escapeHtml(NO_METRICS_REASON)}">`
      + '◌ This post is on the record from the post extract. No metrics capture has reached it.</div>';

  // Engagement is worked out from this upload's own figures (as the table's
  // column): a stat with no number menu and no card of its own.
  const engCell = e != null
    ? `<div class="ctnt-railfig">${stat({ label: 'Engagement', value: e, format: (x) => engPct(x) })}</div>`
    : _gapStat('Engagement', engWhy(p));

  // The GLOBAL 'open-link' action (app.js:2058 → window.api.shell.openExternal).
  // A <button data-action>, never an <a href> — this renderer navigates by
  // delegated action, and a bare href would navigate the Electron window out
  // of the app (U-10 D-1 / U-12 D-U12-1, same class, same reason). The scheme
  // is gated here as defence in depth even though the main-process handler
  // enforces https-only.
  const link = (p.url && /^https?:\/\//i.test(p.url))
    ? `<button type="button" class="dlink" data-action="open-link" data-url="${escapeHtml(p.url)}">`
      + `${platformGlyph(p.bp, 15)}<span>Open the real post</span><span class="arr" aria-hidden="true">→</span></button>`
    : '<div class="note" title="This capture stored no openable permalink for the upload, so there is nothing to open.">◌ No link was stored for this upload.</div>';

  return hero
    + '<div class="dsec">Caption</div>'
    // The caption is the owner's words: drawn as a quote, escaped.
    + (hasCap ? `<blockquote class="caption">“${cap}”</blockquote>` : '<p class="caption caption--none">No caption</p>')
    + '<div class="dsec">Figures as captured</div>'
    + noMetricsNote
    + figProvHTML(p)
    + '<div class="ctnt-railfigs">'
    + _figureCell(p, 'views', 'Views', 'This capture returned no view count for this upload.', accountId)
    + _figureCell(p, 'likes', 'Likes', 'This capture returned no like count.', accountId)
    + _figureCell(p, 'comments', 'Comments', 'This capture returned no comment count.', accountId)
    + engCell
    + _figureCell(p, 'shares', 'Shares', 'Shares are not returned by every platform, and this capture carries none for this upload.', accountId)
    + _figureCell(p, 'saves', 'Saves', 'Saves are not returned by every platform, and this capture carries none for this upload.', accountId)
    + '</div>'
    + link
    + '<div class="dsec">Comments</div>'
    + '<div class="drow gap"><span class="rail" aria-hidden="true"><span class="pipwrap">'
    + '<svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">'
    + '<circle cx="9" cy="9" r="3.4" fill="none" stroke="currentColor" stroke-width="1.2" stroke-dasharray="2 2"/></svg>'
    + '</span></span><span class="body"><span class="l2">'
    + '<span class="m" title="Comment bodies are loaded per post from a separate read model, which this rail does not '
    + 'call. Absence here says nothing about the post.">◌ comments are not loaded in this rail</span>'
    + '</span></span></div>';
}

// ---------------------------------------------------------------------------
// THE shared level-3 renderer. Both hosts (Table's row detail and Calendar's
// day → post drill) call THIS.
// ---------------------------------------------------------------------------

// Task 12a: the Back control is the kit button (K1), quiet and small, with
// the set's arrow. It keeps data-action="rback"; rail.js RAIL_TOP_FOCUS finds
// it by that action. Its title says where it goes; its name is the label.
export function railBack(label, title) {
  return button({
    label: String(label == null ? '' : label) || 'Back',
    icon: icon('arrow-left'),
    kind: 'quiet',
    size: 'sm',
    action: 'rback',
    title: title || `Back to ${label}`,
  });
}

export function renderRailPost(p, vm, backLabel, backTitle, noteHtml, ctx) {
  if (!p) return '';
  const accountId = (ctx && ctx.activeArtistId) || (vm && vm.accountId) || null;
  return railBack(backLabel, backTitle)
    + (noteHtml || '')
    + postDetailHead(p, vm)
    + postDetailBody(p, (ctx && ctx.mediaCache) || {}, { accountId });
}

// The day-level month name, shared with the rail hosts so the two never drift.
export function monthLabel(key) {
  const parts = String(key || '').split('-');
  const m = Number(parts[1]);
  if (!parts[0] || !Number.isFinite(m) || m < 1 || m > 12) return '';
  return `${MONFULL[m - 1]} ${parts[0]}`;
}
