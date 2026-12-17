// screens/content/post-page.js — THE POST PAGE, the detail pane of the Posts
// workspace (DESIGN-1.6 §5.3; optimize-16 wave 2a-1, unit 2.2, 2026-09-25).
//
//   header   132px cover (opens a large preview), "4 uploads on 4 platforms",
//            the title, the date range and types, the full caption with its
//            hashtags (2 lines + More), visible "Open on {platform}" links,
//            Add note (the Journal door), ••• (Split / Undo grouping)
//   How it did on each platform (.ptab) — one row per upload, never totalled;
//            "vs usual" through the ONE rule (posts:performance)
//   Trend    small multiples, one per upload with at least 2 captures (chart
//            kernel); the rest in one line
//   Around the same time — the weekly brief's jump card when this post falls
//            in its interval (components/jump-card.js); timing only
//   Top comments — coverage first ("Read so far: …"), then the most-liked
//   Notes    the Journal's notes on this post, the where-this-lives chip
//
// Every date and number goes through lib/passport-format.js; view/like/save
// figures are passport cells (.pp-num). Nothing is summed across uploads.
// Pure string rendering, escaped, delegated data-action only.
import { escapeHtml, sentenceCap } from '../../lib.js';
import { fmtCount, fmtCompact, fmtDay, fmtWindow, daysApart, APPROX } from '../../lib/passport-format.js';
import { sourceGlyph, passportNumber, whereThisLives } from '../../components/passport.js';
import { absentCell } from '../../components/absence.js';
import { renderJumpCard } from '../../components/jump-card.js';
import { multiplierBar, infoTip } from '../../components/figure-kit.js';
import { platformName, precisionNote } from '../../adapters/_shared/passport.js';
import {
  pickGroupCover,
  publishText, publishShort, uploadPassport, absentFor, canRegroup, jumpCardsFor, jumpModelFromCard,
  carriedFigure, releasePaceFor, releaseDismissed, canLinkRelease,
} from '../../adapters/content-adapter.js';
import { pinDoor, pinnedPost } from './doors.js';
import { journalDoorAttrs } from '../journal/view.js';
import { vtName } from '../../core/view-transitions.js';
import { renderSince, renderEveryCapture } from './post-since.js';
// release-18 insights: the typical-range capsule beside the views figure.
import { typicalCapsuleHTML } from './typical-capsule.js';
import { updatedLineHTML, newestOf } from '../../components/updated-line.js';
import { menu, iconButton, coverTile, artistHue, sourceTrigger } from '../../components/kit/index.js';
import { sourceCardFrom, sourceCardId } from '../../adapters/_shared/source-card.js';

const e = escapeHtml;
// The header's cover box (px): the kit cover tile drawn at the header's size.
const COVER_BOX = 132;

// ── small words ─────────────────────────────────────────────────────────────

function _plat(p) {
  return platformName(p.pk) || p.bp || '';
}

function _handle(p) {
  return p.handle ? `@${String(p.handle).replace(/^@/, '')}` : '';
}

