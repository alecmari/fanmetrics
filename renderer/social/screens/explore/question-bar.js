// screens/explore/question-bar.js — U-50: the question-bar GRAMMAR, rendered.
//
// Contract: EXPLORE-REFINED.html:402-408 (the two-segment subnav + its sliding
// pill), :410-421 (`#qbar` / `#qfield` / `#qmenu` / `#chippop` / `#scopes`),
// :542-575 (`sentence()`, `renderQ()`, `chipPop()`), :596-613 (`renderScopes()`).
//
// PURE HTML-STRING RENDER. No DOM, no `await`, no `window.api`, no wall clock,
// no inline `on*` handler, no import-time side effect. Every interactive
// element carries a delegated `data-action`; handlers.js owns the behaviour.
//
// VOCABULARY. Nothing at the foundation layer is invented here:
//   · every editable blue word is U-12's `wordChip()` (the manifest's own
//     "the inline editable word chip — the question-grammar chip"), which
//     emits `.chp--word` + the `.chp__car` caret and the `.qchip`/`.car`
//     legacy aliases resolve onto it;
//   · every option row in the chip popover is U-12's `selectChip({form:'row'})`
//     — the manifest names it as EXPLORE's own `.copt` option row — which
//     REFUSES to emit a disabled option with no reason and prints the reason
//     as `.chp__note` (the `.cnote` alias);
//   · every absent case is U-09's `noData()` block (SD-U50-2), never a
//     hand-rolled sentence.
// The only names this file claims are the chassis geometry ones (`xseg-*`,
// `xq-*`, `xscope*`, `xpage*`), which 20-explore.css declares — see the
// manifest append.
import { escapeHtml, platformGlyph } from '../../lib.js';
import { icon } from '../../icons.js';
import { pr } from '../../adapters/_shared/format.js';
import { wordChip, selectChip, chipRow } from '../../components/chips.js';
import { noData, absentInline } from '../../components/absence.js';  // SD-U50-2 — see view.js
// U6.6 · liquid travel for the two segments (see renderSegments below).
import { registerTablist, liquidReadyAttr } from '../../components/liquid-indicator.js';
import {
  SEGMENTS, CHIPS, familyById, paramOptions, paramLabel, offeredFamilies,
  variantCount, askableQuestions, periodLabel, FAMILY_PLATFORMS,
  DEFAULT_SEGMENT, GROUP_ORDER, GROUP_LABELS, geoQuestionUnit,
} from './families.js';

// ── 0 · THE ⓘ AFFORDANCE ────────────────────────────────────────────────────
// EXPLORE-REFINED.html:1459-1463, the artifact's own "honesty affordances"
// note: *"Every caveat that used to be a paragraph now rides on a hover/focus
// ⓘ … so the flat surface is numbers and the nuance is one hover away."* Each
// key here is a live U-10 trigger whose body lives in pop-keys.js — a
// registered key with no trigger in the markup is a dead claim, not a feature.
function whyq(key, aria) {
  return (
    '<button type="button" class="whyq" data-action="pop"'
    + ' data-pop="' + escapeHtml(key) + '"'
    + ' aria-label="' + escapeHtml(aria) + '" aria-expanded="false">ⓘ</button>'
  );
}

