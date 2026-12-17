// screens/explore/compare/view.js — S9 · U5, THE COMPARE SEGMENT.
//
// docs/v5-redesign/S9-EXPLORE-REDESIGN.md §2.6 (owner-directed, round 2): a
// FRESH design under the E-principles. The deleted blended canvas
// (compare-view.js + compare-handlers.js) stays deleted; §2.3's ruling is
// "DELETE the code; capability returns as §2.6", and none of it comes back.
// What DOES come back, by name, is the accuracy ledger — as the evidence rail's
// Comparability block, read from the same `compare.load` (§2.3, E-9).
//
// THE SPOKEN SETUP (E-1): "Compare {these SUBJECTS} on {metric}, {aligned how}".
// Subjects, metric, alignment and normalization are chips, exactly like a
// family sentence. Three subject kinds ship: posts (×5) · releases · hashtag
// cohorts. Platforms are OUT (crossplat already answers it — a second door
// would be a second derivation, E-9) and personas are OUT (a persona is a
// SCOPE, not a subject, E-5).
//
// PARALLEL SMALL MULTIPLES, ALWAYS (I-4). One panel per subject, ONE AXIS EACH.
// derive.js's `postPanels`/`releasePanels` are the only producers of a panel and
// each returns its own `yMin`/`yMax`; this file calls `lineChart` once per panel.
// There is no code path in either file that puts two subjects into one series
// array, which is what makes "never a blended axis" structural rather than a
// convention someone could later forget.
//
// SAVED COMPARISONS — RULED OUT FOR v1, AND THEREFORE ABSENT, NOT DISABLED.
// §2.6 lists no save affordance; §2.3 DELETES the old saved-views/pins system
// outright; the only persistence this redesign adds is migration 048's
// `report_compositions` (unit U9, the Report composer) and 047's saved
// INVESTIGATIONS — neither of which stores a Compare setup, and no channel
// exists that could. A disabled "Save comparison" button would claim a
// capability this build does not have, so the rail renders none. When U9's
// composer picks a comparison up it does so from the LIVE setup (§2.5's
// catalog row says exactly that), which needs no store here.
//
// GLASS (design-conformance): the ONE glass surface this segment carries is the
// picker slide-over (`lg--overlay`, matching components/compare-tray.js's
// expanded panel). The subject-mode control that used to be the second one is
// GONE — owner ruling 10.6a item 1 dissolved that pill-stack into the compare
// SENTENCE (E-1), and a sentence is prose, not navigation, so no material
// follows it there. Panels, bars, chips, rows and the evidence rail are
// ordinary surfaces and take no glass.

import {
  escapeHtml, formatFullNumber, formatCompactNumber, platformGlyph, resolveArtworkUrl,
} from '../../../lib.js';
import { fmtPct } from '../../../lib/passport-format.js';
import { coverSlot } from '../../../cover-slots.js';
import { icon } from '../../../icons.js';
import { noData } from '../../../components/absence.js';
import { lineChart } from '../../../components/chart-lines.js';
import { wordChip, selectChip, chipRow as chipsRow } from '../../../components/chips.js';
import { registerSegmentBody, registerSegmentOverlay } from '../view.js';
import { renderAnswerRegister } from '../answer-register.js';
import { fact, excl } from '../evidence.js';
import { panel } from '../../../components/page-anatomy.js';
import { initContentFilters, visiblePosts, activeCount } from '../../content/filters.js';
import {
  MAX_HASHTAGS, DAY0_BAND, DENSITY_MIN_POINTS,
  POST_ALIGNMENTS, POST_ALIGN_LABEL, RELEASE_ALIGNMENTS, RELEASE_ALIGN_LABEL,
  RELEASE_METRIC_LABEL, HASHTAG_MIN_POSTS, HASHTAG_THIN_POSTS,
  ensureCompareState, subjectCap, comparePickerRows, compareReleaseRows, releaseRowIndex,
  attachFollowers, compareSentence,
  postMetricChips, normalizationChips, postPanels, releasePanels, hashtagPanels,
  rankedFormApplies, rankedGroups,
  compareAnswer, comparabilityFacts, tagLabel,
} from './derive.js';
// U17 — the "Start from a suggestion" state (compare/starters.js).
import { compareStarters } from './starters.js';

// ── 0 · SHARED READS OFF ctx ────────────────────────────────────────────────

// The selected artist's display name, for copy that names whose data this is.
function _artistNameOf(ctx) {
  if (!ctx) return null;
  if (ctx.artistName) return ctx.artistName;
  const list = ctx.workspace && Array.isArray(ctx.workspace.artists) ? ctx.workspace.artists : [];
  const hit = list.find((a) => a && a.id === ctx.activeArtistId);
  return hit && hit.name ? hit.name : null;
}
function _cmp(ctx) { return ensureCompareState(ctx && ctx.exploreCmp); }
function _payload(ctx) {
  const p = (ctx && ctx.exploreCompare) || null;
  // 2026-09-24 optimize-16 fix D — never paint another artist's payload.
  if (p && p.accountId && p.accountId !== (ctx.activeArtistId || null)) return null;
  return p;
}
function _filters(ctx) { return (ctx && ctx.contentFilters) || initContentFilters(); }

/**
 * The selected subject rows for the mode in view, IN SELECTION ORDER — the
 * order the reader built, not the order the universe happens to be sorted in
 * (a comparison whose panels reshuffle when a filter changes is a comparison
 * the reader has to re-find every time).
 */
export function selectedRows(ctx) {
  const c = _cmp(ctx);
  const payload = _payload(ctx);
  if (c.mode === 'posts') {
    const rows = comparePickerRows(payload && payload.postUniverse, c, _visible(ctx));
    const by = new Map(rows.map((r) => [r.id, r]));
    // AB2-7: the follower join is derive.js's `attachFollowers` — the view
    // selects and orders; it does not reconcile payload keys.
    return attachFollowers(
      c.subjects.posts.map((id) => by.get(String(id))).filter(Boolean),
      payload,
    );
  }
  if (c.mode === 'releases') {
    // 10.6c.6(b): the index walks INTO groups, so a member song picked out of
    // an expanded album resolves to its own row and becomes its own subject.
    const by = releaseRowIndex(compareReleaseRows(payload && payload.releaseUniverse, c));
    return c.subjects.releases.map((id) => by.get(String(id))).filter(Boolean);
  }
  return [];
}

function _visible(ctx) {
  const payload = _payload(ctx);
  const universe = payload && payload.postUniverse;
  if (!universe) return [];
  // THE SHARED STORE, RE-PROJECTED — never a private filter set (§1.5/§2.6a).
  // `visiblePosts` is screens/content/filters.js's own predicate over its own
  // store; persona · platform · account · window are decided there and read
  // here. Compare adds only a caption search and a recency sort on top, which
  // is why neither of those lives in the store.
  return visiblePosts(_filters(ctx), universe);
}

