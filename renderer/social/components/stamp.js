// components/stamp.js — THE STAMP SET. THREE VARIANTS, ONE IDEA.
//
// Unit U-12 (overnight renderer port, W0-B). Contract: the cross-mockup census
// at `a5dec7876cae1a80e.md` §5(iii), re-read against the artifacts:
//   TODAY-REFINED.html:303-307    `.wstamp` / `button.wstamp` / `.wstamp .i`
//   TODAY-REFINED.html:6809-6839  `wheadHTML()` — the stamp, and the B6 cluster
//   TODAY-REFINED.html:288-289    `.wsrc` — the source chip, hover-only
//   EXPLORE-REFINED.html:292      `.stamp` (section-level "as of")
//   SETTINGS-REFINED.html:138-139 `#stamp`, via `head(title, sub, stamp, tip)`
//   CONNECTIONS-REFINED.html:145  `.ghead .gstamp`
//   CONNECTIONS-REFINED.html:960-975 `oldestOf()` / `stampOf()` — THE HONEST
//                                 AGGREGATE RULE
//   CONNECTIONS-REFINED.html:315-322, 918-925  `.dverb` / `.dstate`
//   SETTINGS-REFINED.html:386-397 `GLYPH` — six shapes, six meanings
//   SETTINGS-REFINED.html:303, `panel({src})`  `.srcnote`
//
// THE ONE IDEA. A stamp is the surface's answer to "how old is this, and how do
// you know". Three mockups grew three unshared implementations of it, and the
// third one — CONNECTIONS' — carries a rule the other two do not state and
// cannot be allowed to lose:
//
//   THE FRESHNESS OF A GROUP IS ITS OLDEST CONTRIBUTING CAPTURE, NOT ITS NEWEST.
//
// A group stamp that reported the newest would let one fresh account speak for
// eleven stale ones. `oldestOf` is therefore the load-bearing export of this
// file, and it is the one thing a screen may never re-derive.
//
// THE RULES THAT DECIDE EVERY LINE BELOW
//
//   L2   NO SYNTHESIS. No stamp invents a date. An absent capture date prints
//        U-08's `NOT_A_CAPTURE` — "local · not a capture" — and never today's
//        wall clock, which is not a capture date and never was.
//   A29  EVERY DATE IS UNBREAKABLE. A date run goes through U-08's `nw()`
//        (escape → non-breaking, ISO register preserved — a stamp is where the
//        ISO spelling belongs); prose goes through `pr()`. No path here emits
//        an un-wrapped date.
//   B6   ONE RIGHT-SIDE HEADER CLUSTER, IN A DEFINED ORDER. `headCluster()` is
//        the only way to build it, so a card cannot grow a second one.
//   —    DELEGATED EVENTS ONLY. `data-action="pop"` for the ⓘ; never `on*`.
//
// Pure string rendering. No DOM, no `await`, no `window.api`, no wall clock, no
// import-time side effect.

import { escapeHtml } from '../lib.js';
// 1.9 Plan D, Task 13: the stamp's ⓘ and the +N overflow are press-only
// popover triggers (ruling R68): a press, Enter, Space or I, never a hover.
import { popPressAttrs } from './kit/source-card.js';
import { pr, nw } from '../adapters/_shared/format.js';
import { stampText, toIsoDate, dnum, NOT_A_CAPTURE } from '../adapters/_shared/dataset-clock.js';

// ── the three variants ──────────────────────────────────────────────────────

/**
 * THE THREE. `.length === 3` is the density gate.
 *
 *   widget   TODAY's `.wstamp`. Mono 9px uppercase, ONE fixed format
 *            `as of <utc date>`, in ONE corner of every widget, driven by
 *            `def.stamp`. Grows an ⓘ when the widget has a method note.
 *   section  EXPLORE's `.stamp` and SETTINGS' `#stamp` — the section/panel
 *            level "as of".
 *   group    CONNECTIONS' `.gstamp` — the aggregate, computed by `oldestOf`.
 */
export const STAMP_VARIANTS = Object.freeze(['widget', 'section', 'group']);

/**
 * The four disposition tones this file knows how to PAINT.
 *
 * The verbs' definitions, and the decision about which one a connection is in,
 * belong to the disposition engine (U-61) and are deliberately not here — this
 * module owns the mark, not the meaning. Listed so a fifth tone is a conscious
 * addition rather than an unstyled class that renders as an unmarked pill.
 * CONNECTIONS-REFINED.html:316-321.
 */
export const DISPOSITION_TONES = Object.freeze(['recapture', 'reauthenticate', 'repair', 'retire']);