// ── 1 · THE FOUR SEGMENTS ───────────────────────────────────────────────────
// EXPLORE-REFINED.html:402-408 (two segments in the artifact); S9 §2.1 grows
// the row to four — Investigations · Compare · Audience · Report. The
// artifact's `.xtabs`/`.tab`/`.pill` names are NOT taken: `.tab` is a
// RESERVED U-03 chrome hook (manifest §2/§3) and `.pill` is far too generic
// to claim.
//
// ── OWNER RULING 10.6a (2026-08-27) · THE ROW BECAME A RAIL ────────────────
// docs/handoffs/HANDOFF-INTERNAL-ALPHA-20260827.md §10.6a: the four-segment
// row left the vertical stack and is now a slim vertical glass icon rail on
// Explore's own left edge (20-explore.css), mirroring the Settings rail's
// idiom (screens/settings/rail.js) rather than the artifact's horizontal
// trough. NOTHING BELOW THIS COMMENT CHANGED SHAPE FOR IT: the markup this
// function emits — `.xseg-wrap` nav, `.xcap` glass capsule, `.xseg` group,
// `.xseg-tab` buttons, `.xseg-pill` indicator, the disabled-seat contract —
// is byte-identical to before the ruling. Only three things moved:
//   · the AXIS the liquid engine travels on (`axis: 'y'`, the registration
//     below — the same one-word flip screens/settings/rail.js's own
//     registration already uses for its vertical rail);
//   · 20-explore.css's geometry, which now lays the row out as a column and
//     positions it beside the segment body instead of above it;
//   · each tab now carries a REGISTRY-DERIVED icon (families.js `SEGMENTS[]
//     .icon`, resolved through icons.js's `icon()` below) — see the two
//     follow-up amendments immediately below for what "plus a label" became.
//
// ── OWNER AMENDMENT (2026-08-27) · ICON-ONLY, ALWAYS ───────────────────────
// Verbatim: "that side bar is way too fat. it should be just icons, no need
// for text aswell. it should be slim and short with just the icons." The
// `.xseg-label` span 10.6a described above (visible text that CSS could hide
// at a narrow width/height) is DELETED from the markup entirely — there is no
// width/height at which a label paints any more, so the media-query collapse
// this comment used to point at is gone too (20-explore.css). The accessible
// name is unaffected: `aria-label` + `title` stay unconditional on every
// seat (I-3), the disabled seat's `title` stays its typed reason, so the
// control announces and hovers identically to before — only the always-drawn
// text glyph is gone.
//
// ── OWNER AMENDMENT (2026-08-27) · ONE FIXED HOME, NOT FOUR ────────────────
// Verbatim (from screenshots of all four segments): "position constantly
// moves. this looks bad. keep always center left aligned." Each segment used
// to hand the rail a DIFFERENT layout box — Investigations stretched it the
// full bounded-pane height and centred it there, the other three left it
// sticky-and-intrinsic inside whatever the segment's own (variable-height,
// scrolling) content column resolved to — so the rail visibly relocated on
// every segment switch, and a short segment (Report) could even overflow its
// own box (the flat-white screenshot bleeding past the pane's top edge).
//
// `renderSegments()`'s OWN markup is still unchanged by this: `.xseg-wrap` is
// still the `<nav>`, `.xcap` is still the glass capsule inside it. What
// changed is 20-explore.css's geometry, in one unconditional rule with no
// `[data-explore-seg="…"]` scoping at all: `.xseg-wrap` becomes a zero-visual
// FLEX SPACER (it only reserves the rail's own horizontal track in the row so
// `.expl-main`'s content never slides under what it used to make room for),
// and `.xcap` — its child — is lifted out of that flow entirely with
// `position: fixed`, anchored to the LEFT edge of the Explore content area and
// vertically centred in the viewport band below chrome. A `position: fixed`
// box is computed from the viewport, not from any segment's own scroll state
// or content height, so its resolved box is the same rectangle on Compare,
// Audience, Report and Investigations alike, and it does not move as the
// segment's own content scrolls underneath it. See 20-explore.css §1 for the
// formula and the containment reasoning.
//
// The sliding pill is still driven by `data-seg-index` on the container
// rather than a DOM measurement (D-U50-1); `data-seg-count` keeps the
// fallback's row math in step with `SEGMENTS.length` however many seats it
// grows to.

// ── U6.6 · THE SAME MATERIAL AND THE SAME MOTION VOCABULARY AS ITS SIBLINGS ─
// Owner directive 2026-08-23: the segmented sub-navs are navigation, so they
// carry the liquid-glass material. Ruling 10.6a's rail keeps that material
// (`.xcap lg lg--chrome`) — a rail is still navigation, and "liquid glass
// stays" is the ruling's own instruction — it is simply reoriented, the same
// way Settings' rail already carries the material on the VERTICAL axis
// (`.sn-rail.lg`, 96-glass.css).
//
// WHAT THE MATERIAL WRAPPING PROVIDES, UNCHANGED BY THE AXIS FLIP:
//   · the trough is wrapped in the shared `.xcap` glass capsule (structure and
//     the `role`-safety reasoning: screens/music/view.js's `_subnav()`);
//   · `.xseg-pill` — which U6.2 already calls "the segment family's own liquid
//     indicator" (96-glass.css) — is the ENGINE'S indicator rather than a
//     CSS-transform pill, by registering it as this tablist's `indicatorClass`.
//     The element, its class, its `aria-hidden` and its U6.2 material are all
//     unchanged; only the axis the engine travels it on changed. Its
//     declarative `data-seg-index` travel stays in 20-explore.css as the no-JS
//     fallback, exactly as `#tabs`'s pre-U6.1 selected-background rule does —
//     now expressed as `translateY` steps instead of `translateX` ones.
//
// THE ATTRIBUTE PAIR. This control is `role="group"` with `aria-pressed`
// buttons, not a tablist — a deliberate U-50 decision (`.tab` is a reserved
// chrome hook), unaffected by the rail. The engine is written against a SPEC,
// so it takes aria-pressed/"true" and `.xseg-tab` as overrides; no ARIA is
// bent to fit it.
registerTablist({
  id: 'explore-segments',
  selector: '.expl-chassis .xseg',
  // Audit batch 1, Low advisory (a): excludes the disabled seats
  // (`.xseg-tab.off`, Compare/Report) from the tablist's own item query — a
  // disabled seat carries no `data-action` and is never reachable via the
  // engine's own selection path, so counting it as a candidate item only let
  // it arm the liquid indicator on a stray click/keyboard event that could
  // never actually select it. `:not(.off)` matches `.xseg-tab.off`'s own
  // class, kept in step with renderSegments' `off` class below.
  itemSelector: '.xseg-tab:not(.off)',
  currentAttr: 'aria-pressed',
  currentValue: 'true',
  indicatorClass: 'xseg-pill',
  // 2026-09-24 optimize-16 (U5 item 52) — back to LEFT-to-RIGHT. The
  // vertical rail read as a second copy of the app's own left icon rail, so
  // the same four seats now sit in one compact horizontal row above the
  // segment body (20-explore.css §1), and the question bar is the first large
  // thing on the page. Only the axis flips back; the item selector, the
  // current attr/value and the indicator class are unchanged.
  axis: 'x',
});

