// screens/today/dock.js — the Customize dock and its live gallery (U-20, M2/M3).
//
// PORTED FROM TODAY-REFINED.html:1450-1478 (markup), :6078-6127 (`previewGeom`
// / `previewHTML` / `scalePreviews`) and :6963-7010 (`renderDock`).
//
// IT IS NOT A SHEET. It is a DOCKED 320px panel that compresses the board
// beside it, which is why the board's own column count can drop from 4 to 2
// when it opens — see pack.js's container floor.
//
// THE LIVE GALLERY RULE, verbatim from Apple's "Meet WidgetKit" and adopted
// here as law:
//   "This isn't a screenshot or image we had to provide at design time. This is
//    your real widget experience."
// Every tray row renders THE REAL WIDGET, from the real registry, over the real
// data, laid out at its real default-size pixel width, then CSS-transform-scaled
// to fit. Three consequences, all of them the point rather than side effects:
//   · The preview cannot drift from the widget. There is no second artifact.
//   · A widget with nothing to show previews ITS OWN HONEST EMPTY STATE —
//     `geography` previews its awaiting-collector state, because that IS the
//     widget (Apple bar #4, "gallery honesty").
//   · The size decision is made against the artifact, BEFORE the tile lands.
//
// The preview is built from a PROBE INSTANCE — a throwaway item carrying the
// template's default cfg — so a configurable template previews exactly what a
// fresh instance of it would look like the moment it lands. The probe's iid is
// never on a board, so nothing in the dock can answer a board query.
//
// `inert` AS WELL AS `aria-hidden` and `pointer-events:none`: a widget's
// interior is full of real disclosure buttons, and those were reachable by TAB
// inside an aria-hidden subtree — focusable content the screen reader had been
// told did not exist. `data-pop-inert` (U-10) is the same refusal stated to the
// popover engine.

import { escapeHtml } from '../../lib.js';
import {
  getWidget, visibleTpls, canAdd, probeItem, tplTitle, tplKicker,
  wheadHTML, renderBody, defaultSizeOf, hasWidgetLoad,
} from './board.js';
import { CHROMES } from './persistence.js';
import {
  subtitleOf, sizeChoices, sizeName, kindOf, kindIcon, galleryGroups, KINDS,
} from './widget-copy.js';
import { icon } from '../../icons.js';
import * as kit from '../../components/kit/index.js';

// Board reference geometry, matching the content column (1180px) and the
// board's 18px gap / 168px row. The gap tracks the board's — it was 14px before
// the de-bloat pass opened the grid up a step.
/**
 * B109 (POLISH ITER-1, L08) · THE PREVIEW IS A PICTURE, AND IT HAS ONE SHAPE.
 *
 * Three numbers changed here and two rules were added, all of them measured:
 *
 *  · `tileH` — every tray tile is now the SAME height. Measured before: eight
 *    distinct preview heights in one 25-row tray ([38, 161, 76, 77, 112, 104,
 *    99, 79]), so the tray had no row rhythm at all and a `row`-size template
 *    previewed as a 38px letterbox strip beside a 161px block. §7 ("rows share
 *    one grammar — height, type scale, badge placement — per surface").
 *
 *  · `maxW` — a `row` template used to stage at the FULL 1180px board width
 *    inside a ~274px tile, i.e. scale 0.23, which rendered its 13px title at
 *    3.0px and its body copy at 2.4px (measured: 113 leaf text nodes below 8px,
 *    the smallest at 2.4px). The stage width is now capped at two columns, so
 *    no preview scales below ~0.47: a row template previews at the two-column
 *    MEASURE (the same widget, laid out narrower — it is still the real render,
 *    not a screenshot) instead of being shrunk into illegibility.
 *
 *  · `minPx` — the legibility floor, applied in `scalePreviews` against the
 *    RENDERED size (source px × scale). Text that lands below it is dropped
 *    from the picture rather than drawn as a smear: §1.2 says a preview is
 *    decoration, and §9's embellishment budget stops at "never in the data
 *    plane's legibility path". The row's own Hanken name and one-line
 *    description carry the information, legibly, right underneath.
 *
 *    RAISED 5.5 → 6.5 (B109, fix pass). At 5.5 the floor caught the 2.4px
 *    smears and nothing else: re-measured on the rig, the Alerts tile still
 *    drew three lines of body prose at 4.8–5.8px and the Digest tile one, which
 *    is the exact "six lines of illegible body text" the finding named. 6.5
 *    is the line between the tile's STRUCTURE and its PROSE — a preview's own
 *    heading renders at 7.1px and survives, every body line renders at 4.8–5.8
 *    and does not — so a tile reads as "this widget, titled, this shape", which
 *    is all a 132px thumbnail can honestly say. Nothing is shrunk to fit and
 *    nothing is invented; the words are on the row underneath, at full size.
 */