/**
 * SETTINGS' GLYPH set — six shapes, six meanings, SETTINGS-REFINED.html:386-393
 * verbatim. Each entry is `[key, glyph, reading]`.
 *
 * The third field is THE READING, and it is what the legend prints AND what the
 * mark says on hover, so the two can never drift apart and no internal key name
 * ("na", "pend") ever reaches the surface. No shape is reused, and nothing here
 * is distinguished by colour alone.
 */
export const GLYPH_MARKS = Object.freeze({
  on: Object.freeze(['on', '●', 'set — a stored value']),
  off: Object.freeze(['off', '○', 'off — explicitly']),
  unset: Object.freeze(['unset', '◌', 'never configured']),
  na: Object.freeze(['na', '—', 'not applicable here']),
  pend: Object.freeze(['pend', '◆', 'decision pending']),
  bad: Object.freeze(['bad', '▲', 'broken']),
});

/** The six keys, in the artifact's own order — the legend's order. */
export const GLYPH_KEYS = Object.freeze(Object.keys(GLYPH_MARKS));

/**
 * The legacy class names this file replaces, mapped to what they became.
 * Same contract as `CHIP_LEGACY_ALIASES`: these strings live here and in
 * `11-chips.css`'s alias block and nowhere else in the tree.
 *
 * `.g` IS DELIBERATELY ABSENT — SETTINGS' glyph mark class collides with 23
 * existing declarations of `.g` in this tree (and with U-10's `#pop .pl .g`),
 * so it is renamed rather than aliased. Manifest rule 2: a taken name is not
 * overloaded.
 */
export const STAMP_LEGACY_ALIASES = Object.freeze({
  wstamp: 'stm stm--widget',
  stamp: 'stm stm--section',
  gstamp: 'stm stm--group',
});

// ── internals ───────────────────────────────────────────────────────────────

function attr(name, value) {
  if (value == null || value === '') return '';
  return ' ' + name + '="' + escapeHtml(String(value)) + '"';
}

const SAFE_DATA_KEY = /^[a-z0-9-]+$/;

function dataAttrs(data) {
  if (!data || typeof data !== 'object') return '';
  let out = '';
  for (const k of Object.keys(data)) {
    if (!SAFE_DATA_KEY.test(k)) continue;
    const v = data[k];
    if (v == null) continue;
    out += ' data-' + k + '="' + escapeHtml(String(v)) + '"';
  }
  return out;
}

// ── THE ONE API ─────────────────────────────────────────────────────────────

/**
 * stamp(spec) → the HTML string for one stamp, in any of the three variants.
 *
 * spec:
 *   variant  one of STAMP_VARIANTS. Default `'section'`.
 *   iso      the surface's OWN newest capture date. Rendered through U-08's
 *            `stampText()`, so an absent one prints `NOT_A_CAPTURE` rather than
 *            a fabricated freshness claim.
 *   text     an explicit stamp string, when the surface's own words are not
 *            "as of <date>" — e.g. TODAY's tasks widget, whose content is the
 *            owner's own and for which "as of <capture date>" would be a false
 *            provenance claim. Wins over `iso`.
 *   pop      a popover key. Its presence makes the stamp a `<button>` carrying
 *            an ⓘ — the widget's method/provenance footnote, moved here rather
 *            than trimmed.
 *   ariaLabel the accessible name for that button.
 *   help     an explanation on `title`, with the `.hz` cursor (the cheaper
 *            idiom CONNECTIONS and SETTINGS use).
 *   data     `{ k: v }` → `data-k="v"`. Keys restricted to `[a-z0-9-]`.
 *
 * Returns `''` only when there is genuinely nothing to stamp AND the caller
 * asked for nothing — an absent date is a state with words, not a blank.
 */
export function stamp(spec = {}) {
  const variant = STAMP_VARIANTS.indexOf(spec.variant) >= 0 ? spec.variant : 'section';
  const text = spec.text != null && String(spec.text) !== ''
    ? String(spec.text)
    : stampText(spec.iso);
  if (!text) return '';

  const classes = ['stm', 'stm--' + variant];
  if (spec.help) classes.push('hz');
  if (spec.className) classes.push(String(spec.className));
  const cls = classes.join(' ');

  const common = attr('title', spec.help) + dataAttrs(spec.data);

  if (spec.pop) {
    return (
      '<button class="' + cls + '" type="button" data-action="pop"' +
      popPressAttrs({ pop: spec.pop }) +
      attr('aria-label', spec.ariaLabel) + common + '>' +
      nw(text) + '<span class="stm__i" aria-hidden="true">ⓘ</span></button>'
    );
  }
  return '<span class="' + cls + '"' + common + '>' + nw(text) + '</span>';
}