/**
 * renderSegments(seg, seats) — the segment rail (owner ruling 10.6a).
 *
 * S9 · U10 — `seats` DEFAULTS TO `SEGMENTS` AND IS A TEST SEAM, NOT A FEATURE.
 * No production call site passes it, and none should: the row's membership is
 * families.js's to decide. It exists because U10 built the LAST disabled seat
 * (Report), which left the disabled-seat contract below — present, keyboard
 * reachable, announceable, and carrying NO `data-action` so a dead click is
 * structurally impossible — with no instance in the product to test it
 * against. The alternatives were to delete that coverage or to keep an unbuilt
 * surface around for a test's benefit; a defaulted parameter costs neither.
 *
 * 10.6a, amended (2026-08-27) — EVERY seat's `<button>` carries BOTH
 * `aria-label` and `title`, unconditionally, set to the seat's own label (the
 * disabled seat's `title` stays its typed REASON, as it always was — a reason
 * is more useful on hover than a repeat of the label). The 2026-08-27
 * icon-only amendment (§1 above) removed the visible `.xseg-label` span
 * altogether — there is no width/height at which it paints — so there is no
 * longer a labelled state to compare against; I-3 (never icon-only with no
 * accessible name) is what the unconditional pair still satisfies.
 */
export function renderSegments(seg, seats = SEGMENTS) {
  const list = Array.isArray(seats) && seats.length ? seats : SEGMENTS;
  const enabledIds = list.filter((s) => !s.disabled).map((s) => s.id);
  const fallback = enabledIds.indexOf(DEFAULT_SEGMENT) >= 0 ? DEFAULT_SEGMENT : (enabledIds[0] || '');
  const active = enabledIds.indexOf(seg) >= 0 ? seg : fallback;
  const idx = list.findIndex((s) => s.id === active);
  const tabs = list.map((s) => {
    // 10.6a — the glyph itself is REGISTRY-DERIVED (families.js `SEGMENTS[]
    // .icon` names an icons.js `PATHS` entry); a seat with no `icon` (only
    // ever a synthetic test seat — every production SEGMENTS entry carries
    // one) simply draws no glyph rather than a broken one, since `icon()`
    // returns '' for an unknown/absent name.
    const glyph = s.icon ? icon(s.icon, { size: 18, className: 'xseg-ic' }) : '';
    if (s.disabled) {
      // S9 §2.1 — present, not hidden: the seat renders in its reading-order
      // slot, keyboard-reachable (`aria-disabled`, not native `disabled`),
      // and carries NO `data-action` at all — a click resolves to no handler
      // (dispatch finds nothing to bubble to), the same structural
      // dead-click-proofing `.cnxb .seg button.off` uses (20-connections.css)
      // rather than a handler-side guard that could rot.
      //
      // Audit batch 1, Low advisory (b), and a correction to this comment's
      // own former claim: `aria-disabled` alone states STATE, not a REASON —
      // it does not cause the `title` text to be announced (a `title`
      // tooltip is pointer/sighted-only and is not read by most screen
      // readers on focus). The reason is made genuinely announceable the
      // same way components/dropdown.js:238-243's disabled-row pattern makes
      // its own reason announceable: a real text node the control's
      // `aria-describedby` points at. Unlike that pattern's visible
      // `.sa-dd-reason` (a dropdown row has room to show the reason inline),
      // a segmented tab does not, so the text rides in the global `.sr-only`
      // utility (00-base.css) — present to assistive tech, absent from the
      // visual row. `title` is kept alongside it for a pointer/sighted hover.
      const reasonId = 'xseg-off-reason-' + s.id;
      return (
        '<button type="button" class="xseg-tab off" aria-pressed="false"'
        + ' aria-disabled="true" aria-describedby="' + escapeHtml(reasonId) + '"'
        + ' aria-label="' + escapeHtml(s.label) + '"'
        + ' title="' + escapeHtml(s.reason || 'Not built yet.') + '">'
        + glyph
        + '<span id="' + escapeHtml(reasonId) + '" class="sr-only">'
        + escapeHtml(s.reason || 'Not built yet.') + '</span>'
        + '</button>'
      );
    }
    // OWNER AMENDMENT (2026-08-27, verbatim: "it should be just icons, no need
    // for text aswell") — the visible `.xseg-label` span is GONE, for every
    // seat, at every width/height: there is no longer a wide-rail state that
    // shows it. The accessible name does not thin out with it — `aria-label`
    // (screen readers) and `title` (pointer/sighted hover) are the SAME
    // unconditional pair the disabled branch above already carries, so an
    // icon-only seat and a labelled one would announce identically; there is
    // just never a labelled one to compare against any more.
    return (
      '<button type="button" class="xseg-tab' + (s.id === active ? ' on' : '') + '"'
      + ' data-action="a-seg" data-v="' + escapeHtml(s.id) + '"'
      + ' aria-pressed="' + (s.id === active ? 'true' : 'false') + '"'
      + ' aria-label="' + escapeHtml(s.label) + '" title="' + escapeHtml(s.label) + '">'
      + glyph
      + '</button>'
    );
  }).join('');
  return (
    '<nav class="xseg-wrap" aria-label="Explore segments">'
    + '<div class="xcap lg lg--chrome" data-glass><div class="lg__content">'
    + '<div class="xseg" data-seg-index="' + idx + '" data-seg-count="' + list.length + '" role="group"' + liquidReadyAttr() + '>'
    + tabs + '<span class="xseg-pill" aria-hidden="true"></span>'
    + '</div></div></div></nav>'
  );
}