export const PREV_GEO = Object.freeze({
  board: 1180, gap: 18, rowH: 168, maxScale: 0.62, maxH: 190, tileH: 132, minPx: 6.5,
});

export function previewGeom(size) {
  const col = (PREV_GEO.board - 3 * PREV_GEO.gap) / 4;
  const wide = col * 2 + PREV_GEO.gap;
  // A `row` template stages at the two-column measure (see PREV_GEO above) —
  // the scale floor is a legibility rule, not a taste.
  const w = size === 'row'
    ? wide
    : ((size === '1x1' || size === '1x2') ? col : wide);
  const h = (size === '2x2' || size === '1x2') ? PREV_GEO.rowH * 2 + PREV_GEO.gap : PREV_GEO.rowH;
  return { w: Math.round(w), h };
}

/**
 * previewHTML(tpl, chrome) — the SHELL's markup minus the edit chrome: no
 * `data-wid` (nothing in the dock may answer a board query), no grab handle, no
 * size/remove tools. Header + rule + body, exactly as the board draws them.
 *
 * ── TITLED-SHELL FALLBACK (owner design review, 2026-08-26) ────────────────
 * A widget with nothing to show previews ITS OWN HONEST EMPTY STATE (the live
 * gallery rule, above) — but a probe/head/body build that cannot even reach
 * that far (an unresolvable probe, a `renderBody` catch that still lands on
 * `''`, a template with nothing string-like to say) used to make this
 * function return `''` outright, which drops the WHOLE tile: no title, no
 * shape, nothing the reader could identify or choose to add. The row around
 * it (`trayRowHTML`'s name/description/+ button) still rendered, so the tray
 * read as a broken row rather than a widget with no live preview. The shell
 * — chrome, stage, head, rule — is now built defensively and always carries
 * the template's OWN title even when its body could not be drawn: "this
 * widget, titled, this shape" (PREV_GEO's own promise above) is still true
 * without a live preview of the CONTENT, and that is the honest floor —
 * never a blank tile.
 *
 * ── DATA-BEARING PREVIEWS (optimize-16, live-verify fix) ────────────────────
 * A template that declares `load()` (streams, release, posts, metric, goal,
 * tasks, saved-answer) used to be called through `renderBody`'s two-arg,
 * not-data-aware branch (`entry === undefined`), which is the branch every
 * `load()`-declaring template's `render()` treats as "nothing was read" — so
 * the tray tile for every one of those seven kinds ALWAYS drew its own
 * no-data face, never the real widget. That contradicts the live-gallery law
 * at the top of this file ("this is your real widget experience"), and reads
 * to the owner as a blank/broken tile. `dataEntry` is this tile's envelope —
 * `handlers.js`'s `loadTrayData()` fetches it via the SAME `load()` the
 * board itself calls (no new IPC, `trayLoadPlan` in board.js) and hands it
 * back in here on the next dock render. Until it resolves, a synthesized
 * `{ phase: 'loading' }` gets the shared U-09 loading face instead of a
 * false "not read" — honest about WHY there is nothing to see yet, rather
 * than claiming there never will be.
 */
