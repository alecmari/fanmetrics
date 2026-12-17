// screens/content/posts.js — the Posts view: exactly TWO places, like
// Photos/Mail (2026-09-27 owner: one grid→post model). GRID is the whole
// page, full width, with no detail pane and no auto-selected post. Picking a
// card opens the POST PAGE (contentPostOpen), which replaces the grid
// entirely; ‹ Content / Esc return to the grid. The unit 1.3 pane splitter is
// no longer used for Posts (DESIGN-1.6 §5.3 origin; optimize-16 wave 2a-1,
// unit 2.2, 2026-09-25).
//
// A POST is one piece of content; an UPLOAD is that post on one account.
// Uploads are grouped by adapters/content-adapter.js buildPostGroups (a
// manual override first, then the stage-1 automatic rule). Figures are never
// added across uploads: a card heads with its LEAD upload (the largest
// single-platform figure) and says which platform that figure is from.
//
// THE GRID PANE (lead of the split) is sticky and scrolls on its own; its head
// is sticky inside it ("24 posts (45 uploads across platforms) · Aug 25 –
// Sep 21"). 1.9 D Task 11: the grid head is gone; the scroll opens with the
// coverage line ("Saved 1,610 posts across 4 accounts ›"), then the dot strip,
// the review region (screens/content/review.js), then the cards. Width adds cards, never bigger
// cards (a container query on the pane).
//
// THE CARD: 4:5 cover (a text card when no cover was stored), the monochrome
// platform glyph stack, the "vs usual" chip of the lead upload (hidden with no
// baseline; muted below half of usual and for "ages differ"), a 2-line
// caption, the lead's figure as a passport cell, and the first date.
//
// Renderer law: pure string rendering, escapeHtml on every interpolation,
// delegated data-action only.
import { escapeHtml, basePlatform } from '../../lib.js';
import { button } from '../../components/kit/button.js';
import { coverSlot } from '../../cover-slots.js';
import { vtName } from '../../core/view-transitions.js';
import { rovingGroupAttr } from '../../core/roving-tabindex.js';
import { fmtCount, fmtCompact, fmtDay } from '../../lib/passport-format.js';
import { sourceGlyph } from '../../components/passport.js';
import { stat } from '../../components/kit/stat.js';
import { emptyState, skeleton } from '../../components/kit/empty.js';
import { numAttrs } from '../../components/number-menu.js';
import { sourceCardFrom, sourceCardId } from '../../adapters/_shared/source-card.js';
import { platformName } from '../../adapters/_shared/passport.js';
import {
  buildPostGroups, sortGroups, publishShort, coverageRows, removedLine, contentHandle,
  pickGroupCover, windowNeedsMore, dotStripRows, stripX, STRIP_BAND, STRIP_LO, STRIP_HI, canRegroup,
} from '../../adapters/content-adapter.js';
import { icon } from '../../icons.js';
import { selectedSet, selectionPlan, selectBar, selectBusy } from './select.js';
import { platformTile } from '../../components/post-tile.js';
import { accountLabel, infoTip } from '../../components/figure-kit.js';
import { serviceLogo } from '../../components/service-viz.js';
import { registerContentPane } from './view.js';
import { renderReview } from './review.js';
import { visiblePosts, registerCardedCount, winDef, passPk, windowShowsStrip, fsWindow, filtering, listCapped } from './filters.js';
import { renderPostPage } from './post-page.js';
import { renderPostRail, renderPostNavHead } from './post-nav.js';
// release-18 insights (fix round 2): "Updated …" under the grid.
import { updatedLineHTML, newestOf } from '../../components/updated-line.js';