// ── 2 · THE SENTENCE ────────────────────────────────────────────────────────
// EXPLORE-REFINED.html:542-552 `sentence(inv, chips)`.

/**
 * The question sentence. `chips:true` renders each dimension as an editable
 * word chip; `chips:false` renders it as the menu's read-only `.xq-dim`.
 *
 * A slot whose value is not selectable renders a labelled `.gap-mark` (A230)
 * instead of a word — "knowably absent, and knows why," in the app's own
 * house idiom. There is no path here that prints a placeholder noun.
 */
export function sentence(inv, params, { chips = false, openParam = null, songs = [], releases = [], artist = null } = {}) {
  if (!inv) return '';
  const values = (params && params[inv.id]) || {};
  // 2026-09-27 optimize-16 w2c (§5.6 third person): "lift my streams" reads
  // "lift Elias Thorne’s streams"; a later "my" reads "their". No artist name →
  // the template is left as written, never guessed.
  let mine = 0;
  const person = (t) => (artist
    ? String(t).replace(/\b[Mm]y\b/g, () => (mine++ === 0 ? String(artist) + '’s' : 'their'))
    : t);
  return inv.tpl.map((part) => {
    if (typeof part === 'string') {
      const w = inv.id === 'geo' ? part.replace('listeners come', `${geoQuestionUnit(songs, values.song)} come`) : part;
      return pr(person(w));
    }
    const value = values[part.p];
    const label = paramLabel(inv.id, part.p, value, { songs, releases });
    if (label === null) {
      // S9 · U5 (live-QA 1) — TWO DIFFERENT ABSENCES, TOLD APART BY COUNTING.
      //
      // `label === null` means this slot holds no VALUE. That happens for two
      // unrelated reasons and the old copy printed the same sentence for
      // both: (a) nothing in this dimension can be selected at all (geo, with
      // no collector), and (b) real options exist and none has been chosen
      // yet (lift, with six dated releases). Saying "nothing selectable" over
      // six selectable releases is a false claim about the build, so the
      // enabled options are COUNTED here rather than assumed from `pending`.
      const selectable = paramOptions(inv.id, part.p, { songs, releases })
        .filter((o) => !o.disabled).length;
      const why = selectable > 0
        ? selectable + ' ' + (selectable === 1 ? 'option is' : 'options are')
          + ' selectable — pick one to ask the question. It is never chosen for you: '
          + 'answering for one that was not asked about would answer a different question.'
        : (inv.pending
          ? 'No collector captures this dimension yet, so no option can be selected.'
          : 'No option is selectable for this dimension in this build.');
      // A230 — `absentInline()` renders a BARE em-dash with the reason only
      // in a `title` attribute: invisible in the sentence, and (mid-sentence,
      // wearing a caret) indistinguishable from a broken control rather than
      // a stated absence. This slot needs a labelled placeholder — the same
      // `.gap-mark` idiom the rest of the app already uses WITH a visible
      // word when one is available (content/library/view.js's
      // `engagementCell`: "an explained absence looks different from a bare
      // dash, so the reader can tell 'we know why this is missing' from
      // 'something failed to render'"), not the shared inline component's
      // dash-only fallback.
      // The noun comes from the registry entry that owns the dimension
      // (`CHIPS[family][param].gapNoun`), never from a switch here. A closed-
      // set param always carries a default value and so never reaches this
      // branch; if one somehow does, "nothing selectable" is still the honest
      // fallback because a closed set with no label has no option to name.
      const chipDef = (CHIPS[inv.id] && CHIPS[inv.id][part.p]) || null;
      const gapLabel = (chipDef && chipDef.gapNoun) || 'nothing selectable';
      const inline = '<span class="gap-mark" title="' + escapeHtml(why) + '">◇ '
        + escapeHtml(gapLabel) + '</span>';
      if (!chips) return inline;
      // Still a control: the popover it opens states the case in full.
      return (
        '<span class="xq-slot">'
        + '<button type="button" class="chp chp--word xq-word-absent" data-action="chip"'
        + ' data-param="' + escapeHtml(part.p) + '" aria-haspopup="listbox"'
        + ' aria-expanded="' + (openParam === part.p ? 'true' : 'false') + '">'
        + inline + '<span class="chp__car" aria-hidden="true">▾</span></button>'
        + '</span>'
      );
    }
    if (!chips) return '<span class="xq-dim">' + escapeHtml(label) + '</span>';
    return (
      '<span class="xq-slot">'
      + wordChip({
        label,
        action: 'chip',
        data: { param: part.p },
        expanded: openParam === part.p,
      })
      + '</span>'
    );
  }).join('');
}