export function previewHTML(tpl, chrome, pickedSize, dataEntry) {
  const def = getWidget(tpl);
  if (!def) return ''; // truly unregistered: never offered by trayList/visibleTpls
  // optimize-16 · U14: the gallery's size picker previews the size it will
  // add. An illegal or absent pick falls back to the template default.
  const legalPick = pickedSize && def.sizes && def.sizes.indexOf(pickedSize) >= 0 ? pickedSize : null;
  const probe = probeItem(tpl, legalPick || undefined);
  const size = legalPick || (probe && probe.size) || defaultSizeOf(def) || (def.sizes && def.sizes[0]) || '2x1';
  const g = previewGeom(size);
  let head = '';
  try { head = probe ? wheadHTML(def, false, probe) : ''; } catch (_) { head = ''; }
  if (!head) {
    head = '<div class="whead"><div><div class="wtitle">' + escapeHtml(tplTitle(tpl) || tpl) + '</div></div></div>';
  }
  // A `load()`-declaring template is only ever handed its OWN envelope here —
  // never `undefined`, which is `renderBody`'s "caller is not data-aware"
  // branch and would draw the same false no-data face this fix removes.
  const entry = hasWidgetLoad(def) ? (dataEntry || { phase: 'loading', value: null, error: null }) : undefined;
  let body = '';
  try { body = probe ? renderBody(def, probe, entry) : ''; } catch (_) { body = ''; }
  if (!body) {
    body = '<div class="nodata"><div class="nt">No live preview for this widget.</div></div>';
  }
  return '<div class="tprev" data-chrome="' + escapeHtml(chrome) + '" aria-hidden="true" inert data-pop-inert>'
    + '<div class="tstage" data-w="' + g.w + '" style="width:' + g.w + 'px">'
      + '<section class="wcard" data-size="' + escapeHtml(size) + '" '
        + 'style="min-height:' + g.h + 'px">'
        + head
        + '<div class="wrule"></div>'
        + '<div class="wbody">' + body + '</div>'
      + '</section>'
    + '</div></div>';
}

/**
 * trayCategories(current) — "All" plus every gallery KIND present (U14), derived
 * rather than listed, so a new template's category cannot be forgotten.
 */
export function trayCategories(current) {
  // optimize-16 · U14: the scope is the gallery's KIND (Streaming, Social,
  // Findings, Tasks, Health), derived from each template's `cat` in
  // widget-copy.js — the same groups the list is drawn under.
  const present = visibleTpls().map((id) => kindOf(id));
  const kinds = KINDS.filter((k) => present.indexOf(k) >= 0);
  return ['All'].concat(kinds).map((c) => ({ v: c, label: c, on: c === current }));
}

/**
 * trayList(items, { query, cat }) — the filtered template list.
 *
 * The tray lists EVERY template, always. A `multi` template can always be added
 * again; a singleton that is already placed KEEPS ITS ROW (so the gallery stays
 * a complete catalogue of what this board can hold) and its "+" is disabled,
 * carrying the reason ON the button rather than vanishing the row and leaving
 * the owner to work out where it went.
 */
export function trayList(items, { query = '', cat = 'All' } = {}) {
  const q = String(query || '').trim().toLowerCase();
  return visibleTpls().filter((tpl) => {
    const d = getWidget(tpl);
    // A kind (U14) or a raw `cat` (the pre-U14 persisted filter) both scope.
    if (cat !== 'All' && d.cat !== cat && kindOf(tpl) !== cat) return false;
    if (!q) return true;
    // Search reads the BOARD title as well as the gallery name, so a template
    // renamed by B13 stays findable under what it says on the board.
    return ((d.tray || '') + ' ' + tplTitle(tpl) + ' ' + tplKicker(tpl) + ' '
      + (d.desc || '') + ' ' + (d.cat || '') + ' ' + subtitleOf(tpl, null) + ' ' + kindOf(tpl))
      .toLowerCase().indexOf(q) >= 0;
  });
}