/**
 * widgetStamp(spec) → TODAY's `.wstamp`, one corner of every widget.
 * `wheadHTML()`'s own rule is kept: the stamp is a live `<button>` with its ⓘ
 * only when the widget HAS a method note and is on the board. In the tray it is
 * inert text, because nothing inside the dock may open a board popover.
 */
export function widgetStamp(spec = {}) {
  return stamp({ ...spec, variant: 'widget' });
}

/** sectionStamp(spec) → the section/panel level "as of". */
export function sectionStamp(spec = {}) {
  return stamp({ ...spec, variant: 'section' });
}

// ── THE HONEST AGGREGATE RULE ───────────────────────────────────────────────

/**
 * oldestOf(list, getDate) → the record with the OLDEST capture date, or `null`.
 *
 * CONNECTIONS-REFINED.html:960 verbatim in behaviour. THE OLDEST. Not the
 * newest, not the first, not the most recently touched. A group is only as
 * fresh as its stalest member, and every other reading lets one fresh account
 * speak for the ones that have gone quiet.
 *
 * `getDate` reads the ISO date off a record; the default reads
 * `last_capture_date` (the artifact's field) and falls back to `date`.
 * A record whose date is absent or unparseable is NOT eligible to be the
 * oldest — it is not a capture at all, and treating a missing date as
 * infinitely old would make "unknown" outrank "stale". It is counted in the
 * group's size and reported separately by the caller.
 *
 * Returns `null` for an empty list, a list of un-dated records, or a non-array.
 */
export function oldestOf(list, getDate) {
  if (!Array.isArray(list) || list.length === 0) return null;
  const read = typeof getDate === 'function'
    ? getDate
    : (r) => (r && (r.last_capture_date != null ? r.last_capture_date : r.date));
  let best = null;
  let bestN = null;
  for (const rec of list) {
    const iso = toIsoDate(read(rec));
    if (iso === null) continue;
    const n = dnum(iso);
    if (n === null) continue;
    if (bestN === null || n < bestN) { bestN = n; best = rec; }
  }
  return best;
}

/**
 * groupStamp(list, opts) → CONNECTIONS' `.gstamp`, computed by `oldestOf`.
 *
 * The visible form is the artifact's: `oldest <date> · <label> <N>d · <M> conns`
 * (CONNECTIONS-REFINED.html:970-974). The `title` opens with the artifact's own
 * decisive clause, verbatim, because that clause IS the rule:
 *
 *   "Freshness for this group is the OLDEST contributing capture, not the
 *    newest: …"
 *
 * opts:
 *   getDate    reads the ISO capture date off a record (see `oldestOf`).
 *   labelOf    reads a record's display name for the tail of the sentence.
 *   gapOf      reads the record's gap in days from the snapshot. Absent → the
 *              gap clause is omitted rather than computed from a wall clock.
 *   noun       what the members are called. Default `'connections'`, the
 *              artifact's own noun on the surface that draws this.
 *   unit       the compact noun in the visible run. Default `'conns'`.
 *
 * An empty group prints the artifact's own empty sentence — `no <noun> in view`
 * — not a blank and not a zero.
 */
export function groupStamp(list, opts = {}) {
  const noun = opts.noun ? String(opts.noun) : 'connections';
  const unit = opts.unit ? String(opts.unit) : 'conns';
  const rows = Array.isArray(list) ? list : [];
  const oldest = oldestOf(rows, opts.getDate);

  if (!oldest) {
    return '<span class="stm stm--group">' + pr('no ' + noun + ' in view') + '</span>';
  }

  const read = typeof opts.getDate === 'function'
    ? opts.getDate
    : (r) => (r && (r.last_capture_date != null ? r.last_capture_date : r.date));
  const iso = toIsoDate(read(oldest));
  const label = typeof opts.labelOf === 'function' ? String(opts.labelOf(oldest) || '') : '';
  const gapRaw = typeof opts.gapOf === 'function' ? opts.gapOf(oldest) : (oldest && oldest.gap_days);
  const gap = Number.isFinite(Number(gapRaw)) ? Number(gapRaw) : null;

  const tip =
    'Freshness for this group is the OLDEST contributing capture, not the newest: ' +
    (label ? label + ', ' : '') +
    'last captured ' + iso + ' UTC' +
    (gap === null ? '' : ', ' + gap + ' days before this snapshot') +
    '. ' + rows.length + ' ' + noun + ' in the group.';

  const tail =
    (label ? ' · ' + escapeHtml(label) : '') +
    (gap === null ? '' : ' ' + nw(gap + 'd')) +
    ' · ' + nw(rows.length + ' ' + unit);

  return (
    '<span class="stm stm--group hz"' + attr('title', tip) + '>' +
    'oldest <b class="stm__b">' + nw(iso) + '</b>' + tail + '</span>'
  );
}