// ── 1 · THE COMPARE SENTENCE (E-1 — owner ruling 10.6a item 1) ─────────────
//
// ROW 3 IS DEAD. What used to be a glass segmented pill-stack (Posts ·
// Releases · Hashtags) sitting between the segment rail and the setup band was
// a third navigation row on a screen that already had two, and it asked a
// question — WHAT are we comparing — as if it were chrome. Design law E-1 puts
// that question in the sentence: "Comparing **posts** · pick up to 5", where
// the bold word is the one editable chip and the clause after it states the
// real budget for the mode in view.
//
// It is the SAME GRAMMAR the Investigations question bar speaks, reached
// through the same two components — `wordChip()` for the editable word and
// `selectChip({form:'row'})` for its options — and it reuses `.xq-chippop` /
// `.xq-chippop-list` for the popover so the two surfaces cannot drift into two
// dialects of one idea. Compare's sentence is SHORTER than a family's because
// its other dimensions (metric, alignment, normalization) are already chips in
// the setup band directly beneath it; only the subject kind was homeless.
//
// The glass that lived on the pill-stack does NOT move here: a sentence is
// prose, not navigation, and Liquid Glass belongs on navigation and accents
// only. The one glass surface left on this segment is the picker slide-over.

function renderSentence(c) {
  const s = compareSentence(c);
  const pop = c.modePop
    ? '<div class="xq-chippop" role="presentation">'
      + chipsRow(
        s.options.map((o) => selectChip({
          label: o.label,
          form: 'row',
          on: o.active,
          action: 'x-cmp-mode',
          data: { v: o.v },
        })),
        { className: 'xq-chippop-list', role: 'listbox', ariaLabel: 'What to compare' },
      )
      + '</div>'
    : '';
  return (
    '<div class="xc-sentence">'
    + '<p class="xc-say">'
    + '<span class="xc-say-lead">' + escapeHtml(s.lead) + '</span> '
    + '<span class="xq-slot">'
    + wordChip({ label: s.word, action: 'x-cmp-modepop', expanded: c.modePop === true })
    + '</span>'
    + ' <span class="xc-say-budget">· ' + escapeHtml(s.budget) + '</span>'
    + '</p>'
    + pop
    + '</div>'
  );
}

// ── 2 · CHIPS ───────────────────────────────────────────────────────────────
//
// One emitter for every chip on this segment. A DISABLED chip carries no
// `data-action` at all (the same structural dead-click-proofing the segment row
// uses) and always carries its reason — a greyed, silent control is impossible
// here by construction, not by review.

function chipBtn({ action, v, label, active, disabled, reason }) {
  if (disabled) {
    const id = 'xc-why-' + escapeHtml(String(action)) + '-' + escapeHtml(String(v));
    return '<span class="cmp-chip is-disabled" aria-disabled="true"'
      + ' aria-describedby="' + id + '"'
      + ' title="' + escapeHtml(reason || 'Not available here.') + '">'
      + escapeHtml(label)
      + '<span id="' + id + '" class="sr-only">' + escapeHtml(reason || 'Not available here.') + '</span>'
      + '</span>';
  }
  return '<button type="button" class="cmp-chip' + (active ? ' is-active' : '') + '"'
    + ' data-action="' + escapeHtml(action) + '" data-v="' + escapeHtml(String(v)) + '"'
    + ' aria-pressed="' + (active ? 'true' : 'false') + '">'
    + escapeHtml(label) + '</button>';
}

function chipRow(label, chips) {
  if (!chips) return '';
  return '<div class="xc-chiprow"><span class="xc-chiplab">' + escapeHtml(label) + '</span>'
    + '<div class="xc-chips">' + chips + '</div></div>';
}

function renderSetup(c, rows, payload) {
  if (c.mode === 'hashtags') {
    const page = payload && payload.hashtags && payload.hashtags.page;
    const tags = (page && Array.isArray(page.availableTags)) ? page.availableTags : [];
    const chosen = c.subjects.hashtags.map(String);
    const tagChips = tags.length
      ? tags.slice(0, 24).map((t) => chipBtn({
        action: 'x-cmp-tag',
        v: t.tag,
        label: tagLabel(t.tag) + ' · ' + t.count,
        active: chosen.indexOf(String(t.tag)) >= 0,
        disabled: chosen.length >= MAX_HASHTAGS && chosen.indexOf(String(t.tag)) < 0,
        reason: 'Two cohorts is the comparison. Remove one to pick another — the read builds '
          + 'exactly two cohorts and the overlap between them, not a ranked list.',
      })).join('')
      : '';
    return chipRow('Cohorts', tagChips || '<span class="xc-chipnote">'
      + escapeHtml('No hashtag is carried by at least ' + HASHTAG_MIN_POSTS
        + ' posts in the current scope, so no cohort can be offered.') + '</span>');
  }
  if (c.mode === 'releases') {
    const align = RELEASE_ALIGNMENTS.map((a) => chipBtn({
      action: 'x-cmp-align', v: a, label: RELEASE_ALIGN_LABEL[a], active: c.align.releases === a,
    })).join('');
    const norm = normalizationChips('releases', c, rows).map((n) => chipBtn({
      action: 'x-cmp-norm', v: n.key, label: n.label, active: n.active, disabled: n.disabled, reason: n.reason,
    })).join('');
    return chipRow('Metric', '<span class="xc-chipnote">' + escapeHtml(RELEASE_METRIC_LABEL)
        + escapeHtml(' — the one figure a release comparison speaks') + '</span>')
      + chipRow('Aligned', align)
      + chipRow('Shown as', norm);
  }
  const metric = postMetricChips(c, rows).map((m) => chipBtn({
    action: 'x-cmp-metric', v: m.key, label: m.label, active: m.active, disabled: m.disabled, reason: m.reason,
  })).join('');
  const align = POST_ALIGNMENTS.map((a) => chipBtn({
    action: 'x-cmp-align', v: a, label: POST_ALIGN_LABEL[a], active: c.align.posts === a,
  })).join('');
  const norm = normalizationChips('posts', c, rows).map((n) => chipBtn({
    action: 'x-cmp-norm', v: n.key, label: n.label, active: n.active, disabled: n.disabled, reason: n.reason,
  })).join('');
  return chipRow('Metric', metric) + chipRow('Aligned', align) + chipRow('Shown as', norm);
}

// ── 3 · THE TRAY ("3 of 5") ─────────────────────────────────────────────────