/**
 * pickedSizeFor(tpl, picks) → the size the gallery row will add at: the
 * owner's pick when it is legal for the template, else its declared default.
 */
export function pickedSizeFor(tpl, picks) {
  const d = getWidget(tpl);
  if (!d) return null;
  const p = picks && Object.prototype.hasOwnProperty.call(picks, tpl) ? picks[tpl] : null;
  return (p && d.sizes.indexOf(p) >= 0) ? p : defaultSizeOf(d);
}

/**
 * trayRowHTML(tpl, items, chrome, picks) — one gallery row, Apple-widget-
 * gallery anatomy: the live preview at the picked size, the name, one plain
 * sentence, a size picker (S / M / L, plus Tall / Wide where the template
 * has those shapes) and one Add button that adds at the picked size.
 */
function trayRowHTML(tpl, items, chrome, picks, trayData) {
  const d = getWidget(tpl);
  // B13 gives the gallery its own name, which is the NOUN even where the board
  // title is a statement or a configured value ("Matchup", "Account card").
  const ttl = d.tray || tplTitle(tpl);
  const ok = canAdd(items, tpl);
  const reason = 'Already on the board. ' + ttl + ' can only be placed once.';
  const size = pickedSizeFor(tpl, picks);
  const sub = subtitleOf(tpl, null) || d.desc || '';
  const choices = sizeChoices(d);
  const picker = choices.length > 1
    ? '<div class="tsizes" role="group" aria-label="' + escapeHtml('Size for ' + ttl) + '">'
      + choices.map((c) => '<button type="button" class="tsz' + (c.size === size ? ' on' : '') + '"'
        + ' data-action="traysize" data-wid="' + escapeHtml(tpl) + '" data-size="' + escapeHtml(c.size) + '"'
        + ' aria-pressed="' + (c.size === size ? 'true' : 'false') + '"'
        + ' aria-label="' + escapeHtml(c.long) + '" title="' + escapeHtml(c.long) + '">'
        + escapeHtml(c.short) + '</button>').join('')
      + '</div>'
    : '<div class="tsizes tsizes--one"><span class="tsz-only">' + escapeHtml(sizeName(size, true)) + '</span></div>';
  // No data-action on the row: the row is a DRAG SOURCE (drag.js binds
  // pointerdown), and the Add button is its click twin. A data-action the
  // delegated switch never routes is the same dead promise as an unwired chip.
  return '<li class="trow' + (ok ? '' : ' placedrow') + '" data-tray-tpl="' + escapeHtml(tpl) + '"'
      + ' data-tray-size="' + escapeHtml(size || '') + '"'
      + (ok ? '' : ' data-placed="1"') + '>'
    + previewHTML(tpl, chrome, size, trayData && trayData[tpl])
    + '<span class="tn">' + escapeHtml(ttl)
      + (d.multi ? ' <em class="tmul">can add more than one</em>' : '') + '</span>'
    + '<span class="td">' + escapeHtml(sub) + '</span>'
    + '<div class="tctl">' + picker
    + '<button class="tadd" type="button" data-action="add" data-wid="' + escapeHtml(tpl) + '"'
      + ' data-size="' + escapeHtml(size || '') + '"'
      + (ok ? '' : ' disabled aria-disabled="true" title="' + escapeHtml(reason) + '"')
      + ' aria-label="' + escapeHtml(ok ? 'Add ' + ttl + ' to the board, ' + sizeName(size, true).toLowerCase() : reason) + '">'
      + (ok ? 'Add' : 'Added') + '</button>'
    + '</div>'
    + '</li>';
}