/**
 * stampOf(list, opts) — the artifact's own name for `groupStamp`, kept as the
 * call site's word so ported code reads as the code it was ported from.
 */
export const stampOf = groupStamp;

// ── B6 · THE ONE RIGHT-SIDE HEADER CLUSTER ─────────────────────────────────

/**
 * sourceChip(src) → TODAY's `.wsrc`: where this card's numbers can be opened in
 * full. Hover-only by design (`opacity:0` until the card is hovered and the
 * board is not in edit mode), so it costs the head no ink at rest.
 * `aria-hidden` because it is a hint about a route the card ITSELF is already
 * the click target for — it is not a second control.
 */
export function sourceChip(src) {
  if (!src) return '';
  const lbl = typeof src === 'string' ? src : src.lbl;
  if (!lbl) return '';
  return '<span class="wsrc" aria-hidden="true">' + pr(String(lbl) + ' →') + '</span>';
}

/**
 * headCluster(parts) → the ONE right-side cluster, in the ONE defined order.
 *
 * B6, TODAY-REFINED.html:6832 verbatim: `wsrc · mark · stamp`.
 *
 * RECORDED DEVIATION (L1) — D-U12-2. The port map's abridged prose says the
 * order is `wsrc · stamp`. The artifact's own comment and emitter carry a third
 * member between them — `def.mark`, M1's "the ONE surviving on-face marker",
 * which is a statement the widget is not allowed to be read without. The
 * artifact outranks the abridgement (L4), so the cluster carries all three, in
 * the artifact's order. A caller with no mark passes none and gets the
 * two-member cluster the map describes.
 *
 * TRUNCATION-SAFE: the cluster is a `flex` row whose stamp is `flex:none`, so
 * the source chip — the only member that can be long — is the one that
 * ellipses. A freshness claim is never the thing that gets cut.
 *
 * ── F-24 · THE BADGE-DENSITY BUDGET ───────────────────────────────────────
 * `badges` is an optional array of additional right-side members (evidence
 * chips a surface wants beside the freshness claim). The cluster admits
 * BADGE_BUDGET members TOTAL, and the surplus does not disappear — it folds
 * into the disclosure the stamp already owns.
 *
 * WHY A BUDGET AT ALL. A header cluster is read at a glance or not at all.
 * Past three members nobody counts them: a fourth and fifth badge do not add
 * a fourth and fifth fact, they turn the first three into wallpaper, and the
 * freshness claim — the one member a number must not be read without — is
 * the one that gets skipped, because it sits at the end of the row.
 *
 * WHY THE OVERFLOW FOLDS INSTEAD OF BEING DROPPED. Dropping evidence to fit a
 * layout is the exact dishonesty this component exists to prevent. The
 * surplus renders as ONE `+N` control on the SAME `data-action="pop"`
 * disclosure the ⓘ stamp already uses (`stamp()`'s `pop` branch above) — no
 * second disclosure mechanism is invented, and the caller passes the same pop
 * key it already passes to the stamp. Without a `pop` key there is nothing to
 * fold INTO, so the cluster keeps every member rather than silently losing
 * one: a budget may compress evidence, never delete it.
 *
 * ORDER IS PRESERVED UNDER PRESSURE. The kept members are taken from the
 * front — `wsrc · mark · badges…` — and the STAMP IS ALWAYS KEPT, outside the
 * count of what can be dropped. A freshness claim is never the thing that
 * gets folded, exactly as it is never the thing that gets ellipsed.
 *
 * NOTHING HERE TOUCHES FRESHNESS SEMANTICS. `oldestOf()` and `groupStamp()`
 * are untouched by this budget: what a stamp SAYS is a data-honesty question
 * and is settled before this function is called. This is a density rule about
 * how many things sit beside it.
 */
export const BADGE_BUDGET = 3;