function renderTray(c, rows) {
  if (c.mode === 'hashtags') return '';
  const cap = subjectCap(c.mode);
  const n = rows.length;
  const chips = rows.map((r) => (
    '<span class="xc-tray-chip">'
    + (c.mode === 'posts' ? platformGlyph(r.platformKey, 12) : '')
    + '<span class="xc-tray-name" title="' + escapeHtml(r.caption || r.title || '') + '">'
    + escapeHtml(_short(r.caption || r.title || 'Untitled')) + '</span>'
    + '<button type="button" class="xc-tray-x" data-action="x-cmp-drop" data-id="' + escapeHtml(r.id) + '"'
    + ' aria-label="' + escapeHtml('Remove ' + _short(r.caption || r.title || 'Untitled') + ' from the comparison')
    + '">' + icon('close', { size: 11 }) + '</button>'
    + '</span>'
  )).join('');
  return '<div class="xc-tray">'
    + '<button type="button" class="cmp-toggle" data-action="x-cmp-picker-open">'
    + icon('plus', { size: 13 }) + ' '
    + escapeHtml(c.mode === 'posts' ? 'Choose posts' : 'Choose releases')
    + '</button>'
    + '<span class="xc-tray-count num">' + escapeHtml(n + ' of ' + cap) + '</span>'
    + '<div class="xc-tray-chips">' + chips + '</div>'
    + (n ? '<button type="button" class="btn-accent-text" data-action="x-cmp-clear">Clear</button>' : '')
    + '</div>';
}

// ── 4 · THE PICKER SLIDE-OVER (in-chassis, no route change — I-7) ───────────

// AB2-SEC: A RAW PLATFORM URL IS NOT A RENDERABLE SRC.
//
// This used to emit `<img src="{escaped scraper URL}">`. It was escaped
// correctly — never an XSS — but the renderer's CSP blocks a raw hotlink to a
// platform CDN, so EVERY picker thumbnail rendered as a broken tile. It was the
// last raw-src `<img>` in the renderer; every other cover on every other screen
// resolves through the media:cover proxy (content/posts.js, content/table.js,
// content/post-detail.js all state the rule at their own call sites).
//
// The in-wave exemplar is families/growth.js's `art()`: resolve through the
// mediaCache, scheme-gate what comes back, and fall through to the existing
// typed placeholder when nothing resolves. Two subject kinds meet here and both
// take the SAME path — `resolveArtworkUrl` reads `mediaCache[url]`, which is
// where post covers (warmed by app.js's route cover pass) and release artwork
// both land; a `data:` upload short-circuits inside it.
//
// Pending and failed are NOT distinguished here the way growth.js's three-state
// plate distinguishes them: this is a 200-row picker list of 28px tiles with no
// room for a reason, and the row's real identity (caption, handle, date, figure)
// sits beside it either way. What matters is that no tile claims a cover it
// cannot draw.
// 10.6c.4 — AND THE FALLBACK IS NOW TYPED, IN THREE STATES.
//
// The owner's screenshot showed BLACK TILES down the picker. The proxy half of
// that was fixed (abeab700) and the warming half too (c956a4dc, plus app.js's
// compare branch which now warms both universes' covers) — but the fallback
// ITSELF was the rest of the defect: it was `<span class="xc-thumb
// xc-thumb--none">` with no glyph and no word, i.e. a plain `--bg-3` plate,
// which on a dark theme is exactly the black box the owner reported. An empty
// element is not an absence state (B266).
//
// The three states are growth.js's `art()` and the Music rail's `_art`,
// verbatim in kind so one subject cannot be typed two ways on two screens:
//   · real artwork               → the <img>
//   · nothing was ever stored    → a marked plate + its reason (♪ / ▤)
//   · on record but unresolved   → 'error' is TERMINAL and says so; anything
//     else is still in flight and claims nothing at all.
// 154-6 A1: `sa-cover:` joins the gate — the app's OWN read-only cover
// resource scheme (electron/cover-protocol.js), served from the local cache.
const SAFE_IMG_SCHEME = /^(data:image\/|file:|https?:|sa-cover:)/i;
const THUMB_NEVER_POST = 'No cover image is stored for this post.';
const THUMB_NEVER_RELEASE = 'No cover image is stored for this release.';
const THUMB_FAILED = 'A cover image is on record, but the local image proxy could not fetch it. '
  + 'That is not the same as no cover having been stored.';
// 154-6 A1: a cover SLOT — one root element per branch, so a resolving cover
// repaints this thumb instead of the whole app.
function _thumb(row, ctx, kind) {
  const cache = (ctx && ctx.mediaCache) || {};
  const rawRef = (row && (row.cover || row.artworkUrl)) || '';
  return coverSlot(typeof rawRef === 'string' ? rawRef : '', () => _thumbTile(row, cache, kind), cache);
}
function _thumbTile(row, cacheArg, kind) {
  const isRelease = kind === 'releases';
  const raw = (row && (row.cover || row.artworkUrl)) || '';
  const cache = cacheArg || {};
  const src = typeof raw === 'string' ? raw : String(raw || '');
  const resolved = resolveArtworkUrl(src, cache);
  if (resolved && SAFE_IMG_SCHEME.test(resolved)) {
    return '<img class="xc-thumb" src="' + escapeHtml(resolved) + '" alt="" loading="lazy">';
  }
  if (!src) {
    const why = isRelease ? THUMB_NEVER_RELEASE : THUMB_NEVER_POST;
    return '<span class="xc-thumb xc-thumb--none" role="img" aria-label="' + escapeHtml(why) + '"'
      + ' title="' + escapeHtml(why) + '"><span aria-hidden="true">'
      + (isRelease ? '♪' : '▤') + '</span></span>';
  }
  const state = src.startsWith('data:') ? 'error' : cache[src];
  if (state === 'error') {
    return '<span class="xc-thumb xc-thumb--failed" role="img" aria-label="' + escapeHtml(THUMB_FAILED) + '"'
      + ' title="' + escapeHtml(THUMB_FAILED) + '"><span aria-hidden="true">◌</span></span>';
  }
  return '<span class="xc-thumb xc-thumb--loading" aria-hidden="true" aria-busy="true"'
    + ' title="Cover image is loading."></span>';
}

function _figure(row) {
  const v = row.views != null ? row.views : row.likes;
  if (v == null) return '<span class="xc-row-fig muted">no capture</span>';
  const word = row.views != null ? 'views' : 'likes';
  return '<span class="xc-row-fig num">' + escapeHtml(formatCompactNumber(v) ?? '—')
    + ' <span class="xc-row-figu">' + escapeHtml(word) + '</span></span>';
}