// ---------------------------------------------------------------------------
// The brief read model's fold key (electron weekly-brief) is tested for
// parity against these two functions (tests/opt-w1c-u21a-weekly-brief-fix).
// Content's own grid no longer groups by them: it groups with
// content-adapter buildPostGroups (the §5.3 stage-1 rule). Kept verbatim so
// the brief's parity pin still describes a real renderer function until 2.1a
// adopts groupCaptionKey (unit report, needs).
// ---------------------------------------------------------------------------
export function normCaption(s) {
  return String(s == null ? '' : s)
    .toLowerCase()
    .replace(/#[\w]+/g, ' ')
    .replace(/[^a-z0-9 ]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

export function creativeKey(p) {
  if (typeof p.groupId === 'string' && p.groupId) return `g:${p.groupId}`;
  const norm = p.captionMissing === true ? '' : normCaption(p.caption);
  return norm ? `c:${norm}` : `p:${p.id}`;
}

// ---------------------------------------------------------------------------
// THE MODEL (memoised per universe + filter set)
// ---------------------------------------------------------------------------
let _memo = { vm: null, sig: null, out: null };

function _sig(fs) {
  return JSON.stringify([fs.persona, fs.plats, fs.accts, fs.types, fs.q, fs.win]);
}

/**
 * postGroupsFor(fs, vm) → { uploads, groups } — the visible uploads grouped
 * into posts, newest first. Memoised: a re-render with the same universe and
 * filters reuses the same group objects.
 */
export function postGroupsFor(fs, vm) {
  if (!vm || !Array.isArray(vm.posts)) return { uploads: [], groups: [] };
  const sig = _sig(fs);
  if (_memo.vm === vm && _memo.sig === sig && _memo.out) return _memo.out;
  const uploads = visiblePosts(fs, vm);
  const out = { uploads, groups: buildPostGroups(uploads) };
  _memo = { vm, sig, out };
  return out;
}

// The window and scope menus count posts in this view (filters.js).
registerCardedCount((uploads) => buildPostGroups(uploads).length);

/** sortedGroups(fs, vm, perf) → the grid order. */
export function sortedGroups(fs, vm, perf) {
  const { groups } = postGroupsFor(fs, vm);
  return sortGroups(groups, fs.order || 'newest', perf);
}

/**
 * shownGroups(fs, vm, ctx) → the cards the grid draws now, in its order
 * (the sorted groups up to the grid's page limit). CONTENT-LL item 2: the
 * selection, its bar and G work on these only.
 */
export function shownGroups(fs, vm, ctx) {
  const limit = Math.max(GRID_PAGE, Number(ctx && ctx.contentGridLimit) || GRID_PAGE);
  return sortedGroups(fs, vm, _perfMap(ctx)).slice(0, limit);
}

/** selectedGroup(groups, sel) → the group holding upload `sel` (a posts.id), else the first. */
export function selectedGroup(groups, sel) {
  if (!Array.isArray(groups) || !groups.length) return null;
  if (sel != null) {
    const id = Number(sel);
    const hit = groups.find((g) => g.uploads.some((p) => Number(p.postId) === id));
    if (hit) return hit;
  }
  return groups[0];
}

function _perfMap(ctx) {
  const p = ctx && ctx.contentPerf;
  return p && p.map instanceof Map && p.accountId === (ctx.activeArtistId || null) ? p.map : new Map();
}

// ---------------------------------------------------------------------------
// THE CARD
// ---------------------------------------------------------------------------
const TEXT_CARD_CAP = 140;
function _firstWords(s, max) {
  const t = String(s || '').replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  const sp = cut.lastIndexOf(' ');
  return `${(sp > max * 0.6 ? cut.slice(0, sp) : cut).trim()}…`;
}

function _picture(g, mediaCache) {
  const cached = pickGroupCover(g, mediaCache).src;
  const ok = !!cached;
  if (ok) return `<img class="ctnt-card__img" src="${escapeHtml(cached)}" alt="" loading="lazy" decoding="async">`;
  // The designed platform tile (owner rule 2026-09-27): never error text and
  // never the caption — the caption is printed once, under the card.
  const lead = g.lead || g.first;
  return platformTile(lead && (lead.bp || lead.pk), lead && lead.typeLabel, { size: 28 });
}

// The card's one figure (1.9 Plan D Content Task 7): a kit stat (K13) for the
// Show token's figure of the LEAD upload. A missing figure is the gap mark
// with no number menu (numAttrs refuses a gap). A figure from an upload that
// carries sourceFacts opens its source card (K6) under post:<id>; inside a
// list row the trigger leaves the Tab order (I on the row opens it). With
// Show = vs usual the value is the badge text exactly as the read model wrote
// it ("≈ " when ages differ), muted when the badge is, and the stat is named
// by the badge's words, never the bare number (design review M5).

export const FIGURE_LABELS = Object.freeze({ views: 'Views', likes: 'Likes', comments: 'Comments', usual: 'Vs usual' });

/** postSourceId(postId) -> the source card id of one upload's latest reading. */
export function postSourceId(postId) {
  return sourceCardId('post', postId);
}

/**
 * postFacts(upload) -> the facts behind its figures: the read model's
 * `sourceFacts` for the row (Task 6), carried by the shared adapter's _toPost.
 * null when the post has no reading: no card, never one built from the row's
 * own capture time. A row whose sourceFacts.capturedAt is null (a point stored
 * as a bare day) keeps that gap: the card says "Not recorded".
 */
export function postFacts(p) {
  return (p && p.sourceFacts && typeof p.sourceFacts === 'object') ? p.sourceFacts : null;
}

/** hasPostFacts(upload) -> true when its facts make a card. */
export function hasPostFacts(p) {
  return !!(p && p.postId != null && sourceCardFrom(postFacts(p), { id: 'probe' }));
}

/** postSourceEntries(uploads) -> collectSourceCards entries, one per upload with facts. */
export function postSourceEntries(uploads) {
  const out = [];
  const seen = new Set();
  for (const p of Array.isArray(uploads) ? uploads : []) {
    if (!hasPostFacts(p)) continue;
    const id = postSourceId(p.postId);
    if (seen.has(id)) continue;
    seen.add(id);
    out.push({ id, facts: postFacts(p), platform: platformName(p.pk) || p.bp || null });
  }
  return out;
}

// The kit stat draws its trigger in the Tab order; in a list row it is the
// kit's own inRow form (shared Task 15a): tabindex -1 and data-row-trigger.
function _inRow(html) {
  return html.replace('class="kit-source-trigger" role="button" tabindex="0"', 'class="kit-source-trigger" role="button" tabindex="-1" data-row-trigger');
}

function _named(html, words, cls) {
  const attrs = `${cls ? ` ${cls}` : ''}"${words ? ` role="group" aria-label="${escapeHtml(words)}"` : ''}`;
  return html.replace(/^<div class="kit-stat([^"]*)"/, (_m, rest) => `<div class="kit-stat${rest}${attrs}`);
}

/**
 * figureStat(upload, key, { accountId, inRow, format }) -> the stat for one
 * upload's figure ('views' | 'likes' | 'comments'), wrapped in its number
 * host when there is a number.
 */
export function figureStat(p, key, { accountId = null, inRow = false, format = fmtCompact } = {}) {
  const label = FIGURE_LABELS[key] || key;
  const value = p && p[key] != null && Number.isFinite(Number(p[key])) ? Number(p[key]) : null;
  const plat = p ? (platformName(p.pk) || p.bp || '') : '';
  const src = value != null && hasPostFacts(p) ? postSourceId(p.postId) : null;
  let html = stat({ label, value, format, source: src ? { id: src } : undefined });
  if (inRow) html = _inRow(html);
  if (value == null || !p || p.postId == null) return `<div class="ctnt-fig">${html}</div>`;
  const host = numAttrs({
    ref: `content:post:${p.postId}:${key}`, value, label: plat ? `${label}, ${plat}` : label,
    asOf: p.capturedAt || null, src, accountId,
  });
  return `<div class="ctnt-fig"${host}>${html}</div>`;
}

function _usualStat(g, summary, ctx) {
  const badge = summary && summary.badge;
  if (!badge || !badge.text) return `<div class="ctnt-fig">${stat({ label: FIGURE_LABELS.usual, value: null })}</div>`;
  const words = `${badge.words || badge.text}${badge.label ? ` (${badge.label})` : ''}`;
  const html = _named(stat({ label: FIGURE_LABELS.usual, value: badge.text, format: (t) => String(t) }), words, badge.muted ? 'ctnt-stat--muted' : '');
  const r = summary && summary.lead;
  const lead = g.lead || g.first;
  if (!r || !Number.isFinite(Number(r.ratio)) || !lead || lead.postId == null) return `<div class="ctnt-fig">${html}</div>`;
  const plat = platformName(lead.pk) || lead.bp || '';
  const host = numAttrs({
    ref: `content:post:${lead.postId}:usual`, value: Number(r.ratio), label: `${FIGURE_LABELS.usual}, ${plat}`,
    asOf: lead.capturedAt || null, accountId: (ctx && ctx.activeArtistId) || null,
  });
  return `<div class="ctnt-fig"${host}>${html}</div>`;
}

// Show = vs usual with no comparison for this post (no baseline yet, or the
// comparison not read yet) draws the lead's own figure, as the old card did
// beside its hidden chip: the card never goes blank for want of a ratio.
function _cardFigure(g, summary, show, ctx) {
  const lead = g.lead || g.first;
  const acc = { accountId: (ctx && ctx.activeArtistId) || null, inRow: true };
  if (show === 'views' || show === 'likes') return figureStat(lead, show, acc);
  if (summary && summary.badge && summary.badge.text) return _usualStat(g, summary, ctx);
  const key = lead && lead.views != null ? 'views' : (lead && lead.likes != null ? 'likes' : 'views');
  return figureStat(lead, key, acc);
}

// Task 9: the select toggle (a writer only). Out of the Tab order (X on the
// focused card toggles it); a click toggles it; aria-pressed says its state.
// C11: its spoken name carries the post's caption (cut; escaped here), or its
// platforms and day when it has none (review M-6). While the bar's or G's
// write waits it is drawn off: aria-disabled, no action (review I-2).
const SEL_CAP_MAX = 60;
function _selToggle(id, on, name) {
  const off = selectBusy() != null;
  return `<button type="button" class="ctnt-card__sel"${off ? ' aria-disabled="true"' : ' data-action="content-select"'} data-i="${id}" tabindex="-1"`
    + ` aria-pressed="${on ? 'true' : 'false'}" aria-label="${escapeHtml(name)}">${icon('check', { size: 12 })}</button>`;
}

function _selName(cap, platWords, date) {
  const words = String(cap || '').trim();
  if (words) return `Select “${words.length > SEL_CAP_MAX ? `${words.slice(0, SEL_CAP_MAX - 1).trimEnd()}…` : words}”`;
  return `Select the ${platWords || 'untitled'} post${date ? ` from ${date}` : ''}`;
}

function _card(g, isSel, perf, fs, ctx, mediaCache, stop, pick = null) {
  const summary = perf.get(g.key) || null;
  const glyphs = g.bps.slice(0, 5).map((bp) => sourceGlyph(bp, { size: 'micro', label: false })).join('');
  const nUp = g.uploads.length;
  const platWords = g.bps.map((bp) => platformName(bp) || bp).join(', ');
  const cap = _firstWords(g.caption, 120);
  const date = publishShort(g.first) || '';
  const picture = coverSlot(g.covers || g.cover, () => _picture(g, mediaCache), mediaCache);
  const picked = !!(pick && pick.has(Number(g.first.postId)));
  const label = `${cap || 'No caption'}. ${nUp} upload${nUp === 1 ? '' : 's'} on ${platWords}${date ? `, first ${date}` : ''}.`
    + (summary && summary.badge ? ` ${summary.badge.words}.` : '')
    + (picked ? ' Selected.' : '');
  const id = escapeHtml(String(g.first.postId));
  // One keyboard list (core/list-keys.js): the card is the row; Enter opens
  // the post page (data-action), Space opens Peek, I its figure's source.
  return `<li class="ctnt-card${isSel ? ' is-sel' : ''}" data-row data-action="pick" data-i="${id}"${picked ? ' data-picked' : ''}`
    + ` data-peek-action="peek-open" data-peek-kind="post" data-peek-id="${id}" tabindex="${stop ? '0' : '-1'}"`
    + ` aria-label="${escapeHtml(label)}">`
    + `<span class="ctnt-card__art"${vtName('creative', g.first.postId, 'art', 'card')}>${picture}`
    + `<span class="ctnt-card__glyphs" aria-hidden="true">${glyphs}</span>`
    + (pick ? _selToggle(id, picked, _selName(cap, platWords, date)) : '')
    + '</span>'
    + `<span class="ctnt-card__cap"${vtName('creative', g.first.postId, 'title', 'card')}>`
    + (cap ? `<q class="ctnt-card__q">${escapeHtml(cap)}</q>` : '<span class="ctnt-card__nocap">No caption</span>') + '</span>'
    + `<div class="ctnt-card__meta">${_cardFigure(g, summary, fs.show, ctx)}<span class="ctnt-card__date n">${escapeHtml(date)}</span></div>`
    + '</li>';
}

// ---------------------------------------------------------------------------
// THE GRID PANE
// ---------------------------------------------------------------------------
export const GRID_PAGE = 60;

function _covRow(r, sharedDay, newestDay) {
  // VISUAL-FIRST-17: the row leads with the brand logo and the @handle; the
  // platform NAME is not printed (it rides in the title and the screen-reader
  // text). A profile count read on a different day than the rest wears the
  // amber "behind" ring, with that day in the logo's title.
  const name = platformName(r.pk) || r.bp;
  const handle = r.handle ? `@${String(r.handle).replace(/^@/, '')}` : '';
  // The ring claims "lagging": only a counted row read before the newest
  // counted reading wears it. With no shared day, the date is a neutral note.
  const differs = !!(r.denominator && r.reportedDay && newestDay && r.reportedDay < newestDay);
  // The day only matters beside a count the row can be compared with.
  const dated = !!(r.reportedDay && (differs || (!sharedDay && r.denominator)));
  const logoTitle = `${name}${handle ? ` ${handle}` : ''}${dated ? ` · profile read ${fmtDay(r.reportedDay)}` : ''}`;
  const logo = serviceLogo(r.pk, { size: 16, label: name, state: differs ? 'behind' : 'current', title: logoTitle });
  const who = `${logo ? `<span aria-hidden="true" class="vfc-logo">${logo}</span>` : sourceGlyph(r.pk, { size: 'row', label: false })}`
    + `<span class="pp-vh">${escapeHtml(name)}${dated ? `, profile read ${escapeHtml(fmtDay(r.reportedDay))}` : ''}</span>`
    + (handle ? `<span class="vfc-handle">${escapeHtml(handle)}</span>` : (logo ? '' : `<span>${escapeHtml(name)}</span>`));
  let of;
  if (r.denominator) {
    const pct = Math.max(1, Math.min(100, Math.round((r.saved / r.denominator) * 100)));
    // A unitless fraction; the CSS scales it (no hand-built percent string).
    of = `<span class="ctnt-cov__bar" role="img" aria-label="${escapeHtml(`${fmtCount(r.saved)} of ${fmtCount(r.denominator)} posts saved`)}"><span style="--w:${escapeHtml(String(Math.round((pct / 100) * 1000) / 1000))}"></span></span>`
      + `<span class="ctnt-cov__of n">${escapeHtml(fmtCount(r.saved))} of ${escapeHtml(fmtCount(r.denominator))} posts</span>`;
  } else {
    // Only "doesn't report a lifetime count" / "no count on file" collapse to a
    // dash. When the profile DID report a number it stays visible as a compact
    // "154 on profile" in the warning colour; the sentence rides in title/aria.
    const shown = r.reported != null && /^(\d[\d,.]* saved · profile shows|profile count read as 0)/.test(r.note || '');
    const note = escapeHtml(r.note || '');
    of = shown
      ? `<span class="ctnt-cov__note vfc-mis" role="img" title="${note}" aria-label="${note}"><span class="n">${escapeHtml(fmtCount(r.reported))}</span> on profile</span>`
      : (r.note
        ? `<span class="ctnt-cov__note pp-abs" role="img" title="${note}" aria-label="${note}">—</span>`
        : '<span class="pp-abs">—</span>');
  }
  return `<tr><th scope="row"><span class="ctnt-cov__who">${who}</span></th>`
    + `<td class="num n">${r.saved == null ? '<span class="pp-abs">—</span>' : escapeHtml(fmtCount(r.saved))}</td>`
    + `<td><div class="ctnt-cov__ofc">${of}</div></td></tr>`;
}

// Post history (and so the review line's "N marked removed") leaves the
// streaming-catalog rows out; the dashboard's removed count keeps them.
const CATALOG_BASES = new Set(['spotify', 'youtubemusic']);

// C8 ride-along: the review line counts removed posts for every account,
// catalog rows left out. This line counts removed rows for the accounts in
// scope, catalog rows included. When its number holds rows the review leaves
// out, or leaves out accounts the review counts, the words say so, so the same
// words never carry two numbers.
function _removedHead(vm, vmAll, cov, rm) {
  const catalog = rm.parts.some((x) => CATALOG_BASES.has(basePlatform(x.pk) || x.pk));
  const all = removedLine(vmAll, cov);
  const narrowed = !!(all && all.parts.some((x) => !CATALOG_BASES.has(basePlatform(x.pk) || x.pk)
    && !rm.parts.some((y) => y.pk === x.pk)));
  return `${catalog ? 'rows ' : ''}marked removed${narrowed ? ' in these accounts' : ''}${catalog ? ', releases included' : ''}`;
}

function _removedHtml(vm, cov, vmAll = vm) {
  const rm = removedLine(vm, cov);
  if (!rm) return '';
  const when = rm.days.length === 1 ? ` on ${fmtDay(rm.days[0])}` : '';
  const parts = rm.parts.map((x) => `${platformName(x.pk) || x.pk}${contentHandleText(vm, x.pk)} ${fmtCount(x.n)}`).join(' · ');
  const sentence = `${fmtCount(rm.total)} saved post${rm.total === 1 ? ' was' : 's were'} marked removed${when} and are not counted above: ${parts}.`;
  // VISUAL-FIRST-17: "73 marked removed" + one logo chip per account; the
  // full sentence (day, handles, "not counted above") rides in the ⓘ.
  const chips = rm.parts.map((x) => {
    const name = platformName(x.pk) || x.pk;
    const words = `${name}${contentHandleText(vm, x.pk)} ${fmtCount(x.n)}`;
    const logo = serviceLogo(x.pk, { size: 14, label: name });
    return `<span class="vfc-rm-chip" role="img" title="${escapeHtml(words)}" aria-label="${escapeHtml(words)}">`
      + `<span aria-hidden="true" class="vfc-rm-in">${logo || `<span class="vfc-rm-k">${escapeHtml(name)}</span>`}<span class="n">${escapeHtml(fmtCount(x.n))}</span></span></span>`;
  }).join('');
  return `<p class="ctnt-cov__rm"><span class="vfc-rm-t"><span class="n">${escapeHtml(fmtCount(rm.total))}</span> ${escapeHtml(_removedHead(vm, vmAll, cov, rm))}</span>`
    + `<span class="vfc-rm-chips">${chips}</span>${infoTip(sentence, { label: 'Removed posts' })}</p>`;
}

function contentHandleText(vm, pk) {
  const h = contentHandle(vm, pk);
  return h ? ` @${String(h).replace(/^@/, '')}` : '';
}

function _coverage(fs, vm0, ctx) {
  const cov = ctx && ctx.contentCoverage;
  const open = !!(ctx && ctx.contentCovOpen);
  // w2a1i (2026-09-25): the disclosure speaks for the accounts in scope, in
  // the same words as the Scope menu (the summary used to add every account).
  const vm = { ...vm0, accounts: (vm0.accounts || []).filter((pk) => passPk(fs, vm0, pk)) };
  const ready = cov && cov.accountId === vm.accountId && cov.ok;
  const counted = ready ? (vm.accounts || []).map((pk) => cov.saved[pk]).filter((n) => Number.isFinite(n)) : [];
  const savedTotal = ready ? counted.reduce((s, n) => s + n, 0) : null;
  const nAcc = ready ? counted.length : (vm.accounts || []).length;
  // A count of the app's own saved records (not a platform figure), so it may
  // be summed; every account's own line follows inside.
  const summary = savedTotal != null
    ? `Saved ${fmtCount(savedTotal)} posts across ${nAcc} account${nAcc === 1 ? '' : 's'}`
    : 'Posts saved in the app';
  let body = '';
  if (open) {
    if (!cov || cov.accountId !== vm.accountId) {
      body = '<p class="ctnt-cov__line">Reading the saved counts…</p>';
    } else if (!cov.ok) {
      body = '<p class="ctnt-cov__line">Couldn’t read the saved counts. <button type="button" class="ctnt-link" data-action="content-cov-retry">Retry</button></p>';
    } else {
      const rows = coverageRows(vm, cov);
      // One reading day for every profile count prints once, in the foot.
      const days = [...new Set(rows.filter((r) => r.denominator).map((r) => r.reportedDay).filter(Boolean))];
      const sharedDay = days.length === 1 ? days[0] : null;
      const newestDay = days.length ? days.slice().sort().pop() : null;
      body = '<table class="ctnt-cov__table"><caption class="sr-only">Posts saved in the app, per account</caption>'
        + '<thead><tr><th scope="col">Account</th><th scope="col" class="num">Saved</th><th scope="col">Of the profile’s count</th></tr></thead><tbody>'
        + rows.map((r) => _covRow(r, sharedDay, newestDay)).join('')
        + '</tbody></table>'
        + _removedHtml(vm, cov, vm0)
        + `<p class="ctnt-cov__foot">Saved: posts this app has read and kept, per account. The profile’s count is the number the platform showed on the day it was read${sharedDay ? ` (${escapeHtml(fmtDay(sharedDay))})` : ''}; the two are compared, never explained.</p>`;
    }
  }
  // 1.9 D Content Task 11 (M6): the summary is its own quiet line at the top
  // of the grid ([data-coverage-line]); the body opens under it.
  const sum = `<button type="button" class="ctnt-cov__sum" data-action="content-cov-toggle" aria-expanded="${open}" aria-controls="content-cov-body">`
    + `<span>${escapeHtml(summary)}</span><span class="ctnt-cov__chev" aria-hidden="true">›</span></button>`;
  const bodyHtml = open
    ? `<section class="ctnt-cov is-open" aria-label="Posts saved in the app"><div class="ctnt-cov__body" id="content-cov-body">${body}</div></section>`
    : '';
  return { sum, body: bodyHtml };
}

function _gridFoot(fs, vm, shownCards, totalCards, ctx) {
  const parts = [];
  if (shownCards < totalCards) {
    const left = totalCards - shownCards;
    parts.push(`<button type="button" class="ctnt-btn ctnt-btn--plain" data-action="content-grid-more">Show ${escapeHtml(fmtCount(Math.min(left, GRID_PAGE)))} more <span class="ctnt-grid__left">of ${escapeHtml(fmtCount(left))} left</span></button>`);
  } else {
    const w = winDef(fs, vm);
    const needs = vm && !vm.complete && (windowNeedsMore(vm, w) || (w && w.id === 'life'));
    if (needs) {
      // Task 5: the kit button; reading morphs the label (no spinner) and
      // disables it. A count of what is left is said only when it is known.
      const busy = !!(ctx && ctx.contentLoadingMore);
      const left = vm.hidden != null ? `<span class="ctnt-grid__left">${escapeHtml(fmtCount(vm.hidden))} not read yet</span>` : '';
      parts.push(busy
        ? button({ label: 'Reading…', kind: 'plain', size: 'sm', disabled: true })
        : `<span class="ctnt-grid__more">${button({ label: 'Read older posts', kind: 'plain', size: 'sm', action: 'content-loadmore' })}${left}</span>`);
    }
    if (vm && vm.pageError) parts.push(`<p class="ctnt-grid__err">Older posts could not be read just now. ${button({ label: 'Retry', kind: 'quiet', size: 'sm', action: 'content-loadmore' })}</p>`);
  }
  return parts.length ? `<div class="ctnt-grid__foot">${parts.join('')}</div>` : '';
}

// Empty (K17, note 43): one line and at most one action, never the long
// honesty sentences. First run (no posts read for this artist): Connections.
// Filters that leave nothing: Clear filters. A short window with nothing in
// it: the scope's own wider window (Task 3).
function _empty(fs, vm) {
  if (!vm || !Array.isArray(vm.posts) || !vm.posts.length) {
    return emptyState({ line: 'No posts read yet for this artist.', action: { label: 'Open Connections', action: 'route', dataAttrs: { route: 'connections' } } });
  }
  if (filtering(fs)) {
    // C6 m-9: on a capped list the empty result speaks for the posts read so
    // far only (the foot offers "Read older posts"); a complete list says it plainly.
    const line = listCapped(vm, winDef(fs, vm)) ? 'No posts match these filters in the posts read so far.' : 'No posts match these filters.';
    return emptyState({ line, action: { label: 'Clear filters', action: 'reset' } });
  }
  const w = winDef(fs, vm);
  if (w && w.id !== '90d' && w.id !== 'life') {
    return emptyState({ line: 'No posts in this window.', action: { label: 'Show 90 days', action: 'scope-set', dataAttrs: { preset: '90d' } } });
  }
  return emptyState({ line: 'No posts in this window.' });
}

// Loading (K17): the kit's static tiles, shown only after its own hold.
function _skeletonGrid() {
  return skeleton({ kind: 'tile', rows: 6 });
}

// ---------------------------------------------------------------------------
// THE DOT STRIP (B6 #34; windows of 28 days and longer)
// ---------------------------------------------------------------------------
function _multLabel(r) {
  if (r >= 10) return `${Math.round(r)}×`;
  return `${Number(r.toPrecision(2))}×`;
}

// A window shorter than 28 days draws no strip; it says so in one quiet line
// with one way to a window that does (S6). Nothing is said when the artist
// has no posts (the grid's empty state speaks then).
function _stripShort() {
  return '<div class="ctnt-strip-short" data-strip-short><p>The strip needs 28 days or more of readings.</p>'
    + button({ label: 'Use 28 days', kind: 'quiet', size: 'sm', action: 'scope-set', dataAttrs: { preset: '28d' } })
    + '</div>';
}

export function renderDotStrip(fs, vm, groups, perf) {
  if (!fs) return '';
  if (!windowShowsStrip(fsWindow(fs))) return Array.isArray(groups) && groups.length ? _stripShort() : '';
  const rows = dotStripRows(groups, perf, vm && vm.accounts).filter((r) => r.dots.length);
  if (!rows.length) return '';
  const pos = (r) => Math.round(stripX(r).x * 10000) / 10000;
  const band = `--a:${pos(STRIP_BAND.lo)};--b:${pos(STRIP_BAND.hi)}`;
  const one = pos(1);
  const tip = 'Each dot is one upload, placed by its multiple of that account’s own usual (same account, same kind of post, the 90 days before it). '
    + 'The line is usual; the band runs from half to double. Solid dots compare at the same age; hollow ones compare when ages differ (≈). '
    + 'Accounts are never pooled and nothing is added across platforms. Uploads without a ratio yet are counted, not drawn.';
  // S2, C4: each account row is one roving group (core/roving-tabindex.js):
  // one Tab stop per row, Left and Right move along it, Enter opens the post
  // page (the dot's click), Space opens Peek for that upload (Content's own
  // keydown; the dots are not list rows).
  const body = rows.map((row) => {
    const dots = row.dots.map((d, i) => {
      const lab = `${d.basis === 'same_age' ? '' : '≈ '}${_multLabel(d.ratio)} usual${d.clamped ? ' (off the scale)' : ''}`;
      const id = escapeHtml(String(d.openId));
      return `<button type="button" class="ctnt-strip__dot${d.basis === 'same_age' ? '' : ' is-differ'}" style="--x:${Math.round(d.x * 10000) / 10000}"`
        + ` tabindex="${i === 0 ? '0' : '-1'}" data-inspect`
        + ` data-action="content-strip-pick" data-post="${id}" data-peek-action="peek-open" data-peek-kind="post" data-peek-id="${id}"`
        + ` title="${escapeHtml(lab)}" aria-label="${escapeHtml(lab)}"></button>`;
    }).join('');
    const rest = row.noBaseline ? `<span class="ctnt-strip__rest n" title="Uploads with no ratio yet">+${escapeHtml(fmtCount(row.noBaseline))}</span>` : '<span class="ctnt-strip__rest"></span>';
    return `<li class="ctnt-strip__row"><span class="ctnt-strip__who">${accountLabel(row.pk, row.handle)}</span>`
      + `<span class="ctnt-strip__track" style="${band};--one:${one}"${rovingGroupAttr()}>${dots}</span>${rest}</li>`;
  }).join('');
  // QA r18: the scale's two ends are named too ("≤⅛×" / "≥16×" — an
  // off-scale upload is drawn AT the end, so the end reads "or beyond"), and
  // the track shows its full extent, so a 9× dot far right of the band reads
  // as on the scale, not loose in the row.
  const axis = [[STRIP_LO, '≤⅛×', ' is-start'], [STRIP_BAND.lo, '½×', ''], [1, 'usual', ''], [STRIP_BAND.hi, '2×', ''], [STRIP_HI, '≥16×', ' is-end']]
    .map(([r, t, cls]) => `<span class="ctnt-strip__tick${cls}" style="--x:${pos(r)}">${escapeHtml(t)}</span>`).join('');
  return '<section class="ctnt-strip" aria-labelledby="content-strip-h">'
    + `<div class="ctnt-strip__hd"><h3 id="content-strip-h" class="ctnt-strip__h">Each upload against its account’s usual</h3>${infoTip(tip, { label: 'How the strip reads' })}</div>`
    + `<ul class="ctnt-strip__rows">${body}</ul>`
    + `<div class="ctnt-strip__axis" aria-hidden="true"><span></span><span class="ctnt-strip__ticks">${axis}</span><span></span></div>`
    + '</section>';
}

function _gridPane(fs, vm, ctx, groups, uploads, sel) {
  const perf = _perfMap(ctx);
  const mediaCache = (ctx && ctx.mediaCache) || {};
  const limit = Math.max(GRID_PAGE, Number(ctx && ctx.contentGridLimit) || GRID_PAGE);
  const shown = groups.slice(0, limit);
  // Task 9: a writer can select posts; a reader Mac draws no toggle and no bar.
  const pick = canRegroup(ctx) ? selectedSet(ctx) : null;
  const cards = shown.length
    ? `<ul class="ctnt-grid__cards${pick && pick.size ? ' has-picked' : ''}" id="content-cards" data-list-keys aria-label="Posts">${shown.map((g, i) => _card(g, sel && sel.key === g.key, perf, fs, ctx, mediaCache, i === 0, pick)).join('')}</ul>`
    : _empty(fs, vm);
  // CONTENT-LL item 2: the bar counts the drawn cards only (what G acts on).
  const bar = pick && shown.length ? selectBar(selectionPlan(shown, pick)) : '';
  const cov = _coverage(fs, vm, ctx);
  // Task 11: the coverage line (M6), the strip, the review region (removed
  // posts and possible duplicates, closed by default), then the cards.
  return '<div class="ctnt-grid" id="content-grid">'
    + bar
    + '<div class="ctnt-grid__scroll" data-scroll-preserve="content-grid">'
    + `<div class="ctnt-covline" data-coverage-line>${cov.sum}${cov.body}</div>`
    + renderDotStrip(fs, vm, groups, perf)
    + renderReview(ctx)
    + cards
    + _gridFoot(fs, vm, shown.length, groups.length, ctx)
    // release-18 insights: the newest capture behind the figures in view.
    + (shown.length ? updatedLineHTML(newestCaptureOf(uploads), { cls: 'ctnt-updated' }) : '')
    + '</div></div>';
}

/** newestCaptureOf(posts) → the newest `capturedAt` among these uploads, or null. */
export function newestCaptureOf(posts) {
  return newestOf((Array.isArray(posts) ? posts : []).map((p) => (p && p.capturedAt ? String(p.capturedAt) : null)));
}

// ---------------------------------------------------------------------------
// THE WORKSPACE (registered as the 'posts' pane of view.js)
// ---------------------------------------------------------------------------

export function renderPostsWorkspace(arg) {
  const { fs, vm, ctx } = arg;
  if (!vm) {
    return `<div class="ctnt-ws ctnt-ws--grid"><div class="ctnt-grid" role="status" aria-busy="true"><span class="pp-vh">Loading posts</span>${_skeletonGrid()}</div></div>`;
  }
  const { uploads } = postGroupsFor(fs, vm);
  const groups = sortedGroups(fs, vm, _perfMap(ctx));
  // THE POST PAGE (1.6, owner-approved; 2026-09-27 one grid→post model): a
  // picked post opens as its own page — the list rail (in the grid's order,
  // always shown, never hidden by width) then the ‹ Content / "3 of 24" head,
  // then the page. ‹ Content and Esc return to the grid.
  if (ctx && ctx.contentPostOpen === true) {
    const sel = selectedGroup(groups, ctx ? ctx.contentSel : null);
    if (sel) {
      const page = renderPostPage(sel, { vm, fs, groups, perf: _perfMap(ctx).get(sel.key) || null }, ctx);
      const railHidden = !!(ctx && ctx.contentPostRailHidden);
      return `<div class="ctnt-pm${railHidden ? ' is-rail-hidden' : ''}">${renderPostRail(groups, sel, ctx)}`
        + `<div class="ctnt-pm__main">${renderPostNavHead(groups, sel, railHidden)}${page}</div></div>`;
    }
  }
  // THE GRID (2026-09-27 owner: one grid→post model): the whole page, full
  // width, no detail pane and no auto-selected post — a card must be picked
  // to open the post page.
  return `<div class="ctnt-ws ctnt-ws--grid">${_gridPane(fs, vm, ctx, groups, uploads, null)}</div>`;
}

registerContentPane('posts', renderPostsWorkspace);