export function headCluster(parts = {}) {
  const src = typeof parts.src === 'string' && parts.src.startsWith('<') ? parts.src : sourceChip(parts.src);
  const mark = parts.mark ? String(parts.mark) : '';
  const st = parts.stamp ? String(parts.stamp) : '';
  const badges = (Array.isArray(parts.badges) ? parts.badges : [])
    .map((b) => (b == null ? '' : String(b)))
    .filter(Boolean);

  // Everything that competes for the row, in the artifact's order. The stamp
  // is deliberately NOT in this list — it is appended after the budget is
  // applied, so it can never be the member that folds.
  const front = [src, mark, ...badges].filter(Boolean);

  // The stamp occupies one of the budgeted slots when it is present, which is
  // what keeps `wsrc · mark · stamp` (the ratified three) exactly at budget.
  const room = Math.max(1, BADGE_BUDGET - (st ? 1 : 0));
  const pop = parts.pop ? String(parts.pop) : '';
  const overflow = pop ? front.length - room : 0;

  const kept = overflow > 0 ? front.slice(0, room) : front;
  const more = overflow > 0
    ? '<button class="stm-more" type="button" data-action="pop"'
      + popPressAttrs({ pop })
      + attr('aria-label', overflow + ' more, show details')
      + '>' + escapeHtml('+' + overflow) + '</button>'
    : '';

  const body = kept.join('') + more + st;
  if (!body) return '';
  return '<span class="stm-cluster">' + body + '</span>';
}

// ── the family: disposition stamps, glyph marks, provenance lines ───────────

/**
 * dispositionStamp(spec) → CONNECTIONS' `.dverb` + `.dstate` pair.
 *
 * The verb is a tone-coded pill; the state is the quiet right-aligned run
 * beside it. `retire` is dashed and unsaturated on purpose — the artifact's own
 * reason, kept in the stylesheet beside the rule: "it is a recommendation
 * awaiting the owner, not a state the app has already entered."
 *
 * spec: { verb, verbLabel, state, help }
 *   verb       one of DISPOSITION_TONES — the paint. An unknown verb still
 *              renders, unstyled but legible: dropping a disposition because
 *              this module does not recognise its tone would hide the finding.
 *   verbLabel  the printed word. Defaults to the verb, uppercased by CSS.
 *   state      the state sentence fragment.
 *   help       the verb's definition, on `title` with the `.hz` cursor.
 */
export function dispositionStamp(spec = {}) {
  const verb = spec.verb == null ? '' : String(spec.verb);
  const label = spec.verbLabel == null ? verb : String(spec.verbLabel);
  if (!label) return '';
  const tone = DISPOSITION_TONES.indexOf(verb) >= 0 ? ' ' + verb : '';
  const state = spec.state == null ? '' : String(spec.state);
  return (
    '<span class="dverb hz' + tone + '"' + attr('title', spec.help) + '>' + pr(label) + '</span>' +
    (state ? '<span class="dstate">' + pr(state) + '</span>' : '')
  );
}

/**
 * glyphMark(key) → SETTINGS' state mark, `SETTINGS-REFINED.html:397` in
 * behaviour. The `title` is GLYPH's third field — the same string the legend
 * prints — so the mark and the legend cannot drift.
 *
 * An unrecognised key returns `''`: this set is closed at six, and inventing a
 * seventh shape at a call site is how six meanings become seven marks.
 */
export function glyphMark(key) {
  const g = GLYPH_MARKS[key];
  if (!g) return '';
  return '<span class="glyphm glyphm--' + g[0] + '"' + attr('title', g[2]) + '>' + escapeHtml(g[1]) + '</span>';
}

/**
 * glyphLegend() → the legend, GENERATED FROM `GLYPH_MARKS`, in its order.
 * SETTINGS-REFINED.html:1051-1055's own rule: the legend cannot list a mark the
 * renderer does not print, and cannot omit one it does, because there is only
 * one table.
 */
export function glyphLegend() {
  return (
    '<div class="glyphm-legend">' +
    GLYPH_KEYS.map((k) => {
      const g = GLYPH_MARKS[k];
      return (
        '<div class="glyphm-legend__row"><span class="glyphm glyphm--' + g[0] + '">' +
        escapeHtml(g[1]) + '</span><span>' + pr(g[2]) + '</span></div>'
      );
    }).join('') +
    '</div>'
  );
}

/**
 * srcNote(text) → SETTINGS' `.srcnote`: the provenance line under a panel, the
 * sentence that says where the panel's facts came from. Prose, so it runs
 * through `pr()` and any date in it is unbreakable.
 */
export function srcNote(text) {
  if (text == null || String(text) === '') return '';
  return '<div class="srcnote">' + pr(String(text)) + '</div>';
}

/** Re-exported so a surface can name the absent-capture case without a second import. */
export { NOT_A_CAPTURE };