export function renderPickerRows(c, rows, cap, chosenCount, ctx) {
  if (!rows.length) {
    return noData(
      c.query
        ? 'No ' + (c.mode === 'posts' ? 'post' : 'release') + ' matches this search.'
        : 'No ' + (c.mode === 'posts' ? 'post' : 'release') + ' is in scope.',
      c.mode === 'posts'
        ? 'The persona, platform, account and window above are the filter bar you set on Content — '
          + 'this picker re-projects them rather than asking again. Widen them there, or clear the '
          + 'search, and the rows come back.'
        : 'The catalog read returned no release for this workspace.',
    );
  }
  // 2026-09-24 optimize-16 (item 51): the list draws at most PICKER_ROW_CAP
  // rows. It used to cut silently while the note above said nothing was
  // narrowing it — so the cap is now stated, with the way to reach the rest.
  const shown = rows.slice(0, PICKER_ROW_CAP);
  const capNote = rows.length > PICKER_ROW_CAP
    ? '<p class="xc-picker-note xc-picker-cap muted sm">'
      + escapeHtml('Showing ' + formatFullNumber(PICKER_ROW_CAP) + ' of ' + formatFullNumber(rows.length)
        + ' ' + (c.mode === 'posts' ? 'posts' : 'releases') + '. Search '
        + (c.mode === 'posts' ? 'captions' : 'titles') + ' to reach the rest.')
      + '</p>'
    : '';
  return shown.map((r) => _pickerRow(r, c, cap, chosenCount, ctx)).join('') + capNote;
}

/** Most rows the picker draws at once; the rest are reached by search. */
export const PICKER_ROW_CAP = 200;

function _pickerRow(r, c, cap, chosenCount, ctx, opts = {}) {
  const member = opts.member === true;
  const atCap = !r.selected && chosenCount >= cap;
  const label = c.mode === 'posts' ? (r.caption || 'Untitled post') : r.title;
  const meta = c.mode === 'posts'
    ? [r.handle, r.date].filter(Boolean).join(' · ')
    : [r.meta, r.releaseDate].filter(Boolean).join(' · ');
  const inner = _thumb(r, ctx, c.mode)
    + '<span class="xc-row-main">'
    + '<span class="xc-row-ttl">'
    + (c.mode === 'posts' ? platformGlyph(r.platformKey, 13) : '')
    // VISUAL SMELL (live-qa send-back, owner audit 2026-08-27): the caption
    // used to sit as a bare text node beside the platform glyph, with
    // overflow/ellipsis declared on the FLEX CONTAINER (`.xc-row-ttl`)
    // rather than on the text itself — a flex row doesn't ellipsis a bare
    // text child that way, so a long caption just clipped mid-word with no
    // "…". `.xc-row-ttl-text` gives the caption its own shrinkable box
    // (min-width: 0 + its own overflow/ellipsis), the same "icon flex item +
    // its own truncating text span" shape `.xf-drv-title-line`'s
    // `.xf-surge-title` already uses (families/timing.js).
    + '<span class="xc-row-ttl-text">' + escapeHtml(_short(label, 72)) + '</span>'
    + '</span>'
    + '<span class="xc-row-meta muted sm">' + escapeHtml(meta || '—') + '</span>'
    + '</span>'
    + (c.mode === 'posts' ? _figure(r) : '<span class="xc-row-fig num">' + escapeHtml(r.total) + '</span>');
  const cls = 'xc-row' + (r.selected ? ' is-on' : '') + (member ? ' xc-row--member' : '');
  let row;
  if (atCap) {
    const id = 'xc-cap-' + escapeHtml(r.id);
    row = '<div class="' + cls + ' is-capped" aria-disabled="true" aria-describedby="' + id + '">'
      + inner
      + '<span id="' + id + '" class="sr-only">'
      + escapeHtml(cap + ' is the budget. Remove one from the tray to add another.')
      + '</span></div>';
  } else {
    row = '<button type="button" class="' + cls + '"'
      + ' data-action="x-cmp-pick" data-id="' + escapeHtml(r.id) + '"'
      + ' aria-pressed="' + (r.selected ? 'true' : 'false') + '">'
      + inner + '</button>';
  }
  if (c.mode !== 'releases' || !r.isGroup) return row;

  // 10.6c.6(b) — THE GROUP DISCLOSURE.
  //
  // An album/EP used to be one atomic row: no way to reach a member song, and
  // no way to say which of the two things a tap on the row meant. The row now
  // says both: picking the ROW picks the group (its cumulative, member-summed
  // series, day-0 aligned at the anchor stated on its panel), and the
  // disclosure beside it opens the member songs, each pickable as a subject of
  // its own. (c): a member counts individually against the budget; the group
  // counts as one.
  const open = r.expanded === true;
  const memberRows = open
    ? '<div class="xc-members" role="group" aria-label="' + escapeHtml('Songs on ' + _short(r.title, 40)) + '">'
      + '<p class="xc-members-note muted sm">'
      + escapeHtml('Picking a song compares it on its own release date. Each song counts against the '
        + cap + '-subject budget by itself; the album counts as one.')
      + '</p>'
      + (r.members.length
        ? r.members.map((m) => _pickerRow(m, c, cap, chosenCount, ctx, { member: true })).join('')
        : '<p class="xc-members-note muted sm">'
          + escapeHtml('No member release was returned for this group, so there is no song to pick '
            + 'out of it.') + '</p>')
      + '</div>'
    : '';
  return '<div class="xc-grp">'
    + '<div class="xc-grp-head">'
    + row
    + '<button type="button" class="xc-grp-x" data-action="x-cmp-expand" data-id="' + escapeHtml(r.id) + '"'
    + ' aria-expanded="' + (open ? 'true' : 'false') + '"'
    + ' aria-label="' + escapeHtml((open ? 'Hide' : 'Show') + ' the '
      + r.memberCount + ' song' + (r.memberCount === 1 ? '' : 's') + ' on ' + _short(r.title, 40)) + '">'
    + '<span class="xc-grp-n num" aria-hidden="true">' + escapeHtml(String(r.memberCount)) + '</span>'
    + icon(open ? 'chevron-up' : 'chevron-down', { size: 13 })
    + '</button>'
    + '</div>'
    + memberRows
    + '</div>';
}