// ── 3 · THE CHIP POPOVER ────────────────────────────────────────────────────
// EXPLORE-REFINED.html:563-575 `chipPop()`. STRUCTURE IS THE ARTIFACT'S: the
// popover is a SIBLING of `.xq-field` inside `.xq-bar`, exactly as `#chippop`
// sits beside `#qfield` inside `#qbar` at :412-416. It is emitted by
// renderQuestionBar, never nested in a `.xq-slot` — nesting it inside the
// field (which carries `data-action="toggle-menu"`, as :412 draws) made every
// click on a DISABLED option row, on `.xq-popfoot`, and on the `noData` block
// bubble to `closest('[data-action]')` and re-open the family menu, because
// U-12's `selectChip` emits a disabled row as an inert element with no action
// of its own. Siblinghood removes the bubble path at the source.
//
// Only the ANCHORING is deviated (D-U50-1, unchanged in kind): the artifact
// measures the chip's bounding rect and writes `left`/`top` in px; a pure
// string renderer cannot and must not read the DOM, so the popover is
// CSS-anchored under the field's left edge instead of under the chip's.

export function renderChipPop(familyId, param, value, { songs = [], releases = [] } = {}) {
  const opts = paramOptions(familyId, param, { songs, releases });
  const body = opts.length
    ? chipRow(
      opts.map((o) => selectChip({
        label: o.label,
        form: 'row',
        on: o.v === value,
        disabled: o.disabled,
        reason: o.reason,
        note: o.note,
        action: 'chipset',
        data: { param, v: String(o.v) },
      })),
      { className: 'xq-chippop-list', role: 'listbox', ariaLabel: 'Options for this dimension' },
    )
    // §4 D-07 — the one param with no option list at all. This is the shared
    // absent block, not an empty menu: the surface says what is missing and
    // why, in U-09's own words-not-a-blank form.
    : noData(
      'No option can be selected for this dimension.',
      'Nothing in this build captures the values this dimension ranges over, '
        + 'so the list is empty rather than showing options that cannot be chosen.',
    );
  // §4 D-07's verdict is "every cfg option disabled carrying its own reason" —
  // each row carries its own note (chips.js enforces that), and this footer
  // carries the ONE reason all of them share, so the popover never leaves the
  // reader to infer the pattern from N identical notes. It appears only when
  // nothing at all can be chosen; a list with a live option needs no such
  // sentence.
  const nothingSelectable = !opts.length || opts.every((o) => o.disabled);
  const foot = nothingSelectable
    ? '<div class="xq-popfoot">awaiting collector'
      + whyq('xp:chassis:awaiting-collector', 'Why no option can be selected here')
      + '</div>'
    : '';
  return '<div class="xq-chippop" role="presentation">' + body + foot + '</div>';
}