/** trayGroupsHTML(list, items, chrome, picks, trayData) — the gallery, grouped by kind. */
export function trayGroupsHTML(list, items, chrome, picks, trayData) {
  return galleryGroups(list).map((g) => '<section class="tgroup" data-kind="' + escapeHtml(g.kind) + '"'
      + ' aria-label="' + escapeHtml(g.kind + ' widgets') + '">'
    + '<h3 class="tgh"><span class="tgi" aria-hidden="true">' + icon(kindIcon(g.kind), { size: 13 }) + '</span>'
      + escapeHtml(g.kind) + '<span class="tgn">' + g.tpls.length + '</span></h3>'
    + '<ul class="tray">' + g.tpls.map((tpl) => trayRowHTML(tpl, items, chrome, picks, trayData)).join('') + '</ul>'
    + '</section>').join('');
}

const CHROME_LABELS = Object.freeze({ hairline: 'Hairline', bare: 'Bare', tinted: 'Tinted' });

/**
 * dockCountText(items) — the dock header's ONE board fact, on ONE line.
 *
 * B127 (POLISH ITER-1, L08). `boardCountText` says three things at once
 * ("14 widgets on the board · 25 templates, 16 addable") and wrapped to two
 * Hanken 13px lines in a 320px rail, spending 34px of header on a sentence
 * whose last two clauses describe the TRAY, not the board. The tray's own
 * counts moved into the search placeholder, where they are read at the moment
 * they matter; the board's count stays here, in the header, as a kicker.
 *
 * `boardCountText` itself is untouched — it is board.js's published string and
 * other callers may still want the long form.
 */
export function dockCountText(items) {
  const list = Array.isArray(items) ? items : [];
  return list.length + ' widget' + (list.length === 1 ? '' : 's') + ' on the board';
}

/** trayPlaceholder(items) — B127: the tray's counts, folded into the field. */
export function trayPlaceholder(items) {
  const list = Array.isArray(items) ? items : [];
  const total = visibleTpls().length;
  const avail = visibleTpls().filter((t) => canAdd(list, t)).length;
  return 'Search ' + total + ' widgets · ' + avail + ' addable';
}

/**
 * renderDockHTML(state) → the whole dock.
 *
 * Grafana's own research finding, adopted: users expect Add at the TOP of an
 * edit panel, not the bottom, so the tray is the first thing in the scroll
 * area. No instruction paragraph sits here — the keyboard-move contract is
 * already the `aria-label` on every grab handle, verbatim, and printing it
 * twice made a 320px rail carry a footnote.
 */