function renderPicker(c, ctx) {
  if (!c.pickerOpen || c.mode === 'hashtags') return '';
  const payload = _payload(ctx);
  const rows = c.mode === 'posts'
    ? comparePickerRows(payload && payload.postUniverse, c, _visible(ctx))
    : compareReleaseRows(payload && payload.releaseUniverse, c);
  const cap = subjectCap(c.mode);
  const chosen = c.mode === 'posts' ? c.subjects.posts.length : c.subjects.releases.length;
  const fs = _filters(ctx);
  const narrowed = c.mode === 'posts' ? activeCount(fs) : 0;
  return '<div class="xc-scrim" data-action="x-cmp-picker-close">'
    + '<aside class="xc-picker lg lg--overlay" data-glass data-modal-stop role="dialog"'
    + ' aria-label="' + escapeHtml(c.mode === 'posts' ? 'Choose posts to compare' : 'Choose releases to compare') + '">'
    + '<div class="lg__content">'
    + '<header class="xc-picker-head">'
    + '<span class="xc-picker-ttl">' + escapeHtml(c.mode === 'posts' ? 'Choose posts' : 'Choose releases') + '</span>'
    + '<button type="button" class="xc-picker-x" data-action="x-cmp-picker-close" aria-label="Close the picker">'
    + icon('close', { size: 14 }) + '</button>'
    + '</header>'
    + '<div class="xc-search">' + icon('search', { size: 13 })
    + '<input type="search" class="xc-search-input" data-action="x-cmp-search"'
    + ' value="' + escapeHtml(c.query) + '"'
    + ' placeholder="' + escapeHtml(c.mode === 'posts' ? 'Search captions' : 'Search titles') + '"'
    + ' aria-label="' + escapeHtml(c.mode === 'posts' ? 'Search captions' : 'Search release titles') + '">'
    + '</div>'
    + (c.mode === 'posts'
      ? '<p class="xc-picker-note muted sm">'
        + escapeHtml(narrowed
          ? narrowed + ' filter' + (narrowed === 1 ? '' : 's') + ' from the Content filter bar '
            + (narrowed === 1 ? 'is' : 'are') + ' narrowing this list. Persona, platform, account '
            + 'and window are asked once, above the answer — not again here.'
          : 'Persona, platform, account and window come from the Content filter bar. None is '
            + 'narrowing this list right now.')
        + '</p>'
      : '<p class="xc-picker-note muted sm">'
        + escapeHtml('Streams are artist-level, so no persona scope applies to a release comparison.')
        + '</p>')
    + '<div class="xc-rows" data-scroll-preserve="explore-compare-picker">'
    + renderPickerRows(c, rows, cap, chosen, ctx)
    + '</div>'
    + '<footer class="xc-picker-foot">'
    + '<span class="xc-tray-count num">' + escapeHtml(chosen + ' of ' + cap) + '</span>'
    + '<button type="button" class="cmp-toggle is-on" data-action="x-cmp-picker-close">'
    + escapeHtml(chosen
      ? 'Compare ' + chosen + ' ' + (c.mode === 'posts'
        ? (chosen === 1 ? 'post' : 'posts')
        : (chosen === 1 ? 'release' : 'releases'))
      : 'Done')
    + '</button>'
    + '</footer>'
    + '</div></aside></div>';
}

// ── 5 · THE CANVAS — parallel small multiples, one axis each (I-4) ──────────

function _panelChart(panel) {
  const lanes = panel.lanes && panel.lanes.length
    ? panel.lanes
    : [{ platformKey: panel.platformKey, name: panel.title, hue: null, points: panel.points }];
  const xMax = Math.max(1, panel.xMax);
  const series = lanes.map((l) => ({
    name: l.name || panel.title,
    platform: l.platformKey || undefined,
    points: l.points.map((p) => p.v),
    xFracs: l.points.map((p) => Math.max(0, Math.min(1, p.x / xMax))),
    dotless: l.points.length > 12,
  }));
  return lineChart({
    series,
    xLabels: ['day 0', 'day ' + Math.round(xMax / 2), 'day ' + xMax],
    xLabelFracs: [0, 0.5, 1],
    yMin: panel.yMin,
    yMax: panel.yMax,
    height: 168,
    padL: 46,
    // S9 live-QA M2 defect 6 — RESERVE THE END-VALUE LABEL'S WIDTH.
    // `lineChart` draws a chip at each series' last point. At padR 12 the last
    // point sat 12px from the viewBox edge, so the chip had no margin to live
    // in and was cut off at the panel edge. 44px is the widest chip these
    // panels produce ("1.28M" / a 4-figure index at 11px mono ≈ 40px) plus a
    // hair, so the endpoint value reads in full instead of being clipped.
    padR: 44,
    padT: 12,
    padB: 22,
    dots: false,
    ariaLabel: panel.title + ' — ' + (panel.unit || '') + ', on its own axis',
  });
}

/** `+1,204` / `−98`. The minus is the typographic one the house formatters use;
 *  a delta of exactly zero is printed as a zero, never as a plus. */
function _signed(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return '—';
  if (v === 0) return '0';
  return (v > 0 ? '+' : '−') + formatCompactNumber(Math.abs(v));
}

/**
 * The delta line (10.6c.2): what actually happened between the first capture
 * on this panel and the last one. One entry per LANE, so a release states each
 * service's own change and no two services are ever added together.
 *
 * The percent is omitted where the base is 0 — `derive.js` returns `pct: null`
 * there and this prints the absolute change alone rather than an infinity.
 */
function _deltaLine(panel) {
  const deltas = Array.isArray(panel.deltas) ? panel.deltas : [];
  if (!deltas.length) return '';
  return '<p class="xc-panel-delta">'
    + deltas.map((d) => (
      '<span class="xc-delta">'
      + (d.platformKey ? platformGlyph(d.platformKey, 11) : '')
      + '<span class="xc-delta-span muted">'
      + escapeHtml('day ' + d.fromX + '→' + d.toX) + '</span>'
      + '<span class="xc-delta-v num">' + escapeHtml(_signed(d.abs)) + '</span>'
      + (d.pct == null
        ? '<span class="xc-delta-pct muted" title="' + escapeHtml('The first measured value on this '
          + 'panel is 0, so there is no base to take a percentage of.') + '">no % — from 0</span>'
        : '<span class="xc-delta-pct muted">' + escapeHtml('(' + fmtPct(d.pct, { signed: true }) + ')') + '</span>')
      + '</span>'
    )).join('')
    + '</p>';
}