// ── 4 · THE FAMILY MENU ─────────────────────────────────────────────────────
// EXPLORE-REFINED.html:544-556 `renderQ()`. Four parts per row (kicker,
// question, subtitle, state badge) plus the computed footer.
//
// S9 · U2 — GROUPED BY DOMAIN (§2.7's "family menu at 10"), and the grouping
// is REGISTRY-DERIVED, never hand-listed here: `families.js`'s `INV[].group`
// + `GROUP_ORDER`/`GROUP_LABELS` are the only source of which family sits
// under which mono header. Adding a family to `INV` with a `group` already
// in `GROUP_ORDER` (the U3/U4 roster — lift/surges/geo/milestones under
// `streaming`, trajectories under `social`, pitching under `pitching`) makes
// it appear in its section with ZERO edits to this function. A `group` not
// yet in `GROUP_ORDER` still renders — under its own id-named header, loud
// rather than silently dropped — so a registry mistake shows up as an ugly
// header, not a missing family.

function _familyRow(i, cur, params, songs, releases) {
  const on = i.id === cur;
  const n = variantCount(i, { songs, releases });
  // EXPLORE-REFINED.html:558 — TWO badge states and only two:
  // `i.pending ? 'AWAITING COLLECTOR' : variantCount(i)+' VARIANTS'`. An
  // earlier draft added a third `NO SELECTABLE OPTION` branch for a
  // non-pending family whose every option is disabled; that state is not in
  // the contract, so it is gone and the count prints as drawn (see D-U50-3).
  // S9 · U5 (live-QA verify) — THE BADGE IS PRESENCE-DERIVED, NOT DECLARED.
  //
  // `i.pending` is a REGISTRY flag: it says "this family's dimension is fed by
  // a collector that may not have run", which is a fact about the build and
  // the same for every artist. "AWAITING COLLECTOR" is a claim about THIS
  // WORKSPACE, and printing it over an artist whose captures do exist would
  // be exactly the stale copy this redesign is removing. So the flag now only
  // SELECTS the vocabulary; the live option count decides which word is true.
  // A pending family with at least one selectable option prints its real
  // variant count like any other.
  const badge = (i.pending && n === 0)
    ? '<span class="xq-state pend">Awaiting collector</span>'
    : '<span class="xq-state">' + n + (n === 1 ? ' variant' : ' variants') + '</span>'; // 1.6 W3 (B8): sentence case
  return (
    '<button type="button" class="xq-opt' + (on ? ' on' : '') + '"'
    + ' data-action="pick" data-id="' + escapeHtml(i.id) + '"'
    + ' role="option" aria-selected="' + (on ? 'true' : 'false') + '">'
    + '<span class="xq-k">' + escapeHtml(i.k) + '</span>'
    + '<span class="xq-q">' + sentence(i, params, { chips: false, songs, releases }) + '</span>'
    + '<span class="xq-s">' + escapeHtml(i.s) + '</span>'
    + badge
    + '</button>'
  );
}

function _groupedFamilyRows(cur, params, songs, releases, registry) {
  const byGroup = new Map();
  for (const i of registry) {
    const g = i.group || i.id;
    if (!byGroup.has(g)) byGroup.set(g, []);
    byGroup.get(g).push(i);
  }
  const order = GROUP_ORDER.filter((g) => byGroup.has(g))
    .concat(Array.from(byGroup.keys()).filter((g) => GROUP_ORDER.indexOf(g) < 0));
  return order.map((g) => {
    const label = GROUP_LABELS[g] || g;
    const items = byGroup.get(g).map((i) => _familyRow(i, cur, params, songs, releases)).join('');
    return '<div class="xq-mgrp" role="presentation">' + escapeHtml(label) + '</div>' + items;
  }).join('');
}