export function renderDockHTML(state = {}) {
  const items = Array.isArray(state.items) ? state.items : [];
  const chrome = CHROMES.indexOf(state.chrome) >= 0 ? state.chrome : CHROMES[0];
  const cat = state.trayCat || 'All';
  const query = state.trayQuery || '';
  const list = trayList(items, { query, cat });

  // B127 · THE CATEGORY FILTER IS A SCOPE ON THE SEARCH FIELD, NOT A CHIP WALL.
  // Measured before: eight `.dcat` chips wrapped to TWO rows (y=433 and y=459)
  // inside a 320px rail, and the header spent 248→490 — 242px, 30% of the
  // dock — before the first tray row. §7 caps a surface at three visual
  // registers at rest and asks for progressive disclosure over flat sprawl;
  // the Apple analog for "a filter with more values than fit, attached to a
  // search field" is a pop-up button, so that is what it is. One row, native
  // keyboard behaviour, no wrap at any dock width, and the eight values are
  // still all reachable — they are just not all shouting at once.
  // 1.9 Plan D Task 3: the pop-up button is the kit's combobox (K5); its
  // carrier <select> still fires `change` on the `traycat` verb.
  const cats = kit.combobox({
    id: 'dock-cat',
    label: 'Category',
    action: 'traycat',
    options: trayCategories(cat).map((c) => ({ value: c.v, label: c.label })),
    current: cat,
  });

  const tray = list.length
    ? trayGroupsHTML(list, items, chrome, state.traySize || null, state.trayData || null)
    : '';

  const styleBtns = CHROMES.map((v) =>
    '<button type="button" data-action="chrome" data-v="' + escapeHtml(v) + '"'
    + (v === chrome ? ' class="on"' : '') + ' aria-pressed="' + (v === chrome ? 'true' : 'false') + '">'
    + escapeHtml(CHROME_LABELS[v]) + '</button>').join('');

  // 1.9 Plan D Task 2: the dock's own undo bar (`#undobar`, the `undo` verb)
  // is gone; every board change is one entry on the app's undo stack, said
  // and undone by the kit's Undo toast, ⌘Z and the Edit menu.

  return '<aside id="dock" class="dock" aria-label="Widget gallery"><div class="dinner">'
    + '<div class="dhead">'
      + '<div class="dttl">Customize board</div>'
      + '<div class="dsub">Pick a size, then Add. On the board, drag a card by its handle to move it, '
        + 'or focus the handle and use the arrow keys.</div>'
      // The board-stats line used to sit above the grid in VIEW mode, where it
      // told the owner nothing they were about to act on. It belongs to the
      // editor, so it lives in the editor's header — B127 trims it to the ONE
      // fact about the BOARD and moves the tray's counts into the field below.
      + '<div class="dcount" id="bcount">' + escapeHtml(dockCountText(items)) + '</div>'
    + '</div>'
    + '<div class="dscroll" data-scroll-preserve="today-dock">'
      // B127: the "ADD A WIDGET" kicker is gone. It labelled a search field
      // whose own placeholder says what it searches, in a panel titled "Edit
      // board" — a third register spent on a sentence the surface already says.
      // B-optimize-16 (dedupe pass): the placeholder used to fold the tray's
      // counts in ("Search 26 widgets · 16 addable" — B127). That made the
      // field's OWN label and its placeholder say two different sentences
      // ("Search widgets" vs. the rendered count string) for what is one
      // control, and the count text crowded a 320px rail. The plain
      // placeholder now matches the aria-label verbatim; the counts still
      // live in `trayPlaceholder`/`dockCountText` for anything that wants them.
      + '<div class="dqrow">'
        + '<input class="dq" id="trayq" type="search" placeholder="Search widgets" autocomplete="off" '
          + 'data-action="trayq" aria-label="Search widgets" value="' + escapeHtml(query) + '">'
        + cats
      + '</div>'
      // Design review C2: at 1280 the dock drops the board to 2 columns, so the
      // person arranges a desk that reads in 4. One quiet line says the rule.
      + '<div class="dorder">Order is reading order: left to right, then down.</div>'
      + (tray
        ? '<div class="tgroups" id="tray">' + tray + '</div>'
        : '<div class="trayempty">No widget matches that filter.</div>')
      + '<div class="dsect">Board style</div>'
      + '<div class="dstyle" id="chromesw" role="group" aria-label="Board style">' + styleBtns + '</div>'
    + '</div>'
    // optimize-16 (edit-controls dedupe): the dock used to carry its own
    // "Reset layout" / "Done" footer AS WELL AS the band head above the grid
    // (`brief-view.js`.s `editControlsHTML` — "Restore defaults" / "Done"),
    // two pairs of controls for the same two verbs, at opposite ends of the
    // screen, spelled two different ways ("Reset layout" vs. "Restore
    // defaults"). `edit` and `reset` are both globally delegated `data-action`
    // verbs (`handlers.js`'s `ACTIONS` map, not scoped to `#dock`), and Escape
    // already closes edit mode via `boardEscape()` — so the band head's own
    // Done/Restore-defaults pair, and Escape, are sufficient; this footer is
    // gone rather than duplicated.
    + '</div></aside>';
}

/**
 * scalePreviews(root) — measure and scale every tray preview.
 *
 * `transform: scale`, NOT `zoom`: zoom re-lays-out the text at the small size,
 * which would re-wrap every line and stop the preview being a picture of the
 * real thing. The trade is that a transform contributes no layout height, so
 * the viewport height is measured and set here, once per tray render.
 *
 * DOM-touching by necessity — called from the board island's `onAdopt` and on
 * resize, never from a render function.
 */