function renderPanel(panel, ctx, mode) {
  // 10.6c.2 — A PANEL IS A CARD ABOUT THE SUBJECT, not an anonymous mini-chart.
  // The header used to be title + date. It now carries the same identity the
  // picker row carries — art, platform mark, handle — so a reader scanning five
  // panels can tell which post is which without going back to the tray.
  const head = '<header class="xc-panel-head">'
    + _thumb(panel, ctx, mode)
    + '<span class="xc-panel-id">'
    + '<span class="xc-panel-ttl" title="' + escapeHtml(panel.title) + '">'
    + escapeHtml(_short(panel.title, 40)) + '</span>'
    + '<span class="xc-panel-who muted sm">'
    + (panel.platformKey ? platformGlyph(panel.platformKey, 12) : '')
    + (panel.handle ? '<span class="xc-panel-handle">' + escapeHtml(panel.handle) + '</span>' : '')
    + (panel.subtitle ? '<span class="xc-panel-sub">' + escapeHtml(panel.subtitle) + '</span>' : '')
    + '</span>'
    + '</span>'
    + '</header>';
  // 10.6c.6(b): a group's cumulative alignment basis is stated ON the panel,
  // because the reader cannot see from a curve that its day 0 came from one
  // member's release date and its members launched on other days.
  const basis = panel.alignBasis
    ? '<p class="xf-note">' + escapeHtml(panel.alignBasis) + '</p>'
    : '';
  if (panel.kind === 'refused') {
    return '<section class="xc-panel xc-panel--refused">' + head
      + '<p class="xf-excl">' + escapeHtml(panel.reason) + '</p>' + basis + '</section>';
  }
  if (panel.kind === 'point') {
    return '<section class="xc-panel">' + head
      + '<div class="xc-point"><span class="xc-point-n num">'
      + escapeHtml(formatFullNumber(panel.pointValue)) + '</span>'
      + '<span class="xc-point-u">' + escapeHtml(panel.unit) + '</span></div>'
      + '<p class="xf-note">'
      + escapeHtml('The latest measured figure' + (panel.pointCapturedAt ? ', as of ' + panel.pointCapturedAt : '')
        + '. This read carries no capture-by-capture series for it, so a single point is stated as a '
        + 'point rather than drawn as a line between it and itself.')
      + '</p>' + basis + '</section>';
  }
  return '<section class="xc-panel">' + head
    + _deltaLine(panel)
    + '<div class="xc-panel-chart">' + _panelChart(panel) + '</div>'
    + '<p class="xc-panel-unit muted sm">' + escapeHtml(panel.unit || '') + '</p>'
    + basis
    + '</section>';
}

function renderCohortPanel(panel, page) {
  const head = '<header class="xc-panel-head">'
    + '<span class="xc-panel-ttl">' + escapeHtml(panel.title) + '</span>'
    + '<span class="xc-panel-sub muted sm">'
    + escapeHtml(panel.postCount + ' post' + (panel.postCount === 1 ? '' : 's')
      + ' · ' + panel.withMetrics + ' with a capture') + '</span>'
    + '</header>';
  if (panel.kind === 'refused') {
    return '<section class="xc-panel xc-panel--refused">' + head
      + '<p class="xf-excl">' + escapeHtml(panel.reason) + '</p></section>';
  }
  const rows = panel.perPlatform.map((p) => (
    '<div class="xc-cohort-row">'
    + platformGlyph(p.key, 13)
    + '<span class="xc-cohort-name">' + escapeHtml(p.label || p.key) + '</span>'
    + '<span class="xc-cohort-n muted sm">' + escapeHtml('n=' + p.nonNullCount) + '</span>'
    + '<span class="xc-cohort-v num">' + escapeHtml(p.medianDisplay) + '</span>'
    + '</div>'
  )).join('');
  const thin = panel.postCount < HASHTAG_THIN_POSTS
    ? '<p class="xf-excl">'
      + escapeHtml('Fewer than ' + HASHTAG_THIN_POSTS + ' posts carry this hashtag, so its medians '
        + 'rest on thin data. They are shown with their n rather than hidden or smoothed.')
      + '</p>'
    : '';
  return '<section class="xc-panel">' + head
    + '<p class="xc-panel-unit muted sm">'
    + escapeHtml('median ' + ((page && page.metricLabel) || '') + ', per platform — never pooled across them')
    + '</p>'
    + '<div class="xc-cohort-rows">' + rows + '</div>' + thin + '</section>';
}

// ── 5b · THE RANKED-VALUE FORM (owner ruling 10.6c.1) ──────────────────────
//
// What the canvas draws when no selected subject carries enough aligned
// captures to have a trajectory. Horizontal bars, one shared scale per metric
// (per SERVICE for releases — never one bar per release summed across
// services), each row carrying the subject's whole identity plus the exact
// value and the date it was captured. The bar is a SHARE of the largest
// measured figure in its own group; `derive.js` computes the fraction from the
// real numbers and this file only draws it.

function _rankedRow(r, group, ctx, mode) {
  return '<div class="xc-bar">'
    + _thumb(r, ctx, mode)
    + '<span class="xc-bar-id">'
    + '<span class="xc-bar-ttl" title="' + escapeHtml(r.title) + '">'
    + (r.platformKey ? platformGlyph(r.platformKey, 12) : '')
    + escapeHtml(_short(r.title, 52)) + '</span>'
    + '<span class="xc-bar-meta muted sm">'
    + escapeHtml([r.handle, r.caption && r.caption !== r.title ? _short(r.caption, 46) : null]
      .filter(Boolean).join(' · ') || '—')
    + '</span>'
    + '</span>'
    + '<span class="xc-bar-track" aria-hidden="true">'
    + '<span class="xc-bar-fill" style="width:' + escapeHtml((r.frac * 100).toFixed(2)) + '%"></span>'
    + '</span>'
    + '<span class="xc-bar-fig">'
    + '<span class="xc-bar-v num">' + escapeHtml(r.valueDisplay) + '</span>'
    + '<span class="xc-bar-when muted sm">'
    + escapeHtml(r.capturedAt ? 'captured ' + r.capturedAt : 'no capture date on record')
    + '</span>'
    + '</span>'
    + '<span class="sr-only">' + escapeHtml(r.valueDisplay + ' ' + group.unit) + '</span>'
    + '</div>';
}

function renderRanked(ranked, c, ctx) {
  const groups = ranked.groups || [];
  const refused = ranked.refused || [];
  if (!groups.length && !refused.length) return '';
  const body = groups.map((g) => (
    '<section class="xc-rank">'
    + '<header class="xc-rank-head">'
    + '<span class="xc-rank-ttl">' + escapeHtml(g.label) + '</span>'
    + '<span class="xc-rank-scale muted sm">'
    + escapeHtml('ranked against ' + g.rows[0].valueDisplay + ' ' + g.unit + ', the largest measured '
      + 'figure on this scale')
    + '</span>'
    + '</header>'
    + '<div class="xc-bars">' + g.rows.map((r) => _rankedRow(r, g, ctx, c.mode)).join('') + '</div>'
    + '</section>'
  )).join('');
  const out = refused.length
    ? '<section class="xc-rank xc-rank--refused">'
      + '<header class="xc-rank-head"><span class="xc-rank-ttl">'
      + escapeHtml('Not ranked') + '</span></header>'
      + refused.map((r) => (
        '<div class="xc-bar xc-bar--refused">'
        + _thumb(r, ctx, c.mode)
        + '<span class="xc-bar-id"><span class="xc-bar-ttl">' + escapeHtml(_short(r.title, 52)) + '</span>'
        + '<span class="xf-excl">' + escapeHtml(r.reason) + '</span></span>'
        + '</div>'
      )).join('')
      + '</section>'
    : '';
  const why = '<p class="xf-note">'
    + escapeHtml('Every subject here carries fewer than ' + DENSITY_MIN_POINTS + ' aligned capture '
      + 'points, so there is no trajectory to draw and none is invented. Values are ranked instead, '
      + 'each against the largest measured figure on its own scale. The moment one subject reaches '
      + DENSITY_MIN_POINTS + ' aligned captures this canvas goes back to drawing lines.')
    + '</p>';
  const note = ranked.note ? '<p class="xf-excl">' + escapeHtml(ranked.note) + '</p>' : '';
  return '<div class="xc-ranked">' + body + out + why + note + '</div>';
}