// `registry` defaults to the live `INV` — every production call site omits it
// and gets exactly today's behaviour, byte-identical to before this param
// existed. It exists ONLY so a test can prove the "add a family, edit zero
// menu code" claim by driving THIS function with an augmented array, rather
// than re-implementing its grouping logic in a test double (INV itself stays
// frozen/import-time-pure — see families.js's header — so this is the one
// legitimate seam for exercising the grouping against a registry INV cannot
// safely be mutated into for a test).
// 2026-09-24 optimize-16 (U17) — the default registry is now the OFFERED
// families only: a retired (merged) family is not something the menu offers,
// though a saved question or deep link naming it still resolves.
export function renderFamilyMenu(cur, params, { open = false, songs = [], releases = [], registry = offeredFamilies() } = {}) {
  const rows = _groupedFamilyRows(cur, params, songs, releases, registry);
  // THE LIVE CLAIM. Computed from the registry on every render — never typed.
  const total = askableQuestions({ songs, releases });
  // U17: plainer — the count stays computed, the jargon goes.
  const foot = '<div class="xq-mfoot"><b>' + total + ' questions you can ask right now.</b>'
    + ' Change any blue word to ask a different one. '
    + whyq('xp:chassis:variants', 'How this count is computed') + '</div>';
  // GLASS (S9 §"LIQUID GLASS + design conformance") — the family menu is an
  // overlay-tier popover (absolute, `role="listbox"`, opens/closes over the
  // canvas beneath it), the same tier every other dropdown/popover in the app
  // carries (`components/dropdown.js`'s `.pop`/`.lg--overlay`, 96-glass.css).
  // It was plain `--sf-overlay` with no material at all; `lg lg--overlay
  // data-glass` plus the `.lg__content` wrapper `mountGlass` (glass.js)
  // expects is the same three-token contract `.xcap` above already uses for
  // the segment row — accent chrome, never a content plane (this list is
  // navigation: it switches which question is asked, same register as the
  // segment row it lives beneath).
  // S9 · U5 (live-QA 2) — THE ROWS SCROLL; THE FOOTER DOES NOT.
  //
  // At ten families the list runs four group headers and ten rows, and the
  // menu ran off the bottom of the viewport with no scroll affordance — which
  // put the COMPUTED askable-questions claim below the fold, i.e. the one
  // element in this popover that has to be seen for the count to mean
  // anything. Capping the whole menu would have hidden it just as thoroughly,
  // so the ROW REGION gets the cap and the overflow and the footer stays
  // pinned beneath it, the same head/scroll/foot split components/dropdown.js
  // uses for a long option list. The glass mount is untouched: the scroller
  // is INSIDE `.lg__content`, so every material layer still paints behind the
  // whole popover rather than being clipped to the rows.
  return (
    '<div class="xq-menu' + (open ? ' open' : '') + ' lg lg--overlay" data-glass role="listbox"'
    + ' aria-label="Change the question"' + (open ? '' : ' hidden') + '>'
    + '<div class="lg__content">'
    + '<div class="xq-mscroll" data-scroll-preserve="explore-family-menu">' + rows + '</div>'
    + foot + '</div></div>'
  );
}

// ── 5 · THE QUESTION BAR ────────────────────────────────────────────────────
// EXPLORE-REFINED.html:410-421.

const SPARK_SVG = '<svg class="xq-spark" width="17" height="17" viewBox="0 0 24 24" fill="currentColor"'
  + ' aria-hidden="true" focusable="false"><path d="M12 2l1.8 6.2L20 10l-6.2 1.8L12 18l-1.8-6.2L4 10l6.2-1.8L12 2z'
  + 'M19 15l.9 3.1L23 19l-3.1.9L19 23l-.9-3.1L15 19l3.1-.9L19 15z"/></svg>';

export function renderQuestionBar(cur, params, { menuOpen = false, openParam = null, songs = [], releases = [], artist = null } = {}) {
  const inv = familyById(cur);
  if (!inv) return '';
  const values = (params && params[inv.id]) || {};
  return (
    '<div class="xq-bar' + (menuOpen ? ' open' : '') + '">'
    // THE WHOLE FIELD IS THE TARGET, exactly as EXPLORE-REFINED.html:412 draws
    // it (`<div id="qfield" data-action="toggle-menu">`) — clicking anywhere in
    // the bar that is not itself a control opens the family menu. The caret
    // stays a REAL `<button>` carrying the same action, because the artifact's
    // `div[role=button][tabindex=0]` relies on its own keydown shim and this
    // renderer has no generic Enter-on-role=button handler: the div is the
    // pointer-only convenience layer, the button is the keyboard/AT control,
    // and both dispatch one identical action. (Nesting the word chips inside a
    // real <button> is invalid HTML, which is why the field cannot simply be
    // one.)
    //
    // D-U50-4 (recorded): the artifact's `tabindex="0" role="button"
    // aria-haspopup="true" aria-label="Change the question"` on the field are
    // NOT ported. `role="button"` with no Enter/Space keydown shim is an AT
    // promise this renderer cannot keep, and a focusable ancestor wrapping N
    // focusable word chips doubles every tab stop. Those four attributes live
    // on `.xq-caret` instead, which is a real button — so the keyboard path,
    // the AT name, and the Escape focus return all target one element that
    // actually behaves like a button.
    + '<div class="xq-field" data-action="toggle-menu">'
    + SPARK_SVG
    + '<span class="xq-text">' + sentence(inv, params, { chips: true, openParam, songs, releases, artist }) + '</span>'
    + whyq('xp:chassis:grammar', 'How the question bar works')
    + '<button type="button" class="xq-caret" data-action="toggle-menu"'
    + ' aria-haspopup="listbox" aria-expanded="' + (menuOpen ? 'true' : 'false') + '"'
    + ' aria-label="Change the question">▾</button>'
    + '</div>'
    // `#qmenu` then `#chippop`, both siblings of the field — EXPLORE-REFINED.html:415-416.
    + renderFamilyMenu(cur, params, { open: menuOpen, songs, releases })
    + (openParam ? renderChipPop(inv.id, openParam, values[openParam], { songs, releases }) : '')
    + '</div>'
  );
}