/** titleOf(caption) → the caption's first line without trailing tags and mentions. */
export function titleOf(caption) {
  const first = String(caption || '').split(/\n/).map((l) => l.trim()).find(Boolean) || '';
  let t = first.replace(/(\s*[#@][\p{L}\p{N}_.]+)+\s*$/u, '').trim();
  if (!t) t = first.trim();
  if (t.length > 96) {
    const cut = t.slice(0, 96);
    const sp = cut.lastIndexOf(' ');
    t = `${(sp > 60 ? cut.slice(0, sp) : cut).trim()}…`;
  }
  return t || 'Untitled post';
}

// Hashtags marked; the RAW caption is split first and each piece escaped on
// its own (escaping first turns the `#39` of an apostrophe into a tag).
function _captionHtml(raw) {
  // Runs of blank lines collapse to one line break (the 2-line clamp would
  // otherwise spend its second line on nothing).
  return String(raw == null ? '' : raw).replace(/[ \t]*\n[ \t\n]*/g, '\n').trim()
    .split(/(#[\p{L}\p{N}_]+)/u)
    .map((part, i) => (i % 2 === 1 ? `<span class="ctnt-tag">${e(part)}</span>` : e(part)))
    .join('');
}

function _typesText(g) {
  return g.types.join(' · ');
}

function _datesText(g) {
  if (!g.from) return null;
  if (g.from === g.to) return publishText(g.first);
  const lo = g.first.prec === 'exact' ? '' : '~';
  return `${lo}${fmtWindow(g.from, g.to)}`;
}

function _uploadsText(g) {
  const n = g.uploads.length;
  const plats = new Set(g.uploads.map((p) => p.bp));
  if (n === 1) return `1 upload · ${_plat(g.uploads[0])}`;
  return `${n} uploads on ${plats.size} platform${plats.size === 1 ? '' : 's'}`;
}

function _basisTag(g) {
  if (g.basis === 'manual') return `<span class="ctnt-ptag">Grouped on this Mac</span>`;
  if (g.basis === 'auto') return `<span class="ctnt-ptag ctnt-ptag--quiet" title="Captions start the same way and the uploads were published within 2 days of each other">Grouped automatically</span>`;
  return '';
}

// A post's UI identity is its first upload's id: a group key can carry an
// owner's override id, which is never printed.
function _anchor(g) {
  return String(g && g.first ? g.first.postId : '');
}

// ── header ──────────────────────────────────────────────────────────────────

// Task 13 (note 38): the cover is the kit cover tile (K15). A resolved cover
// is the art, and opens the larger preview; one not resolved yet is the
// post title's first letter on the artist's colour (no art, no button).
function _cover(g, ctx) {
  const mediaCache = (ctx && ctx.mediaCache) || {};
  const cached = pickGroupCover(g, mediaCache).src;
  const art = `${vtName('creative', g.first.postId, 'art', 'detail')}`;
  const anchor = _anchor(g);
  const name = ctx && ctx.artistName ? String(ctx.artistName) : '';
  const tile = coverTile({ title: titleOf(g.caption), artworkUrl: cached || null, artistColor: name ? artistHue(name) : undefined },
    { size: 'lg', box: COVER_BOX });
  if (!cached) return `<div class="ctnt-pp__cover ctnt-pp__cover--tile"${art}>${tile}</div>`;
  return `<button type="button" class="ctnt-pp__cover" data-action="content-preview" data-key="${e(anchor)}"${art}`
    + ` aria-label="Show the cover larger">${tile}</button>`;
}

function _openLinks(g) {
  const links = g.uploads.filter((p) => p.url && /^https?:\/\//i.test(p.url));
  if (!links.length) return '<p class="ctnt-pp__nolink">No link was saved for these uploads.</p>';
  return '<div class="ctnt-pp__links">' + links.map((p) => `<button type="button" class="ctnt-openon" data-action="open-link" data-url="${e(p.url)}">`
    + `${sourceGlyph(p.pk, { size: 'row', label: false })}<span>Open on ${e(_plat(p))}</span></button>`).join('') + '</div>';
}

// Task 13 (note 26): the More menu is the kit menu (K5), drawn only while it
// is open. Its button says so (aria-expanded) and names it (aria-controls).
// While open it is a focus layer (handlers.js _watchPostMenu): Esc and Tab
// close it, ⌘Z does nothing, the arrow keys move in it (xtabs-keys). The
// grouping items are owner data: a reader Mac is offered none of them
// (canRegroup), only the platform links. A row that cannot run says why in
// its own words.
export const POST_MENU_ID = 'content-post-more';
export const POST_MENU_BTN = 'content-pagebtn';
// The set has no "more" glyph: three filled dots on the set's 16 grid and
// root (a child switches the stroke off for a filled dot, the set's rule).
const DOTS = '<svg viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" focusable="false">'
  + '<circle cx="3.5" cy="8" r="1.3" fill="currentColor" stroke="none"/><circle cx="8" cy="8" r="1.3" fill="currentColor" stroke="none"/>'
  + '<circle cx="12.5" cy="8" r="1.3" fill="currentColor" stroke="none"/></svg>';

function _menuItems(g, ctx, groups) {
  const items = [];
  if (canRegroup(ctx)) {
    const near = Array.isArray(groups) ? groupWithCandidates(g, groups).length > 0 : true;
    items.push(near
      ? { label: 'Group with…', action: 'content-groupwith-open', dataAttrs: { key: _anchor(g) } }
      : { label: 'Group with needs a post from another account within a week', disabled: true });
    if (g.uploads.length > 1) {
      for (const p of g.uploads) {
        items.push({ label: `Split the ${_plat(p)} upload off`, action: 'content-split', dataAttrs: { id: String(p.postId) } });
      }
    }
    if (g.basis === 'manual') {
      items.push({ label: 'Undo this grouping', action: 'content-ungroup', dataAttrs: { ids: g.uploads.map((p) => p.postId).join(',') } });
    }
  }
  const links = g.uploads.filter((p) => p.url && /^https?:\/\//i.test(p.url));
  if (links.length && items.length) items.push({ divider: true });
  for (const p of links) items.push({ label: `Open on ${_plat(p)}`, action: 'open-link', dataAttrs: { url: p.url } });
  return items;
}

function _moreMenu(g, fs, ctx, groups) {
  const items = _menuItems(g, ctx, groups);
  if (!items.length) return '';
  const open = !!(fs && fs.menu === 'page');
  const btn = iconButton({ icon: DOTS, label: 'More for this post', kind: 'quiet', size: 'sm', action: 'cmenu', dataAttrs: { menu: 'page' } })
    .replace('<button ', `<button id="${POST_MENU_BTN}" aria-haspopup="menu" aria-expanded="${open ? 'true' : 'false'}" aria-controls="${POST_MENU_ID}" `);
  return '<div class="ctnt-mwrap ctnt-pp__more">'
    + btn
    + (open ? menu({ id: POST_MENU_ID, items, ariaLabel: 'More for this post' }) : '')
    + '</div>';
}

// Task 13: the caption is the owner's own words, drawn as a quote (the
// opening and closing marks are part of it). No caption is a plain line.
function _captionQuote(caption, capOpen) {
  const body = _captionHtml(caption);
  const cls = `ctnt-pp__cap${capOpen ? ' is-open' : ''}`;
  if (!body) return `<p class="${cls}" id="content-pp-cap"><span class="ctnt-quiet">No caption was saved.</span></p>`;
  return `<blockquote class="${cls}" id="content-pp-cap">“${body}”</blockquote>`;
}

function _header(g, ctx, fs, groups) {
  const title = titleOf(g.caption);
  const capOpen = !!(ctx && ctx.contentCapOpen === _anchor(g));
  // "Pin to Today" (unit 1.5's pins, feature-detected in doors.js): absent,
  // never dead, until the pins module answers.
  let pin = '';
  if (pinDoor()) {
    const on = !!pinnedPost(ctx && ctx.activeArtistId, _anchor(g));
    pin = `<button type="button" class="ctnt-btn${on ? ' is-on' : ''}" data-action="content-pin-today" data-key="${e(_anchor(g))}" aria-pressed="${on}">`
      + `${on ? 'Pinned to Today' : 'Pin to Today'}</button>`;
  }
  const meta = [_datesText(g), _typesText(g)].filter(Boolean).map((t) => `<span>${e(t)}</span>`).join('<span class="ctnt-dot" aria-hidden="true">·</span>');
  return '<header class="ctnt-pp__hd">'
    + _cover(g, ctx)
    + '<div class="ctnt-pp__hb">'
    + `<p class="ctnt-pp__kick">${e(_uploadsText(g))}${_basisTag(g)}</p>`
    + `<h2 class="ctnt-pp__title" id="content-pp-title"${vtName('creative', g.first.postId, 'title', 'detail')}>${e(title)}</h2>`
    + `<p class="ctnt-pp__meta">${meta}</p>`
    + _captionQuote(g.caption, capOpen)
    + (String(g.caption || '').length > 140
      ? `<button type="button" class="ctnt-link ctnt-pp__capmore" data-action="content-cap-more" data-key="${e(_anchor(g))}" aria-expanded="${capOpen}" aria-controls="content-pp-cap">${capOpen ? 'Less' : 'More'}</button>`
      : '')
    + _openLinks(g)
    + `<div class="ctnt-pp__acts">${pin}${_moreMenu(g, fs, ctx, groups)}</div>`
    + '</div></header>';
}

// ── How it did on each platform ─────────────────────────────────────────────

// One figure cell. `printed` collects the passports the table prints (for
// the block-head precision note).
//   · a value the newest capture read: the upload's own figure;
//   · a value the newest capture did NOT re-read (null now, read before): the
//     last value read, muted and dated ("14 · Sep 14, not re-read");
//   · otherwise "—" with the short reason.
// `rowStale`: the whole upload was not in the newest capture (its own last
// capture is older than the post's newest): every figure is muted and the
// Upload cell dates it once.
function _fig(p, field, ctx, printed, { rowStale = false, passport = true, notes = null } = {}) {
  const muted = rowStale ? ' is-muted' : '';
  if (p[field] != null) {
    if (!passport) return `<span class="n${muted}">${e(fmtCount(p[field]))}</span>`;
    const pp = uploadPassport(p, field, { artist: ctx && ctx.artistName });
    if (pp && pp.value.n != null) {
      printed.push(pp);
      return `<span class="ctnt-ptab__v${muted}">${passportNumber(pp, { size: 'row' })}</span>`;
    }
  }
  const c = carriedFigure(p, field);
  if (c) {
    let num;
    if (passport) {
      const pp = uploadPassport(p, field, { artist: ctx && ctx.artistName, value: c.n, capturedAt: c.capturedAt || `${c.day}T12:00:00Z` });
      if (pp) printed.push(pp);
      num = pp ? passportNumber(pp, { size: 'row' }) : `<span class="n">${e(fmtCount(c.n))}</span>`;
    } else {
      num = `<span class="n">${e(fmtCount(c.n))}</span>`;
    }
    // The dated stamp lives behind the row's ⓘ (SCREEN-ANATOMY-17 §4), not
    // stacked in a narrow stat column; screen readers still get it.
    const stamp = `${field} ${fmtDay(c.day)}, not re‑read`;
    if (notes) notes.push(stamp);
    return `<span class="ctnt-ptab__v is-muted">${num}</span><span class="ctnt-ptab__stale">${e(fmtDay(c.day))}, not re‑read</span>`;
  }
  const a = absentFor(p, field) || { reason: 'platform_silent', vars: null };
  return absentCell(a.reason, a.vars);
}

// 2026-09-27 owner restyle: the vs-usual figure draws as a multiplierBar
// (components/figure-kit.js), never a table cell, with a small "vs 10
// videos, same age" meta beside it. The full basis sentence ("Median of 8
// Facebook videos published Jun 16…") is not dropped — it is the meta's
// title (a hover/focus detail), so the row stays one line at a glance.
function _vsMeta(w) {
  const compact = String(w.compact || '');
  const tail = compact.replace(/^.*?·\s*/, '');
  return tail || compact;
}

function _vsUsual(r) {
  if (!r) return '<span class="ctnt-quiet">Reading…</span>';
  const w = r.words || {};
  if (!w.badge) {
    return `<span class="ctnt-vu ctnt-vu--none" title="${e(r.reasonText || 'No baseline')}">No baseline</span>`
      + `<span class="ctnt-vu__why" title="${e(r.reasonText || '')}">${e(_noBaselineShort(r))}</span>`;
  }
  const bar = multiplierBar(r.ratio, {
    usual: r.baseline ? r.baseline.median : null,
    unit: r.metric ? r.metric.noun : '',
    tone: w.badge.muted ? 'neutral' : 'good',
  });
  return `<span class="ctnt-plat__vswrap${w.badge.muted ? ' is-muted' : ''}">${bar}`
    + `<span class="ctnt-plat__vsmeta" title="${e(w.basisText || '')}">vs ${e(_vsMeta(w))}</span></span>`;
}

function _noBaselineShort(r) {
  const t = String(r.reasonText || '');
  const m = /^No baseline:\s*(.+?)\.?$/.exec(t);
  const s = m ? m[1] : t;
  return s;
}

// One stat pill (likes/comments/shares/saves): the number, then its noun.
// Absence still routes through absentCell/carriedFigure inside `_fig` — the
// pill is a display wrapper only, never a second reimplementation of the
// absence vocabulary (component law, components/absence.js header).
function _pill(p, field, noun, ctx, printed, rowStale, notes) {
  return `<span class="ctnt-plat__pill"><span class="ctnt-plat__pv">${_fig(p, field, ctx, printed, { rowStale, passport: field === 'likes', notes })}</span>`
    + `<span class="ctnt-plat__pl">${e(noun)}</span></span>`;
}

// 2026-09-27 owner restyle: "By platform" is a card of ROWS (kit.css's
// bp-row idiom), not a table — one row per upload: line one is the account +
// type with the publish date chip at its end; line two is the big views
// figure (typical-range capsule under it), its likes/comments/shares/saves
// pills, and the vs-usual bar and its meta on the right. Every honesty rule survives unchanged: absent is never 0, a figure
// the newest capture did not re-read stays muted and dated, and nothing here
// is summed across uploads (still "each on its own platform").
function _platRow(p, { asOf, byPost, unavailable, ctx, printed, withSaves }) {
  const rowStale = !!(asOf && p.capDay && p.capDay < asOf);
  const r = byPost ? (byPost.get(Number(p.postId)) || undefined) : (unavailable ? undefined : null);
  const pub = publishText(p) || '—';
  const who = _handle(p) || _plat(p);
  const notes = [];
  // The views figure and its typical-range capsule share ONE grid cell (the
  // capsule sits under the number): .ctnt-plat__figs is display:contents, so
  // a loose capsule child would claim a stat track and shove every later cell
  // one track right (QA r18: squeezed views, overlapping likes, wrapped date).
  const cells = '<span class="ctnt-plat__views">'
    + '<span class="ctnt-plat__lead">' + _fig(p, 'views', ctx, printed, { rowStale, notes }) + '<span class="ctnt-plat__leadl">views</span></span>'
    + (p.views != null ? typicalCapsuleHTML(p, { size: 'detail' }) : '')
    + '</span>'
    + _pill(p, 'likes', 'likes', ctx, printed, rowStale, notes)
    + _pill(p, 'comments', 'comments', ctx, printed, rowStale, notes)
    + _pill(p, 'shares', 'shares', ctx, printed, rowStale, notes)
    + (withSaves ? _pill(p, 'saves', 'saves', ctx, printed, rowStale, notes) : '');
  const stale = rowStale ? `Last read ${fmtDay(p.capDay)}, not in the ${fmtDay(asOf)} capture` : '';
  const tipText = [stale, ...notes.map((n) => sentenceCap(n))].filter(Boolean).join('. ');
  return `<li class="ctnt-plat__row${rowStale ? ' is-stale' : ''}">`
    + '<div class="ctnt-plat__who">'
    + sourceGlyph(p.pk, { size: 'row', label: false })
    + `<span class="ctnt-plat__h" title="${e(`${_plat(p)} ${_handle(p)}`.trim())}">${e(who)}</span>`
    + `<span class="fk-chip">${e(p.typeLabel || '')}</span>`
    + (tipText ? infoTip(tipText, { label: 'Why some figures are muted' }) : '')
    + (stale ? `<span class="ctnt-ptab__stale">${e(stale)}</span>` : '')
    // The publish date rides the account line (right-aligned), so it never
    // needs a track of its own and never drops to a line by itself.
    + `<span class="ctnt-plat__date fk-chip" title="Published">${e(pub)}</span>`
    + '</div>'
    + '<div class="ctnt-plat__figs">' + cells + '</div>'
    + `<div class="ctnt-plat__vs">${r === undefined ? '<span class="ctnt-quiet">—</span>' : _vsUsual(r)}</div>`
    + '</li>';
}

function _ptab(g, perf, ctx) {
  const asOf = g.newestCapture;
  const byPost = perf && perf.byPost instanceof Map ? perf.byPost : null;
  const shared = [
    asOf ? `as of the ${fmtDay(asOf)} capture` : 'no capture yet',
    'each on its own platform',
    'never added together',
  ];
  const printed = [];
  const unavailable = !!(ctx && ctx.contentPerf && ctx.contentPerf.status === 'unavailable');
  // Saves only where a platform stored them (a column of dashes says nothing).
  const withSaves = g.uploads.some((p) => p.saves != null);
  const rows = g.uploads.map((p) => _platRow(p, { asOf, byPost, unavailable, ctx, printed, withSaves })).join('');
  const best = perf && perf.bestText ? `<p class="ctnt-ptab__best">${e(perf.bestText)} (the highest same-age multiple of these uploads)</p>` : '';
  // §10 exactness: a stored figure whose precision was not recorded never
  // looks exact — the block head says so once (the kernel's own sentence).
  // 2026-09-27 owner restyle: this sentence and the "vs usual" explanation
  // below now live behind ONE ⓘ in the section head, not as loose paragraphs.
  const prec = precisionNote(printed);
  const tipSentence = [
    'A stored figure carries its own uploader’s figures, each on its own platform, never added together.',
    '“vs usual” compares an upload with the same account’s uploads of the same type from the 90 days before it, read at the same age where there is enough history. A figure the newest capture did not re-read keeps its last value, muted and dated.',
    prec ? `${prec}: a figure may be the platform’s rounded display.` : '',
  ].filter(Boolean).join(' ');
  return `<section class="ctnt-sec" aria-labelledby="content-ptab-h" data-ptab style="--plat-pills:${withSaves ? 4 : 3}">`
    + `<div class="ctnt-sec__hd"><h3 id="content-ptab-h">By platform</h3>`
    + `<span class="fk-chip">${e(shared[0])}</span>`
    + infoTip(`${shared.slice(1).join(', ')}. ${tipSentence}`, { label: 'By platform, explained' })
    + '</div>'
    + best
    + `<ul class="ctnt-plat__rows card">${rows}</ul>`
    // release-18 insights: "Updated …" — the newest capture of these uploads.
    + updatedLineHTML(newestOf(g.uploads.map((p) => (p && p.capturedAt ? String(p.capturedAt) : null))) || asOf || null,
      { cls: 'ctnt-updated' })
    + '</section>';
}

// ── Around the same time ────────────────────────────────────────────────────

function _paceRow(card) {
  const rid = card.evidence.ref.releaseId;
  const plat = (card.kicker && card.kicker.platformName) || platformName(card.platform) || '';
  return '<div class="ctnt-rel__pace">'
    + `<p class="ctnt-rel__h">${e(card.headline)}</p>`
    + (card.usualLine ? `<p class="ctnt-rel__u">${e(card.usualLine)}.</p>` : '')
    + `<p class="ctnt-rel__src">${e(plat)}${card.readings && card.readings.text ? ` · ${e(card.readings.text)}` : ''} · this post was published inside these readings</p>`
    + `<button type="button" class="ctnt-link ctnt-rel__go" data-action="open-release" data-release-id="${e(String(rid))}">Release ›</button>`
    + '</div>';
}

// Release pace (the brief's release card) only for a release this post is
// linked to, or that its caption / the artist's own comment names (§5.3).
function _releaseRows(g, page, ctx) {
  const rel = page && page.releases;
  if (!rel || rel.status !== 'ready') return '';
  const cards = (page.jumps && Array.isArray(page.jumps.releases)) ? page.jumps.releases : [];
  const cardFor = (id) => cards.find((c) => String(c.evidence.ref.releaseId) === String(id)) || null;
  const artist = (ctx && ctx.activeArtistId) || '';
  const anchor = _anchor(g);
  const out = [];
  // CONTENT-LL item 6: a live link is always said, with or without a pace
  // card: "Linked to <release>", the release's name a door to its page. No
  // write control here (the link is undone from the release page or ⌘Z).
  for (const l of rel.linked) {
    const card = releasePaceFor(cardFor(l.releaseId), g);
    const door = `<button type="button" class="ctnt-link ctnt-rel__door" data-action="open-release" data-release-id="${e(String(l.releaseId))}">${e(l.title || 'this release')}</button>`;
    out.push('<li class="ctnt-rel" data-linked-release>'
      + `<p class="ctnt-rel__k">Linked to ${door}</p>${card ? _paceRow(card) : ''}</li>`);
  }
  const linkedIds = new Set(rel.linked.map((l) => String(l.releaseId)));
  for (const m of rel.mentions) {
    if (linkedIds.has(String(m.releaseId)) || releaseDismissed(artist, anchor, m.releaseId)) continue;
    const plat = platformName(m.where.pk) || '';
    const where = m.where.kind === 'caption' ? `The ${plat} caption` : `The artist’s own comment on ${plat}`;
    const card = releasePaceFor(cardFor(m.releaseId), g);
    const ids = g.uploads.map((p) => p.postId).join(',');
    // CONTENT-WB M-5: "Not related" is kept on this Mac only, so a reader Mac
    // is offered it too (with its Undo); Link writes owner data and is not.
    const canLink = canLinkRelease(ctx);
    const acts = '<div class="ctnt-rel__acts">'
      + (canLink ? `<button type="button" class="ctnt-btn" data-action="content-rel-link" data-ids="${e(ids)}" data-release-id="${e(String(m.releaseId))}" data-title="${e(m.title)}">Link to ${e(m.title)}</button>` : '')
      + `<button type="button" class="ctnt-btn ctnt-btn--plain" data-action="content-rel-no" data-key="${e(anchor)}" data-release-id="${e(String(m.releaseId))}">Not related</button></div>`;
    out.push('<li class="ctnt-rel ctnt-rel--sug">'
      + `<p class="ctnt-rel__k"><strong>Promotes a release?</strong> ${e(where)} names “${e(m.title)}”.${canLink ? ' Linking puts this post on the release page.' : ''}</p>`
      + (card ? _paceRow(card) : '') + acts + '</li>');
  }
  return out.length ? `<ul class="ctnt-rel__list">${out.join('')}</ul>` : '';
}

function _around(g, page, ctx) {
  const j = page && page.jumps;
  const cards = j && j.status === 'ready' ? jumpCardsFor(j.cards, g) : [];
  const html = cards.map((c) => renderJumpCard(jumpModelFromCard(c), { id: `content-jump-${e(String(c.id || ''))}` })).join('');
  const rel = _releaseRows(g, page, ctx);
  // Controller ruling after 1.9 D Content Task 16: the section is drawn only
  // when it has something to show (as before Task 16); it takes its place in
  // the page order (M4) when it is drawn.
  if (!html && !rel) return '';
  return '<section class="ctnt-sec ctnt-around" aria-labelledby="content-around-h" data-around>'
    + '<div class="ctnt-sec__hd"><h3 id="content-around-h">Around the same time</h3>'
    + `<span class="fk-chip">timing only, never a cause</span></div>`
    + `<div class="ctnt-around__cards">${html}${rel}</div></section>`;
}

// ── Group with… (stage 2: the owner groups this post with a nearby one) ─────

const GROUP_WITH_DAYS = 7;
const GROUP_WITH_MAX = 8;

/** groupWithCandidates(g, groups) → nearby posts on other accounts, nearest first. Pure. */
export function groupWithCandidates(g, groups) {
  if (!g || !Array.isArray(groups)) return [];
  const mine = new Set(g.uploads.map((p) => p.pk));
  const out = [];
  for (const o of groups) {
    if (!o || o.key === g.key || !o.from || !g.from) continue;
    if (o.uploads.some((p) => mine.has(p.pk))) continue;
    const d = (a, b) => { const x = daysApart(a, b); return x == null ? Infinity : Math.abs(x); };
    // Overlapping date spans are 0 apart; otherwise the nearest ends.
    const gap = (o.from <= g.to && g.from <= o.to) ? 0 : Math.min(d(o.from, g.to), d(o.to, g.from));
    if (gap > GROUP_WITH_DAYS) continue;
    out.push({ o, gap });
  }
  return out.sort((a, b) => a.gap - b.gap || (a.o.sortKey < b.o.sortKey ? 1 : -1)).slice(0, GROUP_WITH_MAX).map((x) => x.o);
}

function _groupWith(g, ctx, groups) {
  if (!canRegroup(ctx) || !ctx || ctx.contentGroupWith !== _anchor(g)) return '';
  const cands = groupWithCandidates(g, groups);
  const mineIds = g.uploads.map((p) => p.postId);
  const rows = cands.map((o) => {
    const ids = mineIds.concat(o.uploads.map((p) => p.postId)).join(',');
    const glyphs = o.bps.map((bp) => sourceGlyph(bp, { size: 'row', label: false })).join('');
    return '<li><button type="button" class="ctnt-gw__row" data-action="content-groupwith" '
      + `data-ids="${e(ids)}"><span class="ctnt-gw__g" aria-hidden="true">${glyphs}</span>`
      + `<span class="ctnt-gw__t">${e(titleOf(o.caption))}</span>`
      + `<span class="ctnt-gw__d n">${e(publishShort(o.first) || '')} · ${e(o.bps.map((bp) => platformName(bp) || bp).join(', '))}</span></button></li>`;
  }).join('');
  return `<section class="ctnt-gw" aria-labelledby="content-gw-h"><div class="ctnt-sec__hd"><h3 id="content-gw-h">Group with…</h3>`
    + `<p class="ctnt-sec__shared"><span>posts on other accounts within ${GROUP_WITH_DAYS} days</span><span class="ctnt-dot" aria-hidden="true">·</span><span>each upload keeps its own figures</span></p></div>`
    + (rows ? `<ul class="ctnt-gw__list">${rows}</ul>` : '<p class="ctnt-quiet">No posts on other accounts within 7 days of this one.</p>')
    + `<div class="ctnt-gw__acts"><button type="button" class="ctnt-btn ctnt-btn--plain" data-action="content-groupwith-close">Cancel</button>${whereThisLives('local')}</div></section>`;
}

// ── Top comments ────────────────────────────────────────────────────────────

const COMMENTS_SHOWN = 5;
const COMMENTS_MORE = 20;

function _isArtist(author, g) {
  const a = String(author || '').replace(/^@/, '').trim().toLowerCase();
  if (!a) return false;
  return g.uploads.some((p) => p.handle && String(p.handle).replace(/^@/, '').trim().toLowerCase() === a);
}

// 1.9 D Content Task 16: the comment figures, honest. "Read N of M comments"
// comes from ONE read's own outcome (Task 14 commentRead): the service's count
// as that read saw it and how many it got through. A rounded service count is
// "≈1.2K" (note 20). A read that stopped early says so beside the figures,
// never instead of them (note 13). With no outcome on record there is no "of":
// the platform's count and the stored comments came from different reads.
const EARLY = 'the latest read stopped early';
const _finite = (v) => (v != null && Number.isFinite(Number(v)) ? Number(v) : null);

function _commentRead(d) {
  return d && d.commentRead && typeof d.commentRead === 'object' ? d.commentRead : null;
}

// The pieces of one upload's comment line: { lead, num, tail, early } where
// `num` is the figure that opens the source card (the service's count, or
// the read count when the count is not on record).
function _commentParts(d) {
  const cr = _commentRead(d);
  const captured = d ? _finite(d.totalCommentsCaptured) : null;
  // CONTENT-LL item 4: no read on record and nothing stored is no read at all
  // (never "0 comments read").
  if (!cr) return captured == null || captured <= 0 ? null : { lead: '', num: null, tail: `${fmtCount(captured)} comments read`, early: false };
  const rc = _finite(cr.reportedCount);
  const early = cr.truncated === true;
  const shown = rc == null ? null : (cr.reportedRounded === true ? `${APPROX}${fmtCompact(rc)}` : fmtCount(rc));
  // CONTENT-WB C-2: "Read N of M" only when N and M come from the SAME read.
  // The newest read with a count and no list says its own count and day; the
  // comments stored from earlier reads are a separate statement (`also`),
  // never joined to it by "of".
  const read = _finite(cr.readCount);
  if (read != null && shown != null) return { lead: `Read ${fmtCount(read)} of `, num: shown, tail: ' comments', early, also: null };
  if (read != null) return { lead: '', num: fmtCount(read), tail: ' comments read', early, also: null };
  const stored = captured != null && captured > 0 ? `${fmtCount(captured)} comment${captured === 1 ? '' : 's'} stored from earlier reads` : null;
  if (shown != null) {
    const day = cr.at ? fmtDay(cr.at) : null;
    return { lead: '', num: shown, tail: ` comments reported${day ? ` on ${day}` : ''}; the list was not read in that capture`, early, also: stored, listless: true };
  }
  if (stored) return { lead: '', num: null, tail: stored, early, also: null };
  return null;
}

/** commentLine(detail, upload) -> the comment line's words, or null when nothing was read. */
export function commentLine(d, _p) {
  const parts = _commentParts(d);
  if (!parts) return null;
  return `${parts.lead}${parts.num || ''}${parts.tail}${parts.early ? ` · ${EARLY}` : ''}${parts.also ? `. ${parts.also}` : ''}`;
}

function _commentFacts(cr) {
  return {
    source: null, capturedAt: cr.at || null, capturedBy: null, dataThrough: null, dataThroughBasis: null,
    // Exact only when the service's count was not rounded and the read
    // finished; otherwise the card says "Not recorded", never "exact".
    precision: cr.reportedRounded === false && cr.truncated === false ? 'exact' : null,
    basis: null,
  };
}

const _commentCardId = (p) => sourceCardId('comments', p.postId);

/** commentSourceEntries(g, page) -> collectSourceCards entries for the uploads whose comment line has a card. */
export function commentSourceEntries(g, page) {
  const details = page && page.details instanceof Map ? page.details : new Map();
  const out = [];
  for (const p of (g && Array.isArray(g.uploads) ? g.uploads : [])) {
    const d = details.get(Number(p.postId));
    const cr = _commentRead(d);
    const parts = _commentParts(d);
    if (!cr || !parts || !parts.num) continue;
    const facts = _commentFacts(cr);
    if (!sourceCardFrom(facts, { id: 'probe' })) continue;
    out.push({
      id: _commentCardId(p), facts, platform: _plat(p) || null,
      sentence: parts.listless
        ? 'The comment count the service showed at the latest comment read. That read did not get the list of comments.'
        : 'The comment count the service showed at the latest comment read, and how many comments that read got through.',
    });
  }
  return out;
}

// CONTENT-LL item 4: each line names the upload it is about: its platform,
// and its handle too when two uploads of the post share a platform.
function _whoOf(g, p) {
  const plat = _plat(p);
  const twin = g.uploads.some((q) => q !== p && _plat(q) === plat);
  const h = twin ? _handle(p) : '';
  return h ? `${plat} ${h}` : plat;
}

function _coverage(g, details) {
  const cards = new Set(commentSourceEntries(g, { details }).map((x) => x.id));
  return g.uploads.map((p) => {
    const d = details.get(Number(p.postId));
    const parts = _commentParts(d);
    const logo = sourceGlyph(p.pk, { size: 'row', label: false });
    const who = _whoOf(g, p);
    if (!parts) return `<span class="fk-chip tag">${logo}<span>${e(who)}: not read here</span></span>`;
    const id = _commentCardId(p);
    const num = parts.num == null ? '' : (cards.has(id) ? sourceTrigger({ id, label: parts.num }) : e(parts.num));
    const early = parts.early ? `<span class="ctnt-cm__early"> · ${e(EARLY)}</span>` : '';
    const also = parts.also ? `<span class="ctnt-cm__also">. ${e(parts.also)}</span>` : '';
    return `<span class="fk-chip ctnt-cm__read" data-comment-read title="${e(who)}">${logo}<span>${e(`${who}: `)}${e(parts.lead)}${num}${e(parts.tail)}${early}${also}</span></span>`;
  }).join('');
}

// A compact card per comment (kit.css idiom): logo, @author, a muted date,
// a right-aligned ♥ chip, the text capped at 3 lines. No text (a sticker or
// media-only comment) says so, never a blank card.
function _commentCard(c, g) {
  const artist = _isArtist(c.author, g) ? '<span class="ctnt-cm__artist">(artist)</span>' : '';
  const when = c.publishedAt ? fmtDay(c.publishedAt) : null;
  const likes = c.likedCount != null
    ? `<span class="ctnt-cm__likes fk-chip" aria-label="${e(`${fmtCount(c.likedCount)} like${c.likedCount === 1 ? '' : 's'}`)}"><span aria-hidden="true">♥</span> ${e(fmtCount(c.likedCount))}</span>`
    : `<span class="ctnt-cm__likes fk-chip tag" title="Likes not reported"><span aria-hidden="true">♥</span> —</span>`;
  const text = c.text
    ? `<p class="ctnt-cm__t">${e(c.text)}</p>`
    : '<p class="ctnt-cm__t ctnt-quiet">No text (sticker or media)</p>';
  return '<li class="ctnt-cm__card card">'
    + `<div class="ctnt-cm__hd">${sourceGlyph(c.p.pk, { size: 'row', label: false })}`
    + `<span class="ctnt-cm__au">${e(c.author || 'Someone')}</span>${artist}`
    + (when ? `<span class="ctnt-cm__when">${e(when)}</span>` : '')
    + likes + '</div>'
    + text + '</li>';
}

function _comments(g, page, ctx) {
  const hd = '<div class="ctnt-sec__hd"><h3 id="content-cm-h">Top comments</h3>'
    + `<span class="fk-chip">most-liked first</span>${infoTip('Across all of these uploads, most-liked first.', { label: 'Top comments, explained' })}</div>`;
  const wrap = (inner) => `<section class="ctnt-sec ctnt-cm" aria-labelledby="content-cm-h">${hd}${inner}</section>`;
  if (!page || page.status === 'loading') {
    return wrap('<ul class="ctnt-cm__list" aria-busy="true">' + '<li class="ctnt-cm__item ctnt-cm__item--sk"><span class="sk-line"></span><span class="sk-line sk-line--s"></span></li>'.repeat(3) + '</ul>');
  }
  if (page.status === 'error') {
    return wrap('<p class="ctnt-err">Couldn’t read the comments. <button type="button" class="ctnt-link" data-action="content-page-retry">Retry</button></p>');
  }
  const details = page.details instanceof Map ? page.details : new Map();
  const cover = _coverage(g, details);
  const all = [];
  for (const p of g.uploads) {
    const d = details.get(Number(p.postId));
    for (const c of (d && Array.isArray(d.comments) ? d.comments : [])) all.push({ ...c, p });
  }
  all.sort((a, b) => (b.likedCount == null ? -1 : b.likedCount) - (a.likedCount == null ? -1 : a.likedCount));
  const n = ctx && ctx.contentCmMore === _anchor(g) ? COMMENTS_MORE : COMMENTS_SHOWN;
  const list = all.slice(0, n).map((c) => _commentCard(c, g)).join('');
  const more = all.length > n
    ? `<button type="button" class="ctnt-link" data-action="content-cm-more" data-key="${e(_anchor(g))}">Show ${e(String(Math.min(all.length, COMMENTS_MORE) - n))} more</button>`
    : (n > COMMENTS_SHOWN ? `<button type="button" class="ctnt-link" data-action="content-cm-more" data-key="">Show fewer</button>` : '');
  // CONTENT-LL item 4: "No comments have been read" only when no upload has a
  // read; reads that stored no comment text say that instead.
  const anyRead = g.uploads.some((p) => _commentParts(details.get(Number(p.postId))) != null);
  const body = all.length
    ? `<ul class="ctnt-cm__list ctnt-cm__list--cards">${list}</ul>${more}`
    : (anyRead
      ? '<p class="ctnt-quiet">No comment text was stored from these reads.</p>'
      : '<p class="ctnt-quiet">No comments have been read for these uploads.</p>');
  return wrap(`<p class="ctnt-cm__cov">${cover}</p>${body}`);
}

// ── Notes ───────────────────────────────────────────────────────────────────

function _notes(g, page) {
  const title = titleOf(g.caption);
  const lead = g.lead || g.first;
  const door = `<button type="button" class="ctnt-btn"${journalDoorAttrs({ type: 'post', ref: String(lead.postId), label: title, kind: 'note' })}>Add note…</button>`;
  const n = page && page.notes;
  let body;
  if (!n || n.status === 'loading') body = '<p class="ctnt-quiet">Reading notes…</p>';
  else if (n.status === 'error') body = '<p class="ctnt-err">Couldn’t read the notes. <button type="button" class="ctnt-link" data-action="content-page-retry">Retry</button></p>';
  else if (!n.list.length) body = '<p class="ctnt-quiet">No notes on this post yet. A note here also marks its day on this post’s charts.</p>';
  else {
    body = '<ul class="ctnt-notes__list">' + n.list.map((x) => `<li><span class="ctnt-notes__d n">${e(fmtDay(x.date))}</span><span>${e(x.label)}</span></li>`).join('') + '</ul>';
  }
  return '<section class="ctnt-sec ctnt-notes" aria-labelledby="content-notes-h">'
    + '<div class="ctnt-sec__hd"><h3 id="content-notes-h">Notes</h3></div>'
    + `<div class="ctnt-notes__body">${body}<div class="ctnt-notes__acts">${door}${whereThisLives('local')}</div></div></section>`;
}

// ── preview ─────────────────────────────────────────────────────────────────

function _preview(g, ctx) {
  if (!ctx || ctx.contentPreview !== _anchor(g)) return '';
  const mediaCache = ctx.mediaCache || {};
  const src = pickGroupCover(g, mediaCache).src;
  if (!src) return '';
  return '<div class="ctnt-preview" role="dialog" aria-modal="true" aria-label="Cover, larger">'
    + '<button type="button" class="ctnt-preview__scrim" data-action="content-preview-close" aria-label="Close"></button>'
    + `<figure class="ctnt-preview__fig"><img src="${e(src)}" alt="" loading="lazy" decoding="async">`
    + `<figcaption>${e(titleOf(g.caption))}</figcaption></figure>`
    + '<button type="button" class="ctnt-btn ctnt-preview__close" data-action="content-preview-close">Close</button></div>';
}

// ── the page ────────────────────────────────────────────────────────────────

function _skeleton() {
  return '<article class="ctnt-pp ctnt-pp--sk" aria-busy="true" aria-label="Loading the post">'
    + '<header class="ctnt-pp__hd"><div class="ctnt-pp__cover ctnt-pp__cover--text"></div>'
    + '<div class="ctnt-pp__hb"><span class="sk-line sk-line--s"></span><span class="sk-line sk-line--l"></span><span class="sk-line"></span><span class="sk-line"></span></div></header>'
    + '<section class="ctnt-sec"><span class="sk-line sk-line--s"></span><span class="sk-block"></span></section></article>';
}

/**
 * renderPostPage(group, { vm, fs, perf, loading }, ctx) → the detail pane.
 * `ctx.contentPage` carries the async parts for `group.key` (details: top
 * comments; jumps; notes), filled by handlers.js.
 */
export function renderPostPage(group, opts = {}, ctx = {}) {
  if (opts.loading) return _skeleton();
  if (!group) {
    return '<article class="ctnt-pp ctnt-pp--empty"><p class="ctnt-quiet">Pick a post to see how it did on each platform.</p></article>';
  }
  const page = ctx && ctx.contentPage && ctx.contentPage.key === group.key && ctx.contentPage.accountId === (ctx.activeArtistId || null)
    ? ctx.contentPage : null;
  return `<article class="ctnt-pp" aria-labelledby="content-pp-title">`
    + _header(group, ctx, opts.fs, opts.groups)
    + _groupWith(group, ctx, opts.groups)
    // 1.9 D Content Task 16 (M4): the page's one job is how the post did on
    // each platform, so that table comes first; the raw log (Every capture)
    // comes last. Only the order changed; no section is dropped or merged.
    + _ptab(group, opts.perf, ctx)
    + renderSince(group, page, ctx)
    + _around(group, page, ctx)
    + '<div class="ctnt-pp__pair">' + _comments(group, page, ctx) + _notes(group, page) + '</div>'
    + renderEveryCapture(group, page, ctx)
    + _preview(group, ctx)
    + '</article>';
}

export { publishShort };