/**
 * U17 (optimize-16, 2026-09-24) — START FROM A SUGGESTION. With nothing picked,
 * the canvas offers ready-made comparisons from answers this artist's data
 * already gives (compare/starters.js) instead of an empty box. One click fills
 * the subjects (`x-cmp-suggest`); "Choose …" above still picks by hand.
 */
function renderStarters(vm, c, ctx) {
  const cards = compareStarters(vm, { artistName: _artistNameOf(ctx) });
  const tip = 'Or pick your own with “' + (c.mode === 'posts' ? 'Choose posts' : 'Choose releases')
    + '” above — up to ' + String(subjectCap(c.mode)) + '. You can also select items on any ranked answer in Ask.';
  const head = { id: 'xc-p-starters', title: 'Start from a suggestion', tip, cls: 'xc-starters-panel' };
  if (!cards.length) {
    return panel({
      ...head,
      body: '<p class="xc-start-sub">No ready-made comparison yet — the answers these come from are still being read, or hold fewer than two items.</p>',
    });
  }
  return panel({
    ...head,
    body: '<div class="xc-starters">' + cards.map((s) => (
      '<button type="button" class="xc-starter" data-action="x-cmp-suggest"'
      + ' data-mode="' + escapeHtml(s.mode) + '" data-ids="' + escapeHtml(JSON.stringify(s.ids)) + '">'
      + '<span class="xc-starter-k">' + escapeHtml(s.mode === 'posts' ? 'Posts' : 'Releases') + '</span>'
      + '<span class="xc-starter-t">' + escapeHtml(s.title) + '</span>'
      + '<span class="xc-starter-d">' + escapeHtml(s.detail) + '</span>'
      + '</button>'
    )).join('') + '</div>',
  });
}

function renderCanvas(c, ctx, rows, panels, vm) {
  const payload = _payload(ctx);
  if (c.mode !== 'hashtags' && rows.length === 0) return renderStarters(vm, c, ctx);
  const ans = compareAnswer(payload, c, rows);
  let grid = '';
  if (c.mode === 'hashtags') {
    const page = payload && payload.hashtags && payload.hashtags.page;
    grid = panels.length
      ? '<div class="xc-grid" data-panels="' + panels.length + '">'
        + panels.map((p) => renderCohortPanel(p, page)).join('') + '</div>'
      : '';
  } else if (rankedFormApplies(panels)) {
    grid = renderRanked(rankedGroups(payload, c, rows), c, ctx);
  } else if (panels.length) {
    // 10.6c.3 — `data-panels` is what lets the grid PACK TO CONTENT instead of
    // stretching two panels across a 1,500px column with a void beside them.
    // The count is a fact about what is on screen, so the geometry reads it
    // rather than each panel guessing at a width.
    grid = '<div class="xc-grid" data-panels="' + panels.length + '">'
      + panels.map((p) => renderPanel(p, ctx, c.mode)).join('') + '</div>';
  }
  const budget = (c.mode !== 'hashtags' && rows.length >= subjectCap(c.mode))
    ? '<p class="xf-note">' + escapeHtml(subjectCap(c.mode) + ' is the budget. A sixth panel would '
      + 'not be read; remove one to add another.') + '</p>'
    : '';
  return renderAnswerRegister(ans) + grid + budget;
}

// ── 6 · THE EVIDENCE RAIL — Comparability leads (§2.6, E-3) ────────────────

const CALC_BY_MODE = {
  posts: 'Each post is aligned at its own publish day by the cohort-trajectories read, and every '
    + 'panel keeps its own axis. A leader is read at the LAST day every compared post carries a '
    + 'capture — never at a day one post reached and another did not.',
  releases: 'Each release is aligned at its own recorded release date; a capture\'s day index is '
    + 'that capture\'s date minus the release date, in whole days. Per-platform lines stay separate '
    + 'inside a release panel and are never summed across services.',
  hashtags: 'A cohort is every post whose caption carries the hashtag. Its figure is the MEDIAN per '
    + 'platform, with the count of posts that actually carried a capture printed beside it. Medians '
    + 'are never pooled across platforms.',
};

const LIMITS_BY_MODE = {
  posts: [
    'A missing share or save count is never read as zero: a platform that does not record the '
      + 'metric and a post whose count was never captured are different facts and are printed as '
      + 'different sentences.',
    'Saves are recorded by TikTok only, so a saves comparison is a TikTok-only comparison.',
    'Indexing to 100 needs a real capture inside a post\'s first ' + DAY0_BAND + ' days; a post '
      + 'without one is refused rather than indexed against a later value.',
    'Per 1,000 followers divides by the follower count captured for that post\'s own account. An '
      + 'account with no captured follower count has no denominator and is refused.',
  ],
  releases: [
    'A release whose early window predates collection cannot be indexed to its day 0, and is '
      + 'refused rather than given a manufactured baseline.',
    'Streams are artist-level. No persona scope is applied here, whatever persona is selected.',
    'A platform with fewer than two captures inside the chosen window draws no line for that '
      + 'release; nothing is interpolated across the gap.',
  ],
  hashtags: [
    'A hashtag carried by fewer than ' + HASHTAG_MIN_POSTS + ' posts in scope is never offered as a '
      + 'cohort at all — the read model floors it before the menu is built.',
    'Posts carrying BOTH hashtags sit in both cohorts. The overlap is counted and stated rather '
      + 'than silently removed.',
    'No cross-platform pooled figure is offered: a median of medians across platforms would be the '
      + 'blended number this app does not compute.',
  ],
};