// ── 6 · THE SCOPE ROW ───────────────────────────────────────────────────────
// EXPLORE-REFINED.html:596-613 `renderScopes()`. Three scopes: artist, period,
// platform logos. The row states the scope and nothing else — the artifact's
// own comment records that its trailing "Save investigation" pill was removed
// because it carried no handler and duplicated the evidence pane's button.
//
// DATA (map §U-50): artist ← `window.api.v2.workspace.load`; the connected
// platform set ← `window.api.accounts.list`. The family's declared platform
// list is INTERSECTED with what the workspace actually has, so a logo is never
// a claim about a connection that does not exist.

function avatarInitials(name) {
  const parts = String(name || '').trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return null;
  return parts.slice(0, 2).map((p) => p[0].toUpperCase()).join('');
}

export function renderScopes(cur, params, scope, opts = {}) {
  const artistName = scope && scope.artistName ? scope.artistName : null;
  const initials = avatarInitials(artistName);
  const artistScope = artistName
    ? '<span class="xscope">'
      + (initials ? '<span class="xscope-av" aria-hidden="true">' + escapeHtml(initials) + '</span>' : '')
      + '<b>' + escapeHtml(artistName) + '</b></span>'
    : '<span class="xscope">' + absentInline('no active artist', 'No workspace is selected, so this analysis has no scope.') + '</span>';

  // Fix-loop A (2026-09-24 optimize-16): a family whose window is only known
  // once its read lands (drivers) passes it in — "window unknown" is only
  // printed when no window is actually known.
  const per = (opts && typeof opts.period === 'string' && opts.period) || periodLabel(cur, params);
  const periodScope = per
    ? '<span class="xscope">' + escapeHtml(per) + '</span>'
    : '<span class="xscope">'
      + absentInline('window unknown', 'This family reads whatever captures exist; no window has been captured for it, so none is stated.')
      + '</span>';

  const declared = (opts && Array.isArray(opts.platforms) && opts.platforms.length) ? opts.platforms : (FAMILY_PLATFORMS[cur] || []);
  const connected = scope && Array.isArray(scope.basePlatforms) ? scope.basePlatforms : null;
  let logoScope;
  if (connected === null) {
    logoScope = '<span class="xscope">'
      + absentInline('connections unread', 'The account list has not been read, so the platforms this reads from cannot be stated.')
      + '</span>';
  } else {
    const shown = declared.filter((p) => connected.indexOf(p) >= 0);
    logoScope = shown.length
      ? '<span class="xscope"><span class="xscope-logos">'
        + shown.map((k) => platformGlyph(k, 13)).join('')
        + '</span></span>'
      : '<span class="xscope">'
        + absentInline('no connected source', 'None of the platforms this family reads is connected in this workspace.')
        + '</span>';
  }

  // The row's own ⓘ: what "scope" means here, and why a platform mark appears
  // for one workspace and not another (pop-keys.js `xp:chassis:scope`).
  return '<div class="xscopes">' + artistScope + periodScope + logoScope
    + whyq('xp:chassis:scope', 'What this analysis is scoped to') + '</div>';
}

// ── 7 · THE WHOLE INVESTIGATIONS CHROME ─────────────────────────────────────

export function renderQuestionChrome(cur, params, scope, opts = {}) {
  return (
    '<div class="xq-wrap">'
    + renderQuestionBar(cur, params, opts)
    + renderScopes(cur, params, scope)
    + '</div>'
  );
}

/** The `CHIPS` registry is re-exported so a family module needs one import. */
export { CHIPS };