export function scalePreviews(root) {
  const scope = root || (typeof document !== 'undefined' ? document : null);
  if (!scope || typeof scope.querySelectorAll !== 'function') return;
  let boxes;
  try { boxes = scope.querySelectorAll('#tray .tprev'); } catch (_) { return; }
  Array.prototype.forEach.call(boxes, (box) => {
    const stage = box.firstElementChild;
    if (!stage) return;
    const w = Number(stage.dataset && stage.dataset.w) || 1;
    const avail = box.clientWidth;
    if (!avail) return; // dock collapsed/hidden — measured on open
    const s = Math.min(PREV_GEO.maxScale, avail / w);
    const full = Math.round(stage.offsetHeight * s); // offsetHeight is pre-transform
    stage.style.transform = 'scale(' + s.toFixed(4) + ')';
    stage.style.left = Math.round(Math.max(0, (avail - w * s) / 2)) + 'px';
    // B109 · ONE TILE SHAPE FOR THE WHOLE TRAY. The box no longer takes the
    // preview's own height (eight distinct heights, measured); it is the tile,
    // and the picture sits in it — cropped from the bottom when it is taller
    // (the `.clipped` fade already says so) and optically centred when it is
    // shorter, so a 38px letterbox and a 161px block share one row rhythm.
    const tile = PREV_GEO.tileH;
    box.style.height = tile + 'px';
    stage.style.top = (full < tile ? Math.round((tile - full) / 2) : 0) + 'px';
    box.classList.toggle('clipped', full > tile);
    dropSubLegibleText(box, s);
  });
}

/**
 * dropSubLegibleText(box, scale) — B109's legibility floor, applied to the
 * PICTURE and nowhere else.
 *
 * A leaf text node whose rendered size (declared px × the preview's transform
 * scale) lands under `PREV_GEO.minPx` is not information — measured at 2.4px it
 * is a grey smear that reads as texture. It is hidden rather than shrunk, which
 * is the same refusal `chip()` makes about a disabled option with no reason:
 * either the surface can carry the thing honestly or it does not draw it.
 *
 * `visibility` rather than `display`: the preview must keep its real layout —
 * this is a picture of the widget, and a picture with reflowed internals would
 * be a different artifact from the one the tile promises.
 *
 * Nothing here touches the BOARD. The scope is `#tray .tprev` subtrees, which
 * are `inert`, `aria-hidden` and `pointer-events:none` already, so a hidden
 * label was never announced or reachable in the first place.
 */
function dropSubLegibleText(box, scale) {
  const doc = box.ownerDocument;
  const view = doc && (doc.defaultView || doc.parentWindow);
  if (!view || typeof view.getComputedStyle !== 'function') return;
  const nodes = box.querySelectorAll('.tstage *');
  Array.prototype.forEach.call(nodes, (el) => {
    // AN ELEMENT COUNTS AS TEXT IF IT HAS TEXT OF ITS OWN — not only if it is a
    // childless leaf. The first pass tested `!el.children.length`, and the
    // absence widgets' explanatory paragraph is a `<p>` that carries prose AND
    // a nested `<span>`: it was skipped, so the Alerts tile kept drawing four
    // lines of 5.9px body copy while its own headline (a real leaf) was
    // correctly dropped — the tile ended up hiding the sentence that mattered
    // and keeping the one that did not. Direct text nodes are the test.
    let own = '';
    for (let n = el.firstChild; n; n = n.nextSibling) {
      if (n.nodeType === 3) own += n.nodeValue;
    }
    if (!own.trim()) return;
    const px = parseFloat(view.getComputedStyle(el).fontSize) || 0;
    el.classList.toggle('tprev-illegible', px * scale < PREV_GEO.minPx);
  });
}