function renderRail(c, ctx, panels) {
  const payload = _payload(ctx);
  if (!payload) {
    return panel({
      id: 'xc-p-comparability',
      title: 'Comparability',
      body: noData('The comparison reads have not landed for this screen yet.',
        'Nothing below is dated until they do. An unread comparison and an empty one are different '
        + 'facts and this rail will not print one as the other.'),
      cls: 'xc-railpanel',
    });
  }
  const facts = comparabilityFacts(payload, c, panels);
  const subjectRows = facts.subjects.length
    ? facts.subjects.map((s) => fact(_short(s.label, 28), s.coverage)).join('')
    : noData('No subject is selected.', 'Capture coverage is stated for the subjects on screen.');
  const ledgerRows = facts.ledger
    ? facts.ledger.map((r) => fact(r.k, r.v == null ? '—' : formatFullNumber(r.v))).join('')
    : '';
  // OWNER RULING 10.6c.5 (2026-08-27) — THE POOL RECEIPT LEAVES THE SURFACE,
  // BUT IT DOES NOT LEAVE.
  //
  // "THE POOL THESE CAME FROM" was seven always-open rows at the top of a
  // 340px rail, ahead of the per-subject comparability lines the reader
  // actually decides with. It is now the E-4 ladder's third rung: a COUNTED,
  // COLLAPSED disclosure. The receipt still exists in full — the honesty laws
  // forbid silently dropping it, and its whole purpose is to prove nothing was
  // silently dropped — it is simply no longer permanently open.
  //
  // The `<details class="xe-disc">` markup is `evidence.js`'s `disclosure()`
  // idiom, emitted here rather than called because that helper hard-codes
  // "N exclusions" into the summary's accessible name (it was written for the
  // Limits block). A receipt counted as exclusions would be a false name, and
  // the fix for the reader is one honest noun, not a shared component change
  // out of this unit's lane. Same classes, same behaviour, no state key, no
  // handler — it survives a repaint because the browser owns it.
  const ledgerCount = facts.ledger ? facts.ledger.length : 0;
  const ledgerBlock = facts.ledger
    ? '<details class="xc-fold">'
      + '<summary class="xc-fold-sum" aria-label="'
      + escapeHtml('The pool these came from — ' + ledgerCount + ' counted '
        + (ledgerCount === 1 ? 'line' : 'lines')) + '">'
      + escapeHtml('The pool these came from')
      + '<span class="xc-fold-n" aria-hidden="true">' + escapeHtml(String(ledgerCount)) + '</span>'
      + '</summary>'
      + ledgerRows
      + '<p class="xe-foot muted sm">' + escapeHtml('A true partition of the captured post universe: '
        + 'every post is in exactly one of these lines, which is the receipt that none was silently '
        + 'dropped from the pool the subjects above were chosen out of.') + '</p>'
      + '</details>'
    : '';
  const limits = (LIMITS_BY_MODE[c.mode] || []).concat(facts.notes);
  const limitsBlock = limits.length
    ? '<details class="xc-fold">'
      + '<summary class="xc-fold-sum" aria-label="'
      + escapeHtml('Show ' + limits.length + (limits.length === 1 ? ' limit' : ' limits')) + '">'
      + escapeHtml(limits.length === 1 ? 'Show the limit' : 'Show all limits')
      + '<span class="xc-fold-n" aria-hidden="true">' + escapeHtml(String(limits.length)) + '</span>'
      + '</summary>' + limits.map((t) => excl(t)).join('') + '</details>'
    : excl('No exclusion applied to this run.');
  return panel({
    id: 'xc-p-comparability',
    title: 'Comparability',
    body: subjectRows + ledgerBlock,
    cls: 'xc-railpanel',
  })
    + panel({
      id: 'xc-p-calc',
      title: 'This calculation',
      body: '<p class="xe-calc-note">' + escapeHtml(CALC_BY_MODE[c.mode] || '') + '</p>',
      cls: 'xc-railpanel',
    })
    + panel({
      id: 'xc-p-limits',
      title: 'Limits & exclusions',
      chips: limits.length ? [{ value: String(limits.length) }] : [],
      body: limitsBlock,
      cls: 'xc-railpanel',
    });
}

// ── 7 · ROOT ────────────────────────────────────────────────────────────────

function _short(s, n) {
  const t = String(s == null ? '' : s).trim();
  const cap = Number.isFinite(n) ? n : 48;
  return t.length > cap ? t.slice(0, cap) + '…' : (t || 'Untitled');
}

export function renderCompareSegment(vm, ctx) {
  const c = _cmp(ctx);
  const payload = _payload(ctx);
  const rows = selectedRows(ctx);
  const panels = c.mode === 'posts'
    ? postPanels(payload, c, rows)
    : c.mode === 'releases'
      ? releasePanels(payload, c, rows)
      : hashtagPanels((payload && payload.hashtags && payload.hashtags.page) || null);
  return '<div class="xc-wrap">'
    // 1.7 U12 (SCREEN-ANATOMY-17 §1/§3): the sentence, the tray and the chip
    // rows are ONE control panel, not loose text on the background.
    + '<section class="pa-panel xc-controls" aria-label="Comparison setup">'
    + renderSentence(c)
    + '<div class="xc-setup">' + renderTray(c, rows) + renderSetup(c, rows, payload) + '</div>'
    + '</section>'
    + '<div class="xpage">'
    + '<div class="xcanvas" data-scroll-preserve="explore-compare-canvas"><div class="xcanvas-inner">'
    + renderCanvas(c, ctx, rows, panels, vm)
    + '</div></div>'
    + '<aside class="xrail" data-scroll-preserve="explore-compare-rail" aria-label="Evidence">'
    + renderRail(c, ctx, panels)
    + '</aside>'
    + '</div>'
    + '</div>';
}

registerSegmentBody('compare', renderCompareSegment);

// S9 final-QA P1-2 — THE PICKER IS AN OVERLAY, NOT PART OF THE BODY.
//
// It used to be concatenated onto the end of `renderCompareSegment` above,
// which put it inside `.route-workbench__content` — `position:relative;
// z-index:1`, a stacking context. The scrim/panel pair had already been raised
// to 230/240 chasing this, and it still lost: `elementFromPoint` at the
// picker's ✕ returned the ACCOUNT-MENU BUTTON, so clicking ✕ opened the account
// menu instead of closing the picker. No number could have fixed it — a
// descendant cannot escape its ancestor's stacking context.
//
// Registered here instead, it is mounted by app.js at `#app` root inside
// `.route-overlays` (z 230, above `header.tb`'s 60), and needs no z-index of
// its own. `renderPicker` itself is UNCHANGED: same markup, same verbs, same
// `x-cmp-picker-close` on both the scrim and the ✕, same Escape path in
// screens/explore/handlers.js. Only where it lands changed.
export function renderCompareOverlay(vm, ctx) {
  return renderPicker(_cmp(ctx), ctx);
}

registerSegmentOverlay('compare', renderCompareOverlay);
